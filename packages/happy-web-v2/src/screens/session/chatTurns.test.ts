import { describe, expect, it } from 'vitest';
import type { Message } from '@/sync/typesMessage';
import { buildChatRows, buildLeafRows, extractUserAttachments, isFinishedThought } from './chatTurns';

const user = (id: string, createdAt: number): Message => ({
    kind: 'user-text', id, localId: null, createdAt, text: id,
});
const agent = (id: string, createdAt: number, isThinking = false): Message => ({
    kind: 'agent-text', id, localId: null, createdAt, text: id, isThinking,
});
const finalAgent = (id: string, createdAt: number, totalDurationMs: number): Message => ({
    kind: 'agent-text', id, localId: null, createdAt, text: id, totalDurationMs,
});
const tool = (id: string, createdAt: number, state: 'running' | 'completed' = 'completed'): Message => ({
    kind: 'tool-call', id, localId: null, createdAt, children: [],
    tool: {
        name: id,
        state,
        input: {},
        createdAt,
        startedAt: createdAt,
        completedAt: state === 'completed' ? createdAt + 10 : null,
        description: null,
    },
});

describe('buildChatRows', () => {
    it('does not reopen a standalone thought on a partial page or after a previous answer', () => {
        for (const prefix of [[], [user('first', 1), agent('answer', 2)]]) {
            const rows = buildChatRows([...prefix, agent('old', 3, true), user('next', 4)], true);
            const previous = rows.find(row => row.type === 'message' && row.message.id === 'old')!;
            expect(isFinishedThought(previous, rows, true)).toBe(true);
        }
        const partial = buildChatRows([agent('streaming', 5, true)], true);
        expect(isFinishedThought(partial[0], partial, true)).toBe(false);
    });

    it('B-883b: the 1M fallback notice stays visible above the answer; an explicit-1M refusal is the turn\'s failure', () => {
        const event = (id: string, createdAt: number, kind: string): Message => ({
            kind: 'agent-event', id, createdAt, event: { type: 'message', message: 'notice', kind },
        } as Message);
        const answered = buildChatRows([user('u1', 1), event('fallback', 2, 'claude-long-context-fallback'), tool('read', 3), finalAgent('ok', 4, 1000)], false);
        expect(answered.map((row) => row.type)).toEqual(['message', 'message', 'activity', 'message']);
        expect(answered[1]).toMatchObject({ type: 'message', message: { id: 'fallback' } });
        expect(answered[2]).toMatchObject({ type: 'activity', messages: [{ id: 'read' }] });
        // Claude Code echoes the model switch as a `/model` command, so the answer lands in a turn of its own.
        const split = buildChatRows([user('u3', 1), event('fallback', 2, 'claude-long-context-fallback')], false);
        expect(split.map((row) => row.type)).toEqual(['message', 'message']);
        expect(split[1]).toMatchObject({ type: 'message', message: { id: 'fallback' } });
        // Claude Code's API-error reply is the turn's text; the refusal notice still shows above it.
        const errorReply = buildChatRows([user('u4', 1), event('refused', 2, 'claude-long-context-refused'), finalAgent('api-error', 3, 0)], false);
        expect(errorReply.map((row) => row.type)).toEqual(['message', 'message', 'message']);
        expect(errorReply[1]).toMatchObject({ type: 'message', message: { id: 'refused' } });
        const refused = buildChatRows([user('u2', 1), event('refused', 2, 'claude-long-context-refused')], false);
        expect(refused.map((row) => row.type)).toEqual(['message', 'message']);
        expect(refused[1]).toMatchObject({ type: 'message', message: { id: 'refused' } });
    });

    it('B-950: the CLI\'s 「记录没保存」placeholder (outbox-rejected) stays visible above the answer, not in the fold', () => {
        const rejected: Message = {
            kind: 'agent-event', id: 'rejected', createdAt: 3,
            event: { type: 'message', message: 'A 1 KB record from this session was not saved: the server refused it (HTTP 413).', kind: 'outbox-rejected' },
        } as Message;
        const answered = buildChatRows([user('u1', 1), tool('patch', 2), rejected, tool('read', 4), finalAgent('ok', 5, 4000)], false);
        expect(answered.map((row) => row.type)).toEqual(['message', 'message', 'activity', 'message']);
        expect(answered[1]).toMatchObject({ type: 'message', message: { id: 'rejected' } });
        expect(answered[2]).toMatchObject({ type: 'activity', messages: [{ id: 'patch' }, { id: 'read' }] });
        const answerless = buildChatRows([user('u2', 1), tool('patch', 2), rejected], false);
        expect(answerless.map((row) => row.type)).toEqual(['message', 'activity', 'message']);
        expect(answerless[2]).toMatchObject({ type: 'message', message: { id: 'rejected' } });
    });

    it('B-954: /goal show and budget receipts stay visible instead of folding into a 0 s activity group', () => {
        const event = (id: string, createdAt: number, message: string): Message => ({
            kind: 'agent-event', id, createdAt, event: { type: 'message', message },
        } as Message);
        const shown = buildChatRows([user('/goal', 1), event('show', 2, 'Goal paused: write three files · 1.9k tokens')], false);
        expect(shown.map((row) => row.type)).toEqual(['message', 'message']);
        expect(shown[1]).toMatchObject({ type: 'message', message: { id: 'show' } });
        const budget = buildChatRows([user('/goal budget 5000', 1), event('budget', 2, 'Goal token budget set to 5k')], false);
        expect(budget.map((row) => row.type)).toEqual(['message', 'message']);
        const stopped = buildChatRows([user('u3', 1), tool('read', 2), event('paused', 3, 'Goal paused — send /goal resume to continue')], false);
        expect(stopped.map((row) => row.type)).toEqual(['message', 'activity', 'message']);
        expect(stopped[2]).toMatchObject({ type: 'message', message: { id: 'paused' } });
        // An ordinary wrapper note still folds.
        const other = buildChatRows([user('u4', 1), event('note', 2, 'Codex is reconnecting')], false);
        expect(other.map((row) => row.type)).toEqual(['message', 'activity']);
    });

    it('keeps the failure of an answerless turn visible and drops the reason-less duplicate (B-487)', () => {
        const event = (id: string, createdAt: number, message: string): Message => ({
            kind: 'agent-event', id, createdAt, event: { type: 'message', message },
        } as Message);
        const rows = buildChatRows([
            user('u1', 1),
            event('codex-error', 2, "Codex error: The 'gpt-6-sol' model is not supported when using Codex with a ChatGPT account."),
            event('generic', 3, 'Turn failed'),
        ], false);
        expect(rows.map((row) => row.type)).toEqual(['message', 'message']);
        expect(rows[1]).toMatchObject({ type: 'message', message: { id: 'codex-error' } });

        const genericOnly = buildChatRows([user('u2', 1), tool('read', 2), event('generic', 3, 'Claude turn failed')], false);
        expect(genericOnly.map((row) => row.type)).toEqual(['message', 'activity', 'message']);
        expect(genericOnly[1]).toMatchObject({ messages: [{ id: 'read' }] });
        expect(genericOnly[2]).toMatchObject({ message: { id: 'generic' } });
    });

    it('B-901: the Codex crash-loop card (the way out) stays visible next to the crash line', () => {
        const event = (id: string, createdAt: number, message: string): Message => ({
            kind: 'agent-event', id, createdAt, event: { type: 'message', message },
        } as Message);
        const rows = buildChatRows([
            user('u1', 1),
            event('loss', 2, 'Process exited unexpectedly: Codex process exited (signal=SIGKILL) — killed by the system, most likely out of memory'),
            event('loop', 3, 'Codex thread crash loop: Codex died 2 times in a row while loading this thread — it was killed (SIGKILL), most likely out of memory.'),
        ], false);
        expect(rows.map((row) => row.type)).toEqual(['message', 'message', 'message']);
        expect(rows.slice(1).map((row) => (row as { message: { id: string } }).message.id)).toEqual(['loss', 'loop']);
    });

    it('B-850c2: an account event that needs the user stays visible in an answerless turn', () => {
        const event = (id: string, createdAt: number, message: string, kind?: string): Message => ({
            kind: 'agent-event', id, createdAt, event: { type: 'message', message, ...(kind ? { kind } : {}) },
        } as Message);
        const rows = buildChatRows([
            user('u1', 1),
            tool('read', 2),
            event('err', 3, 'Codex error: The encrypted content for item rs_1 could not be verified.'),
            event('hist', 4, 'This conversation\'s history cannot continue on account "Fake".', 'agent-profile-history-rejected'),
        ], false);
        expect(rows.map((row) => row.type)).toEqual(['message', 'activity', 'message', 'message']);
        expect(rows.slice(2).map((row) => (row as { message: { id: string } }).message.id)).toEqual(['err', 'hist']);
        // the warning is informational: folded with the activity
        const warn = buildChatRows([user('u2', 1), tool('read', 2), event('w', 3, 'settings override the account', 'agent-profile-warning')], false);
        expect(warn.map((row) => row.type)).toEqual(['message', 'activity']);
    });

    it('keeps the live turn detailed inside one activity row', () => {
        const rows = buildChatRows([
            user('u1', 1),
            agent('thinking', 2, true),
            agent('progress', 3),
            tool('read', 4, 'running'),
        ], true);

        expect(rows.map((row) => row.type)).toEqual(['message', 'activity']);
        expect(rows[1]).toMatchObject({
            type: 'activity',
            key: 'activity-u1',
            live: true,
            messages: [{ id: 'thinking' }, { id: 'progress' }, { id: 'read' }],
        });
    });

    it('collapses completed intermediate work but leaves the final answer visible', () => {
        const rows = buildChatRows([
            user('u1', 1),
            agent('thinking', 2, true),
            agent('progress', 3),
            tool('read', 4),
            agent('final', 5),
        ], false);

        expect(rows.map((row) => row.type)).toEqual(['message', 'activity', 'message']);
        expect(rows[1]).toMatchObject({
            type: 'activity',
            live: false,
            messages: [{ id: 'thinking' }, { id: 'progress' }, { id: 'read' }],
        });
        expect(rows[2]).toMatchObject({ type: 'message', message: { id: 'final' }, showMeta: true });
    });

    it('B-1086: keeps all trailing non-thinking answers after the last tool call visible outside the fold', () => {
        const rows = buildChatRows([
            user('u1', 1_000),
            agent('progress-before-tool', 2_000),
            tool('execute', 3_000),
            agent('main-answer', 4_000),
            finalAgent('followup-confirm', 5_000, 155_000),
        ], false);

        expect(rows.map((row) => [row.type, row.key])).toEqual([
            ['message', 'u1'],
            ['activity', 'activity-u1'],
            ['message', 'main-answer'],
            ['message', 'followup-confirm'],
        ]);
        expect(rows[1]).toMatchObject({
            type: 'activity',
            durationSeconds: 155,
            messages: [{ id: 'progress-before-tool' }, { id: 'execute' }],
        });
        expect(rows[2]).toMatchObject({ type: 'message', message: { id: 'main-answer' }, showMeta: false });
        expect(rows[2]).not.toHaveProperty('showActions', false);
        expect(rows[3]).toMatchObject({ type: 'message', message: { id: 'followup-confirm' }, showMeta: true });
    });

    it('B-1086: keeps both trailing answers visible even when a thinking block lands between them', () => {
        const rows = buildChatRows([
            user('u1', 1_000),
            tool('read', 2_000),
            agent('answer-part-1', 3_000),
            agent('wakeup-thought', 4_000, true),
            finalAgent('answer-part-2', 5_000, 12_000),
        ], false);

        expect(rows.map((row) => [row.type, row.key])).toEqual([
            ['message', 'u1'],
            ['activity', 'activity-u1'],
            ['message', 'answer-part-1'],
            ['message', 'answer-part-2'],
        ]);
        expect(rows[1]).toMatchObject({
            type: 'activity',
            messages: [{ id: 'read' }, { id: 'wakeup-thought' }],
        });
    });

    it('B-1086: renders consecutive direct answers without creating an empty activity drawer', () => {
        const rows = buildChatRows([
            user('u1', 1_000),
            agent('part-1', 2_000),
            agent('part-2', 3_000),
        ], false);

        expect(rows.map((row) => [row.type, row.key])).toEqual([
            ['message', 'u1'],
            ['message', 'part-1'],
            ['message', 'part-2'],
        ]);
    });

    it('does not create an empty activity group for a direct answer', () => {
        const rows = buildChatRows([user('u1', 1), agent('final', 2)], false);
        expect(rows.map((row) => row.type)).toEqual(['message', 'message']);
    });

    it('does not create an empty activity group for a persisted empty thinking block', () => {
        const emptyThinking: Message = {
            kind: 'agent-text',
            id: 'empty-thinking',
            localId: null,
            createdAt: 2,
            text: '**',
            isThinking: true,
        };
        const rows = buildChatRows([
            user('u1', 1),
            emptyThinking,
            finalAgent('final', 3, 58_000),
        ], false);

        expect(rows.map((row) => row.type)).toEqual(['message', 'message']);
        expect(rows.map((row) => row.key)).toEqual(['u1', 'final']);
    });

    it('keeps the live-status fallback free of an empty activity disclosure', () => {
        const emptyThinking: Message = {
            kind: 'agent-text',
            id: 'empty-thinking-live',
            localId: null,
            createdAt: 2,
            text: '**',
            isThinking: true,
        };
        const rows = buildChatRows([
            user('u1', 1),
            emptyThinking,
        ], true);

        expect(rows.map((row) => row.type)).toEqual(['message']);
    });

    it('uses a stable turn key when live work becomes completed history', () => {
        const live = buildChatRows([user('u1', 1), agent('thinking', 2, true)], true);
        const done = buildChatRows([user('u1', 1), agent('thinking', 2, true), agent('final', 3)], false);
        expect(live[1]).toMatchObject({ key: 'activity-u1' });
        expect(done[1]).toMatchObject({ key: 'activity-u1' });
    });

    it('uses the SDK turn duration for the completed activity header', () => {
        const rows = buildChatRows([
            user('u1', 1_000),
            agent('thinking', 2_000, true),
            tool('read', 3_000),
            finalAgent('final', 5_000, 99_400),
        ], false);

        expect(rows[1]).toMatchObject({ type: 'activity', durationSeconds: 99 });
    });

    it('falls back to the whole turn span when SDK duration is absent', () => {
        const rows = buildChatRows([
            user('u1', 1_000),
            agent('thinking', 2_000, true),
            agent('final', 7_000),
        ], false);

        expect(rows[1]).toMatchObject({ type: 'activity', durationSeconds: 5 });
    });

    it('can expose consecutive tools as independent disclosure rows', () => {
        const rows = buildLeafRows([tool('read', 1), tool('shell', 2, 'running')], null, false);
        expect(rows).toMatchObject([
            { type: 'toolgroup', tools: [{ id: 'read' }] },
            { type: 'toolgroup', tools: [{ id: 'shell' }] },
        ]);
    });

    it('keeps an AskUserQuestion reply visible outside collapsed turn activity', () => {
        const ask = tool('ask', 3_000) as Extract<Message, { kind: 'tool-call' }>;
        ask.tool.name = 'AskUserQuestion';
        ask.tool.input = {
            questions: [{ question: 'Library?', header: 'Library', options: [{ label: 'Luxon' }] }],
        };
        ask.tool.result = { answers: { 'Library?': 'Luxon' } };

        const rows = buildChatRows([
            user('u1', 1_000),
            agent('thinking', 2_000, true),
            ask,
            agent('final', 5_000),
        ], false);

        expect(rows.map((row) => row.key)).toEqual(['u1', 'activity-u1', 'ask:answer', 'final']);
        expect(rows[2]).toMatchObject({
            type: 'message',
            message: { kind: 'user-text', text: 'Luxon' },
        });
    });
});

