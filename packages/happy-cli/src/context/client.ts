import type {
    ContextDocView,
    ContextDocSummaryView,
    EffectiveContextResponse,
    OrgAgentHandoffCreate,
    OrgAgentHandoffView,
    OrgDiscoverableAgentView,
    OrgRoomDispatchPhase,
    OrgRoomDispatchView,
    OrgRoomMessageView,
} from '@slopus/happy-wire';
import { configuration } from '@/configuration';
import { readCredentialsForConfiguredRelay } from '@/persistence';

/**
 * B-1034 Global Context & Org Room session REST client.
 *
 * Compatibility: an older server returns 404 Not Found for `/v1/context/*`
 * or `/v1/orgs/*`. That switches the client off for UNSUPPORTED_BACKOFF_MS
 * (10 minutes) and throws ContextUnsupportedError so wrappers/tools degrade
 * cleanly with zero user-facing errors.
 */
export const CONTEXT_UNSUPPORTED_BACKOFF_MS = 10 * 60_000;

export class ContextUnsupportedError extends Error {
    constructor() {
        super('This Very Happy server does not support global context');
    }
}

export class ContextRequestError extends Error {
    constructor(
        public status: number,
        public code: string | null,
        public details: Record<string, unknown>,
    ) {
        super(code ? `Context request failed: ${code}` : `Context request failed (HTTP ${status})`);
    }
}

const KNOWN_404_CODES = new Set([
    'context_doc_not_found',
    'org_not_found',
    'session_not_in_org_room',
    'room_not_found',
]);

type Fetch = typeof fetch;
export type ContextClientDeps = {
    serverUrl?: string;
    token?: () => Promise<string | null>;
    fetch?: Fetch;
    now?: () => number;
};

export function createContextClient(deps: ContextClientDeps = {}) {
    const now = deps.now ?? Date.now;
    const doFetch = deps.fetch ?? fetch;
    const token = deps.token ?? (async () => (await readCredentialsForConfiguredRelay())?.token ?? null);
    let disabledUntil = 0;

    async function request<T>(path: string, method: string, body?: unknown, timeoutMs = 10_000): Promise<T> {
        if (now() < disabledUntil) throw new ContextUnsupportedError();
        const bearer = await token();
        if (!bearer) throw new ContextRequestError(401, 'not_signed_in', {});
        const response = await doFetch(`${deps.serverUrl ?? configuration.serverUrl}${path}`, {
            method,
            redirect: 'error',
            headers: {
                authorization: `Bearer ${bearer}`,
                ...(body === undefined ? {} : { 'content-type': 'application/json' }),
            },
            body: body === undefined ? undefined : JSON.stringify(body),
            signal: AbortSignal.timeout(timeoutMs),
        });
        let json: any = null;
        try {
            json = await response.json();
        } catch {
            // non-JSON 404 from an older server
        }
        if (response.status === 404 && !KNOWN_404_CODES.has(String(json?.error ?? ''))) {
            disabledUntil = now() + CONTEXT_UNSUPPORTED_BACKOFF_MS;
            throw new ContextUnsupportedError();
        }
        if (!response.ok) {
            const { error, ...details } = (json && typeof json === 'object') ? json : {} as Record<string, unknown>;
            throw new ContextRequestError(response.status, typeof error === 'string' ? error : null, details);
        }
        return json as T;
    }

    const enc = (s: string) => encodeURIComponent(s);

    return {
        isDisabled: () => now() < disabledUntil,
        effective: (opts: { roomId?: string; teamId?: string; agentId?: string; delegated?: boolean } = {}, timeoutMs = 1500) => {
            const params = new URLSearchParams();
            if (opts.roomId) params.set('roomId', opts.roomId);
            if (opts.teamId) params.set('teamId', opts.teamId);
            if (opts.agentId) params.set('agentId', opts.agentId);
            if (opts.delegated) params.set('delegated', '1');
            const qs = params.toString() ? `?${params.toString()}` : '';
            return request<EffectiveContextResponse>(`/v1/context/effective${qs}`, 'GET', undefined, timeoutMs);
        },
        list: () => request<{ docs: ContextDocSummaryView[] }>('/v1/context', 'GET'),
        read: (scope: 'personal' | 'org' | 'team', scopeId: string, slug: string) => {
            const path = scope === 'personal'
                ? `/v1/context/personal/${enc(slug)}`
                : scope === 'team'
                    ? `/v1/context/teams/${enc(scopeId)}/${enc(slug)}`
                    : `/v1/context/orgs/${enc(scopeId)}/${enc(slug)}`;
            return request<{ doc: ContextDocView }>(path, 'GET');
        },
        write: (
            scope: 'personal' | 'org' | 'team',
            scopeId: string,
            slug: string,
            input: { title?: string; content: string; expectedVersion?: number; summary?: string },
        ) => {
            const path = scope === 'personal'
                ? `/v1/context/personal/${enc(slug)}`
                : scope === 'team'
                    ? `/v1/context/teams/${enc(scopeId)}/${enc(slug)}`
                    : `/v1/context/orgs/${enc(scopeId)}/${enc(slug)}`;
            return request<{ doc: ContextDocView }>(path, 'PUT', input);
        },
        postOrgRoomMessage: (sessionId: string, input: { roomId?: string; body: string; replyToMessageId?: string }) =>
            request<{ message: OrgRoomMessageView }>(`/v1/orgs/session/${enc(sessionId)}/room-post`, 'POST', input),
        postOrgRoomStatus: (sessionId: string, input: { roomId?: string; statusText: string; phase?: OrgRoomDispatchPhase }) =>
            request<{ ok: true; dispatch: OrgRoomDispatchView | null }>(`/v1/orgs/session/${enc(sessionId)}/room-status`, 'POST', input),
        discoverAgents: (opts: { orgId?: string; teamId?: string; q?: string; capability?: string } = {}) => {
            const params = new URLSearchParams();
            if (opts.orgId) params.set('orgId', opts.orgId);
            if (opts.teamId) params.set('teamId', opts.teamId);
            if (opts.q) params.set('q', opts.q);
            if (opts.capability) params.set('capability', opts.capability);
            const qs = params.toString() ? `?${params.toString()}` : '';
            return request<{ agents: OrgDiscoverableAgentView[] }>(`/v1/orgs/discover/agents${qs}`, 'GET');
        },
        createAgentHandoff: (orgId: string, input: OrgAgentHandoffCreate) =>
            request<{ handoff: OrgAgentHandoffView }>(`/v1/orgs/${enc(orgId)}/handoffs`, 'POST', input),
    };
}

export type ContextClient = ReturnType<typeof createContextClient>;

let shared: ContextClient | undefined;
export function sharedContextClient(): ContextClient {
    return shared ??= createContextClient();
}
