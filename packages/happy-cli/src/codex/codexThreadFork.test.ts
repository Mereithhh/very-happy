import { describe, expect, it, vi } from 'vitest';

import {
    CodexForkRewindPointNotFoundError,
    forkCodexThread,
    forkCodexBeforeUserMessage,
    forkCodexCompletedTurns,
    listCodexRewindPoints,
} from './codexThreadFork';

const threadWithTurns = {
    id: 'thread-source',
    turns: [
        {
            id: 'turn-1',
            startedAt: 100,
            items: [
                { type: 'userMessage', id: 'user-1', content: [{ type: 'text', text: 'first prompt' }] },
                { type: 'agentMessage', id: 'agent-1', text: 'first answer' },
            ],
        },
        {
            id: 'turn-2',
            startedAt: 200,
            items: [
                { type: 'userMessage', id: 'user-2', content: [{ type: 'text', text: 'second prompt' }] },
                { type: 'agentMessage', id: 'agent-2', text: 'second answer' },
            ],
        },
        {
            id: 'turn-3',
            startedAt: 300,
            items: [
                { type: 'userMessage', id: 'user-3', content: [{ type: 'text', text: 'third prompt' }] },
                { type: 'agentMessage', id: 'agent-3', text: 'third answer' },
            ],
        },
    ],
};

describe('codexThreadFork', () => {
    it('lists text user messages from Codex turns as rewind points', () => {
        expect(listCodexRewindPoints(threadWithTurns)).toEqual([
            { itemId: 'user-1', text: 'first prompt', timestamp: 100_000 },
            { itemId: 'user-2', text: 'second prompt', timestamp: 200_000 },
            { itemId: 'user-3', text: 'third prompt', timestamp: 300_000 },
        ]);
    });

    it('forks the full Codex thread without rollback when no cut point is requested', async () => {
        const client = {
            forkThread: vi.fn().mockResolvedValue({ threadId: 'thread-forked', model: 'gpt-test', thread: { id: 'thread-forked', turns: [] } }),
            rollbackThread: vi.fn(),
            injectItems: vi.fn(),
        };

        const result = await forkCodexThread(client, {
            threadId: 'thread-source',
            cwd: '/tmp/project',
        });

        expect(result).toEqual({ type: 'success', newCodexThreadId: 'thread-forked' });
        expect(client.forkThread).toHaveBeenCalledWith({ threadId: 'thread-source', cwd: '/tmp/project', excludeTurns: true });
        expect(client.rollbackThread).not.toHaveBeenCalled();
        expect(client.injectItems).not.toHaveBeenCalled();
    });

    it('forks, rolls back from the selected Codex user message, then re-injects that prompt', async () => {
        const client = {
            forkThread: vi.fn().mockResolvedValue({ threadId: 'thread-forked', model: 'gpt-test', thread: threadWithTurns }),
            rollbackThread: vi.fn().mockResolvedValue({ thread: { id: 'thread-forked', turns: threadWithTurns.turns.slice(0, 2) } }),
            injectItems: vi.fn().mockResolvedValue({}),
        };

        const result = await forkCodexThread(client, {
            threadId: 'thread-source',
            cwd: '/tmp/project',
            cutAfterItemId: 'user-2',
        });

        expect(result).toEqual({ type: 'success', newCodexThreadId: 'thread-forked' });
        expect(client.rollbackThread).toHaveBeenCalledWith({ threadId: 'thread-forked', numTurns: 2 });
        expect(client.injectItems).toHaveBeenCalledWith({
            threadId: 'thread-forked',
            items: [{
                type: 'message',
                role: 'user',
                content: [{ type: 'input_text', text: 'second prompt' }],
            }],
        });
    });

    it('fails duplicate instead of silently returning a full fork when the selected Codex item is absent', async () => {
        const client = {
            forkThread: vi.fn().mockResolvedValue({ threadId: 'thread-forked', model: 'gpt-test', thread: threadWithTurns }),
            rollbackThread: vi.fn(),
            injectItems: vi.fn(),
        };

        await expect(forkCodexThread(client, {
            threadId: 'thread-source',
            cwd: '/tmp/project',
            cutAfterItemId: 'missing-user',
        })).rejects.toBeInstanceOf(CodexForkRewindPointNotFoundError);
        expect(client.rollbackThread).not.toHaveBeenCalled();
        expect(client.injectItems).not.toHaveBeenCalled();
    });
});

