import { afterEach, describe, expect, it, vi } from 'vitest';
import { bundleChanged, handoverWindow, waitForTreeStop } from './restartSafety';

describe('guarded restart', () => {
    afterEach(() => { vi.useRealTimers(); });
    it('requires a confirmed stop, including all descendants', async () => {
        vi.useFakeTimers();
        for (const stopped of [true, false]) {
            expect(await waitForTreeStop(done => { done(stopped); return true; }, 10)).toBe(stopped);
        }
        expect(await waitForTreeStop(() => false, 10)).toBe(false);
        const hung = waitForTreeStop(() => true, 10);
        await vi.advanceTimersByTimeAsync(10);
        expect(await hung).toBe(false);
    });
    it('detects a verified new version with a preserved mtime', () => {
        const installed = { state: 'installed', version: '2' };
        expect(bundleChanged(false, '1', installed, () => '2')).toBe(true);
        expect(bundleChanged(false, '1', installed, () => '1')).toBe(false);
        expect(bundleChanged(false, '2', installed, () => '2')).toBe(false);
        expect(bundleChanged(false, '1', { ...installed, state: 'failed' }, () => '2')).toBe(false);
        expect(bundleChanged(true, '1', undefined, () => '1')).toBe(true);
    });
    it('can use a gap between periodic polls, never hands over during work or after ownership loss', async () => {
        vi.useFakeTimers();
        for (const condition of ['free', 'busy', 'lost']) {
            let polling = true;
            const pending = handoverWindow(() => polling, () => polling || condition !== 'lost');
            polling = condition === 'busy';
            await vi.advanceTimersByTimeAsync(3000);
            expect(await pending).toBe(condition === 'free');
        }
    });
});
