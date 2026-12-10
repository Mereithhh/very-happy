import {
    MAX_ORG_ROOM_CHAIN_DEPTH,
    ORG_ROOM_MAX_DISPATCHES_PER_MINUTE,
    parseRoomMentions,
    selectOrgAgentMachine,
    type OrgAgentCreate,
    type OrgAgentHarness,
    type OrgAgentOfflinePolicy,
    type OrgAgentPermissionTier,
    type OrgAgentUpdate,
    type OrgAgentView,
    type OrgDaemonDispatchPayload,
    type OrgRoomCreate,
    type OrgRoomDetailView,
    type OrgRoomDispatchStatus,
    type OrgRoomDispatchView,
    type OrgRoomMessagePost,
    type OrgRoomMessageView,
    type OrgRoomParticipantAdd,
    type OrgRoomParticipantView,
    type OrgRoomSummaryView,
    type OrgRoomVisibility,
} from '@slopus/happy-wire';
import { db } from '@/storage/db';
import { inTx, type Tx } from '@/storage/inTx';
import { displayNameOf, identitiesOf } from '@/app/social/accountDirectory';
import { eventRouter } from '@/app/events/eventRouter';
import { dispatchDeviceEventPush } from '@/app/push/pushDispatch';
import { OrgError, requireOrg } from './errors';
import { isOrgAdminRole, requireActiveOrgMember } from './orgStore';

const ROOM_PUSH_THROTTLE_MS = 30_000;
const ROOM_PUSH_THROTTLE_MAX = 2_000;
const roomPushLastSent = new Map<string, number>();

function allowRoomPush(userId: string, roomId: string, now = Date.now()): boolean {
    const key = `${userId}:${roomId}`;
    const last = roomPushLastSent.get(key) ?? 0;
    if (now - last < ROOM_PUSH_THROTTLE_MS) return false;
    if (roomPushLastSent.size >= ROOM_PUSH_THROTTLE_MAX) {
        const oldest = roomPushLastSent.keys().next().value;
        if (oldest !== undefined) roomPushLastSent.delete(oldest);
    }
    roomPushLastSent.set(key, now);
    return true;
}

async function notifyRoomPush(opts: {
    roomId: string;
    roomName: string;
    orgSlug: string;
    excludeAccountId?: string | null;
    senderLabel: string;
    preview: string;
    mentionedOwners?: Array<{ ownerAccountId: string; handle: string }>;
}): Promise<void> {
    try {
        const url = `/org/${encodeURIComponent(opts.orgSlug)}/rooms/${encodeURIComponent(opts.roomId)}`;
        const snippet = opts.preview.replace(/\s+/g, ' ').trim().slice(0, 140);
        const notified = new Set<string>();
        if (opts.excludeAccountId) notified.add(opts.excludeAccountId);

        // High-priority push for mentioned agent owners
        for (const m of opts.mentionedOwners ?? []) {
            if (notified.has(m.ownerAccountId)) continue;
            notified.add(m.ownerAccountId);
            if (!allowRoomPush(m.ownerAccountId, opts.roomId)) continue;
            void dispatchDeviceEventPush({
                userId: m.ownerAccountId,
                title: `#${opts.roomName} · @${m.handle}`,
                body: `${opts.senderLabel}: ${snippet}`,
                data: { kind: 'org_room', orgSlug: opts.orgSlug, roomId: opts.roomId, url },
            }).catch(() => {});
        }

        // Throttled push for other human participants in the room
        const humans = await db.orgRoomParticipant.findMany({
            where: { roomId: opts.roomId, kind: 'human', accountId: { not: null } },
            select: { accountId: true },
        });
        for (const h of humans) {
            const uid = h.accountId;
            if (!uid || notified.has(uid)) continue;
            notified.add(uid);
            if (!allowRoomPush(uid, opts.roomId)) continue;
            void dispatchDeviceEventPush({
                userId: uid,
                title: `#${opts.roomName}`,
                body: `${opts.senderLabel}: ${snippet}`,
                data: { kind: 'org_room', orgSlug: opts.orgSlug, roomId: opts.roomId, url },
            }).catch(() => {});
        }
    } catch {
        // Push delivery is best-effort.
    }
}

function parseMachineIds(raw: unknown): string[] {
    if (!Array.isArray(raw)) return [];
    return raw.filter((v): v is string => typeof v === 'string' && v.length > 0);
}

function slugifyRoomName(name: string): string {
    const base = name
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 32);
    if (base.length >= 3) return base;
    return `room-${Math.random().toString(36).slice(2, 8)}`;
}

async function resolveRoomAccess(accountId: string, roomId: string) {
    const room = await db.orgRoom.findUnique({
        where: { id: roomId },
        include: { org: { select: { id: true, slug: true, name: true } } },
    });
    requireOrg(room && !room.archivedAt, 'room_not_found', 404);
    const member = await requireActiveOrgMember(accountId, room.orgId);
    if (room.visibility === 'private' && !isOrgAdminRole(member.role)) {
        const participant = await db.orgRoomParticipant.findUnique({
            where: { roomId_accountId: { roomId: room.id, accountId } },
            select: { id: true },
        });
        requireOrg(participant, 'room_access_denied', 403);
    }
    return { room, member };
}

async function broadcastRoomEvent(
    orgId: string,
    roomId: string,
    visibility: string,
    kind: 'message' | 'dispatch' | 'participant',
    payload: unknown,
    meta?: { orgSlug?: string; roomName?: string },
) {
    try {
        let recipients: string[];
        if (visibility === 'private') {
            const rows = await db.orgRoomParticipant.findMany({
                where: { roomId, kind: 'human', accountId: { not: null } },
                select: { accountId: true },
            });
            recipients = rows.map(r => r.accountId!).filter(Boolean);
        } else {
            const rows = await db.organizationMember.findMany({
                where: { orgId, status: 'active' },
                select: { accountId: true },
            });
            recipients = rows.map(r => r.accountId);
        }
        const timestamp = Date.now();
        for (const userId of recipients) {
            eventRouter.emitEphemeral({
                userId,
                payload: {
                    type: 'org-room-event',
                    orgId,
                    ...(meta?.orgSlug ? { orgSlug: meta.orgSlug } : {}),
                    roomId,
                    ...(meta?.roomName ? { roomName: meta.roomName } : {}),
                    kind,
                    payload,
                    timestamp,
                },
                recipientFilter: { type: 'user-scoped-only' },
            });
        }
    } catch {
        // Real-time fanout is best-effort; messages are persisted in DB.
    }
}

function notifyDaemonDispatch(ownerAccountId: string, machineId: string, dispatchId: string, roomId: string, agentId: string) {
    try {
        eventRouter.emitEphemeral({
            userId: ownerAccountId,
            payload: { type: 'org-room-dispatch', dispatchId, roomId, agentId, machineId, timestamp: Date.now() },
            recipientFilter: { type: 'machine-scoped-only', machineId },
        });
    } catch {
        // Daemon fallback poll will pick it up.
    }
}

