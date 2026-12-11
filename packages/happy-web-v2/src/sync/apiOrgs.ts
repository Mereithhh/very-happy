import type {
    ContextDocRevisionView,
    ContextDocSummaryView,
    ContextDocView,
    EffectiveContextResponse,
    OrgAgentCreate,
    OrgAgentUpdate,
    OrgAgentView,
    OrgCreate,
    OrgInviteCreate,
    OrgInviteView,
    OrgJoin,
    OrgJoinPreviewView,
    OrgMemberUpdate,
    OrgMemberView,
    OrgRoomCreate,
    OrgRoomDetailView,
    OrgRoomDispatchView,
    OrgRoomMentionTarget,
    OrgRoomMessageReactionView,
    OrgRoomMessageView,
    OrgRoomParticipantsBatchAdd,
    OrgRoomSummaryView,
    OrgRoomUpdate,
    OrgServiceMemberAdd,
    OrgSessionShareView,
    OrgSummaryView,
} from '@slopus/happy-wire';
import { TokenStorage } from '@/auth/tokenStorage';
import { getServerUrl } from './serverConfig';
import { getHappyClientId } from './apiSocket';

export {
    bumpOrgUnreadTotal,
    computeMessageReadStatus,
    dispatchOrgRoomRealtimeEvent,
    extractActiveMentionQuery,
    getActiveOrgRoomId,
    getOrgUnreadTotal,
    insertMentionHandle,
    reduceOrgRoomEvent,
    setActiveOrgRoomId,
    setOrgUnreadTotal,
    subscribeOrgRoomEvents,
    subscribeOrgUnreadTotal,
    type MessageReadStatus,
    type OrgRoomRealtimeEvent,
} from './orgRoomHelpers';

export class OrgApiError extends Error {
    constructor(
        public readonly status: number,
        public readonly code: string,
        public readonly details: Record<string, unknown> = {},
    ) {
        super(code);
    }
}

async function authHeaders(hasBody: boolean): Promise<Record<string, string>> {
    const creds = await TokenStorage.getCredentials();
    if (!creds?.token) throw new OrgApiError(401, 'not_authenticated');
    return {
        Authorization: `Bearer ${creds.token}`,
        'X-Happy-Client': getHappyClientId(),
        ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
    };
}

