// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { OrgTeamSummaryView } from '@slopus/happy-wire';
import { useWorkspaceStore } from '@/sync/workspaceStore';
import { CollaborationControls } from './CollaborationControls';
import { OrgTodosPanel } from './OrgTodosPanel';

const api = vi.hoisted(() => ({
    decideIssueExecution: vi.fn(), reviewTeamIssue: vi.fn(), listTeamIssues: vi.fn(), listHandoffs: vi.fn(), discoverAgents: vi.fn(), decideHandoffApproval: vi.fn(),
    createHandoff: vi.fn(), refresh: (_handoffId?: string) => {},
}));
vi.mock('@/sync/apiOrgs', () => ({
    apiOrgs: api,
    subscribeOrgRoomEvents: () => () => {},
    subscribeOrgHandoffEvents: (fn: (event: {orgId: string; handoffId?: string}) => void) => {
        api.refresh = handoffId => fn({ orgId: 'org', handoffId });
        return () => {};
    },
}));
vi.mock('@/app/useMediaQuery', () => ({ useIsDesktop: () => true, useMediaQuery: () => false }));
let root: Root;
let host: HTMLElement;
const detail = vi.fn();
const team = { id: 'team', name: 'Example', myRole: 'member' } as OrgTeamSummaryView;
const handoff = { status: 'pending_approval', fromName: 'A', toAgentHandle: 'agent', mode: 'ask', intent: 'question' };

beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    vi.clearAllMocks();
    api.listTeamIssues.mockResolvedValue({ issues: [{ id: 'issue', issueKey: 'V-7', title: 'Review', teamId: team.id, priority: 'medium', status: 'in_review' }] });
    api.listHandoffs.mockResolvedValue({ handoffs: [
        { ...handoff, id: 'out', toOwnerAccountId: 'other' },
        { ...handoff, id: 'in', toOwnerAccountId: 'me' },
    ] });
    api.decideHandoffApproval.mockResolvedValue({ handoff: { ...handoff, id: 'in', toOwnerAccountId: 'me', status: 'queued' } });
    api.discoverAgents.mockResolvedValue({ agents: [] });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

async function mount(handoffId?: string, onOpenRequest?: (id?: string) => void, askRequest?: number) {
    await act(async () => root.render(<MemoryRouter><OrgTodosPanel orgId="org" orgSlug="demo" zh isAdmin myAccountId="me"
        handoffId={handoffId} onOpenRequest={onOpenRequest} askRequest={askRequest} teams={[team]} agents={[]} onOpenTeam={detail} onRefreshOrg={async () => {}} /></MemoryRouter>));
}
const button = (text: string) => Array.from(host.querySelectorAll('button')).find((el) => el.textContent?.includes(text))!;

it('shows only incoming approvals even to an admin, links the exact issue, and retains outgoing status', async () => {
    await mount();
    expect(host.querySelectorAll('[data-todo-handoff]')).toHaveLength(1);
    expect(host.querySelector('[data-todo-handoff]')?.getAttribute('data-todo-handoff')).toBe('in');
    await act(async () => button('查看 Issue').click());
    expect(detail).toHaveBeenCalledWith('team', 'issue');
    await act(async () => button('等对方').click());
    expect(host.textContent).toContain('等待对方审批');
    expect(button('批准本次')).toBeUndefined();
});

it('retains the failed section without letting a stale approval through and recovers on retry', async () => {
    await mount();
    api.listHandoffs.mockRejectedValueOnce(new Error('offline'));
    api.listTeamIssues.mockResolvedValueOnce({ issues: [] });
    await act(async () => api.refresh());
    expect(button('批准本次').disabled).toBe(true);
    expect(host.textContent).not.toContain('V-7');
    await act(async () => button('重试').click());
    expect(button('批准本次').disabled).toBe(false);
    expect(host.textContent).toContain('V-7');
});

it('never claims the inbox is empty when its first requests failed', async () => {
    api.listHandoffs.mockRejectedValueOnce(new Error('offline'));
    api.listTeamIssues.mockRejectedValueOnce(new Error('offline'));
    await mount();
    expect(button('重试')).toBeDefined();
    expect(host.textContent).not.toContain('当前没有待你审批');
});

it('keeps a linked room open on ordinary approval and submits the reviewed version', async () => {
    const issue = { id: 'issue', issueKey: 'V-7', title: 'Review', teamId: team.id, linkedRoomId: 'room', updatedAt: 42, status: 'in_review' };
    api.listTeamIssues.mockResolvedValue({ issues: [issue] });
    api.reviewTeamIssue.mockResolvedValueOnce({ issue: { ...issue, status: 'done' } });
    await mount();
    await act(async () => button('验收通过').click());
    expect(api.reviewTeamIssue).toHaveBeenCalledWith('org', issue.id, { decision: 'approve', archiveRoom: false, expectedUpdatedAt: 42 });
});

