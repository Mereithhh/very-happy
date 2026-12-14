import { ORG_POLICY_WORKER_VERSION } from '@slopus/happy-wire';
import { mayRun, externalIntakeFrozen, cancelRoomWork, canClaimWork, revokeWork, needsWorkerUpgrade, releaseAbandonedClaims } from './workPolicy';
import { roomAudience, roomReader, roomVisible, guestExpiry } from './roomAccess';
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
    CONTEXT_SLUG_PATTERN,
    evaluateHandoffPolicy,
    MAX_ORG_ROOM_CHAIN_DEPTH,
    ORG_ROOM_MAX_DISPATCHES_PER_MINUTE,
    parseRoomMentions,
    redactOrgSecrets,
    selectOrgAgentMachine,
    type MountedContextRef,
    type OrgAgentAcceptMode,
    type OrgAgentCallerScope,
    type OrgAgentCreate,
    type OrgAgentHarness,
    type OrgAgentOfflinePolicy,
    type OrgAgentPermissionTier,
    type OrgAgentUpdate,
    type OrgAgentView,
    type OrgAgentWorktreePolicy,
    type OrgApprovalStatus,
    type OrgDaemonDispatchPayload,
    type OrgDaemonRosterEntry,
    type OrgRoomBotReplyMode,
    type OrgRoomCreate,
    type OrgRoomDetailView,
    type OrgRoomDispatchPhase,
    type OrgRoomDispatchProgress,
    type OrgRoomDispatchStatus,
    type OrgRoomDispatchStepView,
    type OrgRoomDispatchTriggerReason,
    type OrgRoomDispatchView,
    type OrgRoomKind,
    type OrgRoomMentionTarget,
    type OrgRoomMessagePost,
    type OrgRoomMessageReactionView,
    type OrgRoomMessageView,
    type OrgRoomParticipantAdd,
    type OrgRoomParticipantsBatchAdd,
    type OrgRoomParticipantView,
    type OrgRoomSummaryView,
    type OrgRoomUpdate,
    type OrgRoomVisibility,
} from '@slopus/happy-wire';
import { db } from '@/storage/db';
import { afterTx, inTx, type Tx } from '@/storage/inTx';
import { displayNameOf, identitiesOf } from '@/app/social/accountDirectory';
import { eventRouter } from '@/app/events/eventRouter';
import { dispatchDeviceEventPush } from '@/app/push/pushDispatch';
import { getLocalFilesDir, isLocalStorage, putLocalFile, s3bucket, s3client } from '@/storage/files';
import { getCoordinationRedis } from '@/app/release/redisCoordination';
import { OrgError, requireOrg } from './errors';
import { admitTeamAgent, notifyHandoffStatus } from './teamStore';
import { isOrgAdminRole, requireActiveOrgMember } from './orgStore';

const ROOM_PUSH_THROTTLE_MS = 30_000;
const ROOM_MENTION_PUSH_THROTTLE_MS = 5_000;
const ROOM_PUSH_THROTTLE_MAX = 2_000;
const roomPushLastSent = new Map<string, number>();

interface DispatchLiveMeta {
    phase?: OrgRoomDispatchPhase;
    statusText?: string | null;
    steps: OrgRoomDispatchStepView[];
    triggeredByKind?: 'human' | 'agent' | 'system' | null;
    triggeredByHandle?: string | null;
    triggeredByName?: string | null;
    updatedAt: number;
}

const DISPATCH_META_MAX = 2_000;
const DISPATCH_META_TTL_MS = 30 * 60_000;
const DISPATCH_MAX_STEPS = 8;
const dispatchLiveMeta = new Map<string, DispatchLiveMeta>();

function recordDispatchMeta(
    dispatchId: string,
    patch: {
        phase?: OrgRoomDispatchPhase;
        statusText?: string | null;
        stepText?: string;
        triggeredByKind?: 'human' | 'agent' | 'system' | null;
        triggeredByHandle?: string | null;
        triggeredByName?: string | null;
        resetSteps?: boolean;
    },
): DispatchLiveMeta {
    const now = Date.now();
    const existing = dispatchLiveMeta.get(dispatchId);
    const base: DispatchLiveMeta = existing && !patch.resetSteps
        ? { ...existing, steps: [...existing.steps] }
        : { steps: [], updatedAt: now };
    if (patch.phase !== undefined) base.phase = patch.phase;
    if (patch.statusText !== undefined) base.statusText = patch.statusText;
    if (patch.triggeredByKind !== undefined) base.triggeredByKind = patch.triggeredByKind;
    if (patch.triggeredByHandle !== undefined) base.triggeredByHandle = patch.triggeredByHandle;
    if (patch.triggeredByName !== undefined) base.triggeredByName = patch.triggeredByName;
    if (patch.stepText) {
        const trimmed = patch.stepText.trim().slice(0, 240);
        const last = base.steps[base.steps.length - 1];
        if (trimmed && (!last || last.text !== trimmed)) {
            base.steps.push({ text: trimmed, phase: patch.phase ?? base.phase, at: now });
            if (base.steps.length > DISPATCH_MAX_STEPS) {
                base.steps = base.steps.slice(-DISPATCH_MAX_STEPS);
            }
        }
    }
    base.updatedAt = now;
    if (dispatchLiveMeta.size >= DISPATCH_META_MAX && !dispatchLiveMeta.has(dispatchId)) {
        const oldest = dispatchLiveMeta.keys().next().value;
        if (oldest !== undefined) dispatchLiveMeta.delete(oldest);
    }
    dispatchLiveMeta.set(dispatchId, base);
    // B-1046: Replicate live dispatch progress across replicas via coordination Redis when configured.
    const redis = getCoordinationRedis();
    if (redis) {
        void redis.set(
            `vh:org:dispatch_meta:${dispatchId}`,
            JSON.stringify(base),
            'PX',
            DISPATCH_META_TTL_MS,
        ).catch(() => {});
    }
    return base;
}

async function hydrateDispatchMetaFromRedis(dispatchIds: string[]): Promise<void> {
    if (dispatchIds.length === 0) return;
    const redis = getCoordinationRedis();
    if (!redis) return;
    try {
        const keys = dispatchIds.map((id) => `vh:org:dispatch_meta:${id}`);
        const rawList = await redis.mget(...keys);
        for (let i = 0; i < dispatchIds.length; i++) {
            const raw = rawList[i];
            if (!raw) continue;
            try {
                const parsed = JSON.parse(raw) as DispatchLiveMeta;
                if (parsed && typeof parsed.updatedAt === 'number' && Array.isArray(parsed.steps)) {
                    const local = dispatchLiveMeta.get(dispatchIds[i]);
                    if (!local || parsed.updatedAt > local.updatedAt) {
                        dispatchLiveMeta.set(dispatchIds[i], parsed);
                    }
                }
            } catch {
                // ignore malformed redis entry
            }
        }
    } catch {
        // best-effort multi-replica read
    }
}

function getDispatchMeta(dispatchId: string): DispatchLiveMeta | null {
    const meta = dispatchLiveMeta.get(dispatchId);
    if (!meta) return null;
    if (Date.now() - meta.updatedAt > DISPATCH_META_TTL_MS) {
        dispatchLiveMeta.delete(dispatchId);
        return null;
    }
    return meta;
}

function defaultPhaseForStatus(status: OrgRoomDispatchStatus): OrgRoomDispatchPhase {
    if (status === 'running') return 'thinking';
    return status;
}

function attachDispatchMeta(view: OrgRoomDispatchView): OrgRoomDispatchView {
    const meta = getDispatchMeta(view.id);
    if (!meta) {
        return { ...view, phase: view.phase ?? defaultPhaseForStatus(view.status) };
    }
    return {
        ...view,
        phase: view.phase ?? meta.phase ?? defaultPhaseForStatus(view.status),
        statusText: view.statusText !== undefined ? view.statusText : (meta.statusText ?? null),
        steps: view.steps ?? (meta.steps.length > 0 ? meta.steps : undefined),
        triggeredByKind: view.triggeredByKind ?? meta.triggeredByKind ?? null,
        triggeredByHandle: view.triggeredByHandle ?? meta.triggeredByHandle ?? null,
        triggeredByName: view.triggeredByName ?? meta.triggeredByName ?? null,
    };
}

async function allowRoomPush(userId: string, roomId: string, throttleMs = ROOM_PUSH_THROTTLE_MS, now = Date.now()): Promise<boolean> {
    const key = `${userId}:${roomId}:${throttleMs}`;
    const redis = getCoordinationRedis();
    if (redis) {
        try {
            const acquired = await redis.set(`vh:org:room_push:${key}`, '1', 'PX', throttleMs, 'NX');
            return acquired === 'OK';
        } catch {
            // Fall through to local throttle if Redis is temporarily unreachable
        }
    }
    const last = roomPushLastSent.get(key) ?? 0;
    if (now - last < throttleMs) return false;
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
    mentionedHumanIds?: string[];
    mentionAll?: boolean;
}): Promise<void> {
    try {
        const url = `/org/${encodeURIComponent(opts.orgSlug)}/rooms/${encodeURIComponent(opts.roomId)}`;
        const allowed = await roomAudience(opts.roomId);
        const snippet = opts.preview.replace(/\s+/g, ' ').trim().slice(0, 140);
        const notified = new Set<string>();
        if (opts.excludeAccountId) notified.add(opts.excludeAccountId);

        // High-priority push for directly @mentioned humans (short 5s throttle)
        for (const uid of opts.mentionedHumanIds ?? []) {
            if (!uid || !allowed.has(uid) || notified.has(uid)) continue;
            notified.add(uid);
            if (!(await allowRoomPush(uid, opts.roomId, ROOM_MENTION_PUSH_THROTTLE_MS))) continue;
            void dispatchDeviceEventPush({
                userId: uid,
                title: `#${opts.roomName} · @you`,
                body: `${opts.senderLabel}: ${snippet}`,
                data: { kind: 'org_room', orgSlug: opts.orgSlug, roomId: opts.roomId, url },
            }).catch(() => {});
        }

        // High-priority push for mentioned agent owners
        for (const m of opts.mentionedOwners ?? []) {
            if (!allowed.has(m.ownerAccountId) || notified.has(m.ownerAccountId)) continue;
            notified.add(m.ownerAccountId);
            if (!(await allowRoomPush(m.ownerAccountId, opts.roomId, ROOM_MENTION_PUSH_THROTTLE_MS))) continue;
            void dispatchDeviceEventPush({
                userId: m.ownerAccountId,
                title: `#${opts.roomName} · @${m.handle}`,
                body: `${opts.senderLabel}: ${snippet}`,
                data: { kind: 'org_room', orgSlug: opts.orgSlug, roomId: opts.roomId, url },
            }).catch(() => {});
        }

        // Push for other human participants in the room (short throttle if @all)
        const humans = await db.orgRoomParticipant.findMany({
            where: { roomId: opts.roomId, kind: 'human', accountId: { not: null } },
            select: { accountId: true },
        });
        for (const h of humans) {
            const uid = h.accountId;
            if (!uid || !allowed.has(uid) || notified.has(uid)) continue;
            notified.add(uid);
            const throttle = opts.mentionAll ? ROOM_MENTION_PUSH_THROTTLE_MS : ROOM_PUSH_THROTTLE_MS;
            if (!(await allowRoomPush(uid, opts.roomId, throttle))) continue;
            void dispatchDeviceEventPush({
                userId: uid,
                title: opts.mentionAll ? `#${opts.roomName} · @all` : `#${opts.roomName}`,
                body: `${opts.senderLabel}: ${snippet}`,
                data: { kind: 'org_room', orgSlug: opts.orgSlug, roomId: opts.roomId, url },
            }).catch(() => {});
        }
    } catch {
        // Push delivery is best-effort.
    }
}

function parseMentionTargets(raw: unknown): OrgRoomMentionTarget[] {
    if (!Array.isArray(raw)) return [];
    const out: OrgRoomMentionTarget[] = [];
    for (const item of raw) {
        if (!item || typeof item !== 'object') continue;
        const o = item as Record<string, unknown>;
        if (o.kind !== 'agent' && o.kind !== 'human' && o.kind !== 'all') continue;
        if (typeof o.displayName !== 'string' || !o.displayName) continue;
        out.push({
            kind: o.kind,
            ...(typeof o.id === 'string' && o.id ? { id: o.id } : {}),
            ...(typeof o.handle === 'string' && o.handle ? { handle: o.handle } : {}),
            displayName: o.displayName,
        });
    }
    return out;
}

function sanitizeRoomAvatarUrl(raw: string | null | undefined): string | null | undefined {
    if (raw === undefined) return undefined;
    if (raw === null || raw.trim() === '') return null;
    const trimmed = raw.trim();
    if (trimmed.startsWith('/v1/orgs/rooms/') || /^https:\/\/[^\s]+$/i.test(trimmed)) {
        return trimmed.slice(0, 512);
    }
    throw new OrgError('invalid_avatar_url', 400);
}

function sanitizeRoomAvatarColor(raw: string | null | undefined): string | null | undefined {
    if (raw === undefined) return undefined;
    if (raw === null || raw.trim() === '') return null;
    const trimmed = raw.trim();
    if (/^[a-z0-9_-]{1,24}$/i.test(trimmed) || /^#[0-9a-f]{3,8}$/i.test(trimmed)) {
        return trimmed;
    }
    throw new OrgError('invalid_avatar_color', 400);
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

async function getActiveOrgTeamIds(accountId: string, orgId: string): Promise<Set<string>> {
    const rows = await db.orgTeamMember.findMany({
        where: { orgId, accountId, status: 'active', team: { archivedAt: null } },
        select: { teamId: true },
    });
    return new Set(rows.map(r => r.teamId));
}

async function resolveRoomAccess(accountId: string, roomId: string, allowGuests = true) {
    const room = await db.orgRoom.findUnique({
        where: { id: roomId },
        include: { org: { select: { id: true, slug: true, name: true } } },
    });
    requireOrg(room && !room.archivedAt, 'room_not_found', 404);
    const member = await requireActiveOrgMember(accountId, room.orgId);
    requireOrg(await roomReader(room, accountId, db, allowGuests), 'room_access_denied', 403);
    return { room, member };
}

async function broadcastRoomEvent(
    orgId: string,
    roomId: string,
    visibility: string,
    kind: 'message' | 'message_updated' | 'dispatch' | 'participant' | 'reaction' | 'read' | 'pin',
    payload: unknown,
    meta?: { orgSlug?: string; roomName?: string; teamId?: string | null },
) {
    try {
        const recipients = await roomAudience(roomId);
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

function notifyDaemonDispatchCancel(
    ownerAccountId: string,
    machineId: string,
    dispatchId: string,
    roomId: string,
    agentId: string,
    sessionId?: string | null,
) {
    try {
        eventRouter.emitEphemeral({
            userId: ownerAccountId,
            payload: {
                type: 'org-room-dispatch-cancel',
                dispatchId,
                roomId,
                agentId,
                machineId,
                ...(sessionId ? { sessionId } : {}),
                timestamp: Date.now(),
            },
            recipientFilter: { type: 'machine-scoped-only', machineId },
        });
    } catch {
        // Best-effort cancellation wakeup.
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
    systemInstructions?: string;
    instructionsVersion?: number;
    mountedContextSlugs?: unknown;
    allowedTools?: unknown;
    allowedDirectories?: unknown;
    worktreePolicy?: string;
    callerScope?: string;
    allowedCallerIds?: unknown;
    acceptMode?: string;
    trustedTeamIds?: unknown;
    capabilities?: string[];
    maxConcurrency?: number;
    paused?: boolean;
    approvalStatus?: string;
    pendingConfig?: unknown;
    policyConfigured?: boolean;
    enabled: boolean;
    createdAt: Date;
    updatedAt: Date;
}>, viewer?: string): Promise<OrgAgentView[]> {
    if (rows.length === 0) return [];
    const ownerIds = [...new Set(rows.map(r => r.ownerAccountId))];
    const agentIds = rows.map(r => r.id);
    const [accounts, identMap, activeMachines, teamLinks] = await Promise.all([
        db.account.findMany({
            where: { id: { in: ownerIds } },
            select: { id: true, firstName: true, lastName: true, username: true },
        }),
        identitiesOf(ownerIds),
        db.machine.findMany({
            where: { accountId: { in: ownerIds }, active: true },
            select: { id: true, accountId: true, lastHappyClient: true },
        }),
        db.orgTeamAgent.findMany({
            where: { agentId: { in: agentIds }, approvalStatus: 'approved' },
            select: { agentId: true, teamId: true },
        }),
    ]);
    const acctMap = new Map(accounts.map(a => [a.id, a]));
    const onlineByOwner = new Map<string, Set<string>>();
    for (const m of activeMachines) {
        if (needsWorkerUpgrade(m.lastHappyClient)) continue;
        let set = onlineByOwner.get(m.accountId);
        if (!set) { set = new Set(); onlineByOwner.set(m.accountId, set); }
        set.add(m.id);
    }
    const teamsByAgent = new Map<string, string[]>();
    for (const tl of teamLinks) {
        const list = teamsByAgent.get(tl.agentId) ?? [];
        list.push(tl.teamId);
        teamsByAgent.set(tl.agentId, list);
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
        const strArr = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
        const own = r.ownerAccountId === viewer;
        const mounted = Array.isArray(r.mountedContextSlugs) ? (r.mountedContextSlugs as MountedContextRef[]) : [];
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
            directory: own ? r.directory : null,
            machineIds: own ? machineIds : [],
            offlinePolicy: r.offlinePolicy as OrgAgentOfflinePolicy,
            permissionTier: r.permissionTier as OrgAgentPermissionTier,
            systemInstructions: own ? r.systemInstructions ?? '' : '',
            instructionsVersion: r.instructionsVersion ?? 1,
            mountedContextSlugs: own ? mounted : [],
            allowedTools: own ? strArr(r.allowedTools) : [],
            allowedDirectories: own ? strArr(r.allowedDirectories) : [],
            worktreePolicy: (r.worktreePolicy as OrgAgentWorktreePolicy) ?? 'auto',
            callerScope: (r.callerScope as OrgAgentCallerScope) ?? 'team_members',
            allowedCallerIds: own ? strArr(r.allowedCallerIds) : [],
            acceptMode: (r.acceptMode as OrgAgentAcceptMode) ?? 'team_auto_cross_approve',
            trustedTeamIds: own ? strArr(r.trustedTeamIds) : [],
            capabilities: r.capabilities ?? [],
            maxConcurrency: r.maxConcurrency ?? 2,
            paused: Boolean(r.paused),
            approvalStatus: (r.approvalStatus as OrgApprovalStatus) ?? 'approved',
            hasPendingConfig: Boolean(r.pendingConfig),
            policyConfigured: Boolean(r.policyConfigured),
            teamIds: teamsByAgent.get(r.id) ?? [],
            enabled: r.enabled,
            online: routing.status === 'queued' && routing.machineId !== null,
            activeMachineId: own && routing.status === 'queued' ? routing.machineId : null,
            createdAt: r.createdAt.getTime(),
            updatedAt: r.updatedAt.getTime(),
        };
    });
}

export async function createOrgAgent(accountId: string, orgId: string, input: OrgAgentCreate): Promise<OrgAgentView> {
    const member = await requireActiveOrgMember(accountId, orgId);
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

    const org = await db.organization.findUnique({ where: { id: orgId }, select: { settings: true } });
    const sec = (org?.settings as any)?.security ?? {};
    const requestedTier = input.permissionTier ?? 'owner_gated';
    const needsAdminApproval = Boolean(sec.requireAutonomousBotApproval) && requestedTier === 'autonomous' && !isOrgAdminRole(member.role);

    const created = await inTx(async (tx) => {
        const agent = await tx.orgAgent.create({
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
                permissionTier: needsAdminApproval ? 'owner_gated' : requestedTier,
                systemInstructions: input.systemInstructions ?? '',
                mountedContextSlugs: (input.mountedContextSlugs ?? []) as any,
                allowedTools: (input.allowedTools ?? []) as any,
                allowedDirectories: (input.allowedDirectories ?? []) as any,
                worktreePolicy: input.worktreePolicy ?? 'auto',
                callerScope: input.callerScope ?? 'team_members',
                allowedCallerIds: (input.allowedCallerIds ?? []) as any,
                acceptMode: input.acceptMode ?? 'team_auto_cross_approve',
                trustedTeamIds: (input.trustedTeamIds ?? []) as any,
                capabilities: input.capabilities ?? [],
                maxConcurrency: input.maxConcurrency ?? 2,
                paused: input.paused ?? false,
                approvalStatus: needsAdminApproval ? 'pending' : 'approved',
                pendingConfig: needsAdminApproval ? ({ permissionTier: requestedTier } as any) : undefined,
                policyConfigured: input.policyConfigured ?? false,
                enabled: true,
            },
        });
        for (const teamId of new Set(input.teamIds ?? [])) {
            await admitTeamAgent(tx, accountId, orgId, teamId, agent.id, isOrgAdminRole(member.role));
        }
        return agent;
    });
    return (await enrichAgents([created], accountId))[0];
}

