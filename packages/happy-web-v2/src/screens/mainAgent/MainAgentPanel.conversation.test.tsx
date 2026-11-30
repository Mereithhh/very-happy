// @vitest-environment happy-dom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MainAgentState } from '@/assistant/mainAgent';
import { mainAgentFixtureApproval, mainAgentTranscriptFixture } from '@/dev/mainAgentTranscriptFixture';
import { createReducer, reducer } from '@/sync/reducer/reducer';
import type { Session } from '@/sync/storageTypes';
import type { Message, ToolCallMessage, UserTextMessage } from '@/sync/typesMessage';

const mocks = vi.hoisted(() => ({ allowOlder: vi.fn(), choose: vi.fn() }));
vi.mock('@/sync/sync', () => ({ sync: { onSessionEnter: vi.fn(), loadOlderMessages: mocks.allowOlder } }));
vi.mock('@/auth/AuthContext', () => ({ useAuth: () => ({ credentials: null }) }));
vi.mock('@/assistant/useMainAgent', () => ({ useMainAgentActions: () => ({ spawning: false, spawnError: null }) }));
vi.mock('@/screens/session/board/boardActions', async (load) => ({
    ...await load<typeof import('@/screens/session/board/boardActions')>(),
    chooseOption: mocks.choose,
}));
vi.mock('./MainAgentVoiceButton', () => ({ MainAgentVoiceButton: () => null }));

let MainAgentPanel: typeof import('./MainAgentPanel').MainAgentPanel;
let store: typeof import('@/sync/storage').storage;
let useAttentionStore: typeof import('@/sync/attentionStore').useAttentionStore;
let ToolGroupView: typeof import('@/screens/session/ToolGroupView').ToolGroupView;
let MessageView: typeof import('@/screens/session/MessageView').MessageView;

beforeAll(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    ({ MainAgentPanel } = await import('./MainAgentPanel'));
    ({ storage: store } = await import('@/sync/storage'));
    ({ useAttentionStore } = await import('@/sync/attentionStore'));
    ({ ToolGroupView } = await import('@/screens/session/ToolGroupView'));
    ({ MessageView } = await import('@/screens/session/MessageView'));
    await (await import('@/text')).setLanguage('zh-Hans');
});

const session = {
    id: 'focus-panel', seq: 1, active: true, createdAt: 1, updatedAt: 1, activeAt: 1,
    metadata: { capabilities: ['main-agent-gates-v1'] }, metadataVersion: 1,
    agentState: null, agentStateVersion: 1, thinking: false, presence: 'online',
} as Session;
const approval = mainAgentFixtureApproval(session.id);

let root: Root;
let host: HTMLElement;
beforeEach(() => {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    vi.clearAllMocks();
});
afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
});

function Location() {
    return <div data-path={useLocation().pathname} />;
}

async function render({
    history = 0, live = false, remoteHistory = false, blocked = false, variant = 'dock', headerAction,
}: {
    history?: number;
    live?: boolean;
    remoteHistory?: boolean;
    blocked?: boolean;
    variant?: 'dock' | 'page';
    headerAction?: ReactNode;
} = {}) {
    const frames = mainAgentTranscriptFixture({ history, live, blocked });
    const current = { ...session, thinking: live };
    const state: MainAgentState = { kind: 'ready', session: current, machine: null, offline: false, viaPointer: true };
    await act(async () => {
        const storage = store.getState();
        storage.applySessions([current]);
        // Each render uses its own reducer buffer, as a fresh session would.
        store.setState({ sessionMessages: {} });
        storage.applyMessages(session.id, frames);
        storage.applyMessagesLoaded(session.id);
        storage.applyOlderMessagesPagination(session.id, { hasMore: remoteHistory });
        useAttentionStore.setState({ disabled: false, bySession: { [session.id]: [approval] } });
        root.render(<MemoryRouter><MainAgentPanel state={state} variant={variant} onClose={() => {}} headerAction={headerAction} /><Location /></MemoryRouter>);
    });
    return host.querySelector('.ma-log')!;
}

