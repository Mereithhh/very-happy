import { afterEach, describe, expect, it, vi } from 'vitest';
import { CodexAppServerClient } from './codexAppServerClient';

const refused = (id = 'source', code = -32600) => Object.assign(
    new Error(`thread/resume: thread ${id} already has an active writer (code=${code})`), { jsonRpcCode: code });
function fixture() {
    const client = new CodexAppServerClient();
    const request = vi.fn();
    Object.assign(client, { request, ensureConnected: vi.fn() });
    return { client, request };
}

describe('Codex resume writer contention', () => {
    afterEach(() => { vi.useRealTimers(); });
    it('recovers a released writer on the same thread, with one absolute budget', async () => {
        vi.useFakeTimers();
        const { client, request } = fixture();
        request.mockRejectedValueOnce(refused()).mockRejectedValueOnce(refused())
            .mockResolvedValueOnce({ thread: { id: 'source' }, model: 'm' });
        const pending = client.resumeThread({ threadId: 'source' });
        await vi.advanceTimersByTimeAsync(1000);
        expect((await pending).threadId).toBe('source');
        expect(request.mock.calls.map(([method, p, ms]) => [method, p.threadId, p.excludeTurns, ms])).toEqual(
            [90000, 89700, 89000].map(ms => ['thread/resume', 'source', true, ms]));
    });
    it.each([refused('other'), refused('source', -32601), new Error('thread/resume timed out')])('never replays other failures', async error => {
        const { client, request } = fixture();
        request.mockRejectedValue(error);
        await expect(client.resumeThread({ threadId: 'source' })).rejects.toBe(error);
        expect(request).toHaveBeenCalledOnce();
    });
    it('bounds persistent contention without branching or taking over the writer', async () => {
        vi.useFakeTimers();
        const { client, request } = fixture();
        request.mockRejectedValue(refused());
        const result = expect(client.resumeThread({ threadId: 'source' })).rejects.toThrow('active writer');
        await vi.advanceTimersByTimeAsync(20000);
        await result;
        expect(request).toHaveBeenCalledTimes(7);
        expect(request.mock.calls.every(([method]) => method === 'thread/resume')).toBe(true);
    });
});