export async function listOrgAgents(accountId: string, orgId: string): Promise<OrgAgentView[]> {
    await requireActiveOrgMember(accountId, orgId);
    const rows = await db.orgAgent.findMany({
        where: { orgId },
        orderBy: [{ enabled: 'desc' }, { handle: 'asc' }],
    });
    return enrichAgents(rows, accountId);
}

export async function updateOrgAgent(accountId: string, orgId: string, agentId: string, input: OrgAgentUpdate): Promise<OrgAgentView> {
    const member = await requireActiveOrgMember(accountId, orgId);
    const agent = await db.orgAgent.findFirst({ where: { id: agentId, orgId } });
    requireOrg(agent, 'agent_not_found', 404);
    requireOrg(agent.ownerAccountId === accountId || isOrgAdminRole(member.role), 'forbidden', 403);

    if (agent.ownerAccountId !== accountId) {
        requireOrg(Object.keys(input).every(key => key === 'paused' || key === 'enabled'), 'agent_owner_required', 403);
    }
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

    const org = await db.organization.findUnique({ where: { id: orgId }, select: { settings: true } });
    const sec = (org?.settings as any)?.security ?? {};
    const wantsAutonomous = input.permissionTier === 'autonomous' && agent.permissionTier !== 'autonomous';
    const holdElevation = wantsAutonomous && Boolean(sec.requireAutonomousBotApproval) && !isOrgAdminRole(member.role);

    const instructionsChanged = input.systemInstructions !== undefined && input.systemInstructions !== agent.systemInstructions;

    const updated = await inTx(async tx => {
        const current = await tx.orgAgent.findUniqueOrThrow({ where: { id: agentId } });
        const next = await tx.orgAgent.update({
            where: { id: agent.id },
            data: {
                ...(input.displayName !== undefined ? { displayName: input.displayName } : {}),
                ...(input.description !== undefined ? { description: input.description } : {}),
                ...(input.harness !== undefined ? { harness: input.harness } : {}),
                ...(input.model !== undefined ? { model: input.model } : {}),
                ...(input.directory !== undefined ? { directory: input.directory } : {}),
                ...(input.machineIds !== undefined ? { machineIds: [...new Set(input.machineIds)] } : {}),
                ...(input.offlinePolicy !== undefined ? { offlinePolicy: input.offlinePolicy } : {}),
                ...(input.permissionTier !== undefined && !holdElevation ? { permissionTier: input.permissionTier } : {}),
                ...(holdElevation ? { approvalStatus: 'pending', pendingConfig: { permissionTier: 'autonomous' } as any } : {}),
                ...(input.systemInstructions !== undefined ? { systemInstructions: input.systemInstructions } : {}),
                ...(instructionsChanged ? { instructionsVersion: { increment: 1 } } : {}),
                ...(input.mountedContextSlugs !== undefined ? { mountedContextSlugs: input.mountedContextSlugs as any } : {}),
                ...(input.allowedTools !== undefined ? { allowedTools: input.allowedTools as any } : {}),
                ...(input.allowedDirectories !== undefined ? { allowedDirectories: input.allowedDirectories as any } : {}),
                ...(input.worktreePolicy !== undefined ? { worktreePolicy: input.worktreePolicy } : {}),
                ...(input.callerScope !== undefined ? { callerScope: input.callerScope } : {}),
                ...(input.allowedCallerIds !== undefined ? { allowedCallerIds: input.allowedCallerIds as any } : {}),
                ...(input.acceptMode !== undefined ? { acceptMode: input.acceptMode } : {}),
                ...(input.trustedTeamIds !== undefined ? { trustedTeamIds: input.trustedTeamIds as any } : {}),
                ...(input.capabilities !== undefined ? { capabilities: input.capabilities } : {}),
                ...(input.maxConcurrency !== undefined ? { maxConcurrency: input.maxConcurrency } : {}),
                ...(input.paused !== undefined ? { paused: input.paused } : {}),
                ...(input.policyConfigured !== undefined ? { policyConfigured: input.policyConfigured } : {}),
                ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
            },
        });
        const accessKeys = ['permissionTier', 'approvalStatus', 'harness', 'directory', 'machineIds', 'allowedDirectories',
            'worktreePolicy', 'allowedTools', 'mountedContextSlugs', 'callerScope', 'allowedCallerIds', 'acceptMode',
            'trustedTeamIds', 'policyConfigured', 'systemInstructions'] as const;
        if (next.paused || !next.enabled || accessKeys.some(k => JSON.stringify(next[k]) !== JSON.stringify(current[k]))) {
            await revokeWork(tx, orgId, undefined, undefined, agentId);
        }
        return next;
    });
    return (await enrichAgents([updated], accountId))[0];
}

export async function deleteOrgAgent(accountId: string, orgId: string, agentId: string): Promise<void> {
    const member = await requireActiveOrgMember(accountId, orgId);
    const agent = await db.orgAgent.findFirst({ where: { id: agentId, orgId } });
    requireOrg(agent, 'agent_not_found', 404);
    requireOrg(agent.ownerAccountId === accountId || isOrgAdminRole(member.role), 'forbidden', 403);
    await inTx(async tx => {
        await revokeWork(tx, orgId, undefined, undefined, agent.id);
        await tx.orgAgent.delete({ where: { id: agent.id } });
    });
}

// ---- Org Rooms (Mixed Human×Agent Chat) ----

export async function createOrgRoom(accountId: string, orgId: string, input: OrgRoomCreate): Promise<OrgRoomSummaryView> {
    await requireActiveOrgMember(accountId, orgId);
    if (input.visibility === 'team') {
        requireOrg(input.teamId, 'team_required', 400);
    }
    if (input.teamId) {
        const team = await db.orgTeam.findFirst({ where: { id: input.teamId, orgId, archivedAt: null }, select: { id: true } });
        requireOrg(team, 'team_not_found', 404);
        const tm = await db.orgTeamMember.findUnique({
            where: { teamId_accountId: { teamId: team.id, accountId } },
            select: { status: true },
        });
        requireOrg(tm?.status === 'active', 'team_access_denied', 403);
    }
    // B-1044: Team-scoped rooms default to 'team' visibility so non-team org members never see them.
    const resolvedVisibility: OrgRoomVisibility = input.teamId
        ? (input.visibility === 'private' ? 'private' : 'team')
        : (input.visibility ?? 'org');
    const slug = input.slug?.toLowerCase() ?? slugifyRoomName(input.name);
    const dup = await db.orgRoom.findUnique({ where: { orgId_slug: { orgId, slug } }, select: { id: true } });
    requireOrg(!dup, 'room_slug_taken', 409);

    const agentIds = [...new Set(input.agentIds ?? [])];
    const memberAccountIds = [...new Set([accountId, ...(input.memberAccountIds ?? [])])];

    // Pre-fetch display names outside the transaction so single-connection PGlite never deadlocks
    const nameLookupIds = memberAccountIds;
    const [preAccts, preIdents] = nameLookupIds.length > 1 || agentIds.length > 0
        ? await Promise.all([
            db.account.findMany({ where: { id: { in: nameLookupIds } }, select: { id: true, firstName: true, lastName: true, username: true } }),
            identitiesOf(nameLookupIds),
        ])
        : [[], new Map()];
    const preAcctMap = new Map(preAccts.map(a => [a.id, a]));
    const nameOf = (uid: string) => displayNameOf(preAcctMap.get(uid) ?? { firstName: null, lastName: null, username: null }, preIdents.get(uid));

    const room = await inTx(async (tx) => {
        const created = await tx.orgRoom.create({
            data: {
                orgId,
                teamId: input.teamId ?? null,
                kind: input.kind ?? 'channel',
                linkedIssueId: input.linkedIssueId ?? null,
                linkedHandoffId: input.linkedHandoffId ?? null,
                slug,
                name: input.name,
                description: input.description ?? null,
                avatarUrl: sanitizeRoomAvatarUrl(input.avatarUrl) ?? null,
                avatarEmoji: input.avatarEmoji?.trim() || null,
                avatarColor: sanitizeRoomAvatarColor(input.avatarColor) ?? null,
                visibility: resolvedVisibility,
                botReplyMode: input.botReplyMode ?? 'smart',
                createdByAccountId: accountId,
            },
        });
        const addedHumanIds: string[] = [];
        for (const uid of memberAccountIds) {
            const m = await tx.organizationMember.findUnique({ where: { orgId_accountId: { orgId, accountId: uid } } });
            if (!m || m.status !== 'active') continue;
            await tx.orgRoomParticipant.create({
                data: { roomId: created.id, kind: 'human', accountId: uid, addedByAccountId: accountId,
                    guestUntil: await guestExpiry(tx, created, accountId, uid) },
            });
            if (uid !== accountId) addedHumanIds.push(uid);
        }
        const addedAgentHandles: string[] = [];
        if (agentIds.length > 0) {
            const agents = await tx.orgAgent.findMany({ where: { id: { in: agentIds }, orgId, enabled: true } });
            for (const a of agents) {
                await tx.orgRoomParticipant.create({
                    data: { roomId: created.id, kind: 'agent', agentId: a.id, addedByAccountId: accountId },
                });
                addedAgentHandles.push(`@${a.handle}`);
            }
        }
        if (addedHumanIds.length > 0 || addedAgentHandles.length > 0) {
            const invited = [...addedHumanIds.map(nameOf), ...addedAgentHandles];
            await tx.orgRoomMessage.create({
                data: {
                    roomId: created.id,
                    seq: 1,
                    senderKind: 'system',
                    body: `${nameOf(accountId)} created the room and invited ${invited.join(', ')}`,
                    mentions: [],
                    mentionTargets: [],
                    chainDepth: 0,
                },
            });
            await tx.orgRoom.update({ where: { id: created.id }, data: { lastMessageSeq: 1 } });
            await tx.orgRoomParticipant.updateMany({ where: { roomId: created.id, accountId }, data: { lastReadSeq: 1 } });
        }
        return created;
    });

    const list = await listOrgRooms(accountId, orgId);
    return list.find(r => r.id === room.id)!;
}

export async function listOrgRooms(accountId: string, orgId: string): Promise<OrgRoomSummaryView[]> {
    await requireActiveOrgMember(accountId, orgId);
    const [rooms, myTeamIds] = await Promise.all([
        db.orgRoom.findMany({
            where: { orgId, archivedAt: null },
            include: {
                participants: {
                    include: { agent: { select: { handle: true } } },
                },
                messages: {
                    where: { deletedAt: null },
                    orderBy: { seq: 'desc' },
                    take: 1,
                    select: {
                        body: true,
                        senderKind: true,
                        senderAccountId: true,
                        senderAgentId: true,
                        createdAt: true,
                    },
                },
            },
            orderBy: { updatedAt: 'desc' },
        }),
        getActiveOrgTeamIds(accountId, orgId),
    ]);

    const visible = rooms.filter(r => roomVisible(r, !!r.teamId && myTeamIds.has(r.teamId),
        r.participants.find(p => p.kind === 'human' && p.accountId === accountId)));

    // Hydrate last message sender names in batch
    const lastAcctIds = [...new Set(visible.map(r => r.messages[0]?.senderAccountId).filter((v): v is string => !!v))];
    const lastAgentIds = [...new Set(visible.map(r => r.messages[0]?.senderAgentId).filter((v): v is string => !!v))];
    const unreadRooms = visible.filter(r => {
        const myPart = r.participants.find(p => p.kind === 'human' && p.accountId === accountId);
        return myPart ? r.lastMessageSeq > myPart.lastReadSeq : false;
    });

    const [accounts, identMap, agents, unreadMentionMsgs] = await Promise.all([
        lastAcctIds.length > 0
            ? db.account.findMany({ where: { id: { in: lastAcctIds } }, select: { id: true, firstName: true, lastName: true, username: true } })
            : Promise.resolve([]),
        identitiesOf(lastAcctIds),
        lastAgentIds.length > 0
            ? db.orgAgent.findMany({ where: { id: { in: lastAgentIds } }, select: { id: true, handle: true, displayName: true } })
            : Promise.resolve([]),
        unreadRooms.length > 0
            ? db.orgRoomMessage.findMany({
                where: {
                    roomId: { in: unreadRooms.map(r => r.id) },
                    deletedAt: null,
                },
                select: { roomId: true, seq: true, senderAccountId: true, mentionTargets: true },
                orderBy: { seq: 'desc' },
                take: 300,
            })
            : Promise.resolve([]),
    ]);
    const acctMap = new Map(accounts.map(a => [a.id, a]));
    const agentMap = new Map(agents.map(a => [a.id, a]));

    const myLastReadByRoom = new Map<string, number>();
    for (const r of unreadRooms) {
        const myPart = r.participants.find(p => p.kind === 'human' && p.accountId === accountId);
        if (myPart) myLastReadByRoom.set(r.id, myPart.lastReadSeq);
    }
    const mentionRooms = new Set<string>();
    for (const m of unreadMentionMsgs) {
        if (m.senderAccountId === accountId) continue;
        const readSeq = myLastReadByRoom.get(m.roomId);
        if (readSeq === undefined || m.seq <= readSeq) continue;
        const targets = parseMentionTargets(m.mentionTargets);
        if (targets.some(t => t.kind === 'all' || (t.kind === 'human' && t.id === accountId))) {
            mentionRooms.add(m.roomId);
        }
    }

    const mapped = visible.map(r => {
        const myPart = r.participants.find(p => p.kind === 'human' && p.accountId === accountId);
        const unreadCount = myPart ? Math.max(0, r.lastMessageSeq - myPart.lastReadSeq) : 0;
        const lastMsg = r.messages[0] ?? null;
        let lastMessageSenderName: string | null = null;
        if (lastMsg) {
            if (lastMsg.senderKind === 'agent' && lastMsg.senderAgentId) {
                const ag = agentMap.get(lastMsg.senderAgentId);
                lastMessageSenderName = ag ? `@${ag.handle}` : 'Agent';
            } else if (lastMsg.senderKind === 'human' && lastMsg.senderAccountId) {
                const acct = acctMap.get(lastMsg.senderAccountId) ?? { firstName: null, lastName: null, username: null };
                lastMessageSenderName = displayNameOf(acct, identMap.get(lastMsg.senderAccountId));
            }
        }
        return {
            id: r.id,
            orgId: r.orgId,
            teamId: r.teamId ?? null,
            kind: (r.kind as OrgRoomKind) ?? 'channel',
            linkedIssueId: r.linkedIssueId ?? null,
            linkedHandoffId: r.linkedHandoffId ?? null,
            slug: r.slug,
            name: r.name,
            description: r.description,
            avatarUrl: r.avatarUrl ?? null,
            avatarEmoji: r.avatarEmoji ?? null,
            avatarColor: r.avatarColor ?? null,
            visibility: r.visibility as OrgRoomVisibility,
            botReplyMode: (r.botReplyMode as OrgRoomBotReplyMode) ?? 'smart',
            participantCount: r.participants.length,
            agentHandles: r.participants.filter(p => p.kind === 'agent' && p.agent).map(p => p.agent!.handle),
            lastMessageSeq: r.lastMessageSeq,
            unreadCount,
            hasUnreadMention: unreadCount > 0 && mentionRooms.has(r.id),
            lastMessageAt: lastMsg?.createdAt.getTime() ?? null,
            lastMessagePreview: lastMsg?.body.slice(0, 120) ?? null,
            lastMessageSenderName,
            createdAt: r.createdAt.getTime(),
        };
    });

    // Sort IM-style: most recently active room on top
    mapped.sort((a, b) => (b.lastMessageAt ?? b.createdAt) - (a.lastMessageAt ?? a.createdAt));
    return mapped;
}

