// @vitest-environment happy-dom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Machine } from '@/sync/storageTypes';

const ops = vi.hoisted(() => ({
    machineSetCliAutoUpdate: vi.fn(),
    machineSetAutoRestart: vi.fn(),
    machineSetAgentAutoUpdate: vi.fn(),
    machineSetAgentHibernation: vi.fn(),
    toastSuccess: vi.fn(),
    toastError: vi.fn(),
}));

vi.mock('@/i18n/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key, lang: 'en' }) }));
vi.mock('@/sync/ops', () => ({
    machineSetCliAutoUpdate: ops.machineSetCliAutoUpdate,
    machineSetAutoRestart: ops.machineSetAutoRestart,
    machineSetAgentAutoUpdate: ops.machineSetAgentAutoUpdate,
    machineSetAgentHibernation: ops.machineSetAgentHibernation,
}));
vi.mock('@/ui', () => ({
    ItemGroup: ({ title, children }: { title?: ReactNode; children?: ReactNode }) => <section><h2>{title}</h2>{children}</section>,
    Item: ({ title, onClick, disabled, right }: { title?: ReactNode; onClick?: () => void; disabled?: boolean; right?: ReactNode }) => (
        <button type="button" disabled={disabled} onClick={onClick}>{title}{right}</button>
    ),
    Badge: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
    toast: { success: ops.toastSuccess, error: ops.toastError },
}));

import { MachineManualModeGroup } from './MachineManualModeGroup';

function mkMachine(daemonState: Record<string, unknown>): Machine {
    return {
        id: 'm1', active: true, activeAt: 1, createdAt: 0, updatedAt: 0, seq: 0,
        metadata: { host: 'box', homeDir: '/h', platform: 'linux' },
        daemonState,
    } as unknown as Machine;
}

describe('B-1092 MachineManualModeGroup', () => {
    let host: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
        vi.clearAllMocks();
        host = document.createElement('div');
        document.body.append(host);
        root = createRoot(host);
    });

    afterEach(async () => {
        await act(async () => root.unmount());
        host.remove();
    });

    it('turns off all enabled automatic controls in one click', async () => {
        ops.machineSetCliAutoUpdate.mockResolvedValue({ ok: true, enabled: false });
        ops.machineSetAutoRestart.mockResolvedValue({ ok: true, enabled: false });
        ops.machineSetAgentHibernation.mockResolvedValue({ ok: true, idleMs: 0 });
        const machine = mkMachine({
            startedAt: 10,
            cliAutoUpdate: { enabled: true, rpcAvailable: true, detectedAt: 10 },
            autoRestart: { enabled: true, rpcAvailable: true, detectedAt: 10, sessions: {} },
            agentAutoUpdate: { enabled: false, rpcAvailable: true, detectedAt: 10, status: {} },
            agentHibernation: { idleMs: 6 * 3600_000, rpcAvailable: true, detectedAt: 10 },
        });
        await act(async () => root.render(<MachineManualModeGroup machine={machine} online={true} />));
        const buttons = host.querySelectorAll('button');
        expect(buttons.length).toBe(2);
        await act(async () => { buttons[1].click(); });
        expect(ops.machineSetCliAutoUpdate).toHaveBeenCalledWith('m1', false);
        expect(ops.machineSetAutoRestart).toHaveBeenCalledWith('m1', false);
        expect(ops.machineSetAgentAutoUpdate).not.toHaveBeenCalled();
        expect(ops.machineSetAgentHibernation).toHaveBeenCalledWith('m1', 0);
        expect(ops.toastSuccess).toHaveBeenCalledWith('autoLifecycle.machineDisableAllDone');
    });

    it('hides the disable-all action once everything is already off', async () => {
        const machine = mkMachine({
            startedAt: 10,
            cliAutoUpdate: { enabled: false, rpcAvailable: true, detectedAt: 10 },
            autoRestart: { enabled: false, rpcAvailable: true, detectedAt: 10, sessions: {} },
            agentAutoUpdate: { enabled: false, rpcAvailable: true, detectedAt: 10, status: {} },
            agentHibernation: { idleMs: 0, rpcAvailable: true, detectedAt: 10 },
        });
        await act(async () => root.render(<MachineManualModeGroup machine={machine} online={true} />));
        expect(host.querySelectorAll('button').length).toBe(1);
        expect(host.textContent).toContain('autoLifecycle.machineStatusProtected');
    });

    it('reports partial failures honestly instead of faking success', async () => {
        ops.machineSetCliAutoUpdate.mockResolvedValue({ ok: false, error: 'rpc-timeout' });
        ops.machineSetAutoRestart.mockResolvedValue({ ok: true, enabled: false });
        const machine = mkMachine({
            startedAt: 10,
            cliAutoUpdate: { enabled: true, rpcAvailable: true, detectedAt: 10 },
            autoRestart: { enabled: true, rpcAvailable: true, detectedAt: 10, sessions: {} },
        });
        await act(async () => root.render(<MachineManualModeGroup machine={machine} online={true} />));
        await act(async () => { host.querySelectorAll('button')[1].click(); });
        expect(ops.toastError).toHaveBeenCalledWith('autoLifecycle.machineDisableAllPartial');
        expect(ops.toastSuccess).not.toHaveBeenCalled();
    });
});
