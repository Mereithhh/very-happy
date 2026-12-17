/**
 * In-place `conversation-rewind` for Antigravity CLI (`agy`) sessions — edit,
 * delete or retry a prompt in place, matching Claude (B-528) and Codex (B-961).
 *
 * Antigravity truncates a conversation by forking before the target prompt's
 * boundary (`session/fork` + `_meta.jetbrains.air.fork.messageId`, verified
 * with `session/load`) and switching the live ACP backend to the truncated
 * conversation — or starting a fresh conversation before the first prompt.
 * Prompts that never reached Antigravity (e.g. failed pre-flight or cancelled
 * before delivery) need no restart when nothing later executed.
 *
 * Like Codex `thread/revert`, every rewind drops the target turn AND every
 * later turn (`dropsLater: true`), and records `metadata.rewind` (`state:
 * 'applied'`) before the ack so a lost RPC response still reconciles on Web.
 */

import { transcriptDropOf, type LogRecord } from '@/claude/rewindReconcile';
import { readSessionEnvelope } from '@/sessionProtocol/reader';
import { userPromptText } from '@/sessions/turnState';
import { attachmentGoneMessage, parseRewindAttachments, type RewindAttachmentRef, type RewindAttachmentResult } from '@/utils/attachmentReuse';
import type { AgyPrompts } from './agyForkPoint';
import type { AgyRewindBeforeResult } from './agyFork';

export type AgyRewindAction = 'edit' | 'delete';

export type AgyRewindResult =
    | { ok: true; action: AgyRewindAction; freshConversation: boolean; dropsLater: true }
    | { ok: false; code: 'invalid' | 'busy' | 'running' | 'no-conversation' | 'not-found' | 'ambiguous' | 'unsafe' | 'attachment-gone'; error: string; missing?: string[] };

export type AgyRewindRecord = {
    requestId: string;
    action: AgyRewindAction;
    /** Plain-string fields shared with Claude/Codex metadata.rewind; hold old/new agy session ids. */
    sourceClaudeSessionId: string;
    claudeSessionId: string;
    at: number;
    state: 'applied';
    sourceId?: string;
};

export type AgyRewindPlan =
    | { kind: 'already-before'; freshConversation: boolean; targetSourceId?: string }
    | { kind: 'rewind'; prompts: AgyPrompts; targetSourceId?: string };

export type AgyRewindDeps = {
    agentSessionId: () => string | null;
    isInherited: () => boolean;
    isBusy: () => boolean;
    stopTurn: () => Promise<void>;
    waitIdle: (ms: number) => Promise<boolean>;
    readLog: () => Promise<LogRecord[]>;
    prepareRewind: (prompts: AgyPrompts) => Promise<AgyRewindBeforeResult>;
    /** Switch the live ACP backend to `nextId` (`null` = start a brand-new conversation) and return the active agySessionId. */
    switchConversation: (nextId: string | null) => Promise<string>;
    record: (record: AgyRewindRecord) => Promise<void>;
    holdPrompts: () => () => void;
    ensureAttachments?: (refs: readonly RewindAttachmentRef[]) => Promise<RewindAttachmentResult>;
    now?: () => number;
};

const REQUEST_ID = /^[A-Za-z0-9_-]{1,100}$/;
const STOP_WAIT_MS = 8_000;
const LOG_WINDOW = 500;

export class AgyRewindError extends Error {
    constructor(public readonly code: Exclude<AgyRewindResult, { ok: true }>['code'], message: string) {
        super(message);
        this.name = 'AgyRewindError';
    }
}

function normalize(text: string): string {
    return text.replace(/\s+/g, ' ').trim();
}

/**
 * Pure: derive the Antigravity rewind plan from the decrypted server log tail.
 * Filters out previously dropped `transcript-drop` ranges and handles
 * `queue-cancel` (unexecuted / failed-preflight) prompts safely.
 */
export function planAgyRewindFromLog(
    records: readonly LogRecord[],
    target: { sourceId?: string; text?: string },
    inherited: boolean,
): AgyRewindPlan {
    const ordered = [...records].sort((a, b) => a.seq - b.seq);
    const drops: Array<{ seq: number; fromSeq: number; toSeq?: number }> = [];
    const cancelledLocalIds = new Set<string>();
    for (const record of ordered) {
        const drop = transcriptDropOf(record.body);
        if (drop) drops.push({ seq: record.seq, fromSeq: drop.fromSeq, toSeq: drop.toSeq });
        const ev = readSessionEnvelope(record.body)?.ev;
        if (ev?.t === 'queue-cancel' && Array.isArray(ev.targetLocalKeys)) {
            for (const id of ev.targetLocalKeys) cancelledLocalIds.add(id);
        }
    }
    const isHidden = (seq: number) => drops.some((drop) => seq >= drop.fromSeq && seq < (drop.toSeq ?? drop.seq));

    type VisiblePrompt = { seq: number; localId: string | null; text: string; cancelled: boolean };
    const visiblePrompts: VisiblePrompt[] = [];
    for (const record of ordered) {
        if (isHidden(record.seq)) continue;
        const text = userPromptText(record.body);
        if (!text?.trim()) continue;
        visiblePrompts.push({
            seq: record.seq,
            localId: record.localId,
            text: text.trim(),
            cancelled: Boolean(record.localId && cancelledLocalIds.has(record.localId)),
        });
    }

    let chosen: VisiblePrompt | null = null;
    if (target.sourceId) {
        chosen = visiblePrompts.find((prompt) => prompt.localId === target.sourceId) ?? null;
    }
    if (!chosen && target.text) {
        const wanted = normalize(target.text);
        if (wanted) {
            const matches = visiblePrompts.filter((prompt) => normalize(prompt.text) === wanted);
            if (matches.length > 1) {
                throw new AgyRewindError('ambiguous', 'Multiple matching messages found in this conversation.');
            }
            chosen = matches[0] ?? null;
        }
    }
    if (!chosen) {
        throw new AgyRewindError('not-found', 'Could not locate that message in this conversation.');
    }

    const beforeExecuted = visiblePrompts.filter((prompt) => prompt.seq < chosen!.seq && !prompt.cancelled);
    const atOrAfterExecuted = visiblePrompts.filter((prompt) => prompt.seq >= chosen!.seq && !prompt.cancelled);
    const targetSourceId = chosen.localId ?? target.sourceId;

    if (atOrAfterExecuted.length === 0) {
        return {
            kind: 'already-before',
            freshConversation: beforeExecuted.length === 0,
            ...(targetSourceId ? { targetSourceId } : {}),
        };
    }

    const cutPrompt = atOrAfterExecuted[0];
    return {
        kind: 'rewind',
        prompts: {
            texts: [...beforeExecuted.map((prompt) => prompt.text), cutPrompt.text],
            fromStart: !inherited && ordered.length < LOG_WINDOW,
        },
        ...(targetSourceId ? { targetSourceId } : {}),
    };
}

