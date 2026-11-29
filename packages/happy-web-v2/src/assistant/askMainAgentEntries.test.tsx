// @vitest-environment happy-dom
/**
 * B-990: each 「交给主 agent」 entry as rendered — click → the main agent is
 * asked to open with the entry's question + refs in the composer, never sent.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AttentionItem } from '@slopus/happy-wire';

const machines: Record<string, unknown> = { m1: { id: 'm1', metadata: { displayName: 'devbox' } }, m2: { id: 'm2', metadata: { displayName: 'laptop' } } };
vi.mock('@/sync/storage', () => ({ useMessage: () => undefined, useSession: () => undefined, useMachine: (id: string) => machines[id] ?? null }));
vi.mock('@/screens/session/Markdown', () => ({ Markdown: ({ text }: { text: string }) => <div>{text}</div> }));
const { setLanguage } = await import('@/text');
const { useMainAgentStore } = await import('./mainAgentStore');
const { BoardItemAskMainAgent, RunAskMainAgent, IssueAskMainAgent, TeamAskMainAgent, NotificationAskMainAgent, FileAskMainAgent } = await import('./askMainAgentEntries');
const { BoardCard } = await import('@/screens/session/board/BoardCard');
const { boardCopy } = await import('@/screens/session/board/boardCopy');

let root: Root | null = null;
beforeEach(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    await setLanguage('zh-Hans');
    useMainAgentStore.setState({ pendingDraft: null, openRequest: 0, pointer: null });
});
afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = null;
    document.body.innerHTML = '';
});
async function render(node: React.ReactNode) {
    const host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root!.render(node));
    return host;
}
async function click(host: HTMLElement, entry: string) {
    const btn = host.querySelector<HTMLButtonElement>(`[data-testid="ask-main-agent-${entry}"]`);
    expect(btn, `entry ${entry}`).not.toBeNull();
    await act(async () => btn!.click());
    const st = useMainAgentStore.getState();
    expect(st.openRequest).toBe(1);
    expect(st.pendingDraft?.send).toBe(false);
    return st.pendingDraft!;
}

const item: AttentionItem = {
    id: 'it-1', sessionId: 'ses-1', teamId: 't', projectId: null, source: 'lead', kind: 'decision', key: null,
    title: '登录页改版要不要今天合', bodyMd: null, options: null, links: null, anchor: null, firstReply: null, replyToId: null, inferred: false,
    needsOwner: true, state: 'open', ownerChoice: null, ownerNote: null, resolvedBy: null, resolveNote: null, repostCount: 0,
    createdAt: 1, updatedAt: 1, resolvedAt: null, pushedAt: null, version: 1,
};
const noop = { onToggle: () => {}, onChoose: () => {}, onResolve: () => {}, onLocate: () => {}, onFollowUp: () => {} };

describe('B-990 entries', () => {
    it('汇报板卡片: the real card has 「交给主 agent 处理」 with card + session ids', async () => {
        const host = await render(<BoardCard item={item} all={[item]} copy={boardCopy(true)} expanded selected={false} unread={false} actions={noop} />);
        expect(host.querySelector('[data-testid="ask-main-agent-board"]')!.textContent).toBe('交给主 agent 处理');
        const d = await click(host, 'board');
        expect(d.text).toContain('帮我处理汇报板上这张卡片：「登录页改版要不要今天合」');
        expect(d.text).toContain('- 汇报板卡片 board:it-1（登录页改版要不要今天合）\n- 会话 session:ses-1');
        expect(d.refs).toEqual([{ kind: 'board', id: 'it-1', label: '登录页改版要不要今天合' }, { kind: 'session', id: 'ses-1' }]);
        void BoardItemAskMainAgent;
    });

    it('失败的自动化运行: run id + name + error; other statuses have no button', async () => {
        const run = { id: 'run-9', status: 'failed' as const, automationName: 'nightly-report', sessionId: null, error: 'API Error 429', attentionReason: 'turn_failed' };
        const done = await render(<RunAskMainAgent run={{ ...run, status: 'done' }} />);
        expect(done.querySelector('button')).toBeNull();
        await act(async () => root!.unmount());
        const host = await render(<RunAskMainAgent run={run} />);
        const d = await click(host, 'run');
        expect(d.text).toBe('自动化「nightly-report」这次运行失败了，帮我查一下原因，告诉我要不要修、怎么修。\n错误：API Error 429\n\n引用：\n- 自动化运行 run:run-9（nightly-report）');
    });

    it('Issue 详情: 「交给主 agent 安排」 with the issue id', async () => {
        const host = await render(<IssueAskMainAgent issue={{ id: 'iss-1', key: 'VH-12', title: '导出 CSV' }} />);
        expect(host.textContent).toBe('交给主 agent 安排');
        const d = await click(host, 'issue');
        expect(d.refs).toEqual([{ kind: 'issue', id: 'iss-1', label: 'VH-12' }]);
        expect(d.text).toContain('帮我安排 VH-12「导出 CSV」');
    });

    it('团队页: team id + lead session', async () => {
        const host = await render(<TeamAskMainAgent team={{ id: 'team-1', name: '示例团队' }} leadSessionId="lead-1" />);
        const d = await click(host, 'team');
        expect(d.refs).toEqual([{ kind: 'team', id: 'team-1', label: '示例团队' }, { kind: 'session', id: 'lead-1', label: 'Lead' }]);
        expect(d.text).toContain('团队「示例团队」现在怎么样');
    });

    it('通知落地页: what the notification said + the landing session', async () => {
        const onAsked = vi.fn();
        const host = await render(<NotificationAskMainAgent landing={{ path: '/session/ses-3', title: '等你批准' }} onAsked={onAsked} />);
        const d = await click(host, 'notification');
        expect(d.text).toBe('我刚从一条通知点进来：「等你批准」。这是怎么回事，需要我做什么？\n\n引用：\n- 会话 session:ses-3');
        expect(onAsked).toHaveBeenCalledOnce();
    });

    it('文件预览: path + machine; another machine than the main agent is spelled out', async () => {
        useMainAgentStore.setState({ pointer: { machineId: 'm1', sessionId: null, generation: 1, updatedAt: 1 } as never });
        const same = await render(<FileAskMainAgent machineId="m1" path="/repo/README.md" sessionId="s1" />);
        expect(same.querySelector('button')!.getAttribute('aria-label')).toBe('交给主 agent');
        const d1 = await click(same, 'file');
        expect(d1.text).toContain('帮我看一下这个文件：/repo/README.md（在机器「devbox」上）。');
        expect(d1.text).not.toContain('读不到');
        expect(d1.refs).toEqual([{ kind: 'file', id: '/repo/README.md', label: 'devbox · m1' }, { kind: 'session', id: 's1' }]);
        await act(async () => root!.unmount());
        useMainAgentStore.setState({ pendingDraft: null, openRequest: 0 });
        const away = await render(<FileAskMainAgent machineId="m2" path="/repo/README.md" />);
        const d2 = await click(away, 'file');
        expect(d2.text).toContain('这个文件在「laptop」上，不在你所在的机器上，你直接读不到');
    });
});
