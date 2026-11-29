// @vitest-environment happy-dom
/**
 * B-992: a gate 2 「等批准」 card answered in the main agent's own transcript. The real attention store and the
 * real owner-respond request path; only fetch, auth, the chat send and toasts are faked.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AttentionItem } from '@slopus/happy-wire';
import { MAIN_AGENT_TOOL_FIXTURES } from './mainAgentToolFixtures';
import { mainAgentToolView } from './mainAgentToolView';
import { decisionFace } from './MainAgentDecision';

const h = vi.hoisted(() => ({ action: vi.fn(), error: vi.fn(), send: vi.fn(async (..._args: unknown[]) => undefined) }));
vi.mock('@/auth/AuthContext', () => ({ getCurrentAuth: () => ({ credentials: { token: 'web-token' } }) }));
vi.mock('@/sync/serverConfig', () => ({ getServerUrl: () => 'http://server.test' }));
vi.mock('@/sync/apiSocket', () => ({ getHappyClientId: () => 'web-test' }));
vi.mock('@/sync/sync', () => ({ sync: { sendMessage: h.send } }));
vi.mock('@/i18n/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key, lang: 'zh-Hans' }) }));
vi.mock('@/ui/Toast', () => ({ toast: { action: h.action, error: h.error, show: vi.fn(), success: vi.fn() } }));

const { useAttentionStore } = await import('@/sync/attentionStore');
let MainAgentToolCard: typeof import('./MainAgentToolCard').MainAgentToolCard;
beforeAll(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    ({ MainAgentToolCard } = await import('./MainAgentToolCard'));
});

const MA = 'ma-1';
// the fixture's receipt names board item `item-1` (approval `appr-1`)
const card = {
    id: 'item-1', sessionId: MA, teamId: null, projectId: null, source: 'agent', kind: 'decision', key: 'main-agent-dispatch:appr-1',
    title: '主 agent 想给会话发消息「示例」（external）：Reply to the customer thread', bodyMd: null,
    options: [{ id: 'approve', label: '批准执行' }, { id: 'draft', label: '只出草稿', recommended: true }, { id: 'drop', label: '放弃' }],
    links: null, anchor: null, firstReply: null, replyToId: null, inferred: false, needsOwner: true, state: 'open', ownerChoice: null,
    ownerNote: null, resolvedBy: null, resolveNote: null, repostCount: 0, createdAt: 1, updatedAt: 1, resolvedAt: null, pushedAt: null, version: 1,
} as unknown as AttentionItem;

let calls: Array<{ url: string; body: { action?: string; choice?: string } }>;
function serverAnswers(status: number, body: (b: { choice?: string }) => unknown) {
    calls = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        const sent = init?.body ? JSON.parse(String(init.body)) : {};
        calls.push({ url, body: sent });
        return new Response(JSON.stringify(body(sent)), { status, headers: { 'content-type': 'application/json' } });
    }));
}
const settled = (choice: string | null, version = 2): AttentionItem => ({ ...card, state: 'resolved', ownerChoice: choice, resolvedBy: 'owner', resolvedAt: 2, updatedAt: 2, version } as AttentionItem);

let host: HTMLDivElement | null = null;
let root: Root | null = null;
async function renderWaiting() {
    const view = mainAgentToolView(MAIN_AGENT_TOOL_FIXTURES.find((f) => f.id === 'session_send-awaiting')!.tool)!;
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root!.render(<MemoryRouter><MainAgentToolCard view={view} mainAgentSessionId={MA} /></MemoryRouter>));
    return host;
}
const status = () => host!.querySelector('.ma-tc')!.getAttribute('data-status');
const button = (option: string) => host!.querySelector<HTMLButtonElement>(`.ma-tc-decide [data-option="${option}"]`);

beforeEach(() => {
    vi.clearAllMocks();
    useAttentionStore.setState({ disabled: false, bySession: { [MA]: [card] }, focus: null });
});
afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    host?.remove();
    host = null; root = null;
    vi.unstubAllGlobals();
});

describe('decisionFace (B-992)', () => {
    it('loading / gone / open / settled by choice', () => {
        expect(decisionFace(undefined, 'item-1', false)).toEqual({ kind: 'loading' });
        expect(decisionFace(undefined, 'item-1', true)).toEqual({ kind: 'gone' });
        expect(decisionFace([], 'item-1', false)).toEqual({ kind: 'gone' });
        expect(decisionFace([card], 'item-1', false)).toMatchObject({ kind: 'open' });
        expect(decisionFace([{ ...card, state: 'in_progress' } as AttentionItem], 'item-1', false)).toMatchObject({ kind: 'open' });
        expect(decisionFace([settled('approve')], 'item-1', false)).toMatchObject({ kind: 'settled', status: 'owner-approved', choice: 'approve' });
        expect(decisionFace([settled('draft')], 'item-1', false)).toMatchObject({ kind: 'settled', status: 'draft-only' });
        expect(decisionFace([settled('drop')], 'item-1', false)).toMatchObject({ kind: 'settled', status: 'dropped' });
        expect(decisionFace([settled(null)], 'item-1', false)).toMatchObject({ kind: 'settled', status: 'closed', choice: null });
    });
});

describe('inline approve / decline on the 「等批准」 card (B-992)', () => {
    it('shows the card\'s own options in plain words, the recommended one primary; no internal words on the face', async () => {
        const el = await renderWaiting();
        expect([...el.querySelectorAll('.ma-tc-decide button')].map((b) => b.textContent)).toEqual(['批准', '只出草稿', '拒绝']);
        expect(button('draft')!.className).toContain('vh-btn--primary');
        const face = [...el.querySelector('.ma-tc')!.children].filter((c) => !c.matches('details')).map((c) => c.textContent).join(' ');
        for (const word of ['appr-1', '审批号', 'external', 'Approval', 'item-1']) expect(face, word).not.toContain(word);
        expect(face).toContain('Very Happy 以外的人看到');
    });

    it('批准: the board\'s owner-respond, then the choice line for dispatch_approved; the card shows the result', async () => {
        serverAnswers(200, () => ({ item: settled('approve') }));
        await renderWaiting();
        await act(async () => button('approve')!.click());
        expect(calls).toHaveLength(1);
        expect(calls[0]!.url).toBe('http://server.test/v1/attention-items/item-1/owner-respond');
        expect(calls[0]!.body).toEqual({ action: 'choose', choice: 'approve' });
        expect(h.send).toHaveBeenCalledTimes(1);
        expect(h.send.mock.calls[0]![0]).toBe(MA);
        expect(h.send.mock.calls[0]![1]).toMatch(/dispatch_approved approvalId=appr-1 boardItemId=item-1\)$/);
        expect(status()).toBe('owner-approved');
        expect(host!.querySelector('.ma-tc-decide')).toBeNull();
        expect(host!.querySelector('[data-testid="ma-decision-settled"]')?.textContent).toContain('批准');
    });

    it('拒绝 is the card\'s decline option', async () => {
        serverAnswers(200, () => ({ item: settled('drop') }));
        await renderWaiting();
        await act(async () => button('drop')!.click());
        expect(calls[0]!.body).toEqual({ action: 'choose', choice: 'drop' });
        expect(status()).toBe('dropped');
        expect(host!.querySelector('.ma-tc-pill')?.textContent).toBe('已拒绝');
    });

    it('only the owner: a 403 owner_login_required puts the card back, asks to sign in again and sends nothing', async () => {
        serverAnswers(403, () => ({ error: 'owner_login_required' }));
        await renderWaiting();
        await act(async () => button('approve')!.click());
        expect(calls.filter((c) => c.url.endsWith('/owner-respond'))).toHaveLength(1);
        expect(h.send).not.toHaveBeenCalled();
        expect(h.action).toHaveBeenCalledTimes(1);
        expect(status()).toBe('awaiting');
        expect(button('approve')).not.toBeNull();
    });

    it('answered on the 汇报板 (socket snapshot): the card follows without a click', async () => {
        await renderWaiting();
        expect(status()).toBe('awaiting');
        await act(async () => useAttentionStore.getState().apply(settled('draft')));
        expect(status()).toBe('draft-only');
        expect(host!.querySelector('.ma-tc-decide')).toBeNull();
        expect(host!.querySelector('[data-testid="ma-decision-settled"]')?.textContent).toContain('只出草稿');
        // closed without a choice
        await act(async () => useAttentionStore.getState().apply(settled(null, 3)));
        expect(status()).toBe('closed');
    });

    it('a card not on the board keeps only the board link', async () => {
        useAttentionStore.setState({ bySession: { [MA]: [] } });
        const el = await renderWaiting();
        expect(el.querySelector('.ma-tc-decide')).toBeNull();
        expect(status()).toBe('awaiting');
        expect(el.querySelector('.ma-tc-link')).not.toBeNull();
    });
});
