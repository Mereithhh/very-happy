import { describe, expect, it } from 'vitest';
import type { TranscriptEntry } from '@/assistant/assistantView';
import { parseSystemPrompt } from '@/screens/session/systemPrompt';
import { NOOP_REPLY, WAKE_ONE } from '@/screens/session/systemPromptFixtures';
import { groupNoopWakes } from './systemTurns';

const wake = (id: string): TranscriptEntry => ({ id, role: 'user', text: WAKE_ONE, system: parseSystemPrompt({ text: WAKE_ONE, localId: `automation-wake-report-${id}`, sentFrom: 'automation' })! });
const say = (id: string, text: string): TranscriptEntry => ({ id, role: 'assistant', text });
const tool = (id: string, action = false): TranscriptEntry => ({ id, role: 'tool', text: 't', toolName: action ? 'owner_board_post' : 'session_read', detail: action ? 'action' : undefined });
const owner = (id: string): TranscriptEntry => ({ id, role: 'user', text: '你好' });
const opts = { live: false, isActionTool: (e: TranscriptEntry) => e.detail === 'action' };
const shape = (rows: ReturnType<typeof groupNoopWakes>) => rows.map((r) => (r.type === 'noop-wake' ? `fold:${r.wake.id}+${r.turn.length}` : r.entry.id));

describe('groupNoopWakes (B-987)', () => {
    it('folds a wake answered only with 「已看过，无需处理」, read-only tools included', () => {
        expect(shape(groupNoopWakes([wake('w1'), tool('t1'), say('a1', NOOP_REPLY), owner('u1')], opts))).toEqual(['fold:w1+2', 'u1']);
    });
    it('keeps a reply with content, a board post, or no reply at all', () => {
        expect(shape(groupNoopWakes([wake('w1'), say('a1', '示例会话异常退出了，我发了一张卡给你。')], opts))).toEqual(['w1', 'a1']);
        expect(shape(groupNoopWakes([wake('w1'), tool('t1', true), say('a1', NOOP_REPLY)], opts))).toEqual(['w1', 't1', 'a1']);
        expect(shape(groupNoopWakes([wake('w1'), tool('t1')], opts))).toEqual(['w1', 't1']);
        expect(shape(groupNoopWakes([wake('w1'), say('a1', NOOP_REPLY), say('a2', '补充：示例仓库需要你看一下。')], opts))).toEqual(['w1', 'a1', 'a2']);
    });
    it('does not fold the live last turn; folds it once a later prompt arrives', () => {
        expect(shape(groupNoopWakes([wake('w1'), say('a1', NOOP_REPLY)], { ...opts, live: true }))).toEqual(['w1', 'a1']);
        expect(shape(groupNoopWakes([wake('w1'), say('a1', NOOP_REPLY), owner('u1')], { ...opts, live: true }))).toEqual(['fold:w1+1', 'u1']);
    });
    it('the owner prompt with the same reply is never folded', () => {
        expect(shape(groupNoopWakes([owner('u0'), say('a1', NOOP_REPLY)], opts))).toEqual(['u0', 'a1']);
    });
});
