import type { Thread } from './codexAppServerTypes';
import { mapCodexThreadToSessionEnvelopes } from './utils/sessionProtocolMapper';

const MAX_DESCENDANT_DEPTH = 4;
const MAX_DESCENDANT_SCAN = 32;

function directChildThreadIds(thread: Thread): string[] {
    const ids: string[] = [];
    for (const turn of thread.turns ?? []) {
        for (const item of turn.items ?? []) {
            if (item.type === 'collabAgentToolCall' && Array.isArray(item.receiverThreadIds)) {
                for (const id of item.receiverThreadIds) {
                    if (typeof id === 'string' && id) ids.push(id);
                }
            } else if (item.type === 'subAgentActivity' && typeof item.agentThreadId === 'string' && item.agentThreadId) {
                ids.push(item.agentThreadId);
            }
        }
    }
    return ids;
}

/**
 * B-1016: Verify `childId` belongs to this session's thread subtree (direct child
 * or nested grandchild up to depth 4) — never accept an arbitrary account thread id.
 */
export async function isDescendantThread(
    client: {
        threadId: string | null;
        readThread(opts: { threadId: string; includeTurns: boolean }): Promise<{ thread: Thread }>;
    },
    targetId: string,
    maxDepth: number = MAX_DESCENDANT_DEPTH,
): Promise<boolean> {
    if (!client.threadId || !targetId) return false;
    const visited = new Set<string>([client.threadId]);
    const queue: Array<{ id: string; depth: number }> = [{ id: client.threadId, depth: 0 }];
    let scanned = 0;

    while (queue.length > 0 && scanned < MAX_DESCENDANT_SCAN) {
        const current = queue.shift()!;
        scanned++;
        const { thread } = await client.readThread({ threadId: current.id, includeTurns: true });
        if (thread.id !== current.id) continue;
        const children = directChildThreadIds(thread);
        if (children.includes(targetId)) return true;
        if (current.depth + 1 < maxDepth) {
            for (const cid of children) {
                if (!visited.has(cid)) {
                    visited.add(cid);
                    queue.push({ id: cid, depth: current.depth + 1 });
                }
            }
        }
    }
    return false;
}

/** Never accept an arbitrary account thread id from a session RPC. */
export async function readChildThread(client: {
    threadId: string | null;
    readThread(opts:{threadId:string;includeTurns:boolean}):Promise<{thread:Thread}>;
}, childId: unknown, opts?: { includeDescendants?: boolean }) {
    if (!client.threadId || typeof childId !== 'string' || !childId) throw new Error('Invalid child thread');
    const belongs = await isDescendantThread(client, childId, opts?.includeDescendants ? MAX_DESCENDANT_DEPTH : 1);
    if (!belongs) throw new Error('Thread is not a child of this session');
    const {thread} = await client.readThread({threadId:childId,includeTurns:true});
    if (thread.id !== childId) throw new Error('Child thread mismatch');
    return {envelopes:mapCodexThreadToSessionEnvelopes(thread)};
}
