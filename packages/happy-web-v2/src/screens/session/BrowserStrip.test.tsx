// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BrowserStrip, browserControl } from './BrowserStrip';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/sync/apiSocket', () => ({ apiSocket: { sessionRPC: rpc } }));
vi.mock('@/sync/storage', () => ({ useAllMachines: () => [{ id: 'desktop', active: true, metadata: { host: 'My Mac' } }] }));
vi.mock('@/i18n/useTranslation', () => ({ useTranslation: () => ({ lang: 'en' }) }));
vi.mock('@/ui/Combobox', () => ({ Combobox: () => <span>Machine</span> }));

let host: HTMLDivElement, root: Root;
const pending = { phase: 'pending', machineId: 'desktop', code: '1234ABCD' };
const connected = { ...pending, phase: 'connected', tabs: 2, action: 'snapshot' };

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers();
    rpc.mockReset();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
});
function click(text: string) {
    const button = Array.from(host.querySelectorAll('button')).find(el => el.textContent === text)!;
    expect(button).toBeTruthy();
    button.click();
}
describe('browser controls', () => {
    it('offers installation and preview on an idle bar without authorizing any tabs', async () => {
        const preview = vi.fn();
        rpc.mockResolvedValue({ phase: 'idle' });
        await act(async () => root.render(<BrowserStrip sessionId="chat" open onClose={() => {}} onPreview={preview} />));
        expect(host.querySelector('a[href*="chromewebstore.google.com"]')?.getAttribute('href')).toContain('kmplibijeangjbbjcmkmicjejfcofmml');
        await act(async () => click('Web preview'));
        expect(preview).toHaveBeenCalledOnce();
        expect(rpc.mock.calls.map(call => call[2])).toEqual([{ op: 'status' }]);
    });

    it('only connects on demand, follows approval and takes over using the displayed code', async () => {
        rpc.mockResolvedValueOnce({ phase: 'idle' }).mockResolvedValueOnce(pending).mockResolvedValueOnce(connected)
            .mockResolvedValueOnce({ phase: 'idle' });
        await act(async () => root.render(<BrowserStrip sessionId="chat" open onClose={() => {}} />));
        expect(rpc).toHaveBeenCalledOnce();
        await act(async () => click('Connect'));
        expect(rpc.mock.calls[1][2]).toEqual({ op: 'connect', machineId: 'desktop' });
        const code = host.querySelector('code')!;
        expect(code.textContent).toBe('1234ABCD');
        expect(code.firstElementChild?.textContent).toBe('1234');
        expect(host.textContent).toContain('90 seconds');
        await act(async () => vi.advanceTimersByTimeAsync(1501));
        expect(host.textContent).toContain('2 tabs');
        expect(host.textContent).toContain('Last action · snapshot');
        expect(host.querySelector('code')).toBeNull();
        await act(async () => click('Take over'));
        expect(rpc.mock.calls[3][2]).toEqual({ op: 'release', code: '1234ABCD' });
        expect(host.textContent).not.toContain('1234ABCD');
        await act(async () => vi.advanceTimersByTimeAsync(15000));
        expect(rpc).toHaveBeenCalledTimes(4);
    });

    it('keeps cancellation at hand while a second device is awaiting approval', async () => {
        rpc.mockResolvedValueOnce(pending).mockResolvedValueOnce({ phase: 'idle' });
        await act(async () => root.render(<BrowserStrip sessionId="chat" open={false} onClose={() => {}} />));
        await act(async () => click('Cancel'));
        expect(rpc.mock.calls[1][2]).toEqual({ op: 'release', code: pending.code });
        expect(host.textContent).toBe('');
    });

    it('restores an existing binding, keeps release on disconnect and ignores stale status', async () => {
        let respond!: (value: unknown) => void;
        rpc.mockResolvedValueOnce({ ...connected, tabs: 1 }).mockResolvedValueOnce({ error: 'unreachable' })
            .mockImplementationOnce(() => new Promise(resolve => { respond = resolve; }))
            .mockResolvedValueOnce({ phase: 'idle' });
        await act(async () => root.render(<BrowserStrip sessionId="chat" open={false} onClose={() => {}} />));
        expect(host.textContent).toMatch(/1 tab\b/);
        await act(async () => vi.advanceTimersByTimeAsync(4001));
        expect(host.textContent).toContain('Connection unconfirmed');
        await act(async () => vi.advanceTimersByTimeAsync(4001));
        await act(async () => click('Take over'));
        await act(async () => respond(connected));
        expect(host.textContent).toBe('');
    });

    it('keeps takeover visible while recording, opens only the last result, and clears the staged file', async () => {
        const state = { ...connected, recording:1, staged:'in.txt', saved:'out.gif' };
        rpc.mockResolvedValue(state);
        await act(async () => root.render(<BrowserStrip sessionId="chat" open onClose={() => {}} />));
        expect(host.textContent).toContain('Recording GIF');
        expect(host.textContent).toContain('Take over');
        const files = host.querySelector<HTMLButtonElement>('[aria-label="Browser files"]')!;
        await act(async () => files.click());
        expect(host.querySelector('.browser-files')?.hasAttribute('hidden')).toBe(false);
        expect(host.textContent).toContain('in.txt');
        await act(async () => click('Open result'));
        expect(rpc.mock.calls[1][2]).toEqual({op:'show', code:state.code, file:'out.gif'});
        await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Remove file"]')!.click());
        expect(rpc.mock.calls[3][2]).toEqual({op:'clear', code:state.code});
    });

    it('checks the error envelope and never exposes extra reply fields', async () => {
        rpc.mockResolvedValueOnce({ ...connected, error: 'invalid' }).mockResolvedValueOnce({ ...connected, lease: 'hidden', jpeg: 'hidden' });
        await expect(browserControl('s', { op: 'status' })).rejects.toThrow();
        await expect(browserControl('s', { op: 'status' })).resolves.toEqual(connected);
    });
});
