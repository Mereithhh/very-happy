import { mayRun, revokeWork, cancelHandoff, canClaimWork, needsWorkerUpgrade, releaseAbandonedClaims } from './workPolicy';
import { roomReader } from './roomAccess';
import { ORG_POLICY_WORKER_VERSION, orgReadOnlyMode } from '@slopus/happy-wire';
import { randomBytes } from 'node:crypto';
import {
    CONTEXT_INDEX_SLUG,
    DEFAULT_ORG_SECURITY_SETTINGS,
    attenuatePermissionTier,
    evaluateHandoffPolicy,
    normalizeOrgTeamSettings,
    redactOrgSecrets,
    selectOrgAgentMachine,
    type OrgAgentHarness,
    type OrgAgentHandoffApproval,
    type OrgAgentHandoffComplete,
    type OrgAgentHandoffCreate,
    type OrgAgentHandoffView,
    type OrgAgentOfflinePolicy,
    type OrgAgentPermissionTier,
    type OrgAgentWorktreePolicy,
    type OrgAuditEventView,
    type OrgDaemonHandoffPayload,
    type OrgDiscoverableAgentView,
    type OrgProjectCreate,
    type OrgProjectPromote,
    type OrgProjectView,
    type OrgSecuritySettings,
    type OrgTeamAgentView,
    type OrgTeamCreate,
    type OrgTeamIssueClaim,
    type OrgTeamIssueCommentCreate,
    type OrgTeamIssueCommentView,
    type OrgTeamIssueCreate,
    type OrgTeamIssuePriority,
    type OrgTeamIssueReview,
    type OrgTeamIssueStatus,
    type OrgTeamIssueUpdate,
    type OrgTeamIssueView,
    type OrgTeamMemberRole,
    type OrgTeamMemberUpsert,
    type OrgTeamMemberView,
    type OrgTeamSummaryView,
    type OrgTeamUpdate,
    type ProjectLocalMappingUpsert,
} from '@slopus/happy-wire';
import { db } from '@/storage/db';
import { afterTx, inTx, type Tx } from '@/storage/inTx';
import { displayNameOf, identitiesOf } from '@/app/social/accountDirectory';
import { openSessionDataKey } from '@/app/session/sessionShares';
import { encryptWithDataKey } from '@/app/session/sessionCrypto';
import { storeSessionMessagesInTx } from '@/app/api/sessionMessageStore';
import { randomKeyNaked } from '@/utils/randomKeyNaked';
import { buildNewMessageUpdate, eventRouter } from '@/app/events/eventRouter';
import { dispatchDeviceEventPush } from '@/app/push/pushDispatch';
import { OrgError, requireOrg } from './errors';
import { isOrgAdminRole, requireActiveOrgMember, requireOrgAdmin } from './orgStore';

function asStringArray(raw: unknown): string[] {
    return Array.isArray(raw) ? raw.filter((v): v is string => typeof v === 'string' && v.length > 0) : [];
}

function asRecord(raw: unknown): Record<string, unknown> {
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}

function readOrgSecuritySettings(orgSettings: unknown): OrgSecuritySettings {
    const obj = asRecord(orgSettings);
    const sec = asRecord(obj.security);
    return {
        freezeExternalHandoffs: typeof sec.freezeExternalHandoffs === 'boolean'
            ? sec.freezeExternalHandoffs
            : DEFAULT_ORG_SECURITY_SETTINGS.freezeExternalHandoffs,
        requireAdminMemberApproval: typeof sec.requireAdminMemberApproval === 'boolean'
            ? sec.requireAdminMemberApproval
            : DEFAULT_ORG_SECURITY_SETTINGS.requireAdminMemberApproval,
        requireAutonomousBotApproval: typeof sec.requireAutonomousBotApproval === 'boolean'
            ? sec.requireAutonomousBotApproval
            : DEFAULT_ORG_SECURITY_SETTINGS.requireAutonomousBotApproval,
    };
}

function deriveKeyPrefix(name: string, slug: string): string {
    const alpha = (slug || name).toUpperCase().replace(/[^A-Z0-9]/g, '');
    const prefix = alpha.slice(0, 3);
    if (prefix.length >= 2 && /^[A-Z]/.test(prefix)) return prefix;
    return 'TM';
}

async function lookupNames(accountIds: string[]): Promise<Map<string, { displayName: string; username: string | null }>> {
    const unique = [...new Set(accountIds.filter(Boolean))];
    if (unique.length === 0) return new Map();
    const [accts, idents] = await Promise.all([
        db.account.findMany({ where: { id: { in: unique } }, select: { id: true, firstName: true, lastName: true, username: true } }),
        identitiesOf(unique),
    ]);
    const map = new Map<string, { displayName: string; username: string | null }>();
    for (const a of accts) {
        map.set(a.id, { displayName: displayNameOf(a, idents.get(a.id)), username: a.username });
    }
    return map;
}

async function onlineMachinesByOwner(ownerIds: string[], outdated?: Map<string, Set<string>>): Promise<Map<string, Set<string>>> {
    const unique = [...new Set(ownerIds.filter(Boolean))];
    if (unique.length === 0) return new Map();
    const rows = await db.machine.findMany({
        where: { accountId: { in: unique }, active: true },
        select: { accountId: true, id: true, lastHappyClient: true },
    });
    const map = new Map<string, Set<string>>();
    for (const m of rows) {
        if (needsWorkerUpgrade(m.lastHappyClient)) {
            if (outdated) {
                const set = outdated.get(m.accountId) ?? new Set<string>();
                set.add(m.id);
                outdated.set(m.accountId, set);
            }
            continue;
        }
        let set = map.get(m.accountId);
        if (!set) {
            set = new Set();
            map.set(m.accountId, set);
        }
        set.add(m.id);
    }
    return map;
}

export async function recordOrgAudit(params: {
    orgId: string;
    teamId?: string | null;
    actorAccountId: string;
    originActorId?: string | null;
    action: string;
    targetType: string;
    targetId: string;
    summary: string;
    metadata?: Record<string, unknown>;
}, tx: Tx = db): Promise<void> {
    await tx.orgAuditEvent.create({
        data: {
            orgId: params.orgId,
            teamId: params.teamId ?? null,
            actorAccountId: params.actorAccountId,
            originActorId: params.originActorId ?? null,
            action: params.action,
            targetType: params.targetType,
            targetId: params.targetId,
            summary: params.summary,
            metadata: (params.metadata ?? {}) as any,
        },
    });
}

export async function listOrgAuditEvents(
    accountId: string,
    orgId: string,
    opts: { teamId?: string; limit?: number } = {},
): Promise<OrgAuditEventView[]> {
    const member = await requireActiveOrgMember(accountId, orgId);
    const take = Math.min(Math.max(opts.limit ?? 50, 1), 200);
    let whereTeam: Record<string, unknown> = {};
    if (isOrgAdminRole(member.role)) {
        if (opts.teamId) whereTeam = { teamId: opts.teamId };
    } else {
        const myTeamIds = await getActiveTeamIds(accountId, orgId);
        if (opts.teamId) {
            requireOrg(myTeamIds.has(opts.teamId), 'team_access_denied', 403);
            whereTeam = { teamId: opts.teamId };
        } else {
            whereTeam = {
                OR: [
                    { teamId: null },
                    ...(myTeamIds.size > 0 ? [{ teamId: { in: [...myTeamIds] } }] : []),
                ],
            };
        }
    }
    const rows = await db.orgAuditEvent.findMany({
        where: { orgId, ...whereTeam },
        orderBy: { createdAt: 'desc' },
        take,
    });
    const names = await lookupNames(rows.map((r) => r.actorAccountId));
    return rows.map((r) => ({
        id: r.id,
        orgId: r.orgId,
        teamId: r.teamId,
        actorAccountId: r.actorAccountId,
        actorName: names.get(r.actorAccountId)?.displayName ?? r.actorAccountId.slice(0, 8),
        originActorId: r.originActorId,
        action: r.action,
        targetType: r.targetType,
        targetId: r.targetId,
        summary: r.summary,
        metadata: asRecord(r.metadata),
        createdAt: r.createdAt.getTime(),
    }));
}

export async function getOrgSecuritySettings(accountId: string, orgId: string): Promise<OrgSecuritySettings> {
    await requireActiveOrgMember(accountId, orgId);
    const org = await db.organization.findUnique({ where: { id: orgId }, select: { settings: true } });
    requireOrg(org, 'org_not_found', 404);
    return readOrgSecuritySettings(org.settings);
}

export async function updateOrgSecuritySettings(
    accountId: string,
    orgId: string,
    patch: Partial<OrgSecuritySettings>,
): Promise<OrgSecuritySettings> {
    await requireOrgAdmin(accountId, orgId);
    const org = await db.organization.findUnique({ where: { id: orgId }, select: { settings: true } });
    requireOrg(org, 'org_not_found', 404);
    const current = readOrgSecuritySettings(org.settings);
    const next: OrgSecuritySettings = {
        ...current,
        ...patch,
    };
    const mergedSettings = { ...asRecord(org.settings), security: next };
    await inTx(async tx => {
        await tx.organization.update({ where: { id: orgId }, data: { settings: mergedSettings as any } });
        if (next.freezeExternalHandoffs) await revokeWork(tx, orgId);
    });
    await recordOrgAudit({
        orgId,
        actorAccountId: accountId,
        action: next.freezeExternalHandoffs !== current.freezeExternalHandoffs
            ? (next.freezeExternalHandoffs ? 'org.kill_switch.enabled' : 'org.kill_switch.disabled')
            : 'org.security.updated',
        targetType: 'organization',
        targetId: orgId,
        summary: next.freezeExternalHandoffs
            ? 'Updated org security settings (external handoffs FROZEN)'
            : 'Updated org security settings',
        metadata: next as unknown as Record<string, unknown>,
    });
    return next;
}

// ---- Org Teams (Two-level Governance) ----

async function getActiveTeamIds(accountId: string, orgId: string): Promise<Set<string>> {
    const rows = await db.orgTeamMember.findMany({
        where: { orgId, accountId, status: 'active' },
        select: { teamId: true },
    });
    return new Set(rows.map((r) => r.teamId));
}

async function requireActiveTeamMember(accountId: string, orgId: string, teamId: string) {
    await requireActiveOrgMember(accountId, orgId);
    const tm = await db.orgTeamMember.findUnique({ where: { teamId_accountId: { teamId, accountId } } });
    requireOrg(tm && tm.status === 'active', 'team_access_denied', 403);
    return tm;
}

export async function requireTeamLeadOrOrgAdmin(accountId: string, orgId: string, teamId: string) {
    const orgMember = await requireActiveOrgMember(accountId, orgId);
    if (isOrgAdminRole(orgMember.role)) return { isOrgAdmin: true, isTeamLead: true };
    const tm = await db.orgTeamMember.findUnique({ where: { teamId_accountId: { teamId, accountId } } });
    requireOrg(tm && tm.status === 'active' && tm.role === 'lead', 'team_lead_required', 403);
    return { isOrgAdmin: false, isTeamLead: true };
}

export async function createOrgTeam(accountId: string, orgId: string, input: OrgTeamCreate): Promise<OrgTeamSummaryView> {
    await requireActiveOrgMember(accountId, orgId);
    const slug = input.slug.toLowerCase();
    const dup = await db.orgTeam.findUnique({ where: { orgId_slug: { orgId, slug } }, select: { id: true } });
    requireOrg(!dup, 'team_slug_taken', 409);

    const keyPrefix = input.keyPrefix ?? deriveKeyPrefix(input.name, slug);
    const settings = normalizeOrgTeamSettings(input.settings);
    const memberIds = [...new Set([accountId, ...(input.memberAccountIds ?? [])])];
    const agentIds = [...new Set(input.agentIds ?? [])];

    const team = await inTx(async (tx) => {
        const created = await tx.orgTeam.create({
            data: {
                orgId,
                slug,
                name: input.name,
                description: input.description ?? null,
                keyPrefix,
                settings: settings as any,
                createdByAccountId: accountId,
            },
        });
        for (const uid of memberIds) {
            await tx.orgTeamMember.create({
                data: {
                    teamId: created.id,
                    orgId,
                    accountId: uid,
                    role: uid === accountId ? 'lead' : 'member',
                    status: 'active',
                    approvedByAccountId: accountId,
                },
            });
        }
        if (agentIds.length > 0) {
            const validAgents = await tx.orgAgent.findMany({ where: { orgId, id: { in: agentIds } } });
            for (const a of validAgents) {
                const needsApproval = settings.requireBotApproval && requestsAutonomy(a);
                await tx.orgTeamAgent.create({
                    data: {
                        teamId: created.id,
                        orgId,
                        agentId: a.id,
                        approvalStatus: needsApproval ? 'pending' : 'approved',
                        approvedByAccountId: needsApproval ? null : accountId,
                        addedByAccountId: accountId,
                    },
                });
            }
        }
        await tx.contextDocument.create({
            data: {
                scope: 'team',
                scopeId: created.id,
                slug: CONTEXT_INDEX_SLUG,
                title: `${input.name} Team Context`,
                content: '',
                version: 1,
                updatedByAccountId: accountId,
            },
        });
        return created;
    });

    await recordOrgAudit({
        orgId,
        teamId: team.id,
        actorAccountId: accountId,
        action: 'team.created',
        targetType: 'team',
        targetId: team.id,
        summary: `Created team "${team.name}" (${team.keyPrefix})`,
    });

    const teams = await listOrgTeams(accountId, orgId);
    return teams.find((t) => t.id === team.id)!;
}