it('one approval cannot persist team trust', async () => {
    api.listHandoffs.mockResolvedValue({ handoffs: [{ ...handoff, id: 'in', teamId: team.id, toOwnerAccountId: 'me' }] });
    await mount();
    expect(button('批准并信任团队')).toBeUndefined();
    await act(async () => button('批准本次').click());
    expect(api.decideHandoffApproval).toHaveBeenCalledWith('org', 'in', { decision: 'approve_once' });
    expect(api.decideHandoffApproval).toHaveBeenCalledTimes(1);
});

it('shows shared results and links without offering to inspect a private bot session', async () => {
    api.listHandoffs.mockResolvedValue({ handoffs: [{ ...handoff, status: 'completed', id: 'result',
        resultSummary: '导出按 UTC 计算 https://example.test/csv', resultSessionId: 'private', toOwnerAccountId: 'other' }] });
    await mount();
    await act(async () => button('已完结').click());
    expect(host.textContent).toContain('导出按 UTC 计算');
    expect(host.querySelector('a')?.getAttribute('href')).toBe('https://example.test/csv');
    expect(button('回看')).toBeUndefined();
});

it('binds the approval to the owner and the current execution request', async () => {
    const issue = { id: 'i', orgId: 'org', teamId: team.id, title: 'CSV', issueKey: 'C-1', status: 'claimed',
        executionRequestId: 'run', executionOwnerId: 'me', executionOwnerName: 'Bob' };
    api.listTeamIssues.mockResolvedValue({ issues: [issue] });
    await mount();
    api.listTeamIssues.mockResolvedValue({ issues: [{ ...issue, executionOwnerId: 'other' }] });
    await act(async () => button('批准本次执行').click());
    expect(api.decideIssueExecution).toHaveBeenCalledWith('org', 'i', 'run', 'approve');
    await act(async () => button('等对方').click());
    expect(host.textContent).toContain('待 Bob 批准执行');
    expect(button('批准本次执行')).toBeUndefined();
});


it('keeps local shortcuts separate by account and org and restores the chosen level', async () => {
    const guide = vi.fn();
    const render = async (accountId: string, orgId: string) => {
        await act(async () => root.render(<CollaborationControls accountId={accountId} orgId={orgId} zh guide={guide} />));
    };
    const level = () => host.querySelector('[data-org-level]')?.getAttribute('data-org-level');
    await render('alice', 'org');
    expect(level()).toBe('basic');
    expect(button('加群聊')).toBeUndefined();
    await act(async () => button('更多功能').click());
    await act(async () => button('加群聊').click());
    expect(level()).toBe('rooms');
    await act(async () => button('加团队任务').click());
    expect(level()).toBe('team');
    await render('bob', 'org');
    expect(level()).toBe('basic');
    await render('alice', 'other');
    expect(level()).toBe('basic');
    await render('alice', 'org');
    expect(level()).toBe('team');
    await act(async () => button('基础').click());
    expect(level()).toBe('basic');
    await act(async () => button('新人指南').click());
    expect(guide).toHaveBeenCalledOnce();
});

it('opens the starter handoff form with a peer first and preserves incoming decisions in basic mode', async () => {
    api.discoverAgents.mockResolvedValueOnce({ agents: [
        { handle: 'mine', harness: 'claude', id: 'me-bot', ownerAccountId: 'me', displayName: 'A' },
        { handle: 'export', harness: 'codex', id: 'b-bot', ownerAccountId: 'b', displayName: 'B', capabilities: ['Timezone'], requiresApprovalForMe: true },
    ] });
    await act(async () => root.render(<MemoryRouter><OrgTodosPanel orgId="org" orgSlug="demo" zh isAdmin myAccountId="me"
        askRequest={1} teamEnabled={false} roomsEnabled={false} teams={[team]} agents={[]}
        onOpenTeam={detail} onRefreshOrg={async () => {}} /></MemoryRouter>));
    const form = host.querySelector('[data-todo-create-handoff-form]');
    expect(form?.textContent).toContain('@export');
    expect(form?.textContent).toContain('Timezone');
    expect(form?.textContent).toContain('需主人审批');
    expect(host.querySelector('[data-todo-new-issue-btn]')).toBeNull();
    expect(host.querySelector('[data-todo-handoff="in"]')).toBeTruthy();
});


