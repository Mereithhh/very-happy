import { z } from 'zod';
import {
    OrgAgentCreateSchema,
    OrgAgentHandoffApprovalSchema,
    OrgAgentHandoffCompleteSchema,
    OrgAgentHandoffCreateSchema,
    OrgAgentUpdateSchema,
    OrgCreateSchema,
    OrgDomainUpsertSchema,
    OrgInviteCreateSchema,
    OrgJoinSchema,
    OrgMemberUpdateSchema,
    OrgProjectCreateSchema,
    OrgProjectPromoteSchema,
    OrgRoomCreateSchema,
    OrgRoomDispatchCancelSchema,
    OrgRoomDispatchPhaseSchema,
    OrgRoomDispatchProgressSchema,
    OrgRoomMessagePostSchema,
    OrgRoomParticipantAddSchema,
    OrgRoomParticipantsBatchAddSchema,
    OrgRoomPinSchema,
    OrgRoomReactionToggleSchema,
    OrgRoomReadSchema,
    OrgRoomSaveContextSchema,
    OrgRoomUpdateSchema,
    OrgSecuritySettingsSchema,
    OrgServiceMemberAddSchema,
    OrgSessionShareCreateSchema,
    OrgTeamAgentAddSchema,
    OrgTeamApprovalDecisionSchema,
    OrgTeamCreateSchema,
    OrgTeamIssueClaimSchema,
    OrgTeamIssueCommentCreateSchema,
    OrgTeamIssueCreateSchema,
    OrgTeamIssueReviewSchema,
    OrgTeamIssueUpdateSchema,
    OrgTeamMemberUpsertSchema,
    OrgTeamUpdateSchema,
    ProjectLocalMappingUpsertSchema,
} from '@slopus/happy-wire';
import type { Fastify } from '../types';
import { POLL_ROUTE_OPTIONS } from '../utils/healthRoute';
import { humanOnly } from '@/app/auth/ownerGuard';
import { OrgError } from '@/app/orgs/errors';
import {
    addOrgServiceMember,
    attachProjectToOrg,
    backfillOrgDomainMembers,
    canCreateOrg,
    createOrg,
    createOrgInvite,
    joinOrgBySlug,
    listOrgInvites,
    listOrgMembers,
    listOrgProjects,
    listOrgSharedSessions,
    listUserOrgs,
    previewOrgJoin,
    resolveOrgBySlugOrId,
    revokeOrgInvite,
    revokeOrgSessionShare,
    shareSessionWithOrg,
    updateOrgMember,
    upsertOrgDomain,
} from '@/app/orgs/orgStore';
import {
    addOrgTeamAgent,
    addOrgTeamIssueComment,
    claimOrgAgentHandoffs,
    claimOrgTeamIssue,
    completeOrgAgentHandoff,
    convertRoomMessageToIssue,
    createOrgAgentHandoff,
    createOrgProject,
    createOrgTeam,
    createOrgTeamIssue,
    decideOrgAgentHandoffApproval,
    decideOrgAgentPendingConfig,
    decideOrgTeamAgentApproval,
    decideOrgTeamIssueClaim,
    decideIssueExecution,
    deleteProjectLocalMapping,
    discoverOrgAgents,
    escalateHandoffToRoom,
    getOrgSecuritySettings,
    getOrgTeamDetail,
    getOrgTeamIssueDetail,
    listOrgAgentHandoffs,
    listOrgAuditEvents,
    listOrgProjectsDetailed,
    listOrgTeamIssues,
    listOrgTeams,
    promoteProjectToOrgTeam,
    removeOrgTeamAgent,
    removeOrgTeamMember,
    reviewOrgTeamIssue,
    updateOrgSecuritySettings,
    updateOrgTeam,
    updateOrgTeamIssue,
    upsertOrgTeamMember,
    upsertProjectLocalMapping,
} from '@/app/orgs/teamStore';
import {
    addOrgRoomParticipant,
    addOrgRoomParticipantsBatch,
    bindOrgRoomDispatchSession,
    cancelOrgRoomDispatch,
    claimOrgRoomDispatches,
    completeOrgRoomDispatch,
    createOrgAgent,
    createOrgRoom,
    deleteOrgAgent,
    getOrgRoomDetail,
    listOrgAgents,
    listOrgRooms,
    markOrgRoomRead,
    pinOrgRoomMessage,
    postOrgRoomMessage,
    postOrgRoomMessageFromSession,
    postOrgRoomStatusFromSession,
    readOrgRoomImage,
    recallOrgRoomMessage,
    removeOrgRoomParticipant,
    reportOrgRoomDispatchProgress,
    retryOrgRoomDispatch,
    saveOrgRoomMessageToContext,
    searchOrgRoomMessages,
    toggleOrgRoomMessageReaction,
    updateOrgAgent,
    updateOrgRoom,
    uploadOrgRoomImage,
} from '@/app/orgs/roomStore';