/* ── B-355: 附件归属到 user 轮次 ─────────────────────────────────────────── */

const fileEvent = (id: string, createdAt: number, name = 'a.png'): Message => ({
    kind: 'tool-call', id, localId: null, createdAt, children: [],
    tool: {
        name: 'file', state: 'completed',
        input: { ref: `ref-${id}`, name, mimeType: 'image/png', size: 2048 },
        createdAt, startedAt: createdAt, completedAt: createdAt, description: `Attached file: ${name}`,
    },
} as Message);

const rowKinds = (rows: ReturnType<typeof buildChatRows>) => rows.map((r) => r.type);

describe('extractUserAttachments (B-355)', () => {
    it('S1 — session opens with attachments + text: no toolgroup, files ride the user row', () => {
        const rows = buildChatRows([fileEvent('f1', 1), fileEvent('f2', 2), user('u1', 3)], false);
        expect(rowKinds(rows)).toEqual(['message']);
        expect(rows[0]).toMatchObject({ type: 'message', message: { id: 'u1' } });
        expect((rows[0] as { attachments?: Message[] }).attachments?.map((m) => m.id)).toEqual(['f1', 'f2']);
    });

    it('S2 — previous turn ended with a final agent message', () => {
        const rows = buildChatRows([user('u0', 1), finalAgent('a1', 2, 500), fileEvent('f1', 3), user('u1', 4)], false);
        const last = rows[rows.length - 1] as { attachments?: Message[] };
        expect(last).toMatchObject({ type: 'message', message: { id: 'u1' } });
        expect(last.attachments?.map((m) => m.id)).toEqual(['f1']);
        // the file must not survive as a tool row anywhere
        expect(rows.some((r) => r.type === 'toolgroup')).toBe(false);
    });

    it('S3 — previous turn had NO final agent text: the file must not vanish into the activity drawer', () => {
        const rows = buildChatRows([user('u0', 1), tool('t1', 2), fileEvent('f1', 3), user('u1', 4)], false);
        const activity = rows.find((r) => r.type === 'activity') as { messages: Message[] } | undefined;
        expect(activity?.messages.map((m) => m.id)).toEqual(['t1']);
        const last = rows[rows.length - 1] as { attachments?: Message[] };
        expect(last.attachments?.map((m) => m.id)).toEqual(['f1']);
    });

    it('S4 — live session behaves like S2', () => {
        const rows = buildChatRows([user('u0', 1), finalAgent('a1', 2, 100), fileEvent('f1', 3), user('u1', 4)], true);
        const last = rows[rows.length - 1] as { attachments?: Message[] };
        expect(last.attachments?.map((m) => m.id)).toEqual(['f1']);
    });

    it('an orphan file event (nothing sent with it) stays visible as a tool row', () => {
        const rows = buildChatRows([user('u0', 1), fileEvent('f1', 2), agent('a1', 3)], false);
        const everyMessage = JSON.stringify(rows);
        expect(everyMessage).toContain('f1');
        expect(rows.some((r) => r.type === 'toolgroup' || r.type === 'activity')).toBe(true);
    });

    it('leaves a transcript without attachments byte-identical (memo identity)', () => {
        const messages = [user('u1', 1), tool('t1', 2), agent('a1', 3)];
        const { messages: out } = extractUserAttachments(messages);
        expect(out).toBe(messages);
    });
});

