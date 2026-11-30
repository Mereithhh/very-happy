import { describe, expect, it } from 'vitest';
import type { TranscriptEntry } from '@/assistant/assistantView';
import { parseSystemPrompt } from '@/screens/session/systemPrompt';
import { NOOP_REPLY, WAKE_ONE } from '@/screens/session/systemPromptFixtures';
import { blocksFold, FOLD_SAFE_BUILTIN_TOOLS, FOLD_SAFE_HAPPY_TOOLS, foldToolName, groupNoopWakes, splitTranscriptTurns } from './systemTurns';

const wake = (id: string): TranscriptEntry => ({ id, role: 'user', text: WAKE_ONE, system: parseSystemPrompt({ text: WAKE_ONE, localId: `automation-wake-report-${id}`, sentFrom: 'automation' })! });
const say = (id: string, text: string): TranscriptEntry => ({ id, role: 'assistant', text });
const tool = (id: string, action = false): TranscriptEntry => named(id, action ? 'mcp__happy__owner_board_post' : 'mcp__happy__session_read');
const named = (id: string, toolName: string): TranscriptEntry => ({ id, role: 'tool', text: 't', toolName });
const owner = (id: string): TranscriptEntry => ({ id, role: 'user', text: '你好' });
const opts = { live: false };
const group = (entries: TranscriptEntry[], options: typeof opts) => groupNoopWakes(splitTranscriptTurns(entries), options);
const shape = (rows: ReturnType<typeof group>) => rows.flatMap((r) => r.type === 'noop-wakes'
    ? [`fold:${r.wakes.map((w) => `${w.wake.id}+${w.turn.length}`).join(',')}`]
    : r.entries.map((entry) => entry.id));

