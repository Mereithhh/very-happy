import { beforeAll, expect, it } from 'vitest';
import { installBrowserTestGlobals } from '@/testing/browserTestGlobals';
import type { Session } from './storageTypes';
import { normalizeRawMessage, type RawRecord } from './typesRaw';
import { windowHasTurnStart } from './historyWindow';
import { buildChatRows, extractUserAttachments } from '@/screens/session/chatTurns';
let transcriptChronological: typeof import('@/screens/session/transcriptMessages').transcriptChronological;

let storage: typeof import('./storage').storage;
beforeAll(async () => {
    installBrowserTestGlobals();
    ({ transcriptChronological } = await import('@/screens/session/transcriptMessages'));
    ({ storage } = await import('./storage'));
});

function event(turn: string, ev: Record<string, unknown>) {
    return { role: 'session', content: { role: 'agent', turn, ev } };
}
function ask(text: string, interrupt = false) {
    return { role: 'user', content: { type: 'text', text }, meta: { sentFrom: 'web', ...(interrupt && { delivery: 'steer' }) } };
}
const history = [
    event('previous', { t: 'text', text: 'previous reply' }),
    event('previous', { t: 'turn-end', status: 'completed', durationMs: 50000 }),
    ask('first'),
    event('first', { t: 'turn-start' }),
    ask('second', true),
    event('first', { t: 'text', text: 'old thought', thinking: true }),
    event('first', { t: 'turn-end', status: 'cancelled', durationMs: 15998 }),
    event('second', { t: 'turn-start' }),
    event('second', { t: 'text', text: 'new thought', thinking: true }),
    event('second', { t: 'text', text: 'second reply' }),
    event('second', { t: 'turn-end', status: 'completed', durationMs: 7000 }),
];
let next = 0;
function session(flavor = 'agy', records = history) {
    const id = 'interrupt-' + next++;
    storage.getState().applySessions([{ id, metadata: { flavor }, agentStateVersion: 1, active: false, updatedAt: 1 } as Session]);
    const apply = (...indexes: number[]) => {
        storage.getState().applyMessages(id, indexes.flatMap(seq => {
            const record = records[seq];
            const raw = record.role === 'session'
                ? { ...record, content: { ...record.content, time: 1000 + seq, id: 'ev-' + seq } }
                : record;
            const message = normalizeRawMessage('m-' + seq, 'local-' + seq, 1000 + seq, raw as RawRecord);
            return message ? [{ ...message, seq: seq + 1 }] : [];
        }));
        return transcriptChronological(storage.getState().sessionMessages[id].messages);
    };
    return apply;
}

it.each(['agy', 'dsh'])('places late %s output before an interrupt, including while the old turn drains', flavor => {
    const apply = session(flavor);
    apply(0, 1, 2, 3, 4);
    expect(apply(5).map(m => m.seq)).toEqual([1, 3, 6, 5]);
    const rows = buildChatRows(apply(6, 7, 8), true);
    expect(rows).toMatchObject([
        { message: { text: 'previous reply', totalDurationMs: 50000 } },
        { message: { text: 'first' } },
        { type: 'activity', live: false, durationSeconds: 16, messages: [{ turnId: 'first' }] },
        { message: { text: 'second' } },
        { type: 'activity', live: true, messages: [{ turnId: 'second' }] },
    ]);
});

it('reconstructs the same turns across reverse pages and duplicate delivery', () => {
    const apply = session();
    apply(10, 9, 8, 7, 6);
    apply(5, 4);
    const messages = apply(3, 2, 1, 0, 5);
    expect(messages.map(m => m.seq)).toEqual([1, 3, 6, 5, 9, 10]);
    expect(messages.at(-1)).toMatchObject({ text: 'second reply', totalDurationMs: 7000 });
    expect(buildChatRows(messages, false).filter(row => row.type === 'activity').map(row => row.durationSeconds)).toEqual([16, 7]);
});

it.each(['codex', 'claude', 'pi'])('preserves in-turn %s steering', flavor => {
    expect(session(flavor)(0, 1, 2, 3, 4, 5, 6).map(m => m.seq)).toEqual([1, 3, 5, 6]);
});