export async function markOrgRoomRead(accountId: string, roomId: string, seq?: number): Promise<{ ok: true; lastReadSeq: number }> {
    const { room } = await resolveRoomAccess(accountId, roomId);
    const targetSeq = Math.min(room.lastMessageSeq, seq ?? room.lastMessageSeq);
    // A slow device can finish its read after a newer receipt. Guard the
    // write in SQL, including when two devices first open a public room.
    const key = { roomId: room.id, accountId };
    const existing = await db.orgRoomParticipant.findUnique({
        where: { roomId_accountId: key },
        select: { lastReadSeq: true },
    });
    if (existing && existing.lastReadSeq >= targetSeq) {
        return { ok: true, lastReadSeq: existing.lastReadSeq };
    }
    if (!existing) {
        await db.orgRoomParticipant.createMany({
            data: [{ ...key, kind: 'human', addedByAccountId: accountId, lastReadSeq: 0 }],
            skipDuplicates: true,
        });
    }
    const { count } = await db.orgRoomParticipant.updateMany({
        where: { ...key, lastReadSeq: { lt: targetSeq } },
        data: { lastReadSeq: targetSeq },
    });
    const advanced = count > 0;
    const nextSeq = advanced ? targetSeq : (await db.orgRoomParticipant.findUniqueOrThrow({
        where: { roomId_accountId: key },
        select: { lastReadSeq: true },
    })).lastReadSeq;
    if (advanced) {
        void broadcastRoomEvent(
            room.orgId,
            room.id,
            room.visibility,
            'read',
            { accountId, lastReadSeq: nextSeq },
            { orgSlug: room.org.slug, roomName: room.name },
        );
    }
    return { ok: true, lastReadSeq: nextSeq };
}

function aggregateReactions(
    raw: Array<{ accountId: string; emoji: string; createdAt: Date }> | undefined,
    resolveName: (accountId: string) => string,
): OrgRoomMessageReactionView[] {
    if (!raw || raw.length === 0) return [];
    const sorted = [...raw].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    const byEmoji = new Map<string, OrgRoomMessageReactionView>();
    for (const r of sorted) {
        let entry = byEmoji.get(r.emoji);
        if (!entry) {
            entry = { emoji: r.emoji, count: 0, users: [] };
            byEmoji.set(r.emoji, entry);
        }
        entry.count += 1;
        entry.users.push({ accountId: r.accountId, displayName: resolveName(r.accountId) });
    }
    return [...byEmoji.values()];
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
        mentionTargets?: unknown;
        replyToMessageId: string | null;
        linkedSessionId: string | null;
        chainDepth: number;
        deletedAt?: Date | null;
        createdAt: Date;
        reactions?: Array<{ accountId: string; emoji: string; createdAt: Date }>;
    }>,
): Promise<OrgRoomMessageView[]> {
    if (messages.length === 0) return [];
    const reactionAcctIds = messages.flatMap(m => (m.reactions ?? []).map(r => r.accountId));
    const acctIds = [...new Set([
        ...messages.map(m => m.senderAccountId).filter((v): v is string => !!v),
        ...reactionAcctIds,
    ])];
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
    const resolveName = (uid: string) => {
        const acct = acctMap.get(uid) ?? { firstName: null, lastName: null, username: null };
        return displayNameOf(acct, identMap.get(uid));
    };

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
        const isDeleted = !!m.deletedAt;
        return {
            id: m.id,
            roomId: m.roomId,
            seq: m.seq,
            senderKind: m.senderKind as 'human' | 'agent' | 'system',
            senderAccountId: m.senderAccountId,
            senderAgentId: m.senderAgentId,
            senderName,
            senderHandle,
            body: isDeleted ? '' : m.body,
            mentions: isDeleted ? [] : (Array.isArray(m.mentions) ? m.mentions.filter((v): v is string => typeof v === 'string') : []),
            mentionTargets: isDeleted ? [] : parseMentionTargets(m.mentionTargets),
            reactions: isDeleted ? [] : aggregateReactions(m.reactions, resolveName),
            replyToMessageId: m.replyToMessageId,
            linkedSessionId: isDeleted ? null : m.linkedSessionId,
            chainDepth: m.chainDepth,
            deletedAt: m.deletedAt ? m.deletedAt.getTime() : null,
            createdAt: m.createdAt.getTime(),
        };
    });
}

export async function getOrgRoomDetail(accountId: string, roomId: string, limit = 80, afterSeq?: number, anchorMessageId?: string): Promise<OrgRoomDetailView> {
    const { room } = await resolveRoomAccess(accountId, roomId);
    if (anchorMessageId) {
        const anchor = await db.orgRoomMessage.findFirst({
            where: { id: anchorMessageId, roomId: room.id, deletedAt: null },
            select: { seq: true },
        });
        requireOrg(anchor, 'message_not_found', 404);
        afterSeq = Math.max(0, anchor.seq - 1 - Math.floor(Math.min(200, Math.max(1, limit)) / 2));
    }
    const [recordedParticipants, messagesRaw, dispatchesRaw] = await Promise.all([
        db.orgRoomParticipant.findMany({
            where: { roomId: room.id },
            include: { agent: true },
            orderBy: { joinedAt: 'asc' },
        }),
        db.orgRoomMessage.findMany({
            where: { roomId: room.id, ...(afterSeq !== undefined ? { seq: { gt: afterSeq } } : {}) },
            include: {
                reactions: {
                    select: { accountId: true, emoji: true, createdAt: true },
                    orderBy: { createdAt: 'asc' },
                },
            },
            orderBy: { seq: afterSeq !== undefined ? 'asc' : 'desc' },
            take: Math.min(200, Math.max(1, limit)),
        }),
        db.orgRoomDispatch.findMany({
            where: {
                roomId: room.id,
                OR: [
                    { status: { in: ['queued', 'offline_queued', 'claimed', 'running', 'awaiting_input'] } },
                    { status: { in: ['failed', 'timed_out', 'cancelled'] }, updatedAt: { gte: new Date(Date.now() - 30 * 60_000) } },
                ],
            },
            include: { agent: { select: { handle: true, displayName: true } } },
            orderBy: { createdAt: 'desc' },
            take: 20,
        }),
    ]);

    const orderedMessages = afterSeq !== undefined ? messagesRaw : [...messagesRaw].reverse();
    const audience = await roomAudience(room.id);
    const participantsRaw = recordedParticipants.filter(p => p.kind === 'agent' || p.accountId && audience.has(p.accountId));
    const humanIds = participantsRaw.filter(p => p.kind === 'human' && p.accountId).map(p => p.accountId!);
    const agentRows = participantsRaw.filter(p => p.kind === 'agent' && p.agent).map(p => p.agent!);
    const [accounts, identMap, enrichedAgents, messages, pinnedRaw, issueLinks] = await Promise.all([
        humanIds.length > 0
            ? db.account.findMany({ where: { id: { in: humanIds } }, select: { id: true, firstName: true, lastName: true, username: true, profileMeta: true } })
            : Promise.resolve([]),
        identitiesOf(humanIds),
        enrichAgents(agentRows, accountId),
        hydrateMessages(orderedMessages),
        room.pinnedMessageId
            ? db.orgRoomMessage.findFirst({
                where: { id: room.pinnedMessageId, roomId: room.id, deletedAt: null },
                include: { reactions: { select: { accountId: true, emoji: true, createdAt: true }, orderBy: { createdAt: 'asc' } } },
            })
            : Promise.resolve(null),
        orderedMessages.length ? db.orgTeamIssue.findMany({
            where: {
                orgId: room.orgId, sourceRoomId: room.id, archivedAt: null,
                sourceMessageId: { in: orderedMessages.filter(m => !m.deletedAt).map(m => m.id) },
                team: { orgId: room.orgId, archivedAt: null, members: { some: { accountId, status: 'active' } } },
            },
            select: { id: true, sourceMessageId: true, teamId: true, issueKey: true },
            orderBy: { createdAt: 'asc' },
        }) : [],
    ]);
    const pinnedMessage = pinnedRaw ? (await hydrateMessages([pinnedRaw]))[0] ?? null : null;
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
        const acct = p.accountId ? (acctMap.get(p.accountId) ?? { firstName: null, lastName: null, username: null, profileMeta: null }) : { firstName: null, lastName: null, username: null, profileMeta: null };
        const ident = p.accountId ? identMap.get(p.accountId) : undefined;
        const meta = (acct.profileMeta && typeof acct.profileMeta === 'object' && !Array.isArray(acct.profileMeta))
            ? (acct.profileMeta as OrgRoomParticipantView['profileMeta'])
            : null;
        return {
            id: p.id,
            kind: 'human',
            accountId: p.accountId,
            agentId: null,
            displayName: displayNameOf(acct, ident),
            handle: acct.username ?? ident?.handle ?? null,
            boundSessionId: null,
            boundMachineId: null,
            lastReadSeq: p.lastReadSeq,
            online: true,
            profileMeta: meta,
            joinedAt: p.joinedAt.getTime(),
        };
    });

    await hydrateDispatchMetaFromRedis(dispatchesRaw.map(d => d.id));

    const msgById = new Map(messages.map(m => [m.id, m]));
    const activeDispatches: OrgRoomDispatchView[] = dispatchesRaw.map(d => {
        const trigger = msgById.get(d.triggerMessageId);
        return attachDispatchMeta({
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
            ...(trigger ? {
                triggeredByKind: trigger.senderKind,
                triggeredByHandle: trigger.senderHandle,
                triggeredByName: trigger.senderName,
            } : {}),
            chainDepth: d.chainDepth,
            error: d.error,
            replyMessageId: d.replyMessageId,
            createdAt: d.createdAt.getTime(),
            updatedAt: d.updatedAt.getTime(),
        });
    });

    const lastMsg = messages[messages.length - 1];
    return {
        room: {
            id: room.id,
            orgId: room.orgId,
            teamId: room.teamId ?? null,
            kind: (room.kind as OrgRoomKind) ?? 'channel',
            linkedIssueId: room.linkedIssueId ?? null,
            linkedHandoffId: room.linkedHandoffId ?? null,
            slug: room.slug,
            name: room.name,
            description: room.description,
            avatarUrl: room.avatarUrl ?? null,
            avatarEmoji: room.avatarEmoji ?? null,
            avatarColor: room.avatarColor ?? null,
            visibility: room.visibility as OrgRoomVisibility,
            botReplyMode: (room.botReplyMode as OrgRoomBotReplyMode) ?? 'smart',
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
        issueLinks: issueLinks.flatMap(link => link.sourceMessageId ? [{ ...link, sourceMessageId: link.sourceMessageId }] : []),
        pinnedMessage,
    };
}

