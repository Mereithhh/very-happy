// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => ({
    session: null as any, machine: null as any, confirm: vi.fn(), bind: vi.fn(),
}));
vi.mock('@/sync/storage', () => ({
    useSession: () => mock.session,
    useMachine: () => mock.machine,
    storage: { getState: () => ({ sessions: { s: mock.session }, machines: { m: mock.machine } }) },
}));
vi.mock('@/sync/agentProfileOps', () => ({ agentProfileBind: mock.bind }));
vi.mock('@/modal', () => ({ Modal: { confirm: mock.confirm } }));
vi.mock('@/ui', () => ({ toast: { success: vi.fn() } }));
vi.mock('@/i18n/useTranslation', () => ({ useTranslation: () => ({ t: (k: string) => k }) }));
vi.mock('@/components/accounts/AddAccountDialog', () => ({
    AddAccountDialog: ({ recovery, onOpenChange }: any) =>
        <button data-testid="verified" onClick={() => {
            onOpenChange(false);
            recovery.onVerified({ id: 'a', agent: 'claude', kind: 'claude-api', label: 'API', status: 'ok', models: [recovery.model] });
        }}>{recovery.model}</button>,
}));
import { ClaudeLoginRecovery } from './ClaudeLoginRecovery';

let host: HTMLDivElement, root: Root;
beforeEach(() => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();
    mock.session = { id: 's', active: true, presence: 'online', metadata: { machineId: 'm', flavor: 'claude', currentModelCode: 'model-a',
        capabilities: ['agent-profile-v1'], agentProfile: null } };
    mock.machine = { id: 'm', active: true, metadata: { host: 'local' },
        daemonState: { pid: 1, agentProfiles: { daemonPid: 1, updatedAt: 1, accounts: [], defaults: {} } } };
    mock.bind.mockResolvedValue({ ok: true, data: { restart: 'done' } });
    host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });
const render = () => act(() => root.render(<ClaudeLoginRecovery sessionId="s" />));

it.each(['shared', 'offline', 'working', 'old', 'bound', 'archived', 'mirror'])('does not offer a credential switch when %s', mode => {
    if (mode === 'shared') mock.session.share = { role: 'operator' };
    if (mode === 'offline') mock.machine.active = false;
    if (mode === 'working') mock.session.thinking = true;
    if (mode === 'old') mock.session.metadata.capabilities = [];
    if (mode === 'bound') mock.session.metadata.agentProfile = { id: 'a', label: 'A', kind: 'claude-api', status: 'active' };
    if (mode === 'archived') mock.session.archivedAt = 1;
    if (mode === 'mirror') mock.session.metadata.flavor = 'terminal-mirror';
    render();
    expect(host.querySelector('button')).toBeNull();
});
it.each(['confirmed', 'canceled', 'stale'])('offers a tested account on the same session, %s', async choice => {
    mock.confirm.mockImplementation(async () => {
        if (choice === 'stale') mock.session.thinking = true;
        return choice !== 'canceled';
    });
    render();
    await act(async () => { host.querySelector('button')!.click(); await vi.dynamicImportSettled(); });
    const save = host.querySelector<HTMLButtonElement>('[data-testid="verified"]')!;
    expect(save.textContent).toBe('model-a');
    await act(async () => { save.click(); await vi.dynamicImportSettled(); });
    expect(mock.confirm).toHaveBeenCalledOnce();
    if (choice === 'confirmed') expect(mock.bind).toHaveBeenCalledWith('m', { sessionId: 's', accountId: 'a', model: 'model-a' });
    else expect(mock.bind).not.toHaveBeenCalled();
});
