import { z } from 'zod';
import {
    OrgAgentCreateSchema,
    OrgAgentUpdateSchema,
    OrgCreateSchema,
    OrgDomainUpsertSchema,
    OrgInviteCreateSchema,
    OrgJoinSchema,
    OrgMemberUpdateSchema,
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
    OrgServiceMemberAddSchema,
    OrgSessionShareCreateSchema,
} from '@slopus/happy-wire';
import type { Fastify } from '../types';
import { POLL_ROUTE_OPTIONS } from '../utils/healthRoute';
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
        schema: { querystring: z.object({ machineId: z.string().min(1).max(128) }) },
    }, async (request, reply) => handle(reply, async () => ({
        dispatches: await claimOrgRoomDispatches(request.userId, request.query.machineId),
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
            }).optional(),
        },
    }, async (request, reply) => handle(reply, () => getOrgRoomDetail(request.userId, request.params.id, request.query?.limit, request.query?.afterSeq)));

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
        ...auth,
        schema: { params: orgIdParam, body: OrgDomainUpsertSchema },
    }, async (request, reply) => handle(reply, async () => ({ domain: await upsertOrgDomain(request.userId, request.params.orgId, request.body) })));

    app.get('/v1/orgs/:orgId/invites', { ...auth, schema: { params: orgIdParam } }, async (request, reply) => handle(reply, async () => ({
        invites: await listOrgInvites(request.userId, request.params.orgId),
    })));

    app.post('/v1/orgs/:orgId/invites', {
        ...auth,
        schema: { params: orgIdParam, body: OrgInviteCreateSchema },
    }, async (request, reply) => handle(reply, async () => ({ invite: await createOrgInvite(request.userId, request.params.orgId, request.body) })));

    app.delete('/v1/orgs/:orgId/invites/:inviteId', {
        ...auth,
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
        ...auth,
        schema: { params: orgIdParam, body: OrgServiceMemberAddSchema },
    }, async (request, reply) => handle(reply, async () => ({ member: await addOrgServiceMember(request.userId, request.params.orgId, request.body) })));

    app.post('/v1/orgs/:orgId/members/backfill-domain', {
        ...auth,
        schema: { params: orgIdParam },
    }, async (request, reply) => handle(reply, () => backfillOrgDomainMembers(request.userId, request.params.orgId)));

    app.patch('/v1/orgs/:orgId/members/:accountId', {
        ...auth,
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
        ...auth,
        schema: { params: orgIdParam, body: OrgSessionShareCreateSchema },
    }, async (request, reply) => handle(reply, async () => ({ share: await shareSessionWithOrg(request.userId, request.params.orgId, request.body) })));

    app.delete('/v1/orgs/:orgId/sessions/:sessionId', {
        ...auth,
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
}
