import {
    AGENT_ARTIFACT_ERROR_STATUS,
    type AgentArtifactErrorCode,
} from '@slopus/happy-wire';
import { isAccountResourceLimitError } from '@/app/api/resourceLimits';

/** A v2 failure with its wire code (`AGENT_ARTIFACT_ERRORS`); the route sends `{ error: code, ...details }`. */
export class AgentArtifactError extends Error {
    readonly status: number;

    constructor(
        readonly code: AgentArtifactErrorCode,
        readonly details?: { currentVersion?: number; currentHeaderVersion?: number },
    ) {
        super(code);
        this.name = 'AgentArtifactError';
        this.status = AGENT_ARTIFACT_ERROR_STATUS[code];
    }
}

/** Status and body for a thrown v2 / quota error; null = not ours (rethrow). */
export function agentArtifactErrorReply(error: unknown): { status: number; body: Record<string, unknown> } | null {
    if (error instanceof AgentArtifactError) {
        return { status: error.status, body: { error: error.code, ...(error.details ?? {}) } };
    }
    // `agent_artifact_{bytes,count,rate}_quota_exceeded` — the wire codes are exactly AccountResourceLimitError's.
    if (isAccountResourceLimitError(error)) {
        return { status: error.statusCode, body: { error: error.code } };
    }
    return null;
}