export async function listOrgTeams(accountId: string, orgId: string): Promise<OrgTeamSummaryView[]> {
    await requireActiveOrgMember(accountId, orgId);
    const teams = await db.orgTeam.findMany({
        where: { orgId, archivedAt: null },
        include: {
            members: { where: { status: 'active' }, select: { accountId: true, role: true } },
            agents: { select: { agentId: true, approvalStatus: true } },
            rooms: { where: { archivedAt: null }, select: { id: true } },
            issues: {
                where: { archivedAt: null, status: { notIn: ['done', 'cancelled'] } },
                select: { id: true, status: true, claimStatus: true },
            },
        },
        orderBy: [{ createdAt: 'asc' }],
    });

    return teams.map((t) => {
        const myMembership = t.members.find((m) => m.accountId === accountId);
        // B-1044: Strict Team isolation — do not leak private team issue/room/attention counts to non-members.
        const isMember = Boolean(myMembership);
        const attentionCount = isMember
            ? t.issues.filter(
                (i) => i.status === 'awaiting_input' || i.status === 'in_review' || i.claimStatus === 'pending_approval',
            ).length + t.agents.filter((a) => a.approvalStatus === 'pending').length
            : 0;
        return {
            id: t.id,
            orgId: t.orgId,
            slug: t.slug,
            name: t.name,
            description: t.description,
            keyPrefix: t.keyPrefix,
            settings: normalizeOrgTeamSettings(t.settings),
            myRole: (myMembership?.role as OrgTeamMemberRole) ?? null,
            memberCount: t.members.length,
            agentCount: t.agents.filter((a) => a.approvalStatus === 'approved').length,
            openIssueCount: isMember ? t.issues.length : 0,
            attentionCount,
            roomCount: isMember ? t.rooms.length : 0,
            archivedAt: t.archivedAt ? t.archivedAt.getTime() : null,
            createdAt: t.createdAt.getTime(),
        };
    });
}

export async function getOrgTeamDetail(accountId: string, orgId: string, teamId: string): Promise<{
    team: OrgTeamSummaryView;
    members: OrgTeamMemberView[];
    agents: OrgTeamAgentView[];
}> {
    const orgMember = await requireActiveOrgMember(accountId, orgId);
    const teamRow = await db.orgTeam.findFirst({
        where: { id: teamId, orgId },
        include: {
            members: { where: { status: { not: 'removed' } }, orderBy: { joinedAt: 'asc' } },
            agents: { include: { agent: true }, orderBy: { addedAt: 'asc' } },
        },
    });
    requireOrg(teamRow, 'team_not_found', 404);
    // B-1044: Non-members cannot inspect a private team's roster/agents (org admins can still govern membership).
    const isActiveTeamMember = teamRow.members.some((m) => m.accountId === accountId && m.status === 'active');
    requireOrg(isActiveTeamMember || isOrgAdminRole(orgMember.role), 'team_access_denied', 403);

    const [teams, names, onlineMap] = await Promise.all([
        listOrgTeams(accountId, orgId),
        lookupNames(teamRow.members.map((m) => m.accountId)),
        onlineMachinesByOwner(teamRow.agents.map((a) => a.agent.ownerAccountId)),
    ]);
    const summary = teams.find((t) => t.id === teamId);
    requireOrg(summary, 'team_not_found', 404);

    const members: OrgTeamMemberView[] = teamRow.members.map((m) => ({
        id: m.id,
        teamId: m.teamId,
        accountId: m.accountId,
        displayName: names.get(m.accountId)?.displayName ?? m.accountId.slice(0, 8),
        username: names.get(m.accountId)?.username ?? null,
        role: m.role as OrgTeamMemberRole,
        status: m.status as OrgTeamMemberView['status'],
        joinedAt: m.joinedAt.getTime(),
    }));

    const agents: OrgTeamAgentView[] = teamRow.agents.map((ta) => {
        const machineIds = asStringArray(ta.agent.machineIds);
        const routing = selectOrgAgentMachine({
            preferredMachineIds: machineIds,
            offlinePolicy: ta.agent.offlinePolicy as OrgAgentOfflinePolicy,
            onlineMachineIds: onlineMap.get(ta.agent.ownerAccountId) ?? new Set(),
        });
        return {
            id: ta.id,
            teamId: ta.teamId,
            agentId: ta.agentId,
            handle: ta.agent.handle,
            displayName: ta.agent.displayName,
            harness: ta.agent.harness as OrgAgentHarness,
            model: ta.agent.model,
            permissionTier: ta.agent.permissionTier as OrgAgentPermissionTier,
            approvalStatus: ta.approvalStatus as OrgTeamAgentView['approvalStatus'],
            online: routing.status === 'queued' && routing.machineId !== null,
            paused: ta.agent.paused,
            capabilities: ta.agent.capabilities,
            addedAt: ta.addedAt.getTime(),
        };
    });

    return { team: summary, members, agents };
}

export async function updateOrgTeam(
    accountId: string,
    orgId: string,
    teamId: string,
    input: OrgTeamUpdate,
): Promise<OrgTeamSummaryView> {
    await requireTeamLeadOrOrgAdmin(accountId, orgId, teamId);
    const team = await db.orgTeam.findFirst({ where: { id: teamId, orgId } });
    requireOrg(team, 'team_not_found', 404);
    const mergedSettings = input.settings
        ? normalizeOrgTeamSettings({ ...normalizeOrgTeamSettings(team.settings), ...input.settings })
        : undefined;

    await db.orgTeam.update({
        where: { id: team.id },
        data: {
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.description !== undefined ? { description: input.description } : {}),
            ...(input.keyPrefix !== undefined ? { keyPrefix: input.keyPrefix } : {}),
            ...(mergedSettings ? { settings: mergedSettings as any } : {}),
            ...(input.archived !== undefined ? { archivedAt: input.archived ? new Date() : null } : {}),
        },
    });
    await recordOrgAudit({
        orgId,
        teamId: team.id,
        actorAccountId: accountId,
        action: 'team.updated',
        targetType: 'team',
        targetId: team.id,
        summary: `Updated team "${input.name ?? team.name}" settings`,
        metadata: mergedSettings ? (mergedSettings as unknown as Record<string, unknown>) : {},
    });
    const teams = await listOrgTeams(accountId, orgId);
    const updated = teams.find((t) => t.id === team.id);
    if (updated) return updated;
    return {
        id: team.id,
        orgId: team.orgId,
        slug: team.slug,
        name: input.name ?? team.name,
        description: input.description !== undefined ? input.description : team.description,
        keyPrefix: input.keyPrefix ?? team.keyPrefix,
        settings: mergedSettings ?? normalizeOrgTeamSettings(team.settings),
        myRole: 'lead',
        memberCount: 0,
        agentCount: 0,
        openIssueCount: 0,
        attentionCount: 0,
        roomCount: 0,
        archivedAt: input.archived ? Date.now() : null,
        createdAt: team.createdAt.getTime(),
    };
}

export async function upsertOrgTeamMember(
    accountId: string,
    orgId: string,
    teamId: string,
    input: OrgTeamMemberUpsert,
): Promise<void> {
    await requireTeamLeadOrOrgAdmin(accountId, orgId, teamId);
    await requireActiveOrgMember(input.accountId, orgId);
    await db.orgTeamMember.upsert({
        where: { teamId_accountId: { teamId, accountId: input.accountId } },
        create: {
            teamId,
            orgId,
            accountId: input.accountId,
            role: input.role ?? 'member',
            status: 'active',
            approvedByAccountId: accountId,
        },
        update: {
            role: input.role ?? undefined,
            status: 'active',
            approvedByAccountId: accountId,
        },
    });
    await recordOrgAudit({
        orgId,
        teamId,
        actorAccountId: accountId,
        action: 'team.member.added',
        targetType: 'account',
        targetId: input.accountId,
        summary: `Added/updated team member (${input.role ?? 'member'})`,
    });
}

export async function removeOrgTeamMember(accountId: string, orgId: string, teamId: string, targetAccountId: string): Promise<void> {
    if (accountId !== targetAccountId) {
        await requireTeamLeadOrOrgAdmin(accountId, orgId, teamId);
    }
    await inTx(async tx => {
        await tx.orgTeamMember.deleteMany({ where: { teamId, orgId, accountId: targetAccountId } });
        await tx.orgRoomParticipant.deleteMany({ where: { room: { orgId, teamId }, accountId: targetAccountId } });
        await revokeWork(tx, orgId, targetAccountId, teamId);
    });
}

export async function addOrgTeamAgent(accountId: string, orgId: string, teamId: string, agentId: string): Promise<{ approvalStatus: string }> {
    const member = await requireActiveOrgMember(accountId, orgId);
    return inTx((tx) => admitTeamAgent(tx, accountId, orgId, teamId, agentId, isOrgAdminRole(member.role)));
}

function requestsAutonomy(agent: { permissionTier: string; pendingConfig: unknown }) {
    // Org-level approval can temporarily hold an autonomous Bot at owner_gated.
    const pending = agent.pendingConfig as { permissionTier?: string } | null;
    return agent.permissionTier === 'autonomous' || pending?.permissionTier === 'autonomous';
}

// Shared by initial registration and subsequent team changes. The caller has
// verified active org membership. The entire admission runs in a serializable transaction.
export async function admitTeamAgent(tx: Tx, accountId: string, orgId: string, teamId: string, agentId: string, admin: boolean) {
    const [team, agent] = await Promise.all([
        tx.orgTeam.findFirst({ where: { id: teamId, orgId, archivedAt: null } }),
        tx.orgAgent.findFirst({ where: { id: agentId, orgId } }),
    ]);
    requireOrg(team, 'team_not_found', 404);
    requireOrg(agent, 'agent_not_found', 404);

    const tm = await tx.orgTeamMember.findUnique({ where: { teamId_accountId: { teamId, accountId } } });
    const isApprover = admin || (tm?.status === 'active' && tm.role === 'lead');
    requireOrg(isApprover || agent.ownerAccountId === accountId, 'forbidden', 403);

    const settings = normalizeOrgTeamSettings(team.settings);
    const needsApproval = settings.requireBotApproval && requestsAutonomy(agent) && !isApprover;
    const approvalStatus = needsApproval ? 'pending' : 'approved';

    const where = { teamId_agentId: { teamId, agentId } };
    const current = await tx.orgTeamAgent.findUnique({ where });
    if (current && (current.approvalStatus === 'approved' || current.approvalStatus === approvalStatus)) {
        return { approvalStatus: current.approvalStatus };
    }
    await tx.orgTeamAgent.upsert({
        where,
        create: {
            teamId,
            orgId,
            agentId,
            approvalStatus,
            approvedByAccountId: needsApproval ? null : accountId,
            addedByAccountId: accountId,
        },
        update: {
            approvalStatus,
            approvedByAccountId: needsApproval ? null : accountId,
        },
    });
    await recordOrgAudit({
        orgId,
        teamId,
        actorAccountId: accountId,
        action: needsApproval ? 'team.agent.approval_requested' : 'team.agent.added',
        targetType: 'agent',
        targetId: agentId,
        summary: needsApproval
            ? `Requested team admission approval for @${agent.handle}`
            : `Added @${agent.handle} to team "${team.name}"`,
    }, tx);
    return { approvalStatus };
}

export async function decideOrgTeamAgentApproval(
    accountId: string,
    orgId: string,
    teamId: string,
    agentId: string,
    decision: 'approve' | 'reject',
): Promise<void> {
    await requireTeamLeadOrOrgAdmin(accountId, orgId, teamId);
    const nextStatus = decision === 'approve' ? 'approved' : 'rejected';
    await inTx(async tx => {
        const res = await tx.orgTeamAgent.updateMany({
            where: { teamId, orgId, agentId },
            data: { approvalStatus: nextStatus, approvedByAccountId: accountId },
        });
        requireOrg(res.count > 0, 'team_agent_not_found', 404);
        if (decision === 'reject') await revokeWork(tx, orgId, undefined, teamId, agentId);
    });
    await recordOrgAudit({
        orgId,
        teamId,
        actorAccountId: accountId,
        action: decision === 'approve' ? 'team.agent.approved' : 'team.agent.rejected',
        targetType: 'agent',
        targetId: agentId,
        summary: `${decision === 'approve' ? 'Approved' : 'Rejected'} agent ${agentId} in team`,
    });
}

export async function removeOrgTeamAgent(accountId: string, orgId: string, teamId: string, agentId: string): Promise<void> {
    const agent = await db.orgAgent.findFirst({ where: { id: agentId, orgId } });
    if (!agent || agent.ownerAccountId !== accountId) {
        await requireTeamLeadOrOrgAdmin(accountId, orgId, teamId);
    }
    await inTx(async tx => {
        const removed = await tx.orgTeamAgent.deleteMany({ where: { teamId, orgId, agentId } });
        if (removed.count) await revokeWork(tx, orgId, undefined, teamId, agentId);
    });
}

export async function decideOrgAgentPendingConfig(
    accountId: string,
    orgId: string,
    agentId: string,
    decision: 'approve' | 'reject',
): Promise<void> {
    await requireOrgAdmin(accountId, orgId);
    const agent = await db.orgAgent.findFirst({ where: { id: agentId, orgId } });
    requireOrg(agent, 'agent_not_found', 404);
    if (decision === 'approve') {
        const pending = asRecord(agent.pendingConfig);
        await db.orgAgent.update({
            where: { id: agent.id },
            data: {
                approvalStatus: 'approved',
                ...(typeof pending.permissionTier === 'string' ? { permissionTier: pending.permissionTier } : {}),
                pendingConfig: null as any,
            },
        });
    } else {
        await db.orgAgent.update({
            where: { id: agent.id },
            data: { approvalStatus: 'rejected', pendingConfig: null as any },
        });
    }
    await recordOrgAudit({
        orgId,
        actorAccountId: accountId,
        action: decision === 'approve' ? 'agent.elevation.approved' : 'agent.elevation.rejected',
        targetType: 'agent',
        targetId: agent.id,
        summary: `${decision === 'approve' ? 'Approved' : 'Rejected'} elevated config for @${agent.handle}`,
    });
}

