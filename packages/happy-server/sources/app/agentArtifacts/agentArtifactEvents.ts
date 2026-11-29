/**
 * B-994 Artifacts v2 socket updates (specs/2026-11-artifacts-v2.md「socket 事件」).
 * Persistent `update` events with the account update seq; the v1
 * `new-artifact` / `update-artifact` / `delete-artifact` builders in
 * eventRouter.ts are not used (and not touched).
 */
import type { AgentArtifactShareLinkView, AgentArtifactSummary, AgentArtifactVersionMeta } from '@slopus/happy-wire';
import { eventRouter, type UpdatePayload } from '@/app/events/eventRouter';
import { allocateUserSeq } from '@/storage/seq';
import { randomKeyNaked } from '@/utils/randomKeyNaked';
import { log } from '@/utils/log';

export function buildAgentArtifactUpdate(artifact: AgentArtifactSummary, version: AgentArtifactVersionMeta | undefined, updateSeq: number, updateId: string): UpdatePayload {
    return { id: updateId, seq: updateSeq, body: { t: 'agent-artifact', artifact, ...(version ? { version } : {}) }, createdAt: Date.now() };
}

export function buildAgentArtifactDeleteUpdate(artifactId: string, updateSeq: number, updateId: string): UpdatePayload {
    return { id: updateId, seq: updateSeq, body: { t: 'agent-artifact-delete', artifactId }, createdAt: Date.now() };
}

export function buildAgentArtifactShareLinkUpdate(link: AgentArtifactShareLinkView, updateSeq: number, updateId: string): UpdatePayload {
    return { id: updateId, seq: updateSeq, body: { t: 'agent-artifact-share-link', link }, createdAt: Date.now() };
}

/** Allocate the account seq and send to the owner's user-scoped connections (Web), like v1 artifacts. Never fails the write. */
export async function emitAgentArtifactUpdate(accountId: string, build: (seq: number, id: string) => UpdatePayload): Promise<void> {
    try {
        const seq = await allocateUserSeq(accountId);
        eventRouter.emitUpdate({ userId: accountId, payload: build(seq, randomKeyNaked(12)), recipientFilter: { type: 'user-scoped-only' } });
    } catch (error) {
        log({ module: 'agent-artifacts', level: 'warn', accountId, error }, 'agent artifact update not emitted');
    }
}
