import type { Thread, ThreadTurn } from './codexAppServerTypes';

/** Only for fork/rewind operations. Keep user inputs, first item identity and
 * turn boundaries for the existing attachment, cut and lineage checks. Full
 * item views are essential: summary views can omit a later user steer. */
export async function readForkHistory(threadId: string, page: (params: {
    threadId: string; cursor?: string; limit: number; sortDirection: 'asc'; itemsView: 'full';
}) => Promise<unknown>): Promise<Thread> {
    const turns: ThreadTurn[] = [];
    const cursors = new Set<string>();
    const seen = new Set<string>();
    let cursor: string | undefined;
    do {
        const result = await page({ threadId, limit: 32, sortDirection: 'asc', itemsView: 'full', ...(cursor ? { cursor } : {}) }) as {
            data: ThreadTurn[]; nextCursor: string | null;
        };
        if (!Array.isArray(result?.data)) throw new Error('Invalid Codex history page');
        for (const turn of result.data) {
            if (!turn?.id || seen.has(turn.id) || turn.itemsView !== 'full' || !Array.isArray(turn.items)) {
                throw new Error('Incomplete or overlapping Codex history');
            }
            seen.add(turn.id);
            const items = turn.items.filter((item, index) => index === 0 || item.type === 'userMessage');
            if (items.length && items[0].type !== 'userMessage') items[0] = { id: items[0].id, type: 'boundary' };
            turns.push({ id: turn.id, status: turn.status, startedAt: turn.startedAt, completedAt: turn.completedAt, items });
        }
        const next = result.nextCursor;
        if (next === null) break;
        if (!result.data.length || typeof next !== 'string' || !next || cursors.has(next)) throw new Error('Invalid Codex history cursor');
        cursors.add(next);
        cursor = next;
    } while (cursor);
    return { id: threadId, turns };
}