// ---- Org Agents (Multi-Host Pool) ----

async function enrichAgents(rows: Array<{
    id: string;
    orgId: string;
    ownerAccountId: string;
    handle: string;
    displayName: string;
    description: string | null;
    harness: string;
    model: string | null;
    directory: string | null;
    machineIds: unknown;
    offlinePolicy: string;
    permissionTier: string;
    enabled: boolean;
    createdAt: Date;
    updatedAt: Date;
}>): Promise<OrgAgentView[]> {
    if (rows.length === 0) return [];
    const ownerIds = [...new Set(rows.map(r => r.ownerAccountId))];
    const [accounts, identMap, activeMachines] = await Promise.all([
        db.account.findMany({
            where: { id: { in: ownerIds } },
            select: { id: true, firstName: true, lastName: true, username: true },
        }),
        identitiesOf(ownerIds),
        db.machine.findMany({
            where: { accountId: { in: ownerIds }, active: true },
            select: { id: true, accountId: true },
        }),
    ]);
    const acctMap = new Map(accounts.map(a => [a.id, a]));
    const onlineByOwner = new Map<string, Set<string>>();
    for (const m of activeMachines) {
        let set = onlineByOwner.get(m.accountId);
        if (!set) { set = new Set(); onlineByOwner.set(m.accountId, set); }
        set.add(m.id);
    }
    return rows.map(r => {
        const machineIds = parseMachineIds(r.machineIds);
        const onlineSet = onlineByOwner.get(r.ownerAccountId) ?? new Set<string>();
        const routing = selectOrgAgentMachine({
            preferredMachineIds: machineIds,
            offlinePolicy: r.offlinePolicy as OrgAgentOfflinePolicy,
            onlineMachineIds: onlineSet,
        });
        const acct = acctMap.get(r.ownerAccountId) ?? { firstName: null, lastName: null, username: null };
        return {
            id: r.id,
            orgId: r.orgId,
            ownerAccountId: r.ownerAccountId,
            ownerDisplayName: displayNameOf(acct, identMap.get(r.ownerAccountId)),
            handle: r.handle,
            displayName: r.displayName,
            description: r.description,
            harness: r.harness as OrgAgentHarness,
            model: r.model,
            directory: r.directory,
            machineIds,
            offlinePolicy: r.offlinePolicy as OrgAgentOfflinePolicy,
            permissionTier: r.permissionTier as OrgAgentPermissionTier,
            enabled: r.enabled,
            online: routing.status === 'queued' && routing.machineId !== null,
            activeMachineId: routing.status === 'queued' ? routing.machineId : null,
            createdAt: r.createdAt.getTime(),
            updatedAt: r.updatedAt.getTime(),
        };
    });
}

export async function createOrgAgent(accountId: string, orgId: string, input: OrgAgentCreate): Promise<OrgAgentView> {
    await requireActiveOrgMember(accountId, orgId);
    const handle = input.handle.toLowerCase();
    const dup = await db.orgAgent.findUnique({ where: { orgId_handle: { orgId, handle } }, select: { id: true } });
    requireOrg(!dup, 'agent_handle_taken', 409);

    const machineIds = [...new Set(input.machineIds ?? [])];
    if (machineIds.length > 0) {
        const owned = await db.machine.findMany({
            where: { id: { in: machineIds }, accountId },
            select: { id: true },
        });
        requireOrg(owned.length === machineIds.length, 'machine_not_owned', 400);
    }

    const created = await db.orgAgent.create({
        data: {
            orgId,
            ownerAccountId: accountId,
            handle,
            displayName: input.displayName,
            description: input.description ?? null,
            harness: input.harness ?? 'claude',
            model: input.model ?? null,
            directory: input.directory ?? null,
            machineIds,
            offlinePolicy: input.offlinePolicy ?? 'fallback',
            permissionTier: input.permissionTier ?? 'owner_gated',
            enabled: true,
        },
    });
    return (await enrichAgents([created]))[0];
}

export async function listOrgAgents(accountId: string, orgId: string): Promise<OrgAgentView[]> {
    await requireActiveOrgMember(accountId, orgId);
    const rows = await db.orgAgent.findMany({
        where: { orgId },
        orderBy: [{ enabled: 'desc' }, { handle: 'asc' }],
    });
    return enrichAgents(rows);
}

export async function updateOrgAgent(accountId: string, orgId: string, agentId: string, input: OrgAgentUpdate): Promise<OrgAgentView> {
    const member = await requireActiveOrgMember(accountId, orgId);
    const agent = await db.orgAgent.findFirst({ where: { id: agentId, orgId } });
    requireOrg(agent, 'agent_not_found', 404);
    requireOrg(agent.ownerAccountId === accountId || isOrgAdminRole(member.role), 'forbidden', 403);

    if (input.machineIds !== undefined) {
        const unique = [...new Set(input.machineIds)];
        if (unique.length > 0) {
            const owned = await db.machine.findMany({
                where: { id: { in: unique }, accountId: agent.ownerAccountId },
                select: { id: true },
            });
            requireOrg(owned.length === unique.length, 'machine_not_owned', 400);
        }
    }

    const updated = await db.orgAgent.update({
        where: { id: agent.id },
        data: {
            ...(input.displayName !== undefined ? { displayName: input.displayName } : {}),
            ...(input.description !== undefined ? { description: input.description } : {}),
            ...(input.harness !== undefined ? { harness: input.harness } : {}),
            ...(input.model !== undefined ? { model: input.model } : {}),
            ...(input.directory !== undefined ? { directory: input.directory } : {}),
            ...(input.machineIds !== undefined ? { machineIds: [...new Set(input.machineIds)] } : {}),
            ...(input.offlinePolicy !== undefined ? { offlinePolicy: input.offlinePolicy } : {}),
            ...(input.permissionTier !== undefined ? { permissionTier: input.permissionTier } : {}),
            ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        },
    });
    return (await enrichAgents([updated]))[0];
}

export async function deleteOrgAgent(accountId: string, orgId: string, agentId: string): Promise<void> {
    const member = await requireActiveOrgMember(accountId, orgId);
    const agent = await db.orgAgent.findFirst({ where: { id: agentId, orgId } });
    requireOrg(agent, 'agent_not_found', 404);
    requireOrg(agent.ownerAccountId === accountId || isOrgAdminRole(member.role), 'forbidden', 403);
    await db.orgAgent.delete({ where: { id: agent.id } });
}

// ---- Org Rooms (Mixed Human×Agent Chat) ----

