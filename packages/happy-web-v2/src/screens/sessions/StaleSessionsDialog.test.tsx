// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => ({
    machines: [] as any[],
    sessions: [] as any[],
    restart: vi.fn(async (ids: string[]) => ids.map((id) => ({ id, result: 'restarted' }))),
    confirm: vi.fn(async () => true),
}));
vi.mock('@/sync/storage', () => ({
    useAllMachines: () => mock.machines,
    useAllSessions: () => mock.sessions,
}));
vi.mock('@/sync/heartbeatLease', () => ({ backgroundTaskCount: () => 0, useHeartbeatLeaseBump: (sel: any) => sel({ bump: 0 }) }));
vi.mock('@/app/sessionRestartAction', () => ({
    restartIdleStaleSessions: mock.restart,
    useSessionRestart: (sel: any) => sel({ states: {} }),
}));
vi.mock('@/modal', () => ({ Modal: { confirm: mock.confirm } }));
vi.mock('@/i18n/useTranslation', () => ({ useTranslation: () => ({ t: (key: string, p?: any) => (p?.count !== undefined ? `${key}:${p.count}` : key) }) }));
import { StaleSessionsDialog, useStaleSessionsDialog } from './StaleSessionsDialog';

let host: HTMLDivElement, root: Root;
const guarded = (id: string, name: string) => ({ id, active: true, metadata: { displayName: name }, daemonState: { startedWithCliVersion: '0.2.242', autoRestart: { idleGuard: true } } });
const live = (id: string, machineId: string, over: any = {}) => ({ id, active: true, archivedAt: null, thinking: false, metadata: { machineId, version: '0.2.232', flavor: 'codex', summary: { text: `title ${id}` } }, agentState: { requests: {} }, ...over });

beforeEach(() => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();
    mock.machines = [guarded('m1', 'mac'), guarded('m2', 'linux')];
    mock.sessions = [live('a', 'm1'), live('b', 'm2'), live('busy', 'm2', { thinking: true }), live('current', 'm1', { metadata: { machineId: 'm1', version: '0.2.242', flavor: 'codex' } })];
    host = document.createElement('div'); document.body.append(host); root = createRoot(host);
    act(() => { useStaleSessionsDialog.getState().show(); root.render(<StaleSessionsDialog />); });
});
afterEach(() => { act(() => { root.unmount(); useStaleSessionsDialog.getState().hide(); }); host.remove(); });

it('lists stale sessions across machines and restarts the idle ones with one button', async () => {
    const dialog = host.querySelector('[data-testid="stale-sessions-dialog"]')!;
    expect(dialog.textContent).toContain('mac · 1');
    expect(dialog.textContent).toContain('linux · 2');
    expect(dialog.textContent).not.toContain('title current');
    const run = [...dialog.querySelectorAll('button')].find((b) => b.textContent === 'staleSessions.restartIdle:2')!;
    await act(async () => { run.click(); });
    expect(mock.confirm).toHaveBeenCalledOnce();
    expect(mock.restart).toHaveBeenCalledOnce();
    expect(mock.restart.mock.calls[0][0]).toEqual(['b', 'a']);
});

it('says so when nothing is stale', () => {
    act(() => root.unmount());
    mock.sessions = [];
    root = createRoot(host);
    act(() => root.render(<StaleSessionsDialog />));
    expect(host.textContent).toContain('staleSessions.allEmpty');
});
