import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * apiSocket.checkLiveness — the resume-time probe (spec 2026-08-web-resume-sync §B).
 * socket.io is mocked; the real socket.io semantics the probe relies on are
 * pinned by socketIoResume.integration.test.ts.
 */

const state = vi.hoisted(() => ({
    io: vi.fn(),
    relayAck: vi.fn(),
    centralAck: vi.fn(),
}));

vi.mock('socket.io-client', () => ({ io: state.io }));
vi.mock('react-native', () => ({
    Platform: { OS: 'web' },
    AppState: { currentState: 'active' },
}));
vi.mock('expo-constants', () => ({ default: { expoConfig: { version: 'test' } } }));
vi.mock('@/auth/tokenStorage', () => ({
    TokenStorage: { getCredentials: vi.fn(async () => ({ token: 'account-token' })) },
}));
vi.mock('./storage', () => ({
    storage: {
        getState: () => ({
            localSettings: { verboseLogging: false },
            sessions: { s1: { metadata: { machineId: 'm1' } } },
        }),
    },
}));

function centralSocket() {
    const socket: any = {
        connected: true,
        recovered: false,
        on: vi.fn(),
        onAny: vi.fn(),
        emit: vi.fn(),
        emitWithAck: state.centralAck,
        timeout: vi.fn(() => ({ emitWithAck: state.centralAck })),
        disconnect: vi.fn(() => { socket.connected = false; }),
        connect: vi.fn(() => { socket.connected = true; }),
    };
    return socket;
}

function relaySocket() {
    const socket: any = {
        connected: false,
        on: vi.fn(),
        onAny: vi.fn(),
        emit: vi.fn(),
        close: vi.fn(() => { socket.connected = false; }),
        disconnect: vi.fn(() => { socket.connected = false; }),
        timeout: vi.fn(() => ({ emitWithAck: (...args: any[]) => state.relayAck(socket, ...args) })),
        once: vi.fn((event: string, handler: (...args: any[]) => void) => {
            if (event === 'connect') queueMicrotask(() => {
                socket.connected = true;
                handler();
            });
        }),
    };
    return socket;
}

