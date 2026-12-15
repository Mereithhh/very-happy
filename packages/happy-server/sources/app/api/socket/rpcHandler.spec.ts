import { beforeEach, describe, expect, it, vi } from 'vitest';
import { rpcHandler, rpcMetricMethod, selectRpcTarget } from './rpcHandler';
import { AccountTerminalRateLimiter, relayPayloadBytes } from './terminalRateLimit';
import { log } from '@/utils/log';
import { sanitizeLogValue, stableLogRef } from '@/utils/logSafety';

vi.mock('@/utils/log', () => ({ log: vi.fn() }));

function fakeSocket(id = 'socket-1') {
    const handlers = new Map<string, (...args: any[]) => any>();
    return {
        handlers,
        socket: {
            id,
            on: vi.fn((event: string, handler: (...args: any[]) => any) => handlers.set(event, handler)),
            emit: vi.fn(),
            join: vi.fn(),
            leave: vi.fn(),
            disconnect: vi.fn(),
        } as any,
    };
}

describe('RPC socket boundaries', () => {
    beforeEach(() => {
        vi.mocked(log).mockClear();
        delete process.env.RPC_MAX_PAYLOAD_BYTES;
        delete process.env.RPC_MAX_CALLS_PER_MINUTE;
        delete process.env.RPC_MAX_REGISTERED_METHODS_PER_SOCKET;
    });

    it('logs failed RPCs with sanitized correlation and finite method/result categories', async () => {
        process.env.RPC_MAX_PAYLOAD_BYTES = '64';
        const { socket, handlers } = fakeSocket('private-socket');
        rpcHandler('private-user', socket, {} as any);
        const callback = vi.fn();
        await handlers.get('rpc-call')!({ method: 'private-machine:open-terminal', params: 'secret-command'.repeat(10) }, callback);
        const metadata = vi.mocked(log).mock.calls.find(([entry]: any[]) => entry.event === 'rpc-failed')![0];
        const safe = sanitizeLogValue(metadata);
        expect(safe).toEqual({
            module: 'websocket', event: 'rpc-failed', userId: stableLogRef('userId', 'private-user'),
            socketId: stableLogRef('socketId', 'private-socket'),
            roomId: stableLogRef('roomId', 'rpc:private-user:private-machine:open-terminal'),
            method: 'open-terminal', code: 'payload_limit', durationMs: expect.any(Number),
        });
        for (const value of ['private-user', 'private-machine', 'private-socket', 'secret-command']) {
            expect(JSON.stringify(safe)).not.toContain(value);
        }
        vi.mocked(log).mockClear();
        await handlers.get('rpc-call')!({ method: 'private-machine:secret-command', params: 'x'.repeat(100) }, callback);
        expect(sanitizeLogValue(vi.mocked(log).mock.calls[0][0])).toMatchObject({ method: 'other', code: 'payload_limit' });
    });

    it('does not log successful RPC calls', async () => {
        const { socket, handlers } = fakeSocket();
        const target = { id: 'daemon-socket', timeout: () => ({ emitWithAck: async () => 'private-response' }) };
        const io = { in: () => ({ timeout: () => ({ fetchSockets: async () => [target] }) }) };
        rpcHandler('account-1', socket, io as any);
        const callback = vi.fn();
        await handlers.get('rpc-call')!({ method: 'machine:open-terminal', params: 'private-command' }, callback);
        expect(callback).toHaveBeenCalledWith({ ok: true, result: 'private-response' });
        expect(log).not.toHaveBeenCalled();
    });

    it('rejects registration from user sockets', () => {
        const { socket, handlers } = fakeSocket();
        rpcHandler('account-1', socket, {} as any);
        handlers.get('rpc-register')!({ method: 'machine:spawn' });
        expect(socket.join).not.toHaveBeenCalled();
        expect(socket.emit).toHaveBeenCalledWith('rpc-error', {
            type: 'register', error: 'Authenticated RPC scope required',
        });
    });

    it('allows registration within an authenticated machine or session scope', () => {
        const { socket, handlers } = fakeSocket();
        rpcHandler('account-1', socket, {} as any, 'machine-1');
        handlers.get('rpc-register')!({ method: 'machine-1:spawn' });
        expect(socket.join).toHaveBeenCalledWith('rpc:account-1:machine-1:spawn');

        const session = fakeSocket('session-socket');
        rpcHandler('account-1', session.socket, {} as any, 'session-1');
        session.handlers.get('rpc-register')!({ method: 'session-1:killSession' });
        expect(session.socket.join).toHaveBeenCalledWith('rpc:account-1:session-1:killSession');
    });

    it('rejects a machine daemon registering another machine scope', () => {
        const { socket, handlers } = fakeSocket();
        rpcHandler('account-1', socket, {} as any, 'machine-1');
        handlers.get('rpc-register')!({ method: 'machine-2:spawn' });
        expect(socket.join).not.toHaveBeenCalled();
        expect(socket.emit).toHaveBeenCalledWith('rpc-error', {
            type: 'register', error: 'Method is outside authenticated connection scope',
        });
    });

    it('rejects a session client registering another session scope', () => {
        const { socket, handlers } = fakeSocket();
        rpcHandler('account-1', socket, {} as any, 'session-1');
        handlers.get('rpc-register')!({ method: 'session-2:killSession' });
        expect(socket.join).not.toHaveBeenCalled();
        expect(socket.emit).toHaveBeenCalledWith('rpc-error', {
            type: 'register', error: 'Method is outside authenticated connection scope',
        });
    });

    it('bounds unique registered rooms, deduplicates retries, and disconnects on overflow', () => {
        process.env.RPC_MAX_REGISTERED_METHODS_PER_SOCKET = '2';
        const { socket, handlers } = fakeSocket();
        rpcHandler('account-1', socket, {} as any, 'machine-1');
        handlers.get('rpc-register')!({ method: 'machine-1:first' });
        handlers.get('rpc-register')!({ method: 'machine-1:first' });
        handlers.get('rpc-register')!({ method: 'machine-1:second' });
        handlers.get('rpc-register')!({ method: 'machine-1:overflow' });

        expect(socket.join).toHaveBeenCalledTimes(2);
        expect(socket.emit).toHaveBeenCalledWith('rpc-error', {
            type: 'register', error: 'RPC registration limit reached',
        });
        expect(socket.disconnect).toHaveBeenCalledWith(true);
    });

    it('releases a registration slot when a method is unregistered', () => {
        process.env.RPC_MAX_REGISTERED_METHODS_PER_SOCKET = '1';
        const { socket, handlers } = fakeSocket();
        rpcHandler('account-1', socket, {} as any, 'machine-1');
        handlers.get('rpc-register')!({ method: 'machine-1:first' });
        handlers.get('rpc-unregister')!({ method: 'machine-1:first' });
        handlers.get('rpc-register')!({ method: 'machine-1:second' });

        expect(socket.join).toHaveBeenCalledTimes(2);
        expect(socket.disconnect).not.toHaveBeenCalled();
    });

    it('rejects oversized RPC payloads before routing', async () => {
        process.env.RPC_MAX_PAYLOAD_BYTES = '64';
        const { socket, handlers } = fakeSocket();
        rpcHandler('account-1', socket, {} as any);
        const callback = vi.fn();
        await handlers.get('rpc-call')!({ method: 'm', params: { value: 'x'.repeat(100) } }, callback);
        expect(callback).toHaveBeenCalledWith({ ok: false, error: 'RPC payload too large' });
    });

    it('rejects non-string methods without throwing from metric recording', async () => {
        const { socket, handlers } = fakeSocket();
        rpcHandler('account-1', socket, {} as any);
        for (const method of [123, { nested: true }, null]) {
            const callback = vi.fn();
            await expect(handlers.get('rpc-call')!({ method, params: {} }, callback)).resolves.toBeUndefined();
            expect(callback).toHaveBeenCalledWith({ ok: false, error: 'Invalid parameters: method is required' });
        }
    });

    it('bounds metric label cardinality to known, other, and invalid values', () => {
        expect(rpcMetricMethod('machine-1:uploadFileChunk')).toBe('uploadFileChunk');
        expect(rpcMetricMethod(123)).toBe('invalid');
        const labels = new Set(Array.from({ length: 1_000 }, (_, index) => rpcMetricMethod(`machine-1:attacker-${index}`)));
        expect(labels).toEqual(new Set(['other']));
    });

    it('meters per-socket calls as a token bucket: burst, then refill at the per-minute rate, with retryAfterMs (T-014)', async () => {
        // The limiter reads Date.now(); a spy avoids fake timers (the rpc-call
        // handler awaits real setTimeout-based helpers on other paths).
        const now = vi.spyOn(Date, 'now');
        try {
            now.mockReturnValue(100_000);
            process.env.RPC_MAX_CALLS_PER_MINUTE = '60'; // 1 token/second, burst 60
            const { socket, handlers } = fakeSocket();
            rpcHandler('account-1', socket, {} as any);
            // `method: 123` passes the limiter first, then fails validation
            // synchronously without touching io — a cheap way to count tokens.
            const call = async () => {
                const callback = vi.fn();
                await handlers.get('rpc-call')!({ method: 123, params: {} }, callback);
                return callback.mock.calls[0][0];
            };
            for (let i = 0; i < 60; i++) {
                expect((await call()).error).toBe('Invalid parameters: method is required');
            }
            const refused = await call();
            expect(refused).toEqual({
                ok: false,
                error: 'RPC rate limit reached',
                code: 'rpc_rate_limited',
                retryAfterMs: 1_000,
            });
            // A refusal is not charged: the hint is honest, one token later a call passes.
            now.mockReturnValue(101_000);
            expect((await call()).error).toBe('Invalid parameters: method is required');
            // No fixed-window cliff: 30s later exactly 30 tokens have refilled, not 0 and not 60.
            now.mockReturnValue(131_000);
            for (let i = 0; i < 30; i++) {
                expect((await call()).error).toBe('Invalid parameters: method is required');
            }
            expect((await call()).code).toBe('rpc_rate_limited');
        } finally {
            now.mockRestore();
        }
    });

    it('disables per-socket metering when RPC_MAX_CALLS_PER_MINUTE is 0', async () => {
        process.env.RPC_MAX_CALLS_PER_MINUTE = '0';
        const { socket, handlers } = fakeSocket();
        rpcHandler('account-1', socket, {} as any);
        for (let i = 0; i < 500; i++) {
            const callback = vi.fn();
            await handlers.get('rpc-call')!({ method: 123, params: {} }, callback);
            expect(callback.mock.calls[0][0].error).toBe('Invalid parameters: method is required');
        }
    });

    it('shares the RPC byte/event allowance across sockets for one account', async () => {
        const request = { method: '', params: { value: 'charged-before-validation' } };
        const cost = relayPayloadBytes(request);
        const limiter = new AccountTerminalRateLimiter({
            bytesPerSecond: 1,
            burstBytes: cost,
            eventsPerSecond: 1,
            burstEvents: 1,
        });
        const first = fakeSocket('socket-a');
        const second = fakeSocket('socket-b');
        const otherAccount = fakeSocket('socket-c');
        rpcHandler('account-1', first.socket, {} as any, undefined, limiter);
        rpcHandler('account-1', second.socket, {} as any, undefined, limiter);
        rpcHandler('account-2', otherAccount.socket, {} as any, undefined, limiter);

        const firstCallback = vi.fn();
        const secondCallback = vi.fn();
        const otherCallback = vi.fn();
        await first.handlers.get('rpc-call')!(request, firstCallback);
        await second.handlers.get('rpc-call')!(request, secondCallback);
        await otherAccount.handlers.get('rpc-call')!(request, otherCallback);

        expect(firstCallback).toHaveBeenCalledWith({ ok: false, error: 'Invalid parameters: method is required' });
        expect(secondCallback).toHaveBeenCalledWith(expect.objectContaining({
            ok: false,
            error: 'RPC account rate limit reached',
            code: 'rpc_account_rate_limited',
        }));
        expect(otherCallback).toHaveBeenCalledWith({ ok: false, error: 'Invalid parameters: method is required' });
    });

    it('charges oversized calls before the per-call payload rejection', async () => {
        process.env.RPC_MAX_PAYLOAD_BYTES = '64';
        const request = { method: 'machine-1:test', params: { value: 'x'.repeat(100) } };
        const limiter = new AccountTerminalRateLimiter({
            bytesPerSecond: 1,
            burstBytes: relayPayloadBytes(request),
            eventsPerSecond: 1,
            burstEvents: 1,
        });
        const first = fakeSocket('oversize-a');
        const second = fakeSocket('oversize-b');
        rpcHandler('account-1', first.socket, {} as any, undefined, limiter);
        rpcHandler('account-1', second.socket, {} as any, undefined, limiter);

        const firstCallback = vi.fn();
        const secondCallback = vi.fn();
        await first.handlers.get('rpc-call')!(request, firstCallback);
        await second.handlers.get('rpc-call')!(request, secondCallback);

        expect(firstCallback).toHaveBeenCalledWith({ ok: false, error: 'RPC payload too large' });
        expect(secondCallback).toHaveBeenCalledWith(expect.objectContaining({
            ok: false,
            error: 'RPC account rate limit reached',
            code: 'rpc_account_rate_limited',
        }));
    });
});

