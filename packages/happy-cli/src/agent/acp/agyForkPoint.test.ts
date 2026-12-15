import { describe, expect, it } from 'vitest';
import { VERY_HAPPY_DISCOVERY } from '@/skill/discovery';
import { AgyReplay, promptsThrough, type AgyCut } from './agyForkPoint';

describe('native replay alignment', () => {
    const cut: AgyCut = { seq: 5, localId: 'selected', nativeId: 'source' };
    const row = (seq: number, text: string, localId?: string) => ({ seq, localId, body: { role: 'user', content: { type: 'text', text } } });
    const log = [row(1, 'first'), row(2, 'dropped', 'x'),
        { seq: 3, body: { role: 'session', content: { ev: { t: 'queue-cancel', targetLocalKeys: ['x'] } } } },
        row(4, 'again'), row(5, 'again', 'selected')];
    function history() {
        const replay = new AgyReplay();
        for (const [index, text] of [`[Very Happy project "Example" · instructions v1]\n---\nThis session is part of the Very Happy project "Example".\n---\nfirst\n\n${VERY_HAPPY_DISCOVERY}`, 'again', 'again'].entries()) {
            replay.add({ sessionUpdate: 'user_message_chunk', content: { text } });
            replay.add({ sessionUpdate: 'agent_message_chunk', messageId: 'step-' + index, content: { text: 'answer' } });
        }
        return replay;
    }
    it('keeps repeat positions and skips cancelled inputs; never guesses across a partial window', () => {
        const prompts = promptsThrough(log, cut, false);
        expect(prompts.texts).toEqual(['first', 'again', 'again']);
        expect(history().point(prompts)?.messageId).toBe('step-1');
        expect(() => history().point(promptsThrough(log.slice(-1), cut, true))).toThrow('No verified');
    });
    it('rejects stale sequence/local ids, missing native prompts and a tool boundary', () => {
        expect(() => promptsThrough(log, { ...cut, seq: 4 }, false)).toThrow();
        expect(() => promptsThrough(log, { ...cut, localId: 'other' }, false)).toThrow();
        expect(() => history().point({ texts: ['not present'], fromStart: false })).toThrow();
        const replay = history();
        replay.add({ sessionUpdate: 'tool_call', toolCallId: 'unfinished' });
        replay.add({ sessionUpdate: 'user_message_chunk', content: { text: 'next' } });
        expect(() => replay.point({ texts: ['next'], fromStart: false })).toThrow();
    });
});

it('aligns earlier merged inputs and attachment manifests, but rejects an interior cut or a later cancellation', async () => {
    const { ATTACHMENT_PROMPT_NOTE } = await import('@/claude/utils/attachmentContent');
    const replay = new AgyReplay();
    for (const text of [`one\ntwo\n\n<attached_files>\n{}\n</attached_files>\n${ATTACHMENT_PROMPT_NOTE}`, 'third']) {
        replay.add({ sessionUpdate: 'user_message_chunk', content: { text } });
        replay.add({ sessionUpdate: 'agent_message_chunk', messageId: 'answer', content: { text: 'done' } });
    }
    expect(replay.point({ texts: ['one', 'two', 'third'], fromStart: true })?.messageId).toBe('answer');
    expect(() => replay.point({ texts: ['two'], fromStart: false })).toThrow();
    const prompt = { seq: 2, localId: 'x', body: { role: 'user', content: { type: 'text', text: 'two' } } };
    const cancelled = { seq: 3, body: { role: 'session', content: { ev: { t: 'queue-cancel', targetLocalKeys: ['x'] } } } };
    expect(() => promptsThrough([prompt], { seq: 2, nativeId: 'a' }, false, [cancelled])).toThrow();
});
