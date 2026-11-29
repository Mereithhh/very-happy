/**
 * B-994 Artifacts v2 public link routes (specs/2026-11-artifacts-v2.md §5).
 *
 *   GET /v2/public/artifact-links/:linkId         plaintext view (the server decrypts)
 *   GET /v2/public/artifact-links/:linkId/status  `{ ok, version }`, polled every 10 s
 *
 * No account: the secret from the URL fragment arrives in `x-share-secret`;
 * Authorization is never read. Same headers and two-tier per-IP limits as the
 * session links (`/v1/public/share-links`): a request budget, and a much
 * smaller budget for misses (enumeration guard).
 */
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AGENT_ARTIFACT_SHARE_SECRET_HEADER } from '@slopus/happy-wire';
import type { Fastify } from '../types';
import { allowAuthRequest } from '@/app/auth/authRateLimiter';
import { clientIp, clientRateLimitKey } from '../clientIp';
import { AgentArtifactError, agentArtifactErrorReply } from '@/app/agentArtifacts/agentArtifactErrors';
import {
    agentArtifactPublicView,
    recordAgentArtifactShareLinkAccess,
    resolveAgentArtifactPublicLink,
} from '@/app/agentArtifacts/agentArtifactShareLinks';
import { applyShareLinkHeaders } from './sessionShareLinkRoutes';

const PUBLIC_RATE = { max: 240, windowMs: 60_000 };
const PUBLIC_MISS_RATE = { max: 20, windowMs: 10 * 60_000 };

type Resolved = Awaited<ReturnType<typeof resolveAgentArtifactPublicLink>>;

async function withPublicLink(request: FastifyRequest, reply: FastifyReply, work: (resolved: Resolved) => Promise<unknown>) {
    applyShareLinkHeaders(reply);
    const ipKey = clientRateLimitKey(request);
    if (!(await allowAuthRequest(`agent-artifact-link:ip:${ipKey}`, PUBLIC_RATE))) {
        return reply.code(429).header('retry-after', '60').send({ error: 'too_many_requests' });
    }
    const linkId = (request.params as { linkId?: unknown }).linkId;
    const secret = request.headers[AGENT_ARTIFACT_SHARE_SECRET_HEADER];
    try {
        if (typeof linkId !== 'string' || linkId.length < 1 || linkId.length > 128
            || typeof secret !== 'string' || secret.length < 20 || secret.length > 128) {
            throw new AgentArtifactError('agent_artifact_share_link_not_found');
        }
        return await work(await resolveAgentArtifactPublicLink(linkId, secret));
    } catch (error) {
        if (error instanceof AgentArtifactError && error.code === 'agent_artifact_share_link_not_found'
            && !(await allowAuthRequest(`agent-artifact-link:miss:${ipKey}`, PUBLIC_MISS_RATE))) {
            return reply.code(429).header('retry-after', '600').send({ error: 'too_many_requests' });
        }
        const mapped = agentArtifactErrorReply(error);
        if (mapped) return reply.code(mapped.status).send(mapped.body);
        throw error;
    }
}

export function agentArtifactPublicRoutes(app: Fastify) {
    app.get('/v2/public/artifact-links/:linkId', async (request, reply) =>
        withPublicLink(request, reply, async (resolved) => {
            const view = await agentArtifactPublicView(resolved);
            const userAgent = typeof request.headers['user-agent'] === 'string' ? request.headers['user-agent'] : null;
            await recordAgentArtifactShareLinkAccess(resolved.link.id, { ip: clientIp(request), userAgent });
            return view;
        }));

    // A poll is not an open: it only says whether the link still serves, and which version.
    app.get('/v2/public/artifact-links/:linkId/status', async (request, reply) =>
        withPublicLink(request, reply, async (resolved) => ({ ok: true, version: resolved.version })));
}