export async function addOrgRoomParticipant(accountId: string, roomId: string, input: OrgRoomParticipantAdd): Promise<void> {
    const { room } = await resolveRoomAccess(accountId, roomId, false);
    if (input.kind === 'human') {
        await requireActiveOrgMember(input.accountId, room.orgId);
        const guestUntil = await guestExpiry(db, room, accountId, input.accountId);
        await db.orgRoomParticipant.upsert({
            where: { roomId_accountId: { roomId: room.id, accountId: input.accountId } },
            create: { roomId: room.id, kind: 'human', accountId: input.accountId, addedByAccountId: accountId, guestUntil },
            update: guestUntil ? { guestUntil, addedByAccountId: accountId } : {},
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

export async function addOrgRoomParticipantsBatch(
    accountId: string,
    roomId: string,
    input: OrgRoomParticipantsBatchAdd,
): Promise<{ addedHumans: number; addedAgents: number; systemMessage: OrgRoomMessageView | null }> {
    const { room } = await resolveRoomAccess(accountId, roomId, false);
    const reqAccountIds = [...new Set(input.accountIds ?? [])];
    const reqAgentIds = [...new Set(input.agentIds ?? [])];
    if (reqAccountIds.length === 0 && reqAgentIds.length === 0) {
        return { addedHumans: 0, addedAgents: 0, systemMessage: null };
    }

    const [validMembers, validAgents, existingParts] = await Promise.all([
        reqAccountIds.length > 0
            ? db.organizationMember.findMany({
                where: { orgId: room.orgId, status: 'active', accountId: { in: reqAccountIds } },
                select: { accountId: true },
            })
            : Promise.resolve([]),
        reqAgentIds.length > 0
            ? db.orgAgent.findMany({
                where: { orgId: room.orgId, enabled: true, id: { in: reqAgentIds } },
                select: { id: true, handle: true, displayName: true },
            })
            : Promise.resolve([]),
        db.orgRoomParticipant.findMany({
            where: { roomId: room.id },
            select: { kind: true, accountId: true, agentId: true, guestUntil: true },
        }),
    ]);

    const audience = await roomAudience(room.id);
    const existingHumanIds = new Set(existingParts.filter(p => p.kind === 'human' && p.accountId && audience.has(p.accountId)).map(p => p.accountId!));
    const existingAgentIds = new Set(existingParts.filter(p => p.kind === 'agent' && p.agentId).map(p => p.agentId!));
    const newHumanIds = validMembers.map(m => m.accountId).filter(id => !existingHumanIds.has(id));
    const newAgents = validAgents.filter(a => !existingAgentIds.has(a.id));

    if (newHumanIds.length === 0 && newAgents.length === 0) {
        return { addedHumans: 0, addedAgents: 0, systemMessage: null };
    }

    const nameAcctIds = [...new Set([accountId, ...newHumanIds])];
    const [accounts, identMap] = await Promise.all([
        db.account.findMany({ where: { id: { in: nameAcctIds } }, select: { id: true, firstName: true, lastName: true, username: true } }),
        identitiesOf(nameAcctIds),
    ]);
    const acctMap = new Map(accounts.map(a => [a.id, a]));
    const nameOf = (uid: string) => displayNameOf(acctMap.get(uid) ?? { firstName: null, lastName: null, username: null }, identMap.get(uid));

    const actorName = nameOf(accountId);
    const addedLabels = [
        ...newHumanIds.map(id => nameOf(id)),
        ...newAgents.map(a => `@${a.handle}`),
    ];
    const sysBody = `${actorName} invited ${addedLabels.join(', ')}`;

    const sysMsg = await inTx(async (tx) => {
        for (const uid of newHumanIds) {
            const guestUntil = await guestExpiry(tx, room, accountId, uid);
            await tx.orgRoomParticipant.upsert({
                where: { roomId_accountId: { roomId: room.id, accountId: uid } },
                create: { roomId: room.id, kind: 'human', accountId: uid, addedByAccountId: accountId, lastReadSeq: room.lastMessageSeq, guestUntil },
                update: { guestUntil, addedByAccountId: accountId },
            });
        }
        for (const ag of newAgents) {
            await tx.orgRoomParticipant.upsert({
                where: { roomId_agentId: { roomId: room.id, agentId: ag.id } },
                create: { roomId: room.id, kind: 'agent', agentId: ag.id, addedByAccountId: accountId },
                update: {},
            });
        }
        const seq = await nextRoomSeq(tx, room.id);
        const created = await tx.orgRoomMessage.create({
            data: {
                roomId: room.id,
                seq,
                senderKind: 'system',
                body: sysBody,
                mentions: [],
                mentionTargets: [],
                chainDepth: 0,
            },
        });
        await tx.orgRoom.update({
            where: { id: room.id },
            data: { lastMessageSeq: seq, updatedAt: new Date() },
        });
        await tx.orgRoomParticipant.updateMany({
            where: { roomId: room.id, accountId },
            data: { lastReadSeq: seq },
        });
        return created;
    });

    const roomMeta = { orgSlug: room.org.slug, roomName: room.name };
    const [hydrated] = await hydrateMessages([sysMsg]);
    await broadcastRoomEvent(room.orgId, room.id, room.visibility, 'participant', { action: 'batch_added' }, roomMeta);
    await broadcastRoomEvent(room.orgId, room.id, room.visibility, 'message', hydrated, roomMeta);
    return { addedHumans: newHumanIds.length, addedAgents: newAgents.length, systemMessage: hydrated };
}

export async function updateOrgRoom(
    accountId: string,
    roomId: string,
    input: OrgRoomUpdate,
): Promise<{
    id: string;
    name: string;
    description: string | null;
    avatarUrl: string | null;
    avatarEmoji: string | null;
    avatarColor: string | null;
    botReplyMode: OrgRoomBotReplyMode;
}> {
    const { room, member } = await resolveRoomAccess(accountId, roomId, false);
    const isTeamLead = room.teamId
        ? Boolean(await db.orgTeamMember.findFirst({
            where: { teamId: room.teamId, accountId, status: 'active', role: 'lead' },
            select: { id: true },
        }))
        : false;
    requireOrg(room.createdByAccountId === accountId || isOrgAdminRole(member.role) || isTeamLead, 'forbidden', 403);
    const avatarUrl = sanitizeRoomAvatarUrl(input.avatarUrl);
    const avatarColor = sanitizeRoomAvatarColor(input.avatarColor);
    const avatarEmoji = input.avatarEmoji === undefined ? undefined : (input.avatarEmoji?.trim() || null);
    const updated = await db.orgRoom.update({
        where: { id: room.id },
        data: {
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.description !== undefined ? { description: input.description } : {}),
            ...(avatarUrl !== undefined ? { avatarUrl } : {}),
            ...(avatarEmoji !== undefined ? { avatarEmoji } : {}),
            ...(avatarColor !== undefined ? { avatarColor } : {}),
            ...(input.botReplyMode !== undefined ? { botReplyMode: input.botReplyMode } : {}),
        },
        select: { id: true, name: true, description: true, avatarUrl: true, avatarEmoji: true, avatarColor: true, botReplyMode: true },
    });
    const view = {
        ...updated,
        botReplyMode: (updated.botReplyMode as OrgRoomBotReplyMode) ?? 'smart',
    };
    await broadcastRoomEvent(
        room.orgId,
        room.id,
        room.visibility,
        'participant',
        { action: 'room_updated', room: view },
        { orgSlug: room.org.slug, roomName: view.name, teamId: room.teamId },
    );
    return view;
}

export async function toggleOrgRoomMessageReaction(
    accountId: string,
    roomId: string,
    messageId: string,
    emoji: string,
): Promise<{ messageId: string; reactions: OrgRoomMessageReactionView[] }> {
    const { room } = await resolveRoomAccess(accountId, roomId);
    const msg = await db.orgRoomMessage.findFirst({
        where: { id: messageId, roomId: room.id },
        select: { id: true, deletedAt: true },
    });
    requireOrg(msg && !msg.deletedAt, 'message_not_found', 404);

    const existing = await db.orgRoomMessageReaction.findUnique({
        where: { messageId_accountId_emoji: { messageId: msg.id, accountId, emoji } },
        select: { id: true },
    });
    if (existing) {
        await db.orgRoomMessageReaction.delete({ where: { id: existing.id } });
    } else {
        await db.orgRoomMessageReaction.create({
            data: { messageId: msg.id, accountId, emoji },
        });
    }

    const rows = await db.orgRoomMessageReaction.findMany({
        where: { messageId: msg.id },
        select: { accountId: true, emoji: true, createdAt: true },
        orderBy: { createdAt: 'asc' },
    });
    const uids = [...new Set(rows.map(r => r.accountId))];
    const [accounts, identMap] = await Promise.all([
        uids.length > 0
            ? db.account.findMany({ where: { id: { in: uids } }, select: { id: true, firstName: true, lastName: true, username: true } })
            : Promise.resolve([]),
        identitiesOf(uids),
    ]);
    const acctMap = new Map(accounts.map(a => [a.id, a]));
    const reactions = aggregateReactions(rows, (uid) => displayNameOf(acctMap.get(uid) ?? { firstName: null, lastName: null, username: null }, identMap.get(uid)));

    await broadcastRoomEvent(
        room.orgId,
        room.id,
        room.visibility,
        'reaction',
        { messageId: msg.id, reactions },
        { orgSlug: room.org.slug, roomName: room.name },
    );
    return { messageId: msg.id, reactions };
}

export async function recallOrgRoomMessage(
    accountId: string,
    roomId: string,
    messageId: string,
): Promise<{ message: OrgRoomMessageView }> {
    const { room, member } = await resolveRoomAccess(accountId, roomId);
    const msg = await db.orgRoomMessage.findFirst({
        where: { id: messageId, roomId: room.id },
    });
    requireOrg(msg && !msg.deletedAt, 'message_not_found', 404);
    const allowed = (msg.senderKind === 'human' && msg.senderAccountId === accountId) || isOrgAdminRole(member.role);
    requireOrg(allowed, 'forbidden', 403);

    const updated = await inTx(async (tx) => {
        await tx.orgRoomMessageReaction.deleteMany({ where: { messageId: msg.id } });
        return tx.orgRoomMessage.update({
            where: { id: msg.id },
            data: {
                deletedAt: new Date(),
                body: '',
                mentions: [],
                mentionTargets: [],
            },
        });
    });

    const [hydrated] = await hydrateMessages([updated]);
    await broadcastRoomEvent(
        room.orgId,
        room.id,
        room.visibility,
        'message_updated',
        hydrated,
        { orgSlug: room.org.slug, roomName: room.name },
    );
    return { message: hydrated };
}

export async function removeOrgRoomParticipant(accountId: string, roomId: string, participantId: string): Promise<void> {
    const { room, member } = await resolveRoomAccess(accountId, roomId);
    const p = await db.orgRoomParticipant.findFirst({ where: { id: participantId, roomId: room.id }, include: { agent: true } });
    requireOrg(p, 'participant_not_found', 404);
    if (p.accountId !== accountId) requireOrg(await roomReader(room, accountId, db, false), 'room_access_denied', 403);
    const allowed = isOrgAdminRole(member.role) ||
        p.accountId === accountId ||
        p.addedByAccountId === accountId ||
        p.agent?.ownerAccountId === accountId;
    requireOrg(allowed, 'forbidden', 403);
    await db.orgRoomParticipant.delete({ where: { id: p.id } });
    await broadcastRoomEvent(room.orgId, room.id, room.visibility, 'participant', { action: 'removed', participantId: p.id }, { orgSlug: room.org.slug, roomName: room.name });
}

async function nextRoomSeq(tx: Tx, roomId: string): Promise<number> {
    // B-1046: Atomic row-level increment prevents P2002 seq collisions under concurrent room posts.
    const updated = await tx.orgRoom.update({
        where: { id: roomId },
        data: { lastMessageSeq: { increment: 1 } },
        select: { lastMessageSeq: true },
    });
    return updated.lastMessageSeq;
}

// The terminal status and its room reply are committed together. Never attach a private execution session.
export async function roomAnswer(tx: Tx, h: { linkedRoomId: string | null; roomMessageId: string | null;
    toAgentId: string; toOwnerAccountId: string; toAgent: { handle: string } }, answer?: string | null, note?: string) {
    if (!h.linkedRoomId || !h.roomMessageId) return;
    const room = await tx.orgRoom.findFirst({ where: { id: h.linkedRoomId, archivedAt: null }, include: { org: { select: { slug: true } } } });
    if (!room) return;
    const msg = await tx.orgRoomMessage.create({ data: {
        roomId: room.id, seq: await nextRoomSeq(tx, room.id), senderKind: answer ? 'agent' : 'system',
        senderAgentId: answer ? h.toAgentId : null, senderAccountId: answer ? h.toOwnerAccountId : null,
        replyToMessageId: h.roomMessageId, mentions: [], body: answer || '@' + h.toAgent.handle + ' ' + note,
    } });
    afterTx(tx, () => {
        void hydrateMessages([msg]).then(([item]) => broadcastRoomEvent(room.orgId, room.id, room.visibility, 'message', item,
            { orgSlug: room.org.slug, roomName: room.name })).catch(() => {});
    });
}

async function enqueueMentionDispatchesTx(
    tx: Tx,
    room: { id: string; orgId: string; visibility: string; teamId?: string | null },
    triggerMessageId: string,
    mentions: string[],
    parentDepth: number,
    senderAgentId: string | null,
    addedByAccountId: string,
    opts?: { proactive?: boolean; issueAgentId?: string; approvedBy?: string },
): Promise<{
    dispatches: Array<{
        id: string;
        ownerAccountId: string;
        targetMachineId: string | null;
        sessionId: string | null;
        agentId: string;
        status: OrgRoomDispatchStatus;
        chainDepth: number;
        handle: string;
        displayName: string;
    }>;
    systemNote: string | null;
    pendingOwnerId?: string;
}> {
    if (mentions.length === 0) return { dispatches: [], systemNote: null };

    // Resolve mentioned OrgAgents in this org (excluding self-mention; evaluate security policy per-agent below)
    const [agents, orgRow, callerTeams] = await Promise.all([
        tx.orgAgent.findMany({
            where: { orgId: room.orgId, handle: { in: mentions }, enabled: true },
            include: { teamMemberships: { where: { approvalStatus: 'approved' }, select: { teamId: true } } },
        }),
        tx.organization.findUnique({ where: { id: room.orgId }, select: { settings: true } }),
        tx.orgTeamMember.findMany({
            where: { orgId: room.orgId, accountId: addedByAccountId, status: 'active' },
            select: { teamId: true },
        }),
    ]);
    const targets = agents.filter(a => a.id !== senderAgentId &&
        (!senderAgentId || (a.handle !== 'github' && a.handle !== 'gitlab')));
    if (targets.length === 0) return { dispatches: [], systemNote: null };

    const freezeExternalHandoffs = externalIntakeFrozen(orgRow?.settings);
    const callerTeamSet = new Set(callerTeams.map(t => t.teamId));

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
    }) + await tx.orgAgentHandoff.count({
        where: { linkedRoomId: room.id, roomMessageId: { not: null }, createdAt: { gte: oneMinAgo } },
    });
    if (recentCount >= ORG_ROOM_MAX_DISPATCHES_PER_MINUTE) {
        return {
            dispatches: [],
            systemNote: opts?.proactive
                ? null
                : `Room agent dispatch rate limit reached (${ORG_ROOM_MAX_DISPATCHES_PER_MINUTE}/min). Please wait a moment before triggering more agents.`,
        };
    }

    const dispatches: Array<{
        id: string;
        ownerAccountId: string;
        targetMachineId: string | null;
        sessionId: string | null;
        agentId: string;
        status: OrgRoomDispatchStatus;
        chainDepth: number;
        handle: string;
        displayName: string;
    }> = [];
    const skippedPrivate: string[] = [];
    const waiting: string[] = [];
    const skippedPolicy: string[] = [];
    for (const agent of targets) {
        // B-1046: Enforce unified invocation policy so room @mentions cannot bypass freeze/callerScope/paused/approval/acceptMode.
        // Claim proposals can wait for an org-level configuration decision. Actual execution cannot.
        if (opts?.issueAgentId === agent.id) requireOrg(agent.approvalStatus === 'approved', 'agent_pending_approval', 409);
        const agentTeamIds = agent.teamMemberships.map(tm => tm.teamId);
        const sharedTeamIds = agentTeamIds.filter(id => callerTeamSet.has(id));
        const owner = await tx.organizationMember.findFirst({ where: { orgId: room.orgId, accountId: agent.ownerAccountId, status: 'active' } });
        const ownerInTeam = !room.teamId || (agentTeamIds.includes(room.teamId) && await tx.orgTeamMember.findFirst({
            where: { teamId: room.teamId, accountId: agent.ownerAccountId, status: 'active' },
        }));
        const privateMember = room.visibility !== 'private' || await tx.orgRoomParticipant.findFirst({
            where: { roomId: room.id, accountId: agent.ownerAccountId },
        });
        if (!owner || !ownerInTeam || !privateMember || (room.teamId && !sharedTeamIds.includes(room.teamId))) {
            skippedPolicy.push('@' + agent.handle + ' (room_access_denied)');
            continue;
        }
        const isUnconfiguredOrgWideLegacy = !agent.policyConfigured
            && agentTeamIds.length === 0
            && !room.teamId
            && agent.callerScope === 'team_members';
        const effectiveCallerScope = isUnconfiguredOrgWideLegacy
            ? 'org_members'
            : (agent.callerScope as OrgAgentCallerScope);
        const effectiveAcceptMode = isUnconfiguredOrgWideLegacy && agent.acceptMode === 'team_auto_cross_approve'
            ? 'auto'
            : (agent.acceptMode as OrgAgentAcceptMode);
        const policyDecision = evaluateHandoffPolicy({
            callerAccountId: addedByAccountId,
            ownerAccountId: agent.ownerAccountId,
            agentPaused: agent.paused,
            agentEnabled: agent.enabled,
            agentApprovalStatus: agent.approvalStatus as OrgApprovalStatus,
            orgFreezeExternalHandoffs: freezeExternalHandoffs,
            callerScope: effectiveCallerScope,
            allowedCallerIds: parseMachineIds(agent.allowedCallerIds),
            acceptMode: effectiveAcceptMode,
            trustedTeamIds: parseMachineIds(agent.trustedTeamIds),
            sharedTeamIds: room.teamId ? sharedTeamIds.filter(id => id === room.teamId) : sharedTeamIds,
            requestTeamId: room.teamId ?? sharedTeamIds[0] ?? null,
        });
        if (!policyDecision.allowed) {
            skippedPolicy.push(`@${agent.handle} (${policyDecision.reason})`);
            continue;
        }
        if (policyDecision.requiresApproval && addedByAccountId !== agent.ownerAccountId) {
            if (opts?.issueAgentId === agent.id) {
                if (opts.approvedBy !== agent.ownerAccountId) {
                    return { dispatches: [], systemNote: null, pendingOwnerId: agent.ownerAccountId };
                }
            } else {
                // Only a human's explicit question creates consent work. Never forward the room history.
                if (opts?.proactive || senderAgentId) continue;
                const channel = await tx.orgRoom.findUniqueOrThrow({ where: { id: room.id } });
                const trigger = await tx.orgRoomMessage.findUniqueOrThrow({ where: { id: triggerMessageId } });
                const participant = await tx.orgRoomParticipant.findUnique({
                    where: { roomId_agentId: { roomId: room.id, agentId: agent.id } },
                });
                if (trigger.body.length > 2000 || channel.linkedIssueId || !await roomReader(channel, agent.ownerAccountId, tx)
                    || (!participant && channel.visibility !== 'org') || (room.teamId && !sharedTeamIds.includes(room.teamId))) {
                    skippedPolicy.push('@' + agent.handle + ' (ask_privately)');
                    continue;
                }
                if (!participant) await tx.orgRoomParticipant.create({
                    data: { roomId: room.id, kind: 'agent', agentId: agent.id, addedByAccountId },
                });
                const h = await tx.orgAgentHandoff.create({
                    data: {
                        orgId: room.orgId, teamId: room.teamId ?? sharedTeamIds[0] ?? null, linkedRoomId: room.id,
                        roomMessageId: triggerMessageId, fromAccountId: addedByAccountId, originActorId: addedByAccountId,
                        toAgentId: agent.id, toOwnerAccountId: agent.ownerAccountId, mode: 'room', status: 'pending_approval',
                        callerTier: 'readonly', effectiveTier: 'readonly', intent: redactOrgSecrets(trigger.body).text,
                        boundaries: 'Reply will be visible in the original room. Only include information suitable for that audience.',
                    }, include: { toAgent: true, org: { select: { slug: true } } },
                });
                afterTx(tx, () => {
                    notifyHandoffStatus(h, 'pending_approval');
                    void dispatchDeviceEventPush({
                        userId: agent.ownerAccountId, title: '@' + agent.handle + ' · 群聊提问待批准',
                        body: '请在待办中查看并决定是否回复。',
                        data: { kind: 'org_handoff', orgSlug: h.org.slug, handoffId: h.id,
                            url: '/org/' + encodeURIComponent(h.org.slug) + '?tab=todos&handoffId=' + h.id },
                    }).catch(() => {});
                });
                waiting.push('@' + agent.handle);
                continue;
            }
        }

        // Ensure agent is a room participant (auto-join in org-visible rooms; in private/team rooms must already be a participant or in owning team)
        let participant = await tx.orgRoomParticipant.findUnique({
            where: { roomId_agentId: { roomId: room.id, agentId: agent.id } },
        });
        if (!participant) {
            const isTeamRestricted = room.visibility === 'team' || room.teamId != null;
            if (room.visibility === 'private' || (isTeamRestricted && (!room.teamId || !agentTeamIds.includes(room.teamId)))) {
                skippedPrivate.push(`@${agent.handle}`);
                continue;
            }
            participant = await tx.orgRoomParticipant.create({
                data: { roomId: room.id, kind: 'agent', agentId: agent.id, addedByAccountId },
            });
        }

        const activeMachines = await tx.machine.findMany({
            where: { accountId: agent.ownerAccountId, active: true },
            select: { id: true, lastHappyClient: true },
        });
        const routing = selectOrgAgentMachine({
            preferredMachineIds: parseMachineIds(agent.machineIds),
            offlinePolicy: agent.offlinePolicy as OrgAgentOfflinePolicy,
            onlineMachineIds: new Set(activeMachines.filter(m => !needsWorkerUpgrade(m.lastHappyClient)).map(m => m.id)),
            boundMachineId: participant.boundMachineId,
        });

        const dispatch = await tx.orgRoomDispatch.create({
            data: {
                roomId: room.id,
                orgId: room.orgId,
                agentId: agent.id,
                ownerAccountId: agent.ownerAccountId,
                triggerMessageId, originActorId: addedByAccountId, approvedBy: opts?.approvedBy,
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
            sessionId: dispatch.sessionId,
            agentId: agent.id,
            status: routing.status,
            chainDepth: nextDepth,
            handle: agent.handle,
            displayName: agent.displayName,
        });
    }
    const notes: string[] = [];
    if (waiting.length) notes.push(waiting.join('、') + ' 已请求主人批准。批准后只将本条问题交给 Bot，回答会发回本群。');
    if (!opts?.proactive && skippedPrivate.length > 0) {
        notes.push(`${skippedPrivate.join(', ')} not in this room yet — add the agent in Room Info to summon it.`);
    }
    if (!opts?.proactive && skippedPolicy.length > 0) {
        notes.push(`Blocked by agent security policy: ${skippedPolicy.join(', ')}.`);
    }
    const systemNote = notes.length > 0 ? notes.join(' ') : null;
    return { dispatches, systemNote };
}

/** One explicit target only. Mentions inside an issue cannot summon other bots. */
export async function routeIssueExecution(tx: Tx, issueId: string, roomId: string, actorId: string,
    agent: { id: string; handle: string; ownerAccountId: string }, body: string,
    decision?: { requestId: string; ownerId: string; reject: boolean }) {
    const room = await tx.orgRoom.findFirstOrThrow({
        where: { id: roomId, linkedIssueId: issueId, archivedAt: null }, include: { org: { select: { slug: true } } },
    });
    const post = async (text: string, kickoff = false) => {
        const msg = await tx.orgRoomMessage.create({ data: {
            roomId, seq: await nextRoomSeq(tx, roomId), senderKind: kickoff ? 'human' : 'system',
            senderAccountId: kickoff ? actorId : null, body: text, mentions: kickoff ? [agent.handle] : [],
        } });
        afterTx(tx, () => {
            void hydrateMessages([msg]).then(([view]) => broadcastRoomEvent(room.orgId, room.id, room.visibility,
                'message', view, { orgSlug: room.org.slug, roomName: room.name, teamId: room.teamId })).catch(() => {});
        });
        return msg;
    };
    if (decision?.reject) {
        await post('@' + agent.handle + ' 的主人已拒绝执行，任务已回到待认领。');
        return;
    }
    const trigger = decision
        ? await tx.orgRoomMessage.findFirstOrThrow({ where: { roomId, id: decision.requestId, deletedAt: null } })
        : await post(body, true);
    requireOrg(trigger.senderAccountId && room.teamId, 'invalid_issue_trigger', 409);
    const caller = await tx.orgTeamMember.findFirst({ where: { teamId: room.teamId, accountId: trigger.senderAccountId, status: 'active' } });
    requireOrg(caller, 'team_access_denied', 403);
    const result = await enqueueMentionDispatchesTx(tx, room, trigger.id, [agent.handle], 0, null,
        trigger.senderAccountId, { issueAgentId: agent.id, approvedBy: decision?.ownerId });
    if (result.pendingOwnerId) {
        const owner = await tx.orgTeamMember.findFirst({ where: { teamId: room.teamId, accountId: result.pendingOwnerId, status: 'active' } });
        requireOrg(owner, 'issue_owner_not_in_team', 409);
        await tx.orgTeamIssue.update({ where: { id: issueId }, data: {
            executionRequestId: trigger.id, executionDispatchId: null, status: 'claimed',
        } });
        await post('等待 @' + agent.handle + ' 的主人在组织待办中批准执行。');
        afterTx(tx, () => {
            void dispatchDeviceEventPush({
                userId: agent.ownerAccountId, title: '@' + agent.handle + ' · 待批准执行',
                body: room.name, data: { kind: 'org_room', roomId, orgSlug: room.org.slug, url: '/org/' + encodeURIComponent(room.org.slug) + '?tab=todos' },
            }).catch(() => {});
        });
        return;
    }
    const [job] = result.dispatches;
    requireOrg(job && job.agentId === agent.id, 'issue_dispatch_blocked', 409, { reason: result.systemNote });
    await tx.orgTeamIssue.update({ where: { id: issueId }, data: {
        executionRequestId: null, executionDispatchId: job.id, status: 'claimed',
    } });
    await post(job.status === 'offline_queued' ? '执行机离线，已排队。' : '已派发，等待执行机接单。');
    if (job.targetMachineId) afterTx(tx, () => notifyDaemonDispatch(job.ownerAccountId, job.targetMachineId!, job.id, room.id, job.agentId));
}

async function finishIssueExecution(tx: Tx, dispatchId: string, reply?: string) {
    const where = { executionDispatchId: dispatchId, status: { in: ['in_progress', 'awaiting_input'] } };
    const pr = reply?.match(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/[1-9]\d*\b/i)?.[0];
    await tx.orgTeamIssue.updateMany({ where, data: reply ? {
        status: 'in_review', reviewRequestedAt: new Date(), deliverySummary: reply.slice(0, 4000),
        ...(pr ? { prUrl: pr } : {}),
    } : { status: 'awaiting_input' } });
}

export async function postOrgRoomMessage(
    accountId: string,
    roomId: string,
    input: OrgRoomMessagePost,
): Promise<{ message: OrgRoomMessageView; dispatches: OrgRoomDispatchView[] }> {
    const { room } = await resolveRoomAccess(accountId, roomId);
    if (input.linkedSessionId) {
        const owned = await db.session.findFirst({ where: { id: input.linkedSessionId, accountId }, select: { id: true } });
        requireOrg(owned, 'session_not_found', 404);
    }
    const textMentions = parseRoomMentions(input.body);
    const inputTargets = input.mentionTargets ?? [];
    for (const handle of textMentions.filter(name => name === 'github' || name === 'gitlab')) {
        // One explicit namesake selection cannot authorize a second provider query.
        requireOrg((input.body.match(/@git(?:hub|lab)\b/gi) ?? []).length === 1 &&
            !/@git(?:hub|lab)\s+[\w.-]+(?:\/[\w.-]+)+[#!]\d+\b/i.test(input.body) &&
            inputTargets.some(t => t.id && (t.kind === 'agent' && t.handle?.toLowerCase() === handle || t.kind === 'human' && t.displayName.toLowerCase() === handle)),
            'choose_code_provider_or_member', 400);
    }

    // Resolve structured mention targets (agents + humans + @all / @所有人)
    const mentionAll = inputTargets.some(t => t.kind === 'all') ||
        /(?:^|[\s(（[【])@(?:all|所有人)(?=$|[\s.,!?;:，。！？、：；)）\]】])/i.test(input.body);

    const candidateAgentHandles = new Set<string>(textMentions.filter(name => name !== 'github' && name !== 'gitlab'));
    const candidateAgentIds = new Set<string>();
    const candidateHumanIds = new Set<string>();
    for (const t of inputTargets) {
        if (t.kind === 'agent') {
            if (t.handle) candidateAgentHandles.add(t.handle.toLowerCase());
            if (t.id) candidateAgentIds.add(t.id);
        } else if (t.kind === 'human' && t.id) {
            candidateHumanIds.add(t.id);
        }
    }

    const isTeamScopedRoom = room.visibility !== 'org' || room.teamId != null;
    const [matchedAgents, activeMembers] = await Promise.all([
        (candidateAgentHandles.size > 0 || candidateAgentIds.size > 0)
            ? db.orgAgent.findMany({
                where: {
                    orgId: room.orgId,
                    enabled: true,
                    OR: [
                        ...(candidateAgentHandles.size > 0 ? [{ handle: { in: [...candidateAgentHandles] } }] : []),
                        ...(candidateAgentIds.size > 0 ? [{ id: { in: [...candidateAgentIds] } }] : []),
                    ],
                },
                select: { id: true, handle: true, displayName: true },
            })
            : Promise.resolve([]),
        (!isTeamScopedRoom && (candidateHumanIds.size > 0 || textMentions.length > 0))
            ? db.organizationMember.findMany({
                where: { orgId: room.orgId, status: 'active' },
                select: { accountId: true },
            })
            : Promise.resolve([]),
    ]);

    // Only resolve the current audience, including live guest grants.
    const activeMemberIdSet = isTeamScopedRoom ? await roomAudience(roomId) : new Set(activeMembers.map(m => m.accountId));
    const resolvedHumanIds = new Set<string>([...candidateHumanIds].filter(id => activeMemberIdSet.has(id)));

    // Also match typed @username against org members
    const humanLookupIds = textMentions.length > 0 ? [...activeMemberIdSet] : [...resolvedHumanIds];
    const [humanAccounts, humanIdentMap] = humanLookupIds.length > 0
        ? await Promise.all([
            db.account.findMany({ where: { id: { in: humanLookupIds } }, select: { id: true, firstName: true, lastName: true, username: true } }),
            identitiesOf(humanLookupIds),
        ])
        : [[], new Map()];
    const humanAcctMap = new Map(humanAccounts.map(a => [a.id, a]));

    if (textMentions.length > 0) {
        const mentionSet = new Set(textMentions.filter(name => name !== 'github' && name !== 'gitlab'));
        for (const a of humanAccounts) {
            const uname = a.username?.toLowerCase();
            const handle = humanIdentMap.get(a.id)?.handle?.toLowerCase();
            if ((uname && mentionSet.has(uname)) || (handle && mentionSet.has(handle))) {
                resolvedHumanIds.add(a.id);
            }
        }
    }

    const resolvedTargets: OrgRoomMentionTarget[] = [];
    if (mentionAll) {
        resolvedTargets.push({ kind: 'all', handle: 'all', displayName: '所有人' });
    }
    for (const ag of matchedAgents) {
        resolvedTargets.push({ kind: 'agent', id: ag.id, handle: ag.handle, displayName: ag.displayName });
    }
    for (const uid of resolvedHumanIds) {
        const acct = humanAcctMap.get(uid) ?? { firstName: null, lastName: null, username: null };
        const ident = humanIdentMap.get(uid);
        const dn = displayNameOf(acct, ident);
        const h = acct.username ?? ident?.handle ?? undefined;
        resolvedTargets.push({ kind: 'human', id: uid, ...(h ? { handle: h } : {}), displayName: dn });
    }

    const dispatchHandles = [...new Set([
        ...textMentions.filter(name => name !== 'github' && name !== 'gitlab'),
        ...matchedAgents.map(a => a.handle.toLowerCase()),
    ])];

    // B-1047: Proactive bot listening when a human sends a message without explicit @mentions.
    // Never fires on agent-to-agent messages or when the human explicitly @mentioned another human.
    const PROACTIVE_MAX_BOTS = 3;
    const roomBotReplyMode: OrgRoomBotReplyMode = (room.botReplyMode as OrgRoomBotReplyMode) ?? 'smart';
    let proactiveHandles: string[] = [];
    if (
        matchedAgents.length === 0
        && resolvedHumanIds.size === 0
        && !mentionAll
        && roomBotReplyMode !== 'mention_only'
    ) {
        let replyTargetAgentHandle: string | null = null;
        if (input.replyToMessageId) {
            const parentMsg = await db.orgRoomMessage.findFirst({
                where: { id: input.replyToMessageId, roomId: room.id, deletedAt: null },
                select: { senderKind: true, senderAgentId: true },
            });
            if (parentMsg?.senderKind === 'agent' && parentMsg.senderAgentId) {
                const replyAgent = await db.orgAgent.findFirst({
                    where: { id: parentMsg.senderAgentId, orgId: room.orgId, enabled: true, paused: false },
                    select: { handle: true },
                });
                if (replyAgent) replyTargetAgentHandle = replyAgent.handle.toLowerCase();
            }
        }
        if (replyTargetAgentHandle) {
            proactiveHandles = [replyTargetAgentHandle];
        } else {
            const [roomAgentParts, activeRoomDispatches] = await Promise.all([
                db.orgRoomParticipant.findMany({
                    where: { roomId: room.id, kind: 'agent', agentId: { not: null } },
                    include: {
                        agent: {
                            select: { id: true, handle: true, ownerAccountId: true, enabled: true, paused: true, machineIds: true },
                        },
                    },
                    orderBy: { joinedAt: 'asc' },
                }),
                db.orgRoomDispatch.findMany({
                    where: { roomId: room.id, status: { in: ['queued', 'claimed', 'running', 'awaiting_input'] } },
                    select: { agentId: true },
                }),
            ]);
            const busyIds = new Set(activeRoomDispatches.map(d => d.agentId));
            const eligible = roomAgentParts
                .map(p => p.agent)
                .filter((a): a is NonNullable<typeof a> => Boolean(a && a.enabled && !a.paused && !busyIds.has(a.id)));
            if (eligible.length === 1) {
                proactiveHandles = [eligible[0].handle.toLowerCase()];
            } else if (eligible.length > 1) {
                const ownerIds = [...new Set(eligible.map(a => a.ownerAccountId))];
                const onlineMachines = await db.machine.findMany({
                    where: { accountId: { in: ownerIds }, active: true },
                    select: { id: true, accountId: true },
                });
                const onlineByOwner = new Map<string, Set<string>>();
                for (const m of onlineMachines) {
                    let s = onlineByOwner.get(m.accountId);
                    if (!s) { s = new Set(); onlineByOwner.set(m.accountId, s); }
                    s.add(m.id);
                }
                const isAgentOnline = (a: typeof eligible[number]) => {
                    const set = onlineByOwner.get(a.ownerAccountId);
                    if (!set || set.size === 0) return false;
                    const pref = parseMachineIds(a.machineIds);
                    return pref.length === 0 ? true : pref.some(id => set.has(id));
                };
                const onlineEligible = eligible.filter(isAgentOnline);
                const chosen = roomBotReplyMode === 'always'
                    ? [...onlineEligible, ...eligible.filter(a => !isAgentOnline(a))].slice(0, PROACTIVE_MAX_BOTS)
                    : (onlineEligible.length > 0 ? onlineEligible.slice(0, PROACTIVE_MAX_BOTS) : eligible.slice(0, 1));
                proactiveHandles = chosen.map(a => a.handle.toLowerCase());
            }
        }
    }

    const result = await inTx(async (tx) => {
        const seq = await nextRoomSeq(tx, room.id);
        // Ensure human sender is recorded as participant and has read up to this message
        await tx.orgRoomParticipant.upsert({
            where: { roomId_accountId: { roomId: room.id, accountId } },
            create: { roomId: room.id, kind: 'human', accountId, addedByAccountId: accountId, lastReadSeq: seq },
            update: { lastReadSeq: seq },
        });
        // In public org rooms (never team-scoped or private), auto-join @mentioned humans so they see unread & [有人@你]
        if (room.visibility === 'org' && !isTeamScopedRoom && resolvedHumanIds.size > 0) {
            for (const uid of resolvedHumanIds) {
                if (uid === accountId) continue;
                await tx.orgRoomParticipant.upsert({
                    where: { roomId_accountId: { roomId: room.id, accountId: uid } },
                    create: { roomId: room.id, kind: 'human', accountId: uid, addedByAccountId: accountId, lastReadSeq: Math.max(0, seq - 1) },
                    update: {},
                });
            }
        }
        const msg = await tx.orgRoomMessage.create({
            data: {
                roomId: room.id,
                seq,
                senderKind: 'human',
                senderAccountId: accountId,
                body: input.body,
                mentions: dispatchHandles,
                mentionTargets: resolvedTargets,
                replyToMessageId: input.replyToMessageId ?? null,
                linkedSessionId: input.linkedSessionId ?? null,
                chainDepth: 0,
            },
        });
        const useProactive = dispatchHandles.length === 0 && proactiveHandles.length > 0;
        const { dispatches, systemNote } = await enqueueMentionDispatchesTx(
            tx,
            room,
            msg.id,
            useProactive ? proactiveHandles : dispatchHandles,
            0,
            null,
            accountId,
            useProactive ? { proactive: true } : undefined,
        );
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
                    mentionTargets: [],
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
        mentionedHumanIds: [...resolvedHumanIds],
        mentionAll,
    });

    const dispatchViews: OrgRoomDispatchView[] = result.dispatches.map(d => {
        const phase: OrgRoomDispatchPhase = d.status === 'offline_queued' ? 'offline_queued' : 'queued';
        recordDispatchMeta(d.id, {
            phase,
            triggeredByKind: hydrated.senderKind,
            triggeredByHandle: hydrated.senderHandle,
            triggeredByName: hydrated.senderName,
        });
        return attachDispatchMeta({
            id: d.id,
            roomId: room.id,
            orgId: room.orgId,
            agentId: d.agentId,
            agentHandle: d.handle,
            agentDisplayName: d.displayName,
            ownerAccountId: d.ownerAccountId,
            triggerMessageId: result.msg.id,
            targetMachineId: d.targetMachineId,
            sessionId: d.sessionId,
            status: d.status,
            phase,
            triggeredByKind: hydrated.senderKind,
            triggeredByHandle: hydrated.senderHandle,
            triggeredByName: hydrated.senderName,
            chainDepth: d.chainDepth,
            error: null,
            replyMessageId: null,
            createdAt: Date.now(),
            updatedAt: Date.now(),
        });
    });

    for (const d of result.dispatches) {
        if (d.status === 'queued' && d.targetMachineId) {
            notifyDaemonDispatch(d.ownerAccountId, d.targetMachineId, d.id, room.id, d.agentId);
        }
        await broadcastRoomEvent(room.orgId, room.id, room.visibility, 'dispatch', dispatchViews.find(v => v.id === d.id), roomMeta);
    }

    return { message: hydrated, dispatches: dispatchViews };
}

export async function retryOrgRoomDispatch(
    accountId: string,
    roomId: string,
    dispatchId: string,
): Promise<OrgRoomDispatchView> {
    const { room } = await resolveRoomAccess(accountId, roomId, false);
    const existing = await db.orgRoomDispatch.findFirst({
        where: { id: dispatchId, roomId: room.id },
        include: { agent: true },
    });
    requireOrg(existing, 'dispatch_not_found', 404);
    requireOrg(
        existing.status === 'failed' || existing.status === 'timed_out' || existing.status === 'cancelled',
        'dispatch_not_retryable',
        409,
    );
    requireOrg(existing.agent.enabled, 'agent_disabled', 400);

    const participant = await db.orgRoomParticipant.findUnique({
        where: { roomId_agentId: { roomId: room.id, agentId: existing.agentId } },
    });
    const activeMachines = await db.machine.findMany({
        where: { accountId: existing.agent.ownerAccountId, active: true },
        select: { id: true, lastHappyClient: true },
    });
    const routing = selectOrgAgentMachine({
        preferredMachineIds: parseMachineIds(existing.agent.machineIds),
        offlinePolicy: existing.agent.offlinePolicy as OrgAgentOfflinePolicy,
        onlineMachineIds: new Set(activeMachines.filter(m => !needsWorkerUpgrade(m.lastHappyClient)).map(m => m.id)),
        boundMachineId: participant?.boundMachineId ?? null,
    });

    const updated = await inTx(async tx => {
        if (room.linkedIssueId) {
            requireOrg(accountId === existing.ownerAccountId && existing.status !== 'cancelled', 'dispatch_not_retryable', 409);
            // A fresh id prevents a late receipt for the old attempt from completing the retry.
            const next = await tx.orgRoomDispatch.create({ data: {
                roomId, orgId: room.orgId, agentId: existing.agentId, ownerAccountId: existing.ownerAccountId,
                triggerMessageId: existing.triggerMessageId, approvedBy: existing.approvedBy, originActorId: existing.originActorId, chainDepth: existing.chainDepth,
                targetMachineId: routing.machineId, status: routing.status,
            } });
            const changed = await tx.orgTeamIssue.updateMany({
                where: { id: room.linkedIssueId, executionDispatchId: existing.id, status: 'awaiting_input' },
                data: { status: 'claimed', executionDispatchId: next.id },
            });
            requireOrg(changed.count === 1, 'dispatch_not_retryable', 409);
            return next;
        }
        requireOrg(existing.error !== 'handoff_policy_changed' && await mayRun(tx, existing), 'dispatch_not_retryable', 409);
        return tx.orgRoomDispatch.update({
            where: { id: existing.id, status: existing.status },
            data: {
                targetMachineId: routing.machineId,
                sessionId: routing.reusedBound ? (participant?.boundSessionId ?? null) : null,
                status: routing.status, error: null, claimedAt: null, finishedAt: null,
            },
        });
    });
    const retryPhase: OrgRoomDispatchPhase = updated.status === 'offline_queued' ? 'offline_queued' : 'queued';
    recordDispatchMeta(updated.id, { phase: retryPhase, statusText: null, resetSteps: true });
    const view: OrgRoomDispatchView = attachDispatchMeta({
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
        phase: retryPhase,
        chainDepth: updated.chainDepth,
        error: updated.error,
        replyMessageId: updated.replyMessageId,
        createdAt: updated.createdAt.getTime(),
        updatedAt: updated.updatedAt.getTime(),
    });

    if (view.status === 'queued' && view.targetMachineId) {
        notifyDaemonDispatch(view.ownerAccountId, view.targetMachineId, view.id, room.id, view.agentId);
    }
    await broadcastRoomEvent(room.orgId, room.id, room.visibility, 'dispatch', view, { orgSlug: room.org.slug, roomName: room.name });
    return view;
}

// ---- Daemon Dispatch Endpoints (WS-woken + lightweight preflight fallback) ----

export async function claimOrgRoomDispatches(accountId: string, machineId: string, workerVersion = 1): Promise<OrgDaemonDispatchPayload[]> {
    if (workerVersion < ORG_POLICY_WORKER_VERSION) return [];
    // Fast single-query read-only preflight so idle 15 s daemon polls cost ~0 DB load.
    const [preflight] = await db.$queryRaw<Array<{ has_work: boolean }>>`
        SELECT EXISTS (
            SELECT 1 FROM "OrgRoomDispatch"
            WHERE "ownerAccountId" = ${accountId}
              AND ("status" IN ('queued', 'offline_queued') OR ("status" IN ('claimed', 'running', 'awaiting_input')
                AND "updatedAt" < CURRENT_TIMESTAMP - INTERVAL '35 minutes'))
        ) AS has_work`;
    if (!preflight?.has_work) return [];

    const machine = await db.machine.findFirst({ where: { id: machineId, accountId }, select: { id: true } });
    requireOrg(machine, 'machine_not_found', 404);

    const claimed = await inTx(async (tx) => {
        await releaseAbandonedClaims(tx, accountId);
        const page = (cursor?: string) => tx.orgRoomDispatch.findMany({
            // Filter before LIMIT so work pinned to another machine cannot starve this worker.
            where: {
                ownerAccountId: accountId, status: { in: ['queued', 'offline_queued'] },
                OR: [
                    { targetMachineId: machineId },
                    { status: 'offline_queued', agent: { OR: [
                        { machineIds: { equals: [] } },
                        { offlinePolicy: 'queue', machineIds: { path: ['0'], equals: machineId } },
                        { offlinePolicy: { not: 'queue' }, machineIds: { array_contains: [machineId] } },
                    ] } },
                ],
            },
            include: {
                agent: true,
                room: { include: { org: { select: { slug: true, settings: true } } } },
            },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take: 25,
            ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        });
        const accepted: Awaited<ReturnType<typeof page>> = [];
        let cursor: string | undefined;
        do {
            const candidates = await page(cursor);
            for (const d of candidates) {
                if (accepted.length === 10) return accepted;
                const preferred = parseMachineIds(d.agent.machineIds);
                const eligible =
                    d.targetMachineId === machineId ||
                    (d.status === 'offline_queued' && (
                        preferred.length === 0 ||
                        (d.agent.offlinePolicy === 'queue' ? preferred[0] === machineId : preferred.includes(machineId))
                    ));
                if (!eligible) continue;
                if (!await mayRun(tx, d)) {
                    await cancelRoomWork(tx, d);
                    continue;
                }
                if (!await canClaimWork(tx, d.agent, machineId, d.agent.permissionTier !== 'readonly', d.room.linkedIssueId)) continue;
                const res = await tx.orgRoomDispatch.updateMany({
                    where: { id: d.id, status: { in: ['queued', 'offline_queued'] } },
                    data: { status: 'claimed', targetMachineId: machineId, claimedAt: new Date() },
                });
                if (res.count !== 1) continue;
                if (d.room.linkedIssueId) {
                    const issue = await tx.orgTeamIssue.findFirst({
                        where: { id: d.room.linkedIssueId, orgId: d.orgId, linkedRoomId: d.roomId, archivedAt: null },
                        select: { status: true, executionDispatchId: true, executionRequestId: true, teamId: true },
                    });
                    const isExecution = issue?.executionDispatchId === d.id;
                    const trigger = await tx.orgRoomMessage.findFirst({
                        where: { id: d.triggerMessageId, roomId: d.roomId, deletedAt: null }, select: { senderAccountId: true },
                    });
                    const caller = trigger?.senderAccountId;
                    const actors = [...new Set([accountId, ...(caller ? [caller] : [])])];
                    const active = await tx.organizationMember.count({
                        where: { orgId: d.orgId, accountId: { in: actors }, status: 'active' },
                    });
                    const currentTeam = issue && await tx.orgTeamMember.count({
                        where: { teamId: issue.teamId, accountId: { in: actors }, status: 'active' },
                    });
                    const owner = issue && await tx.orgTeamMember.findFirst({
                        where: { teamId: issue.teamId, accountId, status: 'active', team: { archivedAt: null } },
                    });
                    const member = issue && await tx.orgTeamAgent.findFirst({
                        where: { teamId: issue.teamId, agentId: d.agentId, approvalStatus: 'approved' },
                    });
                    const externalDenied = caller !== accountId && (externalIntakeFrozen(d.room.org.settings)
                        || d.agent.callerScope === 'owner_only'
                        || d.agent.callerScope === 'allowlist' && (!caller || !parseMachineIds(d.agent.allowedCallerIds).includes(caller)));
                    if (!issue || !caller || active !== actors.length || currentTeam !== actors.length || externalDenied
                        || !owner || !member || issue.executionRequestId || ['done', 'cancelled'].includes(issue.status)
                        || !d.agent.enabled || d.agent.paused || d.agent.approvalStatus !== 'approved') {
                        await tx.orgRoomDispatch.update({ where: { id: d.id }, data: {
                            status: 'cancelled', error: 'issue_execution_unavailable', finishedAt: new Date(),
                        } });
                        if (isExecution) await tx.orgTeamIssue.updateMany({
                            where: { id: d.room.linkedIssueId, status: 'claimed', executionDispatchId: d.id },
                            data: { status: 'open', executionDispatchId: null, claimStatus: 'none', assigneeAgentId: null },
                        });
                        continue;
                    }
                    const changed = await tx.orgTeamIssue.updateMany({
                        where: { id: d.room.linkedIssueId, executionDispatchId: d.id, status: 'claimed' },
                        data: { status: 'in_progress' },
                    });
                    if (isExecution && !changed.count) {
                        await tx.orgRoomDispatch.update({ where: { id: d.id }, data: { status: 'cancelled', finishedAt: new Date() } });
                        continue;
                    }
                }
                accepted.push(d);
            }
            cursor = candidates.length === 25 ? candidates[candidates.length - 1].id : undefined;
        } while (cursor);
        return accepted;
    });

    if (claimed.length === 0) return [];

    const payloads: OrgDaemonDispatchPayload[] = [];
    for (const d of claimed) {
        const [participant, triggerRaw, recentRaw, roomParticipantsRaw, roomAgentCount, orgAgentsRaw, busyDispatches] = await Promise.all([
            db.orgRoomParticipant.findUnique({ where: { roomId_agentId: { roomId: d.roomId, agentId: d.agentId } } }),
            db.orgRoomMessage.findUnique({ where: { id: d.triggerMessageId } }),
            db.orgRoomMessage.findMany({ where: { roomId: d.roomId }, orderBy: { seq: 'desc' }, take: 15 }),
            db.orgRoomParticipant.findMany({ where: { roomId: d.roomId, kind: 'human' }, select: { accountId: true } }),
            db.orgRoomParticipant.count({ where: { roomId: d.roomId, kind: 'agent' } }),
            db.orgAgent.findMany({ where: { orgId: d.orgId, enabled: true }, orderBy: { handle: 'asc' } }),
            db.orgRoomDispatch.findMany({
                where: { roomId: d.roomId, status: { in: ['claimed', 'running', 'awaiting_input'] } },
                select: { agentId: true },
            }),
        ]);
        if (!triggerRaw) continue;
        const [trigger] = await hydrateMessages([triggerRaw]);
        const recent = await hydrateMessages([...recentRaw].reverse());

        // B-1047: Derive triggerReason so the daemon knows whether this was an explicit @mention or proactive listening.
        const handleLower = d.agent.handle.toLowerCase();
        const explicitlyMentioned = trigger.mentions.some(m => m.toLowerCase() === handleLower)
            || (trigger.mentionTargets ?? []).some(t => t.kind === 'agent' && (t.id === d.agentId || t.handle?.toLowerCase() === handleLower));
        let triggerReason: OrgRoomDispatchTriggerReason = 'mention';
        if (!explicitlyMentioned) {
            const repliedParent = trigger.replyToMessageId
                ? (recentRaw.find(m => m.id === trigger.replyToMessageId)
                    ?? await db.orgRoomMessage.findUnique({ where: { id: trigger.replyToMessageId }, select: { senderKind: true, senderAgentId: true } }))
                : null;
            if (repliedParent?.senderKind === 'agent' && repliedParent.senderAgentId === d.agentId) {
                triggerReason = 'reply_to_bot';
            } else if (roomAgentCount <= 1) {
                triggerReason = 'single_bot_room';
            } else {
                triggerReason = 'proactive';
            }
        }

        // B-1040: Broadcast `claimed` immediately so room members see "Accepted / 已接单" right away!
        const claimedSessionId = d.sessionId ?? participant?.boundSessionId ?? null;
        recordDispatchMeta(d.id, {
            phase: 'claimed',
            triggeredByKind: trigger.senderKind,
            triggeredByHandle: trigger.senderHandle,
            triggeredByName: trigger.senderName,
        });
        await broadcastRoomEvent(
            d.orgId,
            d.roomId,
            d.room.visibility,
            'dispatch',
            attachDispatchMeta({
                id: d.id,
                roomId: d.roomId,
                orgId: d.orgId,
                agentId: d.agentId,
                agentHandle: d.agent.handle,
                agentDisplayName: d.agent.displayName,
                ownerAccountId: d.ownerAccountId,
                triggerMessageId: d.triggerMessageId,
                targetMachineId: machineId,
                sessionId: claimedSessionId,
                status: 'claimed',
                phase: 'claimed',
                triggeredByKind: trigger.senderKind,
                triggeredByHandle: trigger.senderHandle,
                triggeredByName: trigger.senderName,
                chainDepth: d.chainDepth,
                error: null,
                replyMessageId: null,
                createdAt: d.createdAt.getTime(),
                updatedAt: Date.now(),
            }),
            { orgSlug: d.room.org.slug, roomName: d.room.name },
        );

        // B-1040: Build Room Roster so agents know all humans and peer @agents (roles, online/busy state)
        const humanIds = roomParticipantsRaw.map(p => p.accountId).filter((v): v is string => !!v);
        const [humanAccts, humanIdents, enrichedAgents] = await Promise.all([
            humanIds.length > 0
                ? db.account.findMany({ where: { id: { in: humanIds } }, select: { id: true, firstName: true, lastName: true, username: true } })
                : Promise.resolve([]),
            identitiesOf(humanIds),
            enrichAgents(orgAgentsRaw),
        ]);
        const busyAgentIds = new Set(busyDispatches.map(b => b.agentId));
        const roomRoster: OrgDaemonRosterEntry[] = [
            ...humanAccts.map((a) => ({
                kind: 'human' as const,
                handle: a.username ?? humanIdents.get(a.id)?.handle ?? null,
                displayName: displayNameOf(a, humanIdents.get(a.id)),
                online: true,
            })),
            ...enrichedAgents.map((a) => ({
                kind: 'agent' as const,
                handle: a.handle,
                displayName: a.displayName,
                description: a.description,
                online: a.online,
                busy: busyAgentIds.has(a.id),
                permissionTier: a.permissionTier,
            })),
        ];

        const issue = d.room.linkedIssueId ? await db.orgTeamIssue.findFirst({
            where: { id: d.room.linkedIssueId, orgId: d.orgId, linkedRoomId: d.roomId },
            select: { id: true, projectId: true },
        }) : null;
        const mapping = issue?.projectId ? await db.projectLocalMapping.findUnique({
            where: { projectId_accountId_machineId: { projectId: issue.projectId, accountId, machineId } },
        }) : null;
        payloads.push({
            ...(issue ? { issueId: issue.id, projectId: issue.projectId, expectedBranch: mapping?.expectedBranch } : {}),
            teamId: d.room.teamId,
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
            directory: issue?.projectId ? mapping?.localPath ?? null : d.agent.directory,
            permissionTier: d.agent.permissionTier as OrgAgentPermissionTier,
            boundSessionId: issue ? null : participant?.boundSessionId ?? null,
            boundMachineId: participant?.boundMachineId ?? null,
            triggerMessage: {
                id: trigger.id,
                seq: trigger.seq,
                senderName: trigger.senderName,
                senderHandle: trigger.senderHandle,
                senderKind: trigger.senderKind,
                replyToMessageId: trigger.replyToMessageId,
                body: trigger.body,
                createdAt: trigger.createdAt,
            },
            recentMessages: recent.map(m => ({
                seq: m.seq,
                senderName: m.senderName,
                senderHandle: m.senderHandle,
                senderKind: m.senderKind,
                replyToMessageId: m.replyToMessageId,
                body: m.body,
                createdAt: m.createdAt,
            })),
            roomRoster,
            chainDepth: d.chainDepth,
            delegated: Boolean(issue) || (d.originActorId ?? trigger.senderAccountId) !== d.ownerAccountId,
            originActorId: d.originActorId ?? trigger.senderAccountId ?? null,
            systemInstructions: d.agent.systemInstructions ?? '',
            allowedDirectories: parseMachineIds(d.agent.allowedDirectories),
            allowedTools: parseMachineIds(d.agent.allowedTools),
            worktreePolicy: (d.agent.worktreePolicy as OrgAgentWorktreePolicy) ?? 'auto',
            triggerReason,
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
        requireOrg(await mayRun(tx, dispatch), 'handoff_policy_changed', 409);
        const bound = await tx.orgRoomDispatch.updateMany({
            where: { id: dispatch.id, targetMachineId: machineId, status: { in: ['claimed', 'running'] } },
            data: { status: 'running', sessionId },
        });
        requireOrg(bound.count, 'dispatch_not_active', 409);
        await tx.orgRoomParticipant.updateMany({
            where: { roomId: dispatch.roomId, agentId: dispatch.agentId },
            data: { boundSessionId: sessionId, boundMachineId: machineId },
        });
    });

    recordDispatchMeta(dispatch.id, { phase: 'thinking' });
    await broadcastRoomEvent(
        dispatch.room.orgId,
        dispatch.room.id,
        dispatch.room.visibility,
        'dispatch',
        attachDispatchMeta({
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
            phase: 'thinking',
            chainDepth: dispatch.chainDepth,
            error: null,
            replyMessageId: null,
            createdAt: dispatch.createdAt.getTime(),
            updatedAt: Date.now(),
        }),
    );
    // B-1040: Sync boundSessionId to room participants live so always-on Watch controls appear without reload!
    await broadcastRoomEvent(dispatch.room.orgId, dispatch.room.id, dispatch.room.visibility, 'participant', {
        action: 'bound',
        agentId: dispatch.agentId,
        boundSessionId: sessionId,
        boundMachineId: machineId,
    });
    return { ok: true };
}

/** B-1040: Report intermediate progress/phase/tool step for a live OrgRoom dispatch. */
export async function reportOrgRoomDispatchProgress(
    accountId: string,
    dispatchId: string,
    input: OrgRoomDispatchProgress,
): Promise<{ dispatch: OrgRoomDispatchView }> {
    const dispatch = await db.orgRoomDispatch.findUnique({
        where: { id: dispatchId },
        include: {
            room: { select: { id: true, orgId: true, teamId: true, name: true, visibility: true, org: { select: { slug: true } } } },
            agent: { select: { handle: true, displayName: true } },
        },
    });
    requireOrg(dispatch && dispatch.ownerAccountId === accountId, 'dispatch_not_found', 404);
    if (['claimed', 'running', 'awaiting_input', 'queued'].includes(dispatch.status)) {
        requireOrg(await mayRun(db, dispatch), 'handoff_policy_changed', 409);
    }
    if (dispatch.status === 'completed' || dispatch.status === 'failed' || dispatch.status === 'cancelled') {
        return {
            dispatch: attachDispatchMeta({
                id: dispatch.id,
                roomId: dispatch.roomId,
                orgId: dispatch.orgId,
                agentId: dispatch.agentId,
                agentHandle: dispatch.agent.handle,
                agentDisplayName: dispatch.agent.displayName,
                ownerAccountId: dispatch.ownerAccountId,
                triggerMessageId: dispatch.triggerMessageId,
                targetMachineId: dispatch.targetMachineId,
                sessionId: dispatch.sessionId,
                status: dispatch.status as OrgRoomDispatchStatus,
                chainDepth: dispatch.chainDepth,
                error: dispatch.error,
                replyMessageId: dispatch.replyMessageId,
                createdAt: dispatch.createdAt.getTime(),
                updatedAt: dispatch.updatedAt.getTime(),
            }),
        };
    }

    const nextPhase: OrgRoomDispatchPhase = input.phase ?? 'thinking';
    const nextStatus: OrgRoomDispatchStatus =
        nextPhase === 'spawning' ? dispatch.status as OrgRoomDispatchStatus : nextPhase === 'awaiting_input'
            ? 'awaiting_input'
            : (dispatch.status === 'claimed' || dispatch.status === 'queued' || dispatch.status === 'awaiting_input'
                ? 'running'
                : dispatch.status as OrgRoomDispatchStatus);
    const nextSessionId = input.sessionId ?? dispatch.sessionId;
    if (input.sessionId && input.sessionId !== dispatch.sessionId) requireOrg(await db.session.findFirst({
        where: { id: input.sessionId, accountId }, select: { id: true },
    }), 'session_not_found', 404);

    if (nextStatus !== dispatch.status || nextSessionId !== dispatch.sessionId) {
        await inTx(async tx => {
            const changed = await tx.orgRoomDispatch.updateMany({
                where: { id: dispatch.id, status: dispatch.status },
                data: { status: nextStatus, ...(nextSessionId ? { sessionId: nextSessionId } : {}) },
            });
            requireOrg(changed.count, 'dispatch_changed', 409);
            await tx.orgTeamIssue.updateMany({
                where: { executionDispatchId: dispatch.id, status: { in: ['in_progress', 'awaiting_input'] } },
                data: { status: nextStatus === 'awaiting_input' ? 'awaiting_input' : 'in_progress' },
            });
        });
    }

    recordDispatchMeta(dispatch.id, {
        phase: nextPhase,
        statusText: input.statusText,
        stepText: input.statusText,
    });

    const view = attachDispatchMeta({
        id: dispatch.id,
        roomId: dispatch.roomId,
        orgId: dispatch.orgId,
        agentId: dispatch.agentId,
        agentHandle: dispatch.agent.handle,
        agentDisplayName: dispatch.agent.displayName,
        ownerAccountId: dispatch.ownerAccountId,
        triggerMessageId: dispatch.triggerMessageId,
        targetMachineId: dispatch.targetMachineId,
        sessionId: nextSessionId,
        status: nextStatus,
        phase: nextPhase,
        statusText: input.statusText,
        chainDepth: dispatch.chainDepth,
        error: null,
        replyMessageId: null,
        createdAt: dispatch.createdAt.getTime(),
        updatedAt: Date.now(),
    });
    await broadcastRoomEvent(
        dispatch.room.orgId,
        dispatch.room.id,
        dispatch.room.visibility,
        'dispatch',
        view,
        { orgSlug: dispatch.room.org.slug, roomName: dispatch.room.name },
    );
    return { dispatch: view };
}

/** B-1040: Called by `org_room_status` MCP tool from inside a bound room session. */
export async function postOrgRoomStatusFromSession(
    accountId: string,
    sessionId: string,
    input: { roomId?: string; statusText: string; phase?: OrgRoomDispatchPhase },
): Promise<{ ok: true; dispatch: OrgRoomDispatchView | null }> {
    const participant = await db.orgRoomParticipant.findFirst({
        where: {
            kind: 'agent',
            boundSessionId: sessionId,
            ...(input.roomId ? { roomId: input.roomId } : {}),
            agent: { ownerAccountId: accountId },
        },
        select: { roomId: true, agentId: true },
    });
    requireOrg(participant && participant.agentId, 'session_not_in_org_room', 404);
    const activeDispatch = await db.orgRoomDispatch.findFirst({
        where: {
            roomId: participant.roomId,
            agentId: participant.agentId,
            ownerAccountId: accountId,
            status: { in: ['queued', 'claimed', 'running', 'awaiting_input'] },
        },
        orderBy: { createdAt: 'desc' },
    });
    if (!activeDispatch) {
        return { ok: true, dispatch: null };
    }
    const { dispatch } = await reportOrgRoomDispatchProgress(accountId, activeDispatch.id, {
        phase: input.phase ?? 'thinking',
        statusText: input.statusText,
        sessionId,
    });
    return { ok: true, dispatch };
}

/** B-1040: Cancel an in-flight OrgRoom dispatch from the room UI and notify the owning daemon. */
export async function cancelOrgRoomDispatch(
    accountId: string,
    roomId: string,
    dispatchId: string,
    reason?: string,
): Promise<OrgRoomDispatchView> {
    const { room } = await resolveRoomAccess(accountId, roomId, false);
    const existing = await db.orgRoomDispatch.findFirst({
        where: { id: dispatchId, roomId: room.id },
        include: { agent: true },
    });
    requireOrg(existing, 'dispatch_not_found', 404);
    requireOrg(
        existing.status === 'queued' || existing.status === 'offline_queued' || existing.status === 'claimed' || existing.status === 'running' || existing.status === 'awaiting_input',
        'dispatch_not_cancellable',
        409,
    );
    const errText = reason?.trim() || 'Cancelled by room member';
    const updated = await inTx(async tx => {
        const changed = await tx.orgRoomDispatch.updateMany({
            where: { id: existing.id, status: existing.status },
            data: { status: 'cancelled', error: errText.slice(0, 240), finishedAt: new Date() },
        });
        requireOrg(changed.count === 1, 'dispatch_not_cancellable', 409);
        await tx.orgTeamIssue.updateMany({
            where: { executionDispatchId: existing.id, status: { in: ['claimed', 'in_progress', 'awaiting_input'] } },
            data: { status: 'open', executionDispatchId: null, assigneeAgentId: null, claimStatus: 'none' },
        });
        return tx.orgRoomDispatch.findUniqueOrThrow({ where: { id: existing.id } });
    });
    return publishRoomCancellation(updated, existing.agent, room, errText);
}

export async function publishRoomCancellation(
    updated: import('@prisma/client').OrgRoomDispatch,
    agent: { handle: string; displayName: string },
    room: { id: string; orgId: string; name: string; visibility: string; org: { slug: string } },
    errText: string,
) {
    recordDispatchMeta(updated.id, { phase: 'cancelled', statusText: errText });
    const view = attachDispatchMeta({
        id: updated.id,
        roomId: updated.roomId,
        orgId: updated.orgId,
        agentId: updated.agentId,
        agentHandle: agent.handle,
        agentDisplayName: agent.displayName,
        ownerAccountId: updated.ownerAccountId,
        triggerMessageId: updated.triggerMessageId,
        targetMachineId: updated.targetMachineId,
        sessionId: updated.sessionId,
        status: 'cancelled',
        phase: 'cancelled',
        statusText: errText,
        chainDepth: updated.chainDepth,
        error: updated.error,
        replyMessageId: updated.replyMessageId,
        createdAt: updated.createdAt.getTime(),
        updatedAt: updated.updatedAt.getTime(),
    });
    if (updated.targetMachineId) {
        notifyDaemonDispatchCancel(updated.ownerAccountId, updated.targetMachineId, updated.id, room.id, updated.agentId, updated.sessionId);
    }
    await broadcastRoomEvent(room.orgId, room.id, room.visibility, 'dispatch', view, { orgSlug: room.org.slug, roomName: room.name });
    return view;
}

export async function completeOrgRoomDispatch(
    accountId: string,
    dispatchId: string,
    input: { replyBody?: string; linkedSessionId?: string; error?: string; silentSkip?: boolean },
): Promise<{ message: OrgRoomMessageView | null; alreadyCompleted: boolean }> {
    const dispatch = await db.orgRoomDispatch.findUnique({
        where: { id: dispatchId },
        include: {
            room: { select: { id: true, orgId: true, teamId: true, name: true, visibility: true, org: { select: { slug: true } } } },
            agent: { select: { id: true, handle: true, displayName: true } },
        },
    });
    requireOrg(dispatch && dispatch.ownerAccountId === accountId, 'dispatch_not_found', 404);

    // Idempotent: if already completed/replied (e.g. via org_room_post MCP tool) or cancelled, never double-post
    if (['cancelled', 'failed', 'timed_out'].includes(dispatch.status)) {
        return { message: null, alreadyCompleted: true };
    }
    if (dispatch.status === 'completed' && dispatch.replyMessageId) {
        const existing = await db.orgRoomMessage.findUnique({ where: { id: dispatch.replyMessageId } });
        const hydrated = existing ? (await hydrateMessages([existing]))[0] : null;
        return { message: hydrated, alreadyCompleted: true };
    }

    if (!await mayRun(db, dispatch)) {
        await inTx(tx => cancelRoomWork(tx, dispatch));
        return { message: null, alreadyCompleted: true };
    }
    if (input.linkedSessionId && input.replyBody?.trim()) requireOrg(await db.session.findFirst({
        where: { id: input.linkedSessionId, accountId }, select: { id: true },
    }), 'session_not_found', 404);
    if (input.error) {
        const safeError = redactOrgSecrets(input.error).text.slice(0, 500);
        const failed = await inTx(async tx => {
            const changed = await tx.orgRoomDispatch.updateMany({
                where: { id: dispatch.id, status: { in: ['claimed', 'running', 'awaiting_input'] } },
                data: { status: 'failed', error: safeError, finishedAt: new Date() },
            });
            if (changed.count) await finishIssueExecution(tx, dispatch.id);
            return changed.count;
        });
        if (!failed) return { message: null, alreadyCompleted: true };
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
            error: safeError,
            replyMessageId: null,
            createdAt: dispatch.createdAt.getTime(),
            updatedAt: Date.now(),
        });
        return { message: null, alreadyCompleted: false };
    }

    const rawBody = input.replyBody?.trim() ?? '';
    const isNoReplyToken = /^\[?\s*NO_REPLY\s*\]?$/i.test(rawBody);
    const body = (rawBody && !isNoReplyToken) ? redactOrgSecrets(rawBody).text : '';
    const mentions = parseRoomMentions(body);
    const linkedSessionId = input.linkedSessionId ?? dispatch.sessionId ?? null;
    // B-1047: Check whether this dispatch was proactive (not explicitly @mentioned) so [NO_REPLY] / silentSkip exits cleanly.
    let allowSilentSkip = Boolean(input.silentSkip);
    if (!allowSilentSkip && isNoReplyToken) {
        const triggerMsg = await db.orgRoomMessage.findUnique({
            where: { id: dispatch.triggerMessageId },
            select: { mentions: true },
        });
        const triggerMentions = Array.isArray(triggerMsg?.mentions)
            ? triggerMsg!.mentions.filter((v): v is string => typeof v === 'string').map(v => v.toLowerCase())
            : [];
        if (!triggerMentions.includes(dispatch.agent.handle.toLowerCase())) {
            allowSilentSkip = true;
        }
    }

    const txRes = await inTx(async (tx) => {
        const acquired = await tx.orgRoomDispatch.updateMany({
            where: { id: dispatch.id, status: { in: ['claimed', 'running', 'awaiting_input'] } },
            data: { finishedAt: new Date() },
        });
        if (!acquired.count) {
            return { alreadyCompleted: true as const, msg: null, dispatches: [], sysMsg: null };
        }
        const isIssueJob = await tx.orgTeamIssue.findUnique({ where: { executionDispatchId: dispatch.id }, select: { id: true } });
        if (isIssueJob) await finishIssueExecution(tx, dispatch.id, body || undefined);
        if (!isIssueJob && allowSilentSkip && !body) {
            await tx.orgRoomDispatch.update({
                where: { id: dispatch.id },
                data: {
                    status: 'completed',
                    error: null,
                    replyMessageId: null,
                    sessionId: linkedSessionId,
                    finishedAt: new Date(),
                },
            });
            return { alreadyCompleted: false as const, msg: null, existingReplyId: null as string | null, emptyFailureError: null as string | null, dispatches: [], sysMsg: null };
        }
        if (!body) {
            // B-1044: Never silently swallow an empty completion!
            // First check if the agent already posted via `org_room_post` MCP tool during this dispatch.
            const alreadyPosted = await tx.orgRoomMessage.findFirst({
                where: {
                    roomId: dispatch.roomId,
                    senderKind: 'agent',
                    senderAgentId: dispatch.agentId,
                    createdAt: { gte: dispatch.createdAt },
                    deletedAt: null,
                },
                orderBy: { seq: 'desc' },
            });
            if (!isIssueJob && alreadyPosted) {
                await tx.orgRoomDispatch.update({
                    where: { id: dispatch.id },
                    data: {
                        status: 'completed',
                        error: null,
                        replyMessageId: alreadyPosted.id,
                        sessionId: linkedSessionId,
                        finishedAt: new Date(),
                    },
                });
                return { alreadyCompleted: false as const, msg: null, existingReplyId: alreadyPosted.id, emptyFailureError: null as string | null, dispatches: [], sysMsg: null };
            }
            const emptyErr = 'Agent finished turn without posting a room reply (open live session to view output or retry).';
            await tx.orgRoomDispatch.update({
                where: { id: dispatch.id },
                data: {
                    status: 'failed',
                    error: emptyErr,
                    sessionId: linkedSessionId,
                    finishedAt: new Date(),
                },
            });
            return { alreadyCompleted: false as const, msg: null, existingReplyId: null as string | null, emptyFailureError: emptyErr, dispatches: [], sysMsg: null };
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
            data: { status: 'completed', error: null, replyMessageId: msg.id, sessionId: linkedSessionId, finishedAt: new Date() },
        });

        // Agent-to-agent @mention chaining (guarded by MAX_ORG_ROOM_CHAIN_DEPTH)
        const { dispatches, systemNote } = await enqueueMentionDispatchesTx(
            tx,
            dispatch.room,
            msg.id,
            mentions,
            dispatch.chainDepth,
            dispatch.agentId,
            dispatch.originActorId ?? accountId,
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
        return { alreadyCompleted: false as const, msg, existingReplyId: null as string | null, emptyFailureError: null as string | null, dispatches, sysMsg };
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
    const finalStatus: OrgRoomDispatchStatus = txRes.emptyFailureError ? 'failed' : 'completed';
    recordDispatchMeta(dispatch.id, {
        phase: finalStatus,
        statusText: txRes.emptyFailureError ?? null,
    });
    await broadcastRoomEvent(dispatch.room.orgId, dispatch.room.id, dispatch.room.visibility, 'dispatch', attachDispatchMeta({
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
        status: finalStatus,
        phase: finalStatus,
        statusText: txRes.emptyFailureError ?? null,
        chainDepth: dispatch.chainDepth,
        error: txRes.emptyFailureError,
        replyMessageId: txRes.msg?.id ?? txRes.existingReplyId ?? null,
        createdAt: dispatch.createdAt.getTime(),
        updatedAt: Date.now(),
    }), roomMeta);
    for (const d of txRes.dispatches) {
        const childPhase: OrgRoomDispatchPhase = d.status === 'offline_queued' ? 'offline_queued' : 'queued';
        recordDispatchMeta(d.id, {
            phase: childPhase,
            triggeredByKind: 'agent',
            triggeredByHandle: dispatch.agent.handle,
            triggeredByName: dispatch.agent.displayName,
        });
        if (d.status === 'queued' && d.targetMachineId) {
            notifyDaemonDispatch(d.ownerAccountId, d.targetMachineId, d.id, dispatch.roomId, d.agentId);
        }
        // B-1040: Broadcast agent->agent handoff dispatch so room sees the next agent immediately!
        await broadcastRoomEvent(
            dispatch.room.orgId,
            dispatch.room.id,
            dispatch.room.visibility,
            'dispatch',
            attachDispatchMeta({
                id: d.id,
                roomId: dispatch.roomId,
                orgId: dispatch.orgId,
                agentId: d.agentId,
                agentHandle: d.handle,
                agentDisplayName: d.displayName,
                ownerAccountId: d.ownerAccountId,
                triggerMessageId: txRes.msg?.id ?? dispatch.triggerMessageId,
                targetMachineId: d.targetMachineId,
                sessionId: d.sessionId,
                status: d.status,
                phase: childPhase,
                triggeredByKind: 'agent',
                triggeredByHandle: dispatch.agent.handle,
                triggeredByName: dispatch.agent.displayName,
                chainDepth: d.chainDepth,
                error: null,
                replyMessageId: null,
                createdAt: Date.now(),
                updatedAt: Date.now(),
            }),
            roomMeta,
        );
    }
    return { message: hydrated, alreadyCompleted: false };
}

/** Called by `org_room_post` MCP tool from inside a bound room session. */
export async function postOrgRoomMessageFromSession(
    accountId: string,
    sessionId: string,
    input: { roomId?: string; body: string; replyToMessageId?: string },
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
            ownerAccountId: accountId, sessionId,
            status: { in: ['claimed', 'running', 'awaiting_input'] },
        },
        orderBy: { createdAt: 'desc' },
    });
    if (activeDispatch && (!input.replyToMessageId || input.replyToMessageId === activeDispatch.triggerMessageId)) {
        const res = await completeOrgRoomDispatch(accountId, activeDispatch.id, {
            replyBody: input.body,
            linkedSessionId: sessionId,
        });
        requireOrg(res.message, 'empty_reply', 400);
        return { message: res.message };
    }

    requireOrg(activeDispatch ? await mayRun(db, activeDispatch) : await roomReader(participant.room, accountId),
        'room_access_denied', 403);
    // Proactive or thread-targeted agent post into its bound room (depth 1), with outbound secret redaction
    const safePostBody = redactOrgSecrets(input.body).text;
    const mentions = parseRoomMentions(safePostBody);
    const txRes = await inTx(async (tx) => {
        const seq = await nextRoomSeq(tx, participant.roomId);
        const msg = await tx.orgRoomMessage.create({
            data: {
                roomId: participant.roomId,
                seq,
                senderKind: 'agent',
                senderAccountId: accountId,
                senderAgentId: participant.agentId,
                body: safePostBody,
                mentions,
                ...(input.replyToMessageId ? { replyToMessageId: input.replyToMessageId } : {}),
                linkedSessionId: sessionId,
                chainDepth: activeDispatch ? activeDispatch.chainDepth : 1,
            },
        });
        // A thread reply to another message must never settle this session's active task.
        const { dispatches, systemNote } = await enqueueMentionDispatchesTx(
            tx,
            participant.room,
            msg.id,
            mentions,
            activeDispatch ? activeDispatch.chainDepth : 1,
            participant.agentId,
            activeDispatch?.originActorId ?? accountId,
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
        const childPhase: OrgRoomDispatchPhase = d.status === 'offline_queued' ? 'offline_queued' : 'queued';
        recordDispatchMeta(d.id, {
            phase: childPhase,
            triggeredByKind: 'agent',
            triggeredByHandle: participant.agent.handle,
            triggeredByName: participant.agent.displayName,
        });
        if (d.status === 'queued' && d.targetMachineId) {
            notifyDaemonDispatch(d.ownerAccountId, d.targetMachineId, d.id, participant.roomId, d.agentId);
        }
        await broadcastRoomEvent(
            participant.room.orgId,
            participant.room.id,
            participant.room.visibility,
            'dispatch',
            attachDispatchMeta({
                id: d.id,
                roomId: participant.roomId,
                orgId: participant.room.orgId,
                agentId: d.agentId,
                agentHandle: d.handle,
                agentDisplayName: d.displayName,
                ownerAccountId: d.ownerAccountId,
                triggerMessageId: hydrated.id,
                targetMachineId: d.targetMachineId,
                sessionId: d.sessionId,
                status: d.status,
                phase: childPhase,
                triggeredByKind: 'agent',
                triggeredByHandle: participant.agent.handle,
                triggeredByName: participant.agent.displayName,
                chainDepth: d.chainDepth,
                error: null,
                replyMessageId: null,
                createdAt: Date.now(),
                updatedAt: Date.now(),
            }),
            roomMeta,
        );
    }
    return { message: hydrated };
}

// ---- B-1038: In-Room Message Search & Auth-Gated Room Images ----

export async function searchOrgRoomMessages(
    accountId: string,
    roomId: string,
    query: string,
    opts?: { senderAccountId?: string; limit?: number },
): Promise<OrgRoomMessageView[]> {
    const { room } = await resolveRoomAccess(accountId, roomId);
    const q = query.trim();
    if (!q) return [];
    const limit = Math.min(50, Math.max(1, opts?.limit ?? 30));
    const rows = await db.orgRoomMessage.findMany({
        where: {
            roomId: room.id,
            deletedAt: null,
            body: { contains: q, mode: 'insensitive' },
            ...(opts?.senderAccountId ? { senderAccountId: opts.senderAccountId } : {}),
        },
        include: {
            reactions: {
                select: { accountId: true, emoji: true, createdAt: true },
                orderBy: { createdAt: 'asc' },
            },
        },
        orderBy: { seq: 'desc' },
        take: limit,
    });
    return hydrateMessages(rows);
}

const ORG_ROOM_IMAGE_MAX_BYTES = 8 * 1024 * 1024;
const ORG_ROOM_IMAGE_KEY_RE = /^[a-f0-9]{24}\.(png|jpg|webp|gif)$/;

function detectImageType(buf: Buffer): { ext: 'png' | 'jpg' | 'webp' | 'gif'; mime: string } | null {
    if (buf.length < 12) return null;
    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
        return { ext: 'png', mime: 'image/png' };
    }
    // JPEG: FF D8 FF
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
        return { ext: 'jpg', mime: 'image/jpeg' };
    }
    // GIF: GIF87a / GIF89a
    if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) {
        return { ext: 'gif', mime: 'image/gif' };
    }
    // WEBP: RIFF....WEBP
    if (
        buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
        buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
    ) {
        return { ext: 'webp', mime: 'image/webp' };
    }
    return null;
}