// ---- Org & Team Projects + Per-Machine Local Mappings ----

export async function createOrgProject(accountId: string, orgId: string, input: OrgProjectCreate): Promise<OrgProjectView> {
    await requireActiveOrgMember(accountId, orgId);
    requireOrg(input.visibility !== 'team' || input.teamId, 'team_required', 400);
    if (input.teamId) {
        const team = await db.orgTeam.findFirst({ where: { id: input.teamId, orgId, archivedAt: null }, select: { id: true } });
        requireOrg(team, 'team_not_found', 404);
        await requireActiveTeamMember(accountId, orgId, team.id);
    }
    const id = `proj_${randomBytes(10).toString('hex')}`;
    const created = await db.project.create({
        data: {
            id,
            accountId,
            orgId,
            teamId: input.teamId ?? null,
            orgVisibility: input.visibility ?? (input.teamId ? 'team' : 'org'),
            name: input.name,
            goal: input.goal ?? null,
            instructions: input.instructions ?? '',
            instructionsVersion: input.instructions ? 1 : 0,
        },
    });
    await recordOrgAudit({
        orgId,
        teamId: input.teamId ?? null,
        actorAccountId: accountId,
        action: 'project.created',
        targetType: 'project',
        targetId: created.id,
        summary: `Created org project "${created.name}"`,
    });
    const list = await listOrgProjectsDetailed(accountId, orgId);
    return list.find((p) => p.id === created.id)!;
}

export async function listOrgProjectsDetailed(accountId: string, orgId: string, teamId?: string): Promise<OrgProjectView[]> {
    await requireActiveOrgMember(accountId, orgId);
    const myTeamIds = await getActiveTeamIds(accountId, orgId);
    // B-1044: Strict Team Project isolation — non-members cannot list another team's projects.
    if (teamId) {
        requireOrg(myTeamIds.has(teamId), 'team_access_denied', 403);
    }
    const [projects, teams] = await Promise.all([
        db.project.findMany({
            where: {
                orgId,
                archivedAt: null,
                ...(teamId ? { teamId } : {}),
            },
            include: {
                localMappings: { where: { accountId }, orderBy: { updatedAt: 'desc' } },
                _count: { select: { orgTeamIssues: true } },
            },
            orderBy: { updatedAt: 'desc' },
        }),
        db.orgTeam.findMany({ where: { orgId }, select: { id: true, name: true } }),
    ]);
    const visibleProjects = projects.filter((p) => {
        if (p.accountId === accountId) return true;
        if (p.orgVisibility === 'private' || (p.orgVisibility === 'team' && !p.teamId)) return false;
        if (p.teamId != null && p.orgVisibility !== 'org') {
            return myTeamIds.has(p.teamId);
        }
        return true;
    });
    const teamMap = new Map(teams.map((t) => [t.id, t.name]));
    return visibleProjects.map((p) => ({
        id: p.id,
        orgId: p.orgId!,
        teamId: p.teamId,
        teamName: p.teamId ? (teamMap.get(p.teamId) ?? null) : null,
        name: p.name,
        goal: p.goal,
        instructions: p.instructions,
        instructionsVersion: p.instructionsVersion,
        orgVisibility: p.orgVisibility ?? 'org',
        ownerAccountId: p.accountId,
        issueCount: p._count.orgTeamIssues,
        myLocalMappings: p.localMappings.map((m) => ({
            id: m.id,
            machineId: m.machineId,
            localPath: m.localPath,
            expectedBranch: m.expectedBranch,
        })),
        updatedAt: p.updatedAt.getTime(),
        createdAt: p.createdAt.getTime(),
    }));
}

export async function promoteProjectToOrgTeam(
    accountId: string,
    orgId: string,
    projectId: string,
    input: OrgProjectPromote,
): Promise<OrgProjectView> {
    await requireActiveOrgMember(accountId, orgId);
    requireOrg(input.visibility !== 'team' || input.teamId, 'team_required', 400);
    const proj = await db.project.findFirst({ where: { id: projectId, accountId, orgId: null, archivedAt: null } });
    requireOrg(proj, 'project_not_found', 404);
    if (input.teamId) {
        const team = await db.orgTeam.findFirst({ where: { id: input.teamId, orgId, archivedAt: null }, select: { id: true } });
        requireOrg(team, 'team_not_found', 404);
        await requireActiveTeamMember(accountId, orgId, team.id);
    }
    const promoted = await db.project.updateMany({
        where: { id: proj.id, accountId, orgId: null, archivedAt: null },
        data: {
            orgId,
            teamId: input.teamId ?? null,
            orgVisibility: input.visibility ?? (input.teamId ? 'team' : 'org'),
        },
    });
    requireOrg(promoted.count === 1, 'project_no_longer_personal', 409);
    await recordOrgAudit({
        orgId,
        teamId: input.teamId ?? null,
        actorAccountId: accountId,
        action: 'project.promoted',
        targetType: 'project',
        targetId: proj.id,
        summary: `Promoted personal project "${proj.name}" to ${input.teamId ? 'team' : 'organization'}`,
    });
    const list = await listOrgProjectsDetailed(accountId, orgId);
    return list.find((p) => p.id === proj.id)!;
}

export async function upsertProjectLocalMapping(
    accountId: string,
    orgId: string,
    projectId: string,
    input: ProjectLocalMappingUpsert,
): Promise<{ id: string; machineId: string; localPath: string; expectedBranch: string | null }> {
    await requireActiveOrgMember(accountId, orgId);
    const [proj, machine] = await Promise.all([
        db.project.findFirst({ where: { id: projectId, orgId }, select: { id: true, teamId: true, orgVisibility: true, accountId: true } }),
        db.machine.findFirst({ where: { id: input.machineId, accountId }, select: { id: true } }),
    ]);
    requireOrg(proj, 'project_not_found', 404);
    requireOrg(machine, 'machine_not_found', 404);
    requireOrg(proj.accountId === accountId || (proj.orgVisibility !== 'private'
        && (proj.orgVisibility !== 'team' || proj.teamId)), 'project_not_found', 404);
    if (proj.accountId !== accountId && proj.teamId && proj.orgVisibility !== 'org') {
        await requireActiveTeamMember(accountId, orgId, proj.teamId);
    }
    const saved = await db.projectLocalMapping.upsert({
        where: { projectId_accountId_machineId: { projectId, accountId, machineId: input.machineId } },
        create: { projectId, accountId, machineId: input.machineId, localPath: input.localPath, expectedBranch: input.expectedBranch },
        update: { localPath: input.localPath, expectedBranch: input.expectedBranch },
    });
    return { id: saved.id, machineId: saved.machineId, localPath: saved.localPath, expectedBranch: saved.expectedBranch };
}

export async function deleteProjectLocalMapping(accountId: string, orgId: string, projectId: string, machineId: string): Promise<void> {
    await requireActiveOrgMember(accountId, orgId);
    await db.projectLocalMapping.deleteMany({ where: { projectId, accountId, machineId } });
}

// ---- Team Issues Closed Loop (Claim -> Auto War Room -> Follow-up -> Review) ----

async function hydrateTeamIssues(rows: Array<any>): Promise<OrgTeamIssueView[]> {
    if (rows.length === 0) return [];
    const accountIds: string[] = [];
    const agentIds: string[] = [];
    for (const r of rows) {
        accountIds.push(r.reporterAccountId);
        if (r.assigneeAccountId) accountIds.push(r.assigneeAccountId);
        if (r.assigneeAgentId) agentIds.push(r.assigneeAgentId);
        if (r.pendingClaimAgentId) agentIds.push(r.pendingClaimAgentId);
    }
    const [dispatches, agents] = await Promise.all([
        db.orgRoomDispatch.findMany({
            where: { id: { in: rows.flatMap(r => r.executionDispatchId ? [r.executionDispatchId] : []) } },
            select: { id: true, status: true },
        }),
        agentIds.length > 0
            ? db.orgAgent.findMany({ where: { id: { in: [...new Set(agentIds)] } }, select: { id: true, handle: true, harness: true, ownerAccountId: true } })
            : Promise.resolve([]),
    ]);
    const names = await lookupNames([...accountIds, ...agents.map(a => a.ownerAccountId)]);
    const dispatchMap = new Map(dispatches.map(d => [d.id, d.status]));
    const agentMap = new Map(agents.map((a) => [a.id, a]));
    return rows.map((r) => {
        const assigneeAgent = r.assigneeAgentId ? agentMap.get(r.assigneeAgentId) : undefined;
        const pendingAgent = r.pendingClaimAgentId ? agentMap.get(r.pendingClaimAgentId) : undefined;
        return {
            id: r.id,
            orgId: r.orgId,
            teamId: r.teamId,
            teamSlug: r.team?.slug,
            teamName: r.team?.name,
            projectId: r.projectId,
            projectName: r.project?.name ?? null,
            number: r.number,
            issueKey: r.issueKey,
            title: r.title,
            description: r.description,
            status: r.status as OrgTeamIssueStatus,
            priority: r.priority as OrgTeamIssuePriority,
            labels: r.labels ?? [],
            reporterAccountId: r.reporterAccountId,
            reporterName: names.get(r.reporterAccountId)?.displayName ?? r.reporterAccountId.slice(0, 8),
            assigneeAccountId: r.assigneeAccountId,
            assigneeName: r.assigneeAccountId ? (names.get(r.assigneeAccountId)?.displayName ?? r.assigneeAccountId.slice(0, 8)) : null,
            assigneeAgentId: r.assigneeAgentId,
            assigneeAgentHandle: assigneeAgent?.handle ?? null,
            assigneeAgentHarness: (assigneeAgent?.harness as OrgAgentHarness) ?? null,
            claimStatus: r.claimStatus as OrgTeamIssueView['claimStatus'],
            pendingClaimAgentId: r.pendingClaimAgentId,
            pendingClaimAgentHandle: pendingAgent?.handle ?? null,
            pendingClaimNote: r.pendingClaimNote,
            linkedRoomId: r.linkedRoomId,
            sourceRoomId: r.sourceRoomId,
            sourceMessageId: r.sourceMessageId,
            executionOwnerId: assigneeAgent?.ownerAccountId ?? null,
            executionOwnerName: assigneeAgent ? names.get(assigneeAgent.ownerAccountId)?.displayName ?? null : null,
            executionRequestId: r.executionRequestId,
            executionStatus: r.executionRequestId ? 'pending_approval' : dispatchMap.get(r.executionDispatchId) ?? null,
            githubIssueUrl: r.githubIssueUrl,
            prUrl: r.prUrl,
            deliverySummary: r.deliverySummary,
            reviewRequestedAt: r.reviewRequestedAt ? r.reviewRequestedAt.getTime() : null,
            reviewedByAccountId: r.reviewedByAccountId,
            completedAt: r.completedAt ? r.completedAt.getTime() : null,
            commentCount: r._count?.comments,
            createdAt: r.createdAt.getTime(),
            updatedAt: r.updatedAt.getTime(),
        };
    });
}

/** The issue, room and execution request commit together, including rework in an existing room. */
async function ensureIssueWarRoom(tx: Tx, params: {
    orgId: string;
    teamId: string;
    issue: { id: string; issueKey: string; title: string; description: string; reporterAccountId: string; linkedRoomId: string | null };
    actorAccountId: string;
    agentId?: string | null;
    kickoffDispatch?: boolean;
    feedback?: string;
}) {
    const agent = params.agentId ? await requireIssueBot(params.orgId, params.teamId, params.agentId, tx) : null;
    const start = async (roomId: string) => {
        if (!agent || !params.kickoffDispatch) return;
        const { routeIssueExecution } = await import('./roomStore');
        const body = '@' + agent.handle + ' · ' + params.issue.issueKey + ' ' + params.issue.title + '\n' + params.issue.description
            + (params.feedback ? '\nReview feedback: ' + params.feedback : '')
            + '\nUse org_room_status for progress. Return a final delivery summary with tests and PR URL for human review.';
        await routeIssueExecution(tx, params.issue.id, roomId, params.actorAccountId, agent, body);
    };
    if (params.issue.linkedRoomId) {
        const existing = await tx.orgRoom.findFirst({ where: { id: params.issue.linkedRoomId, orgId: params.orgId,
            teamId: params.teamId, archivedAt: null, linkedIssueId: params.issue.id }, select: { id: true } });
        if (existing) {
            if (agent) await tx.orgRoomParticipant.upsert({
                where: { roomId_agentId: { roomId: existing.id, agentId: agent.id } },
                create: { roomId: existing.id, kind: 'agent', agentId: agent.id, addedByAccountId: params.actorAccountId },
                update: {},
            });
            return start(existing.id);
        }
    }

    // A team Bot can be maintained by someone outside the team. Its owner's
    // access follows team membership, never an implicit room invitation.
    const memberIds = [...new Set([params.issue.reporterAccountId, params.actorAccountId])];
    const slug = `issue-${params.issue.issueKey.toLowerCase()}-${randomBytes(3).toString('hex')}`;
    const roomName = `${params.issue.issueKey} · ${params.issue.title}`.slice(0, 80);

    const room = await tx.orgRoom.create({
        data: {
            orgId: params.orgId,
            teamId: params.teamId,
            slug,
            name: roomName,
            description: `Issue war room for ${params.issue.issueKey}: ${params.issue.title}`,
            visibility: 'team',
            kind: 'issue',
            linkedIssueId: params.issue.id,
            createdByAccountId: params.actorAccountId,
        },
    });
    for (const uid of memberIds) {
        await tx.orgRoomParticipant.create({
            data: { roomId: room.id, kind: 'human', accountId: uid, addedByAccountId: params.actorAccountId },
        });
    }
    if (agent) {
        await tx.orgRoomParticipant.create({
            data: { roomId: room.id, kind: 'agent', agentId: agent.id, addedByAccountId: params.actorAccountId },
        });
    }
    await tx.orgRoomMessage.create({
        data: {
            roomId: room.id,
            seq: 1,
            senderKind: 'system',
            body: `Issue War Room created for **${params.issue.issueKey}: ${params.issue.title}**${agent ? ` · Assigned to @${agent.handle}` : ''}.`,
            mentions: [],
        },
    });
    await tx.orgRoom.update({ where: { id: room.id }, data: { lastMessageSeq: 1 } });
    await tx.orgTeamIssue.update({ where: { id: params.issue.id }, data: { linkedRoomId: room.id } });

    await start(room.id);
}