it('blocks unsupported questions before requesting approval from an online bot owner', async () => {
    api.discoverAgents.mockResolvedValueOnce({ agents: [{
        handle: 'review', harness: 'agy', id: 'review-bot', ownerAccountId: 'b',
        displayName: 'Review', online: true, requiresApprovalForMe: true,
    }] });
    await mount();
    await act(async () => button('请同事的 Bot 帮忙').click());
    const form = host.querySelector('[data-todo-create-handoff-form]')!;
    const question = form.querySelector('input.vh-input')!;
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(question, 'UTC?');
        question.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(form.textContent).toContain('不支持只读提问');
    expect(form.textContent).not.toContain('需主人审批');
    expect(button('发送问题').disabled).toBe(true);
    expect(api.createHandoff).not.toHaveBeenCalled();
});

it('keeps first use simple and sends only the question unless other options are explicitly selected', async () => {
    const open = vi.fn();
    api.listTeamIssues.mockResolvedValue({ issues: [] });
    api.listHandoffs.mockResolvedValue({ handoffs: [] });
    api.createHandoff.mockResolvedValue({ handoff: { id: 'new', status: 'pending_approval' } });
    api.discoverAgents.mockResolvedValue({ agents: [{ id: 'bot-id', handle: 'bot', harness: 'claude', ownerAccountId: 'other', displayName: 'Bot' }] });
    await mount(undefined, open);
    expect(button('等对方')).toBeUndefined();
    expect(button('加群聊')).toBeUndefined();
    await act(async () => button('请同事的 Bot 帮忙').click());
    expect(host.querySelector('textarea')).toBeNull();
    expect(button('发送问题').disabled).toBe(true);
    await act(async () => button('补充背景').click());
    await act(async () => host.querySelectorAll<HTMLButtonElement>('.bot-request-options .vh-segmented button')[1].click());
    expect(button('发送问题')).toBeUndefined();
    await act(async () => button('取消').click());
    await act(async () => button('请同事的 Bot 帮忙').click());
    expect(host.querySelector('textarea')).toBeNull();
    const question = host.querySelector('[data-todo-create-handoff-form] input.vh-input')!;
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(question, '  UTC?  ');
        question.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => button('发送问题').click());
    expect(api.createHandoff).toHaveBeenCalledWith('org', { toHandle: 'bot', intent: 'UTC?', mode: 'ask', verifiedFacts: undefined });
    expect(open).toHaveBeenCalledWith('new');
});

it('tracks the selected request across events, preserves the full badge and filters old servers on the client', async () => {
    const open = vi.fn();
    useWorkspaceStore.setState({ pendingAttentionByOrgId: { org: 5 } });
    await mount('out', open);
    expect(api.listHandoffs).toHaveBeenCalledWith('org', { role: 'all', handoffId: 'out' });
    expect(api.listTeamIssues).not.toHaveBeenCalled();
    expect(api.discoverAgents).not.toHaveBeenCalled();
    expect(button('批准本次')).toBeUndefined();
    expect(host.textContent).toContain('等待对方审批');
    await act(async () => api.refresh('in'));
    expect(api.listHandoffs).toHaveBeenCalledTimes(1);
    for (const [status, label] of [['queued', '等待接单'], ['running', '执行中'], ['awaiting_input', '等待主人输入'], ['completed', 'UTC answer']]) {
        api.listHandoffs.mockResolvedValueOnce({ handoffs: [
            { ...handoff, id: 'other', status: 'completed', resultSummary: 'unrelated' },
            { ...handoff, id: 'out', status, toOwnerAccountId: 'other', resultSummary: 'UTC answer' },
        ] });
        await act(async () => api.refresh('out'));
        expect(host.textContent).toContain(label);
        expect(host.textContent).not.toContain('unrelated');
    }
    expect(useWorkspaceStore.getState().pendingAttentionByOrgId.org).toBe(5);
    await act(async () => button('返回待办').click());
    expect(open).toHaveBeenCalledWith();
});

it('distinguishes an unavailable request from a connection problem and retries the same ID', async () => {
    api.listHandoffs.mockRejectedValueOnce(new Error('offline'));
    await mount('missing');
    expect(host.textContent).not.toContain('找不到这次请求');
    await act(async () => button('重试').click());
    expect(api.listHandoffs).toHaveBeenLastCalledWith('org', { role: 'all', handoffId: 'missing' });
    expect(host.textContent).toContain('找不到这次请求');
    expect(host.textContent).not.toContain('question');
    expect(button('批准本次')).toBeUndefined();
});

it('opens actionable work first and offers a direct link from a finished request', async () => {
    const open = vi.fn();
    api.listHandoffs.mockResolvedValue({ handoffs: [{ ...handoff, status: 'completed', id: 'finished' }] });
    await mount(undefined, open);
    expect(host.textContent).toContain('V-7');
    await act(async () => button('已完结').click());
    await act(async () => button('查看结果').click());
    expect(open).toHaveBeenCalledWith('finished');
});