it('never applies a cancelled result to the preceding answer even if the turn has no answer', () => {
    const messages = session()(0, 1, 2, 3, 4, 5, 6);
    expect(messages[0]).toMatchObject({ totalDurationMs: 50000 });
});

it('keeps attached files with the next prompt', () => {
    const file = { role: 'session', content: { role: 'user', turn: 'second',
        ev: { t: 'file', ref: 'ref1', name: 'a.txt', size: 1, mimeType: 'text/plain' } } };
    const messages = session('agy', [history[2], history[3], file, ...history.slice(4)])(0, 1, 2, 3, 4, 5);
    expect(messages.map(m => m.seq)).toEqual([1, 5, 3, 4]);
    const { attachments } = extractUserAttachments(messages);
    expect(attachments.get(messages[3].id)?.[0].seq).toBe(3);
});

it('places consecutive isolated interrupts in FIFO order', () => {
    const records = [...history.slice(2, 5), ask('third', true), ...history.slice(5),
        event('third', { t: 'turn-start' }), event('third', { t: 'text', text: 'third reply' })];
    const messages = session('agy', records)(...records.map((_, i) => i));
    expect(messages.map(m => m.seq)).toEqual([1, 5, 3, 8, 9, 4, 12]);
});

it('leaves an unpaired input, a peer message and ordinary inputs in source order', () => {
    const peer = { ...ask('peer', true), meta: { ...ask('peer', true).meta, sentFrom: 'session-peer' } };
    expect(session()(2, 4, 5, 6).map(m => m.seq)).toEqual([3, 5, 6]);
    for (const input of [peer, ask('regular')]) {
        expect(session('agy', [history[2], history[3], input, history[5], history[6]])(0, 1, 2, 3, 4)
            .map(m => m.seq)).toEqual([1, 3, 4]);
    }
});

it('retains the interrupted header after partial output moves out of the activity', () => {
    const records = [...history.slice(2, 6), event('first', { t: 'text', text: 'partial' }), history[6]];
    const messages = session('agy', records)(0, 1, 2, 3, 4, 5);
    expect(buildChatRows(messages, false)).toMatchObject([
        { message: { text: 'first' } },
        { type: 'activity', durationSeconds: 16, messages: [{ turnCancelled: true }] },
        { message: { text: 'partial' } },
        { message: { text: 'second' } },
    ]);
});

it('keeps the elapsed time on a tool-only interrupted turn', () => {
    const tool = event('first', { t: 'tool-call-start', call: 'x', name: 'Read', title: 'Read', description: 'Read', args: {} });
    const messages = session('agy', [...history.slice(2, 5), tool, history[6]])(4, 3, 2, 1, 0);
    expect(buildChatRows(messages, false)[1]).toMatchObject({
        type: 'activity', durationSeconds: 16, messages: [{ kind: 'tool-call', turnCancelled: true }],
    });
});

it('waits for the server echo and the runner metadata before reordering', () => {
    const apply = session('unknown');
    apply(2, 3);
    const id = 'interrupt-' + (next - 1);
    const local = normalizeRawMessage('local-4', 'local-4', 1004, ask('second', true) as RawRecord)!;
    storage.getState().applyMessages(id, [local], { sendingLocalIds: ['local-4'] });
    expect(apply(5, 6)[1]).toMatchObject({ sendState: 'sending' });
    expect(apply(4).map(m => m.seq)).toEqual([3, 5, 6]);
    storage.getState().applySessions([{ ...storage.getState().sessions[id], metadata: { flavor: 'agy' } } as Session]);
    expect(transcriptChronological(storage.getState().sessionMessages[id].messages).map(m => m.seq)).toEqual([3, 6, 5]);
});

it('extends a partial initial window with only a steer on interrupting runners', () => {
    const steer = normalizeRawMessage('b', 'b', 2, ask('second', true) as RawRecord)!;
    const original = normalizeRawMessage('a', 'a', 1, ask('first') as RawRecord)!;
    expect(windowHasTurnStart([steer], 'agy')).toBe(false);
    expect(windowHasTurnStart([steer], 'codex')).toBe(true);
    expect(windowHasTurnStart([original, steer], 'agy')).toBe(true);
});
