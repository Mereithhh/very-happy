import type { OrgAgent, OrgAgentHandoff, OrgRoomDispatch } from '@prisma/client';
import { evaluateHandoffPolicy, type OrgAgentAcceptMode, type OrgAgentCallerScope, type OrgApprovalStatus } from '@slopus/happy-wire';
import { afterTx, type Tx } from '@/storage/inTx';
import { eventRouter } from '@/app/events/eventRouter';
import { roomReader } from './roomAccess';

const running = ['claimed', 'running', 'awaiting_input'];
const strings = (value: unknown) => Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];

// A routing hint only. The claim endpoints always verify the actual worker protocol.
export function needsWorkerUpgrade(client: string | null) {
    const version = client?.match(/^cli-daemon\/0\.(\d+)\.(\d+)(?:$|[-+])/);
    return !!version && (Number(version[1]) < 2 || (Number(version[1]) === 2 && Number(version[2]) < 270));
}

export function externalIntakeFrozen(settings: unknown) {
    const org = settings as { security?: { freezeExternalHandoffs?: boolean }; freezeExternalHandoffs?: boolean } | null;
    return org?.security?.freezeExternalHandoffs === true || org?.freezeExternalHandoffs === true;
}

export async function mayRun(tx: Tx, work: OrgRoomDispatch | OrgAgentHandoff) {
    const direct = 'toAgentId' in work;
    const roomId = direct ? (work.roomMessageId ? work.linkedRoomId : null) : work.roomId;
    const room = roomId ? await tx.orgRoom.findFirst({ where: { id: roomId, orgId: work.orgId, archivedAt: null } }) : null;
    if (roomId && !room) return false;
    const triggerId = direct ? work.roomMessageId : work.triggerMessageId;
    const message = triggerId && room ? await tx.orgRoomMessage.findFirst({
        where: { id: triggerId, roomId: room.id, deletedAt: null }, select: { senderAccountId: true },
    }) : null;
    if (triggerId && !message) return false;
    const caller = direct ? work.fromAccountId : work.originActorId ?? message?.senderAccountId;
    const owner = direct ? work.toOwnerAccountId : work.ownerAccountId;
    if (!caller) return false;
    const ids = [...new Set([caller, owner, work.originActorId ?? caller])];
    const members = await tx.organizationMember.count({ where: { orgId: work.orgId, accountId: { in: ids }, status: 'active' } });
    if (members !== ids.length) return false;
    if (room && !(await roomReader(room, caller, tx))) return false;
    const agentId = direct ? work.toAgentId : work.agentId;
    const agent = await tx.orgAgent.findFirst({
        where: { id: agentId, orgId: work.orgId, ownerAccountId: owner, enabled: true, paused: false, approvalStatus: 'approved' },
        include: { teamMemberships: { where: { approvalStatus: 'approved' }, select: { teamId: true } } },
    });
    if (!agent) return false;
    if (room && !(await tx.orgRoomParticipant.findFirst({ where: { roomId: room.id, agentId } }))) return false;
    const teamId = direct ? work.teamId : room?.teamId;
    const teams = await tx.orgTeamMember.findMany({ where: {
        accountId: caller, orgId: work.orgId, status: 'active', team: { archivedAt: null },
        ...(teamId ? { teamId } : {}),
    }, select: { teamId: true } });
    const shared = teams.map(t => t.teamId).filter(id => agent.teamMemberships.some(m => m.teamId === id));
    if (teamId && !shared.length) return false;
    if (teamId && !await tx.orgTeamMember.findFirst({ where: { accountId: owner, status: 'active', teamId } })) return false;
    if (room && !await roomReader(room, owner, tx)) return false;
    const org = await tx.organization.findUnique({ where: { id: work.orgId }, select: { settings: true } });
    const legacy = !direct && !agent.policyConfigured && !agent.teamMemberships.length && !teamId && agent.callerScope === 'team_members';
    const policy = evaluateHandoffPolicy({
        callerAccountId: caller, ownerAccountId: owner, agentEnabled: true, agentPaused: false,
        agentApprovalStatus: agent.approvalStatus as OrgApprovalStatus, orgFreezeExternalHandoffs: externalIntakeFrozen(org?.settings),
        callerScope: legacy ? 'org_members' : agent.callerScope as OrgAgentCallerScope, allowedCallerIds: strings(agent.allowedCallerIds),
        acceptMode: legacy && agent.acceptMode === 'team_auto_cross_approve' ? 'auto' : agent.acceptMode as OrgAgentAcceptMode,
        trustedTeamIds: strings(agent.trustedTeamIds), sharedTeamIds: shared, requestTeamId: teamId ?? shared[0],
    });
    return policy.allowed && (!policy.requiresApproval || (direct ? !!work.approvalDecidedAt : !!room?.linkedIssueId && work.approvedBy === owner));
}

