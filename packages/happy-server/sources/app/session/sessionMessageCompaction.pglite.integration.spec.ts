import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import type * as Crypto from './sessionCrypto';
import type * as Compactor from './sessionMessageCompactor';
import type * as Read from './sessionMessageRead';
import type * as Snapshot from './sessionSyncSnapshot';
import type * as Links from './shareLinks';
import type * as SessionTurns from '@/app/modelFeedback/sessionTurns';
import type * as SessionDelete from './sessionDelete';

vi.mock('@/app/events/eventRouter', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/app/events/eventRouter')>();
    return { ...actual, eventRouter: { emitUpdate: vi.fn(), emitToRooms: vi.fn(), setSessionFanout: vi.fn() } };
});

/**
 * B-1032 end-to-end PGlite integration test:
 *   - real migrations + real PostgreSQL triggers (`account_message_counters` + `account_message_chunk_counters`)
 *   - active session prefix compaction keeping hot tail, preserving Account.messageCount while cutting messageBytes
 *   - transparent cross-boundary reads: v3 forward/backward pagination, v1 latest, sync-hello/increment snapshots,
 *     public share links, modelFeedback sessionTurns export
 *   - reversible uncompactSession
 *   - cold archived session compaction to 0 hot rows + clean sessionDelete counter release
 */