export async function uploadOrgRoomImage(
    accountId: string,
    roomId: string,
    base64Data: string,
): Promise<{ fileKey: string; url: string; mime: string; sizeBytes: number }> {
    const { room } = await resolveRoomAccess(accountId, roomId);
    const stripped = base64Data.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '').trim();
    const buf = Buffer.from(stripped, 'base64');
    requireOrg(buf.length > 0 && buf.length <= ORG_ROOM_IMAGE_MAX_BYTES, 'image_too_large', 400);
    const detected = detectImageType(buf);
    requireOrg(detected, 'unsupported_image_type', 400);

    const fileKey = `${randomBytes(12).toString('hex')}.${detected.ext}`;
    const storagePath = `org-rooms/${room.id}/${fileKey}`;
    if (isLocalStorage()) {
        await putLocalFile(storagePath, buf);
    } else {
        await s3client.putObject(s3bucket, storagePath, buf, buf.length, { 'Content-Type': detected.mime });
    }
    return {
        fileKey,
        url: `/v1/orgs/rooms/${encodeURIComponent(room.id)}/images/${encodeURIComponent(fileKey)}`,
        mime: detected.mime,
        sizeBytes: buf.length,
    };
}

export async function readOrgRoomImage(
    accountId: string,
    roomId: string,
    fileKey: string,
): Promise<{ data: Buffer; mime: string }> {
    const { room } = await resolveRoomAccess(accountId, roomId);
    const match = ORG_ROOM_IMAGE_KEY_RE.exec(fileKey);
    requireOrg(match, 'image_not_found', 404);
    const ext = match[1];
    const mime = ext === 'png' ? 'image/png' : ext === 'jpg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : 'image/gif';
    const storagePath = `org-rooms/${room.id}/${fileKey}`;

    if (isLocalStorage()) {
        const root = path.resolve(getLocalFilesDir()) + path.sep;
        const full = path.resolve(getLocalFilesDir(), storagePath);
        requireOrg(full.startsWith(root) && fs.existsSync(full), 'image_not_found', 404);
        return { data: fs.readFileSync(full), mime };
    }
    try {
        const stream = await s3client.getObject(s3bucket, storagePath);
        const chunks: Buffer[] = [];
        for await (const chunk of stream) {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        }
        return { data: Buffer.concat(chunks), mime };
    } catch {
        throw new OrgError('image_not_found', 404);
    }
}

