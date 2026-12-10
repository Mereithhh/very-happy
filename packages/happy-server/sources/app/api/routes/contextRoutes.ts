import { z } from 'zod';
import { CONTEXT_INDEX_SLUG, ContextDocPutSchema } from '@slopus/happy-wire';
import type { Fastify } from '../types';
import { OrgError } from '@/app/orgs/errors';
import {
    deleteContextDoc,
    getContextDoc,
    getEffectiveContext,
    listContextDocs,
    listContextRevisions,
    putContextDoc,
} from '@/app/context/contextStore';

const slugParam = z.object({ slug: z.string().min(1).max(64) });
const orgIdParam = z.object({ orgId: z.string().min(1).max(128) });
const orgSlugParam = z.object({ orgId: z.string().min(1).max(128), slug: z.string().min(1).max(64) });

export function contextRoutes(app: Fastify) {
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

    // List all readable personal + org context documents
    app.get('/v1/context', auth, async (request, reply) => handle(reply, async () => ({
        docs: await listContextDocs(request.userId),
    })));

    // Effective 3-layer merged context for daemon cross-harness injection
    app.get('/v1/context/effective', {
        ...auth,
        schema: {
            querystring: z.object({
                orgId: z.string().min(1).max(128).optional(),
                roomId: z.string().min(1).max(128).optional(),
            }).optional(),
        },
    }, async (request, reply) => handle(reply, () => getEffectiveContext(request.userId, {
        orgId: request.query?.orgId,
        roomId: request.query?.roomId,
    })));

    // Personal Global Context (index & sub-docs)
    app.get('/v1/context/personal', auth, async (request, reply) => handle(reply, async () => ({
        doc: await getContextDoc(request.userId, 'personal', request.userId, CONTEXT_INDEX_SLUG),
    })));
    app.put('/v1/context/personal', { ...auth, schema: { body: ContextDocPutSchema } }, async (request, reply) => handle(reply, async () => ({
        doc: await putContextDoc(request.userId, 'personal', request.userId, CONTEXT_INDEX_SLUG, request.body),
    })));
    app.get('/v1/context/personal/revisions', auth, async (request, reply) => handle(reply, async () => ({
        revisions: await listContextRevisions(request.userId, 'personal', request.userId, CONTEXT_INDEX_SLUG),
    })));

    app.get('/v1/context/personal/:slug', { ...auth, schema: { params: slugParam } }, async (request, reply) => handle(reply, async () => ({
        doc: await getContextDoc(request.userId, 'personal', request.userId, request.params.slug),
    })));
    app.put('/v1/context/personal/:slug', { ...auth, schema: { params: slugParam, body: ContextDocPutSchema } }, async (request, reply) => handle(reply, async () => ({
        doc: await putContextDoc(request.userId, 'personal', request.userId, request.params.slug, request.body),
    })));
    app.delete('/v1/context/personal/:slug', { ...auth, schema: { params: slugParam } }, async (request, reply) => handle(reply, async () => {
        await deleteContextDoc(request.userId, 'personal', request.userId, request.params.slug);
        return { ok: true };
    }));
    app.get('/v1/context/personal/:slug/revisions', { ...auth, schema: { params: slugParam } }, async (request, reply) => handle(reply, async () => ({
        revisions: await listContextRevisions(request.userId, 'personal', request.userId, request.params.slug),
    })));

    // Org Context (index & sub-docs)
    app.get('/v1/context/orgs/:orgId', { ...auth, schema: { params: orgIdParam } }, async (request, reply) => handle(reply, async () => ({
        doc: await getContextDoc(request.userId, 'org', request.params.orgId, CONTEXT_INDEX_SLUG),
    })));
    app.put('/v1/context/orgs/:orgId', { ...auth, schema: { params: orgIdParam, body: ContextDocPutSchema } }, async (request, reply) => handle(reply, async () => ({
        doc: await putContextDoc(request.userId, 'org', request.params.orgId, CONTEXT_INDEX_SLUG, request.body),
    })));
    app.get('/v1/context/orgs/:orgId/revisions', { ...auth, schema: { params: orgIdParam } }, async (request, reply) => handle(reply, async () => ({
        revisions: await listContextRevisions(request.userId, 'org', request.params.orgId, CONTEXT_INDEX_SLUG),
    })));

    app.get('/v1/context/orgs/:orgId/:slug', { ...auth, schema: { params: orgSlugParam } }, async (request, reply) => handle(reply, async () => ({
        doc: await getContextDoc(request.userId, 'org', request.params.orgId, request.params.slug),
    })));
    app.put('/v1/context/orgs/:orgId/:slug', { ...auth, schema: { params: orgSlugParam, body: ContextDocPutSchema } }, async (request, reply) => handle(reply, async () => ({
        doc: await putContextDoc(request.userId, 'org', request.params.orgId, request.params.slug, request.body),
    })));
    app.delete('/v1/context/orgs/:orgId/:slug', { ...auth, schema: { params: orgSlugParam } }, async (request, reply) => handle(reply, async () => {
        await deleteContextDoc(request.userId, 'org', request.params.orgId, request.params.slug);
        return { ok: true };
    }));
    app.get('/v1/context/orgs/:orgId/:slug/revisions', { ...auth, schema: { params: orgSlugParam } }, async (request, reply) => handle(reply, async () => ({
        revisions: await listContextRevisions(request.userId, 'org', request.params.orgId, request.params.slug),
    })));
}