export async function createOrgRoom(accountId: string, orgId: string, input: OrgRoomCreate): Promise<OrgRoomSummaryView> {
    await requireActiveOrgMember(accountId, orgId);
    const slug = input.slug?.toLowerCase() ?? slugifyRoomName(input.name);
    const dup = await db.orgRoom.findUnique({ where: { orgId_slug: { orgId, slug } }, select: { id: true } });
    requireOrg(!dup, 'room_slug_taken', 409);

    const agentIds = [...new Set(input.agentIds ?? [])];
    const memberAccountIds = [...new Set([accountId, ...(input.memberAccountIds ?? [])])];

    const room = await inTx(async (tx) => {
        const created = await tx.orgRoom.create({
            data: {
                orgId,
                slug,
                name: input.name,
                description: input.description ?? null,
                visibility: input.visibility ?? 'org',
                createdByAccountId: accountId,
            },
        });
        for (const uid of memberAccountIds) {
            const m = await tx.organizationMember.findUnique({ where: { orgId_accountId: { orgId, accountId: uid } } });
            if (!m || m.status !== 'active') continue;
            await tx.orgRoomParticipant.create({
                data: { roomId: created.id, kind: 'human', accountId: uid, addedByAccountId: accountId },
            });
        }
        if (agentIds.length > 0) {
            const agents = await tx.orgAgent.findMany({ where: { id: { in: agentIds }, orgId, enabled: true } });
            for (const a of agents) {
                await tx.orgRoomParticipant.create({
                    data: { roomId: created.id, kind: 'agent', agentId: a.id, addedByAccountId: accountId },
                });
            }
        }
        return created;
    });

    const list = await listOrgRooms(accountId, orgId);
    return list.find(r => r.id === room.id)!;
}

export async function listOrgRooms(accountId: string, orgId: string): Promise<OrgRoomSummaryView[]> {
    const member = await requireActiveOrgMember(accountId, orgId);
    const rooms = await db.orgRoom.findMany({
        where: { orgId, archivedAt: null },
        include: {
            participants: {
                include: { agent: { select: { handle: true } } },
            },
            messages: {
                orderBy: { seq: 'desc' },
                take: 1,
                select: { body: true, createdAt: true },
            },
        },
        orderBy: { updatedAt: 'desc' },
    });

    const visible = rooms.filter(r => {
        if (r.visibility === 'org' || isOrgAdminRole(member.role)) return true;
        return r.participants.some(p => p.kind === 'human' && p.accountId === accountId);
    });

    return visible.map(r => {
        const myPart = r.participants.find(p => p.kind === 'human' && p.accountId === accountId);
        const unreadCount = myPart ? Math.max(0, r.lastMessageSeq - myPart.lastReadSeq) : 0;
        return {
            id: r.id,
            orgId: r.orgId,
            slug: r.slug,
            name: r.name,
            description: r.description,
            visibility: r.visibility as OrgRoomVisibility,
            participantCount: r.participants.length,
            agentHandles: r.participants.filter(p => p.kind === 'agent' && p.agent).map(p => p.agent!.handle),
            lastMessageSeq: r.lastMessageSeq,
            unreadCount,
            lastMessageAt: r.messages[0]?.createdAt.getTime() ?? null,
            lastMessagePreview: r.messages[0]?.body.slice(0, 120) ?? null,
            createdAt: r.createdAt.getTime(),
        };
    });
}

export async function markOrgRoomRead(accountId: string, roomId: string, seq?: number): Promise<{ ok: true; lastReadSeq: number }> {
    const { room } = await resolveRoomAccess(accountId, roomId);
    const targetSeq = Math.min(room.lastMessageSeq, seq ?? room.lastMessageSeq);
    const existing = await db.orgRoomParticipant.findUnique({
        where: { roomId_accountId: { roomId: room.id, accountId } },
        select: { id: true, lastReadSeq: true },
    });
    const nextSeq = Math.max(existing?.lastReadSeq ?? 0, targetSeq);
    if (existing) {
        if (nextSeq > existing.lastReadSeq) {
            await db.orgRoomParticipant.update({
                where: { id: existing.id },
                data: { lastReadSeq: nextSeq },
            });
        }
    } else {
        await db.orgRoomParticipant.create({
            data: {
                roomId: room.id,
                kind: 'human',
                accountId,
                addedByAccountId: accountId,
                lastReadSeq: nextSeq,
            },
        });
    }
    return { ok: true, lastReadSeq: nextSeq };
}

async function hydrateMessages(
    messages: Array<{
        id: string;
        roomId: string;
        seq: number;
        senderKind: string;
        senderAccountId: string | null;
        senderAgentId: string | null;
        body: string;
        mentions: unknown;
        replyToMessageId: string | null;
        linkedSessionId: string | null;
        chainDepth: number;
        createdAt: Date;
    }>,
): Promise<OrgRoomMessageView[]> {
    if (messages.length === 0) return [];
    const acctIds = [...new Set(messages.map(m => m.senderAccountId).filter((v): v is string => !!v))];
    const agentIds = [...new Set(messages.map(m => m.senderAgentId).filter((v): v is string => !!v))];
    const [accounts, identMap, agents] = await Promise.all([
        acctIds.length > 0
            ? db.account.findMany({ where: { id: { in: acctIds } }, select: { id: true, firstName: true, lastName: true, username: true } })
            : Promise.resolve([]),
        identitiesOf(acctIds),
        agentIds.length > 0
            ? db.orgAgent.findMany({ where: { id: { in: agentIds } }, select: { id: true, handle: true, displayName: true } })
            : Promise.resolve([]),
    ]);
    const acctMap = new Map(accounts.map(a => [a.id, a]));
    const agentMap = new Map(agents.map(a => [a.id, a]));

    return messages.map(m => {
        let senderName = 'System';
        let senderHandle: string | null = null;
        if (m.senderKind === 'human' && m.senderAccountId) {
            const acct = acctMap.get(m.senderAccountId) ?? { firstName: null, lastName: null, username: null };
            senderName = displayNameOf(acct, identMap.get(m.senderAccountId));
            senderHandle = acct.username ?? identMap.get(m.senderAccountId)?.handle ?? null;
        } else if (m.senderKind === 'agent' && m.senderAgentId) {
            const ag = agentMap.get(m.senderAgentId);
            senderName = ag?.displayName ?? 'Agent';
            senderHandle = ag?.handle ?? null;
        }
        return {
            id: m.id,
            roomId: m.roomId,
            seq: m.seq,
            senderKind: m.senderKind as 'human' | 'agent' | 'system',
            senderAccountId: m.senderAccountId,
            senderAgentId: m.senderAgentId,
            senderName,
            senderHandle,
            body: m.body,
            mentions: Array.isArray(m.mentions) ? m.mentions.filter((v): v is string => typeof v === 'string') : [],
            replyToMessageId: m.replyToMessageId,
            linkedSessionId: m.linkedSessionId,
            chainDepth: m.chainDepth,
            createdAt: m.createdAt.getTime(),
        };
    });
}

