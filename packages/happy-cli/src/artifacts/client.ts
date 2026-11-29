/**
 * B-994c `/v2/artifacts` REST client (account token; spec「接口契约」). Only
 * the routes an agent may use: create, publish a version, read, list,
 * versions and delete (the human CLI entry). Share links are human-only on
 * the server and are not reachable from here.
 *
 * An old server has no `/v2/artifacts` (Fastify 404 without an
 * `agent_artifact_*` code) → `ArtifactsUnsupportedError`; no retry and no
 * fallback to v1 (spec 兼容矩阵).
 */
import type {
    AgentArtifactCreateRequest, AgentArtifactListResponse, AgentArtifactPublishRequest, AgentArtifactSummary,
    AgentArtifactVersion, AgentArtifactVersionListResponse, AgentArtifactWriteResponse,
} from '@slopus/happy-wire';
import { configuration } from '@/configuration';

export class ArtifactsUnsupportedError extends Error {
    constructor() { super('This Very Happy server does not support artifacts yet'); }
}

export class ArtifactRequestError extends Error {
    constructor(public status: number, public code: string | null, public details: { currentVersion?: number; currentHeaderVersion?: number }) {
        super(code ? `Artifact request failed: ${code}` : `Artifact request failed (HTTP ${status})`);
    }
}

type Fetch = typeof fetch;
export type ArtifactsClientDeps = {
    serverUrl?: string;
    token: string;
    fetch?: Fetch;
    /** Large bodies (≤ 8 MB) on slow links. */
    timeoutMs?: number;
};

const isArtifactCode = (code: unknown) => typeof code === 'string' && (code.startsWith('agent_artifact_') || code === 'owner_login_required');

export function createArtifactsClient(deps: ArtifactsClientDeps) {
    const doFetch = deps.fetch ?? fetch;
    const base = (deps.serverUrl ?? configuration.serverUrl).replace(/\/+$/, '');

    async function request<T>(path: string, method: string, body?: unknown): Promise<T> {
        let response: Response;
        try {
            response = await doFetch(`${base}${path}`, {
                method, redirect: 'error',
                headers: {
                    authorization: `Bearer ${deps.token}`,
                    'x-happy-client': `cli-artifacts/${configuration.currentCliVersion}`,
                    ...(body === undefined ? {} : { 'content-type': 'application/json' }),
                },
                body: body === undefined ? undefined : JSON.stringify(body),
                signal: AbortSignal.timeout(deps.timeoutMs ?? 120_000),
            });
        } catch (error) {
            throw new ArtifactRequestError(0, 'network_error', {});
        }
        let json: any = null;
        try { json = await response.json(); } catch { /* non-JSON (old server 404 page) */ }
        if (response.status === 404 && !isArtifactCode(json?.error)) throw new ArtifactsUnsupportedError();
        if (!response.ok) {
            const details = json && typeof json === 'object' ? json : {};
            throw new ArtifactRequestError(response.status, typeof details.error === 'string' ? details.error : null, {
                ...(typeof details.currentVersion === 'number' ? { currentVersion: details.currentVersion } : {}),
                ...(typeof details.currentHeaderVersion === 'number' ? { currentHeaderVersion: details.currentHeaderVersion } : {}),
            });
        }
        return json as T;
    }
    const id = (value: string) => encodeURIComponent(value);
    return {
        create: (input: AgentArtifactCreateRequest) => request<AgentArtifactWriteResponse>('/v2/artifacts', 'POST', input),
        publish: (artifactId: string, input: AgentArtifactPublishRequest) => request<AgentArtifactWriteResponse>(`/v2/artifacts/${id(artifactId)}/versions`, 'POST', input),
        get: (artifactId: string) => request<AgentArtifactSummary>(`/v2/artifacts/${id(artifactId)}`, 'GET'),
        version: (artifactId: string, version: number) => request<AgentArtifactVersion>(`/v2/artifacts/${id(artifactId)}/versions/${Math.floor(version)}`, 'GET'),
        versions: (artifactId: string) => request<AgentArtifactVersionListResponse>(`/v2/artifacts/${id(artifactId)}/versions`, 'GET'),
        list: (query: { sessionId?: string; limit?: number; cursor?: string }) => {
            const params = new URLSearchParams();
            if (query.sessionId) params.set('sessionId', query.sessionId);
            if (query.limit) params.set('limit', String(query.limit));
            if (query.cursor) params.set('cursor', query.cursor);
            const qs = params.toString();
            return request<AgentArtifactListResponse>(`/v2/artifacts${qs ? `?${qs}` : ''}`, 'GET');
        },
        remove: (artifactId: string) => request<{ ok: true }>(`/v2/artifacts/${id(artifactId)}`, 'DELETE'),
    };
}
export type ArtifactsClient = ReturnType<typeof createArtifactsClient>;
