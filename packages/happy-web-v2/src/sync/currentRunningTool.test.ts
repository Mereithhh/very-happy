import { describe, expect, it } from 'vitest';
import type { Message } from './typesMessage';
import { backgroundRunningToolIds, currentRunningTool } from './runningTool';

const tool = (
    id: string,
    startedAt: number,
    state: 'running' | 'completed' = 'running',
    extra: { name?: string; input?: Record<string, unknown>; completedAt?: number | null } = {},
) => ({
    kind: 'tool-call', id, localId: null, createdAt: startedAt, children: [],
    tool: {
        name: extra.name ?? 'Bash',
        state,
        input: extra.input ?? {},
        createdAt: startedAt,
        startedAt,
        completedAt: extra.completedAt ?? (state === 'completed' ? startedAt + 200 : null),
        description: null,
    },
}) as Message;
const user = (id: string, extra: Partial<Message> = {}) => ({ kind: 'user-text', id, localId: null, createdAt: 0, text: id, ...extra }) as Message;
const reply = (id: string, createdAt: number, text = 'Done, watching in background.', isThinking = false) => ({
    kind: 'agent-text', id, localId: null, createdAt, text, isThinking,
}) as Message;

describe('currentRunningTool (live bar elapsed anchor & background detection)', () => {
    it('ignores a never-closed tool call from an earlier turn', () => {
        expect(currentRunningTool([user('new'), tool('stale', 1000)])).toBeNull();
    });

    it('takes the newest running tool of the current turn', () => {
        expect(currentRunningTool([tool('b', 50), tool('a', 40), user('u'), tool('stale', 1)])).toEqual({
            name: 'Bash',
            startedAt: 50,
            detail: null,
            background: false,
            repliedAfter: false,
            count: 2,
        });
    });

    it('a queued input or a task notification does not end the current turn', () => {
        expect(currentRunningTool([
            user('q', { inputState: 'queued' } as Partial<Message>),
            user('n', { text: '<task-notification><summary>x</summary></task-notification>' } as Partial<Message>),
            tool('t', 9),
        ])).toEqual({
            name: 'Bash',
            startedAt: 9,
            detail: null,
            background: false,
            repliedAfter: false,
            count: 1,
        });
    });

    it('B-1091: marks a still-running tool as background with repliedAfter when the agent already replied', () => {
        const bg = tool('rollwatch', 10_000, 'running', {
            name: 'execute',
            input: { acpKind: 'execute', acpTitle: 'uv run scripts/aliyun/eas.py rollwatch a7b --max-min 60' },
        });
        const laterDone = tool('note', 15_000, 'completed');
        const ans = reply('a1', 20_000);
        // newestFirst order: reply -> laterDone -> bg -> user
        expect(currentRunningTool([ans, laterDone, bg, user('u')])).toEqual({
            name: 'execute',
            startedAt: 10_000,
            detail: 'uv run scripts/aliyun/eas.py rollwatch a7b --max-min 60',
            background: true,
            repliedAfter: true,
            count: 1,
        });
    });

    it('B-1091: keeps parallel foreground batch calls as foreground (not background)', () => {
        // Two tools launched in the same step (50ms apart); one finishes while the other still blocks.
        const doneSibling = tool('t2', 10_050, 'completed', { completedAt: 10_200 });
        const blocking = tool('t1', 10_000, 'running', { input: { command: 'pnpm test' } });
        expect(currentRunningTool([doneSibling, blocking, user('u')])).toEqual({
            name: 'Bash',
            startedAt: 10_000,
            detail: 'pnpm test',
            background: false,
            repliedAfter: false,
            count: 1,
        });
    });

    it('B-1091: prefers an active foreground tool over an older background tool in the same turn', () => {
        const bg = tool('rollwatch', 10_000, 'running', { input: { command: 'eas.py rollwatch' } });
        const midDone = tool('note', 15_000, 'completed', { completedAt: 15_500 });
        const fg = tool('cat', 20_000, 'running', { input: { command: 'cat status.json' } });
        expect(currentRunningTool([fg, midDone, bg, user('u')])).toEqual({
            name: 'Bash',
            startedAt: 20_000,
            detail: 'cat status.json',
            background: false,
            repliedAfter: false,
            count: 2,
        });
    });

    it('B-1091: marks explicit schedule/Monitor/IsDaemon tools as background immediately', () => {
        const timer = tool('sched', 10_000, 'running', {
            name: 'schedule',
            input: { agyTool: 'schedule', acpTitle: 'Run schedule', rawInput: { DurationSeconds: 1500, Prompt: 'Check rollout' } },
        });
        expect(currentRunningTool([timer, user('u')])).toMatchObject({
            name: 'schedule',
            startedAt: 10_000,
            background: true,
            repliedAfter: false,
            count: 1,
        });
    });

    it('backgroundRunningToolIds identifies only backgrounded running tools in chronological order', () => {
        const bg = tool('rollwatch', 10_000, 'running', { input: { command: 'eas.py rollwatch' } });
        const midDone = tool('note', 15_000, 'completed', { completedAt: 15_500 });
        const fg = tool('cat', 20_000, 'running', { input: { command: 'cat status.json' } });
        const ids = backgroundRunningToolIds([bg, midDone, fg]);
        expect(ids.has('rollwatch')).toBe(true);
        expect(ids.has('cat')).toBe(false);
        expect(ids.has('note')).toBe(false);
    });
});
