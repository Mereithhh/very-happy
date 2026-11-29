/** B-990: the hand-over text — each entry's default question, the fixed `kind:id` refs, the cross-machine note. */
import { describe, expect, it } from 'vitest';
import {
    askForBoardItem, askForFailedRun, askForFile, askForIssue, askForNotification, askForTeam,
    formatAskText, mergeComposerDraft, normalizeRefs, refsFromLandingPath, shortError,
} from './askMainAgent';

describe('formatAskText', () => {
    it('question, then one `kind:id` line per ref (label in brackets)', () => {
        expect(formatAskText({ prompt: ' 看看 ', refs: [{ kind: 'board', id: 'b1', label: '要不要合' }, { kind: 'session', id: 's1' }] }, 'zh-Hans'))
            .toBe('看看\n\n引用：\n- 汇报板卡片 board:b1（要不要合）\n- 会话 session:s1');
        expect(formatAskText({ prompt: 'Look', refs: [{ kind: 'run', id: 'r1', label: 'nightly' }] }, 'en'))
            .toBe('Look\n\nReferences:\n- Automation run run:r1 (nightly)');
    });
    it('no refs → just the question; blank / duplicate ids dropped', () => {
        expect(formatAskText({ prompt: 'hi', refs: [] }, 'en')).toBe('hi');
        expect(normalizeRefs([{ kind: 'session', id: ' s ' }, { kind: 'session', id: 's' }, { kind: 'team', id: '' }])).toEqual([{ kind: 'session', id: 's' }]);
    });
});

describe('mergeComposerDraft', () => {
    it('keeps an unsent draft and appends below; same text twice is not doubled', () => {
        expect(mergeComposerDraft('', 'X')).toBe('X');
        expect(mergeComposerDraft('my note  ', 'X')).toBe('my note\n\nX');
        expect(mergeComposerDraft('my note\n\nX', 'X')).toBe('my note\n\nX');
    });
});

describe('shortError', () => {
    it('「success」 / empty falls back to the attention reason; long text is capped', () => {
        expect(shortError('success', 'turn_failed')).toBe('turn_failed');
        expect(shortError(null, null)).toBeNull();
        expect(shortError('a\n\nb\nc\nd', null)).toBe('a\nb\nc');
        expect(shortError('x'.repeat(400), null)!.length).toBe(301);
    });
});

describe('entry builders', () => {
    it('board card: card id + its session', () => {
        const r = askForBoardItem({ id: 'it-1', sessionId: 'ses-1', title: '登录页改版要不要今天合', kind: 'decision' }, 'zh-Hans');
        expect(r.prompt).toContain('「登录页改版要不要今天合」');
        expect(r.refs).toEqual([{ kind: 'board', id: 'it-1', label: '登录页改版要不要今天合' }, { kind: 'session', id: 'ses-1' }]);
        expect(askForBoardItem({ id: 'p', sessionId: null, title: 't', kind: 'todo' }, 'en').refs).toEqual([{ kind: 'board', id: 'p', label: 't' }]);
    });
    it('failed run: run id, automation name, error in the question', () => {
        const r = askForFailedRun({ id: 'run-9', automationName: 'nightly-report', sessionId: 'ses-9', error: 'API Error 429\nretry exhausted', attentionReason: 'turn_failed' }, 'zh-Hans');
        expect(r.prompt).toBe('自动化「nightly-report」这次运行失败了，帮我查一下原因，告诉我要不要修、怎么修。\n错误：API Error 429\nretry exhausted');
        expect(r.refs).toEqual([{ kind: 'run', id: 'run-9', label: 'nightly-report' }, { kind: 'session', id: 'ses-9' }]);
        expect(askForFailedRun({ id: 'r', automationName: 'a', sessionId: null, error: 'success', attentionReason: 'turn_failed' }, 'en').prompt).toContain('Error: turn_failed');
    });
    it('issue: key + title, id ref', () => {
        const r = askForIssue({ id: 'iss-uuid', key: 'VH-12', title: '导出 CSV' }, 'zh-Hans');
        expect(r.prompt).toContain('VH-12「导出 CSV」');
        expect(r.refs).toEqual([{ kind: 'issue', id: 'iss-uuid', label: 'VH-12' }]);
    });
    it('team: team id + lead session', () => {
        const r = askForTeam({ id: 'team-1', name: '示例团队', leadSessionId: 'lead-1' }, 'zh-Hans');
        expect(r.prompt).toContain('团队「示例团队」现在怎么样');
        expect(r.refs).toEqual([{ kind: 'team', id: 'team-1', label: '示例团队' }, { kind: 'session', id: 'lead-1', label: 'Lead' }]);
    });
    it('notification: what it said + ids read from the landing route', () => {
        const r = askForNotification({ path: '/session/ses-3', title: '等你批准', detail: '要发一封邮件' }, 'zh-Hans');
        expect(r.prompt).toBe('我刚从一条通知点进来：「等你批准：要发一封邮件」。这是怎么回事，需要我做什么？');
        expect(r.refs).toEqual([{ kind: 'session', id: 'ses-3' }]);
        expect(askForNotification({ path: '/automations/a1' }, 'en').prompt).toContain('(/automations/a1)');
        expect(refsFromLandingPath('/teams/t1?tab=x')).toEqual([{ kind: 'team', id: 't1' }]);
        expect(refsFromLandingPath('/p/proj/issues/VH-3')).toEqual([{ kind: 'issue', id: 'VH-3' }]);
        expect(refsFromLandingPath('/')).toEqual([]);
    });
    it('file: path + machine; another machine than the main agent is spelled out', () => {
        const here = askForFile({ path: '/repo/README.md', machineId: 'm1', machineName: 'devbox', sessionId: 's1' }, 'm1', 'zh-Hans');
        expect(here.prompt).toBe('帮我看一下这个文件：/repo/README.md（在机器「devbox」上）。');
        expect(here.refs).toEqual([{ kind: 'file', id: '/repo/README.md', label: 'devbox · m1' }, { kind: 'session', id: 's1' }]);
        const away = askForFile({ path: '/repo/README.md', machineId: 'm2', machineName: 'laptop' }, 'm1', 'zh-Hans');
        expect(away.prompt).toContain('不在你所在的机器上，你直接读不到');
        // main agent not enabled (unknown machine): no claim either way
        expect(askForFile({ path: '/a', machineId: 'm2', machineName: 'laptop' }, null, 'en').prompt).not.toContain('Note:');
    });
});
