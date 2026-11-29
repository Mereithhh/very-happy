/**
 * B-994 Artifacts v2 owner routes (specs/2026-11-artifacts-v2.md「接口契约」).
 *
 *   GET/POST /v2/artifacts, GET/PATCH /v2/artifacts/:id, DELETE /v2/artifacts/:id (human only),
 *   GET/POST /v2/artifacts/:id/versions, GET /v2/artifacts/:id/versions/:version
 *   share links (human only): POST/GET /v2/artifacts/:id/share-links,
 *   DELETE /v2/artifacts/:id/share-links/:linkId, GET /v2/artifact-share-links
 *
 * Bodies are validated with the wire schemas here (not Fastify's validator) so
 * every failure is the wire's `{ error: 'agent_artifact_invalid' }`. The v1
 * `/v1/artifacts` routes are a different file and are not touched.
 */
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeAny, z } from 'zod';
import {
    AGENT_ARTIFACT_LIMITS,
    AgentArtifactCreateRequestSchema,
    AgentArtifactHeaderUpdateRequestSchema,
    AgentArtifactIdSchema,
    AgentArtifactListQuerySchema,
    AgentArtifactPublishRequestSchema,
    AgentArtifactShareLinkCreateRequestSchema,
} from '@slopus/happy-wire';
import type { Fastify } from '../types';
import { humanOnly } from '@/app/auth/ownerGuard';
import { AgentArtifactError, agentArtifactErrorReply } from '@/app/agentArtifacts/agentArtifactErrors';
import {
    createAgentArtifact,
    deleteAgentArtifact,
    getAgentArtifact,
    getAgentArtifactVersion,
    listAgentArtifacts,
    listAgentArtifactVersions,
    publishAgentArtifactVersion,
    updateAgentArtifactHeader,
} from '@/app/agentArtifacts/agentArtifactStore';
import {
    createAgentArtifactShareLink,
    listAccountAgentArtifactShareLinks,
    listAgentArtifactShareLinks,
    revokeAgentArtifactShareLink,
} from '@/app/agentArtifacts/agentArtifactShareLinks';
import {
    buildAgentArtifactDeleteUpdate,
    buildAgentArtifactShareLinkUpdate,
    buildAgentArtifactUpdate,
    emitAgentArtifactUpdate,
} from '@/app/agentArtifacts/agentArtifactEvents';

const base64Chars = (bytes: number) => Math.ceil(bytes / 3) * 4;
/** A publish carries one body bundle (≤ 8 MB) plus a header and a DEK, base64 in JSON. */
export const AGENT_ARTIFACT_WRITE_BODY_LIMIT = base64Chars(AGENT_ARTIFACT_LIMITS.bodyCipherBytes)
    + base64Chars(AGENT_ARTIFACT_LIMITS.headerCipherBytes)
    + base64Chars(AGENT_ARTIFACT_LIMITS.dataKeyBytes)
    + 16 * 1024;
const SMALL_BODY_LIMIT = base64Chars(AGENT_ARTIFACT_LIMITS.headerCipherBytes) + 4 * 1024;

function parse<S extends ZodTypeAny>(schema: S, value: unknown): z.infer<S> {
    const parsed = schema.safeParse(value ?? {});
    if (!parsed.success) throw new AgentArtifactError('agent_artifact_invalid');
    return parsed.data;
}

/** A malformed id can never name an artifact of this account. */
function artifactId(request: FastifyRequest): string {
    const id = (request.params as { id?: unknown }).id;
    if (!AgentArtifactIdSchema.safeParse(id).success) throw new AgentArtifactError('agent_artifact_not_found');
    return id as string;
}

function versionParam(request: FastifyRequest): number {
    const raw = (request.params as { version?: unknown }).version;
    const version = typeof raw === 'string' && /^[1-9][0-9]{0,8}$/.test(raw) ? Number(raw) : NaN;
    if (!Number.isSafeInteger(version)) throw new AgentArtifactError('agent_artifact_version_not_found');
    return version;
}

async function handle(reply: FastifyReply, work: () => Promise<unknown>) {
    try {
        return await work();
    } catch (error) {
        const mapped = agentArtifactErrorReply(error);
        if (mapped) return reply.code(mapped.status).send(mapped.body);
        throw error;
    }
}

/** Fastify's own 400 / 413 (malformed JSON, over the body limit) in the wire's codes. */
function routeErrorHandler(error: { statusCode?: number; code?: string }, _request: FastifyRequest, reply: FastifyReply) {
    if (error.statusCode === 413 || error.code === 'FST_ERR_CTP_BODY_TOO_LARGE') {
        return reply.code(413).send({ error: 'agent_artifact_too_large' });
    }
    if (error.statusCode === 400 || error.statusCode === 415) {
        return reply.code(400).send({ error: 'agent_artifact_invalid' });
    }
    throw error;
}

