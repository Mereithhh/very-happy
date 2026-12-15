import type { RpcHandlerManager } from './rpc/RpcHandlerManager';

const validId = (id: unknown): id is string =>
    typeof id === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id);

// Machine-local, encrypted RPCs only. A lookup never creates a copy, even
// after a daemon restart. Keep the result accessible across socket changes.
export function registerForkCopies(manager: RpcHandlerManager, engine: 'claude' | 'codex') {
    const copies = new Map<string, Promise<unknown>>();
    async function lookup(id: string) {
        const result = copies.get(id);
        if (!result) return { type: 'missing', forkRequestId: id };
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            return await Promise.race([result, new Promise(resolve => {
                timer = setTimeout(() => resolve({ type: 'pending', forkRequestId: id }), 4_000);
            })]);
        } finally {
            clearTimeout(timer);
        }
    }
    manager.registerHandler(`${engine}-fork-result`, ({ forkRequestId }) => {
        if (!validId(forkRequestId)) throw new Error('Invalid fork request');
        return lookup(forkRequestId);
    });
    return (method: string, copy: (params: any) => Promise<object>) => {
        manager.registerHandler(method, async params => {
            const id = params?.forkRequestId;
            if (id === undefined) return copy(params);
            if (!validId(id) || copies.has(id)) throw new Error('Invalid or duplicate fork request');
            if (copies.size >= 32) throw new Error('Too many recent forks');
            const result = copy(params).then(
                value => ({ ...value, forkRequestId: id }),
                error => ({ error: error instanceof Error ? error.message : 'History copy failed', forkRequestId: id }),
            );
            copies.set(id, result);
            setTimeout(() => copies.delete(id), 4 * 60_000).unref();
            return lookup(id);
        });
    };
}