async function validateIssueProject(tx: Tx, orgId: string, teamId: string, projectId?: string | null) {
    if (!projectId) return;
    const project = await tx.project.findFirst({
        where: { id: projectId, orgId, archivedAt: null, OR: [{ teamId, orgVisibility: 'team' }, { orgVisibility: 'org' }] },
        select: { id: true },
    });
    requireOrg(project, 'project_not_found', 404);
}

export async function decideIssueExecution(accountId: string, orgId: string, issueId: string, requestId: string,
    decision: 'approve' | 'reject'): Promise<OrgTeamIssueView> {
    const { routeIssueExecution } = await import('./roomStore');
    await requireActiveOrgMember(accountId, orgId);
    await inTx(async tx => {
        const issue = await tx.orgTeamIssue.findFirst({ where: { id: issueId, orgId, archivedAt: null } });
        requireOrg(issue && issue.assigneeAgentId && issue.linkedRoomId && issue.executionRequestId === requestId, 'issue_execution_changed', 409);
        const member = await tx.orgTeamMember.findFirst({ where: { teamId: issue.teamId, accountId, status: 'active' } });
        requireOrg(member, 'team_access_denied', 403);
        const reject = decision === 'reject';
        const agent = reject
            ? await tx.orgAgent.findFirst({ where: { id: issue.assigneeAgentId, orgId } })
            : await requireIssueBot(orgId, issue.teamId, issue.assigneeAgentId, tx);
        requireOrg(agent && agent.ownerAccountId === accountId, 'forbidden', 403);
        const cas = await tx.orgTeamIssue.updateMany({
            where: { id: issue.id, status: 'claimed', executionRequestId: requestId, executionDispatchId: null, assigneeAgentId: agent.id },
            data: { executionRequestId: null, ...(reject ? { status: 'open', assigneeAgentId: null, claimStatus: 'none' } : {}) },
        });
        requireOrg(cas.count === 1, 'issue_execution_changed', 409);
        await routeIssueExecution(tx, issue.id, issue.linkedRoomId, accountId, agent, '', { requestId, ownerId: accountId, reject });
    });
    return (await getOrgTeamIssueDetail(accountId, orgId, issueId)).issue;
}

async function requireIssueBot(orgId: string, teamId: string, agentId: string, tx: Tx = db) {
    const agent = await tx.orgAgent.findFirst({
        where: { id: agentId, orgId, enabled: true },
        include: { teamMemberships: { where: { orgId, teamId, approvalStatus: 'approved' }, select: { teamId: true } } },
    });
    requireOrg(agent, 'agent_not_found', 404);
    requireOrg(!agent.paused, 'agent_paused', 409);
    requireOrg(agent.teamMemberships.length > 0, 'team_agent_not_approved', 403);
    return agent;
}

export async function createOrgTeamIssue(
    accountId: string,
    orgId: string,
    teamId: string,
    input: OrgTeamIssueCreate,
): Promise<OrgTeamIssueView> {
    await requireActiveOrgMember(accountId, orgId);
    const team = await db.orgTeam.findFirst({ where: { id: teamId, orgId, archivedAt: null } });
    requireOrg(team, 'team_not_found', 404);
    await requireActiveTeamMember(accountId, orgId, team.id);
    const settings = normalizeOrgTeamSettings(team.settings);

    const sanitizedDesc = redactOrgSecrets(input.description ?? '').text;

    const created = await inTx(async (tx) => {
        await validateIssueProject(tx, orgId, teamId, input.projectId);
        if (input.assigneeAgentId && !settings.autoCreateIssueRoom) await requireIssueBot(orgId, team.id, input.assigneeAgentId, tx);
        const bumped = await tx.orgTeam.update({
            where: { id: team.id },
            data: { issueSeq: { increment: 1 } },
            select: { issueSeq: true, keyPrefix: true },
        });
        const issueKey = `${bumped.keyPrefix}-${bumped.issueSeq}`;
        const initialStatus: OrgTeamIssueStatus = input.assigneeAgentId ? 'claimed' : 'open';
        const row = await tx.orgTeamIssue.create({
            data: {
                orgId,
                teamId: team.id,
                projectId: input.projectId ?? null,
                number: bumped.issueSeq,
                issueKey,
                title: input.title,
                description: sanitizedDesc,
                status: initialStatus,
                priority: input.priority ?? 'medium',
                labels: input.labels ?? [],
                reporterAccountId: accountId,
                assigneeAccountId: input.assigneeAccountId ?? null,
                assigneeAgentId: input.assigneeAgentId ?? null,
                claimStatus: input.assigneeAgentId ? 'claimed' : 'none',
                sourceRoomId: input.sourceRoomId ?? null,
                sourceMessageId: input.sourceMessageId ?? null,
            },
        });
        await tx.orgTeamIssueComment.create({
            data: {
                issueId: row.id,
                kind: 'status_change',
                authorKind: 'system',
                authorAccountId: accountId,
                body: `Created issue ${issueKey}${input.assigneeAgentId ? ' and assigned to agent' : ''}.`,
            },
        });
        if (input.assigneeAgentId && settings.autoCreateIssueRoom) await ensureIssueWarRoom(tx, {
                orgId, teamId: team.id, issue: row, actorAccountId: accountId, agentId: input.assigneeAgentId, kickoffDispatch: true,
            });
        return row;
    });

    await recordOrgAudit({
        orgId,
        teamId: team.id,
        actorAccountId: accountId,
        action: 'issue.created',
        targetType: 'issue',
        targetId: created.id,
        summary: `Created team issue ${created.issueKey}: ${created.title}`,
    });

    const fresh = await db.orgTeamIssue.findUnique({
        where: { id: created.id },
        include: { team: { select: { slug: true, name: true } }, project: { select: { name: true } }, _count: { select: { comments: true } } },
    });
    return (await hydrateTeamIssues([fresh!]))[0];
}

export async function listOrgTeamIssues(
    accountId: string,
    orgId: string,
    opts: { teamId?: string; status?: string; attentionOnly?: boolean } = {},
): Promise<OrgTeamIssueView[]> {
    await requireActiveOrgMember(accountId, orgId);
    const myTeamIds = await getActiveTeamIds(accountId, orgId);
    // B-1044: Strict Team Issue isolation — only return issues from teams where caller is an active member.
    if (opts.teamId) {
        requireOrg(myTeamIds.has(opts.teamId), 'team_access_denied', 403);
    } else if (myTeamIds.size === 0) {
        return [];
    }
    const rows = await db.orgTeamIssue.findMany({
        where: {
            orgId,
            archivedAt: null,
            ...(opts.teamId ? { teamId: opts.teamId } : { teamId: { in: [...myTeamIds] } }),
            ...(opts.status ? { status: opts.status } : {}),
            ...(opts.attentionOnly
                ? {
                    OR: [
                        { status: { in: ['awaiting_input', 'in_review'] } },
                        { claimStatus: 'pending_approval' },
                        { executionRequestId: { not: null } },
                    ],
                }
                : {}),
        },
        include: {
            team: { select: { slug: true, name: true } },
            project: { select: { name: true } },
            _count: { select: { comments: true } },
        },
        orderBy: [{ updatedAt: 'desc' }],
        take: 200,
    });
    const hydrated = await hydrateTeamIssues(rows);
    // Float attention-needed items to top (Mira Work Items pattern)
    const attentionRank = (i: OrgTeamIssueView) =>
        i.executionRequestId || i.claimStatus === 'pending_approval' || i.status === 'awaiting_input' || i.status === 'in_review' ? 0 : 1;
    hydrated.sort((a, b) => attentionRank(a) - attentionRank(b) || b.updatedAt - a.updatedAt);
    return hydrated;
}

export async function getOrgTeamIssueDetail(accountId: string, orgId: string, issueId: string): Promise<{
    issue: OrgTeamIssueView;
    comments: OrgTeamIssueCommentView[];
}> {
    await requireActiveOrgMember(accountId, orgId);
    const row = await db.orgTeamIssue.findFirst({
        where: { id: issueId, orgId },
        include: {
            team: { select: { slug: true, name: true } },
            project: { select: { name: true } },
            comments: { orderBy: { createdAt: 'asc' }, take: 200 },
            _count: { select: { comments: true } },
        },
    });
    requireOrg(row, 'issue_not_found', 404);
    await requireActiveTeamMember(accountId, orgId, row.teamId);
    const [issue] = await hydrateTeamIssues([row]);
    const accountIds = row.comments.map((c) => c.authorAccountId).filter((v): v is string => !!v);
    const agentIds = row.comments.map((c) => c.authorAgentId).filter((v): v is string => !!v);
    const [names, agents] = await Promise.all([
        lookupNames(accountIds),
        agentIds.length > 0
            ? db.orgAgent.findMany({ where: { id: { in: [...new Set(agentIds)] } }, select: { id: true, handle: true, displayName: true } })
            : Promise.resolve([]),
    ]);
    const agentMap = new Map(agents.map((a) => [a.id, a]));
    const comments: OrgTeamIssueCommentView[] = row.comments.map((c) => {
        const ag = c.authorAgentId ? agentMap.get(c.authorAgentId) : undefined;
        return {
            id: c.id,
            issueId: c.issueId,
            kind: c.kind,
            authorKind: c.authorKind as OrgTeamIssueCommentView['authorKind'],
            authorAccountId: c.authorAccountId,
            authorAgentId: c.authorAgentId,
            authorName: ag?.displayName ?? (c.authorAccountId ? (names.get(c.authorAccountId)?.displayName ?? c.authorAccountId.slice(0, 8)) : 'System'),
            authorHandle: ag?.handle ?? null,
            body: c.body,
            metadata: asRecord(c.metadata),
            createdAt: c.createdAt.getTime(),
        };
    });
    return { issue, comments };
}

export async function updateOrgTeamIssue(
    accountId: string,
    orgId: string,
    issueId: string,
    input: OrgTeamIssueUpdate,
): Promise<OrgTeamIssueView> {
    await requireActiveOrgMember(accountId, orgId);
    const issue = await db.orgTeamIssue.findFirst({
        where: { id: issueId, orgId },
        include: { team: true },
    });
    requireOrg(issue, 'issue_not_found', 404);
    await requireActiveTeamMember(accountId, orgId, issue.teamId);
    const settings = normalizeOrgTeamSettings(issue.team.settings);

    requireOrg(input.status !== 'done' || !settings.requireIssueReview, 'issue_review_required', 409);
    requireOrg(!['done', 'cancelled'].includes(issue.status) || ((!input.status || input.status === issue.status)
        && input.assigneeAgentId === undefined && input.assigneeAccountId === undefined), 'issue_closed', 409);
    if (issue.executionRequestId || issue.executionDispatchId && issue.status !== 'in_review') {
        requireOrg(input.assigneeAgentId === undefined && input.projectId === undefined
            && input.title === undefined && input.description === undefined, 'issue_execution_active', 409);
        requireOrg(!input.status || input.status === issue.status || input.status === 'cancelled', 'issue_execution_active', 409);
    }
    const nextStatus = input.status ?? (issue.status as OrgTeamIssueStatus);
    const nextAgentId = input.assigneeAgentId !== undefined ? input.assigneeAgentId : issue.assigneeAgentId;
    const redactedSummary = input.deliverySummary !== undefined && input.deliverySummary !== null
        ? redactOrgSecrets(input.deliverySummary).text
        : input.deliverySummary;

    await inTx(async (tx) => {
        if (input.projectId) await validateIssueProject(tx, orgId, issue.teamId, input.projectId);
        if (nextAgentId && nextAgentId !== issue.assigneeAgentId) await requireIssueBot(orgId, issue.teamId, nextAgentId, tx);
        const assigning = Boolean(nextAgentId && nextAgentId !== issue.assigneeAgentId);
        requireOrg(!assigning || !input.status || input.status === 'claimed', 'invalid_issue_assignment', 409);
        requireOrg(!nextAgentId || assigning || input.status !== 'in_progress' || issue.status === 'in_progress', 'issue_not_dispatched', 409);
        if (input.status === 'cancelled' && issue.executionDispatchId && issue.status !== 'in_review') {
            const cancelled = await tx.orgRoomDispatch.updateMany({
                where: { id: issue.executionDispatchId, status: { in: ['queued', 'offline_queued', 'failed', 'cancelled'] } },
                data: { status: 'cancelled', finishedAt: new Date() },
            });
            requireOrg(cancelled.count, 'cancel_dispatch_first', 409);
        }
        const updated = await tx.orgTeamIssue.update({
            where: { id: issue.id, updatedAt: issue.updatedAt },
            data: {
                ...(input.status === 'cancelled' ? { executionRequestId: null } : {}),
                ...(input.githubIssueUrl !== undefined ? { githubIssueUrl: input.githubIssueUrl } : {}),
                ...(input.title !== undefined ? { title: input.title } : {}),
                ...(input.description !== undefined ? { description: redactOrgSecrets(input.description).text } : {}),
                ...(assigning ? { status: 'claimed' } : input.status !== undefined ? { status: input.status } : {}),
                ...(input.priority !== undefined ? { priority: input.priority } : {}),
                ...(input.labels !== undefined ? { labels: input.labels } : {}),
                ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
                ...(input.assigneeAccountId !== undefined ? { assigneeAccountId: input.assigneeAccountId } : {}),
                ...(input.assigneeAgentId !== undefined ? { assigneeAgentId: input.assigneeAgentId, claimStatus: input.assigneeAgentId ? 'claimed' : 'none', pendingClaimAgentId: null, pendingClaimNote: null } : {}),
                ...(input.prUrl !== undefined ? { prUrl: input.prUrl } : {}),
                ...(redactedSummary !== undefined ? { deliverySummary: redactedSummary } : {}),
                ...(input.status === 'in_review' ? { reviewRequestedAt: new Date() } : {}),
                ...(input.status === 'done' ? { completedAt: new Date(), reviewedByAccountId: accountId } : {}),
            },
        });

        if (input.status && input.status !== issue.status) {
            await tx.orgTeamIssueComment.create({
                data: {
                    issueId: issue.id,
                    kind: input.status === 'in_review' ? 'review_request' : 'status_change',
                    authorKind: 'human',
                    authorAccountId: accountId,
                    body: `Status changed: ${issue.status} → ${input.status}${redactedSummary ? `\n\n${redactedSummary}` : ''}`,
                },
            });
        }

        if (settings.autoCreateIssueRoom && (assigning || nextStatus === 'in_progress' && !updated.linkedRoomId)) {
            return ensureIssueWarRoom(tx, {
                orgId,
                teamId: issue.teamId,
                issue: updated,
                actorAccountId: accountId,
                agentId: updated.assigneeAgentId,
                kickoffDispatch: Boolean(nextAgentId && nextAgentId !== issue.assigneeAgentId),
            });
        }
    });

    const fresh = await db.orgTeamIssue.findUnique({
        where: { id: issue.id },
        include: { team: { select: { slug: true, name: true } }, project: { select: { name: true } }, _count: { select: { comments: true } } },
    });
    return (await hydrateTeamIssues([fresh!]))[0];
}

