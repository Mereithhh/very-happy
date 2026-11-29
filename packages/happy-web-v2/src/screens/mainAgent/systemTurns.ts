/**
 * B-987: the main agent transcript, with each wake-up the agent only acknowledged folded into one row.
 *
 * A wake-up turn folds when ALL of these hold:
 *  - the user row is a parsed wake-up (systemPrompt.ts: `automation-wake-` + sentFrom automation + fixed head);
 *  - the turn is over: another user row follows, or the session is not working on it any more;
 *  - it has at least one reply and EVERY reply is a no-op (`isNoopReply`: 「已看过，无需处理」 and short
 *    synonyms, ≤ 24 chars) — a reply with any content of its own keeps the turn open;
 *  - EVERY tool call in it is on the read-only allowlist `FOLD_SAFE_READ_TOOLS` (B-987b). Anything else — a
 *    board post, a dispatch, journal_append, Bash/Edit, an unknown third-party MCP tool, a row without a name —
 *    keeps the turn open: better to leave a no-op turn unfolded than to hide one that did something.
 * Back-to-back folded wake-ups merge into ONE row with a visible count (「3 次主动唤醒，均无需处理」); an owner
 * prompt, a wake-up with content or any other row between them ends the run and the count starts again.
 * Pure.
 */
import type { TranscriptEntry } from '@/assistant/assistantView';
import { isNoopReply } from '@/screens/session/systemPrompt';

/**
 * B-987b: tools that only read, so calling them does not stop a no-op wake-up from folding. An allowlist on
 * purpose — a new or unknown tool blocks the fold until someone adds it here. Compared after stripping an
 * `mcp__<server>__` prefix (`foldToolName`). Happy main agent lookups + Claude's built-in Read / Grep / Glob.
 */
export const FOLD_SAFE_READ_TOOLS: ReadonlySet<string> = new Set([
    'teams_list', 'issue_list', 'issue_get', 'todo_list', 'project_list', 'project_context',
    'sessions_list', 'session_read', 'session_peers', 'terminals_list', 'terminal_read',
    'owner_board_list', 'followups_list', 'automation_list', 'automation_runs', 'automation_get',
    'Read', 'Grep', 'Glob',
]);

/** `mcp__happy__session_read` → `session_read`; built-in names pass through. */
export function foldToolName(name: string): string {
    const m = /^mcp__.+?__(.+)$/.exec(name);
    return m ? m[1] : name;
}

/** A tool row that keeps a wake-up turn open: anything not on `FOLD_SAFE_READ_TOOLS`, nameless rows included. */
export function blocksFold(entry: TranscriptEntry): boolean {
    const name = entry.tool?.name ?? entry.toolName;
    return !name || !FOLD_SAFE_READ_TOOLS.has(foldToolName(name));
}

export type MainAgentRow =
    | { type: 'entry'; entry: TranscriptEntry }
    | { type: 'noop-wakes'; key: string; wakes: NoopWake[] };

export type NoopWake = { wake: TranscriptEntry; count: number; turn: TranscriptEntry[] };

export function groupNoopWakes(entries: readonly TranscriptEntry[], opts: { live: boolean }): MainAgentRow[] {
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
            if (finished && replies.length > 0 && replies.every((e) => isNoopReply(e.text)) && !turn.some((e) => e.role === 'tool' && blocksFold(e))) {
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
