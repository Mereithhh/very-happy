/**
 * B-987: the main agent transcript, with each wake-up the agent only acknowledged folded into one row.
 *
 * A wake-up turn folds when ALL of these hold:
 *  - the user row is a parsed wake-up (systemPrompt.ts: `automation-wake-` + sentFrom automation + fixed head);
 *  - the turn is over: another user row follows, or the session is not working on it any more;
 *  - it has at least one reply and EVERY reply is a no-op (`isNoopReply`: 「已看过，无需处理」 and short
 *    synonyms, ≤ 24 chars) — a reply with any content of its own keeps the turn open;
 *  - none of its tool calls is a main agent action card (board post, dispatch, session send …: `isActionTool`).
 *    Read-only lookups (session_read and other generic rows) do not stop the fold.
 * Back-to-back folded wake-ups merge into ONE row with a visible count (「3 次主动唤醒，均无需处理」); an owner
 * prompt, a wake-up with content or any other row between them ends the run and the count starts again.
 * Pure.
 */
import type { TranscriptEntry } from '@/assistant/assistantView';
import { isNoopReply } from '@/screens/session/systemPrompt';

export type MainAgentRow =
    | { type: 'entry'; entry: TranscriptEntry }
    | { type: 'noop-wakes'; key: string; wakes: NoopWake[] };

export type NoopWake = { wake: TranscriptEntry; count: number; turn: TranscriptEntry[] };

export function groupNoopWakes(entries: readonly TranscriptEntry[], opts: { live: boolean; isActionTool: (entry: TranscriptEntry) => boolean }): MainAgentRow[] {
    const rows: MainAgentRow[] = [];
    let i = 0;
    while (i < entries.length) {
        const entry = entries[i];
        let end = i + 1;
        while (end < entries.length && entries[end].role !== 'user') end++;
        const wake = entry.role === 'user' && entry.system?.kind === 'wake' ? entry.system : null;
        if (wake) {
            const turn = entries.slice(i + 1, end);
            const replies = turn.filter((e) => e.role === 'assistant');
            const finished = end < entries.length || !opts.live;
            if (finished && replies.length > 0 && replies.every((e) => isNoopReply(e.text)) && !turn.some((e) => e.role === 'tool' && opts.isActionTool(e))) {
                const item: NoopWake = { wake: entry, count: wake.count, turn };
                const last = rows[rows.length - 1];
                if (last?.type === 'noop-wakes') last.wakes.push(item);
                else rows.push({ type: 'noop-wakes', key: `noop-${entry.id}`, wakes: [item] });
                i = end;
                continue;
            }
        }
        rows.push({ type: 'entry', entry });
        i++;
    }
    return rows;
}
