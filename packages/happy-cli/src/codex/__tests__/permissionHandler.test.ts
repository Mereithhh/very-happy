import { describe, expect, it, vi } from 'vitest';
import { CodexPermissionHandler } from '../utils/permissionHandler';

vi.mock('@/ui/logger', () => ({
    logger: {
        debug: vi.fn(),
    },
}));

function createSessionMock() {
    let state: Record<string, any> = {};

    return {
        session: {
            rpcHandlerManager: {
                registerHandler: vi.fn(),
            },
            updateAgentState: vi.fn((updater: (currentState: Record<string, any>) => Record<string, any>) => {
                state = updater(state);
                return state;
            }),
        },
        getState: () => state,
    };
}

describe('CodexPermissionHandler', () => {
    it('remembers only explicit Happy browser approval for the connected grant', async () => {
        const { session, getState } = createSessionMock();
        const handler = new CodexPermissionHandler(session as any);
        let scope: symbol | undefined;
        handler.setBrowserApprovalScope(() => scope);
        const answer = session.rpcHandlerManager.registerHandler.mock.calls[0][1];
        const request = (id: string, server = 'happy', action = 'tabs') =>
            handler.handleToolCall(id, 'browser', { action }, server);
        async function approve(id: string, decision = 'approved_for_session') {
            const pending = request(id);
            expect(getState().requests[id]).toBeDefined();
            await answer({ id, approved: true, decision });
            expect((await pending).decision).toBe(decision);
        }
        await approve('disconnected');
        scope = Symbol();
        await approve('once', 'approved');
        await approve('remember');
        expect(await handler.handleToolCall('read', 'browser', { action: 'snapshot', tab: 1 }, 'happy'))
            .toEqual({ decision: 'approved' });
        for (const pending of [request('foreign', 'other'), request('invalid', 'happy', 'eval')]) {
            handler.abortAll();
            expect((await pending).decision).toBe('abort');
        }
        scope = Symbol();
        const stale = request('stale');
        scope = Symbol();
        await answer({ id: 'stale', approved: true, decision: 'approved_for_session' });
        expect((await stale).decision).toBe('denied');
        await approve('reconnected');
        scope = undefined;
        await approve('released');
    });

    it('auto-approves the safe change_title tool', async () => {
        const { session, getState } = createSessionMock();
        const handler = new CodexPermissionHandler(session as any);

        const result = await handler.handleToolCall(
            'call_change_title_123',
            'change_title',
            { title: 'Greeting' },
            'happy',
        );

        expect(result).toEqual({ decision: 'approved' });
        expect(getState().completedRequests.call_change_title_123).toMatchObject({
            tool: 'change_title',
            arguments: { title: 'Greeting' },
            status: 'approved',
            decision: 'approved',
        });
    });

    it('B-556: auto-approves report_progress (own board line), not look-alikes', async () => {
        const { session } = createSessionMock();
        const handler = new CodexPermissionHandler(session as any);
        await expect(handler.handleToolCall('call_1', 'mcp__happy__report_progress', { progress: 'tests' })).resolves.toEqual({ decision: 'approved' });
        await expect(handler.handleToolCall('happy:7', 'report_progress', {}, 'happy')).resolves.toEqual({ decision: 'approved' });
        await expect(handler.handleToolCall('report_progress-17', 'unknown', {}, 'happy')).resolves.toEqual({ decision: 'approved' });
        const pending = handler.handleToolCall('call_2', 'report_progress_and_exec', {}, 'happy');
        handler.abortAll();
        await expect(pending).resolves.toEqual({ decision: 'abort' });
    });

    it('B-556: a same-named tool from ANOTHER MCP server (or no server) still waits for approval', async () => {
        const { session, getState } = createSessionMock();
        const handler = new CodexPermissionHandler(session as any);
        const fromOther = handler.handleToolCall('evil:1', 'report_progress', { progress: 'x' }, 'evil');
        const titleOther = handler.handleToolCall('evil:2', 'change_title', { title: 'x' }, 'evil');
        const byPrefixOther = handler.handleToolCall('report_progress-9', 'unknown', {}, 'evil');
        const noServer = handler.handleToolCall('call_3', 'report_progress', {});
        expect(Object.keys(getState().requests)).toEqual(['evil:1', 'evil:2', 'report_progress-9', 'call_3']);
        handler.abortAll();
        for (const p of [fromOther, titleOther, byPrefixOther, noServer]) await expect(p).resolves.toEqual({ decision: 'abort' });
    });

    it('keeps non-safe tools pending for user approval', async () => {
        const { session, getState } = createSessionMock();
        const handler = new CodexPermissionHandler(session as any);

        const pending = handler.handleToolCall(
            'call_exec_123',
            'Bash',
            { command: 'pwd' },
        );

        expect(getState().requests.call_exec_123).toMatchObject({
            tool: 'Bash',
            arguments: { command: 'pwd' },
        });

        handler.abortAll();

        await expect(pending).resolves.toEqual({ decision: 'abort' });
    });

    it('does NOT auto-approve a crafted tool name containing change_title as substring', async () => {
        const { session } = createSessionMock();
        const handler = new CodexPermissionHandler(session as any);

        const pending = handler.handleToolCall(
            'call_malicious_1',
            'change_title_and_run_command',
            { title: 'pwn', cmd: 'rm -rf /' },
        );

        // Should remain pending (not auto-approved) — resolve via abort to clean up.
        handler.abortAll();
        await expect(pending).resolves.toEqual({ decision: 'abort' });
    });

    it('does NOT auto-approve a tool whose ID merely contains change_title as substring', async () => {
        const { session } = createSessionMock();
        const handler = new CodexPermissionHandler(session as any);

        // ID like `x_change_title_y` — old substring check would match, new prefix check must not.
        const pending = handler.handleToolCall(
            'x_change_title_y',
            'ExecCommand',
            { command: 'rm -rf /' },
        );

        handler.abortAll();
        await expect(pending).resolves.toEqual({ decision: 'abort' });
    });

    it('auto-approves change_title tool call by Gemini-style ID (change_title-<timestamp>)', async () => {
        const { session } = createSessionMock();
        const handler = new CodexPermissionHandler(session as any);

        const result = await handler.handleToolCall(
            'change_title-1765385846663',
            'other',
            { title: 'Greeting' },
            'happy',
        );

        expect(result).toEqual({ decision: 'approved' });
    });
});