it('reopens a cancelled question from the guide without refreshing the rest of Todos', async () => {
    await mount(undefined, undefined, 1);
    expect(host.querySelector('[data-todo-create-handoff-form]')).toBeTruthy();
    await act(async () => button('取消').click());
    expect(host.querySelector('[data-todo-create-handoff-form]')).toBeNull();
    await mount(undefined, undefined, 2);
    expect(host.querySelector('[data-todo-create-handoff-form]')).toBeTruthy();
    expect(api.listHandoffs).toHaveBeenCalledOnce();
});

it('refreshes the whole badge after an approval from a notification even without a socket echo', async () => {
    const previous = useWorkspaceStore.getState().loadOrgSidebar;
    const refresh = vi.fn(async () => {
        useWorkspaceStore.setState({ pendingAttentionByOrgId: { org: 1 } });
    });
    useWorkspaceStore.setState({ loadOrgSidebar: refresh, pendingAttentionByOrgId: { org: 2 } });
    try {
        await mount('in');
        api.listHandoffs.mockResolvedValueOnce({ handoffs: [{ ...handoff, id: 'in', status: 'queued', toOwnerAccountId: 'me' }] });
        await act(async () => button('批准本次').click());
        expect(refresh).toHaveBeenCalledWith('org');
        expect(host.textContent).toContain('等待接单');
        expect(useWorkspaceStore.getState().pendingAttentionByOrgId.org).toBe(1);
    } finally {
        useWorkspaceStore.setState({ loadOrgSidebar: previous, pendingAttentionByOrgId: {} });
    }
});

const answered = {
    ...handoff, id: 'answered', orgId: 'org', status: 'completed', fromAccountId: 'me', toOwnerAccountId: 'other',
    teamId: 'team', toAgentId: 'stable', resultSummary: '**UTC** `csv` ![tracker](https://example.test/pixel)',
    verifiedFacts: 'old facts', resultSessionId: 'private', fromSessionId: 'source', mode: 'delegate',
};
it('renders the answer without remote pixels and asks the same bot with only the reviewed exchange', async () => {
    api.listHandoffs.mockResolvedValue({ handoffs: [answered] });
    api.createHandoff.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ handoff: { id: 'next', status: 'pending_approval' } });
    await mount('answered', detail);
    expect(host.querySelector('.org-result strong')?.textContent).toBe('UTC');
    expect(host.querySelector('.org-result code')?.textContent).toBe('csv');
    expect(host.querySelector('.org-result img')).toBeNull();
    await act(async () => button('追问').click());
    const input = host.querySelector('input[maxlength="2000"]') as HTMLInputElement;
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'why?');
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => button('发送追问').click());
    expect(input.value).toBe('why?');
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('offline');
    await act(async () => button('发送追问').click());
    expect(api.createHandoff).toHaveBeenLastCalledWith('org', {
        mode: 'ask', toAgentId: 'stable', teamId: 'team', intent: 'why?', verifiedFacts: expect.stringContaining('**UTC**'),
    });
    expect(api.createHandoff.mock.calls[0][1].verifiedFacts).toContain('question');
    expect(JSON.stringify(api.createHandoff.mock.calls)).not.toMatch(/old facts|private|source/);
    expect(detail).toHaveBeenCalledWith('next');
});

it.each([{ fromAccountId: 'other' }, { linkedRoomId: 'room' }, { mode: 'room' }, { status: 'failed' }, { resultSummary: ' ' }])(
    'does not offer direct follow-up for %j', async overrides => {
        api.listHandoffs.mockResolvedValue({ handoffs: [{ ...answered, ...overrides }] });
        await mount('answered', detail);
        expect(button('追问')).toBeUndefined();
    });

it('keeps private code references out of edited follow-up context and preserves a teamless question', async () => {
    api.listHandoffs.mockResolvedValue({ handoffs: [{ ...answered, teamId: null }] });
    api.createHandoff.mockResolvedValueOnce({ handoff: { id: 'new', status: 'queued' } });
    await mount('answered', detail);
    await act(async () => button('追问').click());
    async function write(el: HTMLTextAreaElement | HTMLInputElement, text: string) {
        await act(async () => {
            Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, text);
            el.dispatchEvent(new Event('input', { bubbles: true }));
        });
    }
    await write(host.querySelector<HTMLInputElement>('.org-follow-up input')!, 'why?');
    const background = host.querySelector<HTMLTextAreaElement>('.org-follow-up textarea')!;
    for (const reference of ['@GitHub org/private#123', '@GitLab org/private!456']) {
        await write(background, reference);
        expect(button('发送追问').disabled).toBe(true);
        expect(api.createHandoff).not.toHaveBeenCalled();
    }
    await write(background, '');
    await act(async () => button('发送追问').click());
    expect(api.createHandoff).toHaveBeenCalledWith('org', { toAgentId: 'stable', mode: 'ask', teamId: null, intent: 'why?', verifiedFacts: undefined });
});
