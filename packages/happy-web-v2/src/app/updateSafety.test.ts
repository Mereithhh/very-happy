import { afterEach, describe, expect, it, vi } from 'vitest';
import { hasTransientDraft, registerDraftFlush } from './draftFlush';
import { getPendingUpdate, setPendingUpdate } from './pendingUpdate';
import { applyUpdate, reloadForUpdate } from './staleBundleReload';
import { takeNewServiceWorker } from './swTakeover';
vi.mock('./swTakeover', () => ({ takeNewServiceWorker: vi.fn() }));

function scene() {
    const page = { hidden: true, querySelector: vi.fn((): object | null => null) };
    const reload = vi.fn();
    const setItem = vi.fn();
    vi.stubGlobal('document', page);
    vi.stubGlobal('window', { location: { reload }, setTimeout, clearTimeout });
    vi.stubGlobal('navigator', {});
    vi.stubGlobal('sessionStorage', { setItem });
    return { page, reload, setItem };
}
afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetAllMocks();
    setPendingUpdate(null);
});

describe('update handover races', () => {
    it.each(['typing', 'return to foreground'])('rechecks after a slow registration during %s', async mode => {
        const { page, reload, setItem } = scene();
        vi.mocked(takeNewServiceWorker).mockImplementationOnce(async () => {
            if (mode === 'typing') page.querySelector.mockReturnValue({});
            else page.hidden = false;
            return 'no-worker';
        });
        await applyUpdate('next', 1, true);
        expect(takeNewServiceWorker).toHaveBeenCalledOnce();
        expect(getPendingUpdate()).toEqual({ entry: 'next', blocked: mode === 'typing' });
        expect(setItem).not.toHaveBeenCalled();
        expect(reload).not.toHaveBeenCalled();
    });

    it('a transient draft blocks even a click and clearing it releases the update', async () => {
        const { page, reload } = scene();
        const flush = vi.fn();
        const unregister = registerDraftFlush(flush);
        try {
            page.hidden = false;
            page.querySelector.mockReturnValue({});
            await applyUpdate('next');
            expect(takeNewServiceWorker).not.toHaveBeenCalled();
            expect(reload).not.toHaveBeenCalled();
            page.querySelector.mockReturnValue(null);
            await applyUpdate('next');
            reloadForUpdate(); // late controllerchange must not cause a second navigation
            expect(flush).toHaveBeenCalledOnce();
            expect(reload).toHaveBeenCalledOnce();
            expect(flush.mock.invocationCallOrder[0]).toBeLessThan(reload.mock.invocationCallOrder[0]);
        } finally { unregister(); }
    });
});

it('protects unsent files parked by an unmounted composer until reclaimed', async () => {
    const { stashAttachments, takeStashedAttachments } = await import('@/screens/session/useAttachments');
    scene();
    stashAttachments('other', [{ uri: 'blob:local' } as never]);
    expect(hasTransientDraft()).toBe(true);
    takeStashedAttachments('other');
    expect(hasTransientDraft()).toBe(false);
});