export function createAgyConversationRewind(deps: AgyRewindDeps) {
    let inFlight = false;

    return async (raw: unknown): Promise<AgyRewindResult> => {
        if (inFlight) return { ok: false, code: 'busy', error: 'Another edit or delete is already in progress.' };
        const params = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
        const action = params.action === 'edit' || params.action === 'delete' ? params.action : null;
        const sourceId = typeof params.sourceId === 'string' && params.sourceId.trim() ? params.sourceId.trim() : undefined;
        const text = typeof params.text === 'string' ? params.text : undefined;
        const requestId = typeof params.requestId === 'string' && REQUEST_ID.test(params.requestId) ? params.requestId : undefined;
        const attachments = parseRewindAttachments(params.attachments);

        if (!action) return { ok: false, code: 'invalid', error: 'Invalid rewind action.' };
        if (!sourceId && !text?.trim()) return { ok: false, code: 'invalid', error: 'Missing message identifier.' };

        inFlight = true;
        const releasePrompts = deps.holdPrompts();
        try {
            // Check reusable attachments BEFORE rewinding anything (B-961b).
            if (attachments.length > 0 && deps.ensureAttachments) {
                const check = await deps.ensureAttachments(attachments);
                if (!check.ok) {
                    return { ok: false, code: 'attachment-gone', error: attachmentGoneMessage(check.missing), missing: check.missing };
                }
            }

            if (deps.isBusy()) {
                try {
                    await deps.stopTurn();
                } catch {
                    return { ok: false, code: 'running', error: 'Could not stop the active turn before rewinding.' };
                }
                const idle = await deps.waitIdle(STOP_WAIT_MS);
                if (!idle) {
                    return { ok: false, code: 'running', error: 'Wait for the current turn to finish before editing or deleting.' };
                }
            }

            const currentId = deps.agentSessionId();
            if (!currentId) {
                return { ok: false, code: 'no-conversation', error: 'Antigravity conversation is not ready yet.' };
            }

            const log = await deps.readLog();
            const plan = planAgyRewindFromLog(log, { sourceId, text }, deps.isInherited());

            let nextId = currentId;
            let freshConversation = false;
            if (plan.kind === 'already-before') {
                freshConversation = plan.freshConversation;
            } else {
                const outcome = await deps.prepareRewind(plan.prompts);
                if ('alreadyBefore' in outcome) {
                    freshConversation = plan.prompts.texts.length <= 1;
                } else if ('startFresh' in outcome) {
                    nextId = await deps.switchConversation(null);
                    freshConversation = true;
                } else {
                    nextId = await deps.switchConversation(outcome.newAgySessionId);
                    freshConversation = false;
                }
            }

            if (requestId) {
                await deps.record({
                    requestId,
                    action,
                    sourceClaudeSessionId: currentId,
                    claudeSessionId: nextId,
                    at: (deps.now ?? Date.now)(),
                    state: 'applied',
                    ...(plan.targetSourceId ? { sourceId: plan.targetSourceId } : {}),
                });
            }

            return { ok: true, action, freshConversation, dropsLater: true };
        } catch (error) {
            if (error instanceof AgyRewindError) {
                return { ok: false, code: error.code, error: error.message };
            }
            const message = error instanceof Error ? error.message : String(error);
            return { ok: false, code: 'unsafe', error: message || 'Could not rewind Antigravity conversation.' };
        } finally {
            releasePrompts();
            inFlight = false;
        }
    };
}

/** Persist `metadata.rewind` and wait until the versioned update lands before returning the RPC ack. */
export async function persistAgyRewindRecord(
    client: {
        updateMetadata: (updater: (metadata: any) => any) => void;
        getMetadata: () => { rewind?: unknown } | null;
    },
    record: AgyRewindRecord,
    opts: { timeoutMs?: number; pollMs?: number } = {},
): Promise<void> {
    client.updateMetadata((metadata) => ({ ...metadata, rewind: record }));
    const deadline = Date.now() + (opts.timeoutMs ?? 8_000);
    while (Date.now() < deadline) {
        const current = client.getMetadata()?.rewind as { requestId?: unknown } | null | undefined;
        if (current?.requestId === record.requestId) return;
        await new Promise((resolve) => setTimeout(resolve, opts.pollMs ?? 100));
    }
}
