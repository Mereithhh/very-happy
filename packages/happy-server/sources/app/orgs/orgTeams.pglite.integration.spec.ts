import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import type * as OrgStore from './orgStore';
import type * as RoomStore from './roomStore';
import type * as TeamStore from './teamStore';
import type * as ContextStore from '@/app/context/contextStore';

vi.mock('@/utils/log', () => ({ log: () => undefined, warn: () => undefined }));
vi.mock('@/app/audit/producer', () => ({ businessAuditEnabled: () => false, publishAudit: () => undefined }));
const { emitUpdate, emitEphemeral, emitToRooms } = vi.hoisted(() => ({
    emitUpdate: vi.fn(),
    emitEphemeral: vi.fn(),
    emitToRooms: vi.fn(),
}));
vi.mock('@/app/events/eventRouter', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/app/events/eventRouter')>();
    return { ...actual, eventRouter: { emitUpdate, emitEphemeral, emitToRooms, setSessionFanout: vi.fn() } };
});
vi.mock('@/app/push/pushDispatch', () => ({
    dispatchDeviceEventPush: vi.fn(async () => undefined),
}));

describe('B-1041 org teams, issues closed loop, cross-session handoffs, privacy context & security (pglite)', () => {
    const root = mkdtempSync(join(tmpdir(), 'vh-org-teams-'));
    let db: PrismaClient;
    let orgStore: typeof OrgStore;
    let roomStore: typeof RoomStore;
    let teamStore: typeof TeamStore;
    let contextStore: typeof ContextStore;

    let alice: { id: string };
    let bob: { id: string };
    let carol: { id: string };
    let orgId: string;
    let infraTeamId: string;
    let prodTeamId: string;
    let infraBotId: string;
    let feBotId: string;

    async function createAccount(username: string, email: string) {
        const account = await db.account.create({
            data: { publicKey: randomBytes(16).toString('hex'), username, firstName: username },
        });
        await db.accountIdentity.create({
            data: { accountId: account.id, provider: 'email', providerSubject: email.toLowerCase(), email: email.toLowerCase() },
        });
        return { id: account.id };
    }

    beforeAll(async () => {
        process.env.DB_PROVIDER = 'pglite';
        process.env.PGLITE_DIR = join(root, 'db');
        process.env.HANDY_MASTER_SECRET = 'org-teams-integration-test-only';
        process.env.VH_ORG_CREATION_MODE = 'all';
        const { runMigrations } = await import('../../standalone');
        await runMigrations({ pgliteDir: process.env.PGLITE_DIR, migrationsDir: join(process.cwd(), 'prisma/migrations') });
        await (await import('@/modules/encrypt')).initEncrypt();
        ({ db } = await import('@/storage/db'));
        orgStore = await import('./orgStore');
        roomStore = await import('./roomStore');
        teamStore = await import('./teamStore');
        contextStore = await import('@/app/context/contextStore');

        alice = await createAccount('alice', 'alice@acme.com');
        bob = await createAccount('bob', 'bob@acme.com');
        carol = await createAccount('carol', 'carol@acme.com');

        await db.machine.create({ data: { id: 'mach-alice', accountId: alice.id, metadata: 'enc', active: true } });
        await db.machine.create({ data: { id: 'mach-bob', accountId: bob.id, metadata: 'enc', active: true } });

        const org = await orgStore.createOrg(alice.id, { slug: 'acme-teams', name: 'Acme Teams', domains: ['acme.com'] });
        orgId = org.id;
        await orgStore.joinOrgBySlug(bob.id, 'acme-teams', {});
        await orgStore.joinOrgBySlug(carol.id, 'acme-teams', {});
    }, 60_000);

    beforeEach(() => {
        emitUpdate.mockClear();
        emitEphemeral.mockClear();
    });

    afterAll(() => {
        rmSync(root, { recursive: true, force: true });
    });

    it('creates two-level Teams, manages Team Context, and configures Bot persona + privacy isolation', async () => {
        const infra = await teamStore.createOrgTeam(alice.id, orgId, {
            slug: 'infra',
            name: 'Infra',
            keyPrefix: 'INF',
            memberAccountIds: [bob.id],
            settings: { autoClaimIssues: false, autoCreateIssueRoom: true, requireIssueReview: true },
        });
        infraTeamId = infra.id;
        expect(infra.keyPrefix).toBe('INF');
        expect(infra.settings.autoClaimIssues).toBe(false);
        expect(infra.memberCount).toBe(2);

        const prod = await teamStore.createOrgTeam(carol.id, orgId, {
            slug: 'product',
            name: 'Product',
            keyPrefix: 'PRD',
        });
        prodTeamId = prod.id;

        // Write Org, Team, and Personal context docs
        await contextStore.putContextDoc(alice.id, 'org', orgId, 'index', { content: 'Company rule: always test.' });
        await contextStore.putContextDoc(alice.id, 'team', infraTeamId, 'index', { content: 'Infra rule: use blue-green.' });
        await contextStore.putContextDoc(alice.id, 'personal', alice.id, 'index', { content: 'SECRET_PERSONAL_DIARY_NOTE' });
        await contextStore.putContextDoc(alice.id, 'personal', alice.id, 'infra-runbook', { content: 'Shared runbook v1' });

        // Create bot with explicit persona & mountedContextSlugs (only infra-runbook, NOT personal index!)
        const infraBot = await roomStore.createOrgAgent(alice.id, orgId, {
            handle: 'infra-bot',
            displayName: 'Infra Bot',
            harness: 'claude',
            model: 'claude-opus-5-5',
            machineIds: ['mach-alice'],
            permissionTier: 'autonomous',
            systemInstructions: 'You are the Infra SRE specialist. Never modify prod without approval.',
            mountedContextSlugs: [{ scope: 'personal', scopeId: alice.id, slug: 'infra-runbook' }],
            allowedDirectories: ['/srv/infra'],
            callerScope: 'org_members',
            acceptMode: 'owner_approve_first',
            capabilities: ['k8s', 'aws'],
            policyConfigured: true,
            teamIds: [infraTeamId],
        });
        infraBotId = infraBot.id;
        expect(infraBot.systemInstructions).toContain('Infra SRE specialist');
        expect(infraBot.teamIds).toContain(infraTeamId);

        const feBot = await roomStore.createOrgAgent(bob.id, orgId, {
            handle: 'fe-bot',
            displayName: 'FE Bot',
            harness: 'codex',
            machineIds: ['mach-bob'],
            permissionTier: 'owner_gated',
            callerScope: 'team_members',
            acceptMode: 'team_auto_cross_approve',
            capabilities: ['react', 'css'],
            teamIds: [infraTeamId],
        });
        feBotId = feBot.id;

        // Non-delegated effective context includes Personal index + Org + Team
        const personalCtx = await contextStore.getEffectiveContext(alice.id, { orgId, teamId: infraTeamId });
        expect(personalCtx.personal.indexContent).toContain('SECRET_PERSONAL_DIARY_NOTE');
        expect(personalCtx.teams?.[0]?.indexContent).toContain('blue-green');

        // Delegated effective context MUST STRIP Personal index and ONLY include mounted docs + agent persona!
        const delegatedCtx = await contextStore.getEffectiveContext(alice.id, {
            orgId,
            teamId: infraTeamId,
            agentId: infraBotId,
            delegated: true,
        });
        expect(delegatedCtx.personal.indexContent).toBe('');
        expect(delegatedCtx.personal.subDocs).toEqual([]);
        expect(delegatedCtx.agent?.systemInstructions).toContain('Infra SRE specialist');
        expect(delegatedCtx.agent?.mountedDocs.map((d) => d.slug)).toEqual(['infra-runbook']);
    });

    it('supports Team Projects, per-machine local path mappings, and Personal -> Team promote', async () => {
        const teamProj = await teamStore.createOrgProject(alice.id, orgId, {
            name: 'Cluster Control',
            goal: 'Zero-downtime deploy',
            teamId: infraTeamId,
            visibility: 'team',
        });
        await teamStore.upsertProjectLocalMapping(alice.id, orgId, teamProj.id, {
            machineId: 'mach-alice',
            localPath: '/home/alice/code/cluster-control',
        });
        await teamStore.upsertProjectLocalMapping(bob.id, orgId, teamProj.id, {
            machineId: 'mach-bob',
            localPath: '/Users/bob/src/cluster-control',
        });
        const aliceView = await teamStore.listOrgProjectsDetailed(alice.id, orgId, infraTeamId);
        const bobView = await teamStore.listOrgProjectsDetailed(bob.id, orgId, infraTeamId);
        expect(aliceView[0].myLocalMappings[0].localPath).toBe('/home/alice/code/cluster-control');
        expect(bobView[0].myLocalMappings[0].localPath).toBe('/Users/bob/src/cluster-control');
    });

    it('runs full Team Issue closed loop: propose/approve claim, CAS auto-claim toggle, auto War Room, human review & msg->issue', async () => {
        // 1. Default autoClaimIssues=false -> Bot proposes claim -> human approves -> auto War Room created!
        const issue1 = await teamStore.createOrgTeamIssue(bob.id, orgId, infraTeamId, {
            title: 'Fix EKS pod OOM',
            description: 'Memory spikes on worker pods.',
            priority: 'high',
            labels: ['k8s'],
        });
        expect(issue1.issueKey).toBe('INF-1');
        expect(issue1.linkedRoomId).toBeNull();

        const propose = await teamStore.claimOrgTeamIssue(alice.id, orgId, issue1.id, {
            agentId: infraBotId,
            note: 'I can inspect cluster limits and draft a PR.',
        });
        expect(propose.mode).toBe('pending_approval');
        expect(propose.issue.claimStatus).toBe('pending_approval');

        const approved = await teamStore.decideOrgTeamIssueClaim(bob.id, orgId, issue1.id, 'approve');
        expect(approved.status).toBe('claimed');
        expect(approved.executionOwnerId).toBe(alice.id);
        await teamStore.decideIssueExecution(alice.id, orgId, issue1.id, approved.executionRequestId!, 'approve');
        const [job] = await roomStore.claimOrgRoomDispatches(alice.id, 'mach-alice', 4);
        await roomStore.completeOrgRoomDispatch(alice.id, job.dispatchId, { replyBody: 'Memory limit fixed.' });
        expect(approved.assigneeAgentId).toBe(infraBotId);
        expect(approved.linkedRoomId).toBeTruthy();

        // Human review -> done + archive war room
        const reviewed = await teamStore.updateOrgTeamIssue(alice.id, orgId, issue1.id, {
            status: 'in_review',
            deliverySummary: 'Raised memory limit to 2Gi in PR #88',
        });
        await expect(teamStore.reviewOrgTeamIssue(bob.id, orgId, issue1.id, {
            decision: 'approve', archiveRoom: true, expectedRoomId: 'another-room',
        })).rejects.toMatchObject({ code: 'issue_review_changed' });
        const done = await teamStore.reviewOrgTeamIssue(bob.id, orgId, issue1.id, {
            decision: 'approve',
            archiveRoom: true, expectedRoomId: approved.linkedRoomId!, expectedUpdatedAt: reviewed.updatedAt,
        });
        await expect(teamStore.reviewOrgTeamIssue(bob.id, orgId, issue1.id, {
            decision: 'request_changes', expectedUpdatedAt: reviewed.updatedAt,
        })).rejects.toMatchObject({ code: 'issue_review_changed' });
        expect(done.status).toBe('done');
        const warRoom = await db.orgRoom.findUnique({ where: { id: approved.linkedRoomId! } });
        expect(warRoom?.archivedAt).not.toBeNull();

        // 2. Toggle autoClaimIssues=true -> atomic CAS claim!
        await teamStore.updateOrgTeam(alice.id, orgId, infraTeamId, { settings: { autoClaimIssues: true } });
        const issue2 = await teamStore.createOrgTeamIssue(bob.id, orgId, infraTeamId, {
            title: 'Rotate staging cert',
        });
        const autoClaim = await teamStore.claimOrgTeamIssue(alice.id, orgId, issue2.id, { agentId: infraBotId });
        expect(autoClaim.mode).toBe('auto_claimed');
        expect(autoClaim.issue.status).toBe('claimed');
        expect(autoClaim.issue.linkedRoomId).toBeTruthy();

        // Second bot trying to claim same issue must fail with 409
        await expect(teamStore.claimOrgTeamIssue(bob.id, orgId, issue2.id, { agentId: feBotId })).rejects.toMatchObject({
            code: 'issue_already_claimed',
        });

        // 3. Convert Org Room message to Team Issue
        const room = await roomStore.createOrgRoom(alice.id, orgId, { name: 'infra-ops', teamId: infraTeamId });
        const posted = await roomStore.postOrgRoomMessage(bob.id, room.id, { body: 'Alert: disk usage at 92% on node-3' });
        const fromMsg = await teamStore.convertRoomMessageToIssue(alice.id, room.id, posted.message.id);
        expect(fromMsg.sourceRoomId).toBe(room.id);
        expect(fromMsg.sourceMessageId).toBe(posted.message.id);
        expect(fromMsg.title).toContain('disk usage');
        const next = await roomStore.postOrgRoomMessage(bob.id, room.id, { body: 'Newer message' });
        const last = await roomStore.getOrgRoomDetail(bob.id, room.id, 1);
        expect(last.messages.map(m => m.id)).toEqual([next.message.id]);
        expect(last.issueLinks).toEqual([]);
        const anchor = await roomStore.getOrgRoomDetail(bob.id, room.id, 1, undefined, posted.message.id);
        expect(anchor.messages.map(m => m.id)).toEqual([posted.message.id]);
        expect(anchor.issueLinks).toEqual([{
            id: fromMsg.id, sourceMessageId: posted.message.id, teamId: infraTeamId, issueKey: fromMsg.issueKey,
        }]);
        await expect(roomStore.getOrgRoomDetail(carol.id, room.id, 1, undefined, posted.message.id))
            .rejects.toMatchObject({ status: 403 });
        const general = await roomStore.createOrgRoom(alice.id, orgId, { name: 'public-updates', visibility: 'org' });
        await expect(roomStore.getOrgRoomDetail(alice.id, general.id, 1, undefined, posted.message.id))
            .rejects.toMatchObject({ status: 404 });
        const update = await roomStore.postOrgRoomMessage(alice.id, general.id, { body: 'Follow up with Infra' });
        await teamStore.convertRoomMessageToIssue(alice.id, general.id, update.message.id, { teamId: infraTeamId });
        expect((await roomStore.getOrgRoomDetail(alice.id, general.id)).issueLinks).toHaveLength(1);
        expect((await roomStore.getOrgRoomDetail(carol.id, general.id)).issueLinks).toEqual([]);
    });

    it('runs cross-session direct Bot Handoff with approval wizard/trust_team, privilege attenuation, secret redaction, room escalation & Kill Switch', async () => {
        const discovered = await teamStore.discoverOrgAgents(bob.id, { orgId });
        expect(discovered.some((a) => a.handle === 'infra-bot' && a.requiresApprovalForMe)).toBe(true);

        // Bob (callerTier=readonly) hands off to Alice's autonomous @infra-bot -> pending_approval & attenuated to readonly!
        const h1 = await teamStore.createOrgAgentHandoff(bob.id, orgId, {
            toHandle: 'infra-bot',
            teamId: infraTeamId,
            callerTier: 'readonly',
            intent: 'Check why staging ingress returns 502',
            expectedOutput: 'Root cause summary',
        });
        expect(h1.status).toBe('pending_approval');
        expect(h1.effectiveTier).toBe('readonly');

        // Alice clicks trust_team -> h1 queues, and next handoff from Infra team auto-queues!
        const approved = await teamStore.decideOrgAgentHandoffApproval(alice.id, orgId, h1.id, { decision: 'trust_team' });
        expect(approved.status).toBe('queued');

        const claimed = await teamStore.claimOrgAgentHandoffs(alice.id, 'mach-alice', 4);
        expect(claimed.length).toBe(1);
        expect(claimed[0].delegated).toBe(true);
        expect(claimed[0].effectiveTier).toBe('readonly');
        expect(claimed[0].allowedDirectories).toEqual(['/srv/infra']);

        // Complete with leaked secret -> MUST be redacted & audited!
        const fakeKey = `sk-proj-${'abcdefghijklmnopqrstuvwxyz123456'}`;
        const completed = await teamStore.completeOrgAgentHandoff(alice.id, h1.id, {
            status: 'completed',
            resultSummary: `Fixed ingress! Token was ${fakeKey}`,
        });
        expect(completed.resultSummary).toContain('[REDACTED_SECRET]');
        expect(completed.resultSummary).not.toContain(fakeKey);

        // Escalate handoff into Collaboration Room
        const escalated = await teamStore.escalateHandoffToRoom(bob.id, orgId, h1.id);
        expect(escalated.roomId).toBeTruthy();

        // Next handoff from Bob in trusted Infra team auto-queues immediately!
        const h2 = await teamStore.createOrgAgentHandoff(bob.id, orgId, {
            toHandle: 'infra-bot',
            teamId: infraTeamId,
            intent: 'Verify DNS propagation',
        });
        expect(h2.status).toBe('queued');

        // Org Admin Kill Switch freezes external handoffs immediately
        await teamStore.updateOrgSecuritySettings(alice.id, orgId, { freezeExternalHandoffs: true });
        await expect(teamStore.createOrgAgentHandoff(bob.id, orgId, {
            toHandle: 'infra-bot',
            teamId: infraTeamId,
            intent: 'Should be blocked by kill switch',
        })).rejects.toMatchObject({ code: 'org_frozen' });

        // Audit log recorded everything
        const audit = await teamStore.listOrgAuditEvents(alice.id, orgId);
        expect(audit.some((e) => e.action === 'secret.redacted')).toBe(true);
        expect(audit.some((e) => e.action === 'org.kill_switch.enabled')).toBe(true);
        expect(prodTeamId).toBeTruthy();
    });

    it('B-1044: enforces strict Team Isolation across Projects, Context, Rooms/War Rooms, WS broadcasts, Issues, and Audit', async () => {
        // Carol is an active member of Acme Teams org and belongs to Product team — NOT Infra team!
        // 1. Team Projects isolation
        const carolAllProjects = await teamStore.listOrgProjectsDetailed(carol.id, orgId);
        expect(carolAllProjects.some((p) => p.teamId === infraTeamId)).toBe(false);
        await expect(teamStore.listOrgProjectsDetailed(carol.id, orgId, infraTeamId)).rejects.toMatchObject({
            code: 'team_access_denied',
            status: 403,
        });
        await expect(teamStore.createOrgProject(carol.id, orgId, {
            name: 'Unauthorized Infra Project',
            teamId: infraTeamId,
            visibility: 'team',
        })).rejects.toMatchObject({ code: 'team_access_denied', status: 403 });

        const infraProjects = await teamStore.listOrgProjectsDetailed(alice.id, orgId, infraTeamId);
        expect(infraProjects.length).toBeGreaterThanOrEqual(1);
        await db.machine.create({ data: { id: 'mach-carol', accountId: carol.id, metadata: 'enc', active: true } });
        await expect(teamStore.upsertProjectLocalMapping(carol.id, orgId, infraProjects[0].id, {
            machineId: 'mach-carol',
            localPath: '/tmp/hijack',
        })).rejects.toMatchObject({ code: 'team_access_denied', status: 403 });

        // 2. Team Context isolation
        const carolDocs = await contextStore.listContextDocs(carol.id);
        expect(carolDocs.some((d) => d.scope === 'team' && d.scopeId === infraTeamId)).toBe(false);
        expect(carolDocs.some((d) => d.scope === 'team' && d.scopeId === prodTeamId)).toBe(true);
        await expect(contextStore.getContextDoc(carol.id, 'team', infraTeamId, 'index')).rejects.toMatchObject({
            code: 'team_access_denied',
            status: 403,
        });
        const carolEffCtx = await contextStore.getEffectiveContext(carol.id, { orgId, teamId: infraTeamId });
        expect(carolEffCtx.teams ?? []).toEqual([]);

        // 3. Team Rooms & Issue War Rooms isolation (list, direct GET, POST, WS broadcast, session access)
        const infraChannel = await roomStore.createOrgRoom(alice.id, orgId, {
            name: 'infra-secret-channel',
            teamId: infraTeamId,
        });
        expect(infraChannel.visibility).toBe('team');
        expect(infraChannel.teamId).toBe(infraTeamId);

        const carolRooms = await roomStore.listOrgRooms(carol.id, orgId);
        expect(carolRooms.some((r) => r.teamId === infraTeamId)).toBe(false);
        expect(carolRooms.some((r) => r.id === infraChannel.id)).toBe(false);

        const bobRooms = await roomStore.listOrgRooms(bob.id, orgId);
        expect(bobRooms.some((r) => r.id === infraChannel.id)).toBe(true);

        await expect(roomStore.getOrgRoomDetail(carol.id, infraChannel.id)).rejects.toMatchObject({
            code: 'room_access_denied',
            status: 403,
        });
        await expect(roomStore.postOrgRoomMessage(carol.id, infraChannel.id, {
            body: 'Should not post to Infra room',
        })).rejects.toMatchObject({ code: 'room_access_denied', status: 403 });
        await expect(roomStore.createOrgRoom(carol.id, orgId, {
            name: 'carol-in-infra',
            teamId: infraTeamId,
        })).rejects.toMatchObject({ code: 'team_access_denied', status: 403 });

        // WS broadcast MUST NOT leak Infra team room messages to Carol!
        emitEphemeral.mockClear();
        await roomStore.postOrgRoomMessage(bob.id, infraChannel.id, { body: 'Top secret Infra rollout' });
        const notifiedUsers = new Set(
            emitEphemeral.mock.calls
                .filter((c: any[]) => c[0]?.payload?.type === 'org-room-event' && c[0]?.payload?.roomId === infraChannel.id)
                .map((c: any[]) => c[0]?.userId),
        );
        expect(notifiedUsers.has(alice.id)).toBe(true);
        expect(notifiedUsers.has(bob.id)).toBe(true);
        expect(notifiedUsers.has(carol.id)).toBe(false);

        // Bound session in Infra team room MUST NOT be readable by Carol!
        const sess = await db.session.create({
            data: { id: 'sess-infra-only', accountId: alice.id, tag: 'infra-room', metadata: 'enc', active: true },
        });
        await db.orgRoomParticipant.create({
            data: {
                roomId: infraChannel.id,
                kind: 'agent',
                agentId: infraBotId,
                boundSessionId: sess.id,
                addedByAccountId: alice.id,
            },
        });
        expect(await orgStore.resolveOrgSessionAccess(bob.id, sess.id)).toMatchObject({ kind: 'org', role: 'viewer' });
        expect(await orgStore.resolveOrgSessionAccess(carol.id, sess.id)).toBeNull();

        // 4. Team Issues, Team Detail & Audit Log isolation
        const infraIssues = await teamStore.listOrgTeamIssues(alice.id, orgId, { teamId: infraTeamId });
        expect(infraIssues.length).toBeGreaterThanOrEqual(1);
        const carolIssues = await teamStore.listOrgTeamIssues(carol.id, orgId);
        expect(carolIssues.some((i) => i.teamId === infraTeamId)).toBe(false);
        await expect(teamStore.listOrgTeamIssues(carol.id, orgId, { teamId: infraTeamId })).rejects.toMatchObject({
            code: 'team_access_denied',
            status: 403,
        });
        await expect(teamStore.getOrgTeamIssueDetail(carol.id, orgId, infraIssues[0].id)).rejects.toMatchObject({
            code: 'team_access_denied',
            status: 403,
        });
        await expect(teamStore.getOrgTeamDetail(carol.id, orgId, infraTeamId)).rejects.toMatchObject({
            code: 'team_access_denied',
            status: 403,
        });

        // listOrgTeams redacts private counts for teams Carol is not in
        const carolTeams = await teamStore.listOrgTeams(carol.id, orgId);
        const infraSummaryForCarol = carolTeams.find((t) => t.id === infraTeamId);
        expect(infraSummaryForCarol?.myRole).toBeNull();
        expect(infraSummaryForCarol?.openIssueCount).toBe(0);
        expect(infraSummaryForCarol?.roomCount).toBe(0);
        expect(infraSummaryForCarol?.attentionCount).toBe(0);

        // Audit log does not leak Infra team events to non-admin Carol
        const carolAudit = await teamStore.listOrgAuditEvents(carol.id, orgId);
        expect(carolAudit.some((e) => e.teamId === infraTeamId)).toBe(false);
        await expect(teamStore.listOrgAuditEvents(carol.id, orgId, { teamId: infraTeamId })).rejects.toMatchObject({
            code: 'team_access_denied',
            status: 403,
        });
    });

    it('holds autonomous Bots for team approval on both create and later join', async () => {
        const team = await teamStore.createOrgTeam(alice.id, orgId, {
            slug: 'guarded', name: 'Guarded', keyPrefix: 'GRD', memberAccountIds: [bob.id],
            settings: { requireBotApproval: true },
        });
        await teamStore.updateOrgSecuritySettings(alice.id, orgId, { requireAutonomousBotApproval: true });
        await expect(roomStore.createOrgAgent(bob.id, orgId, {
            handle: 'pending-bot', displayName: 'Pending Bot', machineIds: ['mach-bob'],
            permissionTier: 'autonomous', teamIds: [team.id, 'other-org-team'],
        })).rejects.toMatchObject({ code: 'team_not_found' });
        const bot = await roomStore.createOrgAgent(bob.id, orgId, {
            handle: 'pending-bot', displayName: 'Pending Bot', machineIds: ['mach-bob'],
            permissionTier: 'autonomous', teamIds: [team.id],
        });
        expect(bot).toMatchObject({ permissionTier: 'owner_gated', hasPendingConfig: true });
        expect(bot.teamIds).not.toContain(team.id);
        const issue = await teamStore.createOrgTeamIssue(alice.id, orgId, team.id, { title: 'Guarded issue' });
        const claim = () => teamStore.claimOrgTeamIssue(bob.id, orgId, issue.id, { agentId: bot.id });
        const denied = { code: 'team_agent_not_approved', status: 403 };
        await expect(claim()).rejects.toMatchObject(denied);
        await expect(teamStore.createOrgTeamIssue(alice.id, orgId, team.id, {
            title: 'Do not create', assigneeAgentId: bot.id,
        })).rejects.toMatchObject(denied);
        await expect(teamStore.updateOrgTeamIssue(alice.id, orgId, issue.id, { assigneeAgentId: bot.id })).rejects.toMatchObject(denied);
        const membership = () => db.orgTeamAgent.findUnique({
            where: { teamId_agentId: { teamId: team.id, agentId: bot.id } },
        });
        expect(await membership()).toMatchObject({ approvalStatus: 'pending' });
        expect(await teamStore.addOrgTeamAgent(bob.id, orgId, team.id, bot.id)).toMatchObject({ approvalStatus: 'pending' });
        await expect(teamStore.decideOrgTeamAgentApproval(bob.id, orgId, team.id, bot.id, 'approve')).rejects.toMatchObject({ status: 403 });
        await teamStore.decideOrgTeamAgentApproval(alice.id, orgId, team.id, bot.id, 'approve');
        const approved = (await roomStore.listOrgAgents(bob.id, orgId)).find((a) => a.id === bot.id);
        expect(approved?.teamIds).toContain(team.id);
        await teamStore.addOrgTeamAgent(bob.id, orgId, team.id, bot.id);
        expect(await membership()).toMatchObject({ approvalStatus: 'approved', approvedByAccountId: alice.id });
        // Legacy manual unassignment left an inert agent ID behind.
        await db.orgTeamIssue.update({ where: { id: issue.id }, data: { claimStatus: 'none', pendingClaimAgentId: bot.id } });
        const results = await Promise.allSettled([claim(), claim()]);
        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        expect(results.find((r) => r.status === 'rejected')).toMatchObject({ reason: { code: 'issue_already_claimed' } });
        await teamStore.removeOrgTeamAgent(alice.id, orgId, team.id, bot.id);
        await expect(teamStore.decideOrgTeamIssueClaim(alice.id, orgId, issue.id, 'approve')).rejects.toMatchObject(denied);
        await teamStore.decideOrgTeamIssueClaim(alice.id, orgId, issue.id, 'reject');
        await teamStore.addOrgTeamAgent(alice.id, orgId, team.id, bot.id);
        await teamStore.updateOrgTeamIssue(alice.id, orgId, issue.id, { assigneeAccountId: alice.id });
        await expect(claim()).rejects.toMatchObject({ code: 'issue_already_claimed' });
        await teamStore.updateOrgTeamIssue(alice.id, orgId, issue.id, { assigneeAccountId: null, status: 'cancelled' });
        await expect(claim()).rejects.toMatchObject({ code: 'issue_already_claimed' });
    });
});