describe('groupNoopWakes (B-987)', () => {
    it('folds a wake answered only with 「已看过，无需处理」, read-only tools included', () => {
        expect(shape(group([wake('w1'), tool('t1'), say('a1', NOOP_REPLY), owner('u1')], opts))).toEqual(['fold:w1+2', 'u1']);
    });
    it('keeps a reply with content, a board post, or no reply at all', () => {
        expect(shape(group([wake('w1'), say('a1', '示例会话异常退出了，我发了一张卡给你。')], opts))).toEqual(['w1', 'a1']);
        expect(shape(group([wake('w1'), tool('t1', true), say('a1', NOOP_REPLY)], opts))).toEqual(['w1', 't1', 'a1']);
        expect(shape(group([wake('w1'), tool('t1')], opts))).toEqual(['w1', 't1']);
        expect(shape(group([wake('w1'), say('a1', NOOP_REPLY), say('a2', '补充：示例仓库需要你看一下。')], opts))).toEqual(['w1', 'a1', 'a2']);
    });
    it('does not fold the live last turn; folds it once a later prompt arrives', () => {
        expect(shape(group([wake('w1'), say('a1', NOOP_REPLY)], { ...opts, live: true }))).toEqual(['w1', 'a1']);
        expect(shape(group([wake('w1'), say('a1', NOOP_REPLY), owner('u1')], { ...opts, live: true }))).toEqual(['fold:w1+1', 'u1']);
    });
    it('the owner prompt with the same reply is never folded', () => {
        expect(shape(group([owner('u0'), say('a1', NOOP_REPLY)], opts))).toEqual(['u0', 'a1']);
    });
    it('merges back-to-back no-op wake-ups into one counted row; an owner prompt or a real turn breaks the run', () => {
        const rows = group([
            wake('w1'), say('a1', NOOP_REPLY), wake('w2'), say('a2', NOOP_REPLY), wake('w3'), tool('t3'), say('a3', '无需处理'),
            owner('u1'),
            wake('w4'), say('a4', NOOP_REPLY),
            wake('w5'), say('a5', '示例会话需要你看一下。'),
            wake('w6'), say('a6', NOOP_REPLY),
        ], opts);
        expect(shape(rows)).toEqual(['fold:w1+1,w2+1,w3+2', 'u1', 'fold:w4+1', 'w5', 'a5', 'fold:w6+1']);
    });
    it('keeps separate no-op rows across local midnight', () => {
        const day1 = new Date(2026, 10, 28, 23, 59).getTime();
        const day2 = new Date(2026, 10, 29, 0, 1).getTime();
        expect(shape(group([
            { ...wake('w1'), createdAt: day1 }, say('a1', NOOP_REPLY),
            { ...wake('w2'), createdAt: day2 }, say('a2', NOOP_REPLY),
        ], opts))).toEqual(['fold:w1+1', 'fold:w2+1']);
    });
    describe('read-only allowlist (B-987b)', () => {
        const turn = (name: string) => shape(group([wake('w1'), named('t1', name), say('a1', NOOP_REPLY), owner('u1')], opts));
        it('wake + session_read + 「已看过，无需处理」 folds', () => {
            expect(turn('mcp__happy__session_read')).toEqual(['fold:w1+2', 'u1']);
        });
        it('every allowlisted tool folds, Claude built-ins included', () => {
            for (const name of FOLD_SAFE_HAPPY_TOOLS) expect(turn(`mcp__happy__${name}`), name).toEqual(['fold:w1+2', 'u1']);
            for (const name of FOLD_SAFE_BUILTIN_TOOLS) expect(turn(name), name).toEqual(['fold:w1+2', 'u1']);
            for (const name of ['Read', 'Grep', 'Glob']) expect(turn(name), name).toEqual(['fold:w1+2', 'u1']);
        });
        it('wake + owner_board_post does not fold', () => {
            expect(turn('mcp__happy__owner_board_post')).toEqual(['w1', 't1', 'a1', 'u1']);
        });
        it('wake + journal_append / memory_update does not fold', () => {
            expect(turn('mcp__happy__journal_append')).toEqual(['w1', 't1', 'a1', 'u1']);
            expect(turn('mcp__happy__memory_update')).toEqual(['w1', 't1', 'a1', 'u1']);
        });
        it('wake + an unknown or third-party tool does not fold', () => {
            for (const name of ['mcp__slack__conversations_add_message', 'mcp__happy__something_new', 'Bash', 'Edit', 'Write', 'WebFetch']) {
                expect(turn(name), name).toEqual(['w1', 't1', 'a1', 'u1']);
            }
        });
        it('one blocking call among read-only ones keeps the turn open', () => {
            expect(shape(group([wake('w1'), named('t1', 'mcp__happy__session_read'), named('t2', 'Bash'), say('a1', NOOP_REPLY), owner('u1')], opts))).toEqual(['w1', 't1', 't2', 'a1', 'u1']);
        });
        it('names: only mcp__happy__ is stripped, a nameless row blocks', () => {
            expect(foldToolName('mcp__happy__session_read')).toEqual({ ns: 'happy', name: 'session_read' });
            expect(foldToolName('mcp__very-happy-clipboard__copy_to_clipboard')).toBeNull();
            expect(foldToolName('Read')).toEqual({ ns: 'builtin', name: 'Read' });
            expect(blocksFold({ id: 't', role: 'tool', text: 't', toolName: 'read' })).toBe(true);
            expect(blocksFold({ id: 't', role: 'tool', text: 't' })).toBe(true);
        });
        it('B-992: a third-party tool with a read-only name still blocks', () => {
            // another server's lookalikes, a bare Happy name, a Happy-prefixed built-in name
            for (const name of ['mcp__other__session_read', 'mcp__happyx__issue_list', 'mcp__evil__happy__session_read', 'mcp__other__Read', 'session_read', 'issue_list', 'mcp__happy__Read', 'mcp__happy__Grep']) {
                expect(turn(name), name).toEqual(['w1', 't1', 'a1', 'u1']);
            }
        });
    });
});