export async function getOrgRoomDetail(accountId: string, roomId: string, limit = 80, afterSeq?: number): Promise<OrgRoomDetailView> {
    const { room } = await resolveRoomAccess(accountId, roomId);
    const [participantsRaw, messagesRaw, dispatchesRaw] = await Promise.all([
        db.orgRoomParticipant.findMany({
            where: { roomId: room.id },
            include: { agent: true },
            orderBy: { joinedAt: 'asc' },
        }),
        db.orgRoomMessage.findMany({
            where: { roomId: room.id, ...(afterSeq !== undefined ? { seq: { gt: afterSeq } } : {}) },
            orderBy: { seq: afterSeq !== undefined ? 'asc' : 'desc' },
            take: Math.min(200, Math.max(1, limit)),
        }),
        db.orgRoomDispatch.findMany({
            where: {
                roomId: room.id,
                OR: [
                    { status: { in: ['queued', 'offline_queued', 'claimed', 'running'] } },
                    { status: { in: ['failed', 'timed_out'] }, updatedAt: { gte: new Date(Date.now() - 30 * 60_000) } },
                ],
            },
            include: { agent: { select: { handle: true, displayName: true } } },
            orderBy: { createdAt: 'desc' },
            take: 20,
        }),
    ]);

    const orderedMessages = afterSeq !== undefined ? messagesRaw : [...messagesRaw].reverse();
    const humanIds = participantsRaw.filter(p => p.kind === 'human' && p.accountId).map(p => p.accountId!);
    const agentRows = participantsRaw.filter(p => p.kind === 'agent' && p.agent).map(p => p.agent!);
    const [accounts, identMap, enrichedAgents, messages] = await Promise.all([
        humanIds.length > 0
            ? db.account.findMany({ where: { id: { in: humanIds } }, select: { id: true, firstName: true, lastName: true, username: true } })
            : Promise.resolve([]),
        identitiesOf(humanIds),
        enrichAgents(agentRows),
        hydrateMessages(orderedMessages),
    ]);
    const acctMap = new Map(accounts.map(a => [a.id, a]));
    const agentViewMap = new Map(enrichedAgents.map(a => [a.id, a]));

    const participants: OrgRoomParticipantView[] = participantsRaw.map(p => {
        if (p.kind === 'agent' && p.agentId) {
            const av = agentViewMap.get(p.agentId);
            return {
                id: p.id,
                kind: 'agent',
                accountId: av?.ownerAccountId ?? null,
                agentId: p.agentId,
                displayName: av?.displayName ?? 'Agent',
                handle: av?.handle ?? null,
                boundSessionId: p.boundSessionId,
                boundMachineId: p.boundMachineId,
                online: av?.online ?? false,
                permissionTier: av?.permissionTier,
                harness: av?.harness,
                joinedAt: p.joinedAt.getTime(),
            };
        }
        const acct = p.accountId ? (acctMap.get(p.accountId) ?? { firstName: null, lastName: null, username: null }) : { firstName: null, lastName: null, username: null };
        const ident = p.accountId ? identMap.get(p.accountId) : undefined;
        return {
            id: p.id,
            kind: 'human',
            accountId: p.accountId,
            agentId: null,
            displayName: displayNameOf(acct, ident),
            handle: acct.username ?? ident?.handle ?? null,
            boundSessionId: null,
            boundMachineId: null,
            online: true,
            joinedAt: p.joinedAt.getTime(),
        };
    });

    const activeDispatches: OrgRoomDispatchView[] = dispatchesRaw.map(d => ({
        id: d.id,
        roomId: d.roomId,
        orgId: d.orgId,
        agentId: d.agentId,
        agentHandle: d.agent.handle,
        agentDisplayName: d.agent.displayName,
        ownerAccountId: d.ownerAccountId,
        triggerMessageId: d.triggerMessageId,
        targetMachineId: d.targetMachineId,
        sessionId: d.sessionId,
        status: d.status as OrgRoomDispatchStatus,
        chainDepth: d.chainDepth,
        error: d.error,
        replyMessageId: d.replyMessageId,
        createdAt: d.createdAt.getTime(),
        updatedAt: d.updatedAt.getTime(),
    }));

    const lastMsg = messages[messages.length - 1];
    return {
        room: {
            id: room.id,
            orgId: room.orgId,
            slug: room.slug,
            name: room.name,
            description: room.description,
            visibility: room.visibility as OrgRoomVisibility,
            participantCount: participants.length,
            agentHandles: participants.filter(p => p.kind === 'agent' && p.handle).map(p => p.handle!),
            lastMessageSeq: room.lastMessageSeq,
            lastMessageAt: lastMsg?.createdAt ?? null,
            lastMessagePreview: lastMsg?.body.slice(0, 120) ?? null,
            createdAt: room.createdAt.getTime(),
        },
        participants,
        messages,
        activeDispatches,
    };
}

export async function addOrgRoomParticipant(accountId: string, roomId: string, input: OrgRoomParticipantAdd): Promise<void> {
    const { room } = await resolveRoomAccess(accountId, roomId);
    if (input.kind === 'human') {
        await requireActiveOrgMember(input.accountId, room.orgId);
        await db.orgRoomParticipant.upsert({
            where: { roomId_accountId: { roomId: room.id, accountId: input.accountId } },
            create: { roomId: room.id, kind: 'human', accountId: input.accountId, addedByAccountId: accountId },
            update: {},
        });
    } else {
        const agent = await db.orgAgent.findFirst({ where: { id: input.agentId, orgId: room.orgId, enabled: true } });
        requireOrg(agent, 'agent_not_found', 404);
        await db.orgRoomParticipant.upsert({
            where: { roomId_agentId: { roomId: room.id, agentId: agent.id } },
            create: { roomId: room.id, kind: 'agent', agentId: agent.id, addedByAccountId: accountId },
            update: {},
        });
    }
    await broadcastRoomEvent(room.orgId, room.id, room.visibility, 'participant', { action: 'added' }, { orgSlug: room.org.slug, roomName: room.name });
}

export async function removeOrgRoomParticipant(accountId: string, roomId: string, participantId: string): Promise<void> {
    const { room, member } = await resolveRoomAccess(accountId, roomId);
    const p = await db.orgRoomParticipant.findFirst({ where: { id: participantId, roomId: room.id }, include: { agent: true } });
    requireOrg(p, 'participant_not_found', 404);
    const allowed = isOrgAdminRole(member.role) ||
        p.accountId === accountId ||
        p.addedByAccountId === accountId ||
        p.agent?.ownerAccountId === accountId;
    requireOrg(allowed, 'forbidden', 403);
    await db.orgRoomParticipant.delete({ where: { id: p.id } });
    await broadcastRoomEvent(room.orgId, room.id, room.visibility, 'participant', { action: 'removed', participantId: p.id }, { orgSlug: room.org.slug, roomName: room.name });
}