describe('main agent conversation', () => {
    it('shows replies and the open approval, with one reason for the unanswered failure and no tool details', async () => {
        const log = await render();
        expect(log.textContent).toContain('草稿已经写好。');
        expect(log.querySelector('strong')?.textContent).toBe('草稿已经写好。');
        expect(log.querySelector('.ma-tool, .ma-tc-raw, .ma-tc-fields, .ma-tc-items')).toBeNull();
        expect(log.querySelectorAll('.ma-tc')).toHaveLength(1);
        expect(log.querySelector('.ma-tc')?.getAttribute('data-status')).toBe('awaiting');
        const failure = log.querySelectorAll('.ma-step-failed');
        expect(failure).toHaveLength(1);
        expect(failure[0].textContent).toMatch(/^这一步没完成：.*Lead/);
        expect(log.textContent).not.toContain('Team team-gone not found');
        expect(log.querySelector('.ma-thinking')).toBeNull();

        await act(async () => (log.querySelector('button[data-option="approve"]') as HTMLButtonElement).click());
        expect(mocks.choose).toHaveBeenCalledWith(approval, 'approve', expect.anything());
        await act(async () => useAttentionStore.setState({ bySession: {
            [session.id]: [{ ...approval, state: 'resolved', ownerChoice: 'approve' }],
        } }));
        expect(log.querySelector('.ma-tc')).toBeNull();
    });

    it('uses one quiet reason when a safety gate blocks a call and there is no reply', async () => {
        const log = await render({ blocked: true });
        const lines = log.querySelectorAll('.ma-step-failed');
        expect(lines).toHaveLength(1);
        expect(lines[0].textContent).toBe('这一步没完成：操作被安全阀拦下。');
        expect(log.querySelector('[data-status=blocked]')).toBeNull();
        expect(log.textContent).not.toContain('Shipping today');
    });

    it('replaces running tools with one localized step at the bottom', async () => {
        const log = await render({ live: true });
        const lines = host.querySelectorAll('.ma-thinking');
        expect(lines).toHaveLength(1);
        expect(lines[0].textContent).toBe(' 正在处理 · 派活给团队');
        expect(lines[0].previousElementSibling).toBe(log);
        expect(lines[0].nextElementSibling?.className).toBe('ma-composer');
        expect(log.textContent).toContain('再确认一下文档组的状态。');
        expect(log.querySelector('[data-status="running"]')).toBeNull();
    });

    it('folds system messages and same-day no-op wakes, and expands the original card on demand', async () => {
        const log = await render();
        expect([...log.querySelectorAll('.ma-date time')].map((e) => e.getAttribute('datetime'))).toEqual(['2026-11-28', '2026-11-29']);
        expect(log.querySelector('.sp-fold')?.textContent).toBe('2 次主动唤醒，均无需处理');
        const system = log.querySelector<HTMLDetailsElement>('.sp-compact')!;
        expect(system.open).toBe(false);
        expect(system.querySelector('summary')?.textContent).toBe('主动唤醒 · 2 件事');
        expect(system.querySelector('.sp-card')).toBeNull();
        expect(log.querySelectorAll('.sp-compact')[1].textContent).toBe('自动化「早报」');

        await act(async () => {
            system.open = true;
            system.dispatchEvent(new Event('toggle'));
        });
        expect(system.querySelector('.sp-card')?.textContent).toContain('演示：设置页的开关');
        expect(system.querySelector('.sp-card [aria-expanded=false]')).not.toBeNull();
    });

    it('starts with the latest 30 turns and reveals older buffered turns on click', async () => {
        const log = await render({ history: 35 });
        // 30 turns, with two no-op wakes consolidated into one row.
        expect(log.querySelectorAll('.ma-turn')).toHaveLength(29);
        expect(log.textContent).not.toContain('查看演示任务 12');
        expect(log.textContent).toContain('查看演示任务 13');
        const earlier = log.querySelector<HTMLButtonElement>('.ma-earlier')!;
        expect(earlier.textContent).toBe('查看更早');
        await act(async () => earlier.click());
        expect(log.querySelectorAll('.ma-turn')).toHaveLength(41);
        expect(log.textContent).toContain('查看演示任务 1');
        expect(log.querySelector('.ma-earlier')).toBeNull();
        expect(mocks.allowOlder).not.toHaveBeenCalled();
    });

    it('uses the existing history loader once the requested turns are off-device', async () => {
        const log = await render({ remoteHistory: true });
        const earlier = log.querySelector<HTMLButtonElement>('.ma-earlier')!;
        await act(async () => earlier.click());
        expect(mocks.allowOlder).toHaveBeenCalledExactlyOnceWith(session.id);
    });

    it('opens the full screen from the dock', async () => {
        await render();
        const full = host.querySelector<HTMLAnchorElement>('.ma-fullscreen')!;
        expect(full.textContent).toBe('全屏打开');
        await act(async () => full.click());
        expect(host.querySelector('[data-path]')?.getAttribute('data-path')).toBe('/main-agent');
    });

    it.each(['dock', 'page'] as const)('puts the optional header action first in the %s header', async (variant) => {
        await render({ variant, headerAction: <button type="button" data-extra-action>等你 3</button> });
        const actions = host.querySelector('.ma-head-actions')!;
        expect(actions.firstElementChild?.textContent).toBe('等你 3');
        await render({ variant });
        expect(actions.querySelector('[data-extra-action]')).toBeNull();
    });

    it('leaves ordinary-session tools and the full system prompt card available', async () => {
        const messages: Message[] = reducer(createReducer(), mainAgentTranscriptFixture()).messages;
        const tools = messages.filter((m): m is ToolCallMessage => m.kind === 'tool-call').slice(-5);
        const wake = messages.find((m): m is UserTextMessage => m.kind === 'user-text' && m.localId?.startsWith('automation-wake-report-') === true)!;
        await act(async () => root.render(
            <MemoryRouter>
                <MessageView message={wake} sessionId={session.id} showMeta={false} />
                <ToolGroupView tools={tools} />
            </MemoryRouter>,
        ));
        expect(host.querySelector('.sp-card')).not.toBeNull();
        expect(host.querySelector('.sp-compact')).toBeNull();
        const group = host.querySelector<HTMLButtonElement>('.tg-head')!;
        expect(group.textContent).toContain('5 次工具调用');
        await act(async () => group.click());
        expect(group.getAttribute('aria-expanded')).toBe('true');
        expect(host.querySelectorAll('.tg-tool-label')).toHaveLength(5);
    });
});