describe('attachments are only attached to a message that renders a bubble', () => {
    const notification: Message = {
        kind: 'user-text', id: 'n1', localId: null, createdAt: 5,
        text: '<task-notification><summary>done</summary><status>completed</status></task-notification>',
    } as Message;

    it('a task-notification owner keeps the file visible as a tool row instead', () => {
        const { messages: kept, attachments } = extractUserAttachments([fileEvent('f1', 4), notification]);
        expect(attachments.size).toBe(0);
        expect(kept.map((m) => m.id)).toEqual(['f1', 'n1']);
    });

    it('legacy supervisor text is an ordinary message and retains attachments', () => {
        const tick: Message = {
            kind: 'user-text', id: 'k1', localId: null, createdAt: 5,
            text: '[vh-tick 2026-09-04T10:00:00Z] legacy report',
        } as Message;
        const { attachments } = extractUserAttachments([fileEvent('f1', 4), tick]);
        expect(attachments.get('k1')?.map(m => m.id)).toEqual(['f1']);
    });

    it('an ordinary user message still gets them', () => {
        const { attachments } = extractUserAttachments([fileEvent('f1', 4), user('u1', 5)]);
        expect(attachments.get('u1')?.map((m) => m.id)).toEqual(['f1']);
    });
});


describe('assistant action boundaries', () => {
    it('hides actions between tools but preserves final replies across historical turns', () => {
        const rows = buildLeafRows([
            user('u1', 1), tool('read', 2), agent('progress', 3), tool('edit', 4), agent('final1', 5),
            user('u2', 6), agent('final2', 7),
        ], null);
        const actions = Object.fromEntries(rows.flatMap(row => row.type === 'message' ? [[row.message.id, row.showActions !== false]] : []));
        expect(actions).toMatchObject({ u1: true, progress: false, final1: true, u2: true, final2: true });
    });
    it('does not let the next user turn hide an earlier final reply', () => {
        const rows = buildLeafRows([user('u1', 1), agent('final', 2), user('u2', 3), tool('read', 4)], null);
        expect(rows.find(row => row.type === 'message' && row.message.id === 'final')).not.toHaveProperty('showActions', false);
    });
});

