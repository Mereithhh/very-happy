import { afterEach, describe, expect, it, vi } from 'vitest';
import { CodexAppServerClient } from './codexAppServerClient';
import { readForkHistory } from './forkHistory';
import { forkCodexThread, listCodexRewindPoints } from './codexThreadFork';

const turn = (id: string) => ({
    id, itemsView: 'full', status: 'completed',
    items: [{ type: 'commandExecution', id: 'cmd-' + id, aggregatedOutput: 'discard' },
        { type: 'userMessage', id: 'user-' + id, content: [{ type: 'text', text: 'steer' }, { type: 'image' }] }],
});

describe('Codex fork history', () => {
    afterEach(() => { vi.useRealTimers(); });
    it('requests full items in chronological pages but retains only boundaries and user inputs', async () => {
        const page = vi.fn().mockResolvedValueOnce({ data: [turn('a')], nextCursor: 'next' })
            .mockResolvedValueOnce({ data: [turn('b')], nextCursor: null });
        const history = await readForkHistory('source', page);
        expect(page).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: 'next', sortDirection: 'asc', itemsView: 'full' }));
        expect(history.turns?.map(t => t.items[0])).toEqual([{ type: 'boundary', id: 'cmd-a' }, { type: 'boundary', id: 'cmd-b' }]);
        expect(listCodexRewindPoints(history).map(p => [p.itemId, p.hasAttachments])).toEqual([['user-a', true], ['user-b', true]]);
    });
    it.each([
        { data: [turn('a')], nextCursor: null },
        { data: [turn('b')], nextCursor: 'next' },
        { data: [{ ...turn('b'), itemsView: 'summary' }], nextCursor: null },
        { data: [] },
    ])('aborts on a bad continuation', async next => {
        await expect(readForkHistory('source', vi.fn().mockResolvedValueOnce({ data: [turn('a')], nextCursor: 'next' })
            .mockResolvedValueOnce(next))).rejects.toThrow(/Codex history/);
    });
    it('keeps unpaged reads for versions before the full item view', async () => {
        const client = new CodexAppServerClient(undefined, Date.now() + 80_000);
        const request = vi.fn().mockResolvedValue({ thread: { id: 'a' } });
        Object.assign(client, { serverVersion: '0.129.0', request, ensureConnected: vi.fn() });
        await client.readThread({ threadId: 'a' });
        expect(request).toHaveBeenCalledExactlyOnceWith('thread/read', { threadId: 'a', includeTurns: true });
    });
    it('only falls back to thread/read on initial method-not-found', async () => {
        const client = new CodexAppServerClient(undefined, Date.now() + 80_000);
        const unsupported = Object.assign(new Error('Method not found'), { jsonRpcCode: -32601 });
        const request = vi.fn().mockRejectedValueOnce(unsupported).mockResolvedValueOnce({ thread: { id: 'a' } });
        Object.assign(client, { request, ensureConnected: vi.fn() });
        await expect(client.readThread({ threadId: 'a' })).resolves.toMatchObject({ thread: { id: 'a' } });
        expect(request).toHaveBeenLastCalledWith('thread/read', { threadId: 'a', includeTurns: true });
        request.mockResolvedValueOnce({ data: [turn('a')], nextCursor: 'x' }).mockRejectedValueOnce(unsupported);
        await expect(client.readThread({ threadId: 'a' })).rejects.toThrow('Method not found');
        expect(request).toHaveBeenCalledTimes(4);
    });
    it('waits past 30s on the dedicated client and does not dispatch after its absolute deadline', async () => {
        vi.useFakeTimers();
        const client = new CodexAppServerClient(undefined, Date.now() + 80_000);
        const write = vi.fn((line: string) => {
            const { id } = JSON.parse(line);
            setTimeout(() => (client as any).pending.get(id).resolve({ thread: { id: 'copy' }, model: 'm' }), 35_000);
            return true;
        });
        Object.assign(client, { ensureConnected: vi.fn(), process: { stdin: { writable: true, write } } });
        const result = forkCodexThread(client, { threadId: 's' });
        await vi.advanceTimersByTimeAsync(35_000);
        expect(await result).toEqual({ type: 'success', newCodexThreadId: 'copy' });
        await vi.advanceTimersByTimeAsync(46_000);
        await expect(client.forkThread({ threadId: 's' })).rejects.toThrow('before dispatch');
        expect(write).toHaveBeenCalledOnce();
    });
    it('never rolls back the source, even on an invalid legacy cut result', async () => {
        const client = { forkThread: vi.fn().mockResolvedValue({ threadId: 's' }), rollbackThread: vi.fn(), injectItems: vi.fn() };
        await expect(forkCodexThread(client, { threadId: 's', cutAfterItemId: 'x' })).rejects.toThrow('independent');
        expect(client.rollbackThread).not.toHaveBeenCalled();
        expect(client.forkThread).toHaveBeenCalledWith({ threadId: 's' });
    });
});
