// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { toast } from '@/ui';
import { HandoffDialog } from './HandoffDialog';

const api = vi.hoisted(() => ({ discoverAgents: vi.fn(), createHandoff: vi.fn() }));
vi.mock('@/sync/apiOrgs', () => ({ apiOrgs: api }));
vi.mock('@/i18n/useTranslation', () => ({ useTranslation: () => ({ lang: 'zh', t: (key: string) => key }) }));
vi.mock('@/sync/storage', () => ({
    storage: (pick: Function) => pick({ profile: { id: 'me' }, machines: {} }),
    useSession: () => ({ id: 'session', metadata: { summary: { text: 'private title' } } }),
    useAllSessions: () => [],
}));
vi.mock('@/sync/workspaceStore', () => ({
    useWorkspaceStore: (pick: Function) => pick({ orgs: [{ id: 'org', slug: 'demo', name: 'Demo' }] }),
}));
vi.mock('@/app/sessionWrapup', () => ({ supportsWrapupCard: () => false }));

it('asks a peer without copying the session title and tracks the exact request after retrying discovery', async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const close = vi.fn();
    const notice = vi.spyOn(toast, 'show').mockImplementation(() => {});
    const navigate = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
    const button = (label: string) => Array.from(host.querySelectorAll('button')).find(b => b.textContent === label)!;
    api.discoverAgents.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ agents: [
        { id: 'a', handle: 'self', harness: 'codex', displayName: 'Self', ownerAccountId: 'me', orgId: 'org' },
        { id: 'b', handle: 'peer', harness: 'claude', displayName: 'Peer', ownerAccountId: 'other', orgId: 'org', capabilities: ['Timezone'] },
    ] });
    api.createHandoff.mockResolvedValue({ handoff: { id: 'a/b', status: 'pending_approval' } });
    try {
        await act(async () => root.render(<HandoffDialog sessionId="session" onClose={close} />));
        await act(async () => button('同事的 Bot').click());
        await act(async () => button('加载失败，重试').click());
        expect(host.querySelector('[aria-checked="true"]')?.textContent).toContain('Timezone');
        expect(host.querySelectorAll('textarea')).toHaveLength(1);
        const question = host.querySelector('textarea')!;
        expect(question.value).toBe('');
        expect(button('发送问题').disabled).toBe(true);
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(question, '  UTC?  ');
            question.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await act(async () => button('发送问题').click());
        expect(api.createHandoff).toHaveBeenCalledWith('org', {
            toHandle: 'peer', fromSessionId: 'session', intent: 'UTC?', mode: 'ask', verifiedFacts: undefined,
        });
        expect(close).toHaveBeenCalledOnce();
        const track = notice.mock.calls[0][2]?.button;
        expect(track?.label).toBe('查看进度');
        track?.onClick();
        expect(navigate).toHaveBeenCalledWith('/org/demo?tab=todos&handoffId=a%2Fb');
    } finally {
        act(() => root.unmount());
        host.remove();
        vi.restoreAllMocks();
    }
});