describe('completed command grouping', () => {
    const shell = (id: string, state: 'completed' | 'running' | 'error' = 'completed'): Message => ({
        id, localId: null, createdAt: 1, kind: 'tool-call', children: [],
        tool: { name: 'Bash', state, input: { command: 'pwd' }, createdAt: 1, startedAt: 1, completedAt: state === 'completed' ? 2 : null, description: null },
    });
    it('folds adjacent completed commands without losing their identity or order', () => {
        const messages = [shell('a'), shell('b'), shell('c')];
        const rows = buildLeafRows(messages, null, 'completed-terminal', false);
        expect(rows).toEqual([{ type: 'toolgroup', key: 'commands-a', tools: messages }]);
        expect(buildLeafRows(messages.slice(0, 1), null, 'completed-terminal')[0].key).toBe('tg-a');
    });
    it('leaves running, failed, non-shell calls and intervening prose outside command groups', () => {
        const messages = [shell('a'), shell('b'), shell('running', 'running'), shell('failed', 'error'), tool('Read', 2), agent('text', 3), shell('c'), shell('d')];
        const rows = buildLeafRows(messages, null, 'completed-terminal', false);
        expect(rows.map(row => row.type === 'toolgroup' ? row.tools.map(m => m.id) : row.message.id))
            .toEqual([['a', 'b'], ['running'], ['failed'], ['Read'], 'text', ['c', 'd']]);
    });
    it('recognizes pi shell calls through the same mapping as the renderer', () => {
        const pi = shell('pi');
        if (pi.kind !== 'tool-call') throw new Error('fixture');
        pi.tool.name = 'execute';
        pi.tool.input = { piTool: 'bash', command: 'pwd' };
        const rows = buildLeafRows([shell('a'), pi], null, 'completed-terminal');
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ tools: [{ id: 'a' }, { id: 'pi' }] });
    });
});

