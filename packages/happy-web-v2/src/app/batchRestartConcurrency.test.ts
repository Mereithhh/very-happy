import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// B-1027 (C-224 「批量升级旧会话速度有点慢」): the batch used to await each
// restart (stop + spawn on the daemon, ≈3–5 s) before sending the next.
const mock = vi.hoisted(() => ({
    inFlight: 0,
    maxInFlight: 0,
    calls: [] as string[],
    answers: {} as Record<string, { type: 'success' } | { type: 'error'; errorMessage: string }>,
}));
vi.mock('@/sync/storage', () => {
    const sessions: Record<string, unknown> = {};
    for (const id of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'busy', 'broken']) sessions[id] = { id, active: true, metadata: { machineId: 'm1' } };
    return { storage: { getState: () => ({ sessions, machines: { m1: { id: 'm1', active: true } } }) } };
});
vi.mock('@/sync/ops', () => ({
    machineRestartSession: vi.fn(async ({ sessionId }: { sessionId: string }) => {
        mock.calls.push(sessionId);
        mock.inFlight++;
        mock.maxInFlight = Math.max(mock.maxInFlight, mock.inFlight);
        await new Promise((r) => setTimeout(r, 20));
        mock.inFlight--;
        return mock.answers[sessionId] ?? { type: 'success' };
    }),
}));
import { BATCH_RESTART_CONCURRENCY, mapWithConcurrency, resetSessionRestartForTest, restartIdleStaleSessions } from './sessionRestartAction';

beforeEach(() => {
    mock.inFlight = 0; mock.maxInFlight = 0; mock.calls = []; mock.answers = {};
    resetSessionRestartForTest();
});
afterEach(() => resetSessionRestartForTest());

describe('B-1027 mapWithConcurrency', () => {
    it('keeps at most `limit` in flight and results in input order', async () => {
        let inFlight = 0, max = 0;
        const out = await mapWithConcurrency([5, 1, 3, 2, 4, 1], 3, async (n) => {
            inFlight++; max = Math.max(max, inFlight);
            await new Promise((r) => setTimeout(r, n * 3));
            inFlight--;
            return n * 10;
        });
        expect(out).toEqual([50, 10, 30, 20, 40, 10]);
        expect(max).toBe(3);
    });
    it('handles an empty list and a limit above the list length', async () => {
        expect(await mapWithConcurrency([], 4, async () => 1)).toEqual([]);
        expect(await mapWithConcurrency([1, 2], 10, async (n) => n)).toEqual([1, 2]);
    });
});

describe('B-1027 restartIdleStaleSessions', () => {
    it('restarts several at once (not one after another) and reports progress', async () => {
        const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
        const progress: [number, number][] = [];
        const outcomes = await restartIdleStaleSessions(ids, { onProgress: (done, total) => progress.push([done, total]) });
        expect(mock.maxInFlight).toBe(BATCH_RESTART_CONCURRENCY);
        expect(BATCH_RESTART_CONCURRENCY).toBeGreaterThan(1);
        expect(outcomes.map((o) => o.id)).toEqual(ids);
        expect(outcomes.every((o) => o.result === 'restarted')).toBe(true);
        expect(progress).toEqual(ids.map((_, i) => [i + 1, ids.length]));
    });
    it('still maps a daemon busy refusal to a skip and other errors to failures', async () => {
        mock.answers = { busy: { type: 'error', errorMessage: 'busy:turn-active' }, broken: { type: 'error', errorMessage: 'boom' } };
        const outcomes = await restartIdleStaleSessions(['a', 'busy', 'broken']);
        expect(outcomes).toEqual([
            { id: 'a', result: 'restarted' },
            { id: 'busy', result: 'skipped', reason: 'turn-active' },
            { id: 'broken', result: 'failed', reason: 'boom' },
        ]);
    });
});
