/**
 * B-994 Artifacts v2 — REST client for `/v2/artifacts*` (spec 接口契约).
 * Every call returns parsed data or throws AgentArtifactApiError with the
 * server's stable code. v1 (`apiArtifacts.ts`) is guarded and not used here.
 */
import { z } from 'zod';
import {
    AgentArtifactListResponseSchema,
    AgentArtifactShareLinkCreateResponseSchema,
    AgentArtifactShareLinkListResponseSchema,
    AgentArtifactSummarySchema,
    AgentArtifactVersionListResponseSchema,
    AgentArtifactVersionSchema,
    type AgentArtifactHeaderUpdateRequest,
    type AgentArtifactListResponse,
    type AgentArtifactShareLinkCreateRequest,
    type AgentArtifactShareLinkCreateResponse,
    type AgentArtifactShareLinkView,
    type AgentArtifactSummary,
    type AgentArtifactVersion,
    type AgentArtifactVersionMeta,
} from '@slopus/happy-wire';
import { notifyOwnerLoginRequired } from '@/auth/ownerLoginRequired';
import { apiSocket } from './apiSocket';

export class AgentArtifactApiError extends Error {
    constructor(readonly code: string, readonly status: number, readonly body: Record<string, unknown> = {}) {
        super(code);
    }
}

/** `/v2/artifacts` itself answering 404 = this server predates Artifacts v2. */
export function isAgentArtifactsUnsupported(error: unknown): boolean {
    return error instanceof AgentArtifactApiError && error.status === 404 && !error.code.startsWith('agent_artifact_');
}

async function call<T>(path: string, schema: z.ZodType<T>, init?: RequestInit): Promise<T> {
    const response = await apiSocket.request(path, init);
    if (!response.ok) {
        let code = `http_${response.status}`;
        let body: Record<string, unknown> = {};
        try {
            body = await response.json() as Record<string, unknown>;
            if (typeof body.error === 'string') code = body.error;
            notifyOwnerLoginRequired(response.status, body.error);
        } catch { /* non-JSON error body */ }
        throw new AgentArtifactApiError(code, response.status, body);
    }
    return schema.parse(await response.json());
}

const json = (body: unknown, method = 'POST'): RequestInit => ({
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
});
const enc = encodeURIComponent;
const Ok = z.object({ ok: z.literal(true) });

export function listAgentArtifacts(query: { sessionId?: string; limit?: number; cursor?: string } = {}): Promise<AgentArtifactListResponse> {
    const params = new URLSearchParams();
    if (query.sessionId) params.set('sessionId', query.sessionId);
    if (query.limit) params.set('limit', String(query.limit));
    if (query.cursor) params.set('cursor', query.cursor);
    const qs = params.toString();
    return call(`/v2/artifacts${qs ? `?${qs}` : ''}`, AgentArtifactListResponseSchema);
}

export function getAgentArtifact(id: string): Promise<AgentArtifactSummary> {
    return call(`/v2/artifacts/${enc(id)}`, AgentArtifactSummarySchema);
}

export function patchAgentArtifactHeader(id: string, body: AgentArtifactHeaderUpdateRequest): Promise<AgentArtifactSummary> {
    return call(`/v2/artifacts/${enc(id)}`, AgentArtifactSummarySchema, json(body, 'PATCH'));
}

export function deleteAgentArtifact(id: string): Promise<void> {
    return call(`/v2/artifacts/${enc(id)}`, Ok, { method: 'DELETE' }).then(() => undefined);
}

export function listAgentArtifactVersions(id: string): Promise<AgentArtifactVersionMeta[]> {
    return call(`/v2/artifacts/${enc(id)}/versions`, AgentArtifactVersionListResponseSchema).then((r) => r.items);
}

export function getAgentArtifactVersion(id: string, version: number): Promise<AgentArtifactVersion> {
    return call(`/v2/artifacts/${enc(id)}/versions/${version}`, AgentArtifactVersionSchema);
}

export function createAgentArtifactShareLink(id: string, body: AgentArtifactShareLinkCreateRequest): Promise<AgentArtifactShareLinkCreateResponse> {
    return call(`/v2/artifacts/${enc(id)}/share-links`, AgentArtifactShareLinkCreateResponseSchema, json(body));
}

export function listAgentArtifactShareLinks(id: string): Promise<AgentArtifactShareLinkView[]> {
    return call(`/v2/artifacts/${enc(id)}/share-links`, AgentArtifactShareLinkListResponseSchema).then((r) => r.items);
}

export function revokeAgentArtifactShareLink(id: string, linkId: string): Promise<void> {
    return call(`/v2/artifacts/${enc(id)}/share-links/${enc(linkId)}`, Ok, { method: 'DELETE' }).then(() => undefined);
}

export function listAllAgentArtifactShareLinks(): Promise<AgentArtifactShareLinkView[]> {
    return call('/v2/artifact-share-links', AgentArtifactShareLinkListResponseSchema).then((r) => r.items);
}
