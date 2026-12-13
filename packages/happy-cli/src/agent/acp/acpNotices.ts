/**
 * B-629: pi-acp (0.0.33, dist/index.js) has no ACP frame for pi's own provider retries,
 * automatic compaction, unsupported extension dialogs or `notify` calls — it sends each as an
 * `agent_message_chunk`, which our mapper would glue into the assistant's answer ("Retrying
 * (attempt 1/3…)" inside the reply). These are the exact strings it emits, recognized whole so
 * the runner can show them as service lines instead (Orca shows pi retries as an activity row,
 * src/main/pi/rpc-retry-activity.ts). A `notify` chunk carries `_meta.piAcp.notify`.
 */

export type AcpNoticeKind = 'retry' | 'retry-end' | 'compaction' | 'compaction-end' | 'unsupported' | 'notify';

export type AcpNotice = { kind: AcpNoticeKind; text: string; level?: string };

const PI_ACP_RETRY = /^Retrying(?: \(attempt \d+\/\d+, waiting \d+s\))?\.\.\.$/;
const PI_ACP_RETRY_END = 'Retry finished, resuming.';
const PI_ACP_COMPACTION = 'Context nearing limit, running automatic compaction...';
const PI_ACP_COMPACTION_END = 'Automatic compaction finished; context was summarized to continue the session.';
const PI_ACP_UNSUPPORTED = /^Pi (input|editor) UI request is not supported in ACP yet; cancelling it\.$/;

function notifyMeta(meta: unknown): { level?: string } | null {
    if (!meta || typeof meta !== 'object') return null;
    const piAcp = (meta as { piAcp?: unknown }).piAcp;
    if (!piAcp || typeof piAcp !== 'object') return null;
    const notify = (piAcp as { notify?: unknown }).notify;
    if (!notify || typeof notify !== 'object') return null;
    const level = (notify as { level?: unknown }).level;
    return { ...(typeof level === 'string' ? { level } : {}) };
}

/** The notice a pi-acp text chunk is, or null for ordinary model output. */
export function classifyPiAcpNotice(text: string, meta?: unknown): AcpNotice | null {
    const notify = notifyMeta(meta);
    if (notify) return { kind: 'notify', text: text.trim(), ...(notify.level ? { level: notify.level } : {}) };
    const trimmed = text.trim();
    if (PI_ACP_RETRY.test(trimmed)) return { kind: 'retry', text: trimmed };
    if (trimmed === PI_ACP_RETRY_END) return { kind: 'retry-end', text: trimmed };
    if (trimmed === PI_ACP_COMPACTION) return { kind: 'compaction', text: trimmed };
    if (trimmed === PI_ACP_COMPACTION_END) return { kind: 'compaction-end', text: trimmed };
    if (PI_ACP_UNSUPPORTED.test(trimmed)) return { kind: 'unsupported', text: trimmed };
    return null;
}

/** The service line the web shows for a notice, prefixed with the agent so it reads as the wrapper's. */
export function acpNoticeMessage(agentName: string, notice: AcpNotice): string {
    switch (notice.kind) {
        case 'retry':
            return `${agentName} is retrying the model request${notice.text.startsWith('Retrying (') ? ` ${notice.text.slice('Retrying '.length).replace(/\.\.\.$/, '')}` : ''}`;
        case 'retry-end':
            return `${agentName} retry finished, resuming`;
        case 'compaction':
            return `${agentName} is compacting its context (nearing the limit)`;
        case 'compaction-end':
            return `${agentName} compacted its context; the session continues on a summary`;
        case 'unsupported':
            return `${agentName}: ${notice.text}`;
        case 'notify':
            return `${agentName}${notice.level && notice.level !== 'info' ? ` ${notice.level}` : ''}: ${notice.text}`;
    }
}

/**
 * B-1060: map native `pi --mode rpc` lifecycle notices (`pi_notice` payloads
 * from PiRpcBackend) into the same AcpNotice format so retries, compaction, and
 * extension errors surface in the session instead of being dropped.
 */
export function classifyPiRpcNotice(payload: unknown): AcpNotice | null {
    if (!payload || typeof payload !== 'object') return null;
    const p = payload as Record<string, unknown>;
    const kind = typeof p.kind === 'string' ? p.kind : '';
    switch (kind) {
        case 'auto_retry_start': {
            const attempt = typeof p.attempt === 'number' ? p.attempt : null;
            const maxAttempts = typeof p.maxAttempts === 'number' ? p.maxAttempts : null;
            const detail = typeof p.errorMessage === 'string' && p.errorMessage.trim() ? `: ${p.errorMessage.trim()}` : '';
            const count = attempt !== null && maxAttempts !== null ? ` (attempt ${attempt}/${maxAttempts}${detail})` : (detail ? ` (${detail.slice(2)})` : '');
            return { kind: 'retry', text: `Retrying${count}...` };
        }
        case 'auto_retry_end': {
            if (p.success === true) return { kind: 'retry-end', text: 'Retry finished, resuming.' };
            const finalError = typeof p.finalError === 'string' && p.finalError.trim() ? p.finalError.trim() : null;
            return finalError ? { kind: 'notify', level: 'error', text: `Retry failed: ${finalError}` } : null;
        }
        case 'compaction_start':
            return { kind: 'compaction', text: typeof p.reason === 'string' ? `Compacting context (${p.reason})...` : 'Compacting context...' };
        case 'compaction_end': {
            if (p.aborted === true) return { kind: 'notify', level: 'warning', text: 'Context compaction aborted.' };
            if (typeof p.errorMessage === 'string' && p.errorMessage.trim()) {
                return { kind: 'notify', level: 'error', text: p.errorMessage.trim() };
            }
            return { kind: 'compaction-end', text: 'Compaction finished.' };
        }
        case 'extension_error': {
            const msg = typeof p.message === 'string' ? p.message.trim() : '';
            return msg ? { kind: 'notify', level: 'error', text: msg } : null;
        }
        default:
            return null;
    }
}

/** B-1060: map native `pi --mode rpc` extension `notify` UI requests to AcpNotice. */
export function classifyPiUiNotify(payload: unknown): AcpNotice | null {
    if (!payload || typeof payload !== 'object') return null;
    const p = payload as Record<string, unknown>;
    const message = typeof p.message === 'string' ? p.message.trim() : '';
    if (!message) return null;
    const level = typeof p.notifyType === 'string' && p.notifyType.trim() ? p.notifyType.trim() : undefined;
    return { kind: 'notify', text: message, ...(level ? { level } : {}) };
}