describe('cross-machine session ops (B-506)', () => {
    beforeEach(() => {
        vi.mocked(log).mockClear();
        delete process.env.RPC_MAX_PAYLOAD_BYTES;
        delete process.env.RPC_MAX_CALLS_PER_MINUTE;
    });

    it('routes sessions.* only into the CALLER account\'s room, so another account\'s daemon is unreachable by construction', async () => {
        vi.useFakeTimers();
        try {
            // Machine `machine-B` belongs to account-Y and registered `machine-B:sessions.read`
            // in ITS room. Account-X calls the same method name: the lookup goes to
            // account-X's room, which is empty — the daemon is never emitted to.
            const rooms = new Map<string, any[]>([
                ['rpc:account-Y:machine-B:sessions.read', [{ id: 'daemon-B', timeout: () => ({ emitWithAck: vi.fn() }) }]],
            ]);
            const looked: string[] = [];
            const io = { in: (room: string) => { looked.push(room); return { timeout: () => ({ fetchSockets: async () => rooms.get(room) ?? [] }) }; } };
            const { socket, handlers } = fakeSocket('cli-on-account-X');
            rpcHandler('account-X', socket, io as any);
            const callback = vi.fn();
            const call = handlers.get('rpc-call')!({ method: 'machine-B:sessions.read', params: '{"v":1}' }, callback);
            await vi.advanceTimersByTimeAsync(20_000);
            await call;
            expect(callback).toHaveBeenCalledWith({ ok: false, error: 'RPC method not available' });
            expect(new Set(looked)).toEqual(new Set(['rpc:account-X:machine-B:sessions.read']));
            expect(rooms.get('rpc:account-Y:machine-B:sessions.read')![0].timeout().emitWithAck).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });

    it('delivers sessions.* to the same-account daemon and passes the plaintext ack back untouched', async () => {
        const daemon = { id: 'daemon-B', timeout: () => ({ emitWithAck: async (_event: string, payload: any) => JSON.stringify({ ok: true, result: { echoed: payload } }) }) };
        const io = { in: () => ({ timeout: () => ({ fetchSockets: async () => [daemon] }) }) };
        const { socket, handlers } = fakeSocket('cli-on-account-X');
        rpcHandler('account-X', socket, io as any);
        const callback = vi.fn();
        await handlers.get('rpc-call')!({ method: 'machine-B:sessions.list', params: '{"v":1,"args":{"ids":["s1"]}}' }, callback);
        const ack = callback.mock.calls[0][0];
        expect(ack.ok).toBe(true);
        expect(JSON.parse(ack.result)).toEqual({ ok: true, result: { echoed: { method: 'machine-B:sessions.list', params: '{"v":1,"args":{"ids":["s1"]}}' } } });
    });

    it('labels the five methods in metrics instead of collapsing them to other', () => {
        for (const method of ['sessions.list', 'sessions.read', 'sessions.send', 'sessions.peers', 'sessions.message']) {
            expect(rpcMetricMethod(`machine-B:${method}`)).toBe(method);
        }
        expect(rpcMetricMethod('machine-B:sessions.stop')).toBe('other');
    });
});

describe('selectRpcTarget (B-543)', () => {
    // A local socket whose engine client routes '/' to `routedTo` (itself when live).
    function local(id: string, opts: { epoch?: string; issued: number; orphan?: boolean }) {
        const socket: any = {
            id,
            connected: true,
            nsp: { name: '/' },
            data: opts.epoch ? { handoverEpoch: opts.epoch } : {},
            handshake: { issued: opts.issued },
        };
        socket.client = { sockets: new Map([[id, socket]]), nsps: new Map([['/', opts.orphan ? { id: 'other' } : socket]]) };
        return socket;
    }
    // A socket on another replica: no engine client visible here.
    const remote = (id: string, issued: number, epoch?: string) => ({ id, data: epoch ? { handoverEpoch: epoch } : {}, handshake: { issued } });

    it('incident shape: same epoch, the OLDER socket is a local orphan → the live one is picked', () => {
        const orphan = local('orphan', { issued: 1000, orphan: true });
        const live = local('live', { issued: 2000 });
        const selection = selectRpcTarget([orphan, live]);
        expect(selection.target).toBe(live);
        expect(selection).toMatchObject({ kind: 'single', orphansDropped: 1 });
    });

    it('drops the orphan even when it is the newer connection', () => {
        const live = local('live', { issued: 1000 });
        const orphan = local('orphan', { issued: 2000, orphan: true });
        expect(selectRpcTarget([live, orphan]).target).toBe(live);
    });

    it('prefers the highest handover epoch over a newer connection', () => {
        const owner = local('owner', { issued: 1000, epoch: '0000000002' });
        const newer = remote('newer', 2000, '0000000001');
        const selection = selectRpcTarget([newer, owner]);
        expect(selection.target).toBe(owner);
        expect(selection.kind).toBe('handover');
    });

    it('same epoch, no orphans: newest connection first, flagged as an anomaly', () => {
        const older = remote('older', 1000);
        const newer = remote('newer', 2000);
        const selection = selectRpcTarget([older, newer]);
        expect(selection.target).toBe(newer);
        expect(selection).toMatchObject({ kind: 'same-epoch-duplicate', orphansDropped: 0 });
    });

    it('keeps the candidates when every one is an orphan', () => {
        const only = local('only', { issued: 1000, orphan: true });
        expect(selectRpcTarget([only])).toMatchObject({ target: only, kind: 'single', orphansDropped: 0 });
    });
});

it('waits for a slow native fork without replaying or extending unrelated RPCs', async () => {
    const { socket, handlers } = fakeSocket();
    const emit = vi.fn(async () => 'copy');
    const target = { id: 'daemon', timeout: vi.fn((_ms: number) => ({ emitWithAck: emit })) };
    const io = { in: () => ({ timeout: () => ({ fetchSockets: async () => [target] }) }) };
    rpcHandler('account-1', socket, io as any);
    for (const method of ['codex-rewind-before-message', 'claude-fork-completed-turns', 'agy-rewind-before-message', 'spawn-happy-session', 'open-terminal', 'not-a-fork']) {
        await handlers.get('rpc-call')!({ method: 'machine:' + method, params: 'opaque' }, vi.fn());
    }
    expect(target.timeout.mock.calls.map(([ms]) => ms)).toEqual([90_000, 90_000, 90_000, 40_000, 30_000, 30_000]);
    expect(emit).toHaveBeenCalledTimes(6);
});
