import type {
    ContextDocRevisionView,
    ContextDocSummaryView,
    ContextDocView,
    EffectiveContextResponse,
    OrgAgentCreate,
    OrgAgentHandoffApproval,
    OrgAgentHandoffCreate,
    OrgAgentHandoffView,
    OrgAgentUpdate,
    OrgAgentView,
    OrgAuditEventView,
    OrgCreate,
    OrgDiscoverableAgentView,
    OrgInviteCreate,
    OrgInviteView,
    OrgJoin,
    OrgJoinPreviewView,
    OrgMemberUpdate,
    OrgMemberView,
    OrgProjectCreate,
    OrgProjectPromote,
    OrgProjectView,
    OrgRoomBotReplyMode,
    OrgRoomCreate,
    OrgRoomDetailView,
    OrgRoomDispatchView,
    OrgRoomMentionTarget,
    OrgRoomMessageReactionView,
    OrgRoomMessageView,
    OrgRoomParticipantsBatchAdd,
    OrgRoomSummaryView,
    OrgRoomUpdate,
    OrgSecuritySettings,
    OrgServiceMemberAdd,
    OrgSessionShareView,
    OrgSummaryView,
    OrgTeamAgentView,
    OrgTeamCreate,
    OrgTeamIssueClaim,
    OrgTeamIssueCommentCreate,
    OrgTeamIssueCommentView,
    OrgTeamIssueCreate,
    OrgTeamIssuePriority,
    OrgTeamIssueReview,
    OrgTeamIssueUpdate,
    OrgTeamIssueView,
    OrgTeamMemberUpsert,
    OrgTeamMemberView,
    OrgTeamSummaryView,
    OrgTeamUpdate,
    ProjectLocalMappingUpsert,
} from '@slopus/happy-wire';
import { getCurrentAuth } from '@/auth/AuthContext';
import { assertNotAuthFailure } from '@/auth/authLatch';
import { TokenStorage } from '@/auth/tokenStorage';
import { getServerUrl } from './serverConfig';
import { getHappyClientId } from './apiSocket';