// Both claim endpoints call this inside the same SERIALIZABLE transaction as
// the state transition. Reservations are visible to subsequent claims in a batch.
export async function canClaimWork(tx: Tx, agent: OrgAgent, machineId: string, writable: boolean, issueId?: string | null) {
    const owner = agent.ownerAccountId;
    const [rooms, direct] = await Promise.all([
        tx.orgRoomDispatch.findMany({
            where: { ownerAccountId: owner, status: { in: running },
                OR: [{ agentId: agent.id }, ...(writable ? [{ targetMachineId: machineId }] : [])] },
            select: { agentId: true, targetMachineId: true, agent: { select: { directory: true, permissionTier: true } },
                room: { select: { linkedIssueId: true } } },
        }),
        tx.orgAgentHandoff.findMany({
            where: { toOwnerAccountId: owner, status: { in: running },
                OR: [{ toAgentId: agent.id }, ...(writable ? [{ targetMachineId: machineId }] : [])] },
            select: { toAgentId: true, targetMachineId: true, effectiveTier: true, toAgent: { select: { directory: true } } },
        }),
    ]);
    const used = rooms.filter(r => r.agentId === agent.id).length + direct.filter(h => h.toAgentId === agent.id).length;
    if (used >= agent.maxConcurrency) return false;
    if (!writable) return true;
    async function checkout(id: string | null | undefined, directory: string | null) {
        if (!id) return directory;
        const issue = await tx.orgTeamIssue.findUnique({ where: { id }, select: { projectId: true } });
        if (!issue?.projectId) return directory;
        return (await tx.projectLocalMapping.findUnique({
            where: { projectId_accountId_machineId: { projectId: issue.projectId, accountId: owner, machineId } },
            select: { localPath: true },
        }))?.localPath ?? null;
    }
    const target = await checkout(issueId, agent.directory);
    if (direct.some(h => h.targetMachineId === machineId && h.effectiveTier !== 'readonly' && h.toAgent.directory === target)) return false;
    for (const row of rooms) {
        if (row.targetMachineId === machineId && row.agent.permissionTier !== 'readonly' &&
            await checkout(row.room.linkedIssueId, row.agent.directory) === target) return false;
    }
    return true;
}

// The daemon has a 30-minute hard deadline. A lost terminal receipt must not
// occupy the Bot forever. Five minutes allow retries and a daemon restart.
export async function releaseAbandonedClaims(tx: Tx, owner: string) {
    const updatedAt = { lt: new Date(Date.now() - 35 * 60_000) };
    const jobs = await tx.orgRoomDispatch.findMany({
        where: { ownerAccountId: owner, status: { in: running }, updatedAt },
    });
    for (const job of jobs) await cancelRoomWork(tx, job, 'worker_timeout');
    const handoffs = await tx.orgAgentHandoff.findMany({
        where: { toOwnerAccountId: owner, status: { in: running }, updatedAt },
        include: { toAgent: { select: { handle: true } }, org: { select: { slug: true } } },
    });
    for (const h of handoffs) await cancelHandoff(tx, h, 'worker_timeout');
}

export async function cancelRoomWork(tx: Tx, d: OrgRoomDispatch, reason = 'handoff_policy_changed') {
    const changed = await tx.orgRoomDispatch.updateMany({
        where: { id: d.id, status: { in: ['queued', 'offline_queued', ...running] } },
        data: { status: 'cancelled', error: reason, finishedAt: new Date() },
    });
    if (!changed.count) return;
    await tx.orgRoomParticipant.updateMany({
        where: { roomId: d.roomId, agentId: d.agentId, boundSessionId: d.sessionId },
        data: { boundSessionId: null, boundMachineId: null },
    });
    await tx.orgTeamIssue.updateMany({
        where: { executionDispatchId: d.id, status: { in: ['claimed', 'in_progress', 'awaiting_input'] } },
        data: { status: 'open', executionDispatchId: null, claimStatus: 'none', assigneeAgentId: null },
    });
    const cancelled = await tx.orgRoomDispatch.findUniqueOrThrow({
        where: { id: d.id },
        include: { agent: { select: { handle: true, displayName: true } },
            room: { select: { id: true, orgId: true, name: true, visibility: true, org: { select: { slug: true } } } } },
    });
    const { publishRoomCancellation } = await import('./roomStore');
    afterTx(tx, () => {
        void publishRoomCancellation(cancelled, cancelled.agent, cancelled.room, reason === 'worker_timeout' ? '执行机超时，本次任务已取消。' : '权限已变更，任务已取消。').catch(() => {});
    });
}