/**
 * B-1039: Pin or unpin a message at the top of an Org Room (Feishu Pinned Banner).
 */
export async function pinOrgRoomMessage(
    accountId: string,
    roomId: string,
    messageId: string | null,
): Promise<{ pinnedMessage: OrgRoomMessageView | null }> {
    const { room } = await resolveRoomAccess(accountId, roomId, false);
    let pinnedMessage: OrgRoomMessageView | null = null;
    if (messageId) {
        const msg = await db.orgRoomMessage.findFirst({
            where: { id: messageId, roomId: room.id, deletedAt: null },
            include: { reactions: { select: { accountId: true, emoji: true, createdAt: true }, orderBy: { createdAt: 'asc' } } },
        });
        requireOrg(msg, 'message_not_found', 404);
        pinnedMessage = (await hydrateMessages([msg]))[0] ?? null;
    }

    const [actorAcct, actorIdents] = await Promise.all([
        db.account.findUnique({ where: { id: accountId }, select: { firstName: true, lastName: true, username: true } }),
        identitiesOf([accountId]),
    ]);
    const actorName = displayNameOf(actorAcct ?? { firstName: null, lastName: null, username: null }, actorIdents.get(accountId));

    const sysMsg = await inTx(async (tx) => {
        const updatedRoom = await tx.orgRoom.update({
            where: { id: room.id },
            data: {
                pinnedMessageId: messageId,
                lastMessageSeq: { increment: 1 },
            },
            select: { lastMessageSeq: true },
        });
        const body = pinnedMessage
            ? `${actorName} pinned a message: ${pinnedMessage.body.replace(/\s+/g, ' ').trim().slice(0, 60)}`
            : `${actorName} unpinned the room message`;
        return tx.orgRoomMessage.create({
            data: {
                roomId: room.id,
                seq: updatedRoom.lastMessageSeq,
                senderKind: 'system',
                body,
                mentions: [],
                mentionTargets: [],
                chainDepth: 0,
            },
        });
    });

    const [hydratedSys] = await hydrateMessages([sysMsg]);
    void broadcastRoomEvent(room.orgId, room.id, room.visibility, 'pin', { pinnedMessage }, { orgSlug: room.org.slug, roomName: room.name });
    if (hydratedSys) {
        void broadcastRoomEvent(room.orgId, room.id, room.visibility, 'message', hydratedSys, { orgSlug: room.org.slug, roomName: room.name });
    }
    return { pinnedMessage };
}

