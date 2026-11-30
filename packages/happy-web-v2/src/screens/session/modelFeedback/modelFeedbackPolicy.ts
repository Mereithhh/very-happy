/** B-980 pure rules for the model-answer feedback buttons (no React, no stores). */
import type { Session } from '@/sync/storageTypes';
import type { AgentTextMessage } from '@/sync/typesMessage';
import { readSessionAgentProfile } from '@/sync/agentProfiles';

export type ModelFeedbackRating = 'up' | 'down';
export type ModelFeedbackConfigView = { modelFeedback?: { enabled: boolean; scope: 'tagged' | 'all' } | null } | null;

/** Pure: whether this answer gets the buttons. */
export function showsModelFeedback(config: ModelFeedbackConfigView, message: Pick<AgentTextMessage, 'turnId' | 'modelRequestIds' | 'isTurnAnswer'>): boolean {
    const fb = config?.modelFeedback;
    if (!fb?.enabled || !message.turnId || !message.isTurnAnswer) return false;
    return fb.scope === 'all' || (message.modelRequestIds?.length ?? 0) > 0;
}

/** Pure: the submit body for a rating (ids the gateway joins on + what the session ran). */
export function modelFeedbackBody(session: Session | null | undefined, message: AgentTextMessage, sessionId: string, rating: ModelFeedbackRating, comment?: string) {
    const profile = readSessionAgentProfile(session?.metadata?.agentProfile);
    const flavor = session?.metadata?.flavor;
    const codex = flavor === 'codex' || (!flavor && (profile?.kind.startsWith('codex-') || session?.metadata?.codexThreadId));
    const fallbackModel = codex ? null : profile?.model ?? session?.metadata?.currentModelCode;
    return {
        sessionId,
        turnId: message.turnId!,
        rating,
        ...(comment?.trim() ? { comment: comment.trim() } : {}),
        requestIds: message.modelRequestIds ?? [],
        model: message.meta?.model ?? fallbackModel ?? null,
        reportedModel: message.meta?.reportedModel ?? null,
        agent: flavor ?? null,
        accountProfile: profile ? { id: profile.id, label: profile.label, kind: profile.kind } : null,
        messageSeq: message.seq ?? null,
        answeredAt: message.createdAt,
    };
}


/** C-143: why this session's answers carry no 👍/👎 (wrapper's `metadata.modelTagging`). */
export type ModelFeedbackOffReason = 'no-upstream' | 'host-not-listed' | 'account-unavailable' | 'config-unavailable' | 'start-failed' | 'untagged';
const OFF_REASONS = new Set<ModelFeedbackOffReason>(['no-upstream', 'host-not-listed', 'account-unavailable', 'config-unavailable', 'start-failed']);

/**
 * Pure: the one-line "no feedback buttons here" reason for the session info, or null.
 * Only under `scope=tagged`. An explicit `untagged:<reason>` from the wrapper always
 * shows; an older wrapper (no field) shows only once the loaded answers prove it —
 * at least one turn answered and none tagged — so a tagged older session never gets it.
 */
export function modelFeedbackOffReason(
    config: ModelFeedbackConfigView,
    modelTagging: unknown,
    answers: { turns: number; tagged: number },
): ModelFeedbackOffReason | null {
    const fb = config?.modelFeedback;
    if (!fb?.enabled || fb.scope !== 'tagged' || answers.tagged > 0) return null;
    if (modelTagging === 'tagged') return null;
    if (typeof modelTagging === 'string' && modelTagging.startsWith('untagged:')) {
        const reason = modelTagging.slice('untagged:'.length) as ModelFeedbackOffReason;
        return OFF_REASONS.has(reason) ? reason : 'untagged';
    }
    return answers.turns > 0 ? 'untagged' : null;
}

/** Pure: final answers (turn ids) loaded for the session, and how many of them were tagged. */
export function countTaggedAnswers(messages: readonly { kind: string; turnId?: string; modelRequestIds?: string[] }[]): { turns: number; tagged: number } {
    let turns = 0;
    let tagged = 0;
    for (const m of messages) {
        if (m.kind !== 'agent-text' || !m.turnId) continue;
        turns++;
        if ((m.modelRequestIds?.length ?? 0) > 0) tagged++;
    }
    return { turns, tagged };
}