async function nextRoomSeq(tx: Tx, roomId: string): Promise<number> {
    const last = await tx.orgRoomMessage.findFirst({
        where: { roomId },
        orderBy: { seq: 'desc' },
        select: { seq: true },
    });
    return (last?.seq ?? 0) + 1;
}

async function enqueueMentionDispatchesTx(
    tx: Tx,
    room: { id: string; orgId: string; visibility: string },
    triggerMessageId: string,
    mentions: string[],
    parentDepth: number,
    senderAgentId: string | null,
    addedByAccountId: string,
): Promise<{
    dispatches: Array<{ id: string; ownerAccountId: string; targetMachineId: string | null; agentId: string; status: OrgRoomDispatchStatus; handle: string; displayName: string }>;
    systemNote: string | null;
}> {
    if (mentions.length === 0) return { dispatches: [], systemNote: null };

    // Resolve mentioned enabled OrgAgents in this org (excluding self-mention to prevent self-loop)
    const agents = await tx.orgAgent.findMany({
        where: { orgId: room.orgId, handle: { in: mentions }, enabled: true },
    });
    const targets = agents.filter(a => a.id !== senderAgentId);
    if (targets.length === 0) return { dispatches: [], systemNote: null };

    const nextDepth = parentDepth + 1;
    if (nextDepth > MAX_ORG_ROOM_CHAIN_DEPTH) {
        return {
            dispatches: [],
            systemNote: `Mention dispatch halted: max agent-to-agent chain depth (${MAX_ORG_ROOM_CHAIN_DEPTH}) reached for ${targets.map(t => `@${t.handle}`).join(', ')}. A human member can @mention to continue.`,
        };
    }

    // Per-room rate limit
    const oneMinAgo = new Date(Date.now() - 60_000);
    const recentCount = await tx.orgRoomDispatch.count({
        where: { roomId: room.id, createdAt: { gte: oneMinAgo } },
    });
    if (recentCount >= ORG_ROOM_MAX_DISPATCHES_PER_MINUTE) {
        return {
            dispatches: [],
            systemNote: `Room agent dispatch rate limit reached (${ORG_ROOM_MAX_DISPATCHES_PER_MINUTE}/min). Please wait a moment before triggering more agents.`,
        };
    }

    const dispatches: Array<{ id: string; ownerAccountId: string; targetMachineId: string | null; agentId: string; status: OrgRoomDispatchStatus; handle: string; displayName: string }> = [];
    for (const agent of targets) {
        // Ensure agent is a room participant (auto-join in org-visible rooms; in private rooms must already be a participant)
        let participant = await tx.orgRoomParticipant.findUnique({
            where: { roomId_agentId: { roomId: room.id, agentId: agent.id } },
        });
        if (!participant) {
            if (room.visibility === 'private') continue;
            participant = await tx.orgRoomParticipant.create({
                data: { roomId: room.id, kind: 'agent', agentId: agent.id, addedByAccountId },
            });
        }

        const activeMachines = await tx.machine.findMany({
            where: { accountId: agent.ownerAccountId, active: true },
            select: { id: true },
        });
        const routing = selectOrgAgentMachine({
            preferredMachineIds: parseMachineIds(agent.machineIds),
            offlinePolicy: agent.offlinePolicy as OrgAgentOfflinePolicy,
            onlineMachineIds: new Set(activeMachines.map(m => m.id)),
            boundMachineId: participant.boundMachineId,
        });

        const dispatch = await tx.orgRoomDispatch.create({
            data: {
                roomId: room.id,
                orgId: room.orgId,
                agentId: agent.id,
                ownerAccountId: agent.ownerAccountId,
                triggerMessageId,
                targetMachineId: routing.machineId,
                sessionId: routing.reusedBound ? participant.boundSessionId : null,
                status: routing.status,
                chainDepth: nextDepth,
            },
        });
        dispatches.push({
            id: dispatch.id,
            ownerAccountId: agent.ownerAccountId,
            targetMachineId: routing.machineId,
            agentId: agent.id,
            status: routing.status,
            handle: agent.handle,
            displayName: agent.displayName,
        });
    }
    return { dispatches, systemNote: null };
}

export async function postOrgRoomMessage(
    accountId: string,
    roomId: string,
    input: OrgRoomMessagePost,
): Promise<{ message: OrgRoomMessageView; dispatches: OrgRoomDispatchView[] }> {
    const { room } = await resolveRoomAccess(accountId, roomId);
    const mentions = parseRoomMentions(input.body);

    const result = await inTx(async (tx) => {
        const seq = await nextRoomSeq(tx, room.id);
        // Ensure human sender is recorded as participant and has read up to this message
        await tx.orgRoomParticipant.upsert({
            where: { roomId_accountId: { roomId: room.id, accountId } },
            create: { roomId: room.id, kind: 'human', accountId, addedByAccountId: accountId, lastReadSeq: seq },
            update: { lastReadSeq: seq },
        });
        const msg = await tx.orgRoomMessage.create({
            data: {
                roomId: room.id,
                seq,
                senderKind: 'human',
                senderAccountId: accountId,
                body: input.body,
                mentions,
                replyToMessageId: input.replyToMessageId ?? null,
                linkedSessionId: input.linkedSessionId ?? null,
                chainDepth: 0,
            },
        });
        const { dispatches, systemNote } = await enqueueMentionDispatchesTx(tx, room, msg.id, mentions, 0, null, accountId);
        let sysMsg = null;
        let finalSeq = seq;
        if (systemNote) {
            const sysSeq = await nextRoomSeq(tx, room.id);
            finalSeq = sysSeq;
            sysMsg = await tx.orgRoomMessage.create({
                data: {
                    roomId: room.id,
                    seq: sysSeq,
                    senderKind: 'system',
                    body: systemNote,
                    mentions: [],
                    replyToMessageId: msg.id,
                    chainDepth: 0,
                },
            });
        }
        await tx.orgRoom.update({ where: { id: room.id }, data: { lastMessageSeq: finalSeq, updatedAt: new Date() } });
        if (finalSeq > seq) {
            await tx.orgRoomParticipant.updateMany({
                where: { roomId: room.id, accountId },
                data: { lastReadSeq: finalSeq },
            });
        }
        return { msg, dispatches, sysMsg };
    });

    const roomMeta = { orgSlug: room.org.slug, roomName: room.name };
    const [hydrated] = await hydrateMessages([result.msg]);
    await broadcastRoomEvent(room.orgId, room.id, room.visibility, 'message', hydrated, roomMeta);
    if (result.sysMsg) {
        const [sysHydrated] = await hydrateMessages([result.sysMsg]);
        await broadcastRoomEvent(room.orgId, room.id, room.visibility, 'message', sysHydrated, roomMeta);
    }
    void notifyRoomPush({
        roomId: room.id,
        roomName: room.name,
        orgSlug: room.org.slug,
        excludeAccountId: accountId,
        senderLabel: hydrated.senderName,
        preview: hydrated.body,
        mentionedOwners: result.dispatches.map(d => ({ ownerAccountId: d.ownerAccountId, handle: d.handle })),
    });

    const dispatchViews: OrgRoomDispatchView[] = result.dispatches.map(d => ({
        id: d.id,
        roomId: room.id,
        orgId: room.orgId,
        agentId: d.agentId,
        agentHandle: d.handle,
        agentDisplayName: d.displayName,
        ownerAccountId: d.ownerAccountId,
        triggerMessageId: result.msg.id,
        targetMachineId: d.targetMachineId,
        sessionId: null,
        status: d.status,
        chainDepth: 1,
        error: null,
        replyMessageId: null,
        createdAt: Date.now(),
        updatedAt: Date.now(),
    }));

    for (const d of result.dispatches) {
        if (d.status === 'queued' && d.targetMachineId) {
            notifyDaemonDispatch(d.ownerAccountId, d.targetMachineId, d.id, room.id, d.agentId);
        }
        await broadcastRoomEvent(room.orgId, room.id, room.visibility, 'dispatch', dispatchViews.find(v => v.id === d.id));
    }

    return { message: hydrated, dispatches: dispatchViews };
}