describe('provider terminal groups', () => {
    it.each(['Bash', 'CodexBash', 'GeminiBash', 'shell', 'execute'])('groups %s calls using the shared terminal classification', name => {
        const messages = ['a', 'b'].map(id => ({
            kind: 'tool-call' as const, id, localId: null, createdAt: 1, children: [],
            tool: { name, state: 'completed' as const, input: { command: ['echo', 'hello'] }, createdAt: 1, startedAt: 1, completedAt: 2, description: null },
        }));
        expect(buildLeafRows(messages, null, 'completed-terminal')).toEqual([
            { type: 'toolgroup', key: 'commands-a', tools: messages },
        ]);
    });
});

describe('B-519 background-task notifications in the turn structure', () => {
    const notify = (id: string, createdAt: number, summary: string): Message => ({
        kind: 'user-text', id, localId: null, createdAt,
        text: `<task-notification>\n<task-id>x</task-id>\n<status>completed</status>\n<summary>${summary}</summary>\n</task-notification>`,
    });

    it('a notification delivered mid-turn (after a tool call) stays inside that turn', () => {
        const rows = buildChatRows([
            user('u1', 1), agent('looking', 2), tool('bash', 3), notify('n1', 4, 'Agent "audit" completed'), tool('read', 5), finalAgent('answer', 6, 5000),
        ], false);
        expect(rows.map((row) => row.type)).toEqual(['message', 'activity', 'message']);
        expect(rows[1]).toMatchObject({ type: 'activity', messages: [{ id: 'looking' }, { id: 'bash' }, { id: 'n1' }, { id: 'read' }] });
        expect(rows[1]).not.toHaveProperty('trigger');
        expect(rows[2]).toMatchObject({ message: { id: 'answer' } });
    });

    it('a notification after an answer starts a follow-up turn headed by that notification', () => {
        const n1 = notify('n1', 4, 'Monitor event: tests done');
        const rows = buildChatRows([
            user('u1', 1), tool('bash', 2), finalAgent('a1', 3, 1000), n1, tool('grep', 5), finalAgent('a2', 6, 1000),
        ], false);
        expect(rows.map((row) => [row.type, row.key])).toEqual([
            ['message', 'u1'], ['activity', 'activity-u1'], ['message', 'a1'], ['activity', 'activity-n1'], ['message', 'a2'],
        ]);
        expect(rows[3]).toMatchObject({ trigger: { id: 'n1' } });
    });

    it('a follow-up with no work keeps the notification line itself', () => {
        const rows = buildChatRows([user('u1', 1), finalAgent('a1', 2, 1), notify('n1', 3, 'done'), finalAgent('a2', 4, 1)], false);
        expect(rows.map((row) => row.key)).toEqual(['u1', 'a1', 'n1', 'a2']);
    });
});

