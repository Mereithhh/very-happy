import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import type * as OrgStore from './orgStore';
import type * as RoomStore from './roomStore';
import type * as ContextStore from '@/app/context/contextStore';
import type * as Shares from '@/app/session/sessionShares';
import type * as Crypto from '@/app/session/sessionCrypto';

vi.mock('@/utils/log', () => ({ log: () => undefined, warn: () => undefined }));
vi.mock('@/app/audit/producer', () => ({ businessAuditEnabled: () => false, publishAudit: () => undefined }));
const { emitUpdate, emitEphemeral, emitToRooms, pushed } = vi.hoisted(() => ({
    emitUpdate: vi.fn(),
    emitEphemeral: vi.fn(),
    emitToRooms: vi.fn(),
    pushed: [] as Array<{ userId: string; title: string; body: string; data?: Record<string, unknown> }>,
}));
vi.mock('@/app/events/eventRouter', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/app/events/eventRouter')>();
    return { ...actual, eventRouter: { emitUpdate, emitEphemeral, emitToRooms, setSessionFanout: vi.fn() } };
});
vi.mock('@/app/push/pushDispatch', () => ({
    dispatchDeviceEventPush: vi.fn(async (p: (typeof pushed)[number]) => { pushed.push(p); }),
}));

describe('B-1034 org core, global context, org agents & mixed rooms (pglite)', () => {
    const root = mkdtempSync(join(tmpdir(), 'vh-org-collab-'));
    let db: PrismaClient;
    let orgStore: typeof OrgStore;
    let roomStore: typeof RoomStore;
    let contextStore: typeof ContextStore;
    let shares: typeof Shares;
    let crypto: typeof Crypto;

    let alice: { id: string; secret: Uint8Array };
    let bob: { id: string; secret: Uint8Array };
    let carol: { id: string; secret: Uint8Array };
    let serviceBot: { id: string; secret: Uint8Array };

    async function createAccount(username: string, email?: string) {
        const secretBytes = randomBytes(32);
        const account = await db.account.create({
            data: { publicKey: randomBytes(16).toString('hex'), username, firstName: username },
        });
        const { upsertAccountSecret } = await import('@/app/auth/accountSecrets');
        await upsertAccountSecret(db, account.id, secretBytes.toString('base64url'));
        if (email) {
            await db.accountIdentity.create({
                data: { accountId: account.id, provider: 'email', providerSubject: email.toLowerCase(), email: email.toLowerCase() },
            });
        }
        return { id: account.id, secret: new Uint8Array(secretBytes) };
    }

    async function createMachine(accountId: string, id: string, active: boolean) {
        await db.machine.create({
            data: { id, accountId, metadata: 'enc', active },
        });
    }

    async function createSession(owner: { id: string; secret: Uint8Array }, name: string) {
        const dek = new Uint8Array(randomBytes(32));
        const keys = crypto.contentKeyPairFromSecret(owner.secret);
        const row = await db.session.create({
            data: {
                accountId: owner.id,
                tag: randomBytes(8).toString('hex'),
                metadata: Buffer.from(crypto.encryptWithDataKey({ path: `/repo/${name}`, homeDir: '/home/u', summary: { text: name } }, dek)).toString('base64'),
                dataEncryptionKey: Buffer.from(crypto.wrapDataEncryptionKey(dek, keys.publicKey)),
            },
        });
        return row.id;
    }

    beforeAll(async () => {
        process.env.DB_PROVIDER = 'pglite';
        process.env.PGLITE_DIR = join(root, 'db');
        process.env.HANDY_MASTER_SECRET = 'org-collab-integration-test-only';
        const { runMigrations } = await import('../../standalone');
        await runMigrations({ pgliteDir: process.env.PGLITE_DIR, migrationsDir: join(process.cwd(), 'prisma/migrations') });
        await (await import('@/modules/encrypt')).initEncrypt();
        ({ db } = await import('@/storage/db'));
        orgStore = await import('./orgStore');
        roomStore = await import('./roomStore');
        contextStore = await import('@/app/context/contextStore');
        shares = await import('@/app/session/sessionShares');
        crypto = await import('@/app/session/sessionCrypto');

        alice = await createAccount('alice', 'alice@acme.com');
        bob = await createAccount('bob', 'bob@gmail.com');
        carol = await createAccount('carol', 'carol@acme.com');
        serviceBot = await createAccount('ai_cto');
        // Alice is the instance admin under default VH_ORG_CREATION_MODE=admin
        process.env.VH_FEEDBACK_ADMIN_ACCOUNT_IDS = alice.id;
    }, 30_000);

    beforeEach(() => {
        emitUpdate.mockClear();
        emitEphemeral.mockClear();
        emitToRooms.mockClear();
        pushed.length = 0;
    });

    afterAll(async () => {
        delete process.env.VH_FEEDBACK_ADMIN_ACCOUNT_IDS;
        delete process.env.VH_ORG_CREATION_MODE;
        try { await db?.$disconnect(); } catch {}
        rmSync(root, { recursive: true, force: true });
    });

    it('enforces admin-only org creation by default and blocks public consumer email domains', async () => {
        expect(orgStore.canCreateOrg(alice.id)).toBe(true);
        expect(orgStore.canCreateOrg(bob.id)).toBe(false);

        await expect(orgStore.createOrg(bob.id, { slug: 'rogue', name: 'Rogue' })).rejects.toMatchObject({
            code: 'org_creation_admin_only',
            status: 403,
        });

        await expect(orgStore.createOrg(alice.id, {
            slug: 'bad-domain',
            name: 'Bad Domain',
            domains: ['gmail.com'],
        })).rejects.toMatchObject({
            code: 'public_email_domain_not_allowed',
            status: 400,
        });
    });

    it('creates org, configures domain, supports 1-click verified domain join, OTP claim & safe empty-account reclaim', async () => {
        const org = await orgStore.createOrg(alice.id, {
            slug: 'acme',
            name: 'Acme',
            domains: ['acme.com'],
        });
        expect(org.slug).toBe('acme');
        expect(org.role).toBe('owner');
        expect(org.domains).toEqual(['acme.com']);

        // Duplicate slug rejected
        await expect(orgStore.createOrg(alice.id, { slug: 'acme', name: 'Dup' })).rejects.toMatchObject({
            code: 'org_slug_taken',
            status: 409,
        });

        // Carol already has verified @acme.com email -> 1-click claim
        const carolInfo = await orgStore.previewOrgJoin(carol.id, 'acme');
        expect(carolInfo.alreadyMember).toBe(false);
        expect(carolInfo.eligibleVerifiedEmail).toBe('carol@acme.com');
        const carolJoined = await orgStore.joinOrgBySlug(carol.id, 'acme', {});
        expect(carolJoined.role).toBe('member');
        expect(carolJoined.memberCount).toBe(2);

        // Bob only has bob@gmail.com -> cannot 1-click join without email OTP or invite
        const bobInfo = await orgStore.previewOrgJoin(bob.id, 'acme');
        expect(bobInfo.eligibleVerifiedEmail).toBeNull();
        await expect(orgStore.joinOrgBySlug(bob.id, 'acme', {})).rejects.toMatchObject({
            code: 'company_email_verification_required',
            status: 400,
        });

        // Create an EMPTY duplicate account holding bob@acme.com
        const emptyDup = await createAccount('bob_empty', 'bob@acme.com');
        const { createEmailLoginChallenge } = await import('@/app/auth/emailLoginSecurity');
        const challenge = await createEmailLoginChallenge('bob@acme.com', 10, { code: '123456' });

        // Without reclaimEmpty=true, server returns 409 email_owned_by_empty_account
        await expect(orgStore.joinOrgBySlug(bob.id, 'acme', {
            email: 'bob@acme.com',
            code: challenge.code,
            challengeId: challenge.id,
        })).rejects.toMatchObject({
            code: 'email_owned_by_empty_account',
            status: 409,
        });

        // With reclaimEmpty=true, empty account's email identity is safely reclaimed onto bob's membership
        const challenge2 = await createEmailLoginChallenge('bob@acme.com', 10, { code: '654321' });
        const bobJoined = await orgStore.joinOrgBySlug(bob.id, 'acme', {
            email: 'bob@acme.com',
            code: challenge2.code,
            challengeId: challenge2.id,
            reclaimEmpty: true,
        });
        expect(bobJoined.slug).toBe('acme');
        const bobMembers = await orgStore.listOrgMembers(alice.id, org.id);
        const bobMem = bobMembers.find(m => m.accountId === bob.id);
        expect(bobMem?.verifiedEmail).toBe('bob@acme.com');
        const emptyDupIdent = await db.accountIdentity.findFirst({
            where: { accountId: emptyDup.id, provider: 'email' },
        });
        expect(emptyDupIdent).toBeNull();

        // If an email belongs to an ACTIVE account (has a machine), reclaimEmpty MUST be refused with 409
        const activeHolder = await createAccount('dave_active', 'dave@acme.com');
        await createMachine(activeHolder.id, 'machine-dave-1', true);
        const outsider = await createAccount('dave_gmail', 'dave@gmail.com');
        const challenge3 = await createEmailLoginChallenge('dave@acme.com', 10, { code: '111222' });
        await expect(orgStore.joinOrgBySlug(outsider.id, 'acme', {
            email: 'dave@acme.com',
            code: challenge3.code,
            challengeId: challenge3.id,
            reclaimEmpty: true,
        })).rejects.toMatchObject({
            code: 'email_owned_by_active_account',
            status: 409,
        });

        // Service account added directly by admin without email verification
        const svc = await orgStore.addOrgServiceMember(alice.id, org.id, {
            accountId: serviceBot.id,
            role: 'member',
            verifiedEmail: 'ai.cto@acme.com',
        });
        expect(svc.kind).toBe('service');
        expect(svc.verifiedVia).toBe('admin');

        // Invite code flow + maxUses exhaustion
        const invite = await orgStore.createOrgInvite(alice.id, org.id, { maxUses: 1, role: 'member' });
        const guest = await createAccount('contractor', 'ext@partner.io');
        await orgStore.joinOrgBySlug(guest.id, 'acme', { inviteCode: invite.code });
        const membersAfterGuest = await orgStore.listOrgMembers(alice.id, org.id);
        expect(membersAfterGuest.find(m => m.accountId === guest.id)?.verifiedVia).toBe('invite');
        const guest2 = await createAccount('contractor2', 'ext2@partner.io');
        await expect(orgStore.joinOrgBySlug(guest2.id, 'acme', { inviteCode: invite.code })).rejects.toMatchObject({
            code: 'invite_exhausted',
            status: 410,
        });

        // Last owner cannot be removed
        await expect(orgStore.updateOrgMember(alice.id, org.id, alice.id, { status: 'removed' })).rejects.toMatchObject({
            code: 'cannot_remove_last_owner',
            status: 409,
        });

        // Domain backfill enrolls remaining @acme.com users (dave_active)
        const applied = await orgStore.backfillOrgDomainMembers(alice.id, org.id);
        expect(applied.added).toBeGreaterThanOrEqual(1);
    });

    it('shares sessions to org with read-only access and revokes cleanly', async () => {
        const org = await orgStore.resolveOrgBySlugOrId(alice.id, 'acme');
        const sessionId = await createSession(alice, 'release-check');
        const outsider = await createAccount('nonmember', 'stranger@other.io');

        expect(await shares.resolveSessionAccess(bob.id, sessionId)).toBeNull();

        await orgStore.shareSessionWithOrg(alice.id, org.id, { sessionId, role: 'viewer' });

        // Bob (org member) resolves viewer access and can fetch redacted wrapped session row
        const access = await shares.resolveSessionAccess(bob.id, sessionId);
        expect(access).toMatchObject({ kind: 'org', ownerId: alice.id, role: 'viewer', orgId: org.id });
        const sharedRow = await shares.sharedSessionRowFor<any>(bob.id, sessionId, { id: true, accountId: true, metadata: true, dataEncryptionKey: true });
        expect(sharedRow).not.toBeNull();
        expect(sharedRow?.share.via).toBe('org');
        expect(sharedRow?.share.role).toBe('viewer');

        // Outsider still gets null
        expect(await shares.resolveSessionAccess(outsider.id, sessionId)).toBeNull();

        // Revoking removes access immediately
        await orgStore.revokeOrgSessionShare(alice.id, org.id, sessionId);
        expect(await shares.resolveSessionAccess(bob.id, sessionId)).toBeNull();
    });

    it('manages Personal & Org global context with CAS, revisions & byte-budget effective output', async () => {
        const org = await orgStore.resolveOrgBySlugOrId(alice.id, 'acme');

        // Write personal index & sub-doc
        const pIndex = await contextStore.putContextDoc(alice.id, 'personal', alice.id, 'index', {
            title: 'Personal Rules',
            content: 'Always answer in Chinese and UTC+8.',
        });
        expect(pIndex.version).toBe(1);

        // CAS mismatch returns 409
        await expect(contextStore.putContextDoc(alice.id, 'personal', alice.id, 'index', {
            content: 'Stale write',
            expectedVersion: 0,
        })).rejects.toMatchObject({ code: 'context_version_conflict', status: 409 });

        // CAS match increments version and saves revision
        const pIndex2 = await contextStore.putContextDoc(alice.id, 'personal', alice.id, 'index', {
            content: 'Always answer in Chinese, UTC+8, concise bullets.',
            expectedVersion: 1,
        });
        expect(pIndex2.version).toBe(2);
        const revs = await contextStore.listContextRevisions(alice.id, 'personal', alice.id, 'index');
        expect(revs.length).toBeGreaterThanOrEqual(1);

        await contextStore.putContextDoc(alice.id, 'personal', alice.id, 'coding-style', {
            title: 'Coding Style',
            content: 'Prefer pure functions and small modules.',
        });

        // Non-admin Bob cannot edit org context; admin Alice can
        await expect(contextStore.putContextDoc(bob.id, 'org', org.id, 'index', {
            content: 'Unauthorized',
        })).rejects.toMatchObject({ code: 'org_admin_required', status: 403 });

        await contextStore.putContextDoc(alice.id, 'org', org.id, 'index', {
            title: 'Acme Handbook',
            content: 'Production deploys require PR review and CI green.',
        });
        await contextStore.putContextDoc(alice.id, 'org', org.id, 'infra', {
            title: 'Infra Topology',
            content: 'AWS EKS + Aliyun EAS.',
        });

        // Effective context merges Org + Personal with sub-doc indexes and stable versionHash
        const eff1 = await contextStore.getEffectiveContext(alice.id);
        expect(eff1.orgs).toHaveLength(1);
        expect(eff1.orgs[0].indexContent).toContain('Production deploys');
        expect(eff1.orgs[0].subDocs.map(d => d.slug)).toEqual(['infra']);
        expect(eff1.personal?.indexContent).toContain('UTC+8');
        expect(eff1.personal?.subDocs.map(d => d.slug)).toEqual(['coding-style']);

        const eff2 = await contextStore.getEffectiveContext(alice.id);
        expect(eff2.versionHash).toBe(eff1.versionHash);

        // Changing org context changes versionHash for Bob too
        const bobEffBefore = await contextStore.getEffectiveContext(bob.id);
        await contextStore.putContextDoc(alice.id, 'org', org.id, 'index', {
            content: 'Updated Acme Handbook v2.',
            expectedVersion: 2,
        });
        const bobEffAfter = await contextStore.getEffectiveContext(bob.id);
        expect(bobEffAfter.versionHash).not.toBe(bobEffBefore.versionHash);
    });

    it('routes OrgAgents across multi-machine host pools, dispatches @mentions, enforces chain depth 3 & idempotent replies', async () => {
        const org = await orgStore.resolveOrgBySlugOrId(alice.id, 'acme');
        await createMachine(alice.id, 'm-primary', false); // offline
        await createMachine(alice.id, 'm-backup', true); // online
        await createMachine(bob.id, 'm-bob-1', true); // online

        const aliceAgent = await roomStore.createOrgAgent(alice.id, org.id, {
            handle: 'infra-bot',
            callerScope: 'org_members', acceptMode: 'auto', policyConfigured: true,
            displayName: 'Infra Bot',
            harness: 'claude',
            machineIds: ['m-primary', 'm-backup'],
            offlinePolicy: 'fallback',
            permissionTier: 'readonly',
        });
        expect(aliceAgent.online).toBe(true);
        expect(aliceAgent.activeMachineId).toBe('m-backup');

        const bobAgent = await roomStore.createOrgAgent(bob.id, org.id, {
            handle: 'review-bot',
            callerScope: 'org_members', acceptMode: 'auto', policyConfigured: true,
            displayName: 'Review Bot',
            harness: 'codex',
            machineIds: ['m-bob-1'],
            offlinePolicy: 'queue',
            permissionTier: 'owner_gated',
        });

        const room = await roomStore.createOrgRoom(alice.id, org.id, {
            name: 'Release War Room',
            visibility: 'org',
            agentIds: [aliceAgent.id, bobAgent.id],
        });

        // Code block @review-bot should be ignored; only @infra-bot dispatched
        const posted = await roomStore.postOrgRoomMessage(bob.id, room.id, {
            body: 'Hey @infra-bot check prod! Ignoring `@review-bot` in code block and bob@acme.com.',
        });
        expect(posted.dispatches).toHaveLength(1);
        expect(posted.dispatches[0].agentId).toBe(aliceAgent.id);
        // Primary is offline -> fallback picked m-backup!
        expect(posted.dispatches[0].targetMachineId).toBe('m-backup');
        expect(posted.dispatches[0].status).toBe('queued');
        expect(posted.dispatches[0].chainDepth).toBe(1);

        // Daemon on m-backup claims dispatch
        const claimed = await roomStore.claimOrgRoomDispatches(alice.id, 'm-backup', 4);
        expect(claimed).toHaveLength(1);
        expect(claimed[0].dispatchId).toBe(posted.dispatches[0].id);

        // Bind dedicated room session -> org members get read-only access to the work-card session!
        const roomSessionId = await createSession(alice, 'infra-bot-war-room');
        await roomStore.bindOrgRoomDispatchSession(alice.id, claimed[0].dispatchId, roomSessionId, 'm-backup');
        expect(await shares.resolveSessionAccess(bob.id, roomSessionId)).toMatchObject({
            kind: 'org',
            ownerId: alice.id,
            role: 'viewer',
            orgId: org.id,
        });

        // Agent replies via MCP org_room_post mentioning @review-bot (depth 1 -> 2)
        const mcpReply = await roomStore.postOrgRoomMessageFromSession(alice.id, roomSessionId, {
            body: 'Prod is green. @review-bot please double check diff.',
        });
        expect(mcpReply.message.senderKind).toBe('agent');

        // Completing dispatch with replyBody afterwards is idempotent (no duplicate message!)
        const completed = await roomStore.completeOrgRoomDispatch(alice.id, claimed[0].dispatchId, {
            replyBody: 'Duplicate fallback text that must be ignored',
        });
        expect(completed.alreadyCompleted).toBe(true);

        // Chain depth guard: depth 2 (bobAgent) -> mentions @infra-bot -> creates depth 3 dispatch
        const d2 = (await roomStore.claimOrgRoomDispatches(bob.id, 'm-bob-1', 4))[0];
        expect(d2.chainDepth).toBe(2);
        await roomStore.completeOrgRoomDispatch(bob.id, d2.dispatchId, {
            replyBody: 'Checking @infra-bot ping 3',
        });

        // Depth 3 (aliceAgent) -> mentions @review-bot -> HALTED (0 dispatches + system message)
        const d3 = (await roomStore.claimOrgRoomDispatches(alice.id, 'm-backup', 4))[0];
        expect(d3.chainDepth).toBe(3);
        await roomStore.completeOrgRoomDispatch(alice.id, d3.dispatchId, {
            replyBody: 'Ping @review-bot depth 4 should halt',
        });

        // No depth-4 dispatch should be queued for bob's machine
        const d4 = await roomStore.claimOrgRoomDispatches(bob.id, 'm-bob-1', 4);
        expect(d4).toHaveLength(0);

        const detail = await roomStore.getOrgRoomDetail(alice.id, room.id);
        const haltNotice = detail.messages.find(m => m.senderKind === 'system');
        expect(haltNotice).toBeDefined();
    });

    it('queues dispatches when offlinePolicy=queue and drains them when the machine comes online', async () => {
        const org = await orgStore.resolveOrgBySlugOrId(alice.id, 'acme');
        await createMachine(carol.id, 'm-carol-offline', false);
        const queuedAgent = await roomStore.createOrgAgent(carol.id, org.id, {
            handle: 'carol-gpu',
            displayName: 'Carol GPU',
            harness: 'claude',
            machineIds: ['m-carol-offline'],
            offlinePolicy: 'queue',
            permissionTier: 'readonly',
        });

        const room = await roomStore.createOrgRoom(carol.id, org.id, {
            name: 'Private Lab',
            visibility: 'private',
            agentIds: [queuedAgent.id],
        });

        // Bob is not in this private room -> 403
        await expect(roomStore.getOrgRoomDetail(bob.id, room.id)).rejects.toMatchObject({
            code: 'room_access_denied',
            status: 403,
        });

        const posted = await roomStore.postOrgRoomMessage(carol.id, room.id, {
            body: '@carol-gpu run eval when GPU wakes up',
        });
        expect(posted.dispatches).toHaveLength(1);
        expect(posted.dispatches[0].status).toBe('offline_queued');
        expect(posted.dispatches[0].targetMachineId).toBe('m-carol-offline');

        // Machine comes online and polls -> offline_queued dispatch is claimed!
        await db.machine.update({ where: { id: 'm-carol-offline' }, data: { active: true } });
        const claimed = await roomStore.claimOrgRoomDispatches(carol.id, 'm-carol-offline', 4);
        expect(claimed).toHaveLength(1);
        expect(claimed[0].dispatchId).toBe(posted.dispatches[0].id);
    });

    it('tracks per-room unread counts, marks read, and sends throttled device push notifications on mentions/replies', async () => {
        const org = await orgStore.resolveOrgBySlugOrId(alice.id, 'acme');
        const room = await roomStore.createOrgRoom(alice.id, org.id, {
            name: 'Push & Unread Test',
            visibility: 'org',
        });
        await roomStore.addOrgRoomParticipant(alice.id, room.id, { kind: 'human', accountId: bob.id });

        // Alice posts -> Bob has 1 unread, Alice has 0 unread, Bob gets a push (Alice does not)
        await roomStore.postOrgRoomMessage(alice.id, room.id, { body: 'Release is live!' });
        await new Promise((r) => setTimeout(r, 30));

        const bobRooms = await roomStore.listOrgRooms(bob.id, org.id);
        expect(bobRooms.find(r => r.id === room.id)?.unreadCount).toBe(1);
        const aliceRooms = await roomStore.listOrgRooms(alice.id, org.id);
        expect(aliceRooms.find(r => r.id === room.id)?.unreadCount).toBe(0);

        const bobOrgs = await orgStore.listUserOrgs(bob.id);
        expect((bobOrgs.find(o => o.id === org.id)?.unreadCount ?? 0)).toBeGreaterThanOrEqual(1);
        expect(pushed.some(p => p.userId === bob.id && p.title.includes('Push & Unread Test'))).toBe(true);
        expect(pushed.some(p => p.userId === alice.id)).toBe(false);

        // Bob marks room read -> unread drops to 0
        const beforeRead = bobRooms.find(r => r.id === room.id)!.lastMessageSeq!;
        expect(beforeRead).toBeGreaterThan(0);
        await Promise.all([beforeRead, Math.max(0, beforeRead - 1)].map(seq =>
            roomStore.markOrgRoomRead(bob.id, room.id, seq)));
        expect(await roomStore.markOrgRoomRead(bob.id, room.id, 0)).toEqual({ ok: true, lastReadSeq: beforeRead });
        const bobRoomsAfter = await roomStore.listOrgRooms(bob.id, org.id);
        expect(bobRoomsAfter.find(r => r.id === room.id)?.unreadCount).toBe(0);
    });

    it('B-1040: preserves boundSessionId on repeat dispatches, reports live progress/steps, includes roomRoster, and supports cancel + retry', async () => {
        const org = await orgStore.resolveOrgBySlugOrId(alice.id, 'acme');
        await createMachine(alice.id, 'm-alice-b1040', true);
        const agent = await roomStore.createOrgAgent(alice.id, org.id, {
            handle: 'watch-bot',
            callerScope: 'org_members', acceptMode: 'auto', policyConfigured: true,
            displayName: 'Watch Bot',
            description: 'Checks staging logs',
            harness: 'claude',
            machineIds: ['m-alice-b1040'],
            offlinePolicy: 'fallback',
            permissionTier: 'readonly',
        });
        const room = await roomStore.createOrgRoom(alice.id, org.id, {
            name: 'Live Watch Lab',
            visibility: 'org',
            agentIds: [agent.id],
            memberAccountIds: [bob.id],
        });

        // First dispatch: bind a live session
        const first = await roomStore.postOrgRoomMessage(bob.id, room.id, { body: '@watch-bot check latency' });
        expect(first.dispatches).toHaveLength(1);
        const claimed1 = await roomStore.claimOrgRoomDispatches(alice.id, 'm-alice-b1040', 4);
        expect(claimed1).toHaveLength(1);
        expect(claimed1[0].roomRoster?.some((r) => r.kind === 'agent' && r.handle === 'watch-bot' && r.description === 'Checks staging logs')).toBe(true);
        expect(claimed1[0].roomRoster?.some((r) => r.kind === 'human')).toBe(true);

        const sess = await db.session.create({
            data: {
                tag: 'watch-bot-sess',
                accountId: alice.id,
                metadata: '{}',
                active: true,
            },
        });
        await roomStore.bindOrgRoomDispatchSession(alice.id, first.dispatches[0].id, sess.id, 'm-alice-b1040');

        // Report intermediate progress & awaiting_input from daemon / MCP
        const prog1 = await roomStore.reportOrgRoomDispatchProgress(alice.id, first.dispatches[0].id, {
            phase: 'tool',
            statusText: 'Reading staging logs',
            sessionId: sess.id,
        });
        expect(prog1.dispatch.status).toBe('running');
        expect(prog1.dispatch.steps?.map((s) => s.text)).toContain('Reading staging logs');

        const prog2 = await roomStore.postOrgRoomStatusFromSession(alice.id, sess.id, {
            roomId: room.id,
            phase: 'awaiting_input',
            statusText: 'Confirm restart staging pod?',
        });
        expect(prog2.dispatch?.status).toBe('awaiting_input');

        const midDetail = await roomStore.getOrgRoomDetail(bob.id, room.id);
        const liveCard = midDetail.activeDispatches.find((d) => d.id === first.dispatches[0].id);
        expect(liveCard?.status).toBe('awaiting_input');
        expect(liveCard?.sessionId).toBe(sess.id);
        expect(liveCard?.steps?.length).toBeGreaterThanOrEqual(2);

        // Complete first turn
        await roomStore.completeOrgRoomDispatch(alice.id, first.dispatches[0].id, {
            replyBody: 'Latency p99 is 42ms.',
            linkedSessionId: sess.id,
        });

        // Second dispatch: MUST immediately carry reused boundSessionId (never null!)
        const second = await roomStore.postOrgRoomMessage(bob.id, room.id, { body: '@watch-bot check again' });
        expect(second.dispatches).toHaveLength(1);
        expect(second.dispatches[0].sessionId).toBe(sess.id);

        // Cancel active dispatch and verify retry works on cancelled dispatches
        const cancelled = await roomStore.cancelOrgRoomDispatch(bob.id, room.id, second.dispatches[0].id, 'No longer needed');
        expect(cancelled.status).toBe('cancelled');
        const retried = await roomStore.retryOrgRoomDispatch(bob.id, room.id, second.dispatches[0].id);
        expect(retried.status).toBe('queued');
        expect(retried.sessionId).toBe(sess.id);
    });
});