export async function retryOrgRoomDispatch(
    accountId: string,
    roomId: string,
    dispatchId: string,
): Promise<OrgRoomDispatchView> {
    const { room } = await resolveRoomAccess(accountId, roomId);
    const existing = await db.orgRoomDispatch.findFirst({
        where: { id: dispatchId, roomId: room.id },
        include: { agent: true },
    });
    requireOrg(existing, 'dispatch_not_found', 404);
    requireOrg(
        existing.status === 'failed' || existing.status === 'timed_out',
        'dispatch_not_retryable',
        409,
    );
    requireOrg(existing.agent.enabled, 'agent_disabled', 400);

    const participant = await db.orgRoomParticipant.findUnique({
        where: { roomId_agentId: { roomId: room.id, agentId: existing.agentId } },
    });
    const activeMachines = await db.machine.findMany({
        where: { accountId: existing.agent.ownerAccountId, active: true },
        select: { id: true },
    });
    const routing = selectOrgAgentMachine({
        preferredMachineIds: parseMachineIds(existing.agent.machineIds),
        offlinePolicy: existing.agent.offlinePolicy as OrgAgentOfflinePolicy,
        onlineMachineIds: new Set(activeMachines.map(m => m.id)),
        boundMachineId: participant?.boundMachineId ?? null,
    });

    const updated = await db.orgRoomDispatch.update({
        where: { id: existing.id },
        data: {
            targetMachineId: routing.machineId,
            sessionId: routing.reusedBound ? (participant?.boundSessionId ?? null) : null,
            status: routing.status,
            error: null,
        },
    });

    const view: OrgRoomDispatchView = {
        id: updated.id,
        roomId: updated.roomId,
        orgId: updated.orgId,
        agentId: updated.agentId,
        agentHandle: existing.agent.handle,
        agentDisplayName: existing.agent.displayName,
        ownerAccountId: updated.ownerAccountId,
        triggerMessageId: updated.triggerMessageId,
        targetMachineId: updated.targetMachineId,
        sessionId: updated.sessionId,
        status: updated.status as OrgRoomDispatchStatus,
        chainDepth: updated.chainDepth,
        error: updated.error,
        replyMessageId: updated.replyMessageId,
        createdAt: updated.createdAt.getTime(),
        updatedAt: updated.updatedAt.getTime(),
    };

    if (view.status === 'queued' && view.targetMachineId) {
        notifyDaemonDispatch(view.ownerAccountId, view.targetMachineId, view.id, room.id, view.agentId);
    }
    await broadcastRoomEvent(room.orgId, room.id, room.visibility, 'dispatch', view, { orgSlug: room.org.slug, roomName: room.name });
    return view;
}

// ---- Daemon Dispatch Endpoints (WS-woken + lightweight preflight fallback) ----

export async function claimOrgRoomDispatches(accountId: string, machineId: string): Promise<OrgDaemonDispatchPayload[]> {
    // Fast single-query read-only preflight so idle 15 s daemon polls cost ~0 DB load.
    const [preflight] = await db.$queryRaw<Array<{ has_work: boolean }>>`
        SELECT EXISTS (
            SELECT 1 FROM "OrgRoomDispatch"
            WHERE "ownerAccountId" = ${accountId}
              AND "status" IN ('queued', 'offline_queued')
        ) AS has_work`;
    if (!preflight?.has_work) return [];

    const machine = await db.machine.findFirst({ where: { id: machineId, accountId }, select: { id: true } });
    requireOrg(machine, 'machine_not_found', 404);

    const claimed = await inTx(async (tx) => {
        const candidates = await tx.orgRoomDispatch.findMany({
            where: { ownerAccountId: accountId, status: { in: ['queued', 'offline_queued'] } },
            include: {
                agent: true,
                room: { include: { org: { select: { slug: true } } } },
            },
            orderBy: { createdAt: 'asc' },
            take: 10,
        });
        const accepted: typeof candidates = [];
        for (const d of candidates) {
            const preferred = parseMachineIds(d.agent.machineIds);
            const eligible =
                d.targetMachineId === machineId ||
                (d.status === 'offline_queued' && (
                    preferred.length === 0 ||
                    (d.agent.offlinePolicy === 'queue' ? preferred[0] === machineId : preferred.includes(machineId))
                ));
            if (!eligible) continue;
            const res = await tx.orgRoomDispatch.updateMany({
                where: { id: d.id, status: { in: ['queued', 'offline_queued'] } },
                data: { status: 'claimed', targetMachineId: machineId, claimedAt: new Date() },
            });
            if (res.count === 1) accepted.push(d);
        }
        return accepted;
    });

    if (claimed.length === 0) return [];

    const payloads: OrgDaemonDispatchPayload[] = [];
    for (const d of claimed) {
        const [participant, triggerRaw, recentRaw] = await Promise.all([
            db.orgRoomParticipant.findUnique({ where: { roomId_agentId: { roomId: d.roomId, agentId: d.agentId } } }),
            db.orgRoomMessage.findUnique({ where: { id: d.triggerMessageId } }),
            db.orgRoomMessage.findMany({ where: { roomId: d.roomId }, orderBy: { seq: 'desc' }, take: 15 }),
        ]);
        if (!triggerRaw) continue;
        const [trigger] = await hydrateMessages([triggerRaw]);
        const recent = await hydrateMessages([...recentRaw].reverse());
        payloads.push({
            dispatchId: d.id,
            orgId: d.orgId,
            orgSlug: d.room.org.slug,
            roomId: d.roomId,
            roomName: d.room.name,
            agentId: d.agentId,
            agentHandle: d.agent.handle,
            agentDisplayName: d.agent.displayName,
            harness: d.agent.harness as OrgAgentHarness,
            model: d.agent.model,
            directory: d.agent.directory,
            permissionTier: d.agent.permissionTier as OrgAgentPermissionTier,
            boundSessionId: participant?.boundSessionId ?? null,
            boundMachineId: participant?.boundMachineId ?? null,
            triggerMessage: {
                id: trigger.id,
                seq: trigger.seq,
                senderName: trigger.senderName,
                senderKind: trigger.senderKind,
                body: trigger.body,
                createdAt: trigger.createdAt,
            },
            recentMessages: recent.map(m => ({
                seq: m.seq,
                senderName: m.senderName,
                senderKind: m.senderKind,
                body: m.body,
                createdAt: m.createdAt,
            })),
            chainDepth: d.chainDepth,
        });
    }
    return payloads;
}

