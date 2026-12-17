import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiSessionClient } from './apiSession';
import { decodeBase64, decrypt, encodeBase64, encrypt } from './encryption';
import type { Update } from './types';
import { createEnvelope } from '@slopus/happy-wire';
import { analyzeLatestTurn } from '@/sessions/turnState';

const {
    mockIo,
    mockAxiosGet,
    mockAxiosPost,
    mockBackoff,
    mockDelay,
    mockShouldReconnect
} = vi.hoisted(() => ({
    mockIo: vi.fn(),
    mockAxiosGet: vi.fn(),
    mockAxiosPost: vi.fn(),
    mockBackoff: vi.fn(async <T>(callback: () => Promise<T>) => {
        let lastError: unknown;
        for (let i = 0; i < 20; i += 1) {
            try {
                return await callback();
            } catch (error) {
                lastError = error;
            }
        }
        throw lastError;
    }),
    mockDelay: vi.fn(async () => undefined),
    mockShouldReconnect: vi.fn(() => true)
}));

vi.mock('socket.io-client', () => ({
    io: mockIo
}));

vi.mock('axios', () => ({
    default: {
        get: mockAxiosGet,
        post: mockAxiosPost
    }
}));

vi.mock('@/configuration', () => ({
    configuration: {
        serverUrl: 'https://server.test'
    }
}));

vi.mock('@/ui/logger', () => ({
    logger: {
        debug: vi.fn(),
        debugLargeJson: vi.fn(),
        warn: vi.fn()
    }
}));

vi.mock('@/api/rpc/RpcHandlerManager', () => ({
    RpcHandlerManager: class {
        onSocketConnect = vi.fn();
        onSocketConnectAndWait = vi.fn(async () => undefined);
        onSocketDisconnect = vi.fn();
        handleRequest = vi.fn(async () => '');
    }
}));

vi.mock('@/modules/common/registerCommonHandlers', () => ({
    registerCommonHandlers: vi.fn()
}));

vi.mock('@/utils/time', () => ({
    backoff: mockBackoff,
    delay: mockDelay
}));

vi.mock('@/utils/lidState', () => ({
    shouldReconnect: mockShouldReconnect
}));

type SocketHandler = (...args: any[]) => void;
type SocketHandlers = Record<string, SocketHandler[]>;

function makeSession() {
    return {
        id: 'test-session-id',
        seq: 0,
        metadata: {
            path: '/tmp',
            host: 'localhost',
            homeDir: '/home/user',
            happyHomeDir: '/home/user/.happy',
            happyLibDir: '/home/user/.happy/lib',
            happyToolsDir: '/home/user/.happy/tools'
        },
        metadataVersion: 0,
        agentState: null,
        agentStateVersion: 0,
        encryptionKey: new Uint8Array(32),
        encryptionVariant: 'legacy' as const
    };
}

function encryptContent(session: ReturnType<typeof makeSession>, content: unknown): string {
    return encodeBase64(encrypt(session.encryptionKey, session.encryptionVariant, content));
}

function createNewMessageUpdate(seq: number, encryptedContent: string): Update {
    return {
        id: `upd-${seq}`,
        seq,
        createdAt: Date.now(),
        body: {
            t: 'new-message',
            sid: 'test-session-id',
            message: {
                id: `msg-${seq}`,
                seq,
                localId: null,
                content: {
                    t: 'encrypted',
                    c: encryptedContent
                },
                createdAt: Date.now(),
                updatedAt: Date.now(),
            }
        }
    };
}

async function waitForCheck(check: () => void, timeoutMs = 2000) {
    const startedAt = Date.now();
    let lastError: unknown;
    while (Date.now() - startedAt < timeoutMs) {
        try {
            check();
            return;
        } catch (error) {
            lastError = error;
            await new Promise((resolve) => setTimeout(resolve, 5));
        }
    }
    throw lastError;
}