/**
 * B-1039: Save a room message to the Organization's 3-Layer Global Context (ContextDocument).
 * Appends a dated bullet to `room-notes` (or a specified slug) so every future session across the org inherits it.
 */
export async function saveOrgRoomMessageToContext(
    accountId: string,
    roomId: string,
    messageId: string,
    input: { slug?: string; note?: string } = {},
): Promise<{ slug: string; title: string; version: number }> {
    const { room, member } = await resolveRoomAccess(accountId, roomId, false);
    const slug = (input.slug ?? 'room-notes').trim().toLowerCase();
    requireOrg(CONTEXT_SLUG_PATTERN.test(slug), 'invalid_slug', 400);

    // B-1046: Prevent privilege escalation & private/team room leakage into org-wide context.
    // - Org-wide rooms save to scope 'org' (requires org admin, matching contextStore.assertContextWriteAccess)
    // - Team-scoped rooms save to scope 'team' (active team lead or org admin)
    // - Private non-team rooms save to caller's 'personal' context so private room messages never leak org-wide
    let targetScope: 'org' | 'team' | 'personal';
    let targetScopeId: string;
    if (room.visibility === 'private') {
        targetScope = 'personal';
        targetScopeId = accountId;
    } else if (room.teamId) {
        if (!isOrgAdminRole(member.role)) {
            const tm = await db.orgTeamMember.findUnique({
                where: { teamId_accountId: { teamId: room.teamId, accountId } },
                select: { status: true, role: true },
            });
            requireOrg(tm && tm.status === 'active' && tm.role === 'lead', 'team_lead_required', 403);
        }
        targetScope = 'team';
        targetScopeId = room.teamId;
    } else {
        requireOrg(isOrgAdminRole(member.role), 'org_admin_required', 403);
        targetScope = 'org';
        targetScopeId = room.orgId;
    }

    const msg = await db.orgRoomMessage.findFirst({
        where: { id: messageId, roomId: room.id, deletedAt: null },
    });
    requireOrg(msg, 'message_not_found', 404);
    const [hydrated] = await hydrateMessages([msg]);

    const senderLabel = hydrated.senderKind === 'agent'
        ? `@${hydrated.senderHandle ?? hydrated.senderName}`
        : hydrated.senderName;
    const dateIso = new Date(hydrated.createdAt).toISOString().slice(0, 16).replace('T', ' ');
    const excerpt = hydrated.body.replace(/\s+/g, ' ').trim().slice(0, 600);
    const noteSuffix = input.note?.trim() ? ` *(note: ${input.note.trim()})*` : '';
    const entry = `- **[${dateIso} · #${room.name} · ${senderLabel}]**: ${excerpt}${noteSuffix}`;

    const doc = await inTx(async (tx) => {
        const existing = await tx.contextDocument.findUnique({
            where: { scope_scopeId_slug: { scope: targetScope, scopeId: targetScopeId, slug } },
        });
        const title = existing?.title ?? 'Room Highlights';
        const baseContent = existing?.content?.trim()
            ? existing.content.trimEnd()
            : `# ${title}\n\nKey decisions and takeaways saved from organization rooms.`;
        const nextContent = `${baseContent}\n${entry}\n`.slice(0, 32 * 1024);
        const nextVersion = (existing?.version ?? 0) + 1;
        const saved = existing
            ? await tx.contextDocument.update({
                where: { id: existing.id },
                data: { content: nextContent, version: nextVersion, updatedByAccountId: accountId },
            })
            : await tx.contextDocument.create({
                data: {
                    scope: targetScope,
                    scopeId: targetScopeId,
                    slug,
                    title,
                    content: nextContent,
                    version: 1,
                    updatedByAccountId: accountId,
                },
            });
        await tx.contextDocumentRevision.create({
            data: {
                documentId: saved.id,
                version: saved.version,
                content: nextContent,
                summary: `Saved from #${room.name} (${senderLabel})`,
                updatedByAccountId: accountId,
            },
        });
        return saved;
    });

    return { slug: doc.slug, title: doc.title, version: doc.version };
}