export async function bindOrgRoomDispatchSession(
    accountId: string,
    dispatchId: string,
    sessionId: string,
    machineId: string,
): Promise<{ ok: true }> {
    const dispatch = await db.orgRoomDispatch.findUnique({
        where: { id: dispatchId },
        include: { room: { select: { id: true, orgId: true, visibility: true } }, agent: { select: { handle: true, displayName: true } } },
    });
    requireOrg(dispatch && dispatch.ownerAccountId === accountId, 'dispatch_not_found', 404);
    const session = await db.session.findFirst({ where: { id: sessionId, accountId }, select: { id: true } });
    requireOrg(session, 'session_not_found', 404);

    await inTx(async (tx) => {
        await tx.orgRoomDispatch.update({
            where: { id: dispatch.id },
            data: { status: 'running', sessionId, targetMachineId: machineId },
        });
        await tx.orgRoomParticipant.updateMany({
            where: { roomId: dispatch.roomId, agentId: dispatch.agentId },
            data: { boundSessionId: sessionId, boundMachineId: machineId },
        });
    });

    await broadcastRoomEvent(dispatch.room.orgId, dispatch.room.id, dispatch.room.visibility, 'dispatch', {
        id: dispatch.id,
        roomId: dispatch.roomId,
        orgId: dispatch.orgId,
        agentId: dispatch.agentId,
        agentHandle: dispatch.agent.handle,
        agentDisplayName: dispatch.agent.displayName,
        ownerAccountId: dispatch.ownerAccountId,
        triggerMessageId: dispatch.triggerMessageId,
        targetMachineId: machineId,
        sessionId,
        status: 'running',
        chainDepth: dispatch.chainDepth,
        error: null,
        replyMessageId: null,
        createdAt: dispatch.createdAt.getTime(),
        updatedAt: Date.now(),
    });
    return { ok: true };
}

export async function completeOrgRoomDispatch(
    accountId: string,
    dispatchId: string,
    input: { replyBody?: string; linkedSessionId?: string; error?: string },
): Promise<{ message: OrgRoomMessageView | null; alreadyCompleted: boolean }> {
    const dispatch = await db.orgRoomDispatch.findUnique({
        where: { id: dispatchId },
        include: {
            room: { select: { id: true, orgId: true, name: true, visibility: true, org: { select: { slug: true } } } },
            agent: { select: { id: true, handle: true, displayName: true } },
        },
    });
    requireOrg(dispatch && dispatch.ownerAccountId === accountId, 'dispatch_not_found', 404);

    // Idempotent: if already completed/replied (e.g. via org_room_post MCP tool), never double-post
    if (dispatch.status === 'completed' && dispatch.replyMessageId) {
        const existing = await db.orgRoomMessage.findUnique({ where: { id: dispatch.replyMessageId } });
        const hydrated = existing ? (await hydrateMessages([existing]))[0] : null;
        return { message: hydrated, alreadyCompleted: true };
    }

    if (input.error) {
        await db.orgRoomDispatch.update({
            where: { id: dispatch.id },
            data: { status: 'failed', error: input.error.slice(0, 500), finishedAt: new Date() },
        });
        await broadcastRoomEvent(dispatch.room.orgId, dispatch.room.id, dispatch.room.visibility, 'dispatch', {
            id: dispatch.id,
            roomId: dispatch.roomId,
            orgId: dispatch.orgId,
            agentId: dispatch.agentId,
            agentHandle: dispatch.agent.handle,
            agentDisplayName: dispatch.agent.displayName,
            ownerAccountId: dispatch.ownerAccountId,
            triggerMessageId: dispatch.triggerMessageId,
            targetMachineId: dispatch.targetMachineId,
            sessionId: input.linkedSessionId ?? dispatch.sessionId,
            status: 'failed',
            chainDepth: dispatch.chainDepth,
            error: input.error.slice(0, 500),
            replyMessageId: null,
            createdAt: dispatch.createdAt.getTime(),
            updatedAt: Date.now(),
        });
        return { message: null, alreadyCompleted: false };
    }

    const body = input.replyBody?.trim() ?? '';
    const mentions = parseRoomMentions(body);
    const linkedSessionId = input.linkedSessionId ?? dispatch.sessionId ?? null;

    const txRes = await inTx(async (tx) => {
        const fresh = await tx.orgRoomDispatch.findUnique({ where: { id: dispatch.id } });
        if (!fresh || fresh.status === 'completed') {
            return { alreadyCompleted: true as const, msg: null, dispatches: [], sysMsg: null };
        }
        if (!body) {
            await tx.orgRoomDispatch.update({
                where: { id: dispatch.id },
                data: { status: 'completed', finishedAt: new Date() },
            });
            return { alreadyCompleted: false as const, msg: null, dispatches: [], sysMsg: null };
        }
        const seq = await nextRoomSeq(tx, dispatch.roomId);
        const msg = await tx.orgRoomMessage.create({
            data: {
                roomId: dispatch.roomId,
                seq,
                senderKind: 'agent',
                senderAccountId: accountId,
                senderAgentId: dispatch.agentId,
                body,
                mentions,
                replyToMessageId: dispatch.triggerMessageId,
                linkedSessionId,
                chainDepth: dispatch.chainDepth,
            },
        });
        await tx.orgRoomDispatch.update({
            where: { id: dispatch.id },
            data: { status: 'completed', replyMessageId: msg.id, sessionId: linkedSessionId, finishedAt: new Date() },
        });

        // Agent-to-agent @mention chaining (guarded by MAX_ORG_ROOM_CHAIN_DEPTH)
        const { dispatches, systemNote } = await enqueueMentionDispatchesTx(
            tx,
            dispatch.room,
            msg.id,
            mentions,
            dispatch.chainDepth,
            dispatch.agentId,
            accountId,
        );
        let sysMsg = null;
        let finalSeq = seq;
        if (systemNote) {
            const sysSeq = await nextRoomSeq(tx, dispatch.roomId);
            finalSeq = sysSeq;
            sysMsg = await tx.orgRoomMessage.create({
                data: {
                    roomId: dispatch.roomId,
                    seq: sysSeq,
                    senderKind: 'system',
                    body: systemNote,
                    mentions: [],
                    replyToMessageId: msg.id,
                    chainDepth: dispatch.chainDepth,
                },
            });
        }
        await tx.orgRoom.update({ where: { id: dispatch.roomId }, data: { lastMessageSeq: finalSeq, updatedAt: new Date() } });
        return { alreadyCompleted: false as const, msg, dispatches, sysMsg };
    });

    if (txRes.alreadyCompleted) {
        return { message: null, alreadyCompleted: true };
    }

    const roomMeta = { orgSlug: dispatch.room.org.slug, roomName: dispatch.room.name };
    let hydrated: OrgRoomMessageView | null = null;
    if (txRes.msg) {
        hydrated = (await hydrateMessages([txRes.msg]))[0];
        await broadcastRoomEvent(dispatch.room.orgId, dispatch.room.id, dispatch.room.visibility, 'message', hydrated, roomMeta);
        void notifyRoomPush({
            roomId: dispatch.room.id,
            roomName: dispatch.room.name,
            orgSlug: dispatch.room.org.slug,
            excludeAccountId: null,
            senderLabel: `@${dispatch.agent.handle}`,
            preview: hydrated.body,
            mentionedOwners: txRes.dispatches.map(d => ({ ownerAccountId: d.ownerAccountId, handle: d.handle })),
        });
    }
    if (txRes.sysMsg) {
        const [sysHydrated] = await hydrateMessages([txRes.sysMsg]);
        await broadcastRoomEvent(dispatch.room.orgId, dispatch.room.id, dispatch.room.visibility, 'message', sysHydrated, roomMeta);
    }
    await broadcastRoomEvent(dispatch.room.orgId, dispatch.room.id, dispatch.room.visibility, 'dispatch', {
        id: dispatch.id,
        roomId: dispatch.roomId,
        orgId: dispatch.orgId,
        agentId: dispatch.agentId,
        agentHandle: dispatch.agent.handle,
        agentDisplayName: dispatch.agent.displayName,
        ownerAccountId: dispatch.ownerAccountId,
        triggerMessageId: dispatch.triggerMessageId,
        targetMachineId: dispatch.targetMachineId,
        sessionId: linkedSessionId,
        status: 'completed',
        chainDepth: dispatch.chainDepth,
        error: null,
        replyMessageId: txRes.msg?.id ?? null,
        createdAt: dispatch.createdAt.getTime(),
        updatedAt: Date.now(),
    });
    for (const d of txRes.dispatches) {
        if (d.status === 'queued' && d.targetMachineId) {
            notifyDaemonDispatch(d.ownerAccountId, d.targetMachineId, d.id, dispatch.roomId, d.agentId);
        }
    }
    return { message: hydrated, alreadyCompleted: false };
}

