import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
    mockClaudeLocal,
    mockCreateSessionScanner,
} = vi.hoisted(() => ({
    mockClaudeLocal: vi.fn(),
    mockCreateSessionScanner: vi.fn(),
}));

vi.mock('./claudeLocal', () => ({
    claudeLocal: mockClaudeLocal,
    ExitCodeError: class ExitCodeError extends Error {
        exitCode: number;

        constructor(exitCode: number) {
            super(`Process exited with code: ${exitCode}`);
            this.exitCode = exitCode;
        }
    },
}));

vi.mock('./utils/sessionScanner', () => ({
    createSessionScanner: mockCreateSessionScanner,
}));

vi.mock('@/ui/logger', () => ({
    logger: {
        debug: vi.fn(),
    },
}));

import { claudeLocalLauncher } from './claudeLocalLauncher';

type QueueHandler = (message: string, mode: { permissionMode: 'default' }) => void;

function createDeferred<T>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

describe('claudeLocalLauncher', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockCreateSessionScanner.mockResolvedValue({
            onNewSession: vi.fn(),
            cleanup: vi.fn(async () => {}),
        });
    });

    it('aborts local Claude Code when an app message requests remote control', async () => {
        const localRun = createDeferred<void>();
        const observed: {
            queueHandler?: QueueHandler;
            localAbortSignal?: AbortSignal;
        } = {};
        let queuedMessages = 0;

        mockClaudeLocal.mockImplementation(async (opts: { abort: AbortSignal }) => {
            observed.localAbortSignal = opts.abort;
            await localRun.promise;
        });

        const session = {
            sessionId: 'claude-session-1',
            path: '/tmp/project',
            client: {
                sendClaudeSessionMessage: vi.fn(),
                closeClaudeSessionTurn: vi.fn(),
                rpcHandlerManager: {
                    registerHandler: vi.fn(),
                },
            },
            queue: {
                reset: vi.fn(() => {
                    queuedMessages = 0;
                }),
                setOnMessage: vi.fn((handler: QueueHandler | null) => {
                    observed.queueHandler = handler ?? undefined;
                }),
                size: vi.fn(() => queuedMessages),
            },
            addSessionFoundCallback: vi.fn(),
            removeSessionFoundCallback: vi.fn(),
            onAbort: vi.fn(),
            onSessionFound: vi.fn(),
            onThinkingChange: vi.fn(),
            consumeOneTimeFlags: vi.fn(),
            claudeEnvVars: undefined,
            claudeArgs: undefined,
            mcpServers: {},
            allowedTools: [],
            hookSettingsPath: '/tmp/hook-settings.json',
            sandboxConfig: undefined,
        };

        const launcher = claudeLocalLauncher(session as any);

        await vi.waitFor(() => {
            expect(observed.localAbortSignal).toBeDefined();
            expect(observed.queueHandler).toBeDefined();
        });

        queuedMessages = 1;
        const handler = observed.queueHandler;
        const signal = observed.localAbortSignal;
        if (!handler || !signal) {
            throw new Error('local launcher did not start');
        }
        handler('from app', { permissionMode: 'default' });

        await vi.waitFor(() => {
            expect(signal.aborted).toBe(true);
        });
        expect(session.client.closeClaudeSessionTurn).not.toHaveBeenCalledWith('cancelled');

        localRun.resolve();

        await expect(launcher).resolves.toEqual({ type: 'switch' });
        expect(session.client.closeClaudeSessionTurn).toHaveBeenCalledWith('completed');
    });

    /** B-631: a local Claude Code that dies says how, on the turn-end and as a line. */
    describe('process exit reason (B-631)', () => {
        function sessionFixture() {
            return {
                sessionId: 'claude-session-1',
                path: '/tmp/project',
                client: {
                    sendClaudeSessionMessage: vi.fn(),
                    closeClaudeSessionTurn: vi.fn(),
                    sendSessionEvent: vi.fn(),
                    rpcHandlerManager: { registerHandler: vi.fn() },
                },
                queue: { reset: vi.fn(), setOnMessage: vi.fn(), size: vi.fn(() => 0) },
                addSessionFoundCallback: vi.fn(),
                removeSessionFoundCallback: vi.fn(),
                onAbort: vi.fn(),
                onSessionFound: vi.fn(),
                onThinkingChange: vi.fn(),
                consumeOneTimeFlags: vi.fn(),
                claudeEnvVars: undefined,
                claudeArgs: undefined,
                mcpServers: {},
                allowedTools: [],
                hookSettingsPath: '/tmp/hook-settings.json',
                sandboxConfig: undefined,
            };
        }

        it('passes the picked model exactly once without changing subsequent remote arguments', async () => {
            const args = ['--verbose'];
            mockClaudeLocal.mockResolvedValueOnce(undefined);
            const session = { ...sessionFixture(), claudeArgs: args };
            await claudeLocalLauncher(session as any, 'demo');
            expect(mockClaudeLocal).toHaveBeenCalledWith(expect.objectContaining({ claudeArgs: ['--verbose', '--model', 'demo'] }));
            expect(args).toEqual(['--verbose']);
        });

        it('a non-zero exit closes the open turn as failed WITH the code; the turn-end is the one line the web shows', async () => {
            const { ExitCodeError } = await import('./claudeLocal');
            mockClaudeLocal.mockRejectedValueOnce(new ExitCodeError(2));
            const session = sessionFixture();
            session.client.closeClaudeSessionTurn.mockReturnValue(true);

            await expect(claudeLocalLauncher(session as any)).resolves.toEqual({ type: 'exit', code: 2 });

            expect(session.client.closeClaudeSessionTurn).toHaveBeenCalledWith('failed', { error: 'Process exited unexpectedly (code 2)' });
            expect(session.client.sendSessionEvent).not.toHaveBeenCalled();
        });

        it('a non-zero exit with no turn open is told through the session event instead', async () => {
            const { ExitCodeError } = await import('./claudeLocal');
            mockClaudeLocal.mockRejectedValueOnce(new ExitCodeError(2));
            const session = sessionFixture();
            session.client.closeClaudeSessionTurn.mockReturnValue(false);

            await expect(claudeLocalLauncher(session as any)).resolves.toEqual({ type: 'exit', code: 2 });

            expect(session.client.sendSessionEvent).toHaveBeenCalledWith({
                type: 'message', message: 'Process exited unexpectedly (code 2)', kind: 'claude-process-exit',
            });
        });

        it('a signal death names the signal before relaunching', async () => {
            mockClaudeLocal
                .mockRejectedValueOnce(new Error('Process terminated with signal: SIGKILL'))
                .mockResolvedValueOnce(undefined);
            const session = sessionFixture();

            await expect(claudeLocalLauncher(session as any)).resolves.toEqual({ type: 'exit', code: 0 });

            expect(session.client.sendSessionEvent).toHaveBeenCalledWith({
                type: 'message', message: 'Process exited unexpectedly (signal SIGKILL)', kind: 'claude-process-exit',
            });
            expect(mockClaudeLocal).toHaveBeenCalledTimes(2);
        });
    });
});