it('before-message forks through the previous turn (Codex ≥ 0.154 paginated threads refuse rollback)', async () => {
    const source = structuredClone(threadWithTurns);
    const client = {
        readThread: vi.fn(async ({ threadId }) => ({ thread: threadId === 'fork' ? { id: 'fork', turns: structuredClone(threadWithTurns.turns.slice(0, 1)) } : source })),
        forkThread: vi.fn().mockResolvedValue({ threadId: 'fork', thread: { id: 'fork', turns: [] } }),
        rollbackThread: vi.fn().mockRejectedValue(new Error('thread/rollback: paginated threads do not support thread/rollback')),
        injectItems: vi.fn(),
    };
    expect(await forkCodexBeforeUserMessage(client, { threadId: source.id, cwd: '/project', cutBeforeItemId: 'user-2' }))
        .toEqual({ type: 'success', newCodexThreadId: 'fork' });
    expect(client.forkThread).toHaveBeenCalledWith({ excludeTurns: true, threadId: source.id, cwd: '/project', lastTurnId: 'turn-1' });
    expect(client.rollbackThread).not.toHaveBeenCalled();
    expect(source).toEqual(threadWithTurns);
    expect(client.injectItems).not.toHaveBeenCalled();
});

it('before-message on a Codex that ignores lastTurnId cuts only the independent fork and never re-injects the old prompt', async () => {
    const source = structuredClone(threadWithTurns);
    const fork = structuredClone(source);
    fork.id = 'fork';
    const client = {
        readThread: vi.fn(async ({ threadId }) => ({ thread: threadId === 'fork' ? fork : source })),
        forkThread: vi.fn().mockResolvedValue({ threadId: 'fork', thread: fork }),
        rollbackThread: vi.fn(async ({ threadId, numTurns }) => {
            expect(threadId).toBe('fork');
            fork.turns.splice(fork.turns.length - numTurns);
            return { thread: fork };
        }),
        injectItems: vi.fn(),
    };
    expect(await forkCodexBeforeUserMessage(client, { threadId: source.id, cwd: '/project', cutBeforeItemId: 'user-2' }))
        .toEqual({ type: 'success', newCodexThreadId: 'fork' });
    expect(client.rollbackThread).toHaveBeenCalledWith({ threadId: 'fork', numTurns: 2 });
    expect(fork.turns).toEqual(threadWithTurns.turns.slice(0, 1));
    expect(source).toEqual(threadWithTurns);
    expect(client.injectItems).not.toHaveBeenCalled();
});

it('first-message rewind starts fresh without creating a fork; missing IDs fail', async () => {
    const client = {
        readThread: vi.fn().mockResolvedValue({ thread: threadWithTurns }),
        forkThread: vi.fn(), rollbackThread: vi.fn(), injectItems: vi.fn(),
    };
    expect(await forkCodexBeforeUserMessage(client, { threadId: 'source', cwd: '/project', cutBeforeItemId: 'user-1' }))
        .toEqual({ type: 'success', startFresh: true });
    await expect(forkCodexBeforeUserMessage(client, { threadId: 'source', cwd: '/project', cutBeforeItemId: 'missing' }))
        .rejects.toBeInstanceOf(CodexForkRewindPointNotFoundError);
    expect(client.forkThread).not.toHaveBeenCalled();
});

it('rejects within-turn targets and verifies actual rollback output', async () => {
    const source = structuredClone(threadWithTurns);
    source.turns[1].items.unshift({ type: 'userMessage', id: 'steer', content: [{ type: 'text', text: 'earlier prompt' }] });
    const client = {
        readThread: vi.fn().mockResolvedValue({ thread: source }),
        forkThread: vi.fn().mockResolvedValue({ threadId: 'fork', thread: threadWithTurns }),
        rollbackThread: vi.fn().mockResolvedValue({ thread: threadWithTurns }),
        injectItems: vi.fn(),
    };
    await expect(forkCodexBeforeUserMessage(client, { threadId: 'source', cwd: '/project', cutBeforeItemId: 'user-2' }))
        .rejects.toThrow('inside an existing turn');
    expect(client.forkThread).not.toHaveBeenCalled();
    client.readThread.mockResolvedValue({ thread: threadWithTurns });
    await expect(forkCodexBeforeUserMessage(client, { threadId: 'source', cwd: '/project', cutBeforeItemId: 'user-2' }))
        .rejects.toThrow('did not preserve');
});

