// @vitest-environment happy-dom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BrowserPairing } from './BrowserPairing';

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), read: vi.fn(), write: vi.fn(), online: true }));
vi.mock('@/sync/apiSocket', () => ({ apiSocket: { machineRPC: mocks.rpc } }));
vi.mock('@/app/browserPreference', () => ({ browserPreferences: mocks }));
vi.mock('@/sync/storage', () => ({ useAllMachines: () => mocks.online ? [{ id: 'desktop', metadata: { host: 'Desktop' } }] : [] }));
vi.mock('@/i18n/useTranslation', () => ({ useTranslation: () => ({ lang: 'en', t: (key: string) => key }) }));
vi.mock('@/ui', () => ({
    Item: ({ right, subtitle }: { right: ReactNode; subtitle: string }) => <div>{subtitle}{right}</div>,
    Button: ({ children, onClick }: { children: ReactNode; onClick: () => void }) => <button onClick={onClick}>{children}</button>,
    Spinner: () => null, Combobox: () => null,
}));

describe('Browser settings', () => {
    let host: HTMLElement;
    let root: Root;
    const target = { machineId: 'desktop', browser: 'chrome', pairingId: 'c'.repeat(32) };
    const render = () => act(async () => root.render(<BrowserPairing toggle={(v, set) =>
        <button role="switch" aria-checked={v} onClick={() => set(!v)} />} />));
    const click = (selector: string) => act(async () => host.querySelector<HTMLButtonElement>(selector)!.click());

    beforeEach(() => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        vi.useFakeTimers();
        mocks.online = true;
        mocks.rpc.mockReset();
        mocks.read.mockResolvedValue({ preference: { enabled: true, target }, version: 5 });
        mocks.write.mockImplementation(async (preference, version) => ({ preference, version: version + 1 }));
        host = document.createElement('div');
        root = createRoot(host);
    });
    afterEach(() => { act(() => root.unmount()); vi.useRealTimers(); vi.unstubAllGlobals(); });

    it('requires both the switch and a deliberate pairing click, then polls for approval', async () => {
        mocks.read.mockResolvedValue({ preference: { enabled: false, target: null }, version: -1 });
        mocks.rpc.mockResolvedValue({ phase: 'pending', code: 'AAAABBBB' });
        await render();
        expect(host.querySelector('.browser-pair')).toBeNull();
        await click('[role=switch]');
        expect(mocks.rpc).not.toHaveBeenCalled();
        await click('.browser-pair-fields button');
        expect(mocks.rpc.mock.calls.map(c => c[2].op)).toEqual(['pair', 'status']);
        expect(host.querySelector('code')?.textContent).toBe('AAAABBBB');
        mocks.rpc.mockResolvedValue({ phase: 'connected', persistent: true });
        await act(async () => { await vi.advanceTimersByTimeAsync(1200); });
        expect(host.textContent).toContain('Pairing saved');
    });

    it('only checks status when returning, and removes routing before unpairing', async () => {
        mocks.rpc.mockResolvedValueOnce({ phase: 'connected', persistent: true }).mockResolvedValue({ phase: 'idle' });
        await render();
        expect(mocks.rpc.mock.calls.map(c => c[2].op)).toEqual(['status']);
        await click('[role=switch]');
        expect(mocks.write).toHaveBeenLastCalledWith({ enabled: false, target: null }, 5);
        expect(mocks.rpc.mock.calls[1][2]).toEqual({ op: 'unpair', pairingId: target.pairingId });
        expect(mocks.write.mock.invocationCallOrder.at(-1)!).toBeLessThan(mocks.rpc.mock.invocationCallOrder[1]);
    });

    it('disables automatic access offline and explains that disconnection was not confirmed', async () => {
        mocks.online = false;
        await render();
        await click('[role=switch]');
        expect(mocks.write).toHaveBeenLastCalledWith({ enabled: false, target: null }, 5);
        expect(mocks.rpc).not.toHaveBeenCalled();
        expect(host.textContent).toContain('Automatic access stopped');
    });
});