/**
 * Bot claims (or proposes to claim) an open Team Issue.
 * Respects `team.settings.autoClaimIssues`:
 *  - true: atomic CAS lock (`WHERE assigneeAgentId IS NULL`) -> starts work & auto-creates War Room
 *  - false (default): sets `claimStatus='pending_approval'` -> waits for human approval
 */
export async function claimOrgTeamIssue(
    accountId: string,
    orgId: string,
    issueId: string,
    input: OrgTeamIssueClaim,
): Promise<{ issue: OrgTeamIssueView; mode: 'auto_claimed' | 'pending_approval' }> {
    await requireActiveOrgMember(accountId, orgId);
    const issue = await db.orgTeamIssue.findFirst({ where: { id: issueId, orgId }, include: { team: true } });
    requireOrg(issue, 'issue_not_found', 404);
    await requireActiveTeamMember(accountId, orgId, issue.teamId);
    const agent = await requireIssueBot(orgId, issue.teamId, input.agentId);
    const available = {
        id: issue.id, assigneeAccountId: null, assigneeAgentId: null,
        claimStatus: { not: 'pending_approval' }, status: { in: ['triage', 'open'] },
    };

    const settings = normalizeOrgTeamSettings(issue.team.settings);

    if (settings.autoClaimIssues) {
        // Atomic CAS lock so two bots never claim the same issue simultaneously
        await inTx(async (tx) => {
            if (!settings.autoCreateIssueRoom) await requireIssueBot(orgId, issue.teamId, agent.id, tx);
            const cas = await tx.orgTeamIssue.updateMany({
                where: available,
                data: {
                    assigneeAgentId: agent.id,
                    claimStatus: 'claimed',
                    pendingClaimAgentId: null,
                    pendingClaimNote: null,
                    status: 'claimed',
                },
            });
            requireOrg(cas.count === 1, 'issue_already_claimed', 409);

            await tx.orgTeamIssueComment.create({
                data: {
                    issueId: issue.id,
                    kind: 'claim_proposal',
                    authorKind: 'agent',
                    authorAgentId: agent.id,
                    authorAccountId: accountId,
                    body: `@${agent.handle} auto-claimed ${issue.issueKey} (team auto-claim enabled).${input.note ? ` ${input.note}` : ''}`,
                },
            });

            const freshAfterCas = await tx.orgTeamIssue.findUnique({ where: { id: issue.id } });
            if (freshAfterCas && settings.autoCreateIssueRoom) {
                return ensureIssueWarRoom(tx, {
                    orgId,
                    teamId: issue.teamId,
                    issue: freshAfterCas,
                    actorAccountId: accountId,
                    agentId: agent.id,
                    kickoffDispatch: true,
                });
            }
        });

        await recordOrgAudit({
            orgId,
            teamId: issue.teamId,
            actorAccountId: accountId,
            action: 'issue.auto_claimed',
            targetType: 'issue',
            targetId: issue.id,
            summary: `@${agent.handle} auto-claimed ${issue.issueKey}`,
        });

        const hydrated = await db.orgTeamIssue.findUnique({
            where: { id: issue.id },
            include: { team: { select: { slug: true, name: true } }, project: { select: { name: true } }, _count: { select: { comments: true } } },
        });
        return { issue: (await hydrateTeamIssues([hydrated!]))[0], mode: 'auto_claimed' };
    }

    // Default safe path: propose claim and await human approval
    const proposal = await db.orgTeamIssue.updateMany({
        where: available,
        data: {
            claimStatus: 'pending_approval',
            pendingClaimAgentId: agent.id,
            pendingClaimNote: input.note ?? null,
        },
    });
    requireOrg(proposal.count === 1, 'issue_already_claimed', 409);
    await db.orgTeamIssueComment.create({
        data: {
            issueId: issue.id,
            kind: 'claim_proposal',
            authorKind: 'agent',
            authorAgentId: agent.id,
            authorAccountId: accountId,
            body: `@${agent.handle} proposed to claim ${issue.issueKey} and is waiting for human approval.${input.note ? `\n\n${input.note}` : ''}`,
        },
    });
    await recordOrgAudit({
        orgId,
        teamId: issue.teamId,
        actorAccountId: accountId,
        action: 'issue.claim_proposed',
        targetType: 'issue',
        targetId: issue.id,
        summary: `@${agent.handle} proposed claiming ${issue.issueKey}`,
    });

    const hydrated = await db.orgTeamIssue.findUnique({
        where: { id: issue.id },
        include: { team: { select: { slug: true, name: true } }, project: { select: { name: true } }, _count: { select: { comments: true } } },
    });
    return { issue: (await hydrateTeamIssues([hydrated!]))[0], mode: 'pending_approval' };
}

export async function decideOrgTeamIssueClaim(
    accountId: string,
    orgId: string,
    issueId: string,
    decision: 'approve' | 'reject',
    note?: string,
): Promise<OrgTeamIssueView> {
    await requireActiveOrgMember(accountId, orgId);
    const issue = await db.orgTeamIssue.findFirst({ where: { id: issueId, orgId }, include: { team: true } });
    requireOrg(issue, 'issue_not_found', 404);
    await requireActiveTeamMember(accountId, orgId, issue.teamId);
    requireOrg(issue.claimStatus === 'pending_approval' && issue.pendingClaimAgentId, 'no_pending_claim', 400);

    const settings = normalizeOrgTeamSettings(issue.team.settings);
    const agentId = issue.pendingClaimAgentId;

    if (decision === 'approve') {
        await inTx(async (tx) => {
            if (!settings.autoCreateIssueRoom) await requireIssueBot(orgId, issue.teamId, agentId, tx);
            const cas = await tx.orgTeamIssue.updateMany({
                where: { id: issue.id, assigneeAgentId: null, assigneeAccountId: null, pendingClaimAgentId: agentId,
                    claimStatus: 'pending_approval', status: { in: ['triage', 'open'] } },
                data: {
                    assigneeAgentId: agentId,
                    claimStatus: 'claimed',
                    pendingClaimAgentId: null,
                    pendingClaimNote: null,
                    status: 'claimed',
                },
            });
            requireOrg(cas.count === 1, 'issue_already_claimed', 409);

            await tx.orgTeamIssueComment.create({
                data: {
                    issueId: issue.id,
                    kind: 'status_change',
                    authorKind: 'human',
                    authorAccountId: accountId,
                    body: `Bot claim approved. Execution has not started yet.${note ? ` ${note}` : ''}`,
                },
            });

            const freshAfter = await tx.orgTeamIssue.findUnique({ where: { id: issue.id } });
            if (freshAfter && settings.autoCreateIssueRoom) {
                return ensureIssueWarRoom(tx, {
                    orgId,
                    teamId: issue.teamId,
                    issue: freshAfter,
                    actorAccountId: accountId,
                    agentId,
                    kickoffDispatch: true,
                });
            }
        });

        await recordOrgAudit({
            orgId,
            teamId: issue.teamId,
            actorAccountId: accountId,
            action: 'issue.claim_approved',
            targetType: 'issue',
            targetId: issue.id,
            summary: `Approved bot claim for ${issue.issueKey}`,
        });
    } else {
        const rejected = await db.orgTeamIssue.updateMany({
            where: { id: issue.id, claimStatus: 'pending_approval', pendingClaimAgentId: agentId },
            data: { claimStatus: 'none', pendingClaimAgentId: null, pendingClaimNote: null },
        });
        requireOrg(rejected.count === 1, 'no_pending_claim', 409);
        await db.orgTeamIssueComment.create({
            data: {
                issueId: issue.id,
                kind: 'status_change',
                authorKind: 'human',
                authorAccountId: accountId,
                body: `Rejected bot claim proposal.${note ? ` ${note}` : ''}`,
            },
        });
    }

    const hydrated = await db.orgTeamIssue.findUnique({
        where: { id: issue.id },
        include: { team: { select: { slug: true, name: true } }, project: { select: { name: true } }, _count: { select: { comments: true } } },
    });
    return (await hydrateTeamIssues([hydrated!]))[0];
}

export async function reviewOrgTeamIssue(
    accountId: string,
    orgId: string,
    issueId: string,
    input: OrgTeamIssueReview,
): Promise<OrgTeamIssueView> {
    await requireActiveOrgMember(accountId, orgId);
    const issue = await db.orgTeamIssue.findFirst({ where: { id: issueId, orgId } });
    requireOrg(issue, 'issue_not_found', 404);
    await requireActiveTeamMember(accountId, orgId, issue.teamId);

    requireOrg(issue.status === 'in_review', 'issue_review_changed', 409);
    if (input.expectedUpdatedAt !== undefined) requireOrg(issue.updatedAt.getTime() === input.expectedUpdatedAt, 'issue_review_changed', 409);
    if (input.expectedRoomId !== undefined) requireOrg(issue.linkedRoomId === input.expectedRoomId, 'issue_review_changed', 409);
    const approved = input.decision === 'approve';
    const note = redactOrgSecrets(input.note?.trim() ?? '').text;
    await inTx(async tx => {
        const result = await tx.orgTeamIssue.updateMany({
            where: { id: issue.id, orgId, teamId: issue.teamId, status: 'in_review', updatedAt: issue.updatedAt, linkedRoomId: issue.linkedRoomId },
            data: approved
                ? { status: 'done', reviewedByAccountId: accountId, completedAt: new Date() }
                : { status: issue.assigneeAgentId ? 'claimed' : 'in_progress', reviewRequestedAt: null, executionDispatchId: null },
        });
        requireOrg(result.count === 1, 'issue_review_changed', 409);
        await tx.orgTeamIssueComment.create({ data: {
            issueId, kind: 'review_decision', authorKind: 'human', authorAccountId: accountId,
            body: (approved ? 'Review approved' : 'Changes requested') + (note ? '\n\n' + note : ''),
        } });
        if (!approved) {
            if (issue.assigneeAgentId && issue.linkedRoomId) await ensureIssueWarRoom(tx, {
                orgId, teamId: issue.teamId, issue, actorAccountId: accountId,
                agentId: issue.assigneeAgentId, kickoffDispatch: true, feedback: note || 'Changes requested',
            });
            return;
        }
        if (issue.projectId) {
            await validateIssueProject(tx, orgId, issue.teamId, issue.projectId);
            const project = await tx.project.update({
                where: { id: issue.projectId }, data: { logSeq: { increment: 1 } }, select: { id: true, logSeq: true },
            });
            await tx.projectLogEntry.create({ data: {
                id: 'plog_' + randomBytes(10).toString('hex'), projectId: project.id, seq: project.logSeq,
                kind: 'decision', title: ('[' + issue.issueKey + '] ' + issue.title).slice(0, 180),
                body: issue.deliverySummary || 'Completed team issue ' + issue.issueKey, authorUser: true,
            } });
        }
        if (input.archiveRoom && issue.linkedRoomId) await tx.orgRoom.updateMany({
            where: { id: issue.linkedRoomId, orgId, linkedIssueId: issue.id }, data: { archivedAt: new Date() },
        });
    });
    if (approved) await recordOrgAudit({
        orgId, teamId: issue.teamId, actorAccountId: accountId, action: 'issue.review_approved',
        targetType: 'issue', targetId: issue.id, summary: 'Approved review & completed ' + issue.issueKey,
    });

    const hydrated = await db.orgTeamIssue.findUnique({
        where: { id: issue.id },
        include: { team: { select: { slug: true, name: true } }, project: { select: { name: true } }, _count: { select: { comments: true } } },
    });
    return (await hydrateTeamIssues([hydrated!]))[0];
}