export function agentArtifactRoutes(app: Fastify) {
    const auth = { preHandler: app.authenticate, errorHandler: routeErrorHandler };
    const human = (route: string) => ({ preHandler: [app.authenticate, humanOnly(route)], errorHandler: routeErrorHandler });

    app.get('/v2/artifacts', auth, async (request, reply) => handle(reply, async () =>
        listAgentArtifacts(request.userId, parse(AgentArtifactListQuerySchema, request.query))));

    app.post('/v2/artifacts', { ...auth, bodyLimit: AGENT_ARTIFACT_WRITE_BODY_LIMIT }, async (request, reply) => handle(reply, async () => {
        const result = await createAgentArtifact(request.userId, parse(AgentArtifactCreateRequestSchema, request.body));
        if (result.created) {
            await emitAgentArtifactUpdate(request.userId, (seq, id) => buildAgentArtifactUpdate(result.artifact, result.version, seq, id));
        }
        return result;
    }));

    app.get('/v2/artifacts/:id', auth, async (request, reply) => handle(reply, async () =>
        getAgentArtifact(request.userId, artifactId(request))));

    app.patch('/v2/artifacts/:id', { ...auth, bodyLimit: SMALL_BODY_LIMIT }, async (request, reply) => handle(reply, async () => {
        const id = artifactId(request);
        const artifact = await updateAgentArtifactHeader(request.userId, id, parse(AgentArtifactHeaderUpdateRequestSchema, request.body));
        await emitAgentArtifactUpdate(request.userId, (seq, updateId) => buildAgentArtifactUpdate(artifact, undefined, seq, updateId));
        return artifact;
    }));

    // D3: agents never delete artifacts; deleting is the signed-in person's, on the Web.
    app.delete('/v2/artifacts/:id', human('agent_artifact.delete'), async (request, reply) => handle(reply, async () => {
        const id = artifactId(request);
        await deleteAgentArtifact(request.userId, id);
        await emitAgentArtifactUpdate(request.userId, (seq, updateId) => buildAgentArtifactDeleteUpdate(id, seq, updateId));
        return { ok: true };
    }));

    app.post('/v2/artifacts/:id/versions', { ...auth, bodyLimit: AGENT_ARTIFACT_WRITE_BODY_LIMIT }, async (request, reply) => handle(reply, async () => {
        const id = artifactId(request);
        const result = await publishAgentArtifactVersion(request.userId, id, parse(AgentArtifactPublishRequestSchema, request.body));
        await emitAgentArtifactUpdate(request.userId, (seq, updateId) => buildAgentArtifactUpdate(result.artifact, result.version, seq, updateId));
        return result;
    }));

    app.get('/v2/artifacts/:id/versions', auth, async (request, reply) => handle(reply, async () =>
        ({ items: await listAgentArtifactVersions(request.userId, artifactId(request)) })));

    app.get('/v2/artifacts/:id/versions/:version', auth, async (request, reply) => handle(reply, async () =>
        getAgentArtifactVersion(request.userId, artifactId(request), versionParam(request))));

    // ------------------------------------------------------------ share links (human only)

    app.post('/v2/artifacts/:id/share-links', { ...human('agent_artifact.share_link.create'), bodyLimit: 4 * 1024 }, async (request, reply) => handle(reply, async () => {
        const id = artifactId(request);
        const created = await createAgentArtifactShareLink(request.userId, id, parse(AgentArtifactShareLinkCreateRequestSchema, request.body));
        await emitAgentArtifactUpdate(request.userId, (seq, updateId) => buildAgentArtifactShareLinkUpdate(created.link, seq, updateId));
        reply.header('cache-control', 'no-store');
        return created;
    }));

    app.get('/v2/artifacts/:id/share-links', human('agent_artifact.share_link.list'), async (request, reply) => handle(reply, async () =>
        ({ items: await listAgentArtifactShareLinks(request.userId, artifactId(request)) })));

    app.delete('/v2/artifacts/:id/share-links/:linkId', human('agent_artifact.share_link.revoke'), async (request, reply) => handle(reply, async () => {
        const id = artifactId(request);
        const linkId = (request.params as { linkId?: unknown }).linkId;
        if (typeof linkId !== 'string' || linkId.length < 1 || linkId.length > 128) throw new AgentArtifactError('agent_artifact_share_link_not_found');
        const link = await revokeAgentArtifactShareLink(request.userId, id, linkId);
        await emitAgentArtifactUpdate(request.userId, (seq, updateId) => buildAgentArtifactShareLinkUpdate(link, seq, updateId));
        return { ok: true };
    }));

    app.get('/v2/artifact-share-links', human('agent_artifact.share_link.list_all'), async (request, reply) => handle(reply, async () =>
        ({ items: await listAccountAgentArtifactShareLinks(request.userId) })));
}
