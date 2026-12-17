import { createHash } from 'node:crypto';
import { ATTACHMENT_PROMPT_NOTE, stripAttachmentManifest } from '@/claude/utils/attachmentContent';
import { VERY_HAPPY_DISCOVERY } from '@/skill/discovery';
import { readSessionEnvelope } from '@/sessionProtocol/reader';
import { userPromptText, type LogEntry } from '@/sessions/turnState';

export type AgyCut = { seq: number; localId?: string; nativeId: string };
export type AgyPrompts = { texts: string[]; fromStart: boolean };
export type AgyRewindPoint =
    | { kind: 'fork'; messageId: string; digest: string }
    | { kind: 'start-fresh' }
    | { kind: 'already-before' };
export const MISSING_POINT = 'No verified Antigravity fork point';

// Use the server sequence, not the browser's ephemeral render id or queue display order.
export function promptsThrough(log: LogEntry[], cut: AgyCut, inherited: boolean, following: LogEntry[] = []): AgyPrompts {
    const last = log.at(-1);
    if (!last || last.seq !== cut.seq || (cut.localId && cut.localId !== last.localId) || !userPromptText(last.body)?.trim()) {
        throw new Error(MISSING_POINT);
    }
    const dropped = new Set<string>();
    for (const entry of [...log, ...following]) {
        const ev = readSessionEnvelope(entry.body)?.ev;
        if (ev?.t === 'queue-cancel' && Array.isArray(ev.targetLocalKeys)) {
            for (const id of ev.targetLocalKeys) dropped.add(id);
        }
    }
    if (last.localId && dropped.has(last.localId)) throw new Error(MISSING_POINT);
    const texts: string[] = [];
    for (const entry of log) {
        if (!entry.body) throw new Error(MISSING_POINT);
        const text = userPromptText(entry.body);
        if (text && !(entry.localId && dropped.has(entry.localId))) texts.push(text.trim());
    }
    if (!texts.length || !texts.at(-1)) throw new Error(MISSING_POINT);
    return { texts, fromStart: !inherited && log.length < 500 };
}

type Event = { kind: 'user' | 'agent' | 'tool'; text: string; id?: string };
type Update = { sessionUpdate?: string; messageId?: string; content?: { type?: string; text?: string }; toolCallId?: string };

// Strip only known wrapper decorations, never a generic newline prefix.
// A queue batch is one native prompt, so cutting inside it is unsafe.
function undecorate(native: string): string {
    let text = native.trim();
    if (text.endsWith(ATTACHMENT_PROMPT_NOTE)) text = stripAttachmentManifest(text);
    if (text.endsWith('\n\n' + VERY_HAPPY_DISCOVERY)) text = text.slice(0, -VERY_HAPPY_DISCOVERY.length).trim();
    return text.replace(/^<veryhappy-global-context>[\s\S]*?<\/veryhappy-global-context>\n/, '')
        .replace(/^\[Global context updated;[^\n]*\]\n/, '')
        .replace(/^\[Very Happy project "[^\n]*\][\s\S]*?\n---\n[^\n]*\n---\n/, '')
        .replace(/^\[Project "[^\n]* since your last turn: [^\n]*\]\n/, '').trim();
}

function aligned(prompts: { text: string; plain: string }[], end: number, source: AgyPrompts): boolean {
    const { texts, fromStart } = source;
    let i = texts.length - 1;
    for (let j = end; j >= 0; j--) {
        const { text, plain } = prompts[j];
        let batch = texts[i--];
        if (j !== end) {
            while (i >= 0 && batch.length < plain.length && plain.endsWith('\n' + batch)) {
                batch = texts[i--] + '\n' + batch;
            }
        }
        if (text !== batch && plain !== batch) return false;
        if (i < 0) return !fromStart || j === 0;
    }
    return false;
}

/** Compare the ordered visible replay without sending transcript contents to the Web. */
export class AgyReplay {
    private events: Event[] = [];

    add(update: Update): void {
        const type = update.sessionUpdate;
        if (type === 'tool_call') {
            this.events.push({ kind: 'tool', text: update.toolCallId ?? '' });
            return;
        }
        if (type !== 'user_message_chunk' && type !== 'agent_message_chunk') return;
        const kind = type === 'user_message_chunk' ? 'user' : 'agent';
        const id = update.messageId;
        const text = update.content?.text ?? '';
        const previous = this.events.at(-1);
        if (kind === 'agent' && id && previous?.kind === kind && previous.id === id) previous.text += text;
        else this.events.push({ kind, text, id });
    }

    digest(end = this.events.length): string {
        return createHash('sha256').update(JSON.stringify(this.events.slice(0, end))).digest('hex');
    }

    point({ texts, fromStart }: AgyPrompts): { messageId: string; digest: string } | null {
        const prompts = this.events.flatMap((e, i) => e.kind === 'user' ? [{ text: e.text.trim(), plain: undecorate(e.text), i }] : []);
        const indexes = prompts.flatMap((p, i) => aligned(prompts, i, { texts, fromStart }) ? [p.i] : []);
        if (indexes.length !== 1) throw new Error(MISSING_POINT);
        const end = indexes[0];
        if (end === 0 && !fromStart) throw new Error(MISSING_POINT);
        if (end === 0) return null; // Before the very first native prompt.
        const answer = this.events[end - 1];
        if (answer.kind !== 'agent' || !answer.id?.trim() || !answer.text.trim()) throw new Error(MISSING_POINT);
        return { messageId: answer.id, digest: this.digest(end) };
    }

    /**
     * Resolve an in-place rewind boundary before the last entry in `texts`:
     * - `'fork'`: truncate via `session/fork` at `messageId`;
     * - `'start-fresh'`: target is the very first native prompt;
     * - `'already-before'`: target never reached Antigravity, and the entire
     *   native history already matches the prefix strictly before target.
     */
    rewindPoint({ texts, fromStart }: AgyPrompts): AgyRewindPoint {
        const prompts = this.events.flatMap((e, i) => e.kind === 'user' ? [{ text: e.text.trim(), plain: undecorate(e.text), i }] : []);
        const indexes = prompts.flatMap((p, i) => aligned(prompts, i, { texts, fromStart }) ? [p.i] : []);
        if (indexes.length === 1) {
            const end = indexes[0];
            if (end === 0 && !fromStart) throw new Error(MISSING_POINT);
            if (end === 0) return { kind: 'start-fresh' };
            const answer = this.events[end - 1];
            if (answer.kind !== 'agent' || !answer.id?.trim() || !answer.text.trim()) throw new Error(MISSING_POINT);
            return { kind: 'fork', messageId: answer.id, digest: this.digest(end) };
        }
        if (indexes.length > 1) throw new Error(MISSING_POINT);
        const prefix = texts.slice(0, -1);
        if (prefix.length === 0) {
            if (fromStart && prompts.length === 0) return { kind: 'already-before' };
            throw new Error(MISSING_POINT);
        }
        if (prompts.length > 0 && aligned(prompts, prompts.length - 1, { texts: prefix, fromStart })) {
            return { kind: 'already-before' };
        }
        throw new Error(MISSING_POINT);
    }
}