const idParam = z.object({ id: z.string().min(1).max(128) });
const slugParam = z.object({ slug: z.string().min(1).max(64) });
const orgIdParam = z.object({ orgId: z.string().min(1).max(128) });

export function orgRoutes(app: Fastify) {
    const handle = async (reply: any, work: () => Promise<unknown>) => {
        try {
            return await work();
        } catch (error) {
            if (error instanceof OrgError) {
                return reply.code(error.status).send({ error: error.code, ...(error.details ?? {}) });
            }
            throw error;
        }
    };
    const auth = { preHandler: app.authenticate };

    // ---- Static / join / daemon routes BEFORE /:orgId ----
    app.get('/v1/orgs', auth, async (request, reply) => handle(reply, async () => {
        const orgs = await listUserOrgs(request.userId);
        const unreadTotal = orgs.reduce((sum, o) => sum + (o.unreadCount ?? 0), 0);
        return { orgs, canCreateOrg: canCreateOrg(request.userId), unreadTotal };
    }));
    app.post('/v1/orgs', { ...auth, schema: { body: OrgCreateSchema } }, async (request, reply) => handle(reply, async () => ({ org: await createOrg(request.userId, request.body) })));

    app.get('/v1/orgs/join/:slug', {
        ...auth,
        schema: {
            params: slugParam,
            querystring: z.object({ invite: z.string().max(128).optional() }).optional(),
        },
    }, async (request, reply) => handle(reply, () => previewOrgJoin(request.userId, request.params.slug, request.query?.invite)));

    app.post('/v1/orgs/join/:slug', {
        ...auth,
        schema: { params: slugParam, body: OrgJoinSchema },
    }, async (request, reply) => handle(reply, async () => ({ org: await joinOrgBySlug(request.userId, request.params.slug, request.body) })));

    // Daemon dispatch endpoints (claim uses POLL_ROUTE_OPTIONS to stay out of info logs)
    app.get('/v1/orgs/dispatches/claim', {
        ...POLL_ROUTE_OPTIONS,
        ...auth,
        schema: { querystring: z.object({ workerVersion: z.coerce.number().int().positive().optional(), machineId: z.string().min(1).max(128) }) },
    }, async (request, reply) => handle(reply, async () => ({
        dispatches: await claimOrgRoomDispatches(request.userId, request.query.machineId, request.query.workerVersion),
    })));

    app.post('/v1/orgs/dispatches/:id/bind', {
        ...auth,
        schema: {
            params: idParam,
            body: z.object({ sessionId: z.string().min(1).max(128), machineId: z.string().min(1).max(128) }),
        },
    }, async (request, reply) => handle(reply, () => bindOrgRoomDispatchSession(request.userId, request.params.id, request.body.sessionId, request.body.machineId)));

    app.post('/v1/orgs/dispatches/:id/progress', {
        ...auth,
        schema: {
            params: idParam,
            body: OrgRoomDispatchProgressSchema,
        },
    }, async (request, reply) => handle(reply, () => reportOrgRoomDispatchProgress(request.userId, request.params.id, request.body)));

    app.post('/v1/orgs/dispatches/:id/complete', {
        ...auth,
        schema: {
            params: idParam,
            body: z.object({
                replyBody: z.string().max(32 * 1024).optional(),
                linkedSessionId: z.string().min(1).max(128).optional(),
                error: z.string().max(1000).optional(),
                silentSkip: z.boolean().optional(),
            }),
        },
    }, async (request, reply) => handle(reply, () => completeOrgRoomDispatch(request.userId, request.params.id, request.body)));

    // MCP helpers: post & status from a bound room session
    app.post('/v1/orgs/session/:id/room-post', {
        ...auth,
        schema: {
            params: idParam,
            body: z.object({
                roomId: z.string().min(1).max(128).optional(),
                body: z.string().trim().min(1).max(32 * 1024),
                replyToMessageId: z.string().trim().min(1).max(128).optional(),
            }),
        },
    }, async (request, reply) => handle(reply, () => postOrgRoomMessageFromSession(request.userId, request.params.id, request.body)));

    app.post('/v1/orgs/session/:id/room-status', {
        ...auth,
        schema: {
            params: idParam,
            body: z.object({
                roomId: z.string().min(1).max(128).optional(),
                statusText: z.string().trim().min(1).max(240),
                phase: OrgRoomDispatchPhaseSchema.optional(),
            }),
        },
    }, async (request, reply) => handle(reply, () => postOrgRoomStatusFromSession(request.userId, request.params.id, request.body)));

    // Room direct routes
    app.get('/v1/orgs/rooms/:id', {
        ...auth,
        schema: {
            params: idParam,
            querystring: z.object({
                limit: z.coerce.number().int().min(1).max(200).optional(),
                afterSeq: z.coerce.number().int().min(0).optional(),
                anchorMessageId: z.string().min(1).max(128).optional(),
            }).optional(),
        },
    }, async (request, reply) => handle(reply, () => getOrgRoomDetail(request.userId, request.params.id, request.query?.limit, request.query?.afterSeq, request.query?.anchorMessageId)));

    app.patch('/v1/orgs/rooms/:id', {
        ...auth,
        schema: { params: idParam, body: OrgRoomUpdateSchema },
    }, async (request, reply) => handle(reply, async () => ({
        room: await updateOrgRoom(request.userId, request.params.id, request.body),
    })));

    app.post('/v1/orgs/rooms/:id/messages', {
        ...auth,
        schema: { params: idParam, body: OrgRoomMessagePostSchema },
    }, async (request, reply) => handle(reply, () => postOrgRoomMessage(request.userId, request.params.id, request.body)));

    app.get('/v1/orgs/rooms/:id/messages/search', {
        ...auth,
        schema: {
            params: idParam,
            querystring: z.object({
                q: z.string().trim().min(1).max(120),
                senderAccountId: z.string().trim().min(1).max(128).optional(),
                limit: z.coerce.number().int().min(1).max(50).optional(),
            }),
        },
    }, async (request, reply) => handle(reply, async () => ({
        messages: await searchOrgRoomMessages(request.userId, request.params.id, request.query.q, {
            senderAccountId: request.query.senderAccountId,
            limit: request.query.limit,
        }),
    })));

    app.post('/v1/orgs/rooms/:id/images', {
        ...auth,
        bodyLimit: 12 * 1024 * 1024,
        schema: {
            params: idParam,
            body: z.object({ dataBase64: z.string().min(16).max(12 * 1024 * 1024) }),
        },
    }, async (request, reply) => handle(reply, () => uploadOrgRoomImage(request.userId, request.params.id, request.body.dataBase64)));

    app.get('/v1/orgs/rooms/:id/images/:fileKey', {
        ...auth,
        schema: {
            params: z.object({ id: z.string().min(1).max(128), fileKey: z.string().min(1).max(64) }),
        },
    }, async (request, reply) => {
        try {
            const { data, mime } = await readOrgRoomImage(request.userId, request.params.id, request.params.fileKey);
            return reply.header('Content-Type', mime).header('Cache-Control', 'private, max-age=86400').send(data);
        } catch (error) {
            if (error instanceof OrgError) {
                return reply.code(error.status).send({ error: error.code });
            }
            throw error;
        }
    });

    app.delete('/v1/orgs/rooms/:id/messages/:messageId', {
        ...auth,
        schema: { params: z.object({ id: z.string().min(1).max(128), messageId: z.string().min(1).max(128) }) },
    }, async (request, reply) => handle(reply, () => recallOrgRoomMessage(request.userId, request.params.id, request.params.messageId)));

    app.post('/v1/orgs/rooms/:id/pin', {
        ...auth,
        schema: { params: idParam, body: OrgRoomPinSchema },
    }, async (request, reply) => handle(reply, () => pinOrgRoomMessage(request.userId, request.params.id, request.body.messageId)));

    app.post('/v1/orgs/rooms/:id/messages/:messageId/save-context', {
        ...auth,
        schema: {
            params: z.object({ id: z.string().min(1).max(128), messageId: z.string().min(1).max(128) }),
            body: OrgRoomSaveContextSchema.optional(),
        },
    }, async (request, reply) => handle(reply, () => saveOrgRoomMessageToContext(request.userId, request.params.id, request.params.messageId, request.body ?? {})));

    app.post('/v1/orgs/rooms/:id/messages/:messageId/reactions', {
        ...auth,
        schema: {
            params: z.object({ id: z.string().min(1).max(128), messageId: z.string().min(1).max(128) }),
            body: OrgRoomReactionToggleSchema,
        },
    }, async (request, reply) => handle(reply, () => toggleOrgRoomMessageReaction(request.userId, request.params.id, request.params.messageId, request.body.emoji)));

    app.post('/v1/orgs/rooms/:id/read', {
        ...auth,
        schema: { params: idParam, body: OrgRoomReadSchema.optional() },
    }, async (request, reply) => handle(reply, () => markOrgRoomRead(request.userId, request.params.id, request.body?.seq)));

    app.post('/v1/orgs/rooms/:id/participants', {
        ...auth,
        schema: { params: idParam, body: OrgRoomParticipantAddSchema },
    }, async (request, reply) => handle(reply, async () => {
        await addOrgRoomParticipant(request.userId, request.params.id, request.body);
        return { ok: true };
    }));

    app.post('/v1/orgs/rooms/:id/participants/batch', {
        ...auth,
        schema: { params: idParam, body: OrgRoomParticipantsBatchAddSchema },
    }, async (request, reply) => handle(reply, () => addOrgRoomParticipantsBatch(request.userId, request.params.id, request.body)));

    app.delete('/v1/orgs/rooms/:id/participants/:participantId', {
        ...auth,
        schema: { params: z.object({ id: z.string().min(1).max(128), participantId: z.string().min(1).max(128) }) },
    }, async (request, reply) => handle(reply, async () => {
        await removeOrgRoomParticipant(request.userId, request.params.id, request.params.participantId);
        return { ok: true };
    }));

    app.post('/v1/orgs/rooms/:id/dispatches/:dispatchId/retry', {
        ...auth,
        schema: {
            params: z.object({ id: z.string().min(1).max(128), dispatchId: z.string().min(1).max(128) }),
        },
    }, async (request, reply) => handle(reply, async () => ({
        dispatch: await retryOrgRoomDispatch(request.userId, request.params.id, request.params.dispatchId),
    })));

    app.post('/v1/orgs/rooms/:id/dispatches/:dispatchId/cancel', {
        ...auth,
        schema: {
            params: z.object({ id: z.string().min(1).max(128), dispatchId: z.string().min(1).max(128) }),
            body: OrgRoomDispatchCancelSchema.optional(),
        },
    }, async (request, reply) => handle(reply, async () => ({
        dispatch: await cancelOrgRoomDispatch(request.userId, request.params.id, request.params.dispatchId, request.body?.reason),
    })));

    // ---- Scoped Org routes ----
    app.get('/v1/orgs/:orgId', { ...auth, schema: { params: orgIdParam } }, async (request, reply) => handle(reply, async () => ({
        org: await resolveOrgBySlugOrId(request.userId, request.params.orgId),
    })));

    app.post('/v1/orgs/:orgId/domains', {
        preHandler: [app.authenticate, humanOnly('org.domain.upsert')],
        schema: { params: orgIdParam, body: OrgDomainUpsertSchema },
    }, async (request, reply) => handle(reply, async () => ({ domain: await upsertOrgDomain(request.userId, request.params.orgId, request.body) })));

    app.get('/v1/orgs/:orgId/invites', { ...auth, schema: { params: orgIdParam } }, async (request, reply) => handle(reply, async () => ({
        invites: await listOrgInvites(request.userId, request.params.orgId),
    })));

    app.post('/v1/orgs/:orgId/invites', {
        preHandler: [app.authenticate, humanOnly('org.invite.create')],
        schema: { params: orgIdParam, body: OrgInviteCreateSchema },
    }, async (request, reply) => handle(reply, async () => ({ invite: await createOrgInvite(request.userId, request.params.orgId, request.body) })));

    app.delete('/v1/orgs/:orgId/invites/:inviteId', {
        preHandler: [app.authenticate, humanOnly('org.invite.revoke')],
        schema: { params: z.object({ orgId: z.string().min(1).max(128), inviteId: z.string().min(1).max(128) }) },
    }, async (request, reply) => handle(reply, async () => {
        await revokeOrgInvite(request.userId, request.params.orgId, request.params.inviteId);
        return { ok: true };
    }));

    app.get('/v1/orgs/:orgId/members', {
        ...auth,
        schema: {
            params: orgIdParam,
            querystring: z.object({ includeInactive: z.enum(['1', 'true']).optional() }).optional(),
        },
    }, async (request, reply) => handle(reply, async () => ({
        members: await listOrgMembers(request.userId, request.params.orgId, !!request.query?.includeInactive),
    })));

    app.post('/v1/orgs/:orgId/members/service', {
        preHandler: [app.authenticate, humanOnly('org.member.service')],
        schema: { params: orgIdParam, body: OrgServiceMemberAddSchema },
    }, async (request, reply) => handle(reply, async () => ({ member: await addOrgServiceMember(request.userId, request.params.orgId, request.body) })));

    app.post('/v1/orgs/:orgId/members/backfill-domain', {
        preHandler: [app.authenticate, humanOnly('org.member.backfill')],
        schema: { params: orgIdParam },
    }, async (request, reply) => handle(reply, () => backfillOrgDomainMembers(request.userId, request.params.orgId)));

    app.patch('/v1/orgs/:orgId/members/:accountId', {
        preHandler: [app.authenticate, humanOnly('org.member.update')],
        schema: {
            params: z.object({ orgId: z.string().min(1).max(128), accountId: z.string().min(1).max(128) }),
            body: OrgMemberUpdateSchema,
        },
    }, async (request, reply) => handle(reply, async () => ({
        member: await updateOrgMember(request.userId, request.params.orgId, request.params.accountId, request.body),
    })));

    // Org Agents
    app.get('/v1/orgs/:orgId/agents', { ...auth, schema: { params: orgIdParam } }, async (request, reply) => handle(reply, async () => ({
        agents: await listOrgAgents(request.userId, request.params.orgId),
    })));

    app.post('/v1/orgs/:orgId/agents', {
        ...auth,
        schema: { params: orgIdParam, body: OrgAgentCreateSchema },
    }, async (request, reply) => handle(reply, async () => ({ agent: await createOrgAgent(request.userId, request.params.orgId, request.body) })));

    app.patch('/v1/orgs/:orgId/agents/:agentId', {
        ...auth,
        schema: {
            params: z.object({ orgId: z.string().min(1).max(128), agentId: z.string().min(1).max(128) }),
            body: OrgAgentUpdateSchema,
        },
    }, async (request, reply) => handle(reply, async () => ({
        agent: await updateOrgAgent(request.userId, request.params.orgId, request.params.agentId, request.body),
    })));

    app.delete('/v1/orgs/:orgId/agents/:agentId', {
        ...auth,
        schema: { params: z.object({ orgId: z.string().min(1).max(128), agentId: z.string().min(1).max(128) }) },
    }, async (request, reply) => handle(reply, async () => {
        await deleteOrgAgent(request.userId, request.params.orgId, request.params.agentId);
        return { ok: true };
    }));

    // Org Rooms under org
    app.get('/v1/orgs/:orgId/rooms', { ...auth, schema: { params: orgIdParam } }, async (request, reply) => handle(reply, async () => ({
        rooms: await listOrgRooms(request.userId, request.params.orgId),
    })));

    app.post('/v1/orgs/:orgId/rooms', {
        ...auth,
        schema: { params: orgIdParam, body: OrgRoomCreateSchema },
    }, async (request, reply) => handle(reply, async () => ({ room: await createOrgRoom(request.userId, request.params.orgId, request.body) })));

    // Org Shared Sessions & Org Projects
    app.get('/v1/orgs/:orgId/sessions', { ...auth, schema: { params: orgIdParam } }, async (request, reply) => handle(reply, async () => ({
        sessions: await listOrgSharedSessions(request.userId, request.params.orgId),
    })));

    app.post('/v1/orgs/:orgId/sessions', {
        preHandler: [app.authenticate, humanOnly('org.session.share')],
        schema: { params: orgIdParam, body: OrgSessionShareCreateSchema },
    }, async (request, reply) => handle(reply, async () => ({ share: await shareSessionWithOrg(request.userId, request.params.orgId, request.body) })));

    app.delete('/v1/orgs/:orgId/sessions/:sessionId', {
        preHandler: [app.authenticate, humanOnly('org.session.unshare')],
        schema: { params: z.object({ orgId: z.string().min(1).max(128), sessionId: z.string().min(1).max(128) }) },
    }, async (request, reply) => handle(reply, async () => {
        await revokeOrgSessionShare(request.userId, request.params.orgId, request.params.sessionId);
        return { ok: true };
    }));

    app.get('/v1/orgs/:orgId/projects', { ...auth, schema: { params: orgIdParam } }, async (request, reply) => handle(reply, async () => ({
        projects: await listOrgProjects(request.userId, request.params.orgId),
    })));

    app.post('/v1/orgs/:orgId/projects/:projectId', {
        ...auth,
        schema: {
            params: z.object({ orgId: z.string().min(1).max(128), projectId: z.string().min(1).max(128) }),
            body: z.object({ visibility: z.enum(['org', 'private']).optional() }).optional(),
        },
    }, async (request, reply) => handle(reply, () => attachProjectToOrg(request.userId, request.params.orgId, request.params.projectId, request.body?.visibility ?? 'org')));

    // ---- B-1041: Two-Level Teams, Team Projects & Local Mappings, Team Issues Closed Loop, Cross-Session Handoffs, Security & Audit ----

    // Global discoverable agents (used by any session MCP `team_agents_discover`)
    app.get('/v1/orgs/discover/agents', {
        ...auth,
        schema: {
            querystring: z.object({
                orgId: z.string().min(1).max(128).optional(),
                teamId: z.string().min(1).max(128).optional(),
                q: z.string().max(120).optional(),
                capability: z.string().max(64).optional(),
            }).optional(),
        },
    }, async (request, reply) => handle(reply, async () => ({
        agents: await discoverOrgAgents(request.userId, {
            orgId: request.query?.orgId,
            teamId: request.query?.teamId,
            query: request.query?.q,
            capability: request.query?.capability,
        }),
    })));

    // Daemon handoff claim & completion (cross-session direct bot handoffs)
    app.get('/v1/orgs/handoffs/claim', {
        ...auth,
        ...POLL_ROUTE_OPTIONS,
        schema: { querystring: z.object({ workerVersion: z.coerce.number().int().positive().optional(), machineId: z.string().min(1).max(128) }) },
    }, async (request, reply) => handle(reply, async () => ({
        handoffs: await claimOrgAgentHandoffs(request.userId, request.query.machineId, request.query.workerVersion),
    })));

    app.post('/v1/orgs/handoffs/:handoffId/complete', {
        ...auth,
        schema: {
            params: z.object({ handoffId: z.string().min(1).max(128) }),
            body: OrgAgentHandoffCompleteSchema,
        },
    }, async (request, reply) => handle(reply, async () => ({
        handoff: await completeOrgAgentHandoff(request.userId, request.params.handoffId, request.body),
    })));

    // Convert any Org Room message into a Team Issue
    app.post('/v1/orgs/rooms/:id/messages/:messageId/to-issue', {
        ...auth,
        schema: {
            params: z.object({ id: z.string().min(1).max(128), messageId: z.string().min(1).max(128) }),
            body: z.object({
                teamId: z.string().min(1).max(128).optional(),
                title: z.string().trim().max(200).optional(),
                priority: z.enum(['urgent', 'high', 'medium', 'low', 'none']).optional(),
                assigneeAgentId: z.string().min(1).max(128).nullable().optional(),
            }).optional(),
        },
    }, async (request, reply) => handle(reply, async () => ({
        issue: await convertRoomMessageToIssue(request.userId, request.params.id, request.params.messageId, request.body ?? {}),
    })));

    // Org Security Settings / Kill Switch & Audit Trail
    app.get('/v1/orgs/:orgId/security', { ...auth, schema: { params: orgIdParam } }, async (request, reply) => handle(reply, async () => ({
        security: await getOrgSecuritySettings(request.userId, request.params.orgId),
    })));

    app.patch('/v1/orgs/:orgId/security', {
        preHandler: [app.authenticate, humanOnly('org.security.update')],
        schema: { params: orgIdParam, body: OrgSecuritySettingsSchema.partial() },
    }, async (request, reply) => handle(reply, async () => ({
        security: await updateOrgSecuritySettings(request.userId, request.params.orgId, request.body),
    })));

    app.get('/v1/orgs/:orgId/audit', {
        ...auth,
        schema: {
            params: orgIdParam,
            querystring: z.object({ teamId: z.string().min(1).max(128).optional(), limit: z.coerce.number().int().min(1).max(200).optional() }).optional(),
        },
    }, async (request, reply) => handle(reply, async () => ({
        events: await listOrgAuditEvents(request.userId, request.params.orgId, {
            teamId: request.query?.teamId,
            limit: request.query?.limit,
        }),
    })));

    // Approve / reject elevated pendingConfig on an OrgAgent
    app.post('/v1/orgs/:orgId/agents/:agentId/approval', {
        preHandler: [app.authenticate, humanOnly('org.agent.approval')],
        schema: {
            params: z.object({ orgId: z.string().min(1).max(128), agentId: z.string().min(1).max(128) }),
            body: OrgTeamApprovalDecisionSchema,
        },
    }, async (request, reply) => handle(reply, async () => {
        await decideOrgAgentPendingConfig(request.userId, request.params.orgId, request.params.agentId, request.body.decision);
        return { ok: true };
    }));

    // Teams CRUD, Members & Team Agents
    app.get('/v1/orgs/:orgId/teams', { ...auth, schema: { params: orgIdParam } }, async (request, reply) => handle(reply, async () => ({
        teams: await listOrgTeams(request.userId, request.params.orgId),
    })));

    app.post('/v1/orgs/:orgId/teams', {
        ...auth,
        schema: { params: orgIdParam, body: OrgTeamCreateSchema },
    }, async (request, reply) => handle(reply, async () => ({
        team: await createOrgTeam(request.userId, request.params.orgId, request.body),
    })));

    app.get('/v1/orgs/:orgId/teams/:teamId', {
        ...auth,
        schema: { params: z.object({ orgId: z.string().min(1).max(128), teamId: z.string().min(1).max(128) }) },
    }, async (request, reply) => handle(reply, () => getOrgTeamDetail(request.userId, request.params.orgId, request.params.teamId)));

    app.patch('/v1/orgs/:orgId/teams/:teamId', {
        ...auth,
        schema: { params: z.object({ orgId: z.string().min(1).max(128), teamId: z.string().min(1).max(128) }), body: OrgTeamUpdateSchema },
    }, async (request, reply) => handle(reply, async () => ({
        team: await updateOrgTeam(request.userId, request.params.orgId, request.params.teamId, request.body),
    })));

    app.post('/v1/orgs/:orgId/teams/:teamId/members', {
        ...auth,
        schema: { params: z.object({ orgId: z.string().min(1).max(128), teamId: z.string().min(1).max(128) }), body: OrgTeamMemberUpsertSchema },
    }, async (request, reply) => handle(reply, async () => {
        await upsertOrgTeamMember(request.userId, request.params.orgId, request.params.teamId, request.body);
        return { ok: true };
    }));

    app.delete('/v1/orgs/:orgId/teams/:teamId/members/:accountId', {
        ...auth,
        schema: { params: z.object({ orgId: z.string().min(1).max(128), teamId: z.string().min(1).max(128), accountId: z.string().min(1).max(128) }) },
    }, async (request, reply) => handle(reply, async () => {
        await removeOrgTeamMember(request.userId, request.params.orgId, request.params.teamId, request.params.accountId);
        return { ok: true };
    }));

    app.post('/v1/orgs/:orgId/teams/:teamId/agents', {
        ...auth,
        schema: { params: z.object({ orgId: z.string().min(1).max(128), teamId: z.string().min(1).max(128) }), body: OrgTeamAgentAddSchema },
    }, async (request, reply) => handle(reply, () => addOrgTeamAgent(request.userId, request.params.orgId, request.params.teamId, request.body.agentId)));

    app.post('/v1/orgs/:orgId/teams/:teamId/agents/:agentId/approval', {
        preHandler: [app.authenticate, humanOnly('org.team.agent.approval')],
        schema: {
            params: z.object({ orgId: z.string().min(1).max(128), teamId: z.string().min(1).max(128), agentId: z.string().min(1).max(128) }),
            body: OrgTeamApprovalDecisionSchema,
        },
    }, async (request, reply) => handle(reply, async () => {
        await decideOrgTeamAgentApproval(request.userId, request.params.orgId, request.params.teamId, request.params.agentId, request.body.decision);
        return { ok: true };
    }));

    app.delete('/v1/orgs/:orgId/teams/:teamId/agents/:agentId', {
        ...auth,
        schema: { params: z.object({ orgId: z.string().min(1).max(128), teamId: z.string().min(1).max(128), agentId: z.string().min(1).max(128) }) },
    }, async (request, reply) => handle(reply, async () => {
        await removeOrgTeamAgent(request.userId, request.params.orgId, request.params.teamId, request.params.agentId);
        return { ok: true };
    }));

    // Org & Team Projects + Per-Machine Local Mappings + Personal -> Team Promote
    app.get('/v1/orgs/:orgId/projects/detailed', {
        ...auth,
        schema: { params: orgIdParam, querystring: z.object({ teamId: z.string().min(1).max(128).optional() }).optional() },
    }, async (request, reply) => handle(reply, async () => ({
        projects: await listOrgProjectsDetailed(request.userId, request.params.orgId, request.query?.teamId),
    })));

    app.post('/v1/orgs/:orgId/projects', {
        ...auth,
        schema: { params: orgIdParam, body: OrgProjectCreateSchema },
    }, async (request, reply) => handle(reply, async () => ({
        project: await createOrgProject(request.userId, request.params.orgId, request.body),
    })));

    app.post('/v1/orgs/:orgId/projects/:projectId/promote', {
        preHandler: [app.authenticate, humanOnly('org.project.promote')],
        schema: { params: z.object({ orgId: z.string().min(1).max(128), projectId: z.string().min(1).max(128) }), body: OrgProjectPromoteSchema },
    }, async (request, reply) => handle(reply, async () => ({
        project: await promoteProjectToOrgTeam(request.userId, request.params.orgId, request.params.projectId, request.body),
    })));

    app.put('/v1/orgs/:orgId/projects/:projectId/local-mapping', {
        ...auth,
        schema: { params: z.object({ orgId: z.string().min(1).max(128), projectId: z.string().min(1).max(128) }), body: ProjectLocalMappingUpsertSchema },
    }, async (request, reply) => handle(reply, async () => ({
        mapping: await upsertProjectLocalMapping(request.userId, request.params.orgId, request.params.projectId, request.body),
    })));

    app.delete('/v1/orgs/:orgId/projects/:projectId/local-mapping/:machineId', {
        ...auth,
        schema: { params: z.object({ orgId: z.string().min(1).max(128), projectId: z.string().min(1).max(128), machineId: z.string().min(1).max(128) }) },
    }, async (request, reply) => handle(reply, async () => {
        await deleteProjectLocalMapping(request.userId, request.params.orgId, request.params.projectId, request.params.machineId);
        return { ok: true };
    }));

    // Team Issues Closed Loop
    app.get('/v1/orgs/:orgId/issues', {
        ...auth,
        schema: {
            params: orgIdParam,
            querystring: z.object({
                teamId: z.string().min(1).max(128).optional(),
                status: z.string().max(32).optional(),
                attentionOnly: z.union([z.literal('1'), z.literal('true'), z.literal('0'), z.literal('false')]).optional(),
            }).optional(),
        },
    }, async (request, reply) => handle(reply, async () => ({
        issues: await listOrgTeamIssues(request.userId, request.params.orgId, {
            teamId: request.query?.teamId,
            status: request.query?.status,
            attentionOnly: request.query?.attentionOnly === '1' || request.query?.attentionOnly === 'true',
        }),
    })));

    app.post('/v1/orgs/:orgId/teams/:teamId/issues', {
        ...auth,
        schema: { params: z.object({ orgId: z.string().min(1).max(128), teamId: z.string().min(1).max(128) }), body: OrgTeamIssueCreateSchema },
    }, async (request, reply) => handle(reply, async () => ({
        issue: await createOrgTeamIssue(request.userId, request.params.orgId, request.params.teamId, request.body),
    })));

    app.get('/v1/orgs/:orgId/issues/:issueId', {
        ...auth,
        schema: { params: z.object({ orgId: z.string().min(1).max(128), issueId: z.string().min(1).max(128) }) },
    }, async (request, reply) => handle(reply, () => getOrgTeamIssueDetail(request.userId, request.params.orgId, request.params.issueId)));

    app.patch('/v1/orgs/:orgId/issues/:issueId', {
        ...auth,
        schema: { params: z.object({ orgId: z.string().min(1).max(128), issueId: z.string().min(1).max(128) }), body: OrgTeamIssueUpdateSchema },
    }, async (request, reply) => handle(reply, async () => ({
        issue: await updateOrgTeamIssue(request.userId, request.params.orgId, request.params.issueId, request.body),
    })));

    app.post('/v1/orgs/:orgId/issues/:issueId/claim', {
        ...auth,
        schema: { params: z.object({ orgId: z.string().min(1).max(128), issueId: z.string().min(1).max(128) }), body: OrgTeamIssueClaimSchema },
    }, async (request, reply) => handle(reply, () => claimOrgTeamIssue(request.userId, request.params.orgId, request.params.issueId, request.body)));

    app.post('/v1/orgs/:orgId/issues/:issueId/claim/decision', {
        preHandler: [app.authenticate, humanOnly('org.issue.claim')],
        schema: { params: z.object({ orgId: z.string().min(1).max(128), issueId: z.string().min(1).max(128) }), body: OrgTeamApprovalDecisionSchema },
    }, async (request, reply) => handle(reply, async () => ({
        issue: await decideOrgTeamIssueClaim(request.userId, request.params.orgId, request.params.issueId, request.body.decision, request.body.note),
    })));

    app.post('/v1/orgs/:orgId/issues/:issueId/execution', {
        preHandler: [app.authenticate, humanOnly('org.issue.execution')],
        schema: {
            params: z.object({ orgId: z.string().min(1).max(128), issueId: z.string().min(1).max(128) }),
            body: z.object({ requestId: z.string().min(1).max(128), decision: z.enum(['approve', 'reject']) }),
        },
    }, async (request, reply) => handle(reply, async () => ({
        issue: await decideIssueExecution(request.userId, request.params.orgId, request.params.issueId, request.body.requestId, request.body.decision),
    })));

    app.post('/v1/orgs/:orgId/issues/:issueId/review', {
        preHandler: [app.authenticate, humanOnly('org.issue.review')],
        schema: { params: z.object({ orgId: z.string().min(1).max(128), issueId: z.string().min(1).max(128) }), body: OrgTeamIssueReviewSchema },
    }, async (request, reply) => handle(reply, async () => ({
        issue: await reviewOrgTeamIssue(request.userId, request.params.orgId, request.params.issueId, request.body),
    })));

    app.post('/v1/orgs/:orgId/issues/:issueId/comments', {
        ...auth,
        schema: { params: z.object({ orgId: z.string().min(1).max(128), issueId: z.string().min(1).max(128) }), body: OrgTeamIssueCommentCreateSchema },
    }, async (request, reply) => handle(reply, async () => ({
        comment: await addOrgTeamIssueComment(request.userId, request.params.orgId, request.params.issueId, request.body),
    })));

    // Cross-Session Direct Bot Handoffs
    app.get('/v1/orgs/:orgId/handoffs', {
        ...auth,
        schema: {
            params: orgIdParam,
            querystring: z.object({
                role: z.enum(['incoming', 'outgoing', 'all']).optional(),
                status: z.string().max(32).optional(),
                handoffId: z.string().trim().min(1).max(128).optional(),
            }).optional(),
        },
    }, async (request, reply) => handle(reply, async () => ({
        handoffs: await listOrgAgentHandoffs(request.userId, request.params.orgId, {
            role: request.query?.role,
            status: request.query?.status,
            handoffId: request.query?.handoffId,
        }),
    })));

    app.post('/v1/orgs/:orgId/handoffs', {
        ...auth,
        schema: { params: orgIdParam, body: OrgAgentHandoffCreateSchema },
    }, async (request, reply) => handle(reply, async () => ({
        handoff: await createOrgAgentHandoff(request.userId, request.params.orgId, request.body),
    })));

    app.post('/v1/orgs/:orgId/handoffs/:handoffId/approval', {
        preHandler: [app.authenticate, humanOnly('org.handoff.approval')],
        schema: { params: z.object({ orgId: z.string().min(1).max(128), handoffId: z.string().min(1).max(128) }), body: OrgAgentHandoffApprovalSchema },
    }, async (request, reply) => handle(reply, async () => ({
        handoff: await decideOrgAgentHandoffApproval(request.userId, request.params.orgId, request.params.handoffId, request.body),
    })));

    app.post('/v1/orgs/:orgId/handoffs/:handoffId/escalate', {
        ...auth,
        schema: { params: z.object({ orgId: z.string().min(1).max(128), handoffId: z.string().min(1).max(128) }),
            body: z.object({ includeSummary: z.boolean().optional() }).optional() },
    }, async (request, reply) => handle(reply, () => escalateHandoffToRoom(request.userId, request.params.orgId, request.params.handoffId, request.body?.includeSummary)));
}
