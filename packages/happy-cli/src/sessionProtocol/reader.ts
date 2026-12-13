/**
 * B-1046: Canonical Session Protocol record reader.
 *
 * Single source of truth for normalizing decrypted `/v3/sessions/:id/messages`
 * records across ALL wire shapes produced by Claude, Codex, ACP/Pi/Gemini/Agy/DSH,
 * legacy runners, and web tombstones:
 *  - Unwrapped session envelope: `{ role: 'session', content: { role, ev, subagent } }`
 *  - Wrapped session envelope (written by web tombstones): `{ role: 'session', content: { type: 'session', data: { role, ev, subagent } } }`
 *  - Legacy ACP agent records: `{ role: 'agent', content: { type: 'acp', data: ... } }`
 *  - Legacy Codex agent records: `{ role: 'agent', content: { type: 'codex', data: ... } }`
 *  - Legacy Claude output records: `{ role: 'agent', content: { type: 'output', data: ... } }`
 *  - Plain user prompts: `{ role: 'user', content: { type: 'text', text: ... } }`
 */

export interface NormalizedSessionEnvelope {
    role?: string;
    subagent?: string;
    turn?: string;
    ev: Record<string, any>;
}

function asRecord(value: unknown): Record<string, any> | null {
    return value && typeof value === 'object' ? (value as Record<string, any>) : null;
}

/**
 * Extract the canonical session envelope from either unwrapped (`content.ev`)
 * or wrapped (`content.type === 'session' && content.data.ev`) shapes.
 */
export function readSessionEnvelope(body: unknown): NormalizedSessionEnvelope | null {
    const b = asRecord(body);
    if (!b || b.role !== 'session') return null;
    const content = asRecord(b.content);
    if (!content) return null;

    // Unwrapped CLI shape: { role: 'session', content: { role, subagent?, ev: { t, ... } } }
    const directEv = asRecord(content.ev);
    if (directEv && typeof directEv.t === 'string') {
        return {
            role: typeof content.role === 'string' ? content.role : undefined,
            ...(typeof content.turn === 'string' ? { turn: content.turn } : {}),
            subagent: typeof content.subagent === 'string' ? content.subagent : undefined,
            ev: directEv,
        };
    }

    // Wrapped web shape: { role: 'session', content: { type: 'session', data: { role, subagent?, ev: { t, ... } } } }
    if (content.type === 'session') {
        const inner = asRecord(content.data);
        const innerEv = asRecord(inner?.ev);
        if (inner && innerEv && typeof innerEv.t === 'string') {
            return {
                role: typeof inner.role === 'string' ? inner.role : undefined,
                ...(typeof inner.turn === 'string' ? { turn: inner.turn } : {}),
                subagent: typeof inner.subagent === 'string' ? inner.subagent : undefined,
                ev: innerEv,
            };
        }
    }
    return null;
}

/** True when the decrypted record is a plain user prompt (not an agent echo). */
export function isPlainUserPrompt(body: unknown): boolean {
    const b = asRecord(body);
    return !!b && b.role === 'user' && b.content?.type === 'text' && typeof b.content.text === 'string';
}

export type CanonicalAgentPiece =
    | { kind: 'text'; text: string; subagent?: string }
    | { kind: 'tool'; subagent?: string };

/**
 * Extract visible assistant text or a tool-call reset marker from ANY decrypted
 * session record shape (session-protocol, acp, codex, legacy output).
 * Thinking blocks and subagent sidechain output can be excluded by callers.
 */
export function readAgentPiece(body: unknown, opts: { includeSubagent?: boolean } = {}): CanonicalAgentPiece | null {
    const env = readSessionEnvelope(body);
    if (env) {
        if (env.role === 'user') return null;
        if (!opts.includeSubagent && env.subagent) return null;
        if (env.ev.t === 'text' && !env.ev.thinking) {
            const text = typeof env.ev.text === 'string' ? env.ev.text : '';
            return text.trim().length > 0 ? { kind: 'text', text, ...(env.subagent ? { subagent: env.subagent } : {}) } : null;
        }
        if (env.ev.t === 'tool-call-start') {
            return { kind: 'tool', ...(env.subagent ? { subagent: env.subagent } : {}) };
        }
        return null;
    }

    const b = asRecord(body);
    if (!b || b.role !== 'agent') return null;
    const content = asRecord(b.content);
    if (!content) return null;

    if (content.type === 'acp') {
        const d = asRecord(content.data);
        if (d?.type === 'message' && typeof d.message === 'string') {
            return d.message.trim().length > 0 ? { kind: 'text', text: d.message } : null;
        }
        if (d?.type === 'tool-call') return { kind: 'tool' };
        return null;
    }

    if (content.type === 'codex') {
        const d = asRecord(content.data);
        if (d?.type === 'message' && typeof d.message === 'string') {
            return d.message.trim().length > 0 ? { kind: 'text', text: d.message } : null;
        }
        if (d?.type === 'tool-call') return { kind: 'tool' };
        return null;
    }

    if (content.type === 'output') {
        const d = asRecord(content.data);
        if (d?.type === 'assistant' && d.message?.content) {
            const blocks = Array.isArray(d.message.content) ? d.message.content : [];
            const texts = blocks
                .filter((blk: any) => blk?.type === 'text' && typeof blk.text === 'string')
                .map((blk: any) => blk.text as string);
            const joined = texts.join('\n').trim();
            if (joined) return { kind: 'text', text: joined };
            if (blocks.some((blk: any) => blk?.type === 'tool_use')) return { kind: 'tool' };
        }
    }
    return null;
}

/**
 * Extract the visible assistant text of a single decrypted record (ignoring tool
 * markers, thinking blocks, and subagent sidechains).
 */
export function extractVisibleAssistantText(body: unknown): string | null {
    const piece = readAgentPiece(body, { includeSubagent: false });
    return piece && piece.kind === 'text' ? piece.text.trim() : null;
}
