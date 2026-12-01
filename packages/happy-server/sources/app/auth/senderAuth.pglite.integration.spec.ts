import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { io as connect, type Socket } from 'socket.io-client';
import type { PrismaClient } from '@prisma/client';

/**
 * B-1009 through the production `startApi()` (and a real regional relay) on
 * PGlite: every writer of SessionMessage records who wrote it, from the
 * request's own authentication only.
 */
const { shutdown } = vi.hoisted(() => ({ shutdown: [] as (() => Promise<void>)[] }));
vi.mock('@/app/push/pushDispatch', () => ({ dispatchSessionEventPush: vi.fn(), dispatchDeviceEventPush: vi.fn(), sendTestWebPush: vi.fn() }));
vi.mock('@/utils/shutdown', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/utils/shutdown')>()),
    onShutdown: (_name: string, fn: () => Promise<void>) => { shutdown.push(fn); return () => undefined; },
}));

async function freePort(): Promise<number> {
    const server = createServer();
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    await new Promise(resolve => server.close(resolve));
    return port;
}
function once<T = any>(socket: Socket, event: string): Promise<T> {
    return new Promise((resolve) => socket.once(event, resolve as any));
}

const RELAY_SECRET = 'sender-auth-relay-secret-0123456789abcdef';
const RELAY_ID = 'test-relay';

