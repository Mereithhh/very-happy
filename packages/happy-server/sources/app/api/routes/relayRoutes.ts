import { z } from 'zod';
import { db } from '@/storage/db';
import { Fastify } from '../types';
import { POLL_ROUTE_OPTIONS } from '../utils/healthRoute';
import { RELAY_ASSIGNMENT_TTL_MS, relayFeatureConfig } from '@/app/relay/relayConfig';
import { relayRegistry } from '@/app/relay/relayRegistry';
import { signRelayToken } from '@/app/relay/relayToken';
import { ServerRelayClaimRequestSchema } from '@/app/relay/relaySchemas';

async function ownsMachine(accountId: string, machineId: string): Promise<boolean> {
    return !!await db.machine.findFirst({ where: { id: machineId, accountId }, select: { id: true } });
}

async function ownsSession(accountId: string, sessionId: string): Promise<boolean> {
    return !!await db.session.findFirst({ where: { id: sessionId, accountId }, select: { id: true } });
}

export function relayRoutes(app: Fastify) {
    app.get('/v1/relays', { ...POLL_ROUTE_OPTIONS, preHandler: app.authenticate }, async (_request, reply) => {
        const config = relayFeatureConfig();
        return reply.send({
            enabled: config.enabled,
            candidates: config.enabled ? config.candidates : [],
            assignmentTtlMs: RELAY_ASSIGNMENT_TTL_MS,
        });
    });

    app.post('/v1/relays/machines/:machineId/claim', {
        ...POLL_ROUTE_OPTIONS,
        preHandler: app.authenticate,
        schema: {
            params: z.object({ machineId: z.string().min(1).max(256) }),
            body: ServerRelayClaimRequestSchema,
        },
    }, async (request, reply) => {
        const config = relayFeatureConfig();
        if (!config.enabled || !config.tokenSecret) return reply.code(404).send({ error: 'relay_not_configured' });
        const { machineId } = request.params as { machineId: string };
        if (!await ownsMachine(request.userId, machineId)) return reply.code(404).send({ error: 'machine_not_found' });
        const candidate = config.candidates.find((item) => item.id === request.body.relayId);
        if (!candidate) return reply.code(400).send({ error: 'unknown_relay' });
        await relayRegistry.claim({
            accountId: request.userId,
            machineId,
            relayId: candidate.id,
            probes: request.body.probes,
        });
        const signed = signRelayToken({
            secret: config.tokenSecret,
            accountId: request.userId,
            relayId: candidate.id,
            machineId,
            clientType: 'machine',
        });
        return reply.send({
            assignment: {
                relayId: candidate.id,
                url: candidate.url,
                region: candidate.region,
                ...signed,
            },
        });
    });

    app.get('/v1/relays/machines/:machineId', {
        preHandler: app.authenticate,
        schema: { params: z.object({ machineId: z.string().min(1).max(256) }) },
    }, async (request, reply) => {
        const config = relayFeatureConfig();
        if (!config.enabled || !config.tokenSecret) return reply.send({ assignment: null });
        const { machineId } = request.params as { machineId: string };
        if (!await ownsMachine(request.userId, machineId)) return reply.code(404).send({ error: 'machine_not_found' });
        const lease = await relayRegistry.get(request.userId, machineId);
        if (!lease) return reply.send({ assignment: null });
        const candidate = config.candidates.find((item) => item.id === lease.relayId);
        // During a blue-green overlap the other release may know a newly added
        // relay id that this slot does not. Do not delete shared state from an
        // older config; the TTL/new claim is the only cross-version-safe owner.
        if (!candidate) return reply.send({ assignment: null });
        const signed = signRelayToken({
            secret: config.tokenSecret,
            accountId: request.userId,
            relayId: candidate.id,
            machineId,
            clientType: 'web',
            // B-1009: only a login-session token gets one, so the relay can vouch for its messages.
            loginSessionId: request.authLoginSessionId,
        });
        return reply.send({
            assignment: {
                relayId: candidate.id,
                url: candidate.url,
                region: candidate.region,
                ...signed,
            },
        });
    });

    app.get('/v1/relays/sessions/:sessionId/machines/:machineId', {
        preHandler: app.authenticate,
        schema: {
            params: z.object({
                sessionId: z.string().min(1).max(256),
                machineId: z.string().min(1).max(256),
            }),
        },
    }, async (request, reply) => {
        const config = relayFeatureConfig();
        if (!config.enabled || !config.tokenSecret) return reply.send({ assignment: null });
        const { sessionId, machineId } = request.params as { sessionId: string; machineId: string };
        const [hasSession, hasMachine] = await Promise.all([
            ownsSession(request.userId, sessionId),
            ownsMachine(request.userId, machineId),
        ]);
        if (!hasSession || !hasMachine) return reply.code(404).send({ error: 'session_or_machine_not_found' });
        const lease = await relayRegistry.get(request.userId, machineId);
        if (!lease) return reply.send({ assignment: null });
        const candidate = config.candidates.find((item) => item.id === lease.relayId);
        if (!candidate) return reply.send({ assignment: null });
        const signed = signRelayToken({
            secret: config.tokenSecret,
            accountId: request.userId,
            relayId: candidate.id,
            machineId,
            sessionId,
            clientType: 'session',
        });
        return reply.send({
            assignment: {
                relayId: candidate.id,
                url: candidate.url,
                region: candidate.region,
                ...signed,
            },
        });
    });
}