export async function addOrgTeamIssueComment(
    accountId: string,
    orgId: string,
    issueId: string,
    input: OrgTeamIssueCommentCreate,
): Promise<OrgTeamIssueCommentView> {
    await requireActiveOrgMember(accountId, orgId);
    const issue = await db.orgTeamIssue.findFirst({ where: { id: issueId, orgId } });
    requireOrg(issue, 'issue_not_found', 404);
    await requireActiveTeamMember(accountId, orgId, issue.teamId);
    if (input.kind === 'review_request') {
        requireOrg(issue.status === 'in_progress' && !issue.executionDispatchId, 'issue_not_reviewable', 409);
    }
    const redacted = redactOrgSecrets(input.body);
    const created = await db.orgTeamIssueComment.create({
        data: {
            issueId: issue.id,
            kind: input.kind ?? 'comment',
            authorKind: 'human',
            authorAccountId: accountId,
            body: redacted.text,
            metadata: redacted.redactedCount > 0 ? { redactedSecrets: redacted.redactedCount } : {},
        },
    });
    if (input.kind === 'review_request') {
        await db.orgTeamIssue.updateMany({
            where: { id: issue.id, status: 'in_progress', updatedAt: issue.updatedAt },
            data: { status: 'in_review', reviewRequestedAt: new Date() },
        });
    }
    const names = await lookupNames([accountId]);
    return {
        id: created.id,
        issueId: created.issueId,
        kind: created.kind,
        authorKind: 'human',
        authorAccountId: accountId,
        authorAgentId: null,
        authorName: names.get(accountId)?.displayName ?? accountId.slice(0, 8),
        authorHandle: null,
        body: created.body,
        metadata: asRecord(created.metadata),
        createdAt: created.createdAt.getTime(),
    };
}