it('marks attached Codex points and rejects editing them before any fork', async () => {
    const thread = { id: 'source', turns: [{ id: 'turn', items: [
        { type: 'userMessage', id: 'user', content: [{ type: 'text', text: 'describe' }, { type: 'image', url: 'image' }] },
    ] }] };
    expect(listCodexRewindPoints(thread)).toEqual([expect.objectContaining({ itemId: 'user', hasAttachments: true })]);
    const client = {
        readThread: vi.fn().mockResolvedValue({ thread }), forkThread: vi.fn(), rollbackThread: vi.fn(), injectItems: vi.fn(),
    };
    await expect(forkCodexBeforeUserMessage(client, { threadId: 'source', cwd: '/project', cutBeforeItemId: 'user' }))
        .rejects.toThrow('with attachments');
    expect(client.forkThread).not.toHaveBeenCalled();
});

describe('B-860: forking a running Codex thread', () => {
    // What a second app-server reads while the source's own app-server runs turn-3:
    // the rollout has no completion yet, so the turn reads as `interrupted`.
    const running = () => ({
        id: 'thread-source',
        turns: [
            { ...structuredClone(threadWithTurns.turns[0]), status: 'completed' },
            { ...structuredClone(threadWithTurns.turns[1]), status: 'completed' },
            {
                id: 'turn-3', status: 'interrupted', items: [
                    { type: 'userMessage', id: 'user-3', content: [{ type: 'text', text: 'run the long task' }] },
                    { type: 'agentMessage', id: 'agent-3', text: 'working…' },
                    { type: 'userMessage', id: 'user-3b', content: [{ type: 'text', text: 'steered note' }] },
                ],
            },
        ],
    });
    function clientFor(source: any, forkTurns: number) {
        return {
            readThread: vi.fn(async ({ threadId }) => ({ thread: threadId === 'fork' ? { id: 'fork', turns: structuredClone(source.turns.slice(0, forkTurns)) } : source })),
            forkThread: vi.fn().mockResolvedValue({ threadId: 'fork', thread: { id: 'fork', turns: [] } }),
            rollbackThread: vi.fn(),
            injectItems: vi.fn(),
        };
    }

    it('forks through the last completed turn and hands back the running turn\'s prompts', async () => {
        const source = running();
        const client = clientFor(source, 2);
        expect(await forkCodexCompletedTurns(client, { threadId: source.id, cwd: '/project' }))
            .toEqual({ type: 'success', newCodexThreadId: 'fork', excludedPrompts: ['run the long task', 'steered note'] });
        // Never `lastTurnId` of the running turn: a running Codex refuses that fork.
        expect(client.forkThread).toHaveBeenCalledWith({ excludeTurns: true, threadId: source.id, cwd: '/project', lastTurnId: 'turn-2' });
        expect(client.rollbackThread).not.toHaveBeenCalled();
    });

    it('the running turn not in the rollout yet: a plain whole fork', async () => {
        const source = running();
        source.turns = source.turns.slice(0, 2);
        const client = clientFor(source, 2);
        expect(await forkCodexCompletedTurns(client, { threadId: source.id, cwd: '/project' }))
            .toEqual({ type: 'success', newCodexThreadId: 'fork', excludedPrompts: [] });
        expect(client.forkThread).toHaveBeenCalledWith({ excludeTurns: true, threadId: source.id, cwd: '/project' });
    });

    it('first turn running: startFresh without creating a fork', async () => {
        const source = running();
        source.turns = source.turns.slice(2);
        const client = clientFor(source, 0);
        expect(await forkCodexCompletedTurns(client, { threadId: source.id, cwd: '/project' }))
            .toEqual({ type: 'success', startFresh: true, excludedPrompts: ['run the long task', 'steered note'] });
        expect(client.forkThread).not.toHaveBeenCalled();
    });

    it('a fork that kept the running turn anyway is refused, not handed out', async () => {
        const source = running();
        const client = clientFor(source, 3);
        client.rollbackThread.mockResolvedValue({ thread: { turns: source.turns.slice(0, 1) } });
        await expect(forkCodexCompletedTurns(client, { threadId: source.id, cwd: '/project' })).rejects.toThrow('did not preserve');
    });
});