describe('B-1009 senderAuth (startApi + relay, pglite)', () => {
    const parent = join(homedir(), 'code/github/skills/tmp/sender-auth-tests');
    mkdirSync(parent, { recursive: true });
    const root = mkdtempSync(join(parent, 'db-'));
    let db: PrismaClient; let base: string;
    let ownerId: string; let granteeId: string; let sessionId: string; let machineId: string;
    let human: string; let machine: string; let granteeHuman: string;
    let auth: typeof import('@/app/auth/auth').auth;
    let origin: typeof import('@/app/relay/messageOrigin');
    let relayToken: typeof import('@/app/relay/relayToken');
    const sockets: Socket[] = [];
    let relayServer: Awaited<ReturnType<typeof import('../../relay').startRelayServer>> | null = null;
    let localSeq = 0;
    const lid = (prefix = 'sa') => `${prefix}-${++localSeq}`;

    const call = async (method: string, path: string, token: string, body?: unknown, headers: Record<string, string> = {}) => {
        const res = await fetch(`${base}${path}`, {
            method,
            headers: { authorization: `Bearer ${token}`, ...headers, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
            body: body !== undefined ? JSON.stringify(body) : undefined,
        });
        const text = await res.text();
        return { status: res.status, body: text ? JSON.parse(text) : null };
    };
    const post = (token: string, messages: Array<Record<string, unknown>>, headers: Record<string, string> = {}) =>
        call('POST', `/v3/sessions/${sessionId}/messages`, token, { messages }, headers);
    /** senderAuth exactly as GET /v3/sessions/:id/messages returns it. */
    const senderAuthOf = async (localId: string) => {
        const res = await call('GET', `/v3/sessions/${sessionId}/messages?before_seq=2147483647&limit=500`, human);
        expect(res.status).toBe(200);
        const message = res.body.messages.find((m: any) => m.localId === localId);
        expect(message, `message ${localId} stored`).toBeDefined();
        expect(Object.prototype.hasOwnProperty.call(message, 'senderAuth')).toBe(true);
        return message.senderAuth as string | null;
    };
    const lsidOf = (token: string) => {
        const decoded = jwt.decode(token) as any;
        // privacy-kit persistent tokens carry extras; createLoginToken puts loginSessionId there.
        const extras = decoded?.extras ?? decoded?.ext ?? decoded;
        return extras?.loginSessionId as string | undefined;
    };

    beforeAll(async () => {
        process.env.DB_PROVIDER = 'pglite'; process.env.PGLITE_DIR = join(root, 'db');
        process.env.HANDY_MASTER_SECRET = 'sender-auth-test-only';
        const { runMigrations } = await import('../../standalone');
        await runMigrations({ pgliteDir: process.env.PGLITE_DIR, migrationsDir: join(process.cwd(), 'prisma/migrations') });
        ({ db } = await import('@/storage/db'));
        const { initEncrypt } = await import('@/modules/encrypt'); await initEncrypt();
        ({ auth } = await import('@/app/auth/auth')); await auth.init();
        origin = await import('@/app/relay/messageOrigin');
        relayToken = await import('@/app/relay/relayToken');

        // A real regional relay, then point the central server at it.
        const { startRelayServer } = await import('../../relay');
        relayServer = await startRelayServer({
            RELAY_ID, RELAY_REGION: 'Test', RELAY_TOKEN_SECRET: RELAY_SECRET, HOST: '127.0.0.1', PORT: '0', LOG_LEVEL: 'silent',
        } as NodeJS.ProcessEnv, { logStream: { write: () => true } as unknown as NodeJS.WritableStream });
        process.env.RELAY_TOKEN_SECRET = RELAY_SECRET;
        process.env.HAPPY_RELAYS_JSON = JSON.stringify([{ id: RELAY_ID, url: `http://127.0.0.1:${relayServer.port}`, region: 'Test' }]);

        const { startApi } = await import('@/app/api/api');
        const port = await freePort();
        await startApi({ port, host: '127.0.0.1' });
        base = `http://127.0.0.1:${port}`;

        // Owner + grantee with server-held content secrets, a session as the CLI makes it (DEK boxed to the owner).
        const crypto = await import('@/app/session/sessionCrypto');
        const { upsertAccountSecret } = await import('@/app/auth/accountSecrets');
        const makeAccount = async (username: string) => {
            const secret = randomBytes(32);
            const account = await db.account.create({ data: { publicKey: randomBytes(16).toString('hex'), username, firstName: username } });
            await upsertAccountSecret(db, account.id, secret.toString('base64url'));
            return { id: account.id, secret: new Uint8Array(secret) };
        };
        const owner = await makeAccount('saowner');
        const grantee = await makeAccount('sagrantee');
        ownerId = owner.id; granteeId = grantee.id;
        const dek = new Uint8Array(randomBytes(32));
        sessionId = (await db.session.create({ data: {
            accountId: ownerId, tag: randomBytes(8).toString('hex'), metadata: 'metadata',
            dataEncryptionKey: Buffer.from(crypto.wrapDataEncryptionKey(dek, crypto.contentKeyPairFromSecret(owner.secret).publicKey)),
        } })).id;
        await db.sessionGrant.create({ data: {
            sessionId, granteeAccountId: granteeId, grantedByAccountId: ownerId, role: 'driver', status: 'active',
            granteeDataEncryptionKey: Buffer.from(crypto.wrapDataEncryptionKey(dek, crypto.contentKeyPairFromSecret(grantee.secret).publicKey)),
            acceptedAt: new Date(),
        } });
        machineId = `m-${randomBytes(6).toString('hex')}`;
        await db.machine.create({ data: { id: machineId, accountId: ownerId, metadata: 'm' } });
        human = (await auth.createLoginToken(ownerId)).token;
        granteeHuman = (await auth.createLoginToken(granteeId)).token;
        machine = await auth.createToken(ownerId);
    }, 60000);

    afterAll(async () => {
        for (const socket of sockets.splice(0)) socket.close();
        if (relayServer) { relayServer.io.close(); await relayServer.app.close(); }
        for (const fn of shutdown.reverse()) await fn().catch(() => undefined);
        delete process.env.HAPPY_RELAYS_JSON; delete process.env.RELAY_TOKEN_SECRET;
        rmSync(root, { recursive: true, force: true });
    });

    describe('HTTP POST /v3/sessions/:id/messages', () => {
        it('a live login-session token writes user; any other token writes machine', async () => {
            const a = lid(); const b = lid();
            expect((await post(human, [{ localId: a, content: 'Y2lwaGVy' }])).status).toBe(200);
            expect((await post(machine, [{ localId: b, content: 'Y2lwaGVy' }])).status).toBe(200);
            expect(await senderAuthOf(a)).toBe('user');
            expect(await senderAuthOf(b)).toBe('machine');
        });

        it('ignores a client-sent senderAuth (body field) and a junk proof header', async () => {
            const a = lid(); const b = lid();
            expect((await post(machine, [{ localId: a, content: 'Zm9yZ2Vk', senderAuth: 'user' }])).status).toBe(200);
            expect((await post(machine, [{ localId: b, content: 'Zm9yZ2Vk' }], { [origin.MESSAGE_ORIGIN_HEADER]: 'not.a.proof' })).status).toBe(200);
            expect(await senderAuthOf(a)).toBe('machine');
            expect(await senderAuthOf(b)).toBe('machine');
        });

        it('a revoked login session cannot write at all (401)', async () => {
            const login = (await auth.createLoginToken(ownerId)).token;
            const before = lid();
            expect((await post(login, [{ localId: before, content: 'b2s=' }])).status).toBe(200);
            expect(await auth.revokeLoginToken(login, ownerId)).toBe(true);
            const after = await post(login, [{ localId: lid(), content: 'bm8=' }]);
            expect(after.status).toBe(401);
            // The message written while it was live keeps its value.
            expect(await senderAuthOf(before)).toBe('user');
        });
    });

    it('a driver on a shared session writes shared, even with a login-session token', async () => {
        const localId = lid('share');
        const res = await call('POST', `/v1/sessions/${sessionId}/shared-messages`, granteeHuman, { text: 'hello from the driver', localId });
        expect(res.status, JSON.stringify(res.body)).toBe(200);
        expect(await senderAuthOf(localId)).toBe('shared');
    });

    it('socket `message` (wrapper output) writes machine, whatever token opened the socket', async () => {
        for (const token of [machine, human]) {
            const socket = connect(base, { path: '/v1/updates', transports: ['websocket'], auth: { token, clientType: 'user-scoped' } });
            sockets.push(socket);
            await once(socket, 'connect');
            const localId = lid('sock');
            socket.emit('message', { sid: sessionId, message: 'c29ja2V0', localId });
            let value: string | null | undefined;
            for (let i = 0; i < 50 && value === undefined; i++) {
                const res = await call('GET', `/v3/sessions/${sessionId}/messages?before_seq=2147483647&limit=500`, human);
                value = res.body.messages.find((m: any) => m.localId === localId)?.senderAuth;
                if (value === undefined) await new Promise(r => setTimeout(r, 50));
            }
            expect(value).toBe('machine');
            socket.close();
        }
    });

    it('GET returns senderAuth; a row written before the column existed is null', async () => {
        const localId = lid('legacy');
        const { allocateSessionSeqBatch } = await import('@/storage/seq');
        const [seq] = await allocateSessionSeqBatch(sessionId, 1, db as any);
        await db.sessionMessage.create({ data: { sessionId, seq, localId, content: { t: 'encrypted', c: 'b2xk' } } });
        expect(await senderAuthOf(localId)).toBeNull();
    });

    describe('prompt queue (enqueue → wrapper dispatch)', () => {
        const queuePath = () => `/v1/sessions/${sessionId}/prompt-queue`;
        it('carries the enqueuer: Web login enqueue + wrapper machine dispatch = user', async () => {
            const localId = lid('queue');
            expect((await call('POST', queuePath(), human, { localId, content: 'cXVldWVk' })).status).toBe(200);
            const dispatched = await call('POST', `${queuePath()}/dispatch`, machine);
            expect(dispatched.body.dispatched?.localId).toBe(localId);
            expect(await senderAuthOf(localId)).toBe('user');
        });
        it('an edit with a machine token makes it machine', async () => {
            const localId = lid('queue');
            const enq = await call('POST', queuePath(), human, { localId, content: 'ZHJhZnQ=' });
            expect((await call('PATCH', `${queuePath()}/${enq.body.item.id}`, machine, { content: 'ZWRpdGVk' })).status).toBe(200);
            await call('POST', `${queuePath()}/dispatch`, machine);
            expect(await senderAuthOf(localId)).toBe('machine');
        });
        it('a machine enqueue stays machine even if a login token dispatches it', async () => {
            const localId = lid('queue');
            await call('POST', queuePath(), machine, { localId, content: 'bWFjaGluZQ==' });
            await call('POST', `${queuePath()}/dispatch`, human);
            expect(await senderAuthOf(localId)).toBe('machine');
        });
        it('an item queued before the column existed dispatches as null', async () => {
            const localId = lid('queue');
            await db.sessionPromptQueueItem.create({ data: { sessionId, localId, position: 1, content: { t: 'encrypted', c: 'b2xkcQ==' } } });
            await call('POST', `${queuePath()}/dispatch`, machine);
            expect(await senderAuthOf(localId)).toBeNull();
        });
    });

    describe('relay path (Web → relay → wrapper → central)', () => {
        const relayUrl = () => `http://127.0.0.1:${relayServer!.port}`;
        /** The wrapper: joins the relay session room and persists deliveries with its machine token, forwarding `origin`. */
        const startWrapper = async (opts: { forward: boolean; mutate?: (m: { localId: string; content: string }) => { localId: string; content: string } }) => {
            const assignment = await call('GET', `/v1/relays/sessions/${sessionId}/machines/${machineId}`, machine);
            expect(assignment.status).toBe(200);
            const wrapper = connect(relayUrl(), { path: '/v1/relay', transports: ['websocket'], auth: { token: assignment.body.assignment.token } });
            sockets.push(wrapper);
            await once(wrapper, 'connect');
            wrapper.on('session-message-deliver', async (data: any, callback: (r: unknown) => void) => {
                const messages = data.messages.map((m: any) => opts.mutate ? opts.mutate(m) : m);
                const headers: Record<string, string> = { 'x-happy-message-origin': 'relay-client' };
                if (opts.forward && typeof data.origin === 'string') headers[origin.MESSAGE_ORIGIN_HEADER] = data.origin;
                const res = await post(machine, messages, headers);
                callback(res.status === 200 ? { ok: true, messages: res.body.messages } : { ok: false, error: String(res.status) });
            });
            return wrapper;
        };
        const webSocketFor = async (token: string) => {
            const assignment = await call('GET', `/v1/relays/machines/${machineId}`, token);
            expect(assignment.status).toBe(200);
            expect(assignment.body.assignment).not.toBeNull();
            const web = connect(relayUrl(), { path: '/v1/relay', transports: ['websocket'], auth: { token: assignment.body.assignment.token } });
            sockets.push(web);
            await once(web, 'connect');
            return { web, relayToken: assignment.body.assignment.token as string };
        };

        beforeAll(async () => {
            const claim = await call('POST', `/v1/relays/machines/${machineId}/claim`, machine, { relayId: RELAY_ID, probes: [] });
            expect(claim.status, JSON.stringify(claim.body)).toBe(200);
        });

        it('end to end: a signed-in Web message persisted by the wrapper is user', async () => {
            const wrapper = await startWrapper({ forward: true });
            const { web, relayToken: webRelayToken } = await webSocketFor(human);
            expect(relayToken.verifyRelayToken({ token: webRelayToken, secret: RELAY_SECRET, relayId: RELAY_ID })?.lsid).toBeTruthy();
            const localId = lid('relay');
            const ack = await web.timeout(5_000).emitWithAck('session-message-deliver', { sessionId, messages: [{ localId, content: 'cmVsYXk=' }] });
            expect(ack.ok, JSON.stringify(ack)).toBe(true);
            expect(await senderAuthOf(localId)).toBe('user');
            wrapper.close(); web.close();
        });

        it('an old wrapper that drops the proof writes machine', async () => {
            const wrapper = await startWrapper({ forward: false });
            const { web } = await webSocketFor(human);
            const localId = lid('relay');
            const ack = await web.timeout(5_000).emitWithAck('session-message-deliver', { sessionId, messages: [{ localId, content: 'b2xkd3JhcHBlcg==' }] });
            expect(ack.ok).toBe(true);
            expect(await senderAuthOf(localId)).toBe('machine');
            wrapper.close(); web.close();
        });

        it('a wrapper that changes the content keeps the proof but writes machine', async () => {
            const wrapper = await startWrapper({ forward: true, mutate: (m) => ({ ...m, content: 'dGFtcGVyZWQ=' }) });
            const { web } = await webSocketFor(human);
            const localId = lid('relay');
            await web.timeout(5_000).emitWithAck('session-message-deliver', { sessionId, messages: [{ localId, content: 'b3JpZ2luYWw=' }] });
            expect(await senderAuthOf(localId)).toBe('machine');
            wrapper.close(); web.close();
        });

        it('a Web relay token issued to a machine token (old relay / no login) carries no proof: machine', async () => {
            const wrapper = await startWrapper({ forward: true });
            const { web, relayToken: webRelayToken } = await webSocketFor(machine);
            expect(relayToken.verifyRelayToken({ token: webRelayToken, secret: RELAY_SECRET, relayId: RELAY_ID })?.lsid).toBeUndefined();
            const localId = lid('relay');
            await web.timeout(5_000).emitWithAck('session-message-deliver', { sessionId, messages: [{ localId, content: 'bm9wcm9vZg==' }] });
            expect(await senderAuthOf(localId)).toBe('machine');
            wrapper.close(); web.close();
        });
    });

    describe('forged or stale proofs on the central route are machine', () => {
        let lsid: string;
        beforeAll(async () => {
            const res = await call('GET', `/v1/relays/machines/${machineId}`, human);
            lsid = relayToken.verifyRelayToken({ token: res.body.assignment.token, secret: RELAY_SECRET, relayId: RELAY_ID })!.lsid!;
            expect(lsid).toBeTruthy();
        });
        const proof = (overrides: Partial<Parameters<typeof origin.signMessageOrigin>[0]> & { messages: Array<{ localId: string; content: string }> }) =>
            origin.signMessageOrigin({ relayTokenSecret: RELAY_SECRET, accountId: ownerId, sessionId, loginSessionId: lsid, ...overrides });
        const sendWith = async (header: string, message: { localId: string; content: string }) => {
            expect((await post(machine, [message], { [origin.MESSAGE_ORIGIN_HEADER]: header })).status).toBe(200);
            return senderAuthOf(message.localId);
        };

        it('control: a valid proof for exactly these bytes is user', async () => {
            const m = { localId: lid('proof'), content: 'dmFsaWQ=' };
            expect(await sendWith(proof({ messages: [m] }), m)).toBe('user');
        });
        it('wrong signing key', async () => {
            const m = { localId: lid('proof'), content: 'a2V5' };
            expect(await sendWith(proof({ messages: [m], relayTokenSecret: 'another-secret-that-is-long-enough-000' }), m)).toBe('machine');
        });
        it('content changed after signing', async () => {
            const m = { localId: lid('proof'), content: 'c2lnbmVk' };
            expect(await sendWith(proof({ messages: [m] }), { ...m, content: 'Y2hhbmdlZA==' })).toBe('machine');
        });
        it('localId swapped', async () => {
            const m = { localId: lid('proof'), content: 'c3dhcA==' };
            expect(await sendWith(proof({ messages: [m] }), { localId: lid('proof'), content: m.content })).toBe('machine');
        });
        it('other session', async () => {
            const m = { localId: lid('proof'), content: 'c2Vzcw==' };
            expect(await sendWith(proof({ messages: [m], sessionId: 'another-session' }), m)).toBe('machine');
        });
        it('expired (older than TTL + clock tolerance)', async () => {
            const m = { localId: lid('proof'), content: 'b2xk' };
            const nowSeconds = Math.floor(Date.now() / 1000) - origin.MESSAGE_ORIGIN_TTL_SECONDS - origin.MESSAGE_ORIGIN_CLOCK_TOLERANCE_SECONDS - 5;
            expect(await sendWith(proof({ messages: [m], nowSeconds }), m)).toBe('machine');
        });
        it('a relay token presented as a proof', async () => {
            const m = { localId: lid('proof'), content: 'cmVsYXl0b2s=' };
            const webToken = relayToken.signRelayToken({ secret: RELAY_SECRET, accountId: ownerId, relayId: RELAY_ID, machineId, clientType: 'web', loginSessionId: lsid }).token;
            expect(await sendWith(webToken, m)).toBe('machine');
        });
        it('a proof presented as a relay token is refused by the relay', async () => {
            const token = proof({ messages: [{ localId: 'x', content: 'eA==' }] });
            expect(relayToken.verifyRelayToken({ token, secret: RELAY_SECRET, relayId: RELAY_ID })).toBeNull();
            const socket = connect(`http://127.0.0.1:${relayServer!.port}`, { path: '/v1/relay', transports: ['websocket'], auth: { token }, reconnection: false });
            sockets.push(socket);
            const error = await once<Error>(socket, 'connect_error');
            expect(error.message).toBe('Invalid relay token');
        });
        it('a proof signed with the raw relay secret (no HKDF) is refused', async () => {
            const m = { localId: lid('proof'), content: 'cmF3' };
            const iat = Math.floor(Date.now() / 1000);
            const raw = jwt.sign({ typ: 'msg-origin', sid: sessionId, lsid, msgs: [{ l: m.localId, h: origin.contentHash(m.content) }], iat, exp: iat + 60 },
                RELAY_SECRET, { algorithm: 'HS256', issuer: 'very-happy-relay', audience: 'very-happy-control:message-origin', subject: ownerId });
            expect(await sendWith(raw, m)).toBe('machine');
        });
        it('the login session was revoked after the relay signed', async () => {
            const login = (await auth.createLoginToken(ownerId)).token;
            const res = await call('GET', `/v1/relays/machines/${machineId}`, login);
            const revokedLsid = relayToken.verifyRelayToken({ token: res.body.assignment.token, secret: RELAY_SECRET, relayId: RELAY_ID })!.lsid!;
            const m = { localId: lid('proof'), content: 'cmV2b2tlZA==' };
            const header = proof({ messages: [m], loginSessionId: revokedLsid });
            expect(await auth.revokeLoginToken(login, ownerId)).toBe(true);
            expect(await sendWith(header, m)).toBe('machine');
        });
        it('a proof for another account (a driver) is shared, never user', async () => {
            const res = await call('GET', `/v1/relays/machines/${machineId}`, granteeHuman);
            // The grantee does not own the machine, so the relay never hands them a token: 404.
            expect(res.status).toBe(404);
            const granteeLsid = lsidOf(granteeHuman) ?? (await db.accountLoginSession.findFirst({ where: { accountId: granteeId }, select: { id: true } }))!.id;
            const m = { localId: lid('proof'), content: 'ZHJpdmVy' };
            expect(await sendWith(proof({ messages: [m], accountId: granteeId, loginSessionId: granteeLsid }), m)).toBe('shared');
        });
    });
});
