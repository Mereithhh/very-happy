/**
 * B-987: the main agent transcript, with each wake-up the agent only acknowledged folded into one row.
 *
 * A wake-up turn folds when ALL of these hold:
 *  - the user row is a parsed wake-up (systemPrompt.ts: `automation-wake-` + sentFrom automation + fixed head);
 *  - the turn is over: another user row follows, or the session is not working on it any more;
 *  - it has at least one reply and EVERY reply is a no-op (`isNoopReply`: 「已看过，无需处理」 and short
 *    synonyms, ≤ 24 chars) — a reply with any content of its own keeps the turn open;
 *  - EVERY tool call in it is on the read-only allowlists `FOLD_SAFE_HAPPY_TOOLS` / `FOLD_SAFE_BUILTIN_TOOLS` (B-987b, B-992). Anything else — a
 *    board post, a dispatch, journal_append, Bash/Edit, an unknown third-party MCP tool, a row without a name —
 *    or a failed call keeps the turn open: better to leave a no-op turn unfolded than to hide one that did something.
 * Back-to-back folded wake-ups merge into ONE row with a visible count (「3 次主动唤醒，均无需处理」); an owner
 * prompt, a wake-up with content or any other row between them ends the run and the count starts again.
 * Pure.
 */
import type { TranscriptEntry } from '@/assistant/assistantView';
import { isNoopReply } from '@/screens/session/systemPrompt';

/**
 * B-987b: tools that only read, so calling them does not stop a no-op wake-up from folding. An allowlist on
 * purpose — a new or unknown tool blocks the fold until someone adds it here. Two namespaces, never mixed
 * (B-992): Very Happy's own lookups count only as `mcp__happy__<name>`, and only Claude's built-in Read / Grep /
 * Glob count without a prefix. A third-party server's tool of the same name (`mcp__other__session_read`), a bare
 * `session_read` or `mcp__happy__Read` all block.
 */
export const FOLD_SAFE_HAPPY_TOOLS: ReadonlySet<string> = new Set([
    'teams_list', 'issue_list', 'issue_get', 'todo_list', 'project_list', 'project_context',
    'sessions_list', 'session_read', 'session_peers', 'terminals_list', 'terminal_read',
    'owner_board_list', 'followups_list', 'automation_list', 'automation_runs', 'automation_get',
]);
export const FOLD_SAFE_BUILTIN_TOOLS: ReadonlySet<string> = new Set(['Read', 'Grep', 'Glob']);

const HAPPY_PREFIX = 'mcp__happy__';

/**
 * The name to look up in the allowlists: `mcp__happy__session_read` → `{ ns: 'happy', name: 'session_read' }`;
 * a bare name → `{ ns: 'builtin' }`; any other `mcp__<server>__…` → null (never folds).
 */
export function foldToolName(name: string): { ns: 'happy' | 'builtin'; name: string } | null {
    if (name.startsWith(HAPPY_PREFIX)) return { ns: 'happy', name: name.slice(HAPPY_PREFIX.length) };
    if (name.startsWith('mcp__')) return null;
    return { ns: 'builtin', name };
}

/** A tool row that keeps a wake-up turn open: anything not on the allowlists, nameless rows included. */
export function blocksFold(entry: TranscriptEntry): boolean {
    const name = entry.tool?.name ?? entry.toolName;
    const key = name ? foldToolName(name) : null;
    if (!key) return true;
    return !(key.ns === 'happy' ? FOLD_SAFE_HAPPY_TOOLS : FOLD_SAFE_BUILTIN_TOOLS).has(key.name);
}

/** A visible history window counts prompts and their replies together, even when a prompt triggered many calls. */
export function splitTranscriptTurns(entries: readonly TranscriptEntry[]): TranscriptEntry[][] {
    const turns: TranscriptEntry[][] = [];
    for (const entry of entries) {
        if (entry.role === 'user' || turns.length === 0) turns.push([]);
        turns[turns.length - 1].push(entry);
    }
    return turns;
}

/** Local calendar date, shared by separators and the boundary for merged wake-ups. */
export function transcriptDay(time: number | undefined): string | undefined {
    if (time === undefined || time <= 0) return undefined;
    const date = new Date(time);
    if (!Number.isFinite(date.getTime())) return undefined;
    return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((part) => String(part).padStart(2, '0')).join('-');
}

export type MainAgentRow =
    | { type: 'turn'; key: string; entries: readonly TranscriptEntry[] }
    | { type: 'noop-wakes'; key: string; wakes: NoopWake[] };

export type NoopWake = { wake: TranscriptEntry; count: number; turn: readonly TranscriptEntry[] };

export function groupNoopWakes(turns: readonly (readonly TranscriptEntry[])[], opts: { live: boolean }): MainAgentRow[] {
    const rows: MainAgentRow[] = [];
    for (const [index, entries] of turns.entries()) {
        const [entry, ...turn] = entries;
        const wake = entry.system?.kind === 'wake' ? entry.system : null;
        const finished = index < turns.length - 1 || !opts.live;
        const replies = turn.filter((e) => e.role === 'assistant');
        const interrupted = turn.some((e) => e.role === 'tool' && (e.toolState === 'error' || blocksFold(e)));
        if (wake && finished && !interrupted && replies.length > 0 && replies.every((e) => isNoopReply(e.text))) {
            const item: NoopWake = { wake: entry, count: wake.count, turn };
            const last = rows.at(-1);
            if (last?.type === 'noop-wakes' && transcriptDay(last.wakes[0].wake.createdAt) === transcriptDay(entry.createdAt)) {
                last.wakes.push(item);
            } else {
                rows.push({ type: 'noop-wakes', key: `noop-${entry.id}`, wakes: [item] });
            }
        } else {
            rows.push({ type: 'turn', key: entry.id, entries });
        }
    }
    return rows;
}
