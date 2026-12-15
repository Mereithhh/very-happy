// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AttentionItem } from '@slopus/happy-wire';

const restartMock = vi.fn();
const respondMock = vi.fn();

vi.mock('@/sync/ops', () => ({
    machineRestartSession: (...args: unknown[]) => restartMock(...args),
}));
vi.mock('@/sync/apiAttention', () => ({
    isAttentionDisabled: () => false,
    listAttentionItems: vi.fn(async () => ({ items: [] })),
    respondToAttentionItem: (...args: unknown[]) => respondMock(...args),
}));
vi.mock('@/sync/sync', () => ({
    sync: { onResume: () => () => {}, sendMessage: vi.fn() },
}));
vi.mock('@/ui/Toast', () => ({
    toast: { success: vi.fn(), error: vi.fn(), action: vi.fn() },
}));

const { useAttentionStore } = await import('@/sync/attentionStore');
const { storage } = await import('@/sync/storage');
const { MainAgentInbox } = await import('./MainAgentInbox');

function staleCard(id: string, sessionId: string, state: AttentionItem['state'] = 'open'): AttentionItem {
    return {
        id, sessionId, teamId: null, projectId: null, source: 'automation', kind: 'todo', key: 'stale-wrapper',
        title: `会话「${sessionId}」还在用 CLI 0.2.270，没法自动升级到 0.2.275`,
        bodyMd: null, options: null, links: null, anchor: null, firstReply: null, replyToId: null,
        inferred: false, needsOwner: true, state, ownerChoice: null, ownerNote: null, resolvedBy: null,
        resolveNote: null, repostCount: 0, createdAt: 1, updatedAt: 10, resolvedAt: null, pushedAt: null, version: 1,
    };
}

describe('B-1079 MainAgentInbox folded stale-wrapper maintenance group', () => {
    let host: HTMLDivElement;
    let root: ReturnType<typeof createRoot>;

    beforeEach(() => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        restartMock.mockReset();
        respondMock.mockReset();
        useAttentionStore.setState({ disabled: false, bySession: {}, focus: null });
        storage.setState({
            sessions: {
                s1: { id: 's1', metadata: { machineId: 'm1', path: '/a', summary: { text: 'A', updatedAt: 1 } } } as never,
                s2: { id: 's2', metadata: { machineId: 'm1', path: '/b', summary: { text: 'B', updatedAt: 1 } } } as never,
            },
            machines: {
                m1: { id: 'm1', active: true, daemonState: { autoRestart: { idleRestart: true } } } as never,
            },
        });
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
    });

    afterEach(async () => {
        await act(async () => { root.unmount(); });
        host.remove();
    });

    const mount = async () => {
        await act(async () => {
            root.render(<MemoryRouter><MainAgentInbox sessionId={null} rootPath="/" /></MemoryRouter>);
        });
    };

    it('renders stale-wrapper cards collapsed by default and supports batch restart-when-idle and dismiss-all', async () => {
        useAttentionStore.setState({
            bySession: {
                s1: [staleCard('sw1', 's1')],
                s2: [staleCard('sw2', 's2')],
            },
        });
        await mount();
        const details = host.querySelector<HTMLDetailsElement>('[data-testid="inbox-maintenance"]');
        expect(details).not.toBeNull();
        expect(details!.open).toBe(false);
        expect(host.textContent).toContain('2');

        restartMock.mockResolvedValue({ type: 'success' });
        const restartBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-maintenance-restart-all"]')!;
        expect(restartBtn).not.toBeNull();
        await act(async () => { restartBtn.click(); });
        expect(restartMock).toHaveBeenCalledTimes(2);
        expect(restartMock).toHaveBeenCalledWith({ machineId: 'm1', sessionId: 's1', whenIdle: true });
        expect(restartMock).toHaveBeenCalledWith({ machineId: 'm1', sessionId: 's2', whenIdle: true });
        expect(useAttentionStore.getState().bySession.s1[0].state).toBe('in_progress');
        expect(useAttentionStore.getState().bySession.s2[0].state).toBe('in_progress');

        respondMock.mockImplementation(async (id: string) => ({
            item: { ...staleCard(id, id === 'sw1' ? 's1' : 's2', 'resolved'), resolvedBy: 'owner', version: 2 },
        }));
        const dismissBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-maintenance-dismiss-all"]')!;
        await act(async () => { dismissBtn.click(); });
        expect(respondMock).toHaveBeenCalledTimes(2);
        expect(host.querySelector('[data-testid="inbox-maintenance"]')).toBeNull();
    });
});
