import type { Message, UserTextMessage } from '@/sync/typesMessage';
import { parseCompactCommand } from './compactCommand';
import { parseLocalCommandMessage, parseTaskNotification } from './harness';

/** Brief grace window so normal fast turns never flash a waiting row. */
export const PROMPT_WAITING_DELAY_MS = 1_500;
/** After this long with no turn start, surface an explicit slow-response hint + recovery action. */
export const RESPONSE_SLOW_THRESHOLD_MS = 10_000;
/** Never show a live waiting spinner on old abandoned transcripts. */
export const PENDING_RESPONSE_MAX_AGE_MS = 10 * 60_000;

export type PendingResponseKind = 'compact' | 'prompt';
export type PendingResponsePhase = 'waiting' | 'slow';

export interface PendingResponseCandidate {
    kind: PendingResponseKind;
    messageId: string;
    startedAt: number;
    unansweredCount: number;
}

export interface PendingResponseView extends PendingResponseCandidate {
    phase: PendingResponsePhase;
    elapsedSeconds: number;
    backgroundTasks: number;
}

/**
 * Find the trailing unanswered user prompt(s) on a session whose agent is not
 * currently live. Consecutive unanswered user bubbles (e.g. `/compact` followed
 * by a poke message) keep the earliest timestamp so poking does not reset the
 * slow-response timer, and stay classified as `'compact'` if any of them is
 * `/compact`.
 */
export function findPendingResponseCandidate(
    chronological: readonly Message[],
    opts: {
        sessionOnline: boolean;
        sessionArchived: boolean;
        sessionLive: boolean;
        hasLiveDraft: boolean;
        hasPendingPermission: boolean;
    },
): PendingResponseCandidate | null {
    if (!opts.sessionOnline || opts.sessionArchived || opts.sessionLive || opts.hasLiveDraft || opts.hasPendingPermission) {
        return null;
    }
    if (chronological.length === 0) return null;

    let earliest: UserTextMessage | null = null;
    let hasCompact = false;
    let unansweredCount = 0;

    for (let i = chronological.length - 1; i >= 0; i -= 1) {
        const message = chronological[i];
        if (message.kind !== 'user-text') break;
        if (message.sendState === 'sending' || message.sendState === 'failed') {
            if (unansweredCount === 0) return null;
            break;
        }
        if (message.inputState === 'canceled' || message.inputState === 'queued') {
            if (unansweredCount === 0) return null;
            break;
        }
        const raw = message.displayText ?? message.text;
        if (parseTaskNotification(raw) !== null) break;
        if (parseLocalCommandMessage(raw).kind !== 'text') break;
        if (parseCompactCommand(raw) !== null) hasCompact = true;
        earliest = message;
        unansweredCount += 1;
    }

    if (!earliest) return null;
    return {
        kind: hasCompact ? 'compact' : 'prompt',
        messageId: earliest.id,
        startedAt: earliest.createdAt,
        unansweredCount,
    };
}

/**
 * Derive what (if anything) to render right below the transcript while waiting
 * for the wrapper to pick up a freshly delivered prompt or `/compact`.
 *
 * - `/compact` shows immediately (0 ms) so manual compaction never feels dead.
 * - Normal prompts wait `PROMPT_WAITING_DELAY_MS` so fast turns never flicker.
 * - After `RESPONSE_SLOW_THRESHOLD_MS` it escalates to `slow`, surfacing active
 *   background tasks and a one-click session restart action.
 */
export function derivePendingResponse(
    candidate: PendingResponseCandidate | null,
    opts: { now: number; backgroundTasks: number },
): PendingResponseView | null {
    if (!candidate) return null;
    const ageMs = Math.max(0, opts.now - candidate.startedAt);
    if (ageMs >= PENDING_RESPONSE_MAX_AGE_MS) return null;
    if (candidate.kind === 'prompt' && ageMs < PROMPT_WAITING_DELAY_MS) return null;
    return {
        ...candidate,
        phase: ageMs >= RESPONSE_SLOW_THRESHOLD_MS ? 'slow' : 'waiting',
        elapsedSeconds: Math.floor(ageMs / 1000),
        backgroundTasks: Math.max(0, opts.backgroundTasks),
    };
}