describe('ApiSessionClient v3 messages API migration', () => {
    let socketHandlers: SocketHandlers;
    let mockSocket: any;
    let session: ReturnType<typeof makeSession>;

    const emitSocketEvent = (event: string, ...args: any[]) => {
        const handlers = socketHandlers[event] || [];
        handlers.forEach((handler) => handler(...args));
    };

    beforeEach(() => {
        vi.clearAllMocks();
        mockAxiosGet.mockResolvedValue({ data: { messages: [], hasMore: false } });
        mockShouldReconnect.mockReturnValue(true);
        socketHandlers = {};
        session = makeSession();
        mockSocket = {
            connected: true,
            connect: vi.fn(),
            on: vi.fn((event: string, handler: SocketHandler) => {
                if (!socketHandlers[event]) {
                    socketHandlers[event] = [];
                }
                socketHandlers[event].push(handler);
            }),
            off: vi.fn(),
            emit: vi.fn(),
            emitWithAck: vi.fn(async () => ({ result: 'error' })),
            volatile: {
                emit: vi.fn()
            },
            close: vi.fn()
        };

        mockIo.mockReturnValue(mockSocket);
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('B-939c: routeLocalSessionPeer hands a session-peer message to this wrapper without writing it to the server', () => {
        const client = new ApiSessionClient('fake-token', session);
        const received: any[] = [];
        client.onUserMessage((m) => received.push(m));
        mockAxiosPost.mockClear();
        client.routeLocalSessionPeer('[Very Happy session message abc from "" s2]\nhi', 'project-msg-abc');
        expect(received).toEqual([{ role: 'user', content: { type: 'text', text: '[Very Happy session message abc from "" s2]\nhi' }, localKey: 'project-msg-abc', meta: { sentFrom: 'session-peer' } }]);
        expect(mockAxiosPost).not.toHaveBeenCalled();
    });

    it('registers core socket handlers and connects', () => {
        mockSocket.connected = false;
        new ApiSessionClient('fake-token', session);

        expect(mockSocket.on).toHaveBeenCalledWith('connect', expect.any(Function));
        expect(mockSocket.on).toHaveBeenCalledWith('disconnect', expect.any(Function));
        expect(mockSocket.on).toHaveBeenCalledWith('update', expect.any(Function));
        expect(mockSocket.connect).toHaveBeenCalledTimes(1);
    });

    it('B-864: sends this process\'s agent identity on the session handshake', () => {
        new ApiSessionClient('fake-token', session);
        const auth = mockIo.mock.calls[0][1].auth;
        expect(auth.clientType).toBe('session-scoped');
        expect(typeof auth.agentInstance).toBe('string');
        expect(auth.agentInstance.length).toBeGreaterThan(0);
        expect(Number.isSafeInteger(auth.agentStartedAt)).toBe(true);
        expect(auth.agentStartedAt).toBeLessThanOrEqual(Date.now());
    });

    it('B-864: a session-superseded notice stops the client for good and tells the runner', async () => {
        const client = new ApiSessionClient('fake-token', session);
        const superseded = vi.fn();
        client.on('superseded', superseded);
        const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);

        emitSocketEvent('session-superseded', { sessionId: 'other-session', by: null });
        expect(superseded).not.toHaveBeenCalled();

        emitSocketEvent('session-superseded', { sessionId: 'test-session-id', by: { startedAt: 1_700_000_000_000, happyClient: 'cli-coding-session/0.2.196' } });
        expect(superseded).toHaveBeenCalledTimes(1);
        expect(client.superseded).toBe(true);
        expect(mockSocket.close).toHaveBeenCalled();
        expect(errors.mock.calls.join(' ')).toContain('was taken over');

        // The server's disconnect that follows must not bring it back.
        mockSocket.connected = false;
        mockSocket.connect.mockClear();
        emitSocketEvent('disconnect', 'io server disconnect');
        await new Promise((resolve) => setTimeout(resolve, 1100));
        expect(mockSocket.connect).not.toHaveBeenCalled();

        // Nothing that still arrives is routed to the agent.
        const routed = vi.fn();
        client.onUserMessage(routed);
        emitSocketEvent('update', createNewMessageUpdate(1, encryptContent(session, { role: 'user', content: { type: 'text', text: 'run it' } })));
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(routed).not.toHaveBeenCalled();
        emitSocketEvent('session-superseded', { sessionId: 'test-session-id', by: null });
        expect(superseded).toHaveBeenCalledTimes(1);
    });

    it('B-864: a connect refused as superseded is final and replayed to a late listener', async () => {
        const client = new ApiSessionClient('fake-token', session);
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        mockSocket.connect.mockClear();
        emitSocketEvent('connect_error', new Error('Session superseded'));
        await new Promise((resolve) => setTimeout(resolve, 1100));
        expect(mockSocket.connect).not.toHaveBeenCalled();
        const late = vi.fn();
        client.on('superseded', late);
        await Promise.resolve();
        expect(late).toHaveBeenCalledTimes(1);
    });

    it('B-512: replays an archive signal to a listener attached after it fired (early socket)', async () => {
        const client = new ApiSessionClient('fake-token', session);
        const early = vi.fn();
        client.on('archived', early);
        emitSocketEvent('session-archive', { sessionId: 'test-session-id' });
        expect(early).toHaveBeenCalledTimes(1);

        const late = vi.fn();
        client.on('archived', late);
        await Promise.resolve();
        expect(late).toHaveBeenCalledTimes(1);
        expect(early).toHaveBeenCalledTimes(1);
    });

    it('B-512: does not replay anything before an archive signal', async () => {
        const client = new ApiSessionClient('fake-token', session);
        const late = vi.fn();
        client.on('archived', late);
        await Promise.resolve();
        expect(late).not.toHaveBeenCalled();
    });

    it('B-1022: an agent title never overwrites a hand-set title, also when the rename lands during the write', async () => {
        const locked = { ...session.metadata, summary: { text: '主线', updatedAt: 1, source: 'user' } };
        const client = new ApiSessionClient('fake-token', { ...session, metadata: locked });
        expect(client.applyAgentTitle('临时任务')).toEqual({ applied: false, lockedTitle: '主线' });
        client.sendClaudeSessionMessage({ type: 'summary', summary: '临时任务', leafUuid: 'l1' } as any);
        await Promise.resolve();
        expect(mockSocket.emitWithAck.mock.calls.filter(([event]: [string]) => event === 'update-metadata')).toHaveLength(0);

        // Unlocked when written, but the server already holds a hand-set title (version-mismatch rebase).
        const racing = new ApiSessionClient('fake-token', session);
        const writes: any[] = [];
        mockSocket.emitWithAck.mockImplementation(async (event: string, payload: any) => {
            if (event !== 'update-metadata') return { result: 'error' };
            const sent = decrypt(session.encryptionKey, session.encryptionVariant, decodeBase64(payload.metadata));
            writes.push(sent);
            if (writes.length === 1) return { result: 'version-mismatch', version: 5, metadata: encryptContent(session, locked) };
            return { result: 'success', version: 6, metadata: payload.metadata };
        });
        expect(racing.applyAgentTitle('临时任务')).toEqual({ applied: true });
        await waitForCheck(() => expect(writes).toHaveLength(2));
        expect(writes[1].summary).toEqual({ text: '主线', updatedAt: 1, source: 'user' });
    });

    it('B-1022: an unlocked title is replaced by the agent title', async () => {
        const client = new ApiSessionClient('fake-token', { ...session, metadata: { ...session.metadata, summary: { text: 'old', updatedAt: 1 } } });
        const writes: any[] = [];
        mockSocket.emitWithAck.mockImplementation(async (event: string, payload: any) => {
            if (event === 'update-metadata') writes.push(decrypt(session.encryptionKey, session.encryptionVariant, decodeBase64(payload.metadata)));
            return event === 'update-metadata' ? { result: 'success', version: 1, metadata: payload.metadata } : { result: 'error' };
        });
        client.sendClaudeSessionMessage({ type: 'summary', summary: 'new', leafUuid: 'l1' } as any);
        await waitForCheck(() => expect(writes).toHaveLength(1));
        expect(writes[0].summary.text).toBe('new');
    });

    it('retries a hard agent-state error instead of dropping the update', async () => {
        const client = new ApiSessionClient('fake-token', session);
        mockSocket.emitWithAck
            .mockResolvedValueOnce({ result: 'error' })
            .mockImplementationOnce(async (_event: string, payload: { agentState: string }) => ({
                result: 'success',
                version: 1,
                agentState: payload.agentState,
            }));

        client.updateAgentState((current) => ({ ...current, requests: {
            permission: { tool: 'ExitPlanMode', arguments: {}, createdAt: 1 },
        } }));

        await waitForCheck(() => {
            expect(mockSocket.emitWithAck).toHaveBeenCalledTimes(2);
            expect(client.getAgentState()?.requests).toHaveProperty('permission');
        });
    });

    it('accumulates Claude calls idempotently into one snapshot and keeps one snapshot per agent', () => {
        const client = new ApiSessionClient('fake-token', session);
        client.sendUsageData({ input_tokens: 10, output_tokens: 2 }, 'claude-3-5-sonnet-20241022', 'msg-a');
        client.sendUsageData({ input_tokens: 20, output_tokens: 3 }, 'claude-3-5-sonnet-20241022', 'msg-b');
        client.sendUsageData({ input_tokens: 20, output_tokens: 3 }, 'claude-3-5-sonnet-20241022', 'msg-b');
        expect(client.sendAgentUsageSnapshot('codex', {
            totalTokenUsage: { totalTokens: 50, inputTokens: 40, outputTokens: 10 },
        })).toBe(true);

        const reports = mockSocket.emit.mock.calls
            .filter(([event]: [string]) => event === 'usage-report')
            .map(([, payload]: [string, any]) => payload);
        expect(reports.map((report: any) => report.key)).toEqual([
            'claude-session',
            'claude-session',
            'usage:codex:session',
        ]);
        expect(reports[1]).toMatchObject({ tokens: { total: 35, input: 30, output: 5 } });
        expect(reports[2]).toMatchObject({ tokens: { total: 50, input: 40, output: 10 }, cost: { total: 0 } });
    });

    it('B-1084: deduplicates multi-block Claude assistant messages by message.id and reconciles result.modelUsage', async () => {
        const client = new ApiSessionClient('fake-token', session);
        mockAxiosPost.mockResolvedValue({ data: { messages: [] } });
        // Three streamed content blocks of the SAME API call (distinct uuids, same message.id, placeholder output_tokens=1)
        const baseUsage = { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 40_000, cache_creation_input_tokens: 5_000 };
        for (const uuid of ['u-think', 'u-text', 'u-tool']) {
            client.sendClaudeSessionMessage({
                type: 'assistant',
                uuid,
                message: { id: 'msg_01abc', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'x' }], usage: baseUsage },
            } as any);
        }
        // Only ONE usage report should be emitted for all 3 blocks sharing msg_01abc
        const midReports = mockSocket.emit.mock.calls
            .filter(([event]: [string]) => event === 'usage-report')
            .map(([, payload]: [string, any]) => payload);
        expect(midReports).toHaveLength(1);
        expect(midReports[0].tokens).toMatchObject({ total: 45_002, input: 1, output: 1, cache_read: 40_000, cache_creation: 5_000 });

        // Turn completes with SDK result.modelUsage carrying real output_tokens and total_cost_usd
        client.sendClaudeSessionMessage({
            type: 'result',
            subtype: 'success',
            is_error: false,
            total_cost_usd: 0.42,
            modelUsage: {
                'claude-opus-5-5': {
                    inputTokens: 1,
                    outputTokens: 955,
                    thinkingTokens: 200,
                    cacheReadInputTokens: 40_000,
                    cacheCreationInputTokens: 5_000,
                    costUSD: 0.42,
                },
            },
        } as any);

        const afterResult = mockSocket.emit.mock.calls
            .filter(([event]: [string]) => event === 'usage-report')
            .map(([, payload]: [string, any]) => payload);
        expect(afterResult).toHaveLength(2);
        expect(afterResult[1]).toMatchObject({
            key: 'claude-session',
            tokens: { total: 45_956, input: 1, output: 955, cache_read: 40_000, cache_creation: 5_000, reasoning: 200 },
        });
        expect(afterResult[1].cost.total).toBeCloseTo(0.42, 6);
        await client.close();
    });

    it('B-1084: accumulates per-turn ACP usage instead of overwriting prior turns and forwards Pi cost', () => {
        const client = new ApiSessionClient('fake-token', session);
        expect(client.sendAgentUsageSnapshot('agy', {
            type: 'token-count', usageScope: 'turn',
            inputTokens: 78_328, outputTokens: 14_711, cachedReadTokens: 416_974, totalTokens: 510_013,
        })).toBe(true);
        expect(client.sendAgentUsageSnapshot('agy', {
            type: 'token-count', usageScope: 'turn',
            inputTokens: 4_498, outputTokens: 3_828, cachedReadTokens: 76_262, totalTokens: 84_588,
        })).toBe(true);
        expect(client.sendAgentUsageSnapshot('pi', {
            type: 'token-count', usageScope: 'session',
            inputTokens: 100, outputTokens: 50, cacheReadTokens: 800, cacheWriteTokens: 50, totalTokens: 1_000, costUsd: 0.08,
        })).toBe(true);

        const reports = mockSocket.emit.mock.calls
            .filter(([event]: [string]) => event === 'usage-report')
            .map(([, payload]: [string, any]) => payload);
        expect(reports[1]).toMatchObject({
            key: 'usage:agy:session',
            tokens: { total: 594_601, input: 82_826, output: 18_539, cache_read: 493_236 },
            cost: { total: 0 },
        });
        expect(reports[2]).toMatchObject({
            key: 'usage:pi:session',
            tokens: { total: 1_000, input: 100, output: 50, cache_read: 800, cache_creation: 50 },
            cost: { total: 0.08 },
        });
    });

    it('B-869: a dropped session socket reconnects with the same agent identity when the readiness predicate never turns true', async () => {
        vi.useFakeTimers();
        const client = new ApiSessionClient('fake-token', session);
        const identity = mockIo.mock.calls[0][1].auth.agentInstance;
        mockSocket.connect.mockClear();
        mockShouldReconnect.mockReturnValue(false);
        mockSocket.connected = false;
        emitSocketEvent('disconnect', 'ping timeout');

        await vi.advanceTimersByTimeAsync(27_000);
        expect(mockSocket.connect).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(3_000);
        expect(mockSocket.connect).toHaveBeenCalledTimes(1);
        // B-864: same socket, same handshake identity — the server sees a
        // transport reconnect of the same instance, never a stale wrapper.
        expect(mockIo).toHaveBeenCalledTimes(1);
        expect(mockIo.mock.calls[0][1].auth.agentInstance).toBe(identity);
        await client.close();
    });

    it('B-869: the forced reconnect never revives a superseded session', async () => {
        vi.useFakeTimers();
        const client = new ApiSessionClient('fake-token', session);
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        mockSocket.connect.mockClear();
        mockShouldReconnect.mockReturnValue(false);
        emitSocketEvent('session-superseded', { sessionId: 'test-session-id', by: null });
        mockSocket.connected = false;
        emitSocketEvent('disconnect', 'io server disconnect');
        await vi.advanceTimersByTimeAsync(120_000);
        expect(client.superseded).toBe(true);
        expect(mockSocket.connect).not.toHaveBeenCalled();
    });

    it('B-854: a client its owner closed never reconnects on the resulting disconnect', async () => {
        vi.useFakeTimers();
        mockSocket.connected = false;
        const client = new ApiSessionClient('fake-token', session);
        expect(mockSocket.connect).toHaveBeenCalledTimes(1);
        await client.close();
        emitSocketEvent('disconnect', 'io client disconnect');
        await vi.advanceTimersByTimeAsync(10_000);
        expect(mockSocket.connect).toHaveBeenCalledTimes(1);
    });

    it('retries after initial socket connection error', async () => {
        vi.useFakeTimers();
        mockSocket.connected = false;

        const client = new ApiSessionClient('fake-token', session);

        expect(mockSocket.connect).toHaveBeenCalledTimes(1);

        emitSocketEvent('connect_error', new Error('ECONNREFUSED'));

        await vi.advanceTimersByTimeAsync(1000);
        expect(mockSocket.connect).toHaveBeenCalledTimes(2);

        // B-543: the retry's CONNECT is still unanswered — the interval must not
        // stack a second CONNECT on the same engine connection.
        await vi.advanceTimersByTimeAsync(3000);
        expect(mockSocket.connect).toHaveBeenCalledTimes(2);

        emitSocketEvent('connect_error', new Error('ECONNREFUSED'));
        await vi.advanceTimersByTimeAsync(3000);
        expect(mockSocket.connect).toHaveBeenCalledTimes(3);

        await client.close();
    });

    it('queues codex message to v3 outbox, sends once, and drains outbox', async () => {
        const client = new ApiSessionClient('fake-token', session);
        mockAxiosPost.mockResolvedValueOnce({
            data: {
                messages: [
                    {
                        id: 'msg-1',
                        seq: 1,
                        localId: 'local-1',
                        createdAt: 1,
                        updatedAt: 1
                    }
                ]
            }
        });

        client.sendCodexMessage({ type: 'delta', text: 'hello' });

        await waitForCheck(() => {
            expect(mockAxiosPost).toHaveBeenCalledTimes(1);
        });

        const payload = mockAxiosPost.mock.calls[0][1];
        expect(payload.messages).toHaveLength(1);
        expect(typeof payload.messages[0].localId).toBe('string');
        expect((client as any).pendingOutbox).toHaveLength(0);
        expect((client as any).lastSeq).toBe(1);

        const decrypted = decrypt(
            session.encryptionKey,
            session.encryptionVariant,
            decodeBase64(payload.messages[0].content)
        );
        expect(decrypted).toEqual({
            role: 'agent',
            content: {
                type: 'codex',
                data: { type: 'delta', text: 'hello' }
            },
            meta: {
                sentFrom: 'cli'
            }
        });
    });

    it('accumulates multiple pending outbox messages into one follow-up batch', async () => {
        const client = new ApiSessionClient('fake-token', session);

        type PostResponse = {
            data: {
                messages: Array<{ id: string; seq: number; localId: string; createdAt: number; updatedAt: number }>;
            };
        };
        let resolveFirstPost!: (value: PostResponse) => void;
        mockAxiosPost
            .mockImplementationOnce(() => new Promise<PostResponse>((resolve) => {
                resolveFirstPost = resolve;
            }))
            .mockResolvedValueOnce({
                data: {
                    messages: [
                        { id: 'msg-2', seq: 2, localId: 'local-2', createdAt: 2, updatedAt: 2 },
                        { id: 'msg-3', seq: 3, localId: 'local-3', createdAt: 3, updatedAt: 3 }
                    ]
                }
            });

        client.sendCodexMessage({ type: 'first' });
        await waitForCheck(() => {
            expect(mockAxiosPost).toHaveBeenCalledTimes(1);
        });

        client.sendCodexMessage({ type: 'second' });
        client.sendCodexMessage({ type: 'third' });

        resolveFirstPost({
            data: {
                messages: [
                    { id: 'msg-1', seq: 1, localId: 'local-1', createdAt: 1, updatedAt: 1 }
                ]
            }
        });

        await waitForCheck(() => {
            expect(mockAxiosPost).toHaveBeenCalledTimes(2);
        });

        const secondPayload = mockAxiosPost.mock.calls[1][1];
        expect(secondPayload.messages).toHaveLength(2);
        expect((client as any).pendingOutbox).toHaveLength(0);
        expect((client as any).lastSeq).toBe(3);
    });

    it('B-880: a replayed history uploads as backfill batches, live messages after it as their own', async () => {
        const client = new ApiSessionClient('fake-token', session);
        let seq = 0;
        mockAxiosPost.mockImplementation(async (url: string, body: { messages: Array<{ localId: string }> }) => (url.endsWith('/backfill') ? { status: 200, data: {} } : {
            data: { messages: body.messages.map((m) => ({ id: `id-${++seq}`, seq, localId: m.localId, createdAt: seq, updatedAt: seq })) },
        }));

        const total = client.replayHistory(() => {
            for (let i = 0; i < 150; i++) client.sendCodexMessage({ type: 'history', i });
            return 150;
        });
        expect(total).toBe(150);
        expect(client.pendingBackfillCount()).toBe(150);
        client.sendCodexMessage({ type: 'live' });
        expect(client.pendingBackfillCount()).toBe(150);

        await expect(client.drainOutbox()).resolves.toBe(true);
        // PR-2: declared before the first replay batch, closed right after the last one
        const urls = mockAxiosPost.mock.calls.map(([url, body]) => (url.endsWith('/backfill') ? JSON.stringify(body) : 'messages'));
        expect(urls).toEqual(['{"total":150}', 'messages', 'messages', '{"done":true}', 'messages']);
        const calls = mockAxiosPost.mock.calls.filter(([url]) => !url.endsWith('/backfill')).map(([, body, config]) => ({
            count: body.messages.length,
            origin: config.headers['X-Happy-Message-Origin'],
            backfillFieldSent: body.messages.some((m: Record<string, unknown>) => 'backfill' in m),
        }));
        expect(calls).toEqual([
            { count: 100, origin: 'backfill', backfillFieldSent: false },
            { count: 50, origin: 'backfill', backfillFieldSent: false },
            { count: 1, origin: undefined, backfillFieldSent: false },
        ]);
        expect(client.pendingBackfillCount()).toBe(0);
    });

    it('B-880: an older server (404 on the declaration) still gets the whole replay, never a close', async () => {
        const client = new ApiSessionClient('fake-token', session);
        let seq = 0;
        mockAxiosPost.mockImplementation(async (url: string, body: { messages: Array<{ localId: string }> }) => (url.endsWith('/backfill') ? { status: 404, data: {} } : {
            data: { messages: body.messages.map((m) => ({ id: `id-${++seq}`, seq, localId: m.localId, createdAt: seq, updatedAt: seq })) },
        }));
        client.replayHistory(() => { for (let i = 0; i < 3; i++) client.sendCodexMessage({ type: 'history', i }); });
        await expect(client.drainOutbox()).resolves.toBe(true);
        expect(mockAxiosPost.mock.calls.map(([url]) => url.split('/').pop())).toEqual(['backfill', 'messages']);
        expect(seq).toBe(3);
    });

    it('retries failed POST and succeeds without dropping queued messages', async () => {
        const client = new ApiSessionClient('fake-token', session);

        mockAxiosPost
            .mockRejectedValueOnce(new Error('network down'))
            .mockResolvedValueOnce({
                data: {
                    messages: [
                        { id: 'msg-1', seq: 1, localId: 'local-1', createdAt: 1, updatedAt: 1 }
                    ]
                }
            });

        client.sendCodexMessage({ type: 'retry-me' });

        await waitForCheck(() => {
            expect(mockAxiosPost).toHaveBeenCalledTimes(2);
        });

        const firstPayload = mockAxiosPost.mock.calls[0][1];
        const secondPayload = mockAxiosPost.mock.calls[1][1];
        expect(secondPayload).toEqual(firstPayload);
        expect((client as any).pendingOutbox).toHaveLength(0);
        expect((client as any).lastSeq).toBe(1);
    });

    it('sends claude user text as modern session envelope', async () => {
        const client = new ApiSessionClient('fake-token', session);
        mockAxiosPost.mockResolvedValueOnce({
            data: {
                messages: [{ id: 'msg-1', seq: 1, localId: 'local-1', createdAt: 1, updatedAt: 1 }]
            }
        });

        client.sendClaudeSessionMessage({
            type: 'user',
            message: { content: 'hi there' },
            isSidechain: false,
            isMeta: false
        } as any);

        await waitForCheck(() => {
            expect(mockAxiosPost).toHaveBeenCalledTimes(1);
        });

        const payload = mockAxiosPost.mock.calls[0][1];
        expect(payload.messages).toHaveLength(1);

        const sessionUser = decrypt(
            session.encryptionKey,
            session.encryptionVariant,
            decodeBase64(payload.messages[0].content)
        );
        expect(sessionUser).toMatchObject({
            role: 'session',
            content: {
                role: 'user',
                ev: {
                    t: 'text',
                    text: 'hi there'
                }
            },
            meta: {
                sentFrom: 'cli'
            }
        });
        expect(typeof (sessionUser as any).content.time).toBe('number');
    });

    it('sends session protocol messages through enqueueMessage with session envelope', async () => {
        const client = new ApiSessionClient('fake-token', session);
        mockAxiosPost.mockResolvedValueOnce({
            data: {
                messages: [{ id: 'msg-1', seq: 1, localId: 'local-1', createdAt: 1, updatedAt: 1 }]
            }
        });

        const envelope = {
            id: 'env-1',
            time: 1000,
            role: 'agent' as const,
            turn: 'turn-1',
            ev: { t: 'text' as const, text: 'hello from session protocol' }
        };
        client.sendSessionProtocolMessage(envelope);

        await waitForCheck(() => {
            expect(mockAxiosPost).toHaveBeenCalledTimes(1);
        });

        const payload = mockAxiosPost.mock.calls[0][1];
        const decrypted = decrypt(
            session.encryptionKey,
            session.encryptionVariant,
            decodeBase64(payload.messages[0].content)
        );

        expect(decrypted).toEqual({
            role: 'session',
            content: envelope,
            meta: {
                sentFrom: 'cli'
            }
        });
    });

    it('sends only modern payload for user session envelopes', async () => {
        const client = new ApiSessionClient('fake-token', session);
        mockAxiosPost.mockResolvedValueOnce({
            data: {
                messages: [{ id: 'msg-1', seq: 1, localId: 'local-1', createdAt: 1, updatedAt: 1 }]
            }
        });

        client.sendSessionProtocolMessage({
            id: 'env-user-1',
            time: 1001,
            role: 'user',
            ev: { t: 'text', text: 'shadow this' }
        });

        await waitForCheck(() => {
            expect(mockAxiosPost).toHaveBeenCalledTimes(1);
        });

        const payload = mockAxiosPost.mock.calls[0][1];
        expect(payload.messages).toHaveLength(1);

        const sessionUser = decrypt(
            session.encryptionKey,
            session.encryptionVariant,
            decodeBase64(payload.messages[0].content)
        );
        expect(sessionUser).toMatchObject({
            role: 'session',
            content: {
                id: 'env-user-1',
                time: 1001,
                role: 'user',
                ev: { t: 'text', text: 'shadow this' }
            }
        });
    });

    it('sends modern session envelope for user text', async () => {
        const client = new ApiSessionClient('fake-token', session);
        mockAxiosPost.mockResolvedValueOnce({
            data: {
                messages: [{ id: 'msg-1', seq: 1, localId: 'local-1', createdAt: 1, updatedAt: 1 }]
            }
        });

        client.sendSessionProtocolMessage({
            id: 'env-user-flag-on-1',
            time: 1002,
            role: 'user',
            ev: { t: 'text', text: 'session only' }
        });

        await waitForCheck(() => {
            expect(mockAxiosPost).toHaveBeenCalledTimes(1);
        });

        const payload = mockAxiosPost.mock.calls[0][1];
        expect(payload.messages).toHaveLength(1);

        const sessionOnly = decrypt(
            session.encryptionKey,
            session.encryptionVariant,
            decodeBase64(payload.messages[0].content)
        );

        expect(sessionOnly).toMatchObject({
            role: 'session',
            content: {
                role: 'user',
                ev: { t: 'text', text: 'session only' }
            },
            meta: {
                sentFrom: 'cli'
            }
        });
        expect(typeof (sessionOnly as any).content.time).toBe('number');
    });

    it('sends ACP agent messages through enqueueMessage', async () => {
        const client = new ApiSessionClient('fake-token', session);
        mockAxiosPost.mockResolvedValueOnce({
            data: {
                messages: [{ id: 'msg-1', seq: 1, localId: 'local-1', createdAt: 1, updatedAt: 1 }]
            }
        });

        client.sendAgentMessage('codex', {
            type: 'message',
            message: 'hi'
        });

        await waitForCheck(() => {
            expect(mockAxiosPost).toHaveBeenCalledTimes(1);
        });

        const payload = mockAxiosPost.mock.calls[0][1];
        const decrypted = decrypt(
            session.encryptionKey,
            session.encryptionVariant,
            decodeBase64(payload.messages[0].content)
        );

        expect(decrypted).toEqual({
            role: 'agent',
            content: {
                type: 'acp',
                provider: 'codex',
                data: {
                    type: 'message',
                    message: 'hi'
                }
            },
            meta: {
                sentFrom: 'cli'
            }
        });
    });

    it('B-631: closeClaudeSessionTurn says whether a turn-end actually went out', async () => {
        const client = new ApiSessionClient('fake-token', session);
        mockAxiosPost.mockResolvedValue({ data: { messages: [] } });

        // Nothing open: nothing to close, and the caller must say it itself.
        expect(client.closeClaudeSessionTurn('failed', { error: 'Process exited unexpectedly (code 1)' })).toBe(false);

        // Agent output opened a turn: the failed turn-end carries the error.
        client.sendClaudeSessionMessage({
            type: 'assistant',
            uuid: 'a-1',
            message: { role: 'assistant', content: [{ type: 'text', text: 'working' }] },
        } as any);
        expect(client.closeClaudeSessionTurn('failed', { error: 'Process exited unexpectedly (code 1)' })).toBe(true);
        expect(client.closeClaudeSessionTurn('completed')).toBe(false);
    });

    it('sends session events through enqueueMessage', async () => {
        const client = new ApiSessionClient('fake-token', session);
        mockAxiosPost.mockResolvedValueOnce({
            data: {
                messages: [{ id: 'msg-1', seq: 1, localId: 'local-1', createdAt: 1, updatedAt: 1 }]
            }
        });

        client.sendSessionEvent({ type: 'ready' }, 'event-1');

        await waitForCheck(() => {
            expect(mockAxiosPost).toHaveBeenCalledTimes(1);
        });

        const payload = mockAxiosPost.mock.calls[0][1];
        const decrypted = decrypt(
            session.encryptionKey,
            session.encryptionVariant,
            decodeBase64(payload.messages[0].content)
        );

        expect(decrypted).toEqual({
            role: 'agent',
            content: {
                id: 'event-1',
                type: 'event',
                data: {
                    type: 'ready'
                }
            }
        });
    });

    it('fetchMessages uses after_seq=0 initially and routes user messages to callback', async () => {
        const client = new ApiSessionClient('fake-token', session);
        const onUserMessage = vi.fn();
        client.onUserMessage(onUserMessage);

        const userMessage = {
            role: 'user',
            content: {
                type: 'text',
                text: 'from fetch'
            }
        };

        mockAxiosGet.mockResolvedValueOnce({
            data: {
                messages: [
                    {
                        id: 'msg-1',
                        seq: 1,
                        content: {
                            t: 'encrypted',
                            c: encryptContent(session, userMessage)
                        },
                        localId: null,
                        createdAt: 1000,
                        updatedAt: 1000
                    }
                ],
                hasMore: false
            }
        });

        await (client as any).fetchMessages();

        expect(mockAxiosGet).toHaveBeenCalledTimes(1);
        expect(mockAxiosGet.mock.calls[0][0]).toBe('https://server.test/v3/sessions/test-session-id/messages');
        expect(mockAxiosGet.mock.calls[0][1].params).toEqual({
            after_seq: 0,
            limit: 100
        });
        expect(onUserMessage).toHaveBeenCalledWith(userMessage);
        expect((client as any).lastSeq).toBe(1);
    });

    it('injects the stable transport local id into routed user messages', () => {
        const client = new ApiSessionClient('fake-token', session);
        const onUserMessage = vi.fn();
        client.onUserMessage(onUserMessage);

        (client as any).routeIncomingMessage({
            role: 'user',
            content: { type: 'text', text: 'addressable' },
        }, 'transport-local-id');

        expect(onUserMessage).toHaveBeenCalledWith({
            role: 'user',
            content: { type: 'text', text: 'addressable' },
            localKey: 'transport-local-id',
        });
    });

    // B-766: the briefing board turns owner messages into items by their server localId.
    it('announces every routed user message with its transport local id, even before a runner subscribes', () => {
        const client = new ApiSessionClient('fake-token', session);
        const routed = vi.fn();
        client.on('user-message-routed', routed);
        (client as any).routeIncomingMessage({ role: 'user', content: { type: 'text', text: 'who writes the notes?' }, meta: { sentFrom: 'web' } }, 'owner-local-id');
        expect(routed).toHaveBeenCalledWith({ localId: 'owner-local-id', message: expect.objectContaining({ content: { type: 'text', text: 'who writes the notes?' }, meta: { sentFrom: 'web' } }) });
        // A throwing listener never blocks delivery to the runner.
        client.on('user-message-routed', () => { throw new Error('listener bug'); });
        const onUserMessage = vi.fn();
        client.onUserMessage(onUserMessage);
        (client as any).routeIncomingMessage({ role: 'user', content: { type: 'text', text: 'next' } }, 'second');
        expect(onUserMessage).toHaveBeenLastCalledWith(expect.objectContaining({ localKey: 'second' }));
    });

    it('fetchMessages uses incremental cursor and paginates while hasMore is true', async () => {
        const client = new ApiSessionClient('fake-token', session);
        const onUserMessage = vi.fn();
        client.onUserMessage(onUserMessage);

        (client as any).lastSeq = 2;

        const message3 = {
            role: 'user',
            content: { type: 'text', text: 'm3' }
        };
        const message4 = {
            role: 'user',
            content: { type: 'text', text: 'm4' }
        };

        mockAxiosGet
            .mockResolvedValueOnce({
                data: {
                    messages: [
                        {
                            id: 'msg-3',
                            seq: 3,
                            content: { t: 'encrypted', c: encryptContent(session, message3) },
                            localId: null,
                            createdAt: 3000,
                            updatedAt: 3000
                        }
                    ],
                    hasMore: true
                }
            })
            .mockResolvedValueOnce({
                data: {
                    messages: [
                        {
                            id: 'msg-4',
                            seq: 4,
                            content: { t: 'encrypted', c: encryptContent(session, message4) },
                            localId: null,
                            createdAt: 4000,
                            updatedAt: 4000
                        }
                    ],
                    hasMore: false
                }
            });

        await (client as any).fetchMessages();

        expect(mockAxiosGet).toHaveBeenCalledTimes(2);
        expect(mockAxiosGet.mock.calls[0][1].params.after_seq).toBe(2);
        expect(mockAxiosGet.mock.calls[1][1].params.after_seq).toBe(3);
        expect(onUserMessage).toHaveBeenCalledTimes(2);
        expect((client as any).lastSeq).toBe(4);
    });

    it('fetchMessages stops pagination when hasMore is true but seq cursor does not advance', async () => {
        const client = new ApiSessionClient('fake-token', session);
        (client as any).lastSeq = 2;

        mockAxiosGet
            .mockResolvedValueOnce({
                data: {
                    messages: [],
                    hasMore: true
                }
            })
            .mockRejectedValueOnce(new Error('should not request another page when cursor is stalled'));

        await expect((client as any).fetchMessages()).resolves.toBeUndefined();

        expect(mockAxiosGet).toHaveBeenCalledTimes(1);
        expect(mockAxiosGet.mock.calls[0][1].params.after_seq).toBe(2);
        expect((client as any).lastSeq).toBe(2);
    });

    it('routes non-user fetched messages through EventEmitter message event', async () => {
        const client = new ApiSessionClient('fake-token', session);
        const onUserMessage = vi.fn();
        const onMessage = vi.fn();
        client.onUserMessage(onUserMessage);
        client.on('message', onMessage);

        const userMessage = {
            role: 'user',
            content: { type: 'text', text: 'user text' }
        };
        const agentMessage = {
            role: 'agent',
            content: {
                type: 'output',
                data: { answer: 'agent response' }
            }
        };

        mockAxiosGet.mockResolvedValueOnce({
            data: {
                messages: [
                    {
                        id: 'msg-1',
                        seq: 1,
                        content: { t: 'encrypted', c: encryptContent(session, userMessage) },
                        localId: null,
                        createdAt: 1000,
                        updatedAt: 1000
                    },
                    {
                        id: 'msg-2',
                        seq: 2,
                        content: { t: 'encrypted', c: encryptContent(session, agentMessage) },
                        localId: null,
                        createdAt: 2000,
                        updatedAt: 2000
                    }
                ],
                hasMore: false
            }
        });

        await (client as any).fetchMessages();

        expect(onUserMessage).toHaveBeenCalledTimes(1);
        expect(onUserMessage).toHaveBeenCalledWith(userMessage);
        expect(onMessage).toHaveBeenCalledTimes(1);
        expect(onMessage).toHaveBeenCalledWith(agentMessage);
    });

    it('applies consecutive new-message updates directly (fast path)', () => {
        const client = new ApiSessionClient('fake-token', session);
        const onUserMessage = vi.fn();
        client.onUserMessage(onUserMessage);

        (client as any).lastSeq = 1;
        const userMessage = {
            role: 'user',
            content: { type: 'text', text: 'fast-path' }
        };

        emitSocketEvent('update', createNewMessageUpdate(2, encryptContent(session, userMessage)));

        expect(onUserMessage).toHaveBeenCalledTimes(1);
        expect(onUserMessage).toHaveBeenCalledWith(userMessage);
        expect((client as any).lastSeq).toBe(2);
        expect(mockAxiosGet).not.toHaveBeenCalled();
    });

    it('invalidates receive sync and fetches on seq gap', async () => {
        const client = new ApiSessionClient('fake-token', session);
        (client as any).lastSeq = 1;

        mockAxiosGet.mockResolvedValueOnce({
            data: {
                messages: [],
                hasMore: false
            }
        });

        emitSocketEvent('update', createNewMessageUpdate(3, encryptContent(session, {
            role: 'user',
            content: { type: 'text', text: 'gap' }
        })));

        await waitForCheck(() => {
            expect(mockAxiosGet).toHaveBeenCalledTimes(1);
        });
        expect(mockAxiosGet.mock.calls[0][1].params.after_seq).toBe(1);
    });

    it('invalidates receive sync on first message when lastSeq is 0', async () => {
        const client = new ApiSessionClient('fake-token', session);

        mockAxiosGet.mockResolvedValueOnce({
            data: {
                messages: [],
                hasMore: false
            }
        });

        emitSocketEvent('update', createNewMessageUpdate(1, encryptContent(session, {
            role: 'user',
            content: { type: 'text', text: 'first' }
        })));

        await waitForCheck(() => {
            expect(mockAxiosGet).toHaveBeenCalledTimes(1);
        });
        expect(mockAxiosGet.mock.calls[0][1].params.after_seq).toBe(0);
    });

    it('B-265 reconnect: a server-seeded cursor fetches only what came after it and never routes a message twice', async () => {
        const client = new ApiSessionClient('fake-token', session, { initialSeq: 40 });
        const onUserMessage = vi.fn();
        client.onUserMessage(onUserMessage);
        const msg = { role: 'user', content: { type: 'text', text: 'after-restore' } };
        const newMessage = (seq: number, localId: string) => {
            const update = createNewMessageUpdate(seq, encryptContent(session, msg));
            const body = update.body as Extract<Update['body'], { t: 'new-message' }>;
            body.message.localId = localId;
            return { update, message: body.message };
        };

        // First fetch is in flight (armed by socket connect) …
        let resolveFetch!: (value: unknown) => void;
        mockAxiosGet.mockImplementationOnce(() => new Promise((resolve) => { resolveFetch = resolve; }));
        emitSocketEvent('connect');
        await waitForCheck(() => expect(mockAxiosGet).toHaveBeenCalledTimes(1));
        expect(mockAxiosGet.mock.calls[0][1].params.after_seq).toBe(40);

        // … when seq 41 arrives on the socket: NOT routed directly (the fetch
        // will return it) — only a re-fetch is requested.
        const m41 = newMessage(41, 'local-41');
        emitSocketEvent('update', m41.update);
        expect(onUserMessage).not.toHaveBeenCalled();

        mockAxiosGet.mockResolvedValueOnce({ data: { messages: [], hasMore: false } });
        resolveFetch({ data: { messages: [m41.message], hasMore: false } });
        await waitForCheck(() => expect(onUserMessage).toHaveBeenCalledTimes(1));
        expect(onUserMessage).toHaveBeenCalledWith({ ...msg, localKey: 'local-41' });
        expect((client as any).lastSeq).toBe(41);

        // Fast path is live once the initial fetch completed.
        await waitForCheck(() => expect((client as any).awaitingInitialFetch).toBe(false));
        const m42 = newMessage(42, 'local-42');
        emitSocketEvent('update', m42.update);
        expect(onUserMessage).toHaveBeenCalledTimes(2);
        // and a later fetch that echoes seq 42 does not route it again
        mockAxiosGet.mockResolvedValueOnce({ data: { messages: [m42.message], hasMore: false } });
        await (client as any).fetchMessages();
        expect(onUserMessage).toHaveBeenCalledTimes(2);
    });

    it('B-940b resume: below the previous exit cursor only the messages it held undelivered are routed again — once, in seq order', async () => {
        // Previous wrapper: cursor 45, held seq 42 (a session message behind
        // Claude Code's own turn) and 44 (the owner's, still queued); 43 and 45
        // were delivered. Resume seeds at 41 (just before the oldest held).
        const client = new ApiSessionClient('fake-token', session, { initialSeq: 41, redeliver: { upToSeq: 45, localIds: ['peer-42', 'owner-44'] } });
        const onUserMessage = vi.fn();
        client.onUserMessage(onUserMessage);
        const record = (seq: number, localId: string, text: string, meta?: Record<string, unknown>) => {
            const update = createNewMessageUpdate(seq, encryptContent(session, { role: 'user', content: { type: 'text', text }, ...(meta ? { meta } : {}) }));
            const body = update.body as Extract<Update['body'], { t: 'new-message' }>;
            body.message.localId = localId;
            return body.message;
        };
        mockAxiosGet.mockResolvedValueOnce({ data: { messages: [
            record(42, 'peer-42', 'from A', { sentFrom: 'session-peer' }),
            record(43, 'owner-43', 'already answered'),
            record(44, 'owner-44', 'owner queued'),
            record(45, 'owner-45', 'already answered too'),
            record(46, 'owner-46', 'sent while offline'),
        ], hasMore: false } });
        await (client as any).fetchMessages();
        expect(onUserMessage.mock.calls.map(([m]) => m.localKey)).toEqual(['peer-42', 'owner-44', 'owner-46']);
        // The session message keeps its sender (B-940: still non-user downstream).
        expect(onUserMessage.mock.calls[0][0].meta).toEqual({ sentFrom: 'session-peer' });
        expect((client as any).lastSeq).toBe(46);
        expect((client as any).redeliver).toBeNull();
        // A later fetch echoing them does not route them again.
        mockAxiosGet.mockResolvedValueOnce({ data: { messages: [record(42, 'peer-42', 'from A'), record(44, 'owner-44', 'owner queued')], hasMore: false } });
        await (client as any).fetchMessages();
        expect(onUserMessage).toHaveBeenCalledTimes(3);
    });

    it('B-940b exit: undelivered messages with a known seq are handed over (never tombstoned afterwards); the rest is returned for a tombstone', async () => {
        const client = new ApiSessionClient('fake-token', session, { initialSeq: 40 });
        client.onUserMessage(vi.fn());
        const record = (seq: number, localId: string) => {
            const update = createNewMessageUpdate(seq, encryptContent(session, { role: 'user', content: { type: 'text', text: localId } }));
            const body = update.body as Extract<Update['body'], { t: 'new-message' }>;
            body.message.localId = localId;
            return body.message;
        };
        mockAxiosGet.mockResolvedValueOnce({ data: { messages: [record(41, 'a'), record(42, 'b')], hasMore: false } });
        await (client as any).fetchMessages();
        const sent = vi.spyOn(client as any, 'sendSessionProtocolMessage').mockImplementation(() => undefined);
        expect(client.handOverUndelivered(['b', 'a', 'never-routed', 'a'])).toEqual({
            redeliver: [{ seq: 41, localId: 'a' }, { seq: 42, localId: 'b' }],
            unreplayable: ['never-routed'],
        });
        client.sendQueueCancelReason(['a', 'b'], 'aborted');
        expect(sent).not.toHaveBeenCalled();
        client.sendQueueCancelReason(['a', 'other'], 'aborted');
        expect(sent).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(sent.mock.calls[0][0])).toContain('"targetLocalKeys":["other"]');
    });

    it('invalidates receive sync for duplicate and stale seq values', async () => {
        const client = new ApiSessionClient('fake-token', session);
        (client as any).lastSeq = 5;

        mockAxiosGet.mockResolvedValue({
            data: {
                messages: [],
                hasMore: false
            }
        });

        emitSocketEvent('update', createNewMessageUpdate(5, encryptContent(session, {
            role: 'user',
            content: { type: 'text', text: 'duplicate' }
        })));
        emitSocketEvent('update', createNewMessageUpdate(4, encryptContent(session, {
            role: 'user',
            content: { type: 'text', text: 'stale' }
        })));

        await waitForCheck(() => {
            expect(mockAxiosGet).toHaveBeenCalledTimes(2);
        });
        expect(mockAxiosGet.mock.calls[0][1].params.after_seq).toBe(5);
        expect(mockAxiosGet.mock.calls[1][1].params.after_seq).toBe(5);
    });

    it('B-806: own POST ack ahead of a gap Web update does not skip the Web message (catch-up fetch)', async () => {
        const client = new ApiSessionClient('fake-token', session);
        const onUserMessage = vi.fn();
        const onMessage = vi.fn();
        client.onUserMessage(onUserMessage);
        client.on('message', onMessage);
        (client as any).lastSeq = 10;

        // Web's central fallback stored seq 11; our output got 12 and its ack
        // arrives before 11's update (or while the socket is down).
        const webMessage = { role: 'user', content: { type: 'text', text: 'from web via central' } };
        const ownOutput = { role: 'agent', content: { type: 'codex', data: { type: 'own' } }, meta: { sentFrom: 'cli' } };
        mockAxiosPost.mockResolvedValueOnce({
            data: { messages: [{ id: 'msg-12', seq: 12, localId: 'own-12', createdAt: 12, updatedAt: 12 }] }
        });
        mockAxiosGet.mockResolvedValueOnce({
            data: {
                messages: [
                    { id: 'msg-11', seq: 11, localId: 'web-11', content: { t: 'encrypted', c: encryptContent(session, webMessage) }, createdAt: 11, updatedAt: 11 },
                    { id: 'msg-12', seq: 12, localId: 'own-12', content: { t: 'encrypted', c: encryptContent(session, ownOutput) }, createdAt: 12, updatedAt: 12 },
                ],
                hasMore: false
            }
        });

        client.sendCodexMessage({ type: 'own' });

        await waitForCheck(() => {
            expect(mockAxiosGet).toHaveBeenCalledTimes(1);
        });
        expect(mockAxiosGet.mock.calls[0][1].params.after_seq).toBe(10);
        await waitForCheck(() => {
            expect(onUserMessage).toHaveBeenCalledTimes(1);
        });
        expect(onUserMessage).toHaveBeenCalledWith(expect.objectContaining({ content: { type: 'text', text: 'from web via central' } }));
        expect(onMessage).not.toHaveBeenCalled();
        expect((client as any).lastSeq).toBe(12);

        // The late update for 11 is not routed a second time.
        const late = createNewMessageUpdate(11, encryptContent(session, webMessage));
        (late.body as any).message.localId = 'web-11';
        emitSocketEvent('update', late);
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(onUserMessage).toHaveBeenCalledTimes(1);
    });

    it('B-806: a gap Web update arriving after our ack is routed by the fast path and the cursor closes over our seq', async () => {
        const client = new ApiSessionClient('fake-token', session);
        const onUserMessage = vi.fn();
        client.onUserMessage(onUserMessage);
        (client as any).lastSeq = 10;
        // The gap fetch is still in flight when 11's update lands.
        mockAxiosGet.mockImplementationOnce(() => new Promise(() => undefined));
        mockAxiosPost.mockResolvedValueOnce({
            data: { messages: [{ id: 'msg-12', seq: 12, localId: 'own-12', createdAt: 12, updatedAt: 12 }] }
        });

        client.sendCodexMessage({ type: 'own' });
        await waitForCheck(() => {
            expect(mockAxiosPost).toHaveBeenCalledTimes(1);
            expect((client as any).pendingOutbox).toHaveLength(0);
        });
        expect((client as any).lastSeq).toBe(10);

        const webMessage = { role: 'user', content: { type: 'text', text: 'late update' } };
        emitSocketEvent('update', createNewMessageUpdate(11, encryptContent(session, webMessage)));

        expect(onUserMessage).toHaveBeenCalledTimes(1);
        expect((client as any).lastSeq).toBe(12);
    });

    it('B-806: a fetch page that lands after the cursor moved past it routes nothing again', async () => {
        const client = new ApiSessionClient('fake-token', session);
        const onMessage = vi.fn();
        client.on('message', onMessage);
        (client as any).lastSeq = 10;
        let resolveGet: (value: unknown) => void = () => undefined;
        mockAxiosGet.mockImplementationOnce(() => new Promise((resolve) => { resolveGet = resolve; }));

        const fetching = (client as any).fetchMessages();
        // Meanwhile the fast path handled 11 and 12.
        (client as any).lastSeq = 12;
        resolveGet({
            data: {
                messages: [
                    { id: 'msg-12', seq: 12, localId: 'own-12', content: { t: 'encrypted', c: encryptContent(session, { role: 'agent', content: { type: 'codex', data: {} } }) }, createdAt: 12, updatedAt: 12 },
                ],
                hasMore: false
            }
        });
        await fetching;

        expect(onMessage).not.toHaveBeenCalled();
        expect((client as any).lastSeq).toBe(12);
    });

    it('updates lastSeq after successful outbox flush and never moves it backward', async () => {
        const client = new ApiSessionClient('fake-token', session);
        (client as any).lastSeq = 10;

        mockAxiosPost.mockResolvedValueOnce({
            data: {
                messages: [{ id: 'msg-9', seq: 9, localId: 'l9', createdAt: 9, updatedAt: 9 }]
            }
        });

        client.sendCodexMessage({ type: 'older' });
        await waitForCheck(() => {
            expect(mockAxiosPost).toHaveBeenCalledTimes(1);
        });
        expect((client as any).lastSeq).toBe(10);

        mockAxiosPost.mockResolvedValueOnce({
            data: {
                messages: [{ id: 'msg-11', seq: 11, localId: 'l11', createdAt: 11, updatedAt: 11 }]
            }
        });

        client.sendCodexMessage({ type: 'newer' });
        await waitForCheck(() => {
            expect(mockAxiosPost).toHaveBeenCalledTimes(2);
        });
        expect((client as any).lastSeq).toBe(11);
    });

    it('flushOutbox tolerates missing response.data.messages and keeps lastSeq unchanged', async () => {
        const client = new ApiSessionClient('fake-token', session);
        (client as any).lastSeq = 7;

        mockAxiosPost.mockResolvedValueOnce({
            data: {}
        });

        client.sendCodexMessage({ type: 'no-messages-field' });
        await waitForCheck(() => {
            expect(mockAxiosPost).toHaveBeenCalledTimes(1);
        });

        expect((client as any).lastSeq).toBe(7);
        expect((client as any).pendingOutbox).toHaveLength(0);
    });

    it('triggers receive catch-up fetch on socket reconnect', async () => {
        new ApiSessionClient('fake-token', session);

        mockAxiosGet.mockResolvedValueOnce({
            data: {
                messages: [],
                hasMore: false
            }
        });

        emitSocketEvent('connect');

        await waitForCheck(() => {
            expect(mockAxiosGet).toHaveBeenCalledTimes(1);
        });
        expect(mockAxiosGet.mock.calls[0][1].params.after_seq).toBe(0);
    });

    it('stops send and receive sync loops on close', async () => {
        const client = new ApiSessionClient('fake-token', session);
        await client.close();

        mockAxiosGet.mockResolvedValue({
            data: {
                messages: [],
                hasMore: false
            }
        });
        mockAxiosPost.mockResolvedValue({
            data: {
                messages: []
            }
        });

        emitSocketEvent('update', createNewMessageUpdate(1, encryptContent(session, {
            role: 'user',
            content: { type: 'text', text: 'after-close' }
        })));
        client.sendCodexMessage({ type: 'after-close-send' });

        await new Promise((resolve) => setTimeout(resolve, 20));

        expect(mockSocket.close).toHaveBeenCalledTimes(1);
        expect(mockAxiosGet).not.toHaveBeenCalled();
        expect(mockAxiosPost).not.toHaveBeenCalled();
    });

    it('persists a relayed user message before routing it and ignores the central echo', async () => {
        (session.metadata as any).machineId = 'machine-1';
        const relayHandlers: SocketHandlers = {};
        const relaySocket = {
            connected: true,
            on: vi.fn((event: string, handler: SocketHandler) => {
                (relayHandlers[event] ||= []).push(handler);
            }),
            emit: vi.fn(),
            close: vi.fn(),
        };
        mockIo.mockReturnValueOnce(mockSocket).mockReturnValueOnce(relaySocket);
        vi.stubGlobal('fetch', vi.fn(async () => ({
            ok: true,
            json: async () => ({
                assignment: {
                    relayId: 'sin',
                    url: 'https://relay.test',
                    region: 'Singapore',
                    token: 'relay-token',
                    expiresAt: Date.now() + 60_000,
                },
            }),
        })));
        const client = new ApiSessionClient('fake-token', session);
        const onUserMessage = vi.fn();
        client.onUserMessage(onUserMessage);
        await (client as any).connectSessionRelay();

        const encrypted = encryptContent(session, {
            role: 'user',
            content: { type: 'text', text: 'relay first' },
        });
        mockAxiosPost.mockResolvedValueOnce({
            data: { messages: [{ id: 'stored-1', seq: 1, localId: 'local-relay', createdAt: 1, updatedAt: 1 }] },
        });
        const ack = vi.fn();
        await relayHandlers['session-message-deliver'][0]({
            sessionId: session.id,
            messages: [{ localId: 'local-relay', content: encrypted }],
        }, ack);

        expect(mockAxiosPost).toHaveBeenCalledBefore(onUserMessage);
        // B-508: relay-delivered CLIENT messages are stamped so the server can tell them from this wrapper's own output.
        expect(mockAxiosPost).toHaveBeenLastCalledWith(expect.stringContaining('/v3/sessions/'), { messages: [{ localId: 'local-relay', content: encrypted }] }, expect.objectContaining({ headers: expect.objectContaining({ 'X-Happy-Message-Origin': 'relay-client', 'X-Happy-Client': expect.stringMatching(/^cli-coding-session\//) }) }));
        expect(onUserMessage).toHaveBeenCalledTimes(1);
        expect(ack).toHaveBeenCalledWith(expect.objectContaining({ ok: true }));

        emitSocketEvent('update', {
            ...createNewMessageUpdate(1, encrypted),
            body: {
                ...createNewMessageUpdate(1, encrypted).body,
                message: {
                    ...(createNewMessageUpdate(1, encrypted).body as any).message,
                    localId: 'local-relay',
                },
            },
        });
        expect(onUserMessage).toHaveBeenCalledTimes(1);

        const centralFirst = encryptContent(session, {
            role: 'user',
            content: { type: 'text', text: 'central fallback won the race' },
        });
        const centralUpdate = createNewMessageUpdate(2, centralFirst);
        (centralUpdate.body as any).message.localId = 'local-central-first';
        emitSocketEvent('update', centralUpdate);
        expect(onUserMessage).toHaveBeenCalledTimes(2);

        mockAxiosPost.mockResolvedValueOnce({
            data: { messages: [{ id: 'stored-2', seq: 2, localId: 'local-central-first', createdAt: 2, updatedAt: 2 }] },
        });
        await relayHandlers['session-message-deliver'][0]({
            sessionId: session.id,
            messages: [{ localId: 'local-central-first', content: centralFirst }],
        }, vi.fn());
        expect(onUserMessage).toHaveBeenCalledTimes(2);
    });

    // B-460: the relay path accepts a message, then its own persist POST hangs
    // (flaky link); the web's 3 s ack budget expires and its central fallback
    // persists the same localId. Before the fix the runner treated the server
    // echo as "mine, handled later" and swallowed it, then the POST timed out
    // into a silent catch: the message was lost with zero log lines.
    async function connectRelayForTest() {
        (session.metadata as any).machineId = 'machine-1';
        const relayHandlers: SocketHandlers = {};
        const relaySocket = {
            connected: true,
            on: vi.fn((event: string, handler: SocketHandler) => {
                (relayHandlers[event] ||= []).push(handler);
            }),
            emit: vi.fn(),
            close: vi.fn(),
        };
        mockIo.mockReturnValueOnce(mockSocket).mockReturnValueOnce(relaySocket);
        vi.stubGlobal('fetch', vi.fn(async () => ({
            ok: true,
            json: async () => ({
                assignment: {
                    relayId: 'sin',
                    url: 'https://relay.test',
                    region: 'Singapore',
                    token: 'relay-token',
                    expiresAt: Date.now() + 60_000,
                },
            }),
        })));
        const client = new ApiSessionClient('fake-token', session);
        const onUserMessage = vi.fn();
        client.onUserMessage(onUserMessage);
        await (client as any).connectSessionRelay();
        return { client, onUserMessage, deliver: relayHandlers['session-message-deliver'][0] };
    }

    function echoUpdate(seq: number, encrypted: string, localId: string): Update {
        const update = createNewMessageUpdate(seq, encrypted);
        (update.body as any).message.localId = localId;
        return update;
    }

    it('B-1009 forwards the relay proof unchanged and drops a malformed one', async () => {
        const { client, deliver } = await connectRelayForTest();
        (client as any).lastSeq = 0;
        const encrypted = encryptContent(session, { role: 'user', content: { type: 'text', text: 'proved' } });
        mockAxiosPost.mockResolvedValueOnce({ data: { messages: [{ id: 'p1', seq: 1, localId: 'local-proof', createdAt: 1, updatedAt: 1 }] } });
        await deliver({ sessionId: session.id, messages: [{ localId: 'local-proof', content: encrypted }], origin: 'aGVh.cGF5.c2ln' }, vi.fn());
        // Exactly the bytes the relay hashed, plus the proof header.
        expect(mockAxiosPost).toHaveBeenLastCalledWith(expect.stringContaining('/v3/sessions/'), { messages: [{ localId: 'local-proof', content: encrypted }] },
            expect.objectContaining({ headers: expect.objectContaining({ 'X-Happy-Message-Attestation': 'aGVh.cGF5.c2ln' }) }));

        mockAxiosPost.mockResolvedValueOnce({ data: { messages: [{ id: 'p2', seq: 2, localId: 'local-bad', createdAt: 2, updatedAt: 2 }] } });
        await deliver({ sessionId: session.id, messages: [{ localId: 'local-bad', content: encrypted }], origin: 'bad\r\nX: 1' }, vi.fn());
        expect(mockAxiosPost.mock.calls.at(-1)?.[2]?.headers).not.toHaveProperty('X-Happy-Message-Attestation');
    });

    it('B-460 routes a relay-accepted message from the central echo while its own persist is still in flight, exactly once', async () => {
        const { client, onUserMessage, deliver } = await connectRelayForTest();
        (client as any).lastSeq = 1;
        (client as any).awaitingInitialFetch = false;

        const encrypted = encryptContent(session, {
            role: 'user',
            content: { type: 'text', text: 'echo wins the race' },
        });
        let resolvePost!: (value: unknown) => void;
        mockAxiosPost.mockReturnValueOnce(new Promise((resolve) => { resolvePost = resolve; }));
        const ack = vi.fn();
        const delivered = deliver({
            sessionId: session.id,
            messages: [{ localId: 'local-hang', content: encrypted }],
        }, ack);
        await Promise.resolve();
        expect(onUserMessage).not.toHaveBeenCalled();

        // The web gave up waiting on our ack and persisted centrally; the
        // server echoes seq 2 with our localId.
        emitSocketEvent('update', echoUpdate(2, encrypted, 'local-hang'));
        expect(onUserMessage).toHaveBeenCalledTimes(1);
        expect(onUserMessage.mock.calls[0][0].content.text).toBe('echo wins the race');
        expect((client as any).lastSeq).toBe(2);

        // Our POST finally returns (dedup'd by localId server-side): no second routing.
        resolvePost({ data: { messages: [{ id: 'stored-2', seq: 2, localId: 'local-hang', createdAt: 2, updatedAt: 2 }] } });
        await delivered;
        expect(onUserMessage).toHaveBeenCalledTimes(1);
        expect(ack).toHaveBeenCalledWith(expect.objectContaining({ ok: true }));
        expect(mockAxiosGet).not.toHaveBeenCalled();
    });

    it('B-460 keeps the echo-routed message and logs when the relay persist ultimately fails', async () => {
        const { client, onUserMessage, deliver } = await connectRelayForTest();
        (client as any).lastSeq = 1;
        (client as any).awaitingInitialFetch = false;

        const encrypted = encryptContent(session, {
            role: 'user',
            content: { type: 'text', text: 'persist times out' },
        });
        let rejectPost!: (error: unknown) => void;
        mockAxiosPost.mockReturnValueOnce(new Promise((_resolve, reject) => { rejectPost = reject; }));
        const ack = vi.fn();
        const delivered = deliver({
            sessionId: session.id,
            messages: [{ localId: 'local-timeout', content: encrypted }],
        }, ack);
        await Promise.resolve();

        emitSocketEvent('update', echoUpdate(2, encrypted, 'local-timeout'));
        expect(onUserMessage).toHaveBeenCalledTimes(1);

        rejectPost(new Error('timeout of 60000ms exceeded'));
        await delivered;
        expect(onUserMessage).toHaveBeenCalledTimes(1);
        expect(ack).toHaveBeenCalledWith({ ok: false, error: 'timeout of 60000ms exceeded' });
        const { logger } = await import('@/ui/logger');
        expect(logger.debug).toHaveBeenCalledWith(expect.stringContaining('Relay-delivered persist failed for 1 message(s) (1 already routed via central echo)'));
        // The relay bookkeeping is clean: a later central echo of the same id is not a duplicate route either.
        expect((client as any).directInboundLocalIds.has('local-timeout')).toBe(false);
    });

    it('B-460 routes a relay-accepted message from the catch-up fetch when the echo arrives with a seq gap', async () => {
        const { client, onUserMessage, deliver } = await connectRelayForTest();
        (client as any).lastSeq = 1;
        (client as any).awaitingInitialFetch = false;

        const encrypted = encryptContent(session, {
            role: 'user',
            content: { type: 'text', text: 'gap then fetch' },
        });
        mockAxiosPost.mockReturnValueOnce(new Promise(() => undefined)); // never resolves
        void deliver({
            sessionId: session.id,
            messages: [{ localId: 'local-gap', content: encrypted }],
        }, vi.fn());
        await Promise.resolve();

        const agentOutput = encryptContent(session, { role: 'agent', content: { type: 'output', data: {} } });
        mockAxiosGet.mockResolvedValueOnce({
            data: {
                messages: [
                    { id: 'm2', seq: 2, localId: null, content: { t: 'encrypted', c: agentOutput }, createdAt: 2, updatedAt: 2 },
                    { id: 'm3', seq: 3, localId: 'local-gap', content: { t: 'encrypted', c: encrypted }, createdAt: 3, updatedAt: 3 },
                ],
                hasMore: false,
            },
        });
        emitSocketEvent('update', echoUpdate(3, encrypted, 'local-gap'));
        await waitForCheck(() => {
            expect(onUserMessage).toHaveBeenCalledTimes(1);
        });
        expect(onUserMessage.mock.calls[0][0].content.text).toBe('gap then fetch');
        expect((client as any).lastSeq).toBe(3);
        expect((client as any).routedInboundLocalIds.has('local-gap')).toBe(true);
    });

    it('B-806b: a relay message above a seq gap waits for the catch-up fetch and reaches the agent after the earlier Web message', async () => {
        const { client, onUserMessage, deliver } = await connectRelayForTest();
        (client as any).lastSeq = 10;
        (client as any).awaitingInitialFetch = false;

        // Web tab B (central fallback) stored seq 11 while our socket was down;
        // tab A's message came through the relay and our persist got seq 12.
        const earlier = encryptContent(session, { role: 'user', content: { type: 'text', text: 'N via central' } });
        const later = encryptContent(session, { role: 'user', content: { type: 'text', text: 'M via relay' } });
        mockAxiosPost.mockResolvedValueOnce({
            data: { messages: [{ id: 'stored-12', seq: 12, localId: 'relay-12', createdAt: 12, updatedAt: 12 }] },
        });
        let resolveGet!: (value: unknown) => void;
        mockAxiosGet.mockReturnValueOnce(new Promise((resolve) => { resolveGet = resolve; }));
        const ack = vi.fn();
        await deliver({ sessionId: session.id, messages: [{ localId: 'relay-12', content: later }] }, ack);

        expect(ack).toHaveBeenCalledWith(expect.objectContaining({ ok: true }));
        await waitForCheck(() => {
            expect(mockAxiosGet).toHaveBeenCalledTimes(1);
        });
        expect(mockAxiosGet.mock.calls[0][1].params.after_seq).toBe(10);
        // Not routed yet, and an exit stamp now (messageCursor) would replay both, not run M twice.
        expect(onUserMessage).not.toHaveBeenCalled();
        expect(client.messageCursor).toBe(10);

        resolveGet({
            data: {
                messages: [
                    { id: 'stored-11', seq: 11, localId: 'web-11', content: { t: 'encrypted', c: earlier }, createdAt: 11, updatedAt: 11 },
                    { id: 'stored-12', seq: 12, localId: 'relay-12', content: { t: 'encrypted', c: later }, createdAt: 12, updatedAt: 12 },
                ],
                hasMore: false,
            },
        });
        await waitForCheck(() => {
            expect(onUserMessage).toHaveBeenCalledTimes(2);
        });
        expect(onUserMessage.mock.calls.map((call) => call[0].content.text)).toEqual(['N via central', 'M via relay']);
        expect(client.messageCursor).toBe(12);

        // The central echo of M arriving late is not a second route.
        emitSocketEvent('update', echoUpdate(12, later, 'relay-12'));
        expect(onUserMessage).toHaveBeenCalledTimes(2);
    });

    it('B-806b: before the history is read (cursor 0, skipping first fetch) a relay message is still routed at once', async () => {
        const { client, onUserMessage, deliver } = await connectRelayForTest();
        client.skipExistingMessages();
        const encrypted = encryptContent(session, { role: 'user', content: { type: 'text', text: 'first relay message' } });
        mockAxiosPost.mockResolvedValueOnce({
            data: { messages: [{ id: 'stored-7', seq: 7, localId: 'relay-7', createdAt: 7, updatedAt: 7 }] },
        });
        await deliver({ sessionId: session.id, messages: [{ localId: 'relay-7', content: encrypted }] }, vi.fn());
        expect(onUserMessage).toHaveBeenCalledTimes(1);
        expect(onUserMessage.mock.calls[0][0].content.text).toBe('first relay message');
    });

    it('B-460 logs a user-role envelope that fails UserMessageSchema instead of dropping it silently', async () => {
        const client = new ApiSessionClient('fake-token', session);
        const onUserMessage = vi.fn();
        const onGeneric = vi.fn();
        client.onUserMessage(onUserMessage);
        client.on('message', onGeneric);
        (client as any).lastSeq = 1;

        emitSocketEvent('update', createNewMessageUpdate(2, encryptContent(session, {
            role: 'user',
            content: { type: 'text', text: 42 },
        })));

        expect(onUserMessage).not.toHaveBeenCalled();
        expect(onGeneric).toHaveBeenCalledTimes(1);
        const { logger } = await import('@/ui/logger');
        expect(logger.debug).toHaveBeenCalledWith(
            expect.stringContaining('did not match UserMessageSchema'),
            expect.objectContaining({ issues: expect.arrayContaining([expect.stringContaining('content.text')]) }),
        );
    });

    it('pushes centrally committed output to the session relay with authoritative id and seq', async () => {
        (session.metadata as any).machineId = 'machine-1';
        const relaySocket = {
            connected: true,
            on: vi.fn(),
            emit: vi.fn(),
            close: vi.fn(),
        };
        mockIo.mockReturnValueOnce(mockSocket).mockReturnValueOnce(relaySocket);
        vi.stubGlobal('fetch', vi.fn(async () => ({
            ok: true,
            json: async () => ({
                assignment: {
                    relayId: 'sin',
                    url: 'https://relay.test',
                    region: 'Singapore',
                    token: 'relay-token',
                    expiresAt: Date.now() + 60_000,
                },
            }),
        })));
        const client = new ApiSessionClient('fake-token', session);
        await (client as any).connectSessionRelay();
        mockAxiosPost.mockImplementationOnce(async (_url, body) => ({
            data: {
                messages: [{
                    id: 'stored-output',
                    seq: 7,
                    localId: body.messages[0].localId,
                    createdAt: 7,
                    updatedAt: 7,
                }],
            },
        }));

        client.sendCodexMessage({ type: 'delta', text: 'fast output' });
        await waitForCheck(() => {
            expect(relaySocket.emit).toHaveBeenCalledWith('session-message-committed', expect.objectContaining({
                sessionId: session.id,
                messages: [expect.objectContaining({ id: 'stored-output', seq: 7, content: expect.any(String) })],
            }));
        });
    });
    describe('B-942: a message the server will never take does not hold back the session', () => {
        const rejection = (status: number, error?: string) => Object.assign(new Error(`HTTP ${status}`), { response: { status, data: error ? { error } : {} } });
        const posted = (call: number) => mockAxiosPost.mock.calls[call][1].messages as Array<{ content: string; localId: string }>;
        const decoded = (item: { content: string }) => decrypt(session.encryptionKey, session.encryptionVariant, decodeBase64(item.content)) as any;
        const accept = () => mockAxiosPost.mockImplementation(async (_url: string, body: any) => ({
            data: { messages: body.messages.map((m: any, i: number) => ({ id: `m-${m.localId}`, seq: 100 + i, localId: m.localId, createdAt: 1, updatedAt: 1 })) },
        }));
        /** Queue several messages before the first flush plans its batch. */
        const queue = (client: ApiSessionClient, types: string[]) => {
            for (const type of types) (client as any).enqueueMessage({ role: 'agent', content: { type: 'codex', data: { type } } }, false);
            (client as any).sendSync.invalidate();
        };

        it('B-1003: persists the selected model on the answer without claiming an upstream report', async () => {
            const client = new ApiSessionClient('fake-token', session);
            accept();
            client.sendSessionProtocolMessage(createEnvelope('agent', { t: 'text', text: 'Answer' }, { turn: 'turn-A' }), undefined, 'model-A');
            await waitForCheck(() => expect((client as any).pendingOutbox).toHaveLength(0));
            expect(decoded(posted(0)[0])).toMatchObject({
                role: 'session', content: { turn: 'turn-A' }, meta: { model: 'model-A' },
            });
            expect(decoded(posted(0)[0]).meta).not.toHaveProperty('reportedModel');
        });

        it('a single message refused with 413 is replaced by a visible notice, and what follows it goes out', async () => {
            const client = new ApiSessionClient('fake-token', session);
            mockAxiosPost.mockRejectedValueOnce(rejection(413));
            accept();
            client.sendCodexMessage({ type: 'huge-diff' });
            await waitForCheck(() => expect((client as any).pendingOutbox).toHaveLength(0));
            client.sendCodexMessage({ type: 'reply' });
            await waitForCheck(() => expect((client as any).pendingOutbox).toHaveLength(0));
            expect(mockAxiosPost).toHaveBeenCalledTimes(3);
            const notice = decoded(posted(1)[0]);
            expect(notice.content.data).toMatchObject({ type: 'message', kind: 'outbox-rejected' });
            expect(notice.content.data.message).toContain('HTTP 413');
            expect(decoded(posted(2)[0]).content.data.type).toBe('reply');
        });

        it('a refused batch is split until the one message the server refuses is found (the 0.2.178 stall)', async () => {
            const client = new ApiSessionClient('fake-token', session);
            const accepted: string[] = [];
            // The server refuses any request that carries "bad".
            mockAxiosPost.mockImplementation(async (_url: string, body: any) => {
                const types = body.messages.map((m: any) => decoded(m).content.data.kind ?? decoded(m).content.data.type);
                if (types.includes('bad')) throw rejection(413);
                accepted.push(...types);
                return { data: { messages: body.messages.map((m: any, i: number) => ({ id: m.localId, seq: 10 + i, localId: m.localId, createdAt: 1, updatedAt: 1 })) } };
            });
            queue(client, ['bad', 'a', 'b', 'c']);
            await waitForCheck(() => expect((client as any).pendingOutbox).toHaveLength(0));
            expect(accepted).toEqual(['outbox-rejected', 'a', 'b', 'c']);
            expect(mockAxiosPost.mock.calls[0][1].messages).toHaveLength(4);
            // 4 → 2 → 1 refused, then the notice and the rest one by one: bounded, not forever.
            expect(mockAxiosPost.mock.calls.map((call) => call[1].messages.length)).toEqual([4, 2, 1, 1, 1, 1, 1]);
            // The cap lasts until the outbox drains.
            expect((client as any).outboxCountCap).toBeNull();
        });

        it('a single message refused with 400 is replaced too', async () => {
            const client = new ApiSessionClient('fake-token', session);
            mockAxiosPost.mockRejectedValueOnce(rejection(400));
            accept();
            client.sendCodexMessage({ type: 'invalid' });
            await waitForCheck(() => expect((client as any).pendingOutbox).toHaveLength(0));
            expect(decoded(posted(1)[0]).content.data.message).toContain('HTTP 400');
        });

        it('a message over the request limit is replaced by a notice, not dropped without a word', async () => {
            const client = new ApiSessionClient('fake-token', session);
            accept();
            client.sendCodexMessage({ type: 'diff', unified_diff: 'x'.repeat(1024 * 1024) });
            await waitForCheck(() => expect((client as any).pendingOutbox).toHaveLength(0));
            expect(mockAxiosPost).toHaveBeenCalledTimes(1);
            const notice = decoded(posted(0)[0]);
            expect(notice.content.data.kind).toBe('outbox-rejected');
            expect(notice.content.data.message).toMatch(/^A 1\.\d MB record .* larger than the server accepts/);
        });

        it('a refused notice is dropped — nothing loops', async () => {
            const client = new ApiSessionClient('fake-token', session);
            mockAxiosPost.mockRejectedValueOnce(rejection(413)).mockRejectedValueOnce(rejection(413));
            accept();
            client.sendCodexMessage({ type: 'huge' });
            await waitForCheck(() => expect((client as any).pendingOutbox).toHaveLength(0));
            expect(mockAxiosPost).toHaveBeenCalledTimes(2);
            client.sendCodexMessage({ type: 'next' });
            await waitForCheck(() => expect(mockAxiosPost).toHaveBeenCalledTimes(3));
            expect(decoded(posted(2)[0]).content.data.type).toBe('next');
        });

        it('B-951: a refused turn-start comes back as a bare turn-start, so the turn still ends', async () => {
            const client = new ApiSessionClient('fake-token', session);
            const accepted: any[] = [];
            // Fault injection: the server refuses the first turn-start it sees (once), takes the rest.
            let refusedOnce = false;
            mockAxiosPost.mockImplementation(async (_url: string, body: any) => {
                const bodies = body.messages.map((m: any) => decoded(m));
                if (!refusedOnce && bodies.some((b: any) => b.role === 'session' && b.content.ev.t === 'turn-start')) { refusedOnce = true; throw rejection(422); }
                accepted.push(...bodies);
                return { data: { messages: body.messages.map((m: any, i: number) => ({ id: m.localId, seq: 10 + i, localId: m.localId, createdAt: 1, updatedAt: 1 })) } };
            });
            client.sendSessionProtocolMessage(createEnvelope('agent', { t: 'turn-start' }, { turn: 'turn-1', time: 1234 }));
            await waitForCheck(() => expect((client as any).pendingOutbox).toHaveLength(0));
            client.sendSessionProtocolMessage(createEnvelope('agent', { t: 'turn-end', status: 'completed' }, { turn: 'turn-1' }));
            await waitForCheck(() => expect((client as any).pendingOutbox).toHaveLength(0));
            expect(accepted.map((b) => b.role === 'session' ? b.content.ev.t : b.content.data.kind)).toEqual(['turn-start', 'outbox-rejected', 'turn-end']);
            expect(accepted[0].content).toMatchObject({ role: 'agent', turn: 'turn-1', time: 1234, ev: { t: 'turn-start' } });
            // The turn reads as ended — the `sessions read --wait` view of the same log.
            const entries = accepted.map((body, i) => ({ seq: i + 1, localId: null, body }));
            expect(analyzeLatestTurn(entries as any).ended).toBe(true);
        });

        it('B-951: a rebuilt turn-start refused again is dropped — nothing loops', async () => {
            const client = new ApiSessionClient('fake-token', session);
            // The server refuses every turn-start.
            mockAxiosPost.mockImplementation(async (_url: string, body: any) => {
                if (body.messages.some((m: any) => decoded(m).role === 'session')) throw rejection(400);
                return { data: { messages: body.messages.map((m: any, i: number) => ({ id: m.localId, seq: 10 + i, localId: m.localId, createdAt: 1, updatedAt: 1 })) } };
            });
            client.sendSessionProtocolMessage(createEnvelope('agent', { t: 'turn-start' }, { turn: 'turn-2' }));
            await waitForCheck(() => expect((client as any).pendingOutbox).toHaveLength(0));
            // original refused → [bare, notice] refused → split → bare refused, dropped → notice sent.
            expect(mockAxiosPost.mock.calls.map((call) => call[1].messages.length)).toEqual([1, 2, 1, 1]);
            expect(decoded(posted(3)[0]).content.data.kind).toBe('outbox-rejected');
        });

        it.each([
            ['a 5xx', rejection(503)],
            ['a rate limit', rejection(429, 'message_rate_quota_exceeded')],
            ['the account storage quota (also a 413)', rejection(413, 'message_bytes_quota_exceeded')],
            ['no answer at all', new Error('socket hang up')],
        ])('%s is retried with the same message, never replaced', async (_label, error) => {
            const client = new ApiSessionClient('fake-token', session);
            mockAxiosPost.mockRejectedValueOnce(error);
            accept();
            client.sendCodexMessage({ type: 'keep-me' });
            await waitForCheck(() => expect((client as any).pendingOutbox).toHaveLength(0));
            expect(mockAxiosPost).toHaveBeenCalledTimes(2);
            expect(posted(1)[0]).toEqual(posted(0)[0]);
            expect(decoded(posted(1)[0]).content.data.type).toBe('keep-me');
        });
    });

});

describe('B-332 queue-cancel tombstones from the CLI', () => {
    let socketHandlers: SocketHandlers;
    let mockSocket: any;
    let session: ReturnType<typeof makeSession>;

    beforeEach(() => {
        vi.clearAllMocks();
        mockAxiosGet.mockResolvedValue({ data: { messages: [], hasMore: false } });
        // The outbox flushes through POST; echo a committed seq so it drains.
        mockAxiosPost.mockImplementation(async (_url: string, body: { messages: Array<{ localId: string }> }) => ({
            data: { messages: body.messages.map((m, i) => ({ id: `s-${i}`, seq: 100 + i, localId: m.localId, createdAt: 1, updatedAt: 1 })) },
        }));
        socketHandlers = {};
        session = makeSession();
        mockSocket = {
            connected: true,
            connect: vi.fn(),
            on: vi.fn((event: string, handler: SocketHandler) => {
                (socketHandlers[event] ??= []).push(handler);
            }),
            off: vi.fn(),
            emit: vi.fn(),
            emitWithAck: vi.fn(async () => ({ result: 'error' })),
            volatile: { emit: vi.fn() },
            close: vi.fn()
        };
        mockIo.mockReturnValue(mockSocket);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    function stored(seq: number, localId: string | null, body: unknown) {
        return {
            id: `msg-${seq}`, seq, localId,
            content: { t: 'encrypted', c: encryptContent(session, body) },
            createdAt: seq, updatedAt: seq,
        };
    }
    const queuedUser = (text: string) => ({ role: 'user', content: { type: 'text', text }, meta: { queuedAt: 1 } });
    const turnEnd = { role: 'session', content: { id: 'te', time: 1, role: 'agent', turn: 't1', ev: { t: 'turn-end', status: 'completed' } } };

    /** Everything this client POSTed to the messages endpoint, decrypted, in order. */
    function postedMessages(): unknown[] {
        return mockAxiosPost.mock.calls
            .filter((call) => String(call[0]).endsWith('/v3/sessions/test-session-id/messages'))
            .flatMap((call) => (call[1] as { messages: Array<{ content: string }> }).messages)
            .map((m) => decrypt(session.encryptionKey, session.encryptionVariant, decodeBase64(m.content)));
    }

    it('sendQueueCancelReason writes a user-role queue-cancel envelope with the reason', async () => {
        const client = new ApiSessionClient('fake-token', session);
        client.sendQueueCancelReason(['web-local-1', 'web-local-2'], 'cleared');
        await waitForCheck(() => expect(postedMessages()).toHaveLength(1));
        const out = postedMessages();
        expect(out[0]).toMatchObject({
            role: 'session',
            content: { role: 'user', ev: { t: 'queue-cancel', targetLocalKeys: ['web-local-1', 'web-local-2'], reason: 'cleared' } },
            meta: { sentFrom: 'cli' },
        });
    });

    it('a restarted wrapper that skips history tombstones the undelivered tail (the users\' "stuck" message)', async () => {
        // Newest-first page, as before_seq paging returns it: seq 6,5 were sent
        // while the previous wrapper was mid-turn (queuedAt) and it died with
        // them in its in-memory queue; seq 4 is the turn-end of the turn BEFORE;
        // seq 3 was consumed by that turn (below the boundary) and is not ours.
        mockAxiosGet.mockImplementation(async (_url: string, opts: { params: Record<string, number> }) => {
            if (opts.params.before_seq !== undefined) {
                return { data: { messages: [
                    stored(6, 'web-b', queuedUser('second')),
                    stored(5, 'web-a', queuedUser('first')),
                    stored(4, null, turnEnd),
                    stored(3, 'web-old', queuedUser('consumed earlier')),
                ], hasMore: false } };
            }
            // after_seq (the skip walk) — whatever; this test is about the tail.
            return { data: { messages: [], hasMore: false } };
        });
        // Same sequence runClaude/runCodex run on reconnect (skip is optional:
        // a server-seeded cursor loses the tail just the same).
        const client = new ApiSessionClient('fake-token', session);
        client.skipExistingMessages();
        void client.cancelUndeliveredQueuedInputs();
        await (client as any).fetchMessages();
        await waitForCheck(() => {
            const out = postedMessages();
            expect(out).toHaveLength(1);
            expect(out[0]).toMatchObject({
                role: 'session',
                content: { role: 'user', ev: { t: 'queue-cancel', targetLocalKeys: ['web-a', 'web-b'], reason: 'restarted' } },
            });
        });
        const beforeCall = mockAxiosGet.mock.calls.find((call) => call[1]?.params?.before_seq !== undefined);
        expect(beforeCall?.[0]).toBe('https://server.test/v3/sessions/test-session-id/messages');
    });

    it('does not tombstone anything when no turn boundary is found (cannot prove they never ran)', async () => {
        mockAxiosGet.mockImplementation(async (_url: string, opts: { params: Record<string, number> }) => {
            if (opts.params.before_seq !== undefined) {
                return { data: { messages: [stored(2, 'web-a', queuedUser('x'))], hasMore: false } };
            }
            return { data: { messages: [], hasMore: false } };
        });
        const client = new ApiSessionClient('fake-token', session);
        await client.cancelUndeliveredQueuedInputs();
        await new Promise((r) => setTimeout(r, 20));
        expect(postedMessages()).toHaveLength(0);
    });

    it('an ordinary fetch (no reconnect) never runs the tail scan', async () => {
        const client = new ApiSessionClient('fake-token', session);
        client.skipExistingMessages();
        await (client as any).fetchMessages();
        expect(mockAxiosGet.mock.calls.some((call) => call[1]?.params?.before_seq !== undefined)).toBe(false);
    });

    it('runClaude and runCodex both run the tail scan on every reconnect, seeded or not', () => {
        // Source assertion (repo convention): the daemon's resume/restart always
        // seeds the cursor from the server, so a scan gated on the skip path
        // would miss the common case. Both runners must call it unconditionally
        // inside their `if (reconnectSessionId)` block.
        const { readFileSync } = require('node:fs') as typeof import('node:fs');
        for (const file of ['../claude/runClaude.ts', '../codex/runCodex.ts']) {
            const src = readFileSync(new URL(file, import.meta.url), 'utf8');
            const block = src.slice(src.indexOf('if (reconnectSessionId) {\n        session.suppressNextArchiveSignal();'));
            const end = block.indexOf('\n    }\n');
            // B-587 skips it for a hibernation wake; B-679 bounds it to the
            // previous wrapper's exit cursor when replaying above it.
            // B-940b (runClaude): bounded by the OLD cursor and keeping the held messages it re-delivers.
            expect(block.slice(0, end)).toContain(file.includes('runClaude')
                ? 'if (!wakingFromHibernation) void session.cancelUndeliveredQueuedInputs(reconnectReplay ? {\n            maxSeq: reconnectReplay.redeliver?.upToSeq ?? reconnectReplay.seq,\n            ...(reconnectReplay.redeliver ? { keep: reconnectReplay.redeliver.localIds } : {}),\n        } : undefined);'
                : 'if (!wakingFromHibernation) void session.cancelUndeliveredQueuedInputs(reconnectReplay ? { maxSeq: reconnectReplay.seq } : undefined);');
        }
    });
});