/** Called by `org_room_post` MCP tool from inside a bound room session. */
export async function postOrgRoomMessageFromSession(
    accountId: string,
    sessionId: string,
    input: { roomId?: string; body: string },
): Promise<{ message: OrgRoomMessageView }> {
    const participant = await db.orgRoomParticipant.findFirst({
        where: {
            kind: 'agent',
            boundSessionId: sessionId,
            ...(input.roomId ? { roomId: input.roomId } : {}),
            agent: { ownerAccountId: accountId },
        },
        include: { agent: true, room: { include: { org: { select: { slug: true } } } } },
    });
    requireOrg(participant && participant.agent, 'session_not_in_org_room', 404);

    // If there is an active dispatch for this room+agent, complete it idempotently so daemon fallback won't double-post
    const activeDispatch = await db.orgRoomDispatch.findFirst({
        where: {
            roomId: participant.roomId,
            agentId: participant.agentId!,
            ownerAccountId: accountId,
            status: { in: ['claimed', 'running'] },
        },
        orderBy: { createdAt: 'desc' },
    });
    if (activeDispatch) {
        const res = await completeOrgRoomDispatch(accountId, activeDispatch.id, {
            replyBody: input.body,
            linkedSessionId: sessionId,
        });
        requireOrg(res.message, 'empty_reply', 400);
        return { message: res.message };
    }

    // Proactive agent post into its bound room (depth 1)
    const mentions = parseRoomMentions(input.body);
    const txRes = await inTx(async (tx) => {
        const seq = await nextRoomSeq(tx, participant.roomId);
        const msg = await tx.orgRoomMessage.create({
            data: {
                roomId: participant.roomId,
                seq,
                senderKind: 'agent',
                senderAccountId: accountId,
                senderAgentId: participant.agentId,
                body: input.body,
                mentions,
                linkedSessionId: sessionId,
                chainDepth: 1,
            },
        });
        const { dispatches, systemNote } = await enqueueMentionDispatchesTx(
            tx,
            participant.room,
            msg.id,
            mentions,
            1,
            participant.agentId,
            accountId,
        );
        let sysMsg = null;
        let finalSeq = seq;
        if (systemNote) {
            const sysSeq = await nextRoomSeq(tx, participant.roomId);
            finalSeq = sysSeq;
            sysMsg = await tx.orgRoomMessage.create({
                data: {
                    roomId: participant.roomId,
                    seq: sysSeq,
                    senderKind: 'system',
                    body: systemNote,
                    mentions: [],
                    replyToMessageId: msg.id,
                    chainDepth: 1,
                },
            });
        }
        await tx.orgRoom.update({ where: { id: participant.roomId }, data: { lastMessageSeq: finalSeq, updatedAt: new Date() } });
        return { msg, dispatches, sysMsg };
    });
    const roomMeta = { orgSlug: participant.room.org.slug, roomName: participant.room.name };
    const [hydrated] = await hydrateMessages([txRes.msg]);
    await broadcastRoomEvent(participant.room.orgId, participant.room.id, participant.room.visibility, 'message', hydrated, roomMeta);
    if (txRes.sysMsg) {
        const [sysHydrated] = await hydrateMessages([txRes.sysMsg]);
        await broadcastRoomEvent(participant.room.orgId, participant.room.id, participant.room.visibility, 'message', sysHydrated, roomMeta);
    }
    void notifyRoomPush({
        roomId: participant.room.id,
        roomName: participant.room.name,
        orgSlug: participant.room.org.slug,
        excludeAccountId: null,
        senderLabel: `@${participant.agent.handle}`,
        preview: hydrated.body,
        mentionedOwners: txRes.dispatches.map(d => ({ ownerAccountId: d.ownerAccountId, handle: d.handle })),
    });
    for (const d of txRes.dispatches) {
        if (d.status === 'queued' && d.targetMachineId) {
            notifyDaemonDispatch(d.ownerAccountId, d.targetMachineId, d.id, participant.roomId, d.agentId);
        }
    }
    return { message: hydrated };
}
