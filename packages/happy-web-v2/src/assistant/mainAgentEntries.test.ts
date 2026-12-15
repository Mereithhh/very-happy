// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AttentionItem } from '@slopus/happy-wire';

vi.mock('@/sync/sync', () => ({ sync: { onResume: () => () => {} } }));

import { askOrOpenMainAgent, draftArrangeText, mainAgentWaitingCount, quickQuestions, shouldStartOnMainAgent } from './mainAgentEntries';
import { mainAgentCopy } from './mainAgentCopy';
import { useMainAgentStore } from './mainAgentStore';

const item = (over: Partial<AttentionItem>) => ({ id: 'x', sessionId: 's', needsOwner: true, state: 'open', kind: 'decision', version: 1, ...over }) as AttentionItem;

describe('mainAgentWaitingCount (「N 件等你」)', () => {
    it('counts open needs-owner items across sessions; closed / not-for-owner ones do not count', () => {
        expect(mainAgentWaitingCount({
            a: [item({ id: '1' }), item({ id: '2', state: 'done' as AttentionItem['state'] }), item({ id: '3', needsOwner: false })],
            b: [item({ id: '4', sessionId: 'b' })],
        })).toBe(2);
    });
    it('B-1079: excludes stale-wrapper CLI upgrade maintenance cards from 「N 件等你」', () => {
        expect(mainAgentWaitingCount({
            a: [item({ id: '1', kind: 'todo', source: 'automation', key: 'stale-wrapper' })],
            b: [item({ id: '2', sessionId: 'b', kind: 'decision', source: 'lead' })],
        })).toBe(1);
    });
    it('board off / not loaded → 0', () => {
        expect(mainAgentWaitingCount(null)).toBe(0);
        expect(mainAgentWaitingCount({})).toBe(0);
    });
});

describe('askOrOpenMainAgent (B-990 askMainAgent underneath)', () => {
    beforeEach(() => useMainAgentStore.getState().reset());
    it('prefills, never sends', () => {
        const before = useMainAgentStore.getState().openRequest;
        askOrOpenMainAgent('  fix the login page  ', 'en');
        const st = useMainAgentStore.getState();
        expect(st.pendingDraft).toMatchObject({ text: 'fix the login page', send: false });
        expect(st.openRequest).toBe(before + 1);
    });
    it('refs ride along (the session entry)', () => {
        askOrOpenMainAgent('About this session:', 'en', [{ kind: 'session', id: 's1', label: 'Fix login' }]);
        const d = useMainAgentStore.getState().pendingDraft!;
        expect(d.send).toBe(false);
        expect(d.refs).toEqual([{ kind: 'session', id: 's1', label: 'Fix login' }]);
        expect(d.text).toContain('session:s1');
    });
    it('empty text with no refs only opens', () => {
        const before = useMainAgentStore.getState().openRequest;
        askOrOpenMainAgent('   ', 'en');
        expect(useMainAgentStore.getState().pendingDraft).toBeNull();
        expect(useMainAgentStore.getState().openRequest).toBe(before + 1);
    });
});

describe('quickQuestions', () => {
    for (const lang of ['zh-Hans', 'en']) {
        const copy = mainAgentCopy(lang);
        it(`${lang}: three questions; the count rides only on the first label`, () => {
            const qs = quickQuestions(copy, 4);
            expect(qs.map((q) => q.key)).toEqual(['status', 'waiting', 'automations']);
            expect(qs[0].label).toContain('4');
            expect(qs[0].text).not.toContain('4');
            expect(quickQuestions(copy, 0)[0].label).toBe(qs[0].text);
        });
    }
});

describe('draftArrangeText', () => {
    it('carries the draft and the intended target', () => {
        const text = draftArrangeText(mainAgentCopy('zh-Hans'), '  把登录页的报错修了 ', { agent: 'claude', machine: 'box', path: '/repo/app' });
        expect(text).toContain('把登录页的报错修了');
        expect(text).toContain('claude · box · /repo/app');
    });
});

describe('shouldStartOnMainAgent (「打开 app 先进主 agent」)', () => {
    const base = { setting: true, dataReady: true, pathname: '/', rootPath: '/', phoneOrInstalled: true, decided: false };
    it('phone cold start on the root with the setting on → main agent', () => {
        expect(shouldStartOnMainAgent(base)).toBe(true);
        expect(shouldStartOnMainAgent({ ...base, pathname: '/dev/device/', rootPath: '/dev/device' })).toBe(true);
    });
    it('default off / unknown (older client wrote nothing) → stays on the list', () => {
        expect(shouldStartOnMainAgent({ ...base, setting: false })).toBe(false);
        expect(shouldStartOnMainAgent({ ...base, setting: undefined })).toBe(false);
    });
    it('settings not loaded yet, already decided, desktop browser, or a deep link → no redirect', () => {
        expect(shouldStartOnMainAgent({ ...base, dataReady: false })).toBe(false);
        expect(shouldStartOnMainAgent({ ...base, decided: true })).toBe(false);
        expect(shouldStartOnMainAgent({ ...base, phoneOrInstalled: false })).toBe(false);
        expect(shouldStartOnMainAgent({ ...base, pathname: '/session/abc' })).toBe(false);
    });
});
