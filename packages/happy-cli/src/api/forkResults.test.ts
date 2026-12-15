import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerForkCopies } from './forkResults';
import { RpcHandlerManager } from './rpc/RpcHandlerManager';

function setup() {
    const manager = new RpcHandlerManager({ scopePrefix: 'machine', encryptionKey: new Uint8Array(32), encryptionVariant: 'legacy' });
    const handlers = new Map<string, (args: any) => Promise<any>>();
    vi.spyOn(manager, 'registerHandler').mockImplementation((method, handler) => { handlers.set(method, async args => handler(args)); });
    const copy = vi.fn(async () => ({ type: 'success', newClaudeSessionId: 'copy' }));
    registerForkCopies(manager, 'claude')('claude-fork-completed-turns', copy);
    return { copy, start: handlers.get('claude-fork-completed-turns')!, lookup: handlers.get('claude-fork-result')! };
}

describe('Claude copy recovery', () => {
    const request = { forkRequestId: '44444444-4444-4444-8444-444444444444' };
    afterEach(() => { vi.useRealTimers(); });
    it('retrieves a late result only by its original request, never starting a second copy', async () => {
        vi.useFakeTimers();
        const { copy, start, lookup } = setup();
        copy.mockImplementationOnce(() => new Promise(resolve => setTimeout(() => resolve({ type: 'success', newClaudeSessionId: 'copy' }), 6000)));
        const first = start(request);
        await vi.advanceTimersByTimeAsync(4000);
        expect(await first).toEqual({ type: 'pending', ...request });
        await expect(start(request)).rejects.toThrow(/duplicate/);
        const pending = lookup(request);
        await vi.advanceTimersByTimeAsync(2000);
        expect(await pending).toEqual({ ...request, type: 'success', newClaudeSessionId: 'copy' });
        await vi.advanceTimersByTimeAsync(240_000);
        expect(await lookup(request)).toEqual({ type: 'missing', ...request });
        expect(copy).toHaveBeenCalledOnce();
    });
    it('keeps old calls synchronous and binds failures to the same receipt', async () => {
        const { start, copy, lookup } = setup();
        expect(await start({})).toEqual({ type: 'success', newClaudeSessionId: 'copy' });
        copy.mockRejectedValueOnce(new Error('read failed'));
        await start(request);
        expect(await lookup(request)).toEqual({ ...request, error: 'read failed' });
    });
});