describe('ApiSocket resume liveness', () => {
    beforeEach(() => {
        vi.resetModules();
        state.io.mockReset();
        state.relayAck.mockReset();
        state.centralAck.mockReset();
        vi.stubGlobal('fetch', vi.fn(async () => ({
            ok: true,
            json: async () => ({
                assignment: {
                    relayId: 'sin', url: 'https://relay.test', region: 'Singapore',
                    token: 'relay-token', expiresAt: Date.now() + 60_000,
                },
            }),
        })));
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    async function load(relays: any[] = []) {
        const control = centralSocket();
        let chain = state.io.mockReturnValueOnce(control);
        for (const relay of relays) chain = chain.mockReturnValueOnce(relay);
        state.relayAck.mockImplementation(async (_socket: any, event: string) => {
            if (event === 'relay-ping') return { serverAt: Date.now() };
            if (event === 'rpc-call') return { ok: true, result: 'cipher-result' };
            return { ok: false };
        });
        state.centralAck.mockImplementation(async (event: string) => {
            if (event === 'ping') return {};
            if (event === 'rpc-call') return { ok: true, result: 'central-result' };
            return { ok: false };
        });
        const { apiSocket } = await import('./apiSocket');
        apiSocket.initialize({ endpoint: 'https://control.test', token: 'account-token' }, {
            getMachineEncryption: () => ({
                encryptRaw: vi.fn(async () => 'cipher-params'),
                decryptRaw: vi.fn(async (value: string) => `plain:${value}`),
            }),
            getSessionEncryption: () => ({
                encryptRaw: vi.fn(async () => 'cipher-params'),
                decryptRaw: vi.fn(async (value: string) => `plain:${value}`),
            }),
        } as any);
        return { apiSocket, control };
    }

    async function visibilityHarness() {
        const { attachResumeListeners } = await import('./resumeSync');
        const doc = Object.assign(new EventTarget(), { visibilityState: 'visible', hasFocus: () => false });
        const win = new EventTarget();
        vi.stubGlobal('document', doc);
        const detach = attachResumeListeners({ doc: doc as any, win: win as any }, () => {});
        return { detach, set(value: string) { doc.visibilityState = value; doc.dispatchEvent(new Event('visibilitychange')); } };
    }

    it('coalesces explicit requests into one restart and starts normal catch-up before reporting success', async () => {
        const { apiSocket, control } = await load();
        const catchUp = vi.fn();
        apiSocket.onReconnected(catchUp);
        control.off = vi.fn();

        const first = apiSocket.reconnectNow();
        expect(apiSocket.reconnectNow()).toBe(first);
        await Promise.resolve();
        expect(control.disconnect).toHaveBeenCalledTimes(1);
        expect(control.connect).toHaveBeenCalledTimes(1);
        await expect(apiSocket.checkLiveness()).resolves.toBe('skipped');
        expect(catchUp).not.toHaveBeenCalled();

        for (const [event, handler] of control.on.mock.calls) {
            if (event === 'connect') handler();
        }
        await expect(first).resolves.toBe('connected');
        expect(catchUp).toHaveBeenCalledTimes(1);
        expect(control.off.mock.calls.map(([event]: [string]) => event)).toEqual(['connect', 'connect_error']);
    });

    it('does not let a probe from before the manual restart disconnect the fresh link', async () => {
        const { apiSocket, control } = await load();
        const visibility = await visibilityHarness();
        control.off = vi.fn();
        let reject!: (error: Error) => void;
        state.centralAck.mockImplementation(() => new Promise((_resolve, fail) => { reject = fail; }));
        try {
            const probe = apiSocket.checkLiveness();
            await Promise.resolve();

            const manual = apiSocket.reconnectNow();
            await Promise.resolve();
            for (const [event, handler] of control.on.mock.calls) {
                if (event === 'connect') handler();
            }
            await expect(manual).resolves.toBe('connected');

            reject(new Error('old probe failed'));
            await expect(probe).resolves.toBe('skipped');
            expect(control.disconnect).toHaveBeenCalledTimes(1);
            expect(control.connect).toHaveBeenCalledTimes(1);
        } finally {
            visibility.detach();
        }
    });

    it('reports a failed handshake and removes the temporary listeners', async () => {
        const { apiSocket, control } = await load();
        control.off = vi.fn();
        const run = apiSocket.reconnectNow();
        await Promise.resolve();
        for (const [event, handler] of control.on.mock.calls) {
            if (event === 'connect_error') handler(new Error('transport error'));
        }
        await expect(run).resolves.toBe('failed');
        expect(control.off).toHaveBeenCalledTimes(2);
    });

    it('reports a timeout when the server never answers', async () => {
        const { apiSocket, control } = await load();
        control.off = vi.fn();
        vi.useFakeTimers();
        try {
            const run = apiSocket.reconnectNow();
            await vi.advanceTimersByTimeAsync(12_000);
            await expect(run).resolves.toBe('timeout');
            expect(control.connect).toHaveBeenCalledTimes(1);
            expect(control.off).toHaveBeenCalledTimes(2);
        } finally {
            vi.useRealTimers();
        }
    });

    it('does not force a control reconnect when the page hid during the probe', async () => {
        const { apiSocket, control } = await load();
        const visibility = await visibilityHarness();
        let reject!: (error: Error) => void;
        state.centralAck.mockImplementation(() => new Promise((_resolve, fail) => { reject = fail; }));
        const probe = apiSocket.checkLiveness();
        await Promise.resolve();
        visibility.set('hidden');
        reject(new Error('operation has timed out'));
        await expect(probe).resolves.toBe('skipped');
        expect(control.disconnect).not.toHaveBeenCalled();
        visibility.detach();
        apiSocket.disconnect();
    });

    it('a new foreground starts its own probe and an old finally cannot clear the new in-flight probe', async () => {
        const { apiSocket, control } = await load();
        const visibility = await visibilityHarness();
        const completions: Array<(value: unknown) => void> = [];
        state.centralAck.mockImplementation(() => new Promise((resolve) => completions.push(resolve)));
        const old = apiSocket.checkLiveness();
        await Promise.resolve();
        visibility.set('hidden');
        visibility.set('visible');
        const fresh = apiSocket.checkLiveness();
        expect(fresh).not.toBe(old);
        await Promise.resolve();
        completions[0]({});
        await old;
        expect(apiSocket.checkLiveness()).toBe(fresh);
        completions[1]({});
        await fresh;
        expect(control.disconnect).not.toHaveBeenCalled();
        visibility.detach();
        apiSocket.disconnect();
    });

    it('real socket.io: an expired previous-foreground probe does not reject a live RPC after returning', async () => {
        const { createServer } = await import('node:http');
        const { Server } = await import('socket.io');
        const { io } = await vi.importActual<typeof import('socket.io-client')>('socket.io-client');
        const http = createServer();
        const server = new Server(http, { transports: ['websocket'] });
        let pings = 0;
        server.on('connection', (socket) => {
            socket.on('ping', (ack) => { if (++pings > 1) ack({}); });
            socket.on('live-rpc', (ack) => { setTimeout(() => ack('completed'), 5_300); });
        });
        await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
        const address = http.address() as { port: number };
        const real = io(`http://127.0.0.1:${address.port}`, { transports: ['websocket'] });
        const { apiSocket } = await load();
        const visibility = await visibilityHarness();
        try {
            if (!real.connected) await new Promise<void>((resolve) => real.once('connect', resolve));
            (apiSocket as any).socket = real;
            const identity = real.id;
            const old = apiSocket.checkLiveness();
            await vi.waitFor(() => expect(pings).toBe(1));
            visibility.set('hidden');
            visibility.set('visible');
            const liveRpc = real.timeout(7_000).emitWithAck('live-rpc');
            await expect(apiSocket.checkLiveness()).resolves.toBe('alive');
            await expect(old).resolves.toBe('skipped');
            await expect(liveRpc).resolves.toBe('completed');
            expect(real.id).toBe(identity);
        } finally {
            visibility.detach();
            apiSocket.disconnect();
            real.disconnect();
            await server.close();
            http.close();
        }
    }, 10_000);

    it('emits app-state first, then probes with a payload-less ping; an ack means alive and nothing is reconnected', async () => {
        const { apiSocket, control } = await load();
        await expect(apiSocket.checkLiveness()).resolves.toBe('alive');
        expect(control.emit).toHaveBeenCalledWith('app-state', { state: expect.any(String) });
        expect(state.centralAck).toHaveBeenCalledWith('ping'); // exactly one arg: the server handler's first param is the ack callback
        expect(control.disconnect).not.toHaveBeenCalled();
        expect(control.connect).not.toHaveBeenCalled();
        apiSocket.disconnect();
    });

    it('skips the probe when the app-state emit already closed the engine (ping expired → manager reconnecting)', async () => {
        const { apiSocket, control } = await load();
        control.emit.mockImplementation(() => { queueMicrotask(() => { control.connected = false; }); });
        await expect(apiSocket.checkLiveness()).resolves.toBe('skipped');
        expect(state.centralAck).not.toHaveBeenCalledWith('ping');
        expect(control.disconnect).not.toHaveBeenCalled();
        apiSocket.disconnect();
    });

    // B-803b (e2e B6): the socket died while hidden and its reconnect attempt
    // went into the dead path; it only failed at socket.io's 20s connect
    // timeout, 18s after the resume.
    it('reconnects at once when still connecting on an attempt begun while hidden', async () => {
        const { apiSocket, control } = await load();
        const visibility = await visibilityHarness();
        const disconnected = control.on.mock.calls.find((c: any[]) => c[0] === 'disconnect')![1];
        visibility.set('hidden');
        control.connected = false;
        disconnected('ping timeout');
        visibility.set('visible');
        await expect(apiSocket.checkLiveness()).resolves.toBe('reconnected');
        expect(state.centralAck).not.toHaveBeenCalledWith('ping');
        expect(control.disconnect).toHaveBeenCalledTimes(1);
        expect(control.connect).toHaveBeenCalledTimes(1);
        expect(control.disconnect.mock.invocationCallOrder[0]).toBeLessThan(control.connect.mock.invocationCallOrder[0]);
        visibility.detach();
        apiSocket.disconnect();
    });

    it('「重试」: reconnectIfDown opens a fresh attempt only while the socket is down', async () => {
        const { apiSocket, control } = await load();
        expect(apiSocket.reconnectIfDown()).toBe(false);
        expect(control.disconnect).not.toHaveBeenCalled();
        control.connected = false;
        expect(apiSocket.reconnectIfDown()).toBe(true);
        expect(control.disconnect).toHaveBeenCalledTimes(1);
        expect(control.connect).toHaveBeenCalledTimes(1);
        expect(control.disconnect.mock.invocationCallOrder[0]).toBeLessThan(control.connect.mock.invocationCallOrder[0]);
        apiSocket.disconnect();
    });

    it('leaves a reconnect that began in this foreground to the manager', async () => {
        const { apiSocket, control } = await load();
        const visibility = await visibilityHarness();
        const disconnected = control.on.mock.calls.find((c: any[]) => c[0] === 'disconnect')![1];
        visibility.set('hidden');
        visibility.set('visible');
        control.connected = false;
        disconnected('transport close');
        await expect(apiSocket.checkLiveness()).resolves.toBe('skipped');
        expect(control.disconnect).not.toHaveBeenCalled();
        visibility.detach();
        apiSocket.disconnect();
    });

    it('forces exactly one disconnect+connect when the ping gets no ack and the socket still claims to be connected', async () => {
        const { apiSocket, control } = await load();
        state.centralAck.mockImplementation(async (event: string) => {
            if (event === 'ping') throw new Error('operation has timed out');
            return { ok: false };
        });
        const [a, b] = await Promise.all([apiSocket.checkLiveness(), apiSocket.checkLiveness()]);
        expect(a).toBe('reconnected');
        expect(b).toBe('reconnected'); // concurrent callers share the run
        expect(control.disconnect).toHaveBeenCalledTimes(1);
        expect(control.connect).toHaveBeenCalledTimes(1);
        expect(control.disconnect.mock.invocationCallOrder[0]).toBeLessThan(control.connect.mock.invocationCallOrder[0]);
        apiSocket.disconnect();
    });

    it('never reconnects when the ack was rejected because the socket dropped meanwhile (queued close → _clearAcks)', async () => {
        const { apiSocket, control } = await load();
        state.centralAck.mockImplementation(async (event: string) => {
            if (event === 'ping') {
                control.connected = false; // manager is already reconnecting on its own
                throw new Error('socket has been disconnected');
            }
            return { ok: false };
        });
        await expect(apiSocket.checkLiveness()).resolves.toBe('skipped');
        expect(control.disconnect).not.toHaveBeenCalled();
        expect(control.connect).not.toHaveBeenCalled();
        apiSocket.disconnect();
    });

    it('rebuilds a connected relay that stops answering relay-ping: unmap → clear cooldown → connecting → close → new socket', async () => {
        const relay1 = relaySocket();
        const relay2 = relaySocket();
        const { apiSocket } = await load([relay1, relay2]);
        const statuses: string[] = [];
        apiSocket.onMachineRelayStatus((machineId, status) => { if (machineId === 'm1') statuses.push(status.state); });
        // Establish relay1 through a normal RPC.
        await expect(apiSocket.machineRPC('m1', 'noop', {})).resolves.toBe('plain:cipher-result');
        expect(apiSocket.getMachineRelayStatus('m1').state).toBe('connected');
        statuses.length = 0;
        // relay1 now answers nothing; relay2 (the rebuild) answers normally.
        state.relayAck.mockImplementation(async (socket: any, event: string) => {
            if (socket === relay1 && event === 'relay-ping') throw new Error('operation has timed out');
            if (event === 'relay-ping') return { serverAt: Date.now() };
            return { ok: true, result: 'cipher-result' };
        });
        await apiSocket.checkLiveness();
        expect(relay1.close).toHaveBeenCalledTimes(1);
        // `connecting` must be published by the rebuild itself: relay1's own
        // disconnect handler is skipped (unmapped first) and would otherwise
        // leave the chip on a stale `connected`.
        expect(statuses[0]).toBe('connecting');
        await vi.waitFor(() => expect(apiSocket.getMachineRelayStatus('m1').state).toBe('connected'));
        expect(state.io).toHaveBeenCalledTimes(3); // control + relay1 + relay2 — no 30s cooldown in the way
        // Subsequent RPCs ride relay2, not relay1 and not control.
        await apiSocket.machineRPC('m1', 'noop', {});
        expect(state.relayAck).toHaveBeenCalledWith(relay2, 'rpc-call', expect.anything());
        apiSocket.disconnect();
    });

    it('keeps a relay when its resume probe times out after the page becomes hidden', async () => {
        const relay = relaySocket();
        const { apiSocket } = await load([relay]);
        await apiSocket.machineRPC('m1', 'noop', {});
        const visibility = await visibilityHarness();
        let reject!: (error: Error) => void;
        state.relayAck.mockImplementation(() => new Promise((_resolve, fail) => { reject = fail; }));
        const probe = apiSocket.checkLiveness();
        await Promise.resolve();
        visibility.set('hidden');
        reject(new Error('operation has timed out'));
        await probe;
        expect(relay.close).not.toHaveBeenCalled();
        expect(apiSocket.getMachineRelayStatus('m1').state).toBe('connected');
        visibility.detach();
        apiSocket.disconnect();
    });

    it('does not rebuild the same relay twice per resume when even the fresh socket ignores relay-ping (30s cooldown caps the loop)', async () => {
        const relay1 = relaySocket();
        const relay2 = relaySocket();
        const { apiSocket } = await load([relay1, relay2]);
        await apiSocket.machineRPC('m1', 'noop', {});
        state.relayAck.mockImplementation(async (_socket: any, event: string) => {
            if (event === 'relay-ping') throw new Error('operation has timed out');
            return { ok: true, result: 'cipher-result' };
        });
        await apiSocket.checkLiveness();
        await vi.waitFor(() => expect(relay2.close).toHaveBeenCalledTimes(1));
        expect(apiSocket.getMachineRelayStatus('m1').state).toBe('fallback');
        expect(state.io).toHaveBeenCalledTimes(3);
        // Cooldown armed: the next RPC goes over control instead of opening relay3.
        await apiSocket.machineRPC('m1', 'noop', {});
        expect(state.io).toHaveBeenCalledTimes(3);
        expect(state.centralAck).toHaveBeenCalledWith('rpc-call', expect.anything());
        apiSocket.disconnect();
    });

    it('re-checks the relay right before emitting an RPC: a relay that died during encrypt is bypassed, not waited on', async () => {
        const relay1 = relaySocket();
        const { apiSocket } = await load([relay1]);
        await apiSocket.machineRPC('m1', 'noop', {});
        state.relayAck.mockClear();
        state.centralAck.mockClear();
        // Encryption for the next call drops the relay mid-flight (what a resume probe closing it looks like).
        const { apiSocket: same } = await import('./apiSocket');
        (same as any).encryption = {
            getMachineEncryption: () => ({
                encryptRaw: vi.fn(async () => { relay1.connected = false; return 'cipher-params'; }),
                decryptRaw: vi.fn(async (value: string) => `plain:${value}`),
            }),
        };
        await expect(apiSocket.machineRPC('m1', 'noop', {})).resolves.toBe('plain:central-result');
        expect(state.relayAck).not.toHaveBeenCalledWith(relay1, 'rpc-call', expect.anything());
        expect(state.centralAck).toHaveBeenCalledWith('rpc-call', expect.anything());
        apiSocket.disconnect();
    });

    it('records a successful retry as a fresh central attempt after connect_error', async () => {
        const { apiSocket, control } = await load();
        const { connectionDiagnostics } = await import('./connectionDiagnostics');
        const records = vi.spyOn(connectionDiagnostics, 'record');
        const error = control.on.mock.calls.find((c: any[]) => c[0] === 'connect_error')![1];
        const connect = control.on.mock.calls.find((c: any[]) => c[0] === 'connect')![1];
        error(new Error('connect timeout'));
        connect();
        const events = records.mock.calls.map(([event]) => event).filter((event) => event.stage === 'control');
        expect(events.map((event) => event.outcome)).toEqual(['timeout', 'started', 'success']);
        expect(events[0].attemptId).not.toBe(events[2].attemptId);
        expect(events[1].attemptId).toBe(events[2].attemptId);
        expect(events.every((event) => event.relayRegion === 'central')).toBe(true);
        records.mockRestore();
        apiSocket.disconnect();
    });

    it('fires onRecovered (not onReconnected) for a recovered connect', async () => {
        const { apiSocket, control } = await load();
        const reconnected = vi.fn();
        const recovered = vi.fn();
        apiSocket.onReconnected(reconnected);
        apiSocket.onRecovered(recovered);
        const connectHandler = control.on.mock.calls.find((c: any[]) => c[0] === 'connect')![1];
        control.recovered = true;
        connectHandler();
        expect(recovered).toHaveBeenCalledTimes(1);
        expect(reconnected).not.toHaveBeenCalled();
        control.recovered = false;
        connectHandler();
        expect(reconnected).toHaveBeenCalledTimes(1);
        expect(recovered).toHaveBeenCalledTimes(1);
        apiSocket.disconnect();
    });
});