export async function convertRoomMessageToIssue(
    accountId: string,
    roomId: string,
    messageId: string,
    opts: { teamId?: string; title?: string; priority?: OrgTeamIssuePriority; assigneeAgentId?: string | null } = {},
): Promise<OrgTeamIssueView> {
    const room = await db.orgRoom.findUnique({ where: { id: roomId } });
    requireOrg(room && !room.archivedAt, 'room_not_found', 404);
    requireOrg(await roomReader(room, accountId), 'room_access_denied', 403);
    const msg = await db.orgRoomMessage.findFirst({ where: { id: messageId, roomId } });
    requireOrg(msg, 'message_not_found', 404);

    let teamId = opts.teamId ?? room.teamId ?? null;
    if (!teamId) {
        const myFirstTeam = await db.orgTeamMember.findFirst({
            where: { orgId: room.orgId, accountId, status: 'active', team: { archivedAt: null } },
            orderBy: { joinedAt: 'asc' },
            select: { teamId: true },
        });
        requireOrg(myFirstTeam, 'team_required_for_issue', 400);
        teamId = myFirstTeam.teamId;
    }

    requireOrg(room.visibility !== 'private' && (!room.teamId || room.teamId === teamId), 'room_access_denied', 403);
    const firstLine = msg.body.split('\n')[0].replace(/^#+\s*/, '').trim();
    const title = (opts.title?.trim() || firstLine || `From #${room.name}`).slice(0, 180);
    return createOrgTeamIssue(accountId, room.orgId, teamId, {
        title,
        description: `Converted from room **#${room.name}** (msg #${msg.seq}):\n\n${msg.body}`,
        priority: opts.priority ?? 'medium',
        assigneeAgentId: opts.assigneeAgentId ?? null,
        sourceRoomId: room.id,
        sourceMessageId: msg.id,
    });
}

// ---- Cross-Session Direct Bot Discovery & Handoffs ----

export async function discoverOrgAgents(
    accountId: string,
    opts: { orgId?: string; teamId?: string; query?: string; capability?: string } = {},
): Promise<OrgDiscoverableAgentView[]> {
    const memberships = await db.organizationMember.findMany({
        where: { accountId, status: 'active', ...(opts.orgId ? { orgId: opts.orgId } : {}) },
        include: { org: { select: { id: true, slug: true, settings: true } } },
    });
    if (memberships.length === 0) return [];
    const orgIds = memberships.map((m) => m.orgId);
    const orgMap = new Map(memberships.map((m) => [m.orgId, m.org]));

    const [myTeams, agents] = await Promise.all([
        db.orgTeamMember.findMany({ where: { orgId: { in: orgIds }, accountId, status: 'active' }, select: { teamId: true } }),
        db.orgAgent.findMany({
            where: { orgId: { in: orgIds }, enabled: true },
            include: {
                teamMemberships: {
                    where: { approvalStatus: 'approved' },
                    include: { team: { select: { id: true, name: true, slug: true } } },
                },
            },
            orderBy: { handle: 'asc' },
        }),
    ]);
    const myTeamSet = new Set(myTeams.map((t) => t.teamId));
    if (opts.teamId && !myTeamSet.has(opts.teamId)) return [];
    const ownerIds = agents.map(a => a.ownerAccountId);
    const outdated = new Map<string, Set<string>>();
    const [names, onlineMap, owners, ownerTeams] = await Promise.all([
        lookupNames(agents.map((a) => a.ownerAccountId)),
        onlineMachinesByOwner(ownerIds, outdated),
        db.organizationMember.findMany({ where: { orgId: { in: orgIds }, accountId: { in: ownerIds }, status: 'active' }, select: { accountId: true, orgId: true } }),
        db.orgTeamMember.findMany({ where: { orgId: { in: orgIds }, accountId: { in: ownerIds }, status: 'active', team: { archivedAt: null } },
            select: { accountId: true, teamId: true } }),
    ]);
    const activeOwners = new Set(owners.map(m => m.orgId + '/' + m.accountId));
    const activeOwnersByTeam = new Set(ownerTeams.map(m => m.teamId + '/' + m.accountId));

    const q = opts.query?.trim().toLowerCase() ?? '';
    const cap = opts.capability?.trim().toLowerCase() ?? '';
    const out: OrgDiscoverableAgentView[] = [];

    for (const a of agents) {
        if (!activeOwners.has(a.orgId + '/' + a.ownerAccountId)) continue;
        const agentTeamIds = a.teamMemberships.map((tm) => tm.teamId).filter(id => activeOwnersByTeam.has(id + '/' + a.ownerAccountId));
        if (opts.teamId && !agentTeamIds.includes(opts.teamId)) continue;
        if (cap && !a.capabilities.some((c) => c.toLowerCase().includes(cap))) continue;
        if (q && !(
            a.handle.toLowerCase().includes(q)
            || a.displayName.toLowerCase().includes(q)
            || (a.description ?? '').toLowerCase().includes(q)
            || a.capabilities.some((c) => c.toLowerCase().includes(q))
        )) continue;

        const sharedTeamIds = agentTeamIds.filter((id) => myTeamSet.has(id)).sort();
        const orgInfo = orgMap.get(a.orgId)!;
        const sec = readOrgSecuritySettings(orgInfo.settings);
        const evalRes = evaluateHandoffPolicy({
            callerAccountId: accountId,
            ownerAccountId: a.ownerAccountId,
            agentPaused: a.paused,
            agentEnabled: a.enabled,
            agentApprovalStatus: a.approvalStatus as any,
            orgFreezeExternalHandoffs: sec.freezeExternalHandoffs,
            callerScope: a.callerScope as any,
            allowedCallerIds: asStringArray(a.allowedCallerIds),
            acceptMode: a.acceptMode as any,
            trustedTeamIds: asStringArray(a.trustedTeamIds),
            sharedTeamIds: opts.teamId ? [opts.teamId] : sharedTeamIds.slice(0, 1),
            requestTeamId: opts.teamId ?? sharedTeamIds[0] ?? null,
        });
        if (!evalRes.allowed || a.paused || a.approvalStatus !== 'approved') continue;

        const routing = selectOrgAgentMachine({
            preferredMachineIds: asStringArray(a.machineIds),
            offlinePolicy: a.offlinePolicy as OrgAgentOfflinePolicy,
            onlineMachineIds: onlineMap.get(a.ownerAccountId) ?? new Set(),
        });

        const legacy = outdated.get(a.ownerAccountId);
        const upgradeRequired = routing.status !== 'queued' && legacy && selectOrgAgentMachine({
            preferredMachineIds: asStringArray(a.machineIds),
            offlinePolicy: a.offlinePolicy as OrgAgentOfflinePolicy,
            onlineMachineIds: legacy,
        }).status === 'queued';
        out.push({
            id: a.id,
            ...(upgradeRequired ? { upgradeRequired: true } : {}),
            orgId: a.orgId,
            orgSlug: orgInfo.slug,
            teamIds: sharedTeamIds,
            teamNames: a.teamMemberships.filter(tm => myTeamSet.has(tm.teamId)).map((tm) => tm.team.name),
            handle: a.handle,
            displayName: a.displayName,
            description: a.description,
            harness: a.harness as OrgAgentHarness,
            model: a.model,
            permissionTier: a.permissionTier as OrgAgentPermissionTier,
            capabilities: a.capabilities,
            online: routing.status === 'queued' && routing.machineId !== null,
            paused: a.paused,
            ownerAccountId: a.ownerAccountId,
            ownerDisplayName: names.get(a.ownerAccountId)?.displayName ?? a.ownerAccountId.slice(0, 8),
            requiresApprovalForMe: evalRes.allowed ? evalRes.requiresApproval : true,
        });
    }
    return out;
}

async function hydrateHandoffs(viewer: string, rows: Array<any>): Promise<OrgAgentHandoffView[]> {
    if (rows.length === 0) return [];
    const acctIds: string[] = [];
    for (const r of rows) {
        acctIds.push(r.fromAccountId, r.toOwnerAccountId);
    }
    const names = await lookupNames(acctIds);
    return rows.map((r) => ({
        id: r.id,
        orgId: r.orgId,
        teamId: r.teamId,
        teamName: r.team?.name ?? null,
        fromAccountId: r.fromAccountId,
        fromName: names.get(r.fromAccountId)?.displayName ?? r.fromAccountId.slice(0, 8),
        fromSessionId: viewer === r.fromAccountId ? r.fromSessionId : null,
        originActorId: r.originActorId,
        callerTier: r.callerTier as OrgAgentPermissionTier,
        effectiveTier: r.mode === 'ask' ? 'readonly' : r.effectiveTier as OrgAgentPermissionTier,
        toAgentId: r.toAgentId,
        toAgentHandle: r.toAgent?.handle ?? '',
        toAgentDisplayName: r.toAgent?.displayName ?? '',
        toAgentHarness: (r.toAgent?.harness as OrgAgentHarness) ?? 'claude',
        toOwnerAccountId: r.toOwnerAccountId,
        toOwnerName: names.get(r.toOwnerAccountId)?.displayName ?? r.toOwnerAccountId.slice(0, 8),
        mode: r.mode as OrgAgentHandoffView['mode'],
        status: r.status as OrgAgentHandoffView['status'],
        intent: r.intent,
        verifiedFacts: r.verifiedFacts,
        artifacts: Array.isArray(r.artifacts) ? r.artifacts : [],
        expectedOutput: r.expectedOutput,
        boundaries: r.boundaries,
        targetMachineId: viewer === r.toOwnerAccountId ? r.targetMachineId : null,
        resultSessionId: viewer === r.toOwnerAccountId ? r.resultSessionId : null,
        resultSummary: r.resultSummary,
        error: viewer === r.toOwnerAccountId || r.status === 'rejected' || r.error === 'empty_result' ? r.error : null,
        linkedRoomId: r.linkedRoomId,
        approvalDecidedBy: r.approvalDecidedBy,
        approvalDecidedAt: r.approvalDecidedAt ? r.approvalDecidedAt.getTime() : null,
        createdAt: r.createdAt.getTime(),
        updatedAt: r.updatedAt.getTime(),
    }));
}

export async function createOrgAgentHandoff(
    accountId: string,
    orgId: string,
    input: OrgAgentHandoffCreate,
): Promise<OrgAgentHandoffView> {
    await requireActiveOrgMember(accountId, orgId);
    const org = await db.organization.findUnique({ where: { id: orgId }, select: { id: true, slug: true, settings: true } });
    requireOrg(org, 'org_not_found', 404);

    if (input.fromSessionId) {
        const source = await db.session.findFirst({ where: { id: input.fromSessionId, accountId }, select: { id: true } });
        requireOrg(source, 'session_not_found', 404);
    }
    const handle = input.toHandle?.replace(/^@/, '').toLowerCase();
    const agent = input.toAgentId
        ? await db.orgAgent.findFirst({ where: { id: input.toAgentId, orgId }, include: { teamMemberships: { where: { approvalStatus: 'approved' } } } })
        : handle
            ? await db.orgAgent.findFirst({ where: { handle, orgId }, include: { teamMemberships: { where: { approvalStatus: 'approved' } } } })
            : null;
    requireOrg(agent, 'agent_not_found', 404);

    const myTeams = await db.orgTeamMember.findMany({ where: { orgId, accountId, status: 'active' }, select: { teamId: true } });
    const myTeamSet = new Set(myTeams.map((t) => t.teamId));
    if (input.teamId) requireOrg(myTeamSet.has(input.teamId), 'team_access_denied', 403);
    await requireActiveOrgMember(agent.ownerAccountId, orgId);
    const ownerTeams = await db.orgTeamMember.findMany({
        where: { orgId, accountId: agent.ownerAccountId, status: 'active', team: { archivedAt: null } },
        select: { teamId: true },
    });
    const activeTeams = new Set(ownerTeams.map(m => m.teamId));
    const sharedTeamIds = agent.teamMemberships.map(tm => tm.teamId).filter(id => myTeamSet.has(id) && activeTeams.has(id)).sort();

    if (input.teamId) requireOrg(sharedTeamIds.includes(input.teamId), 'team_agent_not_approved', 403);
    const requestTeamId = input.teamId === undefined ? sharedTeamIds[0] ?? null : input.teamId;
    const sec = readOrgSecuritySettings(org.settings);
    const policyDecision = evaluateHandoffPolicy({
        callerAccountId: accountId,
        ownerAccountId: agent.ownerAccountId,
        agentPaused: agent.paused,
        agentEnabled: agent.enabled,
        agentApprovalStatus: agent.approvalStatus as any,
        orgFreezeExternalHandoffs: sec.freezeExternalHandoffs,
        callerScope: agent.callerScope as any,
        allowedCallerIds: asStringArray(agent.allowedCallerIds),
        acceptMode: agent.acceptMode as any,
        trustedTeamIds: asStringArray(agent.trustedTeamIds),
        sharedTeamIds: requestTeamId ? [requestTeamId] : [],
        requestTeamId,
    });
    if (!policyDecision.allowed) {
        throw new OrgError(policyDecision.reason, 403);
    }

    const ceiling = accountId === agent.ownerAccountId ? agent.permissionTier as OrgAgentPermissionTier : 'owner_gated';
    const callerTier = attenuatePermissionTier(input.callerTier ?? ceiling, ceiling);
    const effectiveTier = attenuatePermissionTier((input.mode ?? 'ask') === 'ask' ? 'readonly' : callerTier, agent.permissionTier as OrgAgentPermissionTier);

    requireOrg(effectiveTier !== 'readonly' || !!orgReadOnlyMode(agent.harness), 'agent_readonly_unsupported', 400);
    const safeIntent = redactOrgSecrets(input.intent);
    const safeFacts = redactOrgSecrets(input.verifiedFacts ?? '');

    let targetMachineId: string | null = null;
    let initialStatus: OrgAgentHandoffView['status'] = policyDecision.requiresApproval ? 'pending_approval' : 'queued';
    if (!policyDecision.requiresApproval) {
        const onlineMap = await onlineMachinesByOwner([agent.ownerAccountId]);
        const routing = selectOrgAgentMachine({
            preferredMachineIds: asStringArray(agent.machineIds),
            offlinePolicy: agent.offlinePolicy as OrgAgentOfflinePolicy,
            onlineMachineIds: onlineMap.get(agent.ownerAccountId) ?? new Set(),
        });
        targetMachineId = routing.machineId;
    }

    const created = await db.orgAgentHandoff.create({
        data: {
            orgId,
            teamId: input.teamId === undefined && accountId === agent.ownerAccountId ? null : requestTeamId,
            fromAccountId: accountId,
            fromSessionId: input.fromSessionId ?? null,
            originActorId: input.originActorId ?? accountId,
            callerTier,
            effectiveTier,
            toAgentId: agent.id,
            toOwnerAccountId: agent.ownerAccountId,
            mode: input.mode ?? 'ask',
            status: initialStatus,
            intent: safeIntent.text,
            verifiedFacts: safeFacts.text,
            artifacts: (input.artifacts ?? []) as any,
            expectedOutput: input.expectedOutput ?? '',
            boundaries: input.boundaries ?? '',
            targetMachineId,
        },
        include: { toAgent: true, team: { select: { name: true } } },
    });

    await recordOrgAudit({
        orgId,
        teamId: created.teamId,
        actorAccountId: accountId,
        originActorId: created.originActorId,
        action: policyDecision.requiresApproval ? 'handoff.approval_requested' : 'handoff.dispatched',
        targetType: 'handoff',
        targetId: created.id,
        summary: `Handoff to @${agent.handle} (${initialStatus}, effectiveTier=${effectiveTier})`,
        metadata: {
            mode: created.mode,
            reason: policyDecision.reason,
            redactedSecrets: safeIntent.redactedCount + safeFacts.redactedCount,
        },
    });

    if (initialStatus === 'queued' && targetMachineId) {
        eventRouter.emitEphemeral({
            userId: agent.ownerAccountId,
            payload: {
                type: 'org-handoff-dispatch',
                handoffId: created.id,
                orgId,
                agentId: agent.id,
                machineId: targetMachineId,
                timestamp: Date.now(),
            },
            recipientFilter: { type: 'machine-scoped-only', machineId: targetMachineId },
        });
    } else if (initialStatus === 'pending_approval') {
        const orgSlug = org.slug;
        eventRouter.emitEphemeral({
            userId: agent.ownerAccountId,
            payload: {
                type: 'org-handoff-event',
                orgId,
                orgSlug,
                handoffId: created.id,
                agentHandle: agent.handle,
                status: 'pending_approval',
                timestamp: Date.now(),
            },
            recipientFilter: { type: 'user-scoped-only' },
        });
        pushHandoffUpdate(agent.ownerAccountId, orgSlug, created.id, agent.handle, 'pending_approval');
    }

    return (await hydrateHandoffs(accountId, [created]))[0];
}

export async function listOrgAgentHandoffs(
    accountId: string,
    orgId: string,
    opts: { role?: 'incoming' | 'outgoing' | 'all'; status?: string; handoffId?: string } = {},
): Promise<OrgAgentHandoffView[]> {
    await requireActiveOrgMember(accountId, orgId);
    const role = opts.role ?? 'all';
    const where: any = {
        orgId, ...(opts.handoffId ? { id: opts.handoffId } : {}), ...(opts.status ? { status: opts.status } : {}),
    };
    if (role === 'incoming') where.toOwnerAccountId = accountId;
    else if (role === 'outgoing') where.fromAccountId = accountId;
    else where.OR = [{ fromAccountId: accountId }, { toOwnerAccountId: accountId }];

    const rows = await db.orgAgentHandoff.findMany({
        where,
        include: { toAgent: true, team: { select: { name: true } } },
        orderBy: { createdAt: 'desc' },
        take: 100,
    });
    return hydrateHandoffs(accountId, rows);
}

// Device payloads can appear on a lock screen. Keep private text and session IDs in the authenticated view.
function pushHandoffUpdate(userId: string, orgSlug: string, handoffId: string, handle: string, status: string) {
    const labels = new Map([
        ['pending_approval', 'Approval needed'], ['awaiting_input', 'Your input is needed'],
        ['completed', 'Reply ready'], ['failed', 'Request failed'],
        ['rejected', 'Request declined'], ['cancelled', 'Request cancelled'],
    ]);
    const label = labels.get(status);
    if (!label) return;
    void dispatchDeviceEventPush({
        userId, title: '@' + handle + ' · ' + label,
        body: 'Open the request to review it.',
        data: { kind: 'org_handoff', orgSlug, handoffId,
            url: '/org/' + encodeURIComponent(orgSlug) + '?tab=todos&handoffId=' + encodeURIComponent(handoffId) },
    }).catch(() => {});
}

export function notifyHandoffStatus(h: {
    id: string; orgId: string; fromAccountId: string; toOwnerAccountId: string;
    fromSessionId: string | null; toAgent: { handle: string }; org: { slug: string };
}, status: string, recipients?: Set<string>) {
    for (const userId of new Set([h.fromAccountId, h.toOwnerAccountId])) {
        if (recipients && !recipients.has(userId)) continue;
        const notify = status === 'pending_approval' ? userId === h.toOwnerAccountId
            : userId === h.fromAccountId && (status === 'rejected' || status === 'cancelled');
        // Pending room mentions already send a localized push in roomStore.
        if (notify && status !== 'pending_approval') pushHandoffUpdate(userId, h.org.slug, h.id, h.toAgent.handle, status);
        eventRouter.emitEphemeral({
            userId, payload: {
                type: 'org-handoff-event', handoffId: h.id, orgId: h.orgId,
                agentHandle: h.toAgent.handle, status, timestamp: Date.now(), orgSlug: h.org.slug,
                notify,
                fromSessionId: userId === h.fromAccountId ? h.fromSessionId : null,
            },
            recipientFilter: { type: 'user-scoped-only' },
        });
    }
}

export async function decideOrgAgentHandoffApproval(
    accountId: string,
    orgId: string,
    handoffId: string,
    input: OrgAgentHandoffApproval,
): Promise<OrgAgentHandoffView> {
    await requireActiveOrgMember(accountId, orgId);
    const handoff = await db.orgAgentHandoff.findFirst({
        where: { id: handoffId, orgId },
        include: { org: { select: { slug: true } }, toAgent: true, team: { select: { name: true } } },
    });
    requireOrg(handoff, 'handoff_not_found', 404);
    requireOrg(handoff.toOwnerAccountId === accountId, 'forbidden', 403);
    requireOrg(handoff.status === 'pending_approval', 'handoff_not_pending', 409);

    const claimDecision = async (tx: Tx) => {
        const claimed = await tx.orgAgentHandoff.updateMany({
            where: { id: handoff.id, orgId, toOwnerAccountId: accountId, status: 'pending_approval', approvalDecidedAt: null },
            data: { approvalDecidedBy: accountId, approvalDecidedAt: new Date() },
        });
        requireOrg(claimed.count === 1, 'handoff_not_pending', 409);
    };

    if (input.decision === 'reject') {
        const updated = await inTx(async (tx) => {
            await claimDecision(tx);
            if (handoff.roomMessageId) await (await import('./roomStore')).roomAnswer(tx, handoff, null, '的主人已拒绝本次提问。');
            return tx.orgAgentHandoff.update({
                where: { id: handoff.id },
                data: {
                    status: 'rejected',
                    error: input.note ?? 'Rejected by agent owner',
                    approvalDecidedBy: accountId,
                    approvalDecidedAt: new Date(),
                },
                include: { toAgent: true, team: { select: { name: true } } },
            });
        });
        await recordOrgAudit({
            orgId,
            teamId: handoff.teamId,
            actorAccountId: accountId,
            originActorId: handoff.originActorId,
            action: 'handoff.rejected',
            targetType: 'handoff',
            targetId: handoff.id,
            summary: `Rejected handoff to @${handoff.toAgent.handle}`,
        });
        notifyHandoffStatus(handoff, updated.status);
        return (await hydrateHandoffs(accountId, [updated]))[0];
    }

    const onlineMap = await onlineMachinesByOwner([handoff.toOwnerAccountId]);
    const routing = selectOrgAgentMachine({
        preferredMachineIds: asStringArray(handoff.toAgent.machineIds),
        offlinePolicy: handoff.toAgent.offlinePolicy as OrgAgentOfflinePolicy,
        onlineMachineIds: onlineMap.get(handoff.toOwnerAccountId) ?? new Set(),
    });

    const updated = await inTx(async (tx) => {
        await claimDecision(tx);
        requireOrg(await mayRun(tx, { ...handoff, approvalDecidedAt: new Date() }), 'handoff_policy_changed', 409);
        if (handoff.roomMessageId) await (await import('./roomStore')).roomAnswer(tx, handoff, null, '已获批准，等待执行机接单。');
        if (input.decision === 'trust_team') {
            requireOrg(handoff.teamId, 'team_not_found', 404);
            const agent = await tx.orgAgent.findFirst({ where: { id: handoff.toAgentId, orgId, ownerAccountId: accountId } });
            requireOrg(agent, 'agent_not_found', 404);
            const trusted = asStringArray(agent.trustedTeamIds);
            if (!trusted.includes(handoff.teamId)) {
                await tx.orgAgent.update({ where: { id: agent.id }, data: { trustedTeamIds: [...trusted, handoff.teamId] } });
            }
        }
        return tx.orgAgentHandoff.update({
            where: { id: handoff.id },
            data: {
                status: 'queued',
                targetMachineId: routing.machineId,
                approvalDecidedBy: accountId,
                approvalDecidedAt: new Date(),
            },
            include: { toAgent: true, team: { select: { name: true } } },
        });
    });

    await recordOrgAudit({
        orgId,
        teamId: handoff.teamId,
        actorAccountId: accountId,
        originActorId: handoff.originActorId,
        action: input.decision === 'trust_team' ? 'handoff.approved_trust_team' : 'handoff.approved_once',
        targetType: 'handoff',
        targetId: handoff.id,
        summary: `Approved handoff to @${handoff.toAgent.handle} (${input.decision})`,
    });

    notifyHandoffStatus(handoff, updated.status);
    if (routing.machineId) {
        eventRouter.emitEphemeral({
            userId: handoff.toOwnerAccountId,
            payload: {
                type: 'org-handoff-dispatch',
                handoffId: handoff.id,
                orgId,
                agentId: handoff.toAgentId,
                machineId: routing.machineId,
                timestamp: Date.now(),
            },
            recipientFilter: { type: 'machine-scoped-only', machineId: routing.machineId },
        });
    }

    return (await hydrateHandoffs(accountId, [updated]))[0];
}

export async function claimOrgAgentHandoffs(accountId: string, machineId: string, workerVersion = 1): Promise<OrgDaemonHandoffPayload[]> {
    if (workerVersion < ORG_POLICY_WORKER_VERSION) return [];
    const [preflight] = await db.$queryRaw<Array<{ has_work: boolean }>>`
        SELECT EXISTS (
            SELECT 1 FROM "OrgAgentHandoff"
            WHERE "toOwnerAccountId" = ${accountId}
              AND ("status" = 'queued' OR ("status" IN ('claimed', 'running', 'awaiting_input')
                AND "updatedAt" < CURRENT_TIMESTAMP - INTERVAL '35 minutes'))
        ) AS has_work`;
    if (!preflight?.has_work) return [];

    const machine = await db.machine.findFirst({ where: { id: machineId, accountId }, select: { id: true } });
    requireOrg(machine, 'machine_not_found', 404);

    const claimed = await inTx(async (tx) => {
        await releaseAbandonedClaims(tx, accountId);
        const page = (cursor?: string) => tx.orgAgentHandoff.findMany({
            where: {
                toOwnerAccountId: accountId, status: 'queued',
                OR: [
                    { targetMachineId: machineId }, { targetMachineId: null },
                    { toAgent: { machineIds: { array_contains: [machineId] } } },
                ],
            },
            include: {
                toAgent: true,
                org: { select: { slug: true, settings: true } },
                team: { select: { name: true } },
            },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take: 25,
            ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        });
        const accepted: Awaited<ReturnType<typeof page>> = [];
        let cursor: string | undefined;
        do {
            const candidates = await page(cursor);
            for (const h of candidates) {
                if (accepted.length === 5) return accepted;
                const preferred = asStringArray(h.toAgent.machineIds);
                const eligible = h.targetMachineId === machineId || (!h.targetMachineId && preferred.length === 0)
                    || (h.toAgent.offlinePolicy !== 'queue' && preferred.includes(machineId));
                if (!eligible) continue;
                const agent = h.toAgent;
                if (!(await mayRun(tx, h)) || (preferred.length && !preferred.includes(machineId))) {
                    await cancelHandoff(tx, h);
                    continue;
                }
                const effectiveTier = h.mode === 'ask' ? 'readonly' : attenuatePermissionTier(h.effectiveTier as OrgAgentPermissionTier, agent.permissionTier as OrgAgentPermissionTier);
                if (!await canClaimWork(tx, agent, machineId, effectiveTier !== 'readonly')) continue;
                const res = await tx.orgAgentHandoff.updateMany({
                    where: { id: h.id, status: 'queued' },
                    data: {
                        status: 'running', targetMachineId: machineId,
                        effectiveTier,
                    },
                });
                if (res.count === 1) {
                    if (h.roomMessageId) await (await import('./roomStore')).roomAnswer(tx, h, null, '已接单。');
                    accepted.push({ ...h, effectiveTier });
                    afterTx(tx, () => notifyHandoffStatus(h, 'running'));
                }
            }
            cursor = candidates.length === 25 ? candidates[candidates.length - 1].id : undefined;
        } while (cursor);
        return accepted;
    });

    if (claimed.length === 0) return [];
    const names = await lookupNames(claimed.map((c) => c.fromAccountId));

    return claimed.map((h) => ({
        handoffId: h.id,
        orgId: h.orgId,
        orgSlug: h.org.slug,
        teamId: h.teamId,
        teamName: h.team?.name ?? null,
        fromAccountId: h.fromAccountId,
        fromName: names.get(h.fromAccountId)?.displayName ?? h.fromAccountId.slice(0, 8),
        originActorId: h.originActorId,
        fromSessionId: h.fromSessionId,
        toAgentId: h.toAgentId,
        agentHandle: h.toAgent.handle,
        agentDisplayName: h.toAgent.displayName,
        harness: h.toAgent.harness as OrgAgentHarness,
        model: h.toAgent.model,
        directory: h.toAgent.directory,
        allowedDirectories: asStringArray(h.toAgent.allowedDirectories),
        allowedTools: asStringArray(h.toAgent.allowedTools),
        worktreePolicy: (h.toAgent.worktreePolicy as OrgAgentWorktreePolicy) ?? 'auto',
        effectiveTier: h.effectiveTier as OrgAgentPermissionTier,
        systemInstructions: h.toAgent.systemInstructions,
        mode: h.mode as OrgDaemonHandoffPayload['mode'],
        intent: h.intent,
        verifiedFacts: h.verifiedFacts,
        artifacts: Array.isArray(h.artifacts) ? (h.artifacts as any) : [],
        expectedOutput: h.expectedOutput,
        boundaries: h.boundaries,
        delegated: h.fromAccountId !== h.toOwnerAccountId || h.mode === 'ask',
    }));
}

export async function completeOrgAgentHandoff(
    accountId: string,
    handoffId: string,
    input: OrgAgentHandoffComplete,
): Promise<OrgAgentHandoffView> {
    const handoff = await db.orgAgentHandoff.findUnique({
        where: { id: handoffId },
        include: { org: { select: { slug: true } }, toAgent: true, team: { select: { name: true } } },
    });
    requireOrg(handoff, 'handoff_not_found', 404);
    requireOrg(handoff.toOwnerAccountId === accountId, 'forbidden', 403);
    await requireActiveOrgMember(accountId, handoff.orgId);
    const active = ['running', 'awaiting_input'];
    if (['completed', 'failed', 'cancelled', 'rejected'].includes(handoff.status)) {
        return (await hydrateHandoffs(accountId, [handoff]))[0];
    }
    requireOrg(active.includes(handoff.status), 'handoff_not_running', 409);
    const summary = input.resultSummary?.trim();
    const empty = input.status === 'completed' && (!summary || /^\[?\s*NO_REPLY\s*\]?$/i.test(summary));
    const status = empty ? 'failed' : input.status;
    const redacted = status === 'completed' && summary ? redactOrgSecrets(summary) : null;
    const error = empty ? 'empty_result' : input.error ? redactOrgSecrets(input.error).text : null;
    const sessionId = handoff.fromSessionId;
    const terminal = !active.includes(status);
    const source = sessionId && terminal ? await db.session.findFirst({
        where: { id: sessionId, accountId: handoff.fromAccountId },
        select: { id: true, accountId: true, dataEncryptionKey: true },
    }) : null;
    const key = source ? await openSessionDataKey(source) : null;
    const transition = await inTx(async (tx) => {
        if (!await mayRun(tx, handoff)) {
            await cancelHandoff(tx, handoff);
            return null;
        }
        const previous = await tx.orgAgentHandoff.findUnique({ where: { id: handoff.id }, select: { status: true } });
        if (!previous || !active.includes(previous.status)) return null;
        const changed = await tx.orgAgentHandoff.updateMany({
            where: { id: handoff.id, status: previous.status },
            data: {
                status, error, resultSummary: redacted?.text ?? null,
                ...(input.resultSessionId ? { resultSessionId: input.resultSessionId } : {}),
            },
        });
        if (!changed.count) return null;
        if (terminal && handoff.roomMessageId) await (await import('./roomStore')).roomAnswer(tx, handoff, redacted?.text,
            status === 'cancelled' ? '已取消。' : '执行失败，请在待办中查看。');
        if (key && source && sessionId) {
            // Existing shared sessions have a wider audience than this two-party handoff.
            const shared = await tx.sessionGrant.findFirst({ where: { sessionId, status: { not: 'revoked' } } })
                || await tx.projectMember.findFirst({ where: { sessionId, project: { grants: { some: { revokedAt: null } } } } })
                || await tx.orgSessionShare.findFirst({ where: { sessionId, revokedAt: null } })
                || await tx.sessionShareLink.findFirst({ where: { sessionId, scope: 'live', revokedAt: null } })
                || await tx.orgRoomParticipant.findFirst({ where: { boundSessionId: sessionId } })
                || await tx.orgRoomMessage.findFirst({ where: { linkedSessionId: sessionId } });
            const localId = 'org-handoff-result-' + handoff.id;
            const text = shared ? 'Bot 交接有新结果，请在组织待办中查看。'
                : '@' + handoff.toAgent.handle + ' · ' + (redacted?.text ?? (status === 'cancelled' ? '交接已取消' :
                    empty ? '交接失败，未返回内容' : '交接失败，请在组织待办中查看。'));
            const content = Buffer.from(encryptWithDataKey({
                role: 'session', content: { id: localId, time: Date.now(), role: 'agent', ev: { t: 'service', text } },
            }, key)).toString('base64');
            const stored = await storeSessionMessagesInTx(tx, {
                accountId: source.accountId, sessionId, messages: [{ localId, content }], senderAuth: 'machine',
            });
            for (const { updateSeq, ...row } of stored.createdMessages) {
                const payload = buildNewMessageUpdate(row, sessionId, updateSeq, randomKeyNaked(12));
                afterTx(tx, () => eventRouter.emitUpdate({
                    userId: source.accountId, payload, recipientFilter: { type: 'all-interested-in-session', sessionId },
                }));
            }
        }
        const row = await tx.orgAgentHandoff.findUniqueOrThrow({
            where: { id: handoff.id }, include: { toAgent: true, team: { select: { name: true } } },
        });
        return { row, changed: previous.status !== status };
    });
    const updated = transition?.row;
    if (!transition || !updated) {
        const current = await db.orgAgentHandoff.findUniqueOrThrow({
            where: { id: handoff.id }, include: { toAgent: true, team: { select: { name: true } } },
        });
        return (await hydrateHandoffs(accountId, [current]))[0];
    }
    if (redacted && redacted.redactedCount > 0) {
        await recordOrgAudit({
            orgId: handoff.orgId,
            teamId: handoff.teamId,
            actorAccountId: accountId,
            originActorId: handoff.originActorId,
            action: 'secret.redacted',
            targetType: 'handoff',
            targetId: handoff.id,
            summary: `Redacted ${redacted.redactedCount} secret(s) from handoff reply`,
            metadata: { kinds: redacted.kinds },
        });
    }

    for (const targetUid of new Set([handoff.fromAccountId, handoff.toOwnerAccountId])) {
        const payload = {
            type: 'org-handoff-event' as const,
            orgId: handoff.orgId, orgSlug: handoff.org.slug,
            handoffId: handoff.id,
            notify: terminal ? targetUid === handoff.fromAccountId
                : transition.changed && status === 'awaiting_input' && targetUid === handoff.toOwnerAccountId,
            status,
            fromSessionId: targetUid === handoff.fromAccountId ? handoff.fromSessionId : null,
            resultSessionId: targetUid === handoff.toOwnerAccountId ? updated.resultSessionId : null,
            resultSummary: updated.resultSummary,
            agentHandle: handoff.toAgent.handle,
            timestamp: Date.now(),
        };
        if (payload.notify) {
            pushHandoffUpdate(targetUid, handoff.org.slug, handoff.id, handoff.toAgent.handle, status);
        }
        // B-1046: `all-interested-in-session` already includes `user:${targetUid}:user-scoped`,
        // so emitting a second `user-scoped-only` frame caused duplicate deliveries.
        eventRouter.emitEphemeral({
            userId: targetUid,
            payload,
            recipientFilter: handoff.fromSessionId && targetUid === handoff.fromAccountId
                ? { type: 'all-interested-in-session', sessionId: handoff.fromSessionId }
                : { type: 'user-scoped-only' },
        });
    }

    return (await hydrateHandoffs(accountId, [updated]))[0];
}

export async function escalateHandoffToRoom(
    accountId: string,
    orgId: string,
    handoffId: string,
    includeSummary = false,
): Promise<{ roomId: string; handoff: OrgAgentHandoffView }> {
    await requireActiveOrgMember(accountId, orgId);
    const handoff = await db.orgAgentHandoff.findFirst({
        where: { id: handoffId, orgId },
        include: { toAgent: true, team: { select: { name: true } } },
    });
    requireOrg(handoff, 'handoff_not_found', 404);
    requireOrg(handoff.fromAccountId === accountId || handoff.toOwnerAccountId === accountId, 'forbidden', 403);
    if (handoff.linkedRoomId) {
        return { roomId: handoff.linkedRoomId, handoff: (await hydrateHandoffs(accountId, [handoff]))[0] };
    }

    const memberIds = [...new Set([handoff.fromAccountId, handoff.toOwnerAccountId, accountId])];
    const slug = `handoff-${handoff.toAgent.handle}-${randomBytes(3).toString('hex')}`;
    const roomName = 'Handoff · @' + handoff.toAgent.handle;

    const room = await inTx(async (tx) => {
        const active = await tx.organizationMember.count({ where: { orgId, accountId: { in: memberIds }, status: 'active' } });
        requireOrg(active === memberIds.length, 'org_access_denied', 403);
        if (handoff.teamId) requireOrg(await tx.orgTeamMember.count({
            where: { teamId: handoff.teamId, accountId: { in: memberIds }, status: 'active' },
        }) === memberIds.length, 'team_access_denied', 403);
        const previous = await tx.orgAgentHandoff.findUniqueOrThrow({ where: { id: handoff.id } });
        if (previous.linkedRoomId) return { id: previous.linkedRoomId, name: roomName };
        const created = await tx.orgRoom.create({
            data: {
                orgId,
                teamId: handoff.teamId,
                slug,
                name: roomName,
                description: `Escalated from direct handoff to @${handoff.toAgent.handle}`,
                visibility: 'private',
                kind: 'handoff',
                linkedHandoffId: handoff.id,
                createdByAccountId: accountId,
            },
        });
        for (const uid of memberIds) {
            await tx.orgRoomParticipant.create({
                data: { roomId: created.id, kind: 'human', accountId: uid, addedByAccountId: accountId },
            });
        }
        await tx.orgRoomParticipant.create({
            data: {
                roomId: created.id,
                kind: 'agent',
                agentId: handoff.toAgentId,
                // A private handoff session never becomes the room's shared session.
                addedByAccountId: accountId,
            },
        });
        const seedLines = [
            '与 @' + handoff.toAgent.handle + ' 的私密协作群已创建。',
            ...(includeSummary && handoff.resultSummary ? [handoff.resultSummary] : []),
        ];
        await tx.orgRoomMessage.create({
            data: {
                roomId: created.id,
                seq: 1,
                senderKind: 'system',
                body: seedLines.join('\n\n'),
                mentions: [],
            },
        });
        await tx.orgRoom.update({ where: { id: created.id }, data: { lastMessageSeq: 1 } });
        await tx.orgAgentHandoff.update({ where: { id: handoff.id }, data: { linkedRoomId: created.id, mode: 'room' } });
        return created;
    });

    await recordOrgAudit({
        orgId,
        teamId: handoff.teamId,
        actorAccountId: accountId,
        action: 'handoff.escalated_to_room',
        targetType: 'room',
        targetId: room.id,
        summary: `Escalated handoff ${handoff.id} into collaboration room "${room.name}"`,
    });

    const fresh = await db.orgAgentHandoff.findUnique({
        where: { id: handoff.id },
        include: { toAgent: true, team: { select: { name: true } } },
    });
    return { roomId: room.id, handoff: (await hydrateHandoffs(accountId, [fresh!]))[0] };
}