describe('B-520 live suggestions', () => {
    const withOptions = (id: string, createdAt: number): Message => ({
        kind: 'agent-text', id, localId: null, createdAt, text: `${id}\n<options>\n<option>yes</option>\n</options>`,
    });
    const active = (rows: ReturnType<typeof buildChatRows>) => rows.filter((row) => row.type === 'message' && row.optionsActive).map((row) => row.key);

    it('only the latest answer offers its options', () => {
        expect(active(buildChatRows([user('u1', 1), withOptions('a1', 2), user('u2', 3), withOptions('a2', 4)], false))).toEqual(['a2']);
    });
    it('anything user-side after the answer retires them', () => {
        expect(active(buildChatRows([user('u1', 1), withOptions('a1', 2), user('u2', 3)], false))).toEqual([]);
    });
});

describe('B-519 opensTurn time evidence', () => {
    const notify = (id: string, createdAt: number): Message => ({
        kind: 'user-text', id, localId: null, createdAt, text: '<task-notification>\n<summary>done</summary>\n</task-notification>',
    });
    it('a notification long after a turn that ended on a tool call opens a new turn', () => {
        const rows = buildChatRows([user('u1', 1), tool('denied', 2), notify('n1', 2 + 10 * 60_000), finalAgent('a2', 3 + 10 * 60_000, 1)], false);
        expect(rows.map((row) => row.key)).toEqual(['u1', 'activity-u1', 'n1', 'a2']);
    });
    it('currentTurnMessages agrees with the transcript about mid-turn notifications', async () => {
        const { currentTurnMessages } = await import('@/sync/agentLiveness');
        const messages = [user('u1', 1), tool('spawn', 2), notify('n1', 20), tool('read', 21)];
        expect(currentTurnMessages(messages).map((m) => m.id)).toEqual(['spawn', 'n1', 'read']);
    });
});

describe('B-519 back-to-back notifications (Owner screenshot 2026-10-02 02:36)', () => {
    const notify = (id: string, createdAt: number): Message => ({
        kind: 'user-text', id, localId: null, createdAt, text: `<task-notification>\n<status>failed</status>\n<summary>${id}</summary>\n</task-notification>`,
    });
    it('shows both notification lines, then the answer; only that answer offers suggestions', () => {
        const opts = (id: string, t: number): Message => ({ kind: 'agent-text', id, localId: null, createdAt: t, text: `${id}\n<options>\n<option>x</option>\n</options>` });
        const rows = buildChatRows([user('u1', 1), opts('a1', 2), notify('n1', 300_000), notify('n2', 300_001), opts('a2', 305_000)], false);
        expect(rows.map((row) => row.key)).toEqual(['u1', 'a1', 'n1', 'n2', 'a2']);
        expect(rows.filter((row) => row.type === 'message' && row.optionsActive).map((row) => row.key)).toEqual(['a2']);
    });
});