export async function cancelHandoff(tx: Tx, h: OrgAgentHandoff & { toAgent: { handle: string }; org: { slug: string } }, reason = 'handoff_policy_changed') {
    const changed = await tx.orgAgentHandoff.updateMany({
        where: { id: h.id, status: h.status }, data: { status: 'cancelled', error: reason },
    });
    if (!changed.count) return;
    if (h.roomMessageId) {
        const { roomAnswer } = await import('./roomStore');
        await roomAnswer(tx, h, null, reason === 'worker_timeout' ? '执行机超时，本次提问已取消。' : '权限已变更，本次提问已取消。');
    }
    const active = await tx.organizationMember.findMany({
        where: { orgId: h.orgId, accountId: { in: [h.fromAccountId, h.toOwnerAccountId] }, status: 'active' },
        select: { accountId: true },
    });
    const { notifyHandoffStatus } = await import('./teamStore');
    afterTx(tx, () => notifyHandoffStatus(h, 'cancelled', new Set(active.map(row => row.accountId))));
    const machineId = h.targetMachineId;
    if (machineId && running.includes(h.status)) afterTx(tx, () => eventRouter.emitEphemeral({
        userId: h.toOwnerAccountId, recipientFilter: { type: 'machine-scoped-only', machineId },
        payload: { type: 'org-room-dispatch-cancel', machineId, roomId: h.linkedRoomId ?? '', dispatchId: h.id,
            agentId: h.toAgentId, ...(h.resultSessionId ? { sessionId: h.resultSessionId } : {}), timestamp: Date.now() },
    }));
}

// Revocation is durable even if the membership is restored before the next daemon poll.
export async function revokeWork(tx: Tx, orgId: string, accountId?: string, teamId?: string, agentId?: string) {
    // Pending Issue consent has no dispatch to cancel yet. Invalidate its original request ID.
    const pending = await tx.orgTeamIssue.findMany({
        where: { orgId, teamId, assigneeAgentId: agentId, status: 'claimed', executionRequestId: { not: null } },
        select: { id: true, assigneeAgentId: true, executionRequestId: true },
    });
    for (const issue of pending) {
        if (accountId) {
            const actor = await tx.orgRoomMessage.findUnique({ where: { id: issue.executionRequestId! }, select: { senderAccountId: true } });
            const agent = issue.assigneeAgentId && await tx.orgAgent.findUnique({ where: { id: issue.assigneeAgentId }, select: { ownerAccountId: true } });
            if (actor?.senderAccountId !== accountId && agent && agent.ownerAccountId !== accountId) continue;
        }
        await tx.orgTeamIssue.updateMany({
            where: { id: issue.id, executionRequestId: issue.executionRequestId },
            data: { executionRequestId: null, status: 'open', assigneeAgentId: null, claimStatus: 'none' },
        });
    }
    const jobs = await tx.orgRoomDispatch.findMany({ where: {
        orgId, agentId, ...(teamId ? { room: { teamId } } : {}), status: { in: ['queued', 'offline_queued', ...running] },
    } });
    for (const job of jobs) {
        const actor = job.originActorId ?? (await tx.orgRoomMessage.findUnique({ where: { id: job.triggerMessageId } }))?.senderAccountId;
        if (agentId || (accountId ? !actor || actor === accountId || job.ownerAccountId === accountId : actor !== job.ownerAccountId)) {
            await cancelRoomWork(tx, job);
        }
    }
    const open = await tx.orgAgentHandoff.findMany({ where: {
        orgId, toAgentId: agentId, teamId, status: { in: ['pending_approval', 'queued', 'running', 'awaiting_input'] },
        ...(accountId ? { OR: [{ fromAccountId: accountId }, { toOwnerAccountId: accountId }, { originActorId: accountId }] } : {}),
    }, include: { toAgent: { select: { handle: true } }, org: { select: { slug: true } } } });
    for (const h of open) {
        if (agentId || accountId || h.fromAccountId !== h.toOwnerAccountId) await cancelHandoff(tx, h);
    }
}
