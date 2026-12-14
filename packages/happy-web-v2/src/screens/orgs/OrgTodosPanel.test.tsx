// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { OrgTeamSummaryView } from '@slopus/happy-wire';
import { CollaborationControls } from './CollaborationControls';
import { OrgTodosPanel } from './OrgTodosPanel';

const api = vi.hoisted(() => ({
    decideIssueExecution: vi.fn(), reviewTeamIssue: vi.fn(), listTeamIssues: vi.fn(), listHandoffs: vi.fn(), discoverAgents: vi.fn(), decideHandoffApproval: vi.fn(),
    refresh: () => {},
}));
vi.mock('@/sync/apiOrgs', () => ({
    apiOrgs: api,
    subscribeOrgRoomEvents: () => () => {},
    subscribeOrgHandoffEvents: (fn: (event: {orgId: string}) => void) => {
        api.refresh = () => fn({ orgId: 'org' });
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
    api.discoverAgents.mockResolvedValue({ agents: [] });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

async function mount() {
    await act(async () => root.render(<MemoryRouter><OrgTodosPanel orgId="org" orgSlug="demo" zh isAdmin myAccountId="me"
        teams={[team]} agents={[]} onOpenTeam={detail} onRefreshOrg={async () => {}} /></MemoryRouter>));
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
        { handle: 'mine', id: 'me-bot', ownerAccountId: 'me', displayName: 'A' },
        { handle: 'export', id: 'b-bot', ownerAccountId: 'b', displayName: 'B', capabilities: ['Timezone'], requiresApprovalForMe: true },
    ] });
    await act(async () => root.render(<MemoryRouter><OrgTodosPanel orgId="org" orgSlug="demo" zh isAdmin myAccountId="me"
        initialAction="ask" teamEnabled={false} roomsEnabled={false} teams={[team]} agents={[]}
        onOpenTeam={detail} onRefreshOrg={async () => {}} /></MemoryRouter>));
    const form = host.querySelector('[data-todo-create-handoff-form]');
    expect(form?.textContent).toContain('@export');
    expect(form?.textContent).toContain('Timezone');
    expect(form?.textContent).toContain('需主人审批');
    expect(host.querySelector('[data-todo-new-issue-btn]')).toBeNull();
    expect(host.querySelector('[data-todo-handoff="in"]')).toBeTruthy();
});