export {
    bumpOrgUnreadTotal,
    computeMessageReadStatus,
    dispatchOrgHandoffRealtimeEvent,
    dispatchOrgRoomRealtimeEvent,
    extractActiveMentionQuery,
    getActiveOrgRoomId,
    getOrgUnreadTotal,
    insertMentionHandle,
    reduceOrgRoomEvent,
    setActiveOrgRoomId,
    setOrgUnreadTotal,
    subscribeOrgHandoffEvents,
    subscribeOrgRoomEvents,
    subscribeOrgUnreadTotal,
    type MessageReadStatus,
    type OrgHandoffRealtimeEvent,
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
    const token = getCurrentAuth()?.credentials?.token ?? (await TokenStorage.getCredentials())?.token;
    if (!token) throw new OrgApiError(401, 'not_authenticated');
    return {
        Authorization: `Bearer ${token}`,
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
    assertNotAuthFailure(res, 'apiOrgs');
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

function contextDocPath(scope: 'personal' | 'org' | 'team', scopeId: string, slug: string): string {
    if (scope === 'personal') return `/v1/context/personal/${enc(slug)}`;
    if (scope === 'team') return `/v1/context/teams/${enc(scopeId)}/${enc(slug)}`;
    return `/v1/context/orgs/${enc(scopeId)}/${enc(slug)}`;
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
    getRoom: (roomId: string, limit = 80, anchorMessageId?: string) =>
        req<OrgRoomDetailView>(`/v1/orgs/rooms/${enc(roomId)}?limit=${limit}` +
            (anchorMessageId ? '&anchorMessageId=' + enc(anchorMessageId) : '')),
    roomHistory: (roomId: string, afterSeq: number, limit: number) =>
        req<OrgRoomDetailView>(`/v1/orgs/rooms/${enc(roomId)}?limit=${limit}&afterSeq=${afterSeq}`),
    updateRoom: (roomId: string, input: OrgRoomUpdate) =>
        req<{ room: { id: string; name: string; description: string | null; avatarUrl?: string | null; avatarEmoji?: string | null; avatarColor?: string | null; botReplyMode?: OrgRoomBotReplyMode } }>(`/v1/orgs/rooms/${enc(roomId)}`, 'PATCH', input),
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
    getEffectiveContext: (preview?: { orgId: string; agentId: string; teamId: string }) => {
        const params = preview ? new URLSearchParams({
            orgId: preview.orgId, agentId: preview.agentId, delegated: '1', ...(preview.teamId ? { teamId: preview.teamId } : {}),
        }) : null;
        return req<EffectiveContextResponse>('/v1/context/effective' + (params ? '?' + params : ''));
    },
    listContextDocs: () => req<{ docs: ContextDocSummaryView[] }>('/v1/context'),
    getContextDoc: (scope: 'personal' | 'org' | 'team', scopeId: string, slug: string) =>
        req<{ doc: ContextDocView }>(contextDocPath(scope, scopeId, slug)),
    putContextDoc: (
        scope: 'personal' | 'org' | 'team',
        scopeId: string,
        slug: string,
        input: { title?: string; content: string; expectedVersion?: number; summary?: string },
    ) => req<{ doc: ContextDocView }>(contextDocPath(scope, scopeId, slug), 'PUT', input),
    listContextRevisions: (scope: 'personal' | 'org' | 'team', scopeId: string, slug: string) =>
        req<{ revisions: ContextDocRevisionView[] }>(`${contextDocPath(scope, scopeId, slug)}/revisions`),
    deleteContextDoc: (scope: 'personal' | 'org' | 'team', scopeId: string, slug: string) =>
        req<{ ok: true }>(contextDocPath(scope, scopeId, slug), 'DELETE'),

    // ---- B-1041: Teams, Team Issues, Team Projects + Local Mappings, Cross-Session Handoffs, Security & Audit ----
    listTeams: (orgId: string) => req<{ teams: OrgTeamSummaryView[] }>(`/v1/orgs/${enc(orgId)}/teams`),
    createTeam: (orgId: string, input: OrgTeamCreate) => req<{ team: OrgTeamSummaryView }>(`/v1/orgs/${enc(orgId)}/teams`, 'POST', input),
    getTeamDetail: (orgId: string, teamId: string) =>
        req<{ team: OrgTeamSummaryView; members: OrgTeamMemberView[]; agents: OrgTeamAgentView[] }>(`/v1/orgs/${enc(orgId)}/teams/${enc(teamId)}`),
    updateTeam: (orgId: string, teamId: string, input: OrgTeamUpdate) =>
        req<{ team: OrgTeamSummaryView }>(`/v1/orgs/${enc(orgId)}/teams/${enc(teamId)}`, 'PATCH', input),
    upsertTeamMember: (orgId: string, teamId: string, input: OrgTeamMemberUpsert) =>
        req<{ ok: true }>(`/v1/orgs/${enc(orgId)}/teams/${enc(teamId)}/members`, 'POST', input),
    removeTeamMember: (orgId: string, teamId: string, accountId: string) =>
        req<{ ok: true }>(`/v1/orgs/${enc(orgId)}/teams/${enc(teamId)}/members/${enc(accountId)}`, 'DELETE'),
    addTeamAgent: (orgId: string, teamId: string, agentId: string) =>
        req<{ approvalStatus: string }>(`/v1/orgs/${enc(orgId)}/teams/${enc(teamId)}/agents`, 'POST', { agentId }),
    decideTeamAgentApproval: (orgId: string, teamId: string, agentId: string, decision: 'approve' | 'reject') =>
        req<{ ok: true }>(`/v1/orgs/${enc(orgId)}/teams/${enc(teamId)}/agents/${enc(agentId)}/approval`, 'POST', { decision }),
    removeTeamAgent: (orgId: string, teamId: string, agentId: string) =>
        req<{ ok: true }>(`/v1/orgs/${enc(orgId)}/teams/${enc(teamId)}/agents/${enc(agentId)}`, 'DELETE'),
    decideAgentPendingConfig: (orgId: string, agentId: string, decision: 'approve' | 'reject') =>
        req<{ ok: true }>(`/v1/orgs/${enc(orgId)}/agents/${enc(agentId)}/approval`, 'POST', { decision }),

    listOrgProjectsDetailed: (orgId: string, teamId?: string) => {
        const qs = teamId ? `?teamId=${enc(teamId)}` : '';
        return req<{ projects: OrgProjectView[] }>(`/v1/orgs/${enc(orgId)}/projects/detailed${qs}`);
    },
    createOrgProject: (orgId: string, input: OrgProjectCreate) =>
        req<{ project: OrgProjectView }>(`/v1/orgs/${enc(orgId)}/projects`, 'POST', input),
    promoteProjectToOrg: (orgId: string, projectId: string, input: OrgProjectPromote) =>
        req<{ project: OrgProjectView }>(`/v1/orgs/${enc(orgId)}/projects/${enc(projectId)}/promote`, 'POST', input),
    upsertProjectLocalMapping: (orgId: string, projectId: string, input: ProjectLocalMappingUpsert) =>
        req<{ mapping: { id: string; machineId: string; localPath: string; expectedBranch?: string | null } }>(`/v1/orgs/${enc(orgId)}/projects/${enc(projectId)}/local-mapping`, 'PUT', input),
    deleteProjectLocalMapping: (orgId: string, projectId: string, machineId: string) =>
        req<{ ok: true }>(`/v1/orgs/${enc(orgId)}/projects/${enc(projectId)}/local-mapping/${enc(machineId)}`, 'DELETE'),

    listTeamIssues: (orgId: string, opts: { teamId?: string; status?: string; attentionOnly?: boolean } = {}) => {
        const params = new URLSearchParams();
        if (opts.teamId) params.set('teamId', opts.teamId);
        if (opts.status) params.set('status', opts.status);
        if (opts.attentionOnly) params.set('attentionOnly', '1');
        const qs = params.toString() ? `?${params.toString()}` : '';
        return req<{ issues: OrgTeamIssueView[] }>(`/v1/orgs/${enc(orgId)}/issues${qs}`);
    },
    createTeamIssue: (orgId: string, teamId: string, input: OrgTeamIssueCreate) =>
        req<{ issue: OrgTeamIssueView }>(`/v1/orgs/${enc(orgId)}/teams/${enc(teamId)}/issues`, 'POST', input),
    getTeamIssueDetail: (orgId: string, issueId: string) =>
        req<{ issue: OrgTeamIssueView; comments: OrgTeamIssueCommentView[] }>(`/v1/orgs/${enc(orgId)}/issues/${enc(issueId)}`),
    updateTeamIssue: (orgId: string, issueId: string, input: OrgTeamIssueUpdate) =>
        req<{ issue: OrgTeamIssueView }>(`/v1/orgs/${enc(orgId)}/issues/${enc(issueId)}`, 'PATCH', input),
    claimTeamIssue: (orgId: string, issueId: string, input: OrgTeamIssueClaim) =>
        req<{ issue: OrgTeamIssueView; mode: 'auto_claimed' | 'pending_approval' }>(`/v1/orgs/${enc(orgId)}/issues/${enc(issueId)}/claim`, 'POST', input),
    decideTeamIssueClaim: (orgId: string, issueId: string, decision: 'approve' | 'reject', note?: string) =>
        req<{ issue: OrgTeamIssueView }>(`/v1/orgs/${enc(orgId)}/issues/${enc(issueId)}/claim/decision`, 'POST', { decision, ...(note ? { note } : {}) }),
    decideIssueExecution: (orgId: string, issueId: string, requestId: string, decision: 'approve' | 'reject') =>
        req<{ issue: OrgTeamIssueView }>('/v1/orgs/' + enc(orgId) + '/issues/' + enc(issueId) + '/execution', 'POST', { requestId, decision }),
    reviewTeamIssue: (orgId: string, issueId: string, input: OrgTeamIssueReview) =>
        req<{ issue: OrgTeamIssueView }>(`/v1/orgs/${enc(orgId)}/issues/${enc(issueId)}/review`, 'POST', input),
    addTeamIssueComment: (orgId: string, issueId: string, input: OrgTeamIssueCommentCreate) =>
        req<{ comment: OrgTeamIssueCommentView }>(`/v1/orgs/${enc(orgId)}/issues/${enc(issueId)}/comments`, 'POST', input),
    convertRoomMessageToIssue: (
        roomId: string,
        messageId: string,
        opts: { teamId?: string; title?: string; priority?: OrgTeamIssuePriority; assigneeAgentId?: string | null } = {},
    ) => req<{ issue: OrgTeamIssueView }>(`/v1/orgs/rooms/${enc(roomId)}/messages/${enc(messageId)}/to-issue`, 'POST', opts),

    discoverAgents: (opts: { orgId?: string; teamId?: string; q?: string; capability?: string } = {}) => {
        const params = new URLSearchParams();
        if (opts.orgId) params.set('orgId', opts.orgId);
        if (opts.teamId) params.set('teamId', opts.teamId);
        if (opts.q) params.set('q', opts.q);
        if (opts.capability) params.set('capability', opts.capability);
        const qs = params.toString() ? `?${params.toString()}` : '';
        return req<{ agents: OrgDiscoverableAgentView[] }>(`/v1/orgs/discover/agents${qs}`);
    },
    listHandoffs: (orgId: string, opts: { role?: 'incoming' | 'outgoing' | 'all'; status?: string; handoffId?: string } = {}) => {
        const params = new URLSearchParams();
        if (opts.role) params.set('role', opts.role);
        if (opts.handoffId) params.set('handoffId', opts.handoffId);
        if (opts.status) params.set('status', opts.status);
        const qs = params.toString() ? `?${params.toString()}` : '';
        return req<{ handoffs: OrgAgentHandoffView[] }>(`/v1/orgs/${enc(orgId)}/handoffs${qs}`);
    },
    createHandoff: (orgId: string, input: OrgAgentHandoffCreate) =>
        req<{ handoff: OrgAgentHandoffView }>(`/v1/orgs/${enc(orgId)}/handoffs`, 'POST', input),
    decideHandoffApproval: (orgId: string, handoffId: string, input: OrgAgentHandoffApproval) =>
        req<{ handoff: OrgAgentHandoffView }>(`/v1/orgs/${enc(orgId)}/handoffs/${enc(handoffId)}/approval`, 'POST', input),
    escalateHandoffToRoom: (orgId: string, handoffId: string, includeSummary = false) =>
        req<{ roomId: string; handoff: OrgAgentHandoffView }>(`/v1/orgs/${enc(orgId)}/handoffs/${enc(handoffId)}/escalate`, 'POST', { includeSummary }),

    getSecuritySettings: (orgId: string) => req<{ security: OrgSecuritySettings }>(`/v1/orgs/${enc(orgId)}/security`),
    updateSecuritySettings: (orgId: string, patch: Partial<OrgSecuritySettings>) =>
        req<{ security: OrgSecuritySettings }>(`/v1/orgs/${enc(orgId)}/security`, 'PATCH', patch),
    listAuditEvents: (orgId: string, opts: { teamId?: string; limit?: number } = {}) => {
        const params = new URLSearchParams();
        if (opts.teamId) params.set('teamId', opts.teamId);
        if (opts.limit) params.set('limit', String(opts.limit));
        const qs = params.toString() ? `?${params.toString()}` : '';
        return req<{ events: OrgAuditEventView[] }>(`/v1/orgs/${enc(orgId)}/audit${qs}`);
    },
};
