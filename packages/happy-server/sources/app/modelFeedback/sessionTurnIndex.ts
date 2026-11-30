/**
 * C-143 R4: a session's turn index — every turn's `turnId → modelRequestIds[]`
 * — read from its decrypted message log, so an admin can pull the whole
 * session's model calls from the gateway, not only the rated turn's.
 *
 * Pure; unit-tested. Reads only the session-protocol turn markers that the
 * claude / codex / ACP producers write (`happy-wire` sessionProtocol.ts):
 *   { role: 'session', content: { id, time, role, turn?, subagent?, ev: { t: 'turn-start' | 'turn-end', … } } }
 * (and the older wrapped `content: { type: 'session', data: <envelope> }`,
 * which the Web accepts too — typesRaw `preprocessMessageContent`).
 * Message text, tool calls and the turn-end `error` string are never read
 * out: the index carries ids, seqs, times, status and usage numbers only.
 * Sub-agent envelopes share the parent's turn id and are ignored.
 */

export interface TurnLogEntry {
    seq: number;
    /** Server receive time (epoch ms); fallback when the envelope has no `time`. */
    createdAt: number;
    /** Decrypted message body, or null when it could not be decrypted. */
    body: unknown;
}

export interface SessionTurnUsage {
    input_tokens: number;
    output_tokens: number;
    cache_creation_input_tokens?: number;
    cache_read_input_tokens?: number;
}

export interface SessionTurn {
    turnId: string;
    /** seq of the turn's `turn-start` (null: the producer sent none, or it fell outside the log). */
    startSeq: number | null;
    /** seq of the turn's `turn-end`. */
    endSeq: number;
    status: string;
    /** The turn's tagged model request ids, in order (empty when the gateway is not tagged). */
    requestIds: string[];
    startedAt: string | null;
    endedAt: string;
    durationMs?: number;
    costUsd?: number;
    numTurns?: number;
    usage?: SessionTurnUsage;
}

type Envelope = { time: number | null; turn: string; ev: Record<string, unknown> };

function envelopeOf(body: unknown): Envelope | null {
    if (!body || typeof body !== 'object') return null;
    const record = body as Record<string, unknown>;
    if (record.role !== 'session' || !record.content || typeof record.content !== 'object') return null;
    let env = record.content as Record<string, unknown>;
    if (env.type === 'session' && env.data && typeof env.data === 'object') env = env.data as Record<string, unknown>;
    if (env.role !== 'agent' || typeof env.turn !== 'string' || !env.turn) return null;
    if (env.subagent !== undefined && env.subagent !== null) return null;
    if (!env.ev || typeof env.ev !== 'object') return null;
    return { time: typeof env.time === 'number' && Number.isFinite(env.time) ? env.time : null, turn: env.turn, ev: env.ev as Record<string, unknown> };
}

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

function usageOf(v: unknown): SessionTurnUsage | undefined {
    if (!v || typeof v !== 'object') return undefined;
    const u = v as Record<string, unknown>;
    const input = num(u.input_tokens);
    const output = num(u.output_tokens);
    if (input === undefined || output === undefined) return undefined;
    const creation = num(u.cache_creation_input_tokens);
    const read = num(u.cache_read_input_tokens);
    return {
        input_tokens: input, output_tokens: output,
        ...(creation !== undefined ? { cache_creation_input_tokens: creation } : {}),
        ...(read !== undefined ? { cache_read_input_tokens: read } : {}),
    };
}

const iso = (ms: number) => new Date(ms).toISOString();

/**
 * Incremental builder: feed entries in ascending seq (one DB batch at a time),
 * then read `turns()`. Turns are ordered by their `turn-end`. A turn closed
 * twice (e.g. a dangling-turn close followed by the real one) keeps one entry:
 * the later end wins for status/times, request ids are merged in order.
 */
export class SessionTurnIndex {
    private readonly starts = new Map<string, { seq: number; at: number }>();
    private readonly ended = new Map<string, SessionTurn>();
    constructor(private readonly maxTurns = Number.POSITIVE_INFINITY) {}

    /** True once `maxTurns` turns are indexed; the caller stops reading. */
    get full(): boolean { return this.ended.size >= this.maxTurns; }

    add(entry: TurnLogEntry): void {
        const env = envelopeOf(entry.body);
        if (!env) return;
        const at = env.time ?? entry.createdAt;
        if (env.ev.t === 'turn-start') {
            if (!this.starts.has(env.turn)) this.starts.set(env.turn, { seq: entry.seq, at });
            return;
        }
        if (env.ev.t !== 'turn-end') return;
        const ev = env.ev;
        const ids = Array.isArray(ev.modelRequestIds) ? ev.modelRequestIds.filter((s): s is string => typeof s === 'string' && s.length > 0) : [];
        const previous = this.ended.get(env.turn);
        if (!previous && this.full) return;
        const start = this.starts.get(env.turn);
        const durationMs = num(ev.durationMs);
        const costUsd = num(ev.costUsd);
        const numTurns = num(ev.numTurns);
        const usage = usageOf(ev.usage);
        const turn: SessionTurn = {
            turnId: env.turn,
            startSeq: start?.seq ?? null,
            endSeq: entry.seq,
            status: typeof ev.status === 'string' ? ev.status : 'unknown',
            requestIds: previous ? [...new Set([...previous.requestIds, ...ids])] : [...new Set(ids)],
            startedAt: start ? iso(start.at) : null,
            endedAt: iso(at),
            ...(durationMs !== undefined ? { durationMs } : previous?.durationMs !== undefined ? { durationMs: previous.durationMs } : {}),
            ...(costUsd !== undefined ? { costUsd } : previous?.costUsd !== undefined ? { costUsd: previous.costUsd } : {}),
            ...(numTurns !== undefined ? { numTurns } : previous?.numTurns !== undefined ? { numTurns: previous.numTurns } : {}),
            ...(usage ? { usage } : previous?.usage ? { usage: previous.usage } : {}),
        };
        this.ended.set(env.turn, turn);
    }

    turns(): SessionTurn[] {
        return [...this.ended.values()].sort((a, b) => a.endSeq - b.endSeq);
    }
}

/** Pure: whole log → ordered turns. */
export function extractSessionTurns(entries: Iterable<TurnLogEntry>, maxTurns?: number): SessionTurn[] {
    const index = new SessionTurnIndex(maxTurns);
    for (const entry of entries) {
        index.add(entry);
        if (index.full) break;
    }
    return index.turns();
}
