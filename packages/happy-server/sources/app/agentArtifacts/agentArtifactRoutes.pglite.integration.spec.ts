import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fastify, { type FastifyInstance } from 'fastify';
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from 'fastify-type-provider-zod';
import { mkdtempSync, rmSync } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PrismaClient } from '@prisma/client';
import {
    AgentArtifactListResponseSchema,
    AgentArtifactPublicViewSchema,
    AgentArtifactShareLinkCreateResponseSchema,
    AgentArtifactSummarySchema,
    AgentArtifactUpdateBodySchema,
    AgentArtifactVersionListResponseSchema,
    AgentArtifactVersionSchema,
    AgentArtifactWriteResponseSchema,
} from '@slopus/happy-wire';
import type { Fastify } from '@/app/api/types';

/**
 * B-994 Artifacts v2 server on PGlite: the real migrations, the real auth
 * decorator (login vs machine tokens), the real `/v2` routes through
 * `app.inject`, and the v1 `/v1/artifacts` routes registered beside them.
 */
// PGlite + 8 MB bodies are slow on a loaded runner; the default 5 s is not about correctness here.
describe('B-994 /v2/artifacts (pglite, real routes)', { timeout: 60_000 }, () => {
    const root = mkdtempSync(join(tmpdir(), 'vh-agent-artifacts-'));
    let db: PrismaClient;
    let app: FastifyInstance;
    let owner = '';
    let other = '';
    let human = '';
    let machine = '';
    let sessionToken = '';
    let otherHuman = '';
    let crypto: typeof import('@/app/session/sessionCrypto');
    let ownerKey: { publicKey: Uint8Array };
    const updates: Array<{ userId: string; body: Record<string, unknown> }> = [];

    const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
    /** Opaque bundle with the right layout (routes never decrypt owner writes). */
    const fakeBundle = (bytes: number) => { const b = randomBytes(bytes); b[0] = 0; return b; };
    const fakeDek = () => { const b = randomBytes(105); b[0] = 0; return b; };

    function sealed(title: string, content: string) {
        const dek = randomBytes(32);
        return {
            dek,
            dataEncryptionKey: b64(crypto.wrapDataEncryptionKey(dek, ownerKey.publicKey)),
            header: b64(crypto.encryptWithDataKey({ v: 1, title }, dek)),
            body: (text = content) => b64(crypto.encryptWithDataKey({ v: 1, kind: 'html', encoding: 'utf8', content: text }, dek)),
        };
    }

    const call = async (method: string, url: string, body?: unknown, token = human, headers: Record<string, string> = {}) => {
        const res = await app.inject({
            method: method as any,
            url,
            headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
            ...(body !== undefined ? { payload: body as any } : {}),
        });
        return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null, headers: res.headers };
    };

    async function create(opts: { token?: string; id?: string; sessionId?: string; bodyBytes?: number } = {}) {
        const id = opts.id ?? randomUUID();
        const res = await call('POST', '/v2/artifacts', {
            id,
            ...(opts.sessionId ? { sessionId: opts.sessionId } : {}),
            dataEncryptionKey: b64(fakeDek()),
            header: b64(fakeBundle(60)),
            kind: 'html',
            sizeBytes: 10,
            body: b64(fakeBundle(opts.bodyBytes ?? 100)),
        }, opts.token ?? human);
        return { id, ...res };
    }

    const publish = (id: string, expectedVersion: number, extra: Record<string, unknown> = {}, token = human) =>
        call('POST', `/v2/artifacts/${id}/versions`, { expectedVersion, kind: 'markdown', sizeBytes: 5, body: b64(fakeBundle(80)), ...extra }, token);

    const withEnv = async (env: Record<string, string | undefined>, work: () => Promise<void>) => {
        const prior = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
        for (const [k, v] of Object.entries(env)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
        try { await work(); } finally { for (const [k, v] of Object.entries(prior)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
    };

    beforeAll(async () => {
        process.env.DB_PROVIDER = 'pglite'; process.env.PGLITE_DIR = join(root, 'db');
        process.env.HANDY_MASTER_SECRET = 'agent-artifacts-integration-test-only';
        process.env.MAX_AGENT_ARTIFACT_WRITES_PER_ACCOUNT_PER_MINUTE = '0';
        delete process.env.OWNER_GUARD_MODE;
        delete process.env.AGENT_ARTIFACT_VERSIONS_KEPT;
        const { runMigrations } = await import('../../standalone');
        await runMigrations({ pgliteDir: process.env.PGLITE_DIR, migrationsDir: join(process.cwd(), 'prisma/migrations') });
        await (await import('@/modules/encrypt')).initEncrypt();
        const { auth } = await import('@/app/auth/auth');
        await auth.init();
        ({ db } = await import('@/storage/db'));
        crypto = await import('@/app/session/sessionCrypto');
        const { upsertAccountSecret } = await import('@/app/auth/accountSecrets');
        const { eventRouter } = await import('@/app/events/eventRouter');
        vi.spyOn(eventRouter, 'emitUpdate').mockImplementation(({ userId, payload }) => { updates.push({ userId, body: payload.body }); });

        owner = (await db.account.create({ data: { publicKey: 'pk-artifact-owner', firstName: 'Ada', username: 'ada' } })).id;
        other = (await db.account.create({ data: { publicKey: 'pk-artifact-other' } })).id;
        const secret = Buffer.alloc(32, 7).toString('base64url');
        await upsertAccountSecret(db, owner, secret);
        ownerKey = crypto.contentKeyPairFromSecret(crypto.decodeAccountSecret(secret));
        human = (await auth.createLoginToken(owner)).token;
        otherHuman = (await auth.createLoginToken(other)).token;
        machine = await auth.createToken(owner);
        sessionToken = await auth.createToken(owner, { session: 'b994-session-token' });

        const { enableAuthentication } = await import('@/app/api/utils/enableAuthentication');
        const { agentArtifactRoutes } = await import('@/app/api/routes/agentArtifactRoutes');
        const { agentArtifactPublicRoutes } = await import('@/app/api/routes/agentArtifactPublicRoutes');
        const { artifactsRoutes } = await import('@/app/api/routes/artifactsRoutes');
        app = fastify({ bodyLimit: 1024 * 1024 });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        const typed = app.withTypeProvider<ZodTypeProvider>() as unknown as Fastify;
        enableAuthentication(typed);
        artifactsRoutes(typed);
        agentArtifactRoutes(typed);
        agentArtifactPublicRoutes(typed);
        await app.ready();
    }, 60_000);

    afterAll(async () => {
        await app?.close();
        await db?.$disconnect();
        rmSync(root, { recursive: true, force: true });
    });

    beforeEach(() => { updates.length = 0; });

    describe('create, read, idempotency', () => {
        it('creates v1, lists it with the wire shapes, and emits one agent-artifact update with the version', async () => {
            const session = await db.session.create({ data: { accountId: owner, tag: randomUUID(), metadata: 'm' } });
            const created = await create({ sessionId: session.id });
            expect(created.status, JSON.stringify(created.body)).toBe(200);
            const write = AgentArtifactWriteResponseSchema.parse(created.body);
            expect(write).toMatchObject({ created: true, prunedVersions: [], version: { version: 1, kind: 'html', sizeBytes: 10, sessionId: session.id } });
            expect(write.artifact).toMatchObject({ id: created.id, sessionId: session.id, latestVersion: 1, headerVersion: 1, activeShareLinks: 0 });

            expect(updates).toHaveLength(1);
            const update = AgentArtifactUpdateBodySchema.parse(updates[0].body);
            expect(update).toMatchObject({ t: 'agent-artifact', artifact: { id: created.id }, version: { version: 1 } });
            expect(updates[0].userId).toBe(owner);

            const one = await call('GET', `/v2/artifacts/${created.id}`);
            expect(AgentArtifactSummarySchema.parse(one.body).id).toBe(created.id);
            const bySession = AgentArtifactListResponseSchema.parse((await call('GET', `/v2/artifacts?sessionId=${session.id}`)).body);
            expect(bySession.items.map((a) => a.id)).toEqual([created.id]);
            const version = AgentArtifactVersionSchema.parse((await call('GET', `/v2/artifacts/${created.id}/versions/1`)).body);
            expect(version.body.length).toBeGreaterThan(0);
        });

        it('a replay of the same id is created:false and writes nothing; another account gets 409 id_conflict', async () => {
            const first = await create();
            updates.length = 0;
            const replay = await create({ id: first.id });
            expect(replay.status).toBe(200);
            expect(replay.body).toMatchObject({ created: false, prunedVersions: [], version: { version: 1 }, artifact: { id: first.id, latestVersion: 1 } });
            expect(await db.agentArtifactVersion.count({ where: { artifactId: first.id } })).toBe(1);
            expect(updates).toHaveLength(0);
            const foreign = await create({ id: first.id, token: otherHuman });
            expect(foreign).toMatchObject({ status: 409, body: { error: 'agent_artifact_id_conflict' } });
        });

        it("another account's artifact is 404 not_found on every read and write", async () => {
            const mine = await create();
            for (const [method, url, body] of [
                ['GET', `/v2/artifacts/${mine.id}`, undefined],
                ['GET', `/v2/artifacts/${mine.id}/versions`, undefined],
                ['GET', `/v2/artifacts/${mine.id}/versions/1`, undefined],
                ['DELETE', `/v2/artifacts/${mine.id}`, undefined],
                ['PATCH', `/v2/artifacts/${mine.id}`, { header: b64(fakeBundle(40)), expectedHeaderVersion: 1 }],
                ['POST', `/v2/artifacts/${mine.id}/versions`, { expectedVersion: 1, kind: 'html', sizeBytes: 1, body: b64(fakeBundle(40)) }],
            ] as const) {
                expect(await call(method, url, body, otherHuman), `${method} ${url}`).toMatchObject({ status: 404, body: { error: 'agent_artifact_not_found' } });
            }
            expect((await call('GET', '/v2/artifacts', undefined, otherHuman)).body.items.map((a: any) => a.id)).not.toContain(mine.id);
        });

        it('rejects invalid bodies as 400 agent_artifact_invalid, a > 8 MB bundle as 413 too_large, and needs a login', async () => {
            for (const body of [
                {},
                { id: 'not-a-uuid', dataEncryptionKey: 'AA==', header: 'AA==', kind: 'html', sizeBytes: 1, body: 'AA==' },
                { id: randomUUID(), dataEncryptionKey: b64(fakeDek()), header: b64(fakeBundle(40)), kind: 'pdf', sizeBytes: 1, body: b64(fakeBundle(40)) },
                { id: randomUUID(), dataEncryptionKey: b64(fakeDek()), header: b64(fakeBundle(40)), kind: 'html', sizeBytes: 1, body: b64(fakeBundle(40)), extra: 1 },
                // Not a version-0 bundle / wrapped DEK.
                { id: randomUUID(), dataEncryptionKey: b64(fakeDek()), header: b64(fakeBundle(40)), kind: 'html', sizeBytes: 1, body: b64(Buffer.from([1, 2, 3])) },
                { id: randomUUID(), dataEncryptionKey: b64(randomBytes(20)), header: b64(fakeBundle(40)), kind: 'html', sizeBytes: 1, body: b64(fakeBundle(40)) },
            ]) {
                expect(await call('POST', '/v2/artifacts', body), JSON.stringify(body).slice(0, 80)).toMatchObject({ status: 400, body: { error: 'agent_artifact_invalid' } });
            }
            const malformed = await app.inject({ method: 'POST', url: '/v2/artifacts', headers: { authorization: `Bearer ${human}`, 'content-type': 'application/json' }, payload: '{nope' });
            expect([malformed.statusCode, JSON.parse(malformed.body)]).toEqual([400, { error: 'agent_artifact_invalid' }]);
            const max = await create({ bodyBytes: 8 * 1024 * 1024 });
            expect(max.status, JSON.stringify(max.body)).toBe(200);
            expect((await db.agentArtifactVersion.findUniqueOrThrow({ where: { artifactId_version: { artifactId: max.id, version: 1 } } })).body.byteLength).toBe(8 * 1024 * 1024);
            await call('DELETE', `/v2/artifacts/${max.id}`);
            const big = await create({ bodyBytes: 8 * 1024 * 1024 + 1 });
            expect(big).toMatchObject({ status: 413, body: { error: 'agent_artifact_too_large' } });
            expect(await db.agentArtifact.count({ where: { id: big.id } })).toBe(0);
            expect((await call('GET', '/v2/artifacts', undefined, '')).status).toBe(401);
        });

        it('drops a session id the account does not own; deleting the owned session keeps the artifact with sessionId null', async () => {
            const foreignSession = await db.session.create({ data: { accountId: other, tag: randomUUID(), metadata: 'm' } });
            const dropped = await create({ sessionId: foreignSession.id });
            expect(dropped.body.artifact.sessionId).toBeNull();
            const session = await db.session.create({ data: { accountId: owner, tag: randomUUID(), metadata: 'm' } });
            const kept = await create({ sessionId: session.id });
            await db.session.delete({ where: { id: session.id } });
            expect((await call('GET', `/v2/artifacts/${kept.id}`)).body).toMatchObject({ id: kept.id, sessionId: null });
        });

        it('paginates newest first with an opaque cursor', async () => {
            const fresh = (await db.account.create({ data: { publicKey: `pk-${randomUUID()}` } })).id;
            const { auth } = await import('@/app/auth/auth');
            const token = (await auth.createLoginToken(fresh)).token;
            const ids: string[] = [];
            for (let i = 0; i < 5; i++) ids.push((await create({ token })).id);
            const seen: string[] = [];
            let cursor: string | null = null;
            do {
                const page = AgentArtifactListResponseSchema.parse((await call('GET', `/v2/artifacts?limit=2${cursor ? `&cursor=${cursor}` : ''}`, undefined, token)).body);
                seen.push(...page.items.map((a) => a.id));
                cursor = page.nextCursor;
            } while (cursor);
            expect(seen).toEqual([...ids].reverse());
            expect(await call('GET', '/v2/artifacts?cursor=garbage', undefined, token)).toMatchObject({ status: 400, body: { error: 'agent_artifact_invalid' } });
            expect((await call('GET', '/v2/artifacts?limit=201', undefined, token)).status).toBe(400);
        });
    });

    describe('versions and optimistic locks', () => {
        it('expectedVersion stale → 409 version_mismatch with currentVersion; nothing written', async () => {
            const { id } = await create();
            expect((await publish(id, 1)).status).toBe(200);
            const stale = await publish(id, 1);
            expect(stale).toMatchObject({ status: 409, body: { error: 'agent_artifact_version_mismatch', currentVersion: 2 } });
            expect(await db.agentArtifactVersion.count({ where: { artifactId: id } })).toBe(2);
        });

        it('rename: PATCH bumps headerVersion and emits; a stale one is 409 header_version_mismatch; publish+rename checks both', async () => {
            const { id } = await create();
            updates.length = 0;
            const renamed = await call('PATCH', `/v2/artifacts/${id}`, { header: b64(fakeBundle(70)), expectedHeaderVersion: 1 });
            expect(renamed.status).toBe(200);
            expect(AgentArtifactSummarySchema.parse(renamed.body)).toMatchObject({ headerVersion: 2, latestVersion: 1 });
            expect(AgentArtifactUpdateBodySchema.parse(updates[0].body)).toMatchObject({ t: 'agent-artifact', artifact: { headerVersion: 2 } });
            expect(updates[0].body).not.toHaveProperty('version');
            expect(await call('PATCH', `/v2/artifacts/${id}`, { header: b64(fakeBundle(70)), expectedHeaderVersion: 1 }))
                .toMatchObject({ status: 409, body: { error: 'agent_artifact_header_version_mismatch', currentHeaderVersion: 2 } });
            expect(await publish(id, 1, { header: b64(fakeBundle(70)), expectedHeaderVersion: 1 }))
                .toMatchObject({ status: 409, body: { error: 'agent_artifact_header_version_mismatch', currentHeaderVersion: 2 } });
            expect((await publish(id, 1, { header: b64(fakeBundle(70)) })).status).toBe(400);
            const both = await publish(id, 1, { header: b64(fakeBundle(70)), expectedHeaderVersion: 2 });
            expect(both.body.artifact).toMatchObject({ latestVersion: 2, headerVersion: 3, kind: 'markdown', sizeBytes: 5 });
        });

        it('keeps the latest 20: v19 and v20 prune nothing, v21 prunes v1 (404 version_not_found after)', async () => {
            const { id } = await create();
            const pruned: Record<number, number[]> = {};
            for (let v = 2; v <= 21; v++) {
                const res = await publish(id, v - 1);
                expect(res.status, JSON.stringify(res.body)).toBe(200);
                expect(res.body.version.version).toBe(v);
                pruned[v] = res.body.prunedVersions;
            }
            expect(pruned[19]).toEqual([]);
            expect(pruned[20]).toEqual([]);
            expect(pruned[21]).toEqual([1]);
            const list = AgentArtifactVersionListResponseSchema.parse((await call('GET', `/v2/artifacts/${id}/versions`)).body);
            expect(list.items.map((v) => v.version)).toEqual(Array.from({ length: 20 }, (_, i) => 21 - i));
            expect(await call('GET', `/v2/artifacts/${id}/versions/1`)).toMatchObject({ status: 404, body: { error: 'agent_artifact_version_not_found' } });
            expect((await call('GET', `/v2/artifacts/${id}/versions/2`)).status).toBe(200);
        });

        it('two concurrent publishes on the same expectedVersion: exactly one wins, the other is 409 with currentVersion', async () => {
            const { id } = await create();
            const results = await Promise.all([publish(id, 1), publish(id, 1)]);
            expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
            expect(results.find((r) => r.status === 409)!.body).toEqual({ error: 'agent_artifact_version_mismatch', currentVersion: 2 });
            expect(await db.agentArtifactVersion.count({ where: { artifactId: id } })).toBe(2);
        });

        it('a request over the route body limit is 413 agent_artifact_too_large (Fastify limit, wire code)', async () => {
            const { AGENT_ARTIFACT_WRITE_BODY_LIMIT } = await import('@/app/api/routes/agentArtifactRoutes');
            const res = await app.inject({
                method: 'POST', url: '/v2/artifacts',
                headers: { authorization: `Bearer ${human}`, 'content-type': 'application/json' },
                payload: JSON.stringify({ pad: 'A'.repeat(AGENT_ARTIFACT_WRITE_BODY_LIMIT) }),
            });
            expect([res.statusCode, JSON.parse(res.body)]).toEqual([413, { error: 'agent_artifact_too_large' }]);
        });

        it('AGENT_ARTIFACT_VERSIONS_KEPT=2 keeps two', async () => {
            await withEnv({ AGENT_ARTIFACT_VERSIONS_KEPT: '2' }, async () => {
                const { id } = await create();
                expect((await publish(id, 1)).body.prunedVersions).toEqual([]);
                expect((await publish(id, 2)).body.prunedVersions).toEqual([1]);
                expect((await call('GET', `/v2/artifacts/${id}/versions`)).body.items.map((v: any) => v.version)).toEqual([3, 2]);
            });
        });

        it('D3: machine and session tokens cannot delete (403 owner_login_required, artifact kept); the Web login can', async () => {
            const { id } = await create();
            updates.length = 0;
            for (const token of [machine, sessionToken]) {
                expect(await call('DELETE', `/v2/artifacts/${id}`, undefined, token)).toMatchObject({ status: 403, body: { error: 'owner_login_required' } });
            }
            expect(await db.agentArtifact.count({ where: { id } })).toBe(1);
            expect(await db.agentArtifactVersion.count({ where: { artifactId: id } })).toBe(1);
            expect(updates).toHaveLength(0);
            expect(await call('DELETE', `/v2/artifacts/${id}`, undefined, human)).toMatchObject({ status: 200, body: { ok: true } });
            expect(await db.agentArtifact.count({ where: { id } })).toBe(0);
        });

        it('delete cascades versions, links and opens, emits agent-artifact-delete, then 404', async () => {
            const { id } = await create();
            const link = await call('POST', `/v2/artifacts/${id}/share-links`, {});
            expect(link.status).toBe(200);
            updates.length = 0;
            expect(await call('DELETE', `/v2/artifacts/${id}`)).toMatchObject({ status: 200, body: { ok: true } });
            expect(updates.map((u) => u.body)).toEqual([{ t: 'agent-artifact-delete', artifactId: id }]);
            expect(await db.agentArtifactVersion.count({ where: { artifactId: id } })).toBe(0);
            expect(await db.agentArtifactShareLink.count({ where: { artifactId: id } })).toBe(0);
            expect((await call('DELETE', `/v2/artifacts/${id}`)).status).toBe(404);
        });
    });

    describe('quota (agent_artifact, separate from v1 artifact)', () => {
        let token = '';
        let account = '';
        beforeEach(async () => {
            account = (await db.account.create({ data: { publicKey: `pk-${randomUUID()}` } })).id;
            const { auth } = await import('@/app/auth/auth');
            token = (await auth.createLoginToken(account)).token;
        });

        it('count: MAX_AGENT_ARTIFACTS_PER_ACCOUNT=2 → the third create is 429 count_quota; a replay still succeeds', async () => {
            await withEnv({ MAX_AGENT_ARTIFACTS_PER_ACCOUNT: '2' }, async () => {
                const a = await create({ token });
                await create({ token });
                expect(await create({ token })).toMatchObject({ status: 429, body: { error: 'agent_artifact_count_quota_exceeded' } });
                expect((await create({ token, id: a.id })).body.created).toBe(false);
            });
        });

        it('bytes: every retained version counts; over the limit is 413 bytes_quota; v1 writes are unaffected', async () => {
            // create = DEK 105 + header 60 + body 100 = 265 bytes; each publish adds an 80-byte body.
            await withEnv({ MAX_AGENT_ARTIFACT_BYTES_PER_ACCOUNT: '425' }, async () => {
                const { id } = await create({ token });
                expect((await publish(id, 1, {}, token)).status).toBe(200);   // 345
                expect((await publish(id, 2, {}, token)).status).toBe(200);   // 425
                expect(await publish(id, 3, {}, token)).toMatchObject({ status: 413, body: { error: 'agent_artifact_bytes_quota_exceeded' } });
                const v1 = await call('POST', '/v1/artifacts', { id: randomUUID(), header: b64(randomBytes(500)), body: b64(randomBytes(500)), dataEncryptionKey: b64(randomBytes(32)) }, token);
                expect(v1.status, JSON.stringify(v1.body)).toBe(200);
            });
        });

        it('pruning frees bytes: at the cap, a publish that prunes an equal-size version passes', async () => {
            await withEnv({ MAX_AGENT_ARTIFACT_BYTES_PER_ACCOUNT: '345', AGENT_ARTIFACT_VERSIONS_KEPT: '2' }, async () => {
                const { id } = await create({ token, bodyBytes: 80 });   // 245
                expect((await publish(id, 1, {}, token)).status).toBe(200); // 325
                const third = await publish(id, 2, {}, token);           // +80 −80 (v1 pruned) = 325
                expect(third.status, JSON.stringify(third.body)).toBe(200);
                expect(third.body.prunedVersions).toEqual([1]);
            });
        });

        it('rate: MAX_AGENT_ARTIFACT_WRITES_PER_ACCOUNT_PER_MINUTE=2 → the third write is 429 rate_quota', async () => {
            await withEnv({ MAX_AGENT_ARTIFACT_WRITES_PER_ACCOUNT_PER_MINUTE: '2' }, async () => {
                const { id } = await create({ token });
                expect((await publish(id, 1, {}, token)).status).toBe(200);
                expect(await publish(id, 2, {}, token)).toMatchObject({ status: 429, body: { error: 'agent_artifact_rate_quota_exceeded' } });
            });
        });
    });

    describe('share links (human only) and the public routes', () => {
        const SECRET_HEADER = 'x-share-secret';

        async function sealedArtifact(title = 'Weekly board', content = '<h1>hello</h1>') {
            const id = randomUUID();
            const s = sealed(title, content);
            const res = await call('POST', '/v2/artifacts', { id, dataEncryptionKey: s.dataEncryptionKey, header: s.header, kind: 'html', sizeBytes: content.length, body: s.body() });
            expect(res.status, JSON.stringify(res.body)).toBe(200);
            return { id, s };
        }
        const open = (linkId: string, secret: string, suffix = '', ua = 'Mozilla/5.0') =>
            call('GET', `/v2/public/artifact-links/${linkId}${suffix}`, undefined, '', { [SECRET_HEADER]: secret, 'user-agent': ua });

        it('machine tokens get 403 owner_login_required on every share-link route; nothing is created', async () => {
            const { id } = await sealedArtifact();
            const refused = { status: 403, body: { error: 'owner_login_required' } };
            expect(await call('POST', `/v2/artifacts/${id}/share-links`, {}, machine)).toMatchObject(refused);
            expect(await call('GET', `/v2/artifacts/${id}/share-links`, undefined, machine)).toMatchObject(refused);
            expect(await call('DELETE', `/v2/artifacts/${id}/share-links/x`, undefined, machine)).toMatchObject(refused);
            expect(await call('GET', '/v2/artifact-share-links', undefined, machine)).toMatchObject(refused);
            expect(await db.agentArtifactShareLink.count({ where: { artifactId: id } })).toBe(0);
            // The machine token may still publish and read.
            expect((await publish(id, 1, {}, machine)).status).toBe(200);
            expect((await call('GET', `/v2/artifacts/${id}`, undefined, machine)).status).toBe(200);
        });

        it('creates a 30-day latest link; the anonymous view is decrypted plaintext with noindex/no-referrer/no-store; opens are counted once per 10 min', async () => {
            const { id } = await sealedArtifact('Weekly board', '<h1>hello</h1>');
            updates.length = 0;
            const created = await call('POST', `/v2/artifacts/${id}/share-links`, {});
            expect(created.status, JSON.stringify(created.body)).toBe(200);
            expect(created.headers['cache-control']).toBe('no-store');
            const { link, secret, path } = AgentArtifactShareLinkCreateResponseSchema.parse(created.body);
            expect(path).toBe(`/a/${link.id}#${secret}`);
            expect(link.pinnedVersion).toBeNull();
            expect(link.expiresAt! - link.createdAt).toBeGreaterThan(29.9 * 86_400_000);
            expect(Buffer.from((await db.agentArtifactShareLink.findUniqueOrThrow({ where: { id: link.id } })).tokenHash).toString('base64url')).not.toBe(secret);
            expect(AgentArtifactUpdateBodySchema.parse(updates[0].body)).toMatchObject({ t: 'agent-artifact-share-link', link: { id: link.id } });
            expect((await call('GET', `/v2/artifacts/${id}`)).body.activeShareLinks).toBe(1);

            const viewed = await open(link.id, secret);
            expect(viewed.status, JSON.stringify(viewed.body)).toBe(200);
            expect(AgentArtifactPublicViewSchema.parse(viewed.body)).toMatchObject({
                title: 'Weekly board', kind: 'html', version: 1, encoding: 'utf8', mime: null, content: '<h1>hello</h1>', sharedBy: expect.stringContaining('Ada'),
            });
            expect(viewed.headers['x-robots-tag']).toBe('noindex, nofollow');
            expect(viewed.headers['referrer-policy']).toBe('no-referrer');
            expect(viewed.headers['cache-control']).toBe('no-store');
            await open(link.id, secret);
            await open(link.id, secret, '', 'Slackbot-LinkExpanding 1.0');
            const row = await db.agentArtifactShareLink.findUniqueOrThrow({ where: { id: link.id } });
            expect(row.accessCount).toBe(1);
            expect(await db.agentArtifactShareLinkAccess.count({ where: { linkId: link.id } })).toBe(2);
            expect(await db.agentArtifactShareLinkAccess.count({ where: { linkId: link.id, bot: true } })).toBe(1);

            // Status follows the latest version and is not an open.
            expect((await publish(id, 1, { kind: 'html', body: (await sealedBody(id, '<h1>v2</h1>')) })).status).toBe(200);
            expect(await open(link.id, secret, '/status')).toMatchObject({ status: 200, body: { ok: true, version: 2 } });
            expect((await open(link.id, secret)).body).toMatchObject({ version: 2, content: '<h1>v2</h1>' });
            expect((await db.agentArtifactShareLink.findUniqueOrThrow({ where: { id: link.id } })).accessCount).toBe(1);
        });

        /** Encrypt a new body with the artifact's own DEK (opened the way the server does). */
        async function sealedBody(id: string, content: string) {
            const row = await db.agentArtifact.findUniqueOrThrow({ where: { id } });
            const { loadMasterSecret } = await import('@/app/session/sessionShares');
            const dek = crypto.unwrapDataEncryptionKey(new Uint8Array(row.dataEncryptionKey), crypto.contentKeyPairFromSecret((await loadMasterSecret(owner))!))!;
            return b64(crypto.encryptWithDataKey({ v: 1, kind: 'html', encoding: 'utf8', content }, dek));
        }

        it('unknown link, wrong secret and missing secret are the same 404; misses are rate-limited per IP', async () => {
            const { id } = await sealedArtifact();
            const { link } = (await call('POST', `/v2/artifacts/${id}/share-links`, {})).body;
            const notFound = { status: 404, body: { error: 'agent_artifact_share_link_not_found' } };
            expect(await open(link.id, 'x'.repeat(43))).toMatchObject(notFound);
            expect(await open('nope', 'x'.repeat(43))).toMatchObject(notFound);
            expect(await open(link.id, 'x'.repeat(43), '/status')).toMatchObject(notFound);
            expect(await call('GET', `/v2/public/artifact-links/${link.id}`, undefined, '')).toMatchObject(notFound);
            let last = 0;
            // Another IP (the budget is per IP): 20 misses pass, the 21st is 429, and this IP's holder is unaffected.
            for (let i = 0; i < 21; i++) {
                last = (await app.inject({ method: 'GET', url: `/v2/public/artifact-links/guess-${i}`, remoteAddress: '203.0.113.9', headers: { [SECRET_HEADER]: 'y'.repeat(43) } })).statusCode;
            }
            expect(last).toBe(429);
            expect((await open(link.id, (await call('POST', `/v2/artifacts/${id}/share-links`, {})).body.secret)).status).toBe(404);
        });

        it('revoked, expired and pruned-pinned links are 410 share_link_gone (view and status)', async () => {
            await withEnv({ AGENT_ARTIFACT_VERSIONS_KEPT: '2' }, async () => {
                const { id } = await sealedArtifact();
                const gone = { status: 410, body: { error: 'agent_artifact_share_link_gone' } };
                const revoked = (await call('POST', `/v2/artifacts/${id}/share-links`, { expiresInDays: null })).body;
                expect(revoked.link.expiresAt).toBeNull();
                updates.length = 0;
                expect(await call('DELETE', `/v2/artifacts/${id}/share-links/${revoked.link.id}`)).toMatchObject({ status: 200, body: { ok: true } });
                expect(AgentArtifactUpdateBodySchema.parse(updates[0].body)).toMatchObject({ t: 'agent-artifact-share-link', link: { id: revoked.link.id, revokedAt: expect.any(Number) } });
                expect(await open(revoked.link.id, revoked.secret)).toMatchObject(gone);
                expect(await open(revoked.link.id, revoked.secret, '/status')).toMatchObject(gone);

                const expired = (await call('POST', `/v2/artifacts/${id}/share-links`, { expiresInDays: 1 })).body;
                expect((await open(expired.link.id, expired.secret)).status).toBe(200);
                await db.agentArtifactShareLink.update({ where: { id: expired.link.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
                expect(await open(expired.link.id, expired.secret)).toMatchObject(gone);
                expect(await open(expired.link.id, expired.secret, '/status')).toMatchObject(gone);

                const pinned = (await call('POST', `/v2/artifacts/${id}/share-links`, { pinnedVersion: 1 })).body;
                expect(await open(pinned.link.id, pinned.secret, '/status')).toMatchObject({ status: 200, body: { version: 1 } });
                await publish(id, 1, { kind: 'html', body: await sealedBody(id, 'v2') });
                expect((await open(pinned.link.id, pinned.secret)).body).toMatchObject({ version: 1, content: '<h1>hello</h1>' });
                await publish(id, 2, { kind: 'html', body: await sealedBody(id, 'v3') });   // prunes v1
                expect(await open(pinned.link.id, pinned.secret)).toMatchObject(gone);

                const all = (await call('GET', `/v2/artifacts/${id}/share-links`)).body.items.map((l: any) => l.id);
                expect(all).toEqual(expect.arrayContaining([revoked.link.id, expired.link.id, pinned.link.id]));
                const live = (await call('GET', '/v2/artifact-share-links')).body.items.map((l: any) => l.id);
                expect(live).toContain(pinned.link.id);
                expect(live).not.toContain(revoked.link.id);
                expect(live).not.toContain(expired.link.id);
                expect((await call('GET', `/v2/artifacts/${id}`)).body.activeShareLinks).toBe(1);
            });
        });

        it('pinning a version that does not exist is 404 version_not_found; the 6th live link is 409 share_link_limit; another account cannot revoke', async () => {
            const { id } = await sealedArtifact();
            expect(await call('POST', `/v2/artifacts/${id}/share-links`, { pinnedVersion: 9 })).toMatchObject({ status: 404, body: { error: 'agent_artifact_version_not_found' } });
            expect((await call('POST', `/v2/artifacts/${id}/share-links`, { expiresInDays: 3 })).status).toBe(400);
            const ids: string[] = [];
            for (let i = 0; i < 5; i++) ids.push((await call('POST', `/v2/artifacts/${id}/share-links`, {})).body.link.id);
            expect(await call('POST', `/v2/artifacts/${id}/share-links`, {})).toMatchObject({ status: 409, body: { error: 'agent_artifact_share_link_limit' } });
            expect(await call('DELETE', `/v2/artifacts/${id}/share-links/${ids[0]}`, undefined, otherHuman)).toMatchObject({ status: 404, body: { error: 'agent_artifact_share_link_not_found' } });
            expect(await call('DELETE', `/v2/artifacts/${id}/share-links/nope`)).toMatchObject({ status: 404, body: { error: 'agent_artifact_share_link_not_found' } });
            await call('DELETE', `/v2/artifacts/${id}/share-links/${ids[0]}`);
            expect((await call('POST', `/v2/artifacts/${id}/share-links`, {})).status).toBe(200);
        });

        it('a deleted artifact takes its links with it: the public link then answers 404', async () => {
            const { id } = await sealedArtifact();
            const { link, secret } = (await call('POST', `/v2/artifacts/${id}/share-links`, {})).body;
            await call('DELETE', `/v2/artifacts/${id}`);
            expect((await open(link.id, secret, '/status')).status).toBe(404);
        });

        it('purges opens older than 90 days', async () => {
            const { id } = await sealedArtifact();
            const { link } = (await call('POST', `/v2/artifacts/${id}/share-links`, {})).body;
            await db.agentArtifactShareLinkAccess.create({ data: { linkId: link.id, ipHash: Buffer.alloc(16, 1), at: new Date(Date.now() - 91 * 86_400_000) } });
            await db.agentArtifactShareLinkAccess.create({ data: { linkId: link.id, ipHash: Buffer.alloc(16, 2), at: new Date(Date.now() - 89 * 86_400_000) } });
            const { purgeExpiredAgentArtifactShareLinkAccesses } = await import('./agentArtifactShareLinks');
            expect(await purgeExpiredAgentArtifactShareLinkAccesses()).toBeGreaterThanOrEqual(1);
            expect(await db.agentArtifactShareLinkAccess.count({ where: { linkId: link.id } })).toBe(1);
        });
    });

    it('startApi registers both v2 route groups next to the v1 routes', async () => {
        const { readFileSync } = await import('node:fs');
        const api = readFileSync(join(__dirname, '../api/api.ts'), 'utf8');
        expect(api).toMatch(/\n\s+artifactsRoutes\(typed\);/);
        expect(api).toMatch(/\n\s+agentArtifactRoutes\(typed\);\n\s+agentArtifactPublicRoutes\(typed\);/);
    });

    describe('v1 is untouched by v2', () => {
        it('v1 rows never appear in /v2 and v2 rows never appear in /v1', async () => {
            const v1Id = randomUUID();
            expect((await call('POST', '/v1/artifacts', { id: v1Id, header: b64(randomBytes(10)), body: b64(randomBytes(10)), dataEncryptionKey: b64(randomBytes(32)) })).status).toBe(200);
            const v2 = await create();
            const v1List = (await call('GET', '/v1/artifacts')).body.map((a: any) => a.id);
            expect(v1List).toContain(v1Id);
            expect(v1List).not.toContain(v2.id);
            const v2List: string[] = [];
            let cursor: string | null = null;
            do {
                const page: any = (await call('GET', `/v2/artifacts?limit=200${cursor ? `&cursor=${cursor}` : ''}`)).body;
                v2List.push(...page.items.map((a: any) => a.id));
                cursor = page.nextCursor;
            } while (cursor);
            expect(v2List).toContain(v2.id);
            expect(v2List).not.toContain(v1Id);
            expect((await call('GET', `/v2/artifacts/${v1Id}`)).status).toBe(404);
        });
    });
});
