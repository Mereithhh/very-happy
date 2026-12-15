import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import type * as OrgStore from './orgStore';
import type * as RoomStore from './roomStore';
import type * as TeamStore from './teamStore';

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

describe('B-1070 collaboration (pglite)', () => {
    const root = mkdtempSync(join(tmpdir(), 'vh-org-teams-'));
    let db: PrismaClient;
    let orgStore: typeof OrgStore;
    let roomStore: typeof RoomStore;
    let teamStore: typeof TeamStore;

    let alice: { id: string };
    let bob: { id: string };
    let carol: { id: string };
    let orgId: string;
    let infraTeamId: string;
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

    let source: string;
    let target: string;
    let dek: Uint8Array;
    let projectId: string;

    beforeAll(async () => {
        const crypto = await import('@/app/session/sessionCrypto');
        const { upsertAccountSecret } = await import('@/app/auth/accountSecrets');
        const session = async (accountId: string) => {
            const secret = randomBytes(32);
            await upsertAccountSecret(db, accountId, secret.toString('base64url'));
            const key = randomBytes(32);
            const row = await db.session.create({ data: {
                accountId, tag: randomBytes(8).toString('hex'), metadata: 'enc',
                dataEncryptionKey: Buffer.from(crypto.wrapDataEncryptionKey(key, crypto.contentKeyPairFromSecret(secret).publicKey)),
            } });
            return { id: row.id, key };
        };
        const origin = await session(alice.id);
        source = origin.id;
        dek = origin.key;
        target = (await session(bob.id)).id;
        infraTeamId = (await teamStore.createOrgTeam(alice.id, orgId, {
            slug: 'csv', name: 'CSV', memberAccountIds: [bob.id],
        })).id;
        for (const [owner, handle, machine, directory] of [
            [alice.id, 'sender', 'mach-alice', '/repo/a'], [bob.id, 'exporter', 'mach-bob', '/repo/b'],
        ]) {
            const bot = await roomStore.createOrgAgent(owner, orgId, {
                handle, displayName: handle, machineIds: [machine], directory, teamIds: [infraTeamId],
                callerScope: 'team_members', acceptMode: 'owner_approve_first', policyConfigured: true,
            });
            if (owner === bob.id) feBotId = bot.id;
        }
        projectId = (await teamStore.createOrgProject(alice.id, orgId, { name: 'CSV', teamId: infraTeamId })).id;
        await teamStore.upsertProjectLocalMapping(bob.id, orgId, projectId, { machineId: 'mach-bob', localPath: '/repo/csv', expectedBranch: 'csv-test' });
    });

    const intent = '排查 CSV 导出跨时区日期偏移';
    const resultSummary = '导出按 UTC 计算 https://example.test/csv';
    async function request() {
        const h = await teamStore.createOrgAgentHandoff(alice.id, orgId, { toAgentId: feBotId, fromSessionId: source, intent });
        expect(h.status).toBe('pending_approval');
        const { dispatchDeviceEventPush } = await import('@/app/push/pushDispatch');
        expect(dispatchDeviceEventPush).toHaveBeenCalledWith(expect.objectContaining({
            userId: bob.id, body: 'Open the request to review it.',
            data: expect.objectContaining({ url: '/org/acme-teams?tab=todos&handoffId=' + h.id }),
        }));
        const pending = emitEphemeral.mock.calls.find(([event]) =>
            event.payload.handoffId === h.id && event.payload.status === 'pending_approval');
        expect(pending?.[0].userId).toBe(bob.id);
        expect(pending?.[0].payload).not.toHaveProperty('intent');
        expect(await teamStore.claimOrgAgentHandoffs(bob.id, 'mach-bob', 4)).toHaveLength(0);
        await teamStore.decideOrgAgentHandoffApproval(bob.id, orgId, h.id, { decision: 'approve_once' });
        expect(await teamStore.claimOrgAgentHandoffs(bob.id, 'mach-bob', 4)).toMatchObject([{ handoffId: h.id, delegated: true }]);
        return h.id;
    }

    it('delivers one encrypted result and artifact to the sender without sharing the private session', async () => {
        const { decryptWithDataKey } = await import('@/app/session/sessionCrypto');
        const { resolveSessionAccess } = await import('@/app/session/sessionShares');
        expect(await teamStore.discoverOrgAgents(alice.id, { orgId })).toEqual(expect.arrayContaining([
            expect.objectContaining({ handle: 'exporter', online: true, requiresApprovalForMe: true }),
        ]));
        const id = await request();
        const complete = () => teamStore.completeOrgAgentHandoff(bob.id, id, { status: 'completed', resultSessionId: target, resultSummary });
        await Promise.all([complete(), complete()]);
        const notices = emitEphemeral.mock.calls.map(([event]) => event)
            .filter(e => e.payload.handoffId === id && e.payload.status === 'completed' && e.payload.notify);
        expect(notices).toMatchObject([{ userId: alice.id, payload: { orgSlug: 'acme-teams', resultSessionId: null } }]);
        const rows = await db.sessionMessage.findMany({ where: { sessionId: source } });
        expect(rows).toHaveLength(1);
        const encrypted = (rows[0].content as { c: string }).c;
        expect(JSON.stringify(decryptWithDataKey(Buffer.from(encrypted, 'base64'), dek))).toContain(resultSummary);
        expect(await teamStore.listOrgAgentHandoffs(alice.id, orgId)).toMatchObject([{ resultSummary, resultSessionId: null }]);
        expect(await teamStore.listOrgAgentHandoffs(carol.id, orgId)).toEqual([]);
        await teamStore.escalateHandoffToRoom(alice.id, orgId, id);
        expect(await resolveSessionAccess(alice.id, target)).toBeNull();
        expect(await resolveSessionAccess(bob.id, target)).toBeTruthy();
    });

    it('distinguishes an online old worker from a ready worker without leaking machine identity', async () => {
        const find = async () => (await teamStore.discoverOrgAgents(alice.id, { orgId })).find(a => a.id === feBotId);
        const version = (lastHappyClient: string | null) => db.machine.update({ where: { id: 'mach-bob' }, data: { lastHappyClient } });
        try {
            await version('cli-daemon/0.2.269');
            expect(await find()).toMatchObject({ online: false, upgradeRequired: true });
            expect(await find()).not.toHaveProperty('lastHappyClient');
            await version('cli-daemon/0.2.270');
            expect((await find())?.online).toBe(true);
        } finally { await version(null); }
    });

    it('downgrades a pre-upgrade question at pickup even if its old row is writable', async () => {
        const h = await teamStore.createOrgAgentHandoff(alice.id, orgId, { toAgentId: feBotId, intent, mode: 'ask' });
        await db.orgAgentHandoff.update({ where: { id: h.id }, data: { effectiveTier: 'owner_gated' } });
        await teamStore.decideOrgAgentHandoffApproval(bob.id, orgId, h.id, { decision: 'approve_once' });
        const [picked] = await teamStore.claimOrgAgentHandoffs(bob.id, 'mach-bob', 4);
        await teamStore.completeOrgAgentHandoff(bob.id, h.id, { status: 'completed', resultSummary });
        expect(picked).toMatchObject({ handoffId: h.id, effectiveTier: 'readonly' });
        expect((await db.orgAgentHandoff.findUniqueOrThrow({ where: { id: h.id } })).effectiveTier).toBe('readonly');
    });

    it('does not queue or request approval for a question an engine cannot safely run', async () => {
        const bot = await roomStore.createOrgAgent(bob.id, orgId, { handle: 'unsupported', displayName: 'Unsupported',
            harness: 'agy', machineIds: ['mach-bob'], callerScope: 'org_members', acceptMode: 'owner_approve_first' });
        try {
            await expect(teamStore.createOrgAgentHandoff(alice.id, orgId, { toAgentId: bot.id, intent, mode: 'ask' }))
                .rejects.toThrow('agent_readonly_unsupported');
            expect(await db.orgAgentHandoff.count({ where: { toAgentId: bot.id } })).toBe(0);
        } finally { await roomStore.deleteOrgAgent(bob.id, orgId, bot.id); }
    });

    it('keeps an unconfigured team-only bot private even in a non-team room', async () => {
        const bot = await roomStore.createOrgAgent(bob.id, orgId, {
            handle: 'unconfigured', displayName: 'Unconfigured', machineIds: ['mach-bob'],
        });
        try {
            const room = await roomStore.createOrgRoom(alice.id, orgId, { name: 'General chat', agentIds: [bot.id] });
            const message = await roomStore.postOrgRoomMessage(alice.id, room.id, { body: '@unconfigured hello' });
            expect(message.dispatches).toEqual([]);
            expect(await db.orgAgentHandoff.count({ where: { toAgentId: bot.id } })).toBe(0);
            const own = await roomStore.postOrgRoomMessage(bob.id, room.id, { body: '@unconfigured hello' });
            expect(own.dispatches).toHaveLength(1);
            // Simulate a dispatch queued by the previous server before the upgrade.
            await db.orgRoomDispatch.update({ where: { id: own.dispatches[0].id }, data: { originActorId: alice.id } });
            expect(await roomStore.claimOrgRoomDispatches(bob.id, 'mach-bob', 4)).toEqual([]);
            expect((await db.orgRoomDispatch.findUniqueOrThrow({ where: { id: own.dispatches[0].id } })).status).toBe('cancelled');
        } finally { await roomStore.deleteOrgAgent(bob.id, orgId, bot.id); }
    });

    it('respects one shared concurrency budget for a room and a direct request', async () => {
        const bot = await roomStore.createOrgAgent(bob.id, orgId, { handle: 'serial', displayName: 'Serial', maxConcurrency: 1,
            directory: '/repo/serial', machineIds: ['mach-bob'], teamIds: [infraTeamId], callerScope: 'team_members',
            acceptMode: 'auto', policyConfigured: true, permissionTier: 'readonly' });
        try {
            const room = await roomStore.createOrgRoom(alice.id, orgId, { name: 'Shared limit', teamId: infraTeamId, agentIds: [bot.id] });
            const question = await roomStore.postOrgRoomMessage(alice.id, room.id, { body: '@serial status' });
            const h = await teamStore.createOrgAgentHandoff(alice.id, orgId, { toAgentId: bot.id, teamId: infraTeamId, intent });
            expect(await roomStore.claimOrgRoomDispatches(bob.id, 'mach-bob', 4)).toMatchObject([{ dispatchId: question.dispatches[0].id }]);
            expect(await teamStore.claimOrgAgentHandoffs(bob.id, 'mach-bob', 4)).toEqual([]);
            await roomStore.completeOrgRoomDispatch(bob.id, question.dispatches[0].id, { replyBody: 'ok' });
            expect(await teamStore.claimOrgAgentHandoffs(bob.id, 'mach-bob', 4)).toMatchObject([{ handoffId: h.id }]);
            await teamStore.completeOrgAgentHandoff(bob.id, h.id, { status: 'completed', resultSummary });
        } finally { await roomStore.deleteOrgAgent(bob.id, orgId, bot.id); }
    });

    it('releases stale reservations and scans past busy jobs without starting duplicate work', async () => {
        const old = await request();
        const at = new Date(Date.now() - 36 * 60_000);
        await db.orgAgentHandoff.update({ where: { id: old }, data: { updatedAt: at } });
        await teamStore.claimOrgAgentHandoffs(bob.id, 'mach-bob', 4);
        expect(await db.orgAgentHandoff.findUniqueOrThrow({ where: { id: old } }))
            .toMatchObject({ status: 'cancelled', error: 'worker_timeout' });
        const busy = await roomStore.createOrgAgent(bob.id, orgId, { handle: 'busy', displayName: 'Busy', maxConcurrency: 1,
            machineIds: ['mach-bob'], teamIds: [infraTeamId], callerScope: 'team_members', acceptMode: 'auto', policyConfigured: true });
        try {
            const first = await teamStore.createOrgAgentHandoff(alice.id, orgId, { toAgentId: busy.id, intent });
            const { id: _id, ...record } = await db.orgAgentHandoff.findUniqueOrThrow({ where: { id: first.id } });
            await db.orgAgentHandoff.createMany({ data: Array.from({ length: 25 }, () => ({ ...record, artifacts: [] })) });
            const other = await teamStore.createOrgAgentHandoff(alice.id, orgId, { toAgentId: feBotId, intent });
            await teamStore.decideOrgAgentHandoffApproval(bob.id, orgId, other.id, { decision: 'approve_once' });
            const accepted = await teamStore.claimOrgAgentHandoffs(bob.id, 'mach-bob', 4);
            expect(accepted.map(h => h.toAgentId)).toEqual([busy.id, feBotId]);
            await teamStore.completeOrgAgentHandoff(bob.id, other.id, { status: 'completed', resultSummary });
        } finally { await roomStore.deleteOrgAgent(bob.id, orgId, busy.id); }
    });

    it('stops an active job on pause, never revives it on resume, and invalidates pending team consent', async () => {
        const id = await request();
        await roomStore.updateOrgAgent(bob.id, orgId, feBotId, { paused: true });
        await roomStore.updateOrgAgent(bob.id, orgId, feBotId, { paused: false });
        const late = await teamStore.completeOrgAgentHandoff(bob.id, id, { status: 'completed', resultSummary });
        expect(late.status).toBe('cancelled');
        expect(emitEphemeral).toHaveBeenCalledWith(expect.objectContaining({
            payload: expect.objectContaining({ type: 'org-room-dispatch-cancel', dispatchId: id }),
        }));
        const q = await teamStore.createOrgAgentHandoff(alice.id, orgId, { toAgentId: feBotId, intent, teamId: infraTeamId });
        await teamStore.removeOrgTeamAgent(bob.id, orgId, infraTeamId, feBotId);
        await teamStore.addOrgTeamAgent(alice.id, orgId, infraTeamId, feBotId);
        expect((await db.orgAgentHandoff.findUniqueOrThrow({ where: { id: q.id } })).status).toBe('cancelled');
    });

    it('shares only the chosen project with its team and keeps the source session private', async () => {
        const { listProjects } = await import('@/app/projects/store');
        const { resolveSessionAccess } = await import('@/app/session/sessionShares');
        const id = 'personal-csv';
        await db.project.create({ data: {
            id, accountId: alice.id, name: 'CSV report', goal: 'UTC', instructions: 'Only dates',
        } });
        await db.projectMember.create({ data: { id: 'csv-session', accountId: alice.id, projectId: id, sessionId: source } });
        const promote = (owner: string) => teamStore.promoteProjectToOrgTeam(owner, orgId, id, { teamId: infraTeamId, visibility: 'team' });
        try {
            await expect(promote(bob.id)).rejects.toMatchObject({ status: 404 });
            await expect(teamStore.promoteProjectToOrgTeam(alice.id, orgId, id, { visibility: 'team' })).rejects.toMatchObject({ status: 400 });
            await expect(teamStore.createOrgProject(alice.id, orgId, { name: 'Missing team', visibility: 'team' })).rejects.toMatchObject({ status: 400 });
            const results = await Promise.allSettled([promote(alice.id), promote(alice.id)]);
            expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
            expect((await listProjects(alice.id)).projects.find(p => p.id === id)).toMatchObject({ organizationProject: true });
            expect((await teamStore.listOrgProjectsDetailed(bob.id, orgId)).find(p => p.id === id))
                .toMatchObject({ name: 'CSV report', goal: 'UTC', instructions: 'Only dates', teamId: infraTeamId, myLocalMappings: [] });
            expect((await teamStore.listOrgProjectsDetailed(carol.id, orgId)).some(p => p.id === id)).toBe(false);
            expect(await resolveSessionAccess(bob.id, source)).toBeNull();
            // Old rows can lose their team. They must not become organization-wide.
            await db.project.update({ where: { id }, data: { teamId: null } });
            expect((await teamStore.listOrgProjectsDetailed(bob.id, orgId)).some(p => p.id === id)).toBe(false);
            await expect(teamStore.upsertProjectLocalMapping(bob.id, orgId, id, {
                machineId: 'mach-bob', localPath: '/repo/csv',
            })).rejects.toMatchObject({ status: 404 });
        } finally {
            await db.projectMember.deleteMany({ where: { projectId: id } });
            await db.project.delete({ where: { id } });
        }
    });

    it('routes private device prompts to the correct party once and rechecks follow-ups', async () => {
        const { dispatchDeviceEventPush } = await import('@/app/push/pushDispatch');
        const id = await request();
        vi.mocked(dispatchDeviceEventPush).mockClear();
        for (const status of ['awaiting_input', 'awaiting_input', 'running', 'awaiting_input'] as const) {
            await teamStore.completeOrgAgentHandoff(bob.id, id, { status, resultSessionId: target });
        }
        const prompts = emitEphemeral.mock.calls.filter(([e]) =>
            e.payload.handoffId === id && e.payload.status === 'awaiting_input' && e.payload.notify);
        expect(prompts).toHaveLength(2);
        await teamStore.completeOrgAgentHandoff(bob.id, id, { status: 'completed', resultSummary });
        await teamStore.completeOrgAgentHandoff(bob.id, id, { status: 'completed', resultSummary });
        const calls = vi.mocked(dispatchDeviceEventPush).mock.calls.map(([v]) => v);
        const data = { handoffId: id, url: '/org/acme-teams?tab=todos&handoffId=' + id };
        expect(calls).toMatchObject([{ userId: bob.id, data }, { userId: bob.id, data }, { userId: alice.id, data }]);
        for (const secret of [source, target, intent, resultSummary]) expect(JSON.stringify(calls)).not.toContain(secret);
        const follow = { mode: 'ask' as const, toAgentId: feBotId, teamId: infraTeamId, intent: 'Why?', verifiedFacts: resultSummary };
        const next = await teamStore.createOrgAgentHandoff(alice.id, orgId, follow);
        expect(next).toMatchObject({ effectiveTier: 'readonly', status: 'pending_approval', fromSessionId: null, resultSessionId: null });
        await teamStore.decideOrgAgentHandoffApproval(bob.id, orgId, next.id, { decision: 'reject' });
        expect(dispatchDeviceEventPush).toHaveBeenLastCalledWith(expect.objectContaining({
            userId: alice.id, data: expect.objectContaining({ handoffId: next.id }),
        }));
        await expect(teamStore.createOrgAgentHandoff(carol.id, orgId, follow)).rejects.toMatchObject({ status: 403 });
        await roomStore.updateOrgAgent(bob.id, orgId, feBotId, { paused: true });
        try {
            await expect(teamStore.createOrgAgentHandoff(alice.id, orgId, follow)).rejects.toMatchObject({ status: 403 });
        } finally { await roomStore.updateOrgAgent(bob.id, orgId, feBotId, { paused: false }); }
    });

    it('keeps an explicitly teamless follow-up out of newly shared teams and their automatic approvals', async () => {
        const bot = await roomStore.createOrgAgent(bob.id, orgId, {
            handle: 'scoped', displayName: 'Scoped', machineIds: ['mach-bob'], directory: '/repo/scoped',
            teamIds: [infraTeamId], callerScope: 'org_members', acceptMode: 'team_auto_cross_approve', policyConfigured: true,
        });
        try {
            const req = { toAgentId: bot.id, intent };
            const direct = await teamStore.createOrgAgentHandoff(alice.id, orgId, { ...req, teamId: null });
            expect(direct).toMatchObject({ status: 'pending_approval', teamId: null });
            await teamStore.decideOrgAgentHandoffApproval(bob.id, orgId, direct.id, { decision: 'reject' });
            const auto = await teamStore.createOrgAgentHandoff(alice.id, orgId, req);
            expect(auto).toMatchObject({ status: 'queued', teamId: infraTeamId });
        } finally { await roomStore.deleteOrgAgent(bob.id, orgId, bot.id); }
    });

    it('finds older requests outside the latest 100 without granting access by ID', async () => {
        const h = await teamStore.createOrgAgentHandoff(alice.id, orgId, { toAgentId: feBotId, intent });
        await teamStore.decideOrgAgentHandoffApproval(bob.id, orgId, h.id, { decision: 'reject' });
        const row = await db.orgAgentHandoff.findUniqueOrThrow({ where: { id: h.id } });
        const ids = Array.from({ length: 100 }, (_, i) => 'page-' + i);
        await db.orgAgentHandoff.createMany({ data: ids.map(id => ({
            id, orgId, toAgentId: feBotId, fromAccountId: alice.id, toOwnerAccountId: bob.id, originActorId: alice.id,
            intent: 'newer', status: 'rejected', createdAt: new Date(row.createdAt.getTime() + 1000),
            artifacts: [], mode: 'ask', callerTier: 'readonly', effectiveTier: 'readonly',
        })) });
        try {
            const lookup = (user: string) => teamStore.listOrgAgentHandoffs(user, orgId, { handoffId: h.id });
            expect((await teamStore.listOrgAgentHandoffs(alice.id, orgId)).some(item => item.id === h.id)).toBe(false);
            expect(await lookup(alice.id)).toMatchObject([{ id: h.id, status: 'rejected' }]);
            expect(await lookup(bob.id)).toMatchObject([{ id: h.id }]);
            expect(await lookup(carol.id)).toEqual([]);
            expect(await teamStore.listOrgAgentHandoffs(alice.id, orgId, { handoffId: h.id, role: 'incoming' })).toEqual([]);
        } finally { await db.orgAgentHandoff.deleteMany({ where: { id: { in: ids } } }); }
    });

    it('fails empty replies, keeps failures terminal, and refuses spoofed sources or receipts', async () => {
        const id = await request();
        expect(await teamStore.completeOrgAgentHandoff(bob.id, id, { status: 'completed', resultSummary: ' ' })).toMatchObject({ status: 'failed' });
        expect(await teamStore.completeOrgAgentHandoff(bob.id, id, { status: 'completed', resultSummary })).toMatchObject({ status: 'failed' });
        await expect(teamStore.createOrgAgentHandoff(alice.id, orgId, { toAgentId: feBotId, fromSessionId: target, intent })).rejects.toMatchObject({ status: 404 });
        const second = await request();
        await expect(teamStore.completeOrgAgentHandoff(alice.id, second, { status: 'completed', resultSummary })).rejects.toMatchObject({ status: 403 });
        await teamStore.completeOrgAgentHandoff(bob.id, second, { status: 'awaiting_input', resultSessionId: target });
        const inputNotices = emitEphemeral.mock.calls.map(([event]) => event)
            .filter(e => e.payload.handoffId === second && e.payload.status === 'awaiting_input' && e.payload.notify);
        expect(inputNotices).toMatchObject([{ userId: bob.id, payload: { orgSlug: 'acme-teams' } }]);
        expect(await teamStore.completeOrgAgentHandoff(bob.id, second, { status: 'failed', error: 'test failure' })).toMatchObject({ status: 'failed' });
    });

    it('does not copy a private result into a project-granted source', async () => {
        const { decryptWithDataKey } = await import('@/app/session/sessionCrypto');
        await db.projectMember.create({ data: { id: 'membership', accountId: alice.id, projectId, sessionId: source } });
        await db.projectGrant.create({ data: {
            id: 'shared', projectId, ownerAccountId: alice.id, granteeAccountId: carol.id,
            role: 'viewer', status: 'active', granteeKey: randomBytes(32),
        } });
        const id = await request();
        await teamStore.completeOrgAgentHandoff(bob.id, id, { status: 'completed', resultSummary });
        const message = await db.sessionMessage.findFirstOrThrow({ where: { sessionId: source, localId: 'org-handoff-result-' + id } });
        const text = JSON.stringify(decryptWithDataKey(Buffer.from((message.content as { c: string }).c, 'base64'), dek));
        expect(text).toContain('组织待办');
        expect(text).not.toContain(resultSummary);
        expect((await teamStore.listOrgAgentHandoffs(alice.id, orgId)).find(h => h.id === id)?.resultSummary).toBe(resultSummary);
        await db.projectGrant.delete({ where: { id: 'shared' } });
        await db.projectMember.delete({ where: { id: 'membership' } });
    });

    it('rechecks a paused Bot before pickup and notifies both sides when consent changes', async () => {
        const input = { toAgentId: feBotId, fromSessionId: source, intent };
        const h = await teamStore.createOrgAgentHandoff(alice.id, orgId, input);
        await teamStore.decideOrgAgentHandoffApproval(bob.id, orgId, h.id, { decision: 'approve_once' });
        await roomStore.updateOrgAgent(bob.id, orgId, feBotId, { paused: true });
        try {
            expect(await teamStore.claimOrgAgentHandoffs(bob.id, 'mach-bob', 4)).toEqual([]);
            expect(await db.orgAgentHandoff.findUniqueOrThrow({ where: { id: h.id } })).toMatchObject({ status: 'cancelled' });
        } finally {
            await roomStore.updateOrgAgent(bob.id, orgId, feBotId, { paused: false });
        }
        const rejected = await teamStore.createOrgAgentHandoff(alice.id, orgId, input);
        await teamStore.decideOrgAgentHandoffApproval(bob.id, orgId, rejected.id, { decision: 'reject' });
        for (const userId of [alice.id, bob.id]) expect(emitEphemeral).toHaveBeenCalledWith(expect.objectContaining({
            userId, payload: expect.objectContaining({ handoffId: rejected.id, status: 'rejected', notify: userId === alice.id }),
        }));
    });

    async function propose() {
        const room = await roomStore.createOrgRoom(alice.id, orgId, { name: 'CSV-' + randomBytes(4).toString('hex'), teamId: infraTeamId });
        const msg = await roomStore.postOrgRoomMessage(alice.id, room.id, { body: intent });
        const issue = await teamStore.convertRoomMessageToIssue(alice.id, room.id, msg.message.id);
        await teamStore.updateOrgTeamIssue(alice.id, orgId, issue.id, { projectId });
        await teamStore.claimOrgTeamIssue(bob.id, orgId, issue.id, { agentId: feBotId });
        return teamStore.decideOrgTeamIssueClaim(alice.id, orgId, issue.id, 'approve');
    }

    it('separates claim approval from owner consent and execution', async () => {
        const issue = await propose();
        const dispatches = () => db.orgRoomDispatch.count({ where: { roomId: issue.linkedRoomId! } });
        expect(await dispatches()).toBe(0);
        expect(issue.status).toBe('claimed');
        expect(issue.executionOwnerId).toBe(bob.id);
        expect(issue.executionRequestId).toBeTruthy();
        const decide = (user: string) => teamStore.decideIssueExecution(user, orgId, issue.id, issue.executionRequestId!, 'approve');
        await expect(decide(alice.id)).rejects.toMatchObject({ status: 403 });
        await decide(bob.id);
        await expect(decide(bob.id)).rejects.toMatchObject({ status: 409 });
        expect(await dispatches()).toBe(1);
        expect(await roomStore.claimOrgRoomDispatches(bob.id, 'mach-bob', 2)).toHaveLength(0);
        const [job] = await roomStore.claimOrgRoomDispatches(bob.id, 'mach-bob', 4);
        expect(job).toMatchObject({ roomId: issue.linkedRoomId, directory: '/repo/csv', expectedBranch: 'csv-test', issueId: issue.id });
        expect(await roomStore.claimOrgRoomDispatches(bob.id, 'mach-bob', 4)).toHaveLength(0);
        const current = () => db.orgTeamIssue.findUniqueOrThrow({ where: { id: issue.id } });
        expect((await current()).status).toBe('in_progress');
        const pr = 'https://github.com/example/csv/pull/7';
        const complete = () => roomStore.completeOrgRoomDispatch(bob.id, job.dispatchId, { replyBody: resultSummary + ' ' + pr });
        await complete();
        await complete();
        expect(await current()).toMatchObject({ status: 'in_review', prUrl: pr, deliverySummary: expect.stringContaining(resultSummary) });
        await expect(teamStore.updateOrgTeamIssue(alice.id, orgId, issue.id, { status: 'done' })).rejects.toMatchObject({ status: 409 });
        const redo = () => teamStore.reviewOrgTeamIssue(alice.id, orgId, issue.id, { decision: 'request_changes', note: '补上跨日测试' });
        const revision = await redo();
        await expect(redo()).rejects.toMatchObject({ status: 409 });
        await teamStore.decideIssueExecution(bob.id, orgId, issue.id, revision.executionRequestId!, 'approve');
        const [retry] = await roomStore.claimOrgRoomDispatches(bob.id, 'mach-bob', 4);
        expect(retry.triggerMessage.body).toContain('补上跨日测试');
        expect(await dispatches()).toBe(2);
        await roomStore.completeOrgRoomDispatch(bob.id, retry.dispatchId, { replyBody: '已补测试 ' + pr });
        const approve = () => teamStore.reviewOrgTeamIssue(alice.id, orgId, issue.id, { decision: 'approve' });
        await approve();
        await expect(approve()).rejects.toMatchObject({ status: 409 });
        expect(await db.projectLogEntry.count({ where: { projectId } })).toBe(1);
    });

    it('rejects a stale approval after freeze and a queued auto job after policy tightens', async () => {
        const waiting = await propose();
        await teamStore.updateOrgSecuritySettings(alice.id, orgId, { freezeExternalHandoffs: true });
        await teamStore.updateOrgSecuritySettings(alice.id, orgId, { freezeExternalHandoffs: false });
        await expect(teamStore.decideIssueExecution(bob.id, orgId, waiting.id, waiting.executionRequestId!, 'approve'))
            .rejects.toMatchObject({ status: 409 });
        await roomStore.updateOrgAgent(bob.id, orgId, feBotId, { acceptMode: 'auto' });
        const auto = await propose();
        await roomStore.updateOrgAgent(bob.id, orgId, feBotId, { acceptMode: 'owner_approve_first' });
        expect(await roomStore.claimOrgRoomDispatches(bob.id, 'mach-bob', 4)).toEqual([]);
        expect((await teamStore.getOrgTeamIssueDetail(alice.id, orgId, auto.id)).issue.status).toBe('open');
    });

    it('honors a freeze after consent but before pickup and keeps the Bot configuration owner-only', async () => {
        await expect(roomStore.updateOrgAgent(alice.id, orgId, feBotId, { directory: '/changed' })).rejects.toMatchObject({ status: 403 });
        const issue = await propose();
        await teamStore.decideIssueExecution(bob.id, orgId, issue.id, issue.executionRequestId!, 'approve');
        await teamStore.updateOrgSecuritySettings(alice.id, orgId, { freezeExternalHandoffs: true });
        try {
            expect(await roomStore.claimOrgRoomDispatches(bob.id, 'mach-bob', 4)).toEqual([]);
            expect((await teamStore.getOrgTeamIssueDetail(bob.id, orgId, issue.id)).issue).toMatchObject({
                status: 'open', executionRequestId: null, executionStatus: null,
            });
        } finally {
            await teamStore.updateOrgSecuritySettings(alice.id, orgId, { freezeExternalHandoffs: false });
        }
    });

    it('cannot retry, reassign or start cancelled work', async () => {
        const issue = await propose();
        await teamStore.decideIssueExecution(bob.id, orgId, issue.id, issue.executionRequestId!, 'approve');
        const dispatch = await db.orgRoomDispatch.findFirstOrThrow({ where: { roomId: issue.linkedRoomId! } });
        await teamStore.updateOrgTeamIssue(alice.id, orgId, issue.id, { status: 'cancelled' });
        await expect(teamStore.updateOrgTeamIssue(alice.id, orgId, issue.id, { assigneeAgentId: feBotId })).rejects.toMatchObject({ status: 409 });
        await expect(roomStore.retryOrgRoomDispatch(bob.id, dispatch.roomId, dispatch.id)).rejects.toMatchObject({ status: 409 });
        expect(await roomStore.claimOrgRoomDispatches(bob.id, 'mach-bob', 4)).toEqual([]);
    });

    it('isolates retry receipts and keeps unrelated thread replies out of review', async () => {
        const issue = await propose();
        await teamStore.decideIssueExecution(bob.id, orgId, issue.id, issue.executionRequestId!, 'approve');
        const [first] = await roomStore.claimOrgRoomDispatches(bob.id, 'mach-bob', 4);
        await roomStore.completeOrgRoomDispatch(bob.id, first.dispatchId, { error: 'missing mapping' });
        const retry = await roomStore.retryOrgRoomDispatch(bob.id, first.roomId, first.dispatchId);
        expect(retry.id).not.toBe(first.dispatchId);
        const [second] = await roomStore.claimOrgRoomDispatches(bob.id, 'mach-bob', 4);
        await roomStore.completeOrgRoomDispatch(bob.id, first.dispatchId, { replyBody: 'stale' });
        await roomStore.bindOrgRoomDispatchSession(bob.id, second.dispatchId, target, 'mach-bob');
        const other = await roomStore.postOrgRoomMessage(alice.id, first.roomId, { body: '还有问题吗？' });
        await roomStore.postOrgRoomMessageFromSession(bob.id, target, { roomId: first.roomId, body: '正在处理', replyToMessageId: other.message.id });
        const current = () => db.orgTeamIssue.findUniqueOrThrow({ where: { id: issue.id } });
        expect((await current()).status).toBe('in_progress');
        await Promise.all([1, 2].map(() => roomStore.completeOrgRoomDispatch(bob.id, second.dispatchId, { replyBody: 'retry done' })));
        expect(await db.orgRoomMessage.count({ where: { roomId: first.roomId, body: 'retry done' } })).toBe(1);
        expect((await current()).status).toBe('in_review');
    });

    it('records opted-in public GitHub activity once per linked URL without bypassing human review', async () => {
        const { recordGithubActivity } = await import('./githubActivity');
        const issue = await teamStore.createOrgTeamIssue(alice.id, orgId, infraTeamId, { title: 'Linked task' });
        const prUrl = 'https://github.com/example/csv/pull/88';
        const githubIssueUrl = 'https://github.com/example/csv/issues/3';
        await teamStore.updateOrgTeamIssue(alice.id, orgId, issue.id, { status: 'in_review', prUrl, githubIssueUrl });
        const event = { type: 'pull_request' as const, url: prUrl, action: 'merged', updatedAt: '2026-12-14T17:00:00Z', private: false };
        const count = () => db.orgTeamIssueComment.count({ where: { issueId: issue.id, kind: 'milestone' } });
        await recordGithubActivity(event);
        expect(await count()).toBe(0);
        await teamStore.updateOrgTeam(alice.id, orgId, infraTeamId, { settings: { githubActivity: true } });
        await recordGithubActivity({ ...event, private: true });
        expect(await count()).toBe(0);
        const { Webhooks } = await import('@octokit/webhooks');
        const { registerWebhookHandlers } = await import('@/modules/github');
        const hooks = new Webhooks({ secret: 'fixture-only' });
        registerWebhookHandlers(hooks);
        const payload = JSON.stringify({ action: 'closed', repository: { private: false, visibility: 'public' },
            pull_request: { html_url: prUrl, updated_at: event.updatedAt, merged: true } });
        const deliver = (signature: string) => hooks.verifyAndReceive({ id: 'delivery', name: 'pull_request', payload, signature });
        await expect(deliver(await hooks.sign('invalid'))).rejects.toThrow();
        expect(await count()).toBe(0);
        await deliver(await hooks.sign(payload));
        await deliver(await hooks.sign(payload));
        await recordGithubActivity({ ...event, type: 'issues', url: githubIssueUrl, action: 'closed' });
        expect(await count()).toBe(2);
        expect((await teamStore.getOrgTeamIssueDetail(alice.id, orgId, issue.id)).issue.status).toBe('in_review');
    });

    it('never starts rejected work or accepts late consent', async () => {
        const issue = await propose();
        const decide = (decision: 'reject' | 'approve') => teamStore.decideIssueExecution(bob.id, orgId, issue.id, issue.executionRequestId!, decision);
        expect(await decide('reject')).toMatchObject({ status: 'open', assigneeAgentId: null });
        await expect(decide('approve')).rejects.toMatchObject({ status: 409 });
        expect(await db.orgRoomDispatch.count({ where: { roomId: issue.linkedRoomId! } })).toBe(0);
    });
    // Optional because server-only installations do not install the CLI's tsx dependency.
    it.runIf(process.env.VH_TEST_ORG_WORKER === '1')('runs both real claim endpoints and callbacks through the CLI worker', async () => {
        const { default: fastify } = await import('fastify');
        const { serializerCompiler, validatorCompiler } = await import('fastify-type-provider-zod');
        const { orgRoutes } = await import('@/app/api/routes/orgRoutes');
        const token = randomBytes(24).toString('hex');
        const owner = randomBytes(24).toString('hex');
        const app = fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        app.decorate('authenticate', async (request: any) => {
            const auth = request.headers.authorization;
            if (auth !== 'Bearer ' + token && auth !== 'Bearer ' + owner) throw new Error('Unknown fixture');
            request.userId = bob.id;
            request.authLoginSessionId = auth === 'Bearer ' + owner ? 'test-human' : undefined;
        });
        orgRoutes(app as any);
        const run = promisify(execFile);
        const checkout = realpathSync(mkdtempSync(join(root, 'csv-')));
        await run('git', ['init', '-q', '-b', 'csv-test'], { cwd: checkout });
        const issueSession = await db.session.create({ data: { accountId: bob.id, tag: 'csv-room', metadata: 'enc' } });
        await teamStore.upsertProjectLocalMapping(bob.id, orgId, projectId, {
            machineId: 'mach-bob', localPath: checkout, expectedBranch: 'csv-test',
        });
        await roomStore.updateOrgAgent(bob.id, orgId, feBotId, { directory: checkout });
        const h = await teamStore.createOrgAgentHandoff(alice.id, orgId, { toAgentId: feBotId, fromSessionId: source, intent });
        const issue = await propose();
        try {
            const url = await app.listen({ host: '127.0.0.1', port: 0 });
            for (const [path, payload] of [
                ['handoffs/' + h.id + '/approval', { decision: 'approve_once' }],
                ['issues/' + issue.id + '/execution', { decision: 'approve', requestId: issue.executionRequestId }],
            ] as const) {
                const approve = (credential: string) => app.inject({
                    url: '/v1/orgs/' + orgId + '/' + path, method: 'POST', payload,
                    headers: { authorization: 'Bearer ' + credential },
                });
                expect((await approve(token)).statusCode).toBe(403);
                expect((await approve(owner)).statusCode).toBe(200);
            }
            const byId = await app.inject({
                method: 'GET', url: '/v1/orgs/' + orgId + '/handoffs?handoffId=' + h.id,
                headers: { authorization: 'Bearer ' + owner },
            });
            expect(byId.json().handoffs).toMatchObject([{ id: h.id, fromSessionId: null }]);
            await run(process.execPath, ['--import', 'tsx', 'scripts/org-worker-fixture.mjs', url, checkout, target, issueSession.id], {
                cwd: join(process.cwd(), '../happy-cli'), timeout: 15_000,
                env: { PATH: process.env.PATH, HOME: root, HAPPY_HOME_DIR: join(root, 'cli'), ORG_FIXTURE_TOKEN: token },
            });
            expect((await teamStore.getOrgTeamIssueDetail(alice.id, orgId, issue.id)).issue).toMatchObject({
                status: 'in_review', prUrl: 'https://github.com/example/csv/pull/91',
            });
            expect(await db.orgRoomDispatch.count({ where: { roomId: issue.linkedRoomId! } })).toBe(1);
            expect((await teamStore.listOrgAgentHandoffs(alice.id, orgId)).find(row => row.id === h.id)).toMatchObject({
                status: 'completed', resultSummary, resultSessionId: null,
            });
            expect(await db.sessionMessage.count({ where: { sessionId: source, localId: 'org-handoff-result-' + h.id } })).toBe(1);
        } finally {
            await app.close();
        }
    }, 25_000);

    it('keeps a private escalation private even for unrelated organization admins', async () => {
        await orgStore.updateOrgMember(alice.id, orgId, carol.id, { role: 'admin' });
        try {
            const h = await teamStore.createOrgAgentHandoff(alice.id, orgId, {
                toAgentId: feBotId, intent: 'Internal forecast', verifiedFacts: 'Private details',
            });
            const { roomId } = await teamStore.escalateHandoffToRoom(alice.id, orgId, h.id);
            const detail = await roomStore.getOrgRoomDetail(bob.id, roomId);
            expect(JSON.stringify(detail)).not.toMatch(/Internal forecast|Private details/);
            expect((await roomStore.listOrgRooms(carol.id, orgId)).some(r => r.id === roomId)).toBe(false);
            await expect(roomStore.getOrgRoomDetail(carol.id, roomId)).rejects.toMatchObject({ status: 403 });
            await teamStore.decideOrgAgentHandoffApproval(bob.id, orgId, h.id, { decision: 'reject' });
        } finally {
            await orgStore.updateOrgMember(alice.id, orgId, carol.id, { role: 'member' });
        }
    });

    it('routes one explicit question through approval, then posts a single answer without linking execution history', async () => {
        const room = await roomStore.createOrgRoom(alice.id, orgId, {
            name: 'Approval in room', teamId: infraTeamId, agentIds: [feBotId],
        });
        const msg = await roomStore.postOrgRoomMessage(alice.id, room.id, { body: '@exporter What changed?' });
        expect(msg.dispatches).toEqual([]);
        const incoming = await teamStore.listOrgAgentHandoffs(bob.id, orgId, { role: 'incoming', status: 'pending_approval' });
        const h = incoming.find(row => row.linkedRoomId === room.id)!;
        expect(h).toMatchObject({ effectiveTier: 'readonly', mode: 'room', intent: msg.message.body });
        await expect(teamStore.decideOrgAgentHandoffApproval(carol.id, orgId, h.id, { decision: 'approve_once' }))
            .rejects.toMatchObject({ status: 403 });
        await teamStore.decideOrgAgentHandoffApproval(bob.id, orgId, h.id, { decision: 'approve_once' });
        await expect(teamStore.decideOrgAgentHandoffApproval(bob.id, orgId, h.id, { decision: 'approve_once' }))
            .rejects.toMatchObject({ status: 409 });
        expect(await teamStore.claimOrgAgentHandoffs(bob.id, 'mach-bob', 3)).toEqual([]);
        expect(await teamStore.claimOrgAgentHandoffs(bob.id, 'mach-bob', 4)).toMatchObject([{ handoffId: h.id }]);
        const reply = () => teamStore.completeOrgAgentHandoff(bob.id, h.id, { status: 'completed', resultSummary: 'Answered', resultSessionId: target });
        await reply();
        await reply();
        const answers = (await roomStore.getOrgRoomDetail(alice.id, room.id)).messages.filter(m => m.senderKind === 'agent');
        expect(answers).toMatchObject([{ replyToMessageId: msg.message.id, body: 'Answered', linkedSessionId: null }]);
    });

    it('ends pending room requests visibly and once when intake freezes', async () => {
        const room = await roomStore.createOrgRoom(alice.id, orgId, {
            name: 'Withdrawn', teamId: infraTeamId, agentIds: [feBotId],
        });
        const msg = await roomStore.postOrgRoomMessage(alice.id, room.id, { body: '@exporter Explain the status' });
        try {
            await teamStore.updateOrgSecuritySettings(alice.id, orgId, { freezeExternalHandoffs: true });
            await teamStore.updateOrgSecuritySettings(alice.id, orgId, { freezeExternalHandoffs: true });
            const detail = await roomStore.getOrgRoomDetail(alice.id, room.id);
            expect(detail.messages.filter(m => m.replyToMessageId === msg.message.id && m.body.includes('已取消'))).toHaveLength(1);
        } finally {
            await teamStore.updateOrgSecuritySettings(alice.id, orgId, { freezeExternalHandoffs: false });
        }
    });

    it('never routes provider mentions to a namesake unless explicitly selected', async () => {
        for (const name of ['GitHub', 'GitLab']) {
            const handle = name.toLowerCase();
            const agent = await roomStore.createOrgAgent(alice.id, orgId, { handle, displayName: name, machineIds: ['mach-alice'] });
            const room = await roomStore.createOrgRoom(alice.id, orgId, { name: 'Test ' + name, agentIds: [agent.id] });
            const body = '@' + name + ' status';
            await expect(roomStore.postOrgRoomMessage(alice.id, room.id, { body })).rejects.toMatchObject({ code: 'choose_code_provider_or_member' });
            expect(await db.orgRoomDispatch.count({ where: { roomId: room.id } })).toBe(0);
            for (const query of ['@' + name + ' demo/hidden#1', body + ' @' + name + ' demo/hidden#1']) {
                await expect(roomStore.postOrgRoomMessage(alice.id, room.id, {
                    body: query, mentionTargets: [{ kind: 'agent', id: agent.id, displayName: name, handle }],
                })).rejects.toMatchObject({ code: 'choose_code_provider_or_member' });
            }
            const explicit = await roomStore.postOrgRoomMessage(alice.id, room.id, {
                body, mentionTargets: [{ kind: 'agent', id: agent.id, displayName: name, handle }],
            });
            expect(explicit.dispatches).toMatchObject([{ agentId: agent.id }]);
            await roomStore.cancelOrgRoomDispatch(alice.id, room.id, explicit.dispatches[0].id);
        }
    });

    it('allows only explicit time-limited guests without granting team access', async () => {
        const room = await roomStore.createOrgRoom(alice.id, orgId, { name: 'Guest room', teamId: infraTeamId });
        await expect(roomStore.addOrgRoomParticipant(bob.id, room.id, { kind: 'human', accountId: carol.id }))
            .rejects.toMatchObject({ status: 403 });
        await roomStore.addOrgRoomParticipant(alice.id, room.id, { kind: 'human', accountId: carol.id });
        await roomStore.markOrgRoomRead(carol.id, room.id);
        await expect(roomStore.addOrgRoomParticipant(carol.id, room.id, { kind: 'agent', agentId: feBotId }))
            .rejects.toMatchObject({ status: 403 });
        await expect(roomStore.cancelOrgRoomDispatch(carol.id, room.id, 'inaccessible')).rejects.toMatchObject({ status: 403 });
        await expect(roomStore.pinOrgRoomMessage(carol.id, room.id, null)).rejects.toMatchObject({ status: 403 });
        await expect(teamStore.listOrgTeamIssues(carol.id, orgId, { teamId: infraTeamId })).rejects.toMatchObject({ status: 403 });
        const { activeGranteeIds, resolveSessionAccess } = await import('@/app/session/sessionShares');
        const session = await db.session.create({ data: { accountId: alice.id, metadata: 'enc', tag: 'members-only' } });
        const posted = await roomStore.postOrgRoomMessage(alice.id, room.id, { body: 'Details', linkedSessionId: session.id });
        expect(await resolveSessionAccess(carol.id, session.id)).toBeNull();
        expect(await activeGranteeIds(session.id)).not.toContain(carol.id);
        expect(await resolveSessionAccess(bob.id, session.id)).toMatchObject({ role: 'viewer' });
        expect(await activeGranteeIds(session.id)).toContain(bob.id);
        await db.orgRoomMessage.update({ where: { id: posted.message.id }, data: { deletedAt: new Date() } });
        expect(await activeGranteeIds(session.id)).not.toContain(bob.id);
        await db.orgRoomParticipant.updateMany({ where: { roomId: room.id, accountId: carol.id }, data: { guestUntil: new Date(0) } });
        await expect(roomStore.getOrgRoomDetail(carol.id, room.id)).rejects.toMatchObject({ status: 403 });
    });

    it('cancels external work permanently on freeze and revokes both read receipts and live recipients on transfer', async () => {
        const { activeGranteeIds, resolveSessionAccess } = await import('@/app/session/sessionShares');
        const { dispatchDeviceEventPush } = await import('@/app/push/pushDispatch');
        const sender = await db.orgAgent.findFirstOrThrow({ where: { orgId, handle: 'sender' } });
        await roomStore.updateOrgAgent(alice.id, orgId, sender.id, { acceptMode: 'auto' });
        const room = await roomStore.createOrgRoom(alice.id, orgId, { name: 'Transfer', teamId: infraTeamId, agentIds: [sender.id] });
        const read = await roomStore.createOrgRoom(alice.id, orgId, { name: 'Only read', teamId: infraTeamId });
        await roomStore.markOrgRoomRead(bob.id, read.id);
        const ask = () => roomStore.postOrgRoomMessage(bob.id, room.id, { body: '@sender update?' });
        const frozen = await ask();
        expect(frozen.dispatches).toHaveLength(1);
        await teamStore.updateOrgSecuritySettings(alice.id, orgId, { freezeExternalHandoffs: true });
        await teamStore.updateOrgSecuritySettings(alice.id, orgId, { freezeExternalHandoffs: false });
        expect(await roomStore.claimOrgRoomDispatches(alice.id, 'mach-alice', 4)).toEqual([]);
        await ask();
        expect(await roomStore.claimOrgRoomDispatches(alice.id, 'mach-alice', 3)).toEqual([]);
        const [job] = await roomStore.claimOrgRoomDispatches(alice.id, 'mach-alice', 4);
        const session = await db.session.create({ data: { accountId: alice.id, metadata: 'enc', tag: 'transfer' } });
        await roomStore.bindOrgRoomDispatchSession(alice.id, job.dispatchId, session.id, 'mach-alice');
        await roomStore.completeOrgRoomDispatch(alice.id, job.dispatchId, { replyBody: 'Earlier' });
        expect(await activeGranteeIds(session.id)).toContain(bob.id);
        expect(await resolveSessionAccess(bob.id, session.id)).toMatchObject({ role: 'viewer' });
        const direct = await teamStore.createOrgAgentHandoff(bob.id, orgId, { teamId: infraTeamId, toAgentId: sender.id, intent });
        await teamStore.claimOrgAgentHandoffs(alice.id, 'mach-alice', 4);
        await ask();
        await teamStore.removeOrgTeamMember(alice.id, orgId, infraTeamId, bob.id);
        expect(await roomStore.claimOrgRoomDispatches(alice.id, 'mach-alice', 4)).toEqual([]);
        await expect(roomStore.getOrgRoomDetail(bob.id, read.id)).rejects.toMatchObject({ status: 403 });
        await expect(ask()).rejects.toMatchObject({ status: 403 });
        expect(await resolveSessionAccess(bob.id, session.id)).toBeNull();
        expect(await activeGranteeIds(session.id)).not.toContain(bob.id);
        const late = await teamStore.completeOrgAgentHandoff(alice.id, direct.id, { status: 'completed', resultSummary: 'Confidential' });
        expect(late).toMatchObject({ status: 'cancelled', resultSummary: null });
        await roomStore.addOrgRoomParticipant(alice.id, read.id, { kind: 'human', accountId: bob.id });
        await orgStore.updateOrgMember(alice.id, orgId, bob.id, { status: 'suspended' });
        emitEphemeral.mockClear();
        vi.mocked(dispatchDeviceEventPush).mockClear();
        await roomStore.postOrgRoomMessage(alice.id, read.id, { body: 'After suspension' });
        await expect(roomStore.getOrgRoomDetail(bob.id, read.id)).rejects.toMatchObject({ status: 403 });
        expect(emitEphemeral.mock.calls.some(([e]) => e.userId === bob.id)).toBe(false);
        expect(dispatchDeviceEventPush).not.toHaveBeenCalledWith(expect.objectContaining({ userId: bob.id }));
    });
});