async function req<T>(path: string, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' = 'GET', body?: unknown): Promise<T> {
    const headers = await authHeaders(body !== undefined);
    const res = await fetch(`${getServerUrl()}${path}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    let json: any = null;
    try { json = await res.json(); } catch { /* empty body */ }
    if (!res.ok) {
        const { error, ...details } = (json && typeof json === 'object') ? json : {};
        throw new OrgApiError(res.status, typeof error === 'string' ? error : `http_${res.status}`, details);
    }
    return json as T;
}

const enc = (s: string) => encodeURIComponent(s);
const MAX_ROOM_IMAGE_CACHE = 60;
const roomImageBlobCache = new Map<string, string>();

function contextDocPath(scope: 'personal' | 'org', scopeId: string, slug: string): string {
    return scope === 'personal'
        ? `/v1/context/personal/${enc(slug)}`
        : `/v1/context/orgs/${enc(scopeId)}/${enc(slug)}`;
}

export const apiOrgs = {
    listOrgs: () => req<{ orgs: OrgSummaryView[]; canCreateOrg?: boolean; unreadTotal?: number }>('/v1/orgs'),
    createOrg: (input: OrgCreate) => req<{ org: OrgSummaryView }>('/v1/orgs', 'POST', input),
    getOrg: (slugOrId: string) => req<{ org: OrgSummaryView }>(`/v1/orgs/${enc(slugOrId)}`),

    previewJoin: (slug: string, inviteCode?: string) => {
        const qs = inviteCode ? `?invite=${enc(inviteCode)}` : '';
        return req<OrgJoinPreviewView>(`/v1/orgs/join/${enc(slug)}${qs}`);
    },
    joinOrg: (slug: string, input: OrgJoin) => req<{ org: OrgSummaryView }>(`/v1/orgs/join/${enc(slug)}`, 'POST', input),
    sendVerificationCode: async (email: string): Promise<{ challengeId: string }> => {
        const res = await fetch(`${getServerUrl()}/v1/auth/email/code`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Happy-Client': getHappyClientId() },
            body: JSON.stringify({ email }),
        });
        let json: any = null;
        try { json = await res.json(); } catch {}
        if (!res.ok) {
            throw new OrgApiError(res.status, typeof json?.error === 'string' ? json.error : `http_${res.status}`, json ?? {});
        }
        return { challengeId: String(json.challengeId ?? json.id ?? '') };
    },

    listMembers: (orgId: string, includeInactive = false) =>
        req<{ members: OrgMemberView[] }>(`/v1/orgs/${enc(orgId)}/members${includeInactive ? '?includeInactive=1' : ''}`),
    updateMember: (orgId: string, accountId: string, input: OrgMemberUpdate) =>
        req<{ member: OrgMemberView }>(`/v1/orgs/${enc(orgId)}/members/${enc(accountId)}`, 'PATCH', input),
    addServiceMember: (orgId: string, input: OrgServiceMemberAdd) =>
        req<{ member: OrgMemberView }>(`/v1/orgs/${enc(orgId)}/members/service`, 'POST', input),
    backfillDomains: (orgId: string) =>
        req<{ added: number; skipped: number }>(`/v1/orgs/${enc(orgId)}/members/backfill-domain`, 'POST', {}),

    listInvites: (orgId: string) => req<{ invites: OrgInviteView[] }>(`/v1/orgs/${enc(orgId)}/invites`),
    createInvite: (orgId: string, input: OrgInviteCreate) =>
        req<{ invite: OrgInviteView }>(`/v1/orgs/${enc(orgId)}/invites`, 'POST', input),
    revokeInvite: (orgId: string, inviteId: string) =>
        req<{ ok: true }>(`/v1/orgs/${enc(orgId)}/invites/${enc(inviteId)}`, 'DELETE'),

    listSharedSessions: async (orgId: string): Promise<{ shares: OrgSessionShareView[] }> => {
        const res = await req<{ sessions: OrgSessionShareView[] }>(`/v1/orgs/${enc(orgId)}/sessions`);
        return { shares: res.sessions ?? [] };
    },
    shareSessionWithOrg: (orgId: string, sessionId: string, role: 'viewer' | 'driver' = 'viewer') =>
        req<{ share: OrgSessionShareView }>(`/v1/orgs/${enc(orgId)}/sessions`, 'POST', { sessionId, role }),
    revokeOrgSessionShare: (orgId: string, sessionId: string) =>
        req<{ ok: true }>(`/v1/orgs/${enc(orgId)}/sessions/${enc(sessionId)}`, 'DELETE'),
    listOrgProjects: (orgId: string) =>
        req<{ projects: Array<{ id: string; name: string; goal: string | null; ownerAccountId: string; updatedAt: number; createdAt: number }> }>(`/v1/orgs/${enc(orgId)}/projects`),

    listAgents: (orgId: string) => req<{ agents: OrgAgentView[] }>(`/v1/orgs/${enc(orgId)}/agents`),
    createAgent: (orgId: string, input: OrgAgentCreate) =>
        req<{ agent: OrgAgentView }>(`/v1/orgs/${enc(orgId)}/agents`, 'POST', input),
    updateAgent: (orgId: string, agentId: string, input: OrgAgentUpdate) =>
        req<{ agent: OrgAgentView }>(`/v1/orgs/${enc(orgId)}/agents/${enc(agentId)}`, 'PATCH', input),
    deleteAgent: (orgId: string, agentId: string) =>
        req<{ ok: true }>(`/v1/orgs/${enc(orgId)}/agents/${enc(agentId)}`, 'DELETE'),

    listRooms: (orgId: string) => req<{ rooms: OrgRoomSummaryView[] }>(`/v1/orgs/${enc(orgId)}/rooms`),
    createRoom: (orgId: string, input: OrgRoomCreate) =>
        req<{ room: OrgRoomSummaryView }>(`/v1/orgs/${enc(orgId)}/rooms`, 'POST', input),
    getRoom: (roomId: string, limit = 80) =>
        req<OrgRoomDetailView>(`/v1/orgs/rooms/${enc(roomId)}?limit=${limit}`),
    updateRoom: (roomId: string, input: OrgRoomUpdate) =>
        req<{ room: { id: string; name: string; description: string | null } }>(`/v1/orgs/rooms/${enc(roomId)}`, 'PATCH', input),
    markRoomRead: (roomId: string, seq?: number) =>
        req<{ ok: true; lastReadSeq: number }>(`/v1/orgs/rooms/${enc(roomId)}/read`, 'POST', seq !== undefined ? { seq } : {}),
    postRoomMessage: (
        roomId: string,
        body: string,
        replyToMessageId?: string,
        mentionTargets?: OrgRoomMentionTarget[],
    ) =>
        req<{ message: OrgRoomMessageView; dispatches: OrgRoomDispatchView[] }>(`/v1/orgs/rooms/${enc(roomId)}/messages`, 'POST', {
            body,
            ...(replyToMessageId ? { replyToMessageId } : {}),
            ...(mentionTargets && mentionTargets.length > 0 ? { mentionTargets } : {}),
        }),
    recallRoomMessage: (roomId: string, messageId: string) =>
        req<{ message: OrgRoomMessageView }>(`/v1/orgs/rooms/${enc(roomId)}/messages/${enc(messageId)}`, 'DELETE'),
    pinRoomMessage: (roomId: string, messageId: string | null) =>
        req<{ pinnedMessage: OrgRoomMessageView | null }>(`/v1/orgs/rooms/${enc(roomId)}/pin`, 'POST', { messageId }),
    saveRoomMessageToContext: (roomId: string, messageId: string, input?: { slug?: string; note?: string }) =>
        req<{ slug: string; title: string; version: number }>(
            `/v1/orgs/rooms/${enc(roomId)}/messages/${enc(messageId)}/save-context`,
            'POST',
            input ?? {},
        ),
    toggleRoomMessageReaction: (roomId: string, messageId: string, emoji: string) =>
        req<{ messageId: string; reactions: OrgRoomMessageReactionView[] }>(
            `/v1/orgs/rooms/${enc(roomId)}/messages/${enc(messageId)}/reactions`,
            'POST',
            { emoji },
        ),
    addRoomParticipant: (roomId: string, input: { kind: 'human' | 'agent'; accountId?: string; agentId?: string }) =>
        req<{ ok: true }>(`/v1/orgs/rooms/${enc(roomId)}/participants`, 'POST', input),
    addRoomParticipantsBatch: (roomId: string, input: OrgRoomParticipantsBatchAdd) =>
        req<{ addedHumans: number; addedAgents: number; systemMessage: OrgRoomMessageView | null }>(
            `/v1/orgs/rooms/${enc(roomId)}/participants/batch`,
            'POST',
            input,
        ),
    removeRoomParticipant: (roomId: string, participantId: string) =>
        req<{ ok: true }>(`/v1/orgs/rooms/${enc(roomId)}/participants/${enc(participantId)}`, 'DELETE'),
    retryRoomDispatch: (roomId: string, dispatchId: string) =>
        req<{ dispatch: OrgRoomDispatchView }>(`/v1/orgs/rooms/${enc(roomId)}/dispatches/${enc(dispatchId)}/retry`, 'POST', {}),
    cancelRoomDispatch: (roomId: string, dispatchId: string, reason?: string) =>
        req<{ dispatch: OrgRoomDispatchView }>(`/v1/orgs/rooms/${enc(roomId)}/dispatches/${enc(dispatchId)}/cancel`, 'POST', reason ? { reason } : {}),
    searchRoomMessages: (roomId: string, q: string, senderAccountId?: string, limit = 30) => {
        const params = new URLSearchParams({ q, limit: String(limit) });
        if (senderAccountId) params.set('senderAccountId', senderAccountId);
        return req<{ messages: OrgRoomMessageView[] }>(`/v1/orgs/rooms/${enc(roomId)}/messages/search?${params.toString()}`);
    },
    uploadRoomImage: (roomId: string, dataBase64: string, filename?: string) =>
        req<{ fileKey: string; url: string; mimeType: string; size: number }>(
            `/v1/orgs/rooms/${enc(roomId)}/images`,
            'POST',
            { dataBase64, ...(filename ? { filename } : {}) },
        ),
    fetchRoomImageBlobUrl: async (relativeUrl: string): Promise<string> => {
        const cached = roomImageBlobCache.get(relativeUrl);
        if (cached) return cached;
        const headers = await authHeaders(false);
        const fullUrl = relativeUrl.startsWith('http://') || relativeUrl.startsWith('https://')
            ? relativeUrl
            : `${getServerUrl()}${relativeUrl}`;
        const res = await fetch(fullUrl, { headers });
        if (!res.ok) throw new OrgApiError(res.status, `http_${res.status}`);
        const blob = await res.blob();
        const objectUrl = URL.createObjectURL(blob);
        if (roomImageBlobCache.size >= MAX_ROOM_IMAGE_CACHE) {
            const oldestKey = roomImageBlobCache.keys().next().value;
            if (oldestKey) {
                const oldUrl = roomImageBlobCache.get(oldestKey);
                if (oldUrl) URL.revokeObjectURL(oldUrl);
                roomImageBlobCache.delete(oldestKey);
            }
        }
        roomImageBlobCache.set(relativeUrl, objectUrl);
        return objectUrl;
    },

    // Global Context Stack (aligned 1:1 with contextRoutes.ts)
    getEffectiveContext: () => req<EffectiveContextResponse>('/v1/context/effective'),
    listContextDocs: () => req<{ docs: ContextDocSummaryView[] }>('/v1/context'),
    getContextDoc: (scope: 'personal' | 'org', scopeId: string, slug: string) =>
        req<{ doc: ContextDocView }>(contextDocPath(scope, scopeId, slug)),
    putContextDoc: (
        scope: 'personal' | 'org',
        scopeId: string,
        slug: string,
        input: { title?: string; content: string; expectedVersion?: number; summary?: string },
    ) => req<{ doc: ContextDocView }>(contextDocPath(scope, scopeId, slug), 'PUT', input),
    listContextRevisions: (scope: 'personal' | 'org', scopeId: string, slug: string) =>
        req<{ revisions: ContextDocRevisionView[] }>(`${contextDocPath(scope, scopeId, slug)}/revisions`),
    deleteContextDoc: (scope: 'personal' | 'org', scopeId: string, slug: string) =>
        req<{ ok: true }>(contextDocPath(scope, scopeId, slug), 'DELETE'),
};