describe('B-1032 SessionMessage chunk compaction (pglite)', () => {
    const parent = join(homedir(), 'code/github/skills/tmp/msg-chunk-compaction-tests');
    mkdirSync(parent, { recursive: true });
    const root = mkdtempSync(join(parent, 'pglite-'));

    let db: PrismaClient;
    let crypto: typeof Crypto;
    let compactor: typeof Compactor;
    let reader: typeof Read;
    let snapshot: typeof Snapshot;
    let links: typeof Links;
    let sessionTurns: typeof SessionTurns;
    let sessionDel: typeof SessionDelete;

    let ownerId: string;
    let ownerSecret: Uint8Array;

    async function createAccount(email: string, username: string) {
        const secretBytes = randomBytes(32);
        const account = await db.account.create({
            data: { publicKey: randomBytes(16).toString('hex'), username, firstName: username },
        });
        const { upsertAccountSecret } = await import('@/app/auth/accountSecrets');
        await upsertAccountSecret(db, account.id, secretBytes.toString('base64url'));
        await db.accountIdentity.create({
            data: { accountId: account.id, provider: 'email', providerSubject: email, email },
        });
        return { id: account.id, secret: new Uint8Array(secretBytes) };
    }

    async function createSessionWithMessages(opts: {
        count: number;
        archivedAt?: Date | null;
        updatedAt?: Date;
        accountId?: string;
        secret?: Uint8Array;
    }) {
        const targetOwnerId = opts.accountId ?? ownerId;
        const targetSecret = opts.secret ?? ownerSecret;
        const dek = new Uint8Array(randomBytes(32));
        const keys = crypto.contentKeyPairFromSecret(targetSecret);
        const metadataPlain = { path: '/tmp/work', host: 'box', machineId: 'm1', flavor: 'claude', summary: { text: 'Test', updatedAt: 1 } };
        const session = await db.session.create({
            data: {
                accountId: targetOwnerId,
                tag: randomBytes(8).toString('hex'),
                metadata: Buffer.from(crypto.encryptWithDataKey(metadataPlain, dek)).toString('base64'),
                dataEncryptionKey: Buffer.from(crypto.wrapDataEncryptionKey(dek, keys.publicKey)),
                seq: opts.count,
                archivedAt: opts.archivedAt ?? null,
                active: !opts.archivedAt,
            },
        });

        const bodiesBySeq = new Map<number, unknown>();
        const baseMs = 1_765_000_000_000;
        for (let i = 1; i <= opts.count; i += 1) {
            const body = i % 25 === 0
                ? {
                    role: 'session',
                    content: {
                        id: `ev-${i}`,
                        time: baseMs + i * 1000,
                        role: 'agent',
                        turn: `turn-${i}`,
                        ev: {
                            t: 'turn-end',
                            status: 'completed',
                            modelRequestIds: [`req-${i}`],
                        },
                    },
                }
                : {
                    role: i % 2 === 1 ? 'user' : 'agent',
                    content: i % 2 === 1
                        ? { type: 'text', text: `User prompt #${i}: please inspect packages/happy-server/sources/app/session/sessionMessageCompactor.ts` }
                        : {
                            type: 'output',
                            data: {
                                type: 'assistant',
                                message: {
                                    role: 'assistant',
                                    model: 'test-model-v1',
                                    content: [{ type: 'text', text: `Assistant response #${i}: verified SessionMessageChunk trigger accounting and read pagination.` }],
                                },
                            },
                        },
                };
            bodiesBySeq.set(i, body);
            const cipher = Buffer.from(crypto.encryptWithDataKey(body, dek)).toString('base64');
            await db.sessionMessage.create({
                data: {
                    sessionId: session.id,
                    seq: i,
                    localId: `lid-${session.id}-${i}`,
                    senderAuth: i % 2 === 1 ? 'user' : 'machine',
                    content: { t: 'encrypted', c: cipher },
                    createdAt: new Date(baseMs + i * 1000),
                    updatedAt: new Date(baseMs + i * 1000),
                },
            });
        }

        if (opts.updatedAt) {
            await db.$executeRawUnsafe(
                `UPDATE "Session" SET "updatedAt" = $2 WHERE "id" = $1`,
                session.id,
                opts.updatedAt,
            );
        }

        return { sessionId: session.id, dek, bodiesBySeq };
    }

    function openWireContent(content: unknown, dek: Uint8Array): unknown {
        const c = (content as { t?: string; c?: string } | null)?.c;
        if (!c) return null;
        return crypto.decryptWithDataKey(new Uint8Array(Buffer.from(c, 'base64')), dek);
    }

    beforeAll(async () => {
        process.env.DB_PROVIDER = 'pglite';
        process.env.PGLITE_DIR = join(root, 'db');
        process.env.HANDY_MASTER_SECRET = 'chunk-compaction-pglite-test-secret';
        process.env.MAX_SESSION_SHARES_PER_ACCOUNT_PER_MINUTE = '1000';
        const { runMigrations } = await import('../../standalone');
        await runMigrations({ pgliteDir: process.env.PGLITE_DIR, migrationsDir: join(process.cwd(), 'prisma/migrations') });
        await (await import('@/modules/encrypt')).initEncrypt();
        ({ db } = await import('@/storage/db'));
        crypto = await import('./sessionCrypto');
        compactor = await import('./sessionMessageCompactor');
        reader = await import('./sessionMessageRead');
        snapshot = await import('./sessionSyncSnapshot');
        links = await import('./shareLinks');
        sessionTurns = await import('@/app/modelFeedback/sessionTurns');
        sessionDel = await import('./sessionDelete');

        const owner = await createAccount('alice@example.com', 'alice');
        ownerId = owner.id;
        ownerSecret = owner.secret;
        process.env.VH_FEEDBACK_ADMIN_ACCOUNT_IDS = ownerId;
        process.env.VH_INSTANCE_CONFIG_FILE = join(root, 'instance-config.json');
        const { writeFileSync } = await import('node:fs');
        writeFileSync(
            process.env.VH_INSTANCE_CONFIG_FILE,
            JSON.stringify({ modelFeedback: { enabled: true, scope: 'all' } }),
        );
    }, 60_000);

    afterAll(async () => {
        await db?.$disconnect();
        rmSync(root, { recursive: true, force: true });
    });

    it('compacts active session prefix, cuts Account.messageBytes via triggers, and serves all read paths losslessly', async () => {
        const { sessionId, dek, bodiesBySeq } = await createSessionWithMessages({ count: 250 });

        const beforeAcct = await db.account.findUniqueOrThrow({ where: { id: ownerId }, select: { messageCount: true, messageBytes: true } });
        expect(Number(beforeAcct.messageCount)).toBe(250);
        expect(Number(beforeAcct.messageBytes)).toBeGreaterThan(50_000);

        const res = await compactor.compactSession(sessionId, {
            throttleMs: 0,
            policy: { chunkSize: 50, activeHotTail: 50, archivedMinAgeMs: 24 * 3600_000 },
        });
        expect(res.chunksCreated).toBe(4);
        expect(res.messagesCompacted).toBe(200);
        expect(res.compressedPayloadBytes).toBeLessThan(res.rawCipherBytes * 0.4);

        const sessionAfter = await db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { compactedUpToSeq: true, seq: true } });
        expect(sessionAfter.compactedUpToSeq).toBe(200);
        expect(await db.sessionMessage.count({ where: { sessionId } })).toBe(50);
        expect(await db.sessionMessageChunk.count({ where: { sessionId } })).toBe(4);

        // Triggers must preserve exact messageCount and drop messageBytes significantly.
        const afterAcct = await db.account.findUniqueOrThrow({ where: { id: ownerId }, select: { messageCount: true, messageBytes: true } });
        expect(Number(afterAcct.messageCount)).toBe(250);
        expect(Number(afterAcct.messageBytes)).toBeLessThan(Number(beforeAcct.messageBytes) * 0.55);

        // 1. Forward pagination crossing cold→hot boundary (after_seq=180, limit=40 -> 181..220).
        const fwdCross = await reader.readSessionMessagesPage({ sessionId, afterSeq: 180, limit: 40 });
        expect(fwdCross.hasMore).toBe(true);
        expect(fwdCross.messages.map((m) => m.seq)).toEqual(Array.from({ length: 40 }, (_, i) => 181 + i));
        for (const m of fwdCross.messages) {
            expect(openWireContent(m.content, dek)).toEqual(bodiesBySeq.get(m.seq));
            expect(m.localId).toBe(`lid-${sessionId}-${m.seq}`);
            expect(m.senderAuth).toBe(m.seq % 2 === 1 ? 'user' : 'machine');
        }

        // 2. Backward pagination crossing hot→cold boundary (before_seq=220, limit=40 -> 219..180).
        const bwdCross = await reader.readSessionMessagesPage({ sessionId, beforeSeq: 220, limit: 40 });
        expect(bwdCross.hasMore).toBe(true);
        expect(bwdCross.messages.map((m) => m.seq)).toEqual(Array.from({ length: 40 }, (_, i) => 219 - i));
        for (const m of bwdCross.messages) {
            expect(openWireContent(m.content, dek)).toEqual(bodiesBySeq.get(m.seq));
        }

        // 3. Backward pagination reaching seq=1 has hasMore=false.
        const bwdStart = await reader.readSessionMessagesPage({ sessionId, beforeSeq: 21, limit: 30 });
        expect(bwdStart.hasMore).toBe(false);
        expect(bwdStart.messages.map((m) => m.seq)).toEqual(Array.from({ length: 20 }, (_, i) => 20 - i));

        // 4. v1 latest=150 spans 50 hot + 100 cold (250..101).
        const v1Latest = await reader.readSessionMessagesPage({ sessionId, latest: true, limit: 150 });
        expect(v1Latest.hasMore).toBe(true);
        expect(v1Latest.messages.map((m) => m.seq)).toEqual(Array.from({ length: 150 }, (_, i) => 250 - i));

        // 5. sync-hello latest(80) crosses hot(50) + cold(30) -> 171..250 ascending.
        const [latestSnap] = await snapshot.readLatestPages(db, [{ sessionId, limit: 80 }]);
        expect(latestSnap).not.toBeNull();
        expect(latestSnap!.head).toBe(250);
        expect(latestSnap!.messages.map((m) => m.seq)).toEqual(Array.from({ length: 80 }, (_, i) => 171 + i));

        // 6. session-subscribe increment(afterSeq=190, limit=25) crosses cold(191..200) + hot(201..215).
        const [incSnap] = await snapshot.readIncrements(db, [{ sessionId, afterSeq: 190, limit: 25 }]);
        expect(incSnap).not.toBeNull();
        expect(incSnap!.hasMore).toBe(true);
        expect(incSnap!.messages.map((m) => m.seq)).toEqual(Array.from({ length: 25 }, (_, i) => 191 + i));

        // 7. Public share link reads compacted + hot messages cleanly.
        const createdLink = await links.createShareLink({ ownerId, sessionId, scope: 'live', expiresInDays: 7 });
        const verifiedLink = await links.resolvePublicLink({ linkId: createdLink.link.id, secret: createdLink.secret });
        const linkPage = await links.publicLinkMessages(verifiedLink, 185, 30);
        expect(linkPage.messages.length).toBeGreaterThan(0);
        expect(linkPage.lastSeq).toBe(215);
        expect(linkPage.hasMore).toBe(true);

        // 8. modelFeedback sessionTurns scans both cold chunks and hot rows.
        await db.modelFeedback.create({
            data: {
                accountId: ownerId,
                sessionId,
                turnId: 'turn-25',
                rating: 2,
                model: 'test-model-v1',
                requestIds: ['req-25'],
            },
        });
        const turnsExport = await sessionTurns.exportSessionTurns(ownerId, sessionId);
        // 250 / 25 = 10 turns total (8 in cold chunks + 2 in hot rows).
        expect(turnsExport.turns).toHaveLength(10);
        expect(turnsExport.turns.find((t) => t.turnId === 'turn-25')?.rated).toBe(true);

        // 9. Reversible uncompactSession restores all 200 rows and resets compactedUpToSeq=0.
        const unpacked = await compactor.uncompactSession(sessionId);
        expect(unpacked).toEqual({ restoredMessages: 200, deletedChunks: 4 });
        expect(await db.sessionMessage.count({ where: { sessionId } })).toBe(250);
        expect(await db.sessionMessageChunk.count({ where: { sessionId } })).toBe(0);
        const restoredSession = await db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { compactedUpToSeq: true } });
        expect(restoredSession.compactedUpToSeq).toBe(0);
        const restoredAcct = await db.account.findUniqueOrThrow({ where: { id: ownerId }, select: { messageCount: true } });
        expect(Number(restoredAcct.messageCount)).toBe(250);

        // Clean up this session so the next test checks exact zero counters.
        await sessionDel.sessionDelete({ uid: ownerId } as any, sessionId);
        const zeroed = await db.account.findUniqueOrThrow({ where: { id: ownerId }, select: { messageCount: true, messageBytes: true } });
        expect(Number(zeroed.messageCount)).toBe(0);
        expect(Number(zeroed.messageBytes)).toBe(0);
    }, 60_000);

    it('compacts cold archived session to 0 hot rows, hydrates sync-hello, and releases all counters on sessionDelete', async () => {
        const twoDaysAgo = new Date(Date.now() - 48 * 3600_000);
        const { sessionId, dek, bodiesBySeq } = await createSessionWithMessages({
            count: 125,
            archivedAt: twoDaysAgo,
            updatedAt: twoDaysAgo,
        });

        const pass = await compactor.runCompactionPass({
            dryRun: false,
            sessionId,
            throttleMs: 0,
            perAccountThrottleMs: 0,
            policy: { chunkSize: 100, activeHotTail: 500, archivedMinAgeMs: 24 * 3600_000 },
        });
        expect(pass.sessionsCompacted).toBe(1);
        expect(pass.chunksCreated).toBe(2);
        expect(pass.messagesCompacted).toBe(125);

        expect(await db.sessionMessage.count({ where: { sessionId } })).toBe(0);
        expect(await db.sessionMessageChunk.count({ where: { sessionId } })).toBe(2);
        // Compaction must NOT bump Session.updatedAt (sidebar ordering + idle-age stability).
        const archivedAfter = await db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { updatedAt: true, compactedUpToSeq: true } });
        expect(archivedAfter.compactedUpToSeq).toBe(125);
        expect(archivedAfter.updatedAt.getTime()).toBe(twoDaysAgo.getTime());

        // Reopening a fully compacted archived session via sync-hello still gets the latest 50 messages!
        const [snap] = await snapshot.readLatestPages(db, [{ sessionId, limit: 50 }]);
        expect(snap).not.toBeNull();
        expect(snap!.head).toBe(125);
        expect(snap!.messages.map((m) => m.seq)).toEqual(Array.from({ length: 50 }, (_, i) => 76 + i));
        expect(openWireContent(snap!.messages[0].content, dek)).toEqual(bodiesBySeq.get(76));
        expect(openWireContent(snap!.messages[49].content, dek)).toEqual(bodiesBySeq.get(125));

        // Deleting the compacted session cleanly zeros Account.messageCount and Account.messageBytes.
        const deleted = await sessionDel.sessionDelete({ uid: ownerId } as any, sessionId);
        expect(deleted).toBe(true);
        expect(await db.sessionMessageChunk.count({ where: { sessionId } })).toBe(0);
        const acct = await db.account.findUniqueOrThrow({ where: { id: ownerId }, select: { messageCount: true, messageBytes: true } });
        expect(Number(acct.messageCount)).toBe(0);
        expect(Number(acct.messageBytes)).toBe(0);
    }, 60_000);

    it('round-robins chunks across accounts and skips already-compacted high-seq sessions', async () => {
        const twoDaysAgo = new Date(Date.now() - 48 * 3600_000);
        const other = await createAccount('bob@example.com', 'bob');

        // Seed one high-seq session that is already fully compacted, plus two uncompacted sessions on different accounts.
        const alreadyDone = await createSessionWithMessages({ count: 90, archivedAt: twoDaysAgo, updatedAt: twoDaysAgo });
        await compactor.compactSession(alreadyDone.sessionId, {
            throttleMs: 0,
            policy: { chunkSize: 30, activeHotTail: 500, archivedMinAgeMs: 24 * 3600_000 },
        });

        const sA = await createSessionWithMessages({ count: 60, archivedAt: twoDaysAgo, updatedAt: twoDaysAgo });
        const sB = await createSessionWithMessages({
            count: 60,
            archivedAt: twoDaysAgo,
            updatedAt: twoDaysAgo,
            accountId: other.id,
            secret: other.secret,
        });

        const chunkOrder: string[] = [];
        const pass = await compactor.runCompactionPass({
            dryRun: false,
            limitSessions: 2,
            limitChunks: 4,
            throttleMs: 0,
            perAccountThrottleMs: 0,
            policy: { chunkSize: 30, activeHotTail: 500, archivedMinAgeMs: 24 * 3600_000 },
            onChunk: (chunk) => {
                chunkOrder.push(chunk.sessionId);
            },
        });

        expect(pass.chunksCreated).toBe(4);
        expect(pass.sessionsCompacted).toBe(2);
        // Round-robin must alternate between the two accounts rather than draining one first.
        expect(chunkOrder).toHaveLength(4);
        expect(chunkOrder[0]).not.toBe(chunkOrder[1]);
        expect(chunkOrder[1]).not.toBe(chunkOrder[2]);
        expect(chunkOrder[2]).not.toBe(chunkOrder[3]);
        expect(new Set(chunkOrder)).toEqual(new Set([sA.sessionId, sB.sessionId]));
    }, 60_000);
});
