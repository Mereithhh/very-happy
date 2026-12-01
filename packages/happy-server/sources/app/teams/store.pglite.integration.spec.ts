import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { PrismaClient } from '@prisma/client';
import type * as Store from './store';

describe('agent teams persistent transactions and scoped credentials', () => {
    const parent = join(homedir(), 'code/github/skills/tmp/agent-teams-tests');
    mkdirSync(parent, { recursive: true });
    const root = mkdtempSync(join(parent, 'db-'));
    let db: PrismaClient; let store: typeof Store; let accountId: string; let machineId: string; let sessionId: string;
    beforeAll(async () => {
        process.env.VH_AGENT_TEAMS_ENABLED = 'true';
        process.env.DB_PROVIDER = 'pglite'; process.env.PGLITE_DIR = join(root, 'db');
        process.env.HANDY_MASTER_SECRET = 'team-integration-test-only';
        const { runMigrations } = await import('../../standalone');
        await runMigrations({ pgliteDir: process.env.PGLITE_DIR, migrationsDir: join(process.cwd(), 'prisma/migrations') });
        ({ db } = await import('@/storage/db'));
        const { initEncrypt } = await import('@/modules/encrypt'); await initEncrypt();
        store = await import('./store');
        accountId = (await db.account.create({ data: { publicKey: crypto.randomUUID() } })).id;
        machineId = crypto.randomUUID();
        await db.machine.create({ data: { id: machineId, accountId, metadata: 'metadata' } });
        sessionId = (await db.session.create({ data: { accountId, tag: crypto.randomUUID(), metadata: 'metadata' } })).id;
    }, 60000);
    // B-730: a session leads or works in one live team, so every test binds its own.
    beforeEach(async () => { sessionId = (await db.session.create({ data: { accountId, tag: crypto.randomUUID(), metadata: 'metadata' } })).id; });
    afterAll(async () => { await db?.$disconnect(); rmSync(root, { recursive: true, force: true }); });
    it('B-1006: move-machine moves the team to another computer of the account; that daemon lists it, the old one does not', async () => {
        const team = await store.createTeam(accountId, { name: 'Move', machineId, requestId: 'move-create', launch: { goal: 'Train', directory: '/repo', assistant: 'claude' } });
        await expect(store.actOnTeam(team.id, { accountId }, { requestId: 'move-foreign', action: { type: 'move-machine', machineId: 'not-mine' } })).rejects.toMatchObject({ code: 'machine_not_found' });
        const other = crypto.randomUUID();
        await db.machine.create({ data: { id: other, accountId, metadata: 'metadata' } });
        const moved = await store.actOnTeam(team.id, { accountId }, { requestId: 'move-1', action: { type: 'move-machine', machineId: other, directory: '/home/me/repo' } });
        expect(moved.team.machineId).toBe(other);
        expect(moved.operation).toMatchObject({ machineId: other, type: 'spawn', status: 'pending', directory: '/home/me/repo', machineMove: true });
        expect((await store.listTeams(accountId, other)).map(t => t.id)).toContain(team.id);
        expect((await store.listTeams(accountId, machineId)).map(t => t.id)).not.toContain(team.id);
        const row = await db.$queryRaw<{ machineId: string }[]>`SELECT "machineId" FROM "AgentTeam" WHERE "id"=${team.id}`;
        expect(row[0].machineId).toBe(other);
        const claimed = await store.actOnTeam(team.id, { accountId }, { requestId: 'move-claim', action: { type: 'claim-operation', operationId: moved.operation!.id, machineId: other, teamLaunchVersion: 1 } });
        expect(claimed.credential).toBeTruthy();
        // Frees the account's live-team slot for later tests.
        await store.actOnTeam(team.id, { accountId }, { requestId: 'move-archive', action: { type: 'archive' } });
    });
    it('creates idempotently and rejects cross-account reads', async () => {
        const input = { name: 'T', machineId, requestId: 'create-1' };
        const t = await store.createTeam(accountId, input);
        expect((await store.createTeam(accountId, input)).id).toBe(t.id);
        expect((await store.readTeam(t.id, { accountId })).permissionMode).toBe('bypassPermissions');
        await expect(store.readTeam(t.id, { accountId: 'someone-else' })).rejects.toMatchObject({ code: 'team_not_found' });
    });
    it('atomically creates one lead, goal, and operation and compares the full launch on retry', async () => {
        const input = { name: 'Launch', machineId, requestId: 'launch-atomic', launch: { goal: 'Build a page', directory: '/repo', assistant: 'codex' as const, model: 'gpt-5' } };
        const [first, retry] = await Promise.all([store.createTeam(accountId, input), store.createTeam(accountId, input)]);
        expect(retry).toEqual(first);
        expect(first.bots).toHaveLength(1); expect(first.tasks).toHaveLength(1); expect(first.operations).toHaveLength(1);
        expect((await store.readTeam(first.id, { accountId })).operations[0].id).toBe(first.operations[0].id);
        await expect(store.createTeam(accountId, { ...input, launch: { ...input.launch, directory: '/different' } })).rejects.toMatchObject({ code: 'request_id_conflict' });
        await expect(store.createTeam(accountId, { ...input, launch: undefined })).rejects.toMatchObject({ code: 'request_id_conflict' });
    });
    it.each(['claude', 'codex', 'pi-acp'] as const)('persists no-approval startup for %s and preserves explicit choices on retries', async assistant => {
        const input = { name: `Default ${assistant}`, machineId, requestId: `default-${assistant}`, launch: { goal: 'Check the project', directory: '/repo', assistant } };
        const team = await store.createTeam(accountId, input);
        const stored = await store.readTeam(team.id, { accountId });
        expect(stored.permissionMode).toBe('bypassPermissions');
        expect(stored.operations[0]).toMatchObject({ assistant, permissionMode: 'bypassPermissions' });
        await store.actOnTeam(team.id, { accountId }, { requestId: 'delegate-auto', action: { type: 'delegate', goal: 'Check tests', acceptance: ['Tests checked'], directory: '/repo' } });
        expect((await store.readTeam(team.id, { accountId })).operations.at(-1)?.permissionMode).toBe('bypassPermissions');
        await store.actOnTeam(team.id, { accountId }, { requestId: 'choose-approval', action: { type: 'set-permission-mode', permissionMode: 'default' } });
        const retry = await store.createTeam(accountId, input);
        expect(retry.permissionMode).toBe('default');
        expect(retry.operations.every(op => op.permissionMode === 'bypassPermissions')).toBe(true);
        await store.actOnTeam(team.id, { accountId }, { requestId: 'delegate-confirmed', action: { type: 'delegate', goal: 'Review results', acceptance: ['Results reviewed'], directory: '/repo' } });
        expect((await store.readTeam(team.id, { accountId })).operations.at(-1)?.permissionMode).toBe('default');
    });
    it('does not memoize a full member queue and permits the exact claim once capacity increases', async () => {
        const team = await store.createTeam(accountId, { name: 'Queue', machineId });
        await store.actOnTeam(team.id, { accountId }, { requestId: 'limit', action: { type: 'set-defaults', defaults: { maxParallel: 1 } } });
        for (const goal of ['first', 'second']) await store.actOnTeam(team.id, { accountId }, { requestId: goal, action: { type: 'delegate', goal, acceptance: ['a'] } });
        const state = await store.readTeam(team.id, { accountId });
        const claim = (i: number) => ({ requestId: `claim-${i}`, action: { type: 'claim-operation' as const, teamLaunchVersion: 1 as const, operationId: state.operations.find(op => op.taskId === state.tasks[i].id)!.id, machineId } });
        await store.actOnTeam(team.id, { accountId }, claim(0));
        await expect(store.actOnTeam(team.id, { accountId }, claim(1))).rejects.toMatchObject({ code: 'team_parallel_limit' });
        const memo = await db.$queryRaw<Array<{ count: bigint }>>`SELECT count(*) AS count FROM "TeamRequest" WHERE "teamId"=${team.id} AND "requestId"='claim-1'`;
        expect(Number(memo[0].count)).toBe(0);
        await store.actOnTeam(team.id, { accountId }, { requestId: 'increase', action: { type: 'set-defaults', defaults: { maxParallel: 2 } } });
        expect((await store.actOnTeam(team.id, { accountId }, claim(1))).operation?.status).toBe('claimed');
    });
    it('persists one dispatch under concurrent retries and rejects payload replacement', async () => {
        const t = await store.createTeam(accountId, { name: 'Concurrent', machineId });
        const req = { requestId: 'dispatch', action: { type: 'delegate' as const, goal: 'g', acceptance: ['a'] } };
        const results = await Promise.all([store.actOnTeam(t.id, { accountId }, req), store.actOnTeam(t.id, { accountId }, req)]);
        expect(results[0].team.tasks[0].id).toBe(results[1].team.tasks[0].id);
        expect((await store.readTeam(t.id, { accountId })).operations).toHaveLength(1);
        await expect(store.actOnTeam(t.id, { accountId }, { ...req, action: { ...req.action, goal: 'changed' } })).rejects.toMatchObject({ code: 'request_id_conflict' });
    });
    it('commits independent concurrent mutations without lost updates', async () => {
        const t = await store.createTeam(accountId, { name: 'CAS', machineId });
        await Promise.all(['a', 'b'].map(requestId => store.actOnTeam(t.id, { accountId }, { requestId, action: { type: 'delegate', goal: requestId, acceptance: ['a'] } })));
        const saved = await store.readTeam(t.id, { accountId });
        expect(saved.tasks.map(task => task.goal).sort()).toEqual(['a', 'b']); expect(saved.version).toBe(2);
    });
    it('scopes opaque credentials and preserves same-request recovery without public secrets', async () => {
        const t = await store.createTeam(accountId, { name: 'Auth', machineId });
        const req = { requestId: 'join', action: { type: 'join' as const, sessionId, name: 'root' } };
        const joined = await store.actOnTeam(t.id, { accountId }, req);
        const token = joined.credential!.token;
        expect((await store.actOnTeam(t.id, { accountId }, req)).credential!.token).toBe(token);
        expect(JSON.stringify(await store.readTeam(t.id, { accountId }))).not.toContain(token);
        expect((await store.readTeam(t.id, { token })).id).toBe(t.id);
        const other = await store.createTeam(accountId, { name: 'Other', machineId });
        await expect(store.readTeam(other.id, { token })).rejects.toMatchObject({ code: 'invalid_team_token' });
        await expect(store.actOnTeam(t.id, { token }, { requestId: 'forge', action: { type: 'join', name: 'evil', sessionId } })).rejects.toMatchObject({ code: 'owner_required' });
        await store.actOnTeam(t.id, { accountId }, { requestId: 'rebind', action: { type: 'join', name: 'root', sessionId, botId: joined.credential!.botId } });
        expect((await store.readTeam(t.id, { token })).bots[0].generation).toBe(1);
    });
    it('rejects team credentials at generic account API authentication', async () => {
        const t = await store.createTeam(accountId, { name: 'Route auth', machineId });
        const joined = await store.actOnTeam(t.id, { accountId }, { requestId: 'join', action: { type: 'join', sessionId, name: 'root' } });
        const { auth } = await import('@/app/auth/auth'); await auth.init();
        const { default: fastify } = await import('fastify');
        const { enableAuthentication } = await import('@/app/api/utils/enableAuthentication');
        const app = fastify(); enableAuthentication(app as any);
        app.get('/account-test', { preHandler: (app as any).authenticate }, async () => ({ ok: true }));
        const response = await app.inject({ method: 'GET', url: '/account-test', headers: { authorization: `Bearer ${joined.credential!.token}` } });
        expect(response.statusCode).toBe(401);
        await app.close();
    });
    it('is disabled by default; B-502: the switch is server-wide and a leftover account allowlist is ignored', async () => {
        delete process.env.VH_AGENT_TEAMS_ENABLED;
        await expect(store.listTeams(accountId)).rejects.toMatchObject({ code: 'teams_disabled' });
        process.env.VH_AGENT_TEAMS_ENABLED = 'true'; process.env.VH_AGENT_TEAMS_ACCOUNT_IDS = 'different-account';
        await expect(store.listTeams(accountId)).resolves.toBeDefined();
        delete process.env.VH_AGENT_TEAMS_ACCOUNT_IDS;
    });

    it('requires the previous session to stop before rebinding a bot', async () => {
        const t = await store.createTeam(accountId, { name: 'Rebind', machineId });
        const joined = await store.actOnTeam(t.id, { accountId }, { requestId: 'join', action: { type: 'join', name: 'Root', sessionId } });
        const successor = await db.session.create({ data: { accountId, tag: crypto.randomUUID(), metadata: 'metadata' } });
        const request = { requestId: 'rebind', action: { type: 'join' as const, name: 'Root', sessionId: successor.id, botId: joined.credential!.botId } };
        await expect(store.actOnTeam(t.id, { accountId }, request)).rejects.toMatchObject({ code: 'old_session_still_active' });
        await db.session.update({ where: { id: sessionId }, data: { active: false } });
        expect((await store.actOnTeam(t.id, { accountId }, request)).team.bots[0].sessionId).toBe(successor.id);
        await expect(store.readTeam(t.id, { token: joined.credential!.token })).rejects.toMatchObject({ code: 'invalid_team_token' });
        await db.session.update({ where: { id: sessionId }, data: { active: true } });
    });

    it('archives inactive teams without losing history or idempotent receipts', async () => {
        const team = await store.createTeam(accountId, { name: 'Archive', machineId });
        const archive = { requestId: 'archive', action: { type: 'archive' as const } };
        const archived = await store.actOnTeam(team.id, { accountId }, archive);
        expect(archived.team.archivedAt).toBeTypeOf('number');
        expect((await store.listTeams(accountId)).some(t => t.id === team.id)).toBe(false);
        expect((await store.listTeams(accountId, machineId)).some(t => t.id === team.id)).toBe(false);
        expect((await store.readTeam(team.id, { accountId })).archivedAt).toBe(archived.team.archivedAt);
        expect((await store.actOnTeam(team.id, { accountId }, archive)).team.archivedAt).toBe(archived.team.archivedAt);
        await expect(store.actOnTeam(team.id, { accountId }, { requestId: 'after-archive', action: { type: 'delegate', goal: 'g', acceptance: ['a'] } })).rejects.toMatchObject({ code: 'team_archived' });
    });
    it('keeps archived in-flight operations visible to the owning daemon', async () => {
        const team = await store.createTeam(accountId, {name:'Archive in flight', machineId});
        const delegated = await store.actOnTeam(team.id,{accountId},{requestId:'delegate',action:{type:'delegate',goal:'g',acceptance:['a']}});
        const operationId = delegated.team.operations[0].id;
        await store.actOnTeam(team.id,{accountId},{requestId:'claim',action:{type:'claim-operation',operationId,machineId,teamLaunchVersion:1}});
        await store.actOnTeam(team.id,{accountId},{requestId:'archive',action:{type:'archive'}});
        expect((await store.listTeams(accountId)).some(t => t.id === team.id)).toBe(false);
        expect((await store.listTeams(accountId,machineId)).some(t => t.id === team.id)).toBe(true);
    });
    it('counts only active teams toward the creation quota', async () => {
        const isolated = (await db.account.create({ data: { publicKey: crypto.randomUUID() } })).id;
        const machine = crypto.randomUUID();
        await db.machine.create({ data: { id: machine, accountId: isolated, metadata: 'metadata' } });
        const teams = [];
        for (let i = 0; i < 32; i++) teams.push(await store.createTeam(isolated, { name: `Team ${i}`, machineId: machine }));
        await expect(store.createTeam(isolated, { name: 'Over quota', machineId: machine })).rejects.toMatchObject({ code: 'team_limit' });
        await store.actOnTeam(teams[0].id, { accountId: isolated }, { requestId: 'archive', action: { type: 'archive' } });
        expect((await store.createTeam(isolated, { name: 'Replacement', machineId: machine })).id).toBeTruthy();
    });

    it('returns the stable delegated task id after later unrelated changes', async () => {
        const team = await store.createTeam(accountId, { name: 'Task receipt', machineId });
        const request = { requestId: 'delegation', action: { type: 'delegate' as const, goal: 'first', acceptance: ['a'] } };
        const first = await store.actOnTeam(team.id, { accountId }, request);
        await store.actOnTeam(team.id, { accountId }, { requestId: 'other', action: { type: 'delegate', goal: 'second', acceptance: ['a'] } });
        const retry = await store.actOnTeam(team.id, { accountId }, request);
        expect(first.taskId).toBe(first.team.tasks[0].id); expect(retry.taskId).toBe(first.taskId); expect(retry.team.tasks).toHaveLength(2);
    });
    it('advances schedules atomically under duplicate polls and keeps machine/account isolation', async () => {
        const team = await store.createTeam(accountId, { name: 'Schedules', machineId });
        const joined = await store.actOnTeam(team.id, { accountId }, { requestId: 'join', action: { type: 'join', name: 'Root', sessionId } });
        const request = { requestId: 'schedule', action: { type: 'schedule-create' as const, botId: joined.credential!.botId, name: 'Once', body: 'Inspect', runAt: Date.now() - 1000 } };
        const made = await store.actOnTeam(team.id, { token: joined.credential!.token }, request);
        expect((await store.actOnTeam(team.id, { token: joined.credential!.token }, request)).scheduleId).toBe(made.scheduleId);
        const polls = await Promise.all([store.tickTeamSchedules(accountId, machineId), store.tickTeamSchedules(accountId, machineId)]);
        expect(polls.reduce((sum, p) => sum + p.fired, 0)).toBe(1);
        const saved = await store.readTeam(team.id, { accountId }); expect(saved.messages).toHaveLength(1); expect(saved.schedules![0].fireCount).toBe(1);
        expect((await store.tickTeamSchedules(accountId, machineId)).fired).toBe(0);
        await expect(store.tickTeamSchedules('other-account', machineId)).rejects.toMatchObject({ code: 'machine_not_found' });
        const otherMachine = crypto.randomUUID(); await db.machine.create({ data: { id: otherMachine, accountId, metadata: 'metadata' } });
        expect((await store.tickTeamSchedules(accountId, otherMachine)).fired).toBe(0);
    });
    it('bounds persisted schedule history without pruning ordinary task messages', async () => {
        // Seed the retention boundary, then exercise the real tick/ACK transaction.
        // Replaying 70 periods here tested the same branch repeatedly and scanned every
        // earlier fixture Team; under full-suite load it timed out and leaked a clock spy.
        const retentionAccountId = (await db.account.create({ data: { publicKey: crypto.randomUUID() } })).id;
        const retentionMachineId = crypto.randomUUID();
        await db.machine.create({ data: { id: retentionMachineId, accountId: retentionAccountId, metadata: 'metadata' } });
        const retentionSessionId = (await db.session.create({ data: { accountId: retentionAccountId, tag: crypto.randomUUID(), metadata: 'metadata' } })).id;
        const owner = { accountId: retentionAccountId };
        const team = await store.createTeam(retentionAccountId, { name: 'Retention', machineId: retentionMachineId });
        const joined = await store.actOnTeam(team.id, owner, { requestId: 'join', action: { type: 'join', name: 'Root', sessionId: retentionSessionId } });
        const botId = joined.credential!.botId;
        await store.actOnTeam(team.id, owner, { requestId: 'normal', action: { type: 'delegate', goal: 'Normal retained', acceptance: ['a'], assigneeBotId: botId } });
        const made = await store.actOnTeam(team.id, owner, { requestId: 'schedule', action: { type: 'schedule-create', botId, name: 'Repeated', body: 'Inspect', runAt: 1, intervalMs: 60000 } });
        const scheduleId = made.scheduleId!;
        const schedules = JSON.stringify([{ ...made.team.schedules![0], fireCount: 64 }]);
        await db.$executeRaw`UPDATE "AgentTeam" SET "state"=jsonb_set("state", '{schedules}', ${schedules}::jsonb) WHERE "id"=${team.id}`;
        await db.$executeRaw`INSERT INTO "TeamMessage" ("id", "teamId", "state")
            SELECT ${scheduleId} || '-' || i, ${team.id}, jsonb_build_object('id', ${scheduleId} || '-' || i, 'taskId', null, 'scheduleId', ${scheduleId}::text, 'senderBotId', null, 'recipientBotId', ${botId}::text, 'body', 'historical reminder', 'deliveredAt', i, 'createdAt', i)
            FROM generate_series(1, 64) i`;
        expect((await store.tickTeamSchedules(retentionAccountId, retentionMachineId)).fired).toBe(1);
        const current = await store.readTeam(team.id, owner);
        const messageId = current.schedules![0].pendingMessageId!;
        expect(messageId).toBe(`${scheduleId}-65`);
        await store.actOnTeam(team.id, owner, { requestId: 'ack-boundary', action: { type: 'message-delivered', messageId, recipientBotId: botId, generation: 1, sessionId: retentionSessionId } });
        const saved = await store.readTeam(team.id, owner);
        expect(saved.schedules![0].fireCount).toBe(65);
        expect(saved.messages.filter(m => m.scheduleId)).toHaveLength(64);
        expect(saved.messages.some(m => m.id === `${scheduleId}-1`)).toBe(false);
        expect(saved.messages.some(m => !m.scheduleId && m.body.includes('Normal retained'))).toBe(true);
    });

    it('does not recreate a schedule when its idempotent receipt outlives bounded terminal history', async () => {
        const team = await store.createTeam(accountId, { name: 'Schedule history', machineId });
        const joined = await store.actOnTeam(team.id, { accountId }, { requestId: 'join', action: { type: 'join', name: 'Root', sessionId } });
        const firstRequest = { requestId: 'first-schedule', action: { type: 'schedule-create' as const, botId: joined.credential!.botId, name: 'First', body: 'Inspect', runAt: Date.now() + 60000 } };
        const made = await store.actOnTeam(team.id, { accountId }, firstRequest);
        const firstId = made.scheduleId!;
        const cancelled = await store.actOnTeam(team.id, { accountId }, { requestId: 'cancel-first', action: { type: 'schedule-cancel', scheduleId: firstId, version: 1 } });
        const first = { ...cancelled.team.schedules![0], finishedAt: 1 };
        const historical = [first, ...Array.from({ length: 63 }, (_, index) => ({ ...first, id: crypto.randomUUID(), name: `Historical ${index}`, finishedAt: index + 2 }))];
        const state = JSON.stringify(historical);
        await db.$executeRaw`UPDATE "AgentTeam" SET "state"=jsonb_set("state", '{schedules}', ${state}::jsonb) WHERE "id"=${team.id}`;
        const newest = await store.actOnTeam(team.id, { accountId }, { requestId: 'newest', action: { ...firstRequest.action, name: 'Newest' } });
        await store.actOnTeam(team.id, { accountId }, { requestId: 'cancel-newest', action: { type: 'schedule-cancel', scheduleId: newest.scheduleId!, version: 1 } });
        const retry = await store.actOnTeam(team.id, { accountId }, firstRequest);
        expect(retry.scheduleId).toBe(firstId); expect(retry.scheduleRecordRetained).toBe(false);
        expect(retry.team.schedules).toHaveLength(64); expect(retry.team.schedules!.every(s => s.status === 'cancelled')).toBe(true);
    });

    it('B-769: a member idle wakes the lead only after a long unsubmitted stretch, once under duplicate polls', async () => {
        const team = await store.createTeam(accountId, { name: 'Idle digest', machineId });
        const lead = await store.actOnTeam(team.id, { accountId }, { requestId: 'join-lead', action: { type: 'join', name: 'Lead', sessionId } });
        const memberSession = (await db.session.create({ data: { accountId, tag: crypto.randomUUID(), metadata: 'metadata' } })).id;
        const member = await store.actOnTeam(team.id, { accountId }, { requestId: 'join-member', action: { type: 'join', name: 'Member', sessionId: memberSession } });
        const leadToken = { token: lead.credential!.token };
        await store.actOnTeam(team.id, leadToken, { requestId: 'delegate', action: { type: 'delegate', goal: 'g', acceptance: ['a'], assigneeBotId: member.credential!.botId } });
        await store.actOnTeam(team.id, { accountId }, { requestId: 'idle', action: { type: 'session-event', sessionId: memberSession, event: 'idle' } });
        const toLead = async () => (await store.readTeam(team.id, { accountId })).messages.filter(m => m.recipientBotId === lead.credential!.botId);
        expect(await toLead()).toHaveLength(0);
        expect((await store.readTeam(team.id, leadToken)).idleMembers?.map(m => m.name)).toEqual(['Member']);
        expect((await store.tickTeamSchedules(accountId, machineId)).errors).toEqual([]);
        expect(await toLead()).toHaveLength(0);
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            vi.setSystemTime(Date.now() + 31 * 60_000);
            await Promise.all([store.tickTeamSchedules(accountId, machineId), store.tickTeamSchedules(accountId, machineId)]);
            await store.tickTeamSchedules(accountId, machineId);
        } finally { vi.useRealTimers(); }
        const woken = await toLead();
        expect(woken).toHaveLength(1);
        expect(woken[0]).toMatchObject({ source: 'system', deliveredAt: null });
        expect(woken[0].body).toMatch(/^Agent Member: idle for 31 min\./);
    });
    it('B-769b: a member idle 4 h before its new task is not escalated on the new attempt; 30 min of it is, once', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            const H4 = 4 * 60 * 60_000; const M30 = 30 * 60_000;
            const team = await store.createTeam(accountId, { name: 'Idle reset', machineId });
            const lead = await store.actOnTeam(team.id, { accountId }, { requestId: 'join-lead', action: { type: 'join', name: 'Lead', sessionId } });
            const leadToken = { token: lead.credential!.token }; const leadId = lead.credential!.botId;
            const read = () => store.readTeam(team.id, { accountId });
            const toLead = async () => (await read()).messages.filter(m => m.recipientBotId === leadId);
            const tick = async () => { await Promise.all([store.tickTeamSchedules(accountId, machineId), store.tickTeamSchedules(accountId, machineId)]); };
            const finish = async (key: string) => {
                const t = (await read()).tasks.find(x => x.status === 'running')!;
                await store.actOnTeam(team.id, { accountId }, { requestId: `submit-${key}`, action: { type: 'submit', taskId: t.id, attemptId: t.currentAttemptId, goalVersion: 1, result: 'ok' } });
                await store.actOnTeam(team.id, leadToken, { requestId: `accept-${key}`, action: { type: 'accept', taskId: t.id, attemptId: t.currentAttemptId, goalVersion: 1 } });
            };
            const op = async (key: string, sessionId?: string) => {
                const o = (await read()).operations.find(x => x.status === 'pending')!;
                const { team: claimed } = await store.actOnTeam(team.id, { accountId }, { requestId: `claim-${key}`, action: { type: 'claim-operation', operationId: o.id, machineId, teamLaunchVersion: 1 } });
                const claimId = claimed.operations.find(x => x.id === o.id)!.claimId!;
                await store.actOnTeam(team.id, { accountId }, { requestId: `complete-${key}`, action: { type: 'complete-operation', operationId: o.id, machineId, claimId, ...(sessionId ? { sessionId } : {}) } });
            };

            // Path 1, the incident: a bound member, idle 4 h after its previous task, gets a new one.
            const qaSession = (await db.session.create({ data: { accountId, tag: crypto.randomUUID(), metadata: 'metadata' } })).id;
            const qa = (await store.actOnTeam(team.id, { accountId }, { requestId: 'join-qa', action: { type: 'join', name: 'QA', sessionId: qaSession } })).credential!.botId;
            await store.actOnTeam(team.id, leadToken, { requestId: 'qa-1', action: { type: 'delegate', goal: 'first', acceptance: ['a'], assigneeBotId: qa } });
            await finish('qa-1');
            await store.actOnTeam(team.id, { accountId }, { requestId: 'qa-idle', action: { type: 'session-event', sessionId: qaSession, event: 'idle' } });
            vi.setSystemTime(Date.now() + H4);
            await store.actOnTeam(team.id, leadToken, { requestId: 'qa-2', action: { type: 'delegate', goal: 'second', acceptance: ['a'], assigneeBotId: qa } });
            const before = (await toLead()).length;
            await tick();
            expect((await toLead()).length).toBe(before);
            expect((await store.readTeam(team.id, leadToken)).idleMembers).toEqual([]);
            vi.setSystemTime(Date.now() + M30 - 60_000); await tick();
            expect((await toLead()).length).toBe(before);
            vi.setSystemTime(Date.now() + 60_000); await tick(); await tick();
            const woken = (await toLead()).slice(before);
            expect(woken).toHaveLength(1);
            expect(woken[0].body).toMatch(/^Agent QA: idle for 30 min\./);
            await finish('qa-2');

            // Path 2: a managed member whose session was stopped is relaunched for its next task.
            await store.actOnTeam(team.id, leadToken, { requestId: 'w-1', action: { type: 'delegate', goal: 'first', acceptance: ['a'], botName: 'Worker', directory: '/repo' } });
            const w1 = (await db.session.create({ data: { accountId, tag: crypto.randomUUID(), metadata: 'metadata' } })).id;
            await op('w-1', w1);
            const worker = (await read()).bots.find(b => b.name === 'Worker')!.id;
            await finish('w-1');
            await store.actOnTeam(team.id, { accountId }, { requestId: 'w-idle', action: { type: 'session-event', sessionId: w1, event: 'idle' } });
            await op('w-stop');
            vi.setSystemTime(Date.now() + H4);
            await store.actOnTeam(team.id, leadToken, { requestId: 'w-2', action: { type: 'delegate', goal: 'second', acceptance: ['a'], assigneeBotId: worker } });
            const queued = (await toLead()).length;
            await tick();
            expect((await toLead()).length).toBe(queued);
            const w2 = (await db.session.create({ data: { accountId, tag: crypto.randomUUID(), metadata: 'metadata' } })).id;
            await op('w-2', w2);
            await tick();
            expect((await toLead()).length).toBe(queued);
        } finally { vi.useRealTimers(); }
    });
    it('B-775: cleanup failure → re-delegate: a stopped session launches the queued task; a held one is refused with its reason', async () => {
        const team = await store.createTeam(accountId, { name: 'Cleanup failure', machineId });
        const lead = await store.actOnTeam(team.id, { accountId }, { requestId: 'join-lead', action: { type: 'join', name: 'Lead', sessionId } });
        const leadToken = { token: lead.credential!.token };
        const read = () => store.readTeam(team.id, { accountId });
        const daemon = (requestId: string, action: Record<string, unknown>) => store.actOnTeam(team.id, { accountId }, { requestId, action: { machineId, ...action } as never });
        const claimId = async (opId: string) => (await read()).operations.find(o => o.id === opId)!.claimId!;
        const firstLaunch = async (key: string, worker: string | undefined) => {
            const delegated = await store.actOnTeam(team.id, leadToken, { requestId: `d-${key}`, action: { type: 'delegate', goal: key, acceptance: ['a'], ...(worker ? { assigneeBotId: worker } : { botName: `W-${key}` }) } });
            const spawn = (await read()).operations.find(o => o.type === 'spawn' && o.taskId === delegated.taskId)!;
            await daemon(`c-${key}`, { type: 'claim-operation', operationId: spawn.id, teamLaunchVersion: 1 });
            const worktreeSession = (await db.session.create({ data: { accountId, tag: crypto.randomUUID(), metadata: 'metadata' } })).id;
            await daemon(`k-${key}`, { type: 'complete-operation', operationId: spawn.id, claimId: await claimId(spawn.id), sessionId: worktreeSession });
            const t = (await read()).tasks.find(x => x.id === delegated.taskId)!;
            await store.actOnTeam(team.id, { accountId }, { requestId: `s-${key}`, action: { type: 'submit', taskId: t.id, attemptId: t.currentAttemptId, goalVersion: 1, result: 'ok' } });
            await store.actOnTeam(team.id, leadToken, { requestId: `a-${key}`, action: { type: 'accept', taskId: t.id, attemptId: t.currentAttemptId, goalVersion: 1 } });
            const stop = (await read()).operations.find(o => o.type === 'stop' && o.taskId === t.id)!;
            await daemon(`cs-${key}`, { type: 'claim-operation', operationId: stop.id });
            return { bot: t.assigneeBotId, stop: stop.id };
        };
        // QA5 O4 / N1: delegated while the cleanup runs, then the cleanup keeps unmerged work.
        const one = await firstLaunch('one', undefined);
        const queued = await store.actOnTeam(team.id, leadToken, { requestId: 'd-two', action: { type: 'delegate', goal: 'two', acceptance: ['a'], assigneeBotId: one.bot } });
        await daemon('f-one', { type: 'fail-operation', operationId: one.stop, claimId: await claimId(one.stop), error: 'Unmerged work retained on codex/team-x at /wt: 1 commit is not pushed or merged; push or merge, then retry cleanup', sessionStopped: true });
        const spawn = (await read()).operations.find(o => o.type === 'spawn' && o.taskId === queued.taskId)!;
        expect((await daemon('c-two', { type: 'claim-operation', operationId: spawn.id, teamLaunchVersion: 1 })).operation?.status).toBe('claimed');
        expect((await store.readTeam(team.id, leadToken)).cleanupIssues).toEqual([expect.objectContaining({ botId: one.bot, holdsSession: false })]);
        // An old daemon (no sessionStopped): the next task is refused up front with the reason, nothing recorded.
        const three = await firstLaunch('three', undefined);
        await daemon('f-three', { type: 'fail-operation', operationId: three.stop, claimId: await claimId(three.stop), error: 'Original worktree ownership is unknown; manual reconciliation required' });
        await expect(store.actOnTeam(team.id, leadToken, { requestId: 'd-four', action: { type: 'delegate', goal: 'four', acceptance: ['a'], assigneeBotId: three.bot } }))
            .rejects.toMatchObject({ code: 'bot_cleanup_failed', status: 409, details: { botId: three.bot, operationId: three.stop, cleanupError: 'Original worktree ownership is unknown; manual reconciliation required' } });
        const memo = await db.$queryRaw<Array<{ count: bigint }>>`SELECT count(*) AS count FROM "TeamRequest" WHERE "teamId"=${team.id} AND "requestId"='d-four'`;
        expect(Number(memo[0].count)).toBe(0);
        const issues = (await store.readTeam(team.id, leadToken)).cleanupIssues!;
        expect(issues.find(i => i.botId === three.bot)).toMatchObject({ holdsSession: true, hint: expect.stringContaining('owner') });
        expect((await read()).messages.filter(m => m.body.startsWith('Cleanup of '))).toHaveLength(2);
    });
    it('withholds schedule messages from daemons without the delivery capability', async () => {
        const { default: fastify } = await import('fastify');
        const { serializerCompiler, validatorCompiler } = await import('fastify-type-provider-zod');
        const { teamRoutes } = await import('@/app/api/routes/teamRoutes');
        const app = fastify(); app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler);
        app.decorate('authenticate', async (request: any) => { request.userId = accountId; }); teamRoutes(app as any);
        const legacy = await app.inject({ method: 'GET', url: `/v1/teams/operations?machineId=${machineId}` });
        expect(legacy.statusCode).toBe(200);
        expect(legacy.json().operations.every((op: any) => !op.teamLaunchVersion)).toBe(true);
        expect(legacy.json().teams.flatMap((t: any) => t.messages).every((m: any) => !m.scheduleId)).toBe(true);
        const current = await app.inject({ method: 'GET', url: `/v1/teams/operations?machineId=${machineId}&schedulesVersion=1` });
        expect(current.statusCode).toBe(200);
        expect(current.json().teams.flatMap((t: any) => t.messages).some((m: any) => m.scheduleId)).toBe(true);
        const launchCapable = await app.inject({ method: 'GET', url: `/v1/teams/operations?machineId=${machineId}&teamLaunchVersion=1` });
        expect(launchCapable.json().operations.some((op: any) => op.teamLaunchVersion === 1)).toBe(true);
        await app.close();
    });

    it('B-945: through the real routes, a lead with open delegations cannot submit; only the owner of this team may relaunch it', async () => {
        const { default: fastify } = await import('fastify');
        const { serializerCompiler, validatorCompiler } = await import('fastify-type-provider-zod');
        const { teamRoutes } = await import('@/app/api/routes/teamRoutes');
        const app = fastify(); app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler);
        // A signed-in person unless the test says machine (owner guard, B-927a).
        app.decorate('authenticate', async (request: any) => { request.userId = request.headers['x-test-account'] ?? accountId; if (!request.headers['x-test-machine']) request.authLoginSessionId = 'login'; }); teamRoutes(app as any);
        try {
            const team = await store.createTeam(accountId, { name: 'Revive', machineId, launch: { goal: 'Ship', directory: '/repo', assistant: 'claude' } });
            const daemon = (requestId: string, action: Record<string, unknown>) => store.actOnTeam(team.id, { accountId }, { requestId, action: { machineId, ...action } as never });
            const read = () => store.readTeam(team.id, { accountId });
            const leadSpawn = team.operations[0];
            const claimed = await daemon('c-lead', { type: 'claim-operation', operationId: leadSpawn.id, teamLaunchVersion: 1 });
            const leadToken = claimed.credential!.token;
            await daemon('k-lead', { type: 'complete-operation', operationId: leadSpawn.id, claimId: claimed.operation!.claimId!, sessionId, workingDirectory: '/wt/lead' });
            await store.actOnTeam(team.id, { token: leadToken }, { requestId: 'd-1', action: { type: 'delegate', goal: 'one', acceptance: ['a'], botName: 'W' } });
            const root = (await read()).tasks[0];
            const lead = (await read()).bots[0];
            const agent = (requestId: string, action: Record<string, unknown>) => app.inject({ method: 'POST', url: `/v1/teams/${team.id}/agent`, headers: { 'x-happy-team-token': leadToken }, payload: { requestId, action } });
            const asOwner = (requestId: string, action: Record<string, unknown>, account?: string, machine = false) => app.inject({ method: 'POST', url: `/v1/teams/${team.id}/actions`, headers: { ...(account ? { 'x-test-account': account } : {}), ...(machine ? { 'x-test-machine': '1' } : {}) }, payload: { requestId, action } });
            const submit = await agent('s-root', { type: 'submit', taskId: root.id, attemptId: root.currentAttemptId, goalVersion: 1, result: 'done' });
            expect(submit.statusCode).toBe(409);
            expect(submit.json()).toMatchObject({ error: 'owned_tasks_unfinished', openTasks: 1, queued: 1, hint: expect.stringContaining('you delegated') });
            // The lead's own scoped credential cannot relaunch anyone.
            const scoped = await agent('r-agent', { type: 'revive-lead', botId: lead.id });
            expect(scoped.statusCode).toBe(403);
            expect(scoped.json().error).toBe('owner_required');
            // Another account cannot even see the team.
            const other = (await db.account.create({ data: { publicKey: crypto.randomUUID() } })).id;
            const foreign = await asOwner('r-foreign', { type: 'revive-lead', botId: lead.id }, other);
            expect(foreign.statusCode).toBe(404);
            expect(foreign.json().error).toBe('team_not_found');
            // The owner's machine token (a daemon / terminal) is not the person (owner guard, enforce by default).
            const machineToken = await asOwner('r-machine', { type: 'revive-lead', botId: lead.id }, undefined, true);
            expect(machineToken.statusCode).toBe(403);
            expect(machineToken.json().error).toBe('owner_login_required');
            // The owner is refused while the lead is online, with the count.
            const online = await asOwner('r-online', { type: 'revive-lead', botId: lead.id });
            expect(online.statusCode).toBe(409);
            expect(online.json()).toEqual({ error: 'lead_online', openTasks: 1 });
            expect((await read()).bots[0].generation).toBe(lead.generation);
            // An old server would answer this action 400 (unknown type); the new route validates it.
            const invalid = await asOwner('r-bad', { type: 'revive-lead' });
            expect(invalid.statusCode).toBe(400);
        } finally { await app.close(); }
    });

    it('B-962: through the real routes, agents cannot archive; the person archives (recorded) and restores — conflicts named, compacted tasks taken back', async () => {
        const { default: fastify } = await import('fastify');
        const { serializerCompiler, validatorCompiler } = await import('fastify-type-provider-zod');
        const { teamRoutes } = await import('@/app/api/routes/teamRoutes');
        const app = fastify(); app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler);
        app.decorate('authenticate', async (request: any) => { request.userId = accountId; if (!request.headers['x-test-machine']) request.authLoginSessionId = 'login'; }); teamRoutes(app as any);
        try {
            const team = await store.createTeam(accountId, { name: 'Restore', machineId, launch: { goal: 'Ship', directory: '/repo', assistant: 'claude' } });
            const daemon = (requestId: string, action: Record<string, unknown>) => store.actOnTeam(team.id, { accountId, machine: true }, { requestId, action: { machineId, ...action } as never });
            const read = () => store.readTeam(team.id, { accountId });
            const claimed = await daemon('c-lead', { type: 'claim-operation', operationId: team.operations[0].id, teamLaunchVersion: 1 });
            const leadToken = claimed.credential!.token;
            await daemon('k-lead', { type: 'complete-operation', operationId: team.operations[0].id, claimId: claimed.operation!.claimId!, sessionId, workingDirectory: '/wt/lead' });
            const memberSession = (await db.session.create({ data: { accountId, tag: crypto.randomUUID(), metadata: 'metadata' } })).id;
            const d1 = await store.actOnTeam(team.id, { token: leadToken }, { requestId: 'd-1', action: { type: 'delegate', goal: 'one', acceptance: ['a'], botName: 'W' } });
            const spawn = (await read()).operations.find(o => o.taskId === d1.taskId)!;
            const c1 = await daemon('c-w', { type: 'claim-operation', operationId: spawn.id, teamLaunchVersion: 1 });
            await daemon('k-w', { type: 'complete-operation', operationId: spawn.id, claimId: c1.operation!.claimId!, sessionId: memberSession, workingDirectory: '/wt/w' });
            const d2 = await store.actOnTeam(team.id, { token: leadToken }, { requestId: 'd-2', action: { type: 'delegate', goal: 'two', acceptance: ['a'], botName: 'Q' } });
            const post = (url: string, payload: Record<string, unknown>, headers: Record<string, string> = {}) => app.inject({ method: 'POST', url, headers, payload });
            const asOwner = (requestId: string, action: Record<string, unknown>, machine = false) => post(`/v1/teams/${team.id}/actions`, { requestId, action }, machine ? { 'x-test-machine': '1' } : {});
            // The lead's credential (what `team_*` tools carry) and the machine token (`teams exit`) are refused, with the way out.
            const byAgent = await post(`/v1/teams/${team.id}/agent`, { requestId: 'a-1', action: { type: 'archive', keepLeadSession: true } }, { 'x-happy-team-token': leadToken });
            expect(byAgent.statusCode).toBe(403);
            expect(byAgent.json()).toMatchObject({ error: 'owner_required', hint: expect.stringContaining('退出团队模式') });
            const byMachine = await asOwner('a-2', { type: 'archive', keepLeadSession: true, source: 'cli' }, true);
            expect(byMachine.statusCode).toBe(403);
            expect(byMachine.json()).toMatchObject({ error: 'owner_login_required', hint: expect.stringContaining('Web') });
            expect((await read()).archivedAt).toBeUndefined();
            // The person on the Web exits team mode.
            const exit = await asOwner('a-3', { type: 'archive', keepLeadSession: true, source: 'web' });
            expect(exit.statusCode).toBe(200);
            let state = await read();
            expect(state.archive).toMatchObject({ source: 'web', by: 'owner-login', keepLeadSession: true });
            const stop = state.operations.find(o => o.type === 'stop')!;
            const cs = await daemon('c-stop', { type: 'claim-operation', operationId: stop.id });
            await daemon('k-stop', { type: 'complete-operation', operationId: stop.id, claimId: cs.operation!.claimId! });
            // 「最近归档」 lists it; the plain list does not.
            const list = await app.inject({ method: 'GET', url: '/v1/teams?restorable=1' });
            expect(list.json().teams.some((t: any) => t.id === team.id)).toBe(true);
            expect((await app.inject({ method: 'GET', url: '/v1/teams' })).json().teams.some((t: any) => t.id === team.id)).toBe(false);
            // Before B-962 compaction could have moved a cancelled task to the archive: simulate it.
            const row = await db.agentTeam.findUniqueOrThrow({ where: { id: team.id } });
            const moved = (row.state as any).tasks.find((t: any) => t.id === d2.taskId);
            await db.$executeRaw`INSERT INTO "TeamArchive" ("teamId","kind","id","state") VALUES (${team.id}, 'task', ${moved.id}, ${JSON.stringify(moved)}::jsonb)`;
            await db.agentTeam.update({ where: { id: team.id }, data: { state: { ...(row.state as any), tasks: (row.state as any).tasks.filter((t: any) => t.id !== moved.id) } } });
            // The member's conversation is in another live team now: restore names it, takes nothing.
            const other = await store.createTeam(accountId, { name: 'Other', machineId });
            await store.actOnTeam(other.id, { accountId }, { requestId: 'o-join', action: { type: 'join', name: 'Other lead', sessionId: memberSession } });
            expect((await asOwner('r-m', { type: 'restore' }, true)).statusCode).toBe(403);
            const conflict = await asOwner('r-1', { type: 'restore' });
            expect(conflict.statusCode).toBe(409);
            const w = state.bots.find(b => b.name === 'W')!;
            expect(conflict.json()).toMatchObject({ error: 'restore_conflict', conflicts: [{ botId: w.id, botName: 'W', teamName: 'Other', sessionId: memberSession }] });
            expect((await read()).archivedAt).toBeDefined();
            const restored = await asOwner('r-2', { type: 'restore', skipBotIds: [w.id] });
            expect(restored.statusCode, JSON.stringify(restored.json())).toBe(200);
            state = await read();
            expect(state.archivedAt).toBeUndefined();
            expect(state.tasks.find(t => t.id === d1.taskId)!.status).toBe('queued');
            expect(state.tasks.find(t => t.id === d2.taskId)!.status).toBe('queued');
            const ops = state.operations.filter(o => o.restoreVersion === 1);
            expect(ops.find(o => o.botId === w.id)!.resumeSessionId).toBeUndefined();
            expect(ops.find(o => o.botId === state.bots[0].id)!.resumeSessionId).toBe(sessionId);
            expect(await db.$queryRaw`SELECT 1 FROM "TeamArchive" WHERE "teamId"=${team.id} AND "id"=${moved.id}`).toEqual([]);
            // The other team keeps its session.
            expect((await store.readTeam(other.id, { accountId })).bots[0].sessionId).toBe(memberSession);
            // Only a daemon that runs restore launches sees them.
            const poll = async (q: string) => (await app.inject({ method: 'GET', url: `/v1/teams/operations?machineId=${machineId}&teamLaunchVersion=1${q}` })).json().operations.filter((o: any) => o.restoreVersion === 1).length;
            expect(await poll('')).toBe(0);
            expect(await poll('&teamRestoreVersion=1')).toBe(ops.length);
            await store.actOnTeam(other.id, { accountId }, { requestId: 'o-archive', action: { type: 'archive' } });
            await store.actOnTeam(team.id, { accountId }, { requestId: 'r-archive-again', action: { type: 'archive' } });
        } finally { await app.close(); }
    });

    it('B-966: a Team past 2000 messages still fires its schedule, next to a healthy one', async () => {
        const makeScheduled = async (name: string) => {
            const team = await store.createTeam(accountId, { name, machineId });
            const lead = (await db.session.create({ data: { accountId, tag: crypto.randomUUID(), metadata: 'metadata' } })).id;
            const joined = await store.actOnTeam(team.id, { accountId }, { requestId: 'join', action: { type: 'join', name: 'Root', sessionId: lead } });
            await store.actOnTeam(team.id, { accountId }, { requestId: 'schedule', action: { type: 'schedule-create', name: 'Due', botId: joined.credential!.botId, body: 'Inspect', runAt: 1 } });
            return team;
        };
        const full = await makeScheduled('At message capacity');
        await db.$executeRaw`INSERT INTO "TeamMessage" ("id", "teamId", "state")
            SELECT ${full.id} || '-' || i, ${full.id}, jsonb_build_object('id', ${full.id} || '-' || i, 'taskId', 'retained-task', 'senderBotId', null, 'recipientBotId', 'unused', 'body', 'retained', 'deliveredAt', null, 'createdAt', 1)
            FROM generate_series(1, 2000) i`;
        const healthy = await makeScheduled('Healthy after capacity failure');
        const outcome = await store.tickTeamSchedules(accountId, machineId);
        expect(outcome.errors).toEqual([]);
        expect(outcome.fired).toBe(2);
        expect((await store.readTeam(healthy.id, { accountId })).messages).toHaveLength(1);
        const fullAfter = await store.readTeam(full.id, { accountId });
        expect(fullAfter.schedules![0].fireCount).toBe(1);
        expect(fullAfter.messages.length).toBeGreaterThan(2000);
    });

    describe('B-730: a session belongs to at most one live team', () => {
        const join = (teamId: string, requestId: string, sid: string, extra: { transfer?: true } = {}) =>
            store.actOnTeam(teamId, { accountId }, { requestId, action: { type: 'join', name: 'Lead', sessionId: sid, ...extra } });
        it('refuses create and join for a session bound in another live team, naming that team and team_delegate', async () => {
            const home = await store.createTeam(accountId, { name: 'atlas-pay-ops', machineId, sessionId });
            await join(home.id, 'join-home', sessionId);
            const refusal = { code: 'session_in_other_team', status: 409, details: { teamId: home.id, teamName: 'atlas-pay-ops' } };
            await expect(store.createTeam(accountId, { name: 'atlas-pay', machineId, requestId: 'self-create', sessionId })).rejects.toMatchObject(refusal);
            // A pre-B-730 CLI sends no sessionId, only the session it inherits its project from.
            await expect(store.createTeam(accountId, { name: 'atlas-pay', machineId, requestId: 'old-cli', project: { inheritFromSessionId: sessionId } })).rejects.toMatchObject(refusal);
            const [created] = await db.$queryRaw<{ count: bigint }[]>`SELECT count(*) AS count FROM "AgentTeam" WHERE "accountId"=${accountId} AND "state"->>'name'='atlas-pay'`;
            expect(Number(created.count)).toBe(0);
            const other = await store.createTeam(accountId, { name: 'Other', machineId });
            const error = await join(other.id, 'join-other', sessionId).catch(e => e);
            expect(error).toMatchObject(refusal);
            expect(error.details.message).toContain('team_delegate');
            expect(error.details.message).toContain('atlas-pay-ops');
            // Nothing was recorded: the same request can be retried once the owner decides.
            const memo = await db.$queryRaw<{ count: bigint }[]>`SELECT count(*) AS count FROM "TeamRequest" WHERE "teamId"=${other.id} AND "requestId"='join-other'`;
            expect(Number(memo[0].count)).toBe(0);
            // Re-joining the team it already belongs to stays idempotent.
            expect((await join(home.id, 'join-home-again', sessionId)).credential?.botId).toBe(home.bots[0]?.id ?? (await store.readTeam(home.id, { accountId })).bots[0].id);
        });
        it('lets the owner transfer after confirming: old binding released, revoked and marked transferred', async () => {
            const home = await store.createTeam(accountId, { name: 'Home', machineId });
            const joined = await join(home.id, 'join-home', sessionId);
            const oldToken = joined.credential!.token;
            const next = await store.createTeam(accountId, { name: 'Next', machineId, sessionId, transfer: true });
            const moved = await join(next.id, 'join-next', sessionId, { transfer: true });
            expect(moved.team.bots.find(b => b.sessionId === sessionId)?.root).toBe(true);
            const old = (await store.readTeam(home.id, { accountId })).bots[0];
            expect(old.sessionId).toBeNull();
            expect(old.previousSessionIds).toContain(sessionId);
            expect(old.transferredTo).toMatchObject({ teamId: next.id, sessionId });
            expect(old.generation).toBe(2);
            await expect(store.readTeam(home.id, { token: oldToken })).rejects.toMatchObject({ code: 'stale_agent' });
        });
        it('never blocks on an archived team', async () => {
            const old = await store.createTeam(accountId, { name: 'Archived', machineId });
            await join(old.id, 'join-old', sessionId);
            await store.actOnTeam(old.id, { accountId }, { requestId: 'archive', action: { type: 'archive' } });
            const next = await store.createTeam(accountId, { name: 'Fresh', machineId, sessionId });
            expect((await join(next.id, 'join-fresh', sessionId)).credential?.botId).toBeTruthy();
            expect((await store.readTeam(old.id, { accountId })).bots[0].sessionId).toBe(sessionId);
        });
    });

    describe('B-822 compaction', () => {
        const act = (teamId: string, requestId: string, action: Parameters<typeof store.actOnTeam>[2]['action']) => store.actOnTeam(teamId, { accountId }, { requestId, action });
        it('moves closed work to TeamArchive after 24 h; open work, undelivered messages and the repository spawn stay', async () => {
            const team = await store.createTeam(accountId, { name: 'Compaction', machineId });
            await act(team.id, 'join', { type: 'join', name: 'Lead', sessionId });
            const workerSession = (await db.session.create({ data: { accountId, tag: crypto.randomUUID(), metadata: 'metadata' } })).id;
            let state = (await act(team.id, 'delegate-a', { type: 'delegate', goal: 'A', acceptance: ['a'], directory: '/repo' })).team;
            const spawn = state.operations.at(-1)!;
            const taskA = state.tasks.at(-1)!;
            state = (await act(team.id, 'claim-a', { type: 'claim-operation', operationId: spawn.id, machineId, teamLaunchVersion: 1 })).team;
            state = (await act(team.id, 'complete-a', { type: 'complete-operation', operationId: spawn.id, machineId, claimId: state.operations.find(o => o.id === spawn.id)!.claimId!, sessionId: workerSession })).team;
            state = (await act(team.id, 'message-a', { type: 'message', taskId: taskA.id, body: 'hi' })).team;
            const delivered = state.messages.at(-1)!;
            const worker = state.bots.find(b => b.id === spawn.botId)!;
            await act(team.id, 'deliver-a', { type: 'message-delivered', messageId: delivered.id, recipientBotId: worker.id, generation: worker.generation, sessionId: workerSession });
            await act(team.id, 'submit-a', { type: 'submit', taskId: taskA.id, attemptId: taskA.currentAttemptId, goalVersion: 1, result: 'done' });
            state = (await act(team.id, 'accept-a', { type: 'accept', taskId: taskA.id, attemptId: taskA.currentAttemptId, goalVersion: 1 })).team;
            const stop = state.operations.at(-1)!;
            state = (await act(team.id, 'claim-stop', { type: 'claim-operation', operationId: stop.id, machineId })).team;
            await act(team.id, 'complete-stop', { type: 'complete-operation', operationId: stop.id, machineId, claimId: state.operations.find(o => o.id === stop.id)!.claimId! });
            state = (await act(team.id, 'delegate-b', { type: 'delegate', goal: 'B', acceptance: ['b'], directory: '/repo' })).team;
            const taskB = state.tasks.at(-1)!;
            state = (await act(team.id, 'message-b', { type: 'message', taskId: taskB.id, body: 'waiting' })).team;
            const undelivered = state.messages.at(-1)!;
            const archived = async () => (await db.$queryRaw<{ kind: string; id: string }[]>`SELECT "kind","id" FROM "TeamArchive" WHERE "teamId"=${team.id} ORDER BY "kind","id"`);
            await act(team.id, 'early', { type: 'set-defaults', defaults: { maxParallel: 3 } });
            expect(await archived()).toEqual([]); // closed only minutes ago
            const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 25 * 60 * 60 * 1000);
            try {
                state = (await act(team.id, 'later', { type: 'set-defaults', defaults: { maxParallel: 4 } })).team;
            } finally { later.mockRestore(); }
            const kinds = await archived();
            expect(kinds).toEqual(expect.arrayContaining([{ kind: 'task', id: taskA.id }, { kind: 'message', id: delivered.id }, { kind: 'operation', id: stop.id }]));
            expect(kinds.some(k => k.id === spawn.id || k.id === taskB.id || k.id === undelivered.id)).toBe(false);
            const live = await store.readTeam(team.id, { accountId });
            expect(live.tasks.map(t => t.id)).toEqual([taskB.id]);
            expect(live.messages.map(m => m.id)).toContain(undelivered.id);
            expect(live.messages.map(m => m.id)).not.toContain(delivered.id);
            expect(live.operations.map(o => o.id)).toContain(spawn.id);
            expect(live.operations.map(o => o.id)).not.toContain(stop.id);
            expect(live.compacted).toMatchObject({ tasks: 1, operations: 1 });
            expect(live.capacity?.metrics.tasks).toEqual({ used: 1, limit: 200 });
            const rows = await db.$queryRaw<{ count: bigint }[]>`SELECT count(*) AS count FROM "TeamMessage" WHERE "id"=${delivered.id}`;
            expect(Number(rows[0].count)).toBe(0);
        });
        it('unblocks a team already over 2 MB (the incident) on its next write, in one transaction', async () => {
            const team = await store.createTeam(accountId, { name: 'Incident', machineId });
            await act(team.id, 'join', { type: 'join', name: 'Lead', sessionId });
            const loaded = await store.readTeam(team.id, { accountId });
            const lead = loaded.bots[0];
            const old = Date.now() - 3 * 24 * 60 * 60 * 1000;
            const pad = 'x'.repeat(1000);
            const tasks = Array.from({ length: 169 }, (_, i) => ({ id: `t${i}`, parentTaskId: null, goal: `goal ${i} ${pad}${pad}`, acceptance: ['a'], goalVersion: 1, ownerBotId: lead.id, assigneeBotId: 'w', status: i < 160 ? 'done' : 'running', attempts: [{ id: `a${i}`, botId: 'w', generation: 1, goalVersion: 1, status: i < 160 ? 'accepted' : 'running', result: i < 160 ? pad : null }], currentAttemptId: `a${i}`, cleanup: i < 160 ? 'done' : 'none' }));
            const worker = { id: 'w', name: 'Worker', root: false, managed: true, sessionId: null, generation: 1, assistant: 'claude', directory: '/repo' };
            const { state: stored } = await store.teamStoreTesting.load(db as any, team.id, accountId);
            await db.$executeRaw`UPDATE "AgentTeam" SET "state"=${JSON.stringify({ ...stored, messages: undefined, operations: undefined, projectId: undefined, bots: [...stored.bots, worker], tasks })}::jsonb WHERE "id"=${team.id}`;
            for (let i = 0; i < 996; i++) {
                const taskId = `t${i % 169}`;
                const open = i % 169 >= 160;
                const m = { id: `m${i}`, taskId, senderBotId: null, recipientBotId: lead.id, body: pad, deliveredAt: open && i > 990 ? null : old, createdAt: old };
                await db.$executeRaw`INSERT INTO "TeamMessage" ("id","teamId","state") VALUES (${m.id},${team.id},${JSON.stringify(m)}::jsonb)`;
            }
            for (let i = 0; i < 330; i++) {
                const taskId = `t${i % 169}`;
                const o = { id: `o${i}`, teamId: team.id, machineId, taskId, botId: 'w', attemptId: `a${i % 169}`, generation: 1, type: i % 2 ? 'stop' : 'spawn', status: i % 169 >= 160 ? 'claimed' : 'completed', claimId: 'c', claimedAt: old, error: null, sessionId: null, directory: '/repo', assistant: 'claude', prompt: pad, createdAt: old + i };
                await db.$executeRaw`INSERT INTO "TeamOperation" ("id","teamId","state") VALUES (${o.id},${team.id},${JSON.stringify(o)}::jsonb)`;
            }
            const before = await store.readTeam(team.id, { accountId });
            expect(before.capacity!.metrics.bytes.used).toBeGreaterThan(2_000_000);
            const started = Date.now();
            const after = (await act(team.id, 'after-incident', { type: 'message', taskId: 't165', body: 'still working?' })).team;
            expect(Date.now() - started).toBeLessThan(5000);
            expect(after.capacity!.metrics.bytes.used).toBeLessThan(400_000);
            expect(after.tasks.map(t => t.id)).toEqual(Array.from({ length: 9 }, (_, i) => `t${160 + i}`));
            expect(after.operations.filter(o => o.status === 'claimed')).toHaveLength(before.operations.filter(o => o.status === 'claimed').length);
            expect(after.operations.find(o => o.id === 'o0')).toBeDefined(); // the worker's repository spawn
            expect(after.messages.filter(m => m.deliveredAt === null).map(m => m.id)).toEqual([...before.messages.filter(m => m.deliveredAt === null).map(m => m.id), after.messages.at(-1)!.id]);
            const archivedRows = await db.$queryRaw<{ kind: string; count: bigint }[]>`SELECT "kind", count(*) AS count FROM "TeamArchive" WHERE "teamId"=${team.id} GROUP BY "kind" ORDER BY "kind"`;
            expect(Object.fromEntries(archivedRows.map(r => [r.kind, Number(r.count)]))).toEqual({ message: after.compacted!.messages, operation: after.compacted!.operations, task: 160 });
        });
        it('B-959b: reads order an open task\'s merged conversation by time; an old undelivered live message is not pushed after the archive', async () => {
            const team = await store.createTeam(accountId, { name: 'Order', machineId });
            await act(team.id, 'join', { type: 'join', name: 'Lead', sessionId });
            const { state: stored } = await store.teamStoreTesting.load(db as any, team.id, accountId);
            const lead = stored.bots[0];
            const old = Date.now() - 3 * 24 * 60 * 60 * 1000;
            const root = { id: 'root', parentTaskId: null, goal: 'Run the project', acceptance: ['a'], goalVersion: 1, ownerBotId: null, assigneeBotId: lead.id, status: 'running', attempts: [{ id: 'ra', botId: lead.id, generation: lead.generation, goalVersion: 1, status: 'running', result: null }], currentAttemptId: 'ra', cleanup: 'none' };
            await db.$executeRaw`UPDATE "AgentTeam" SET "state"=${JSON.stringify({ ...stored, messages: undefined, operations: undefined, projectId: undefined, tasks: [root] })}::jsonb WHERE "id"=${team.id}`;
            const ids = Array.from({ length: 80 }, (_, i) => `o${String(i).padStart(4, '0')}`);
            const rows = ids.map((id, i) => ({ id, taskId: 'root', senderBotId: null, recipientBotId: lead.id, body: 'b', deliveredAt: old + i * 10, createdAt: old + i * 10 }));
            rows.push({ id: 'ou0010', taskId: 'root', senderBotId: null, recipientBotId: lead.id, body: 'b', deliveredAt: null as any, createdAt: old + 105 });
            for (const m of rows) await db.$executeRaw`INSERT INTO "TeamMessage" ("id","teamId","state") VALUES (${m.id},${team.id},${JSON.stringify(m)}::jsonb)`;
            const after = (await act(team.id, 'order-write', { type: 'message', taskId: 'root', body: 'new' })).team;
            const archived = await db.$queryRaw<{ count: bigint }[]>`SELECT count(*) AS count FROM "TeamArchive" WHERE "teamId"=${team.id} AND "kind"='message'`;
            expect(Number(archived[0].count)).toBe(30); // o0000..o0029; ou0010 stays live (undelivered)
            const expected = [...ids.slice(0, 11), 'ou0010', ...ids.slice(11)];
            const rootIds = (t: { messages: { id: string; taskId: string | null }[] }) => t.messages.filter(m => m.taskId === 'root').map(m => m.id);
            for (const read of [after, await store.readTeam(team.id, { accountId }), (await store.listTeams(accountId)).find(t => t.id === team.id)!]) {
                expect(rootIds(read).slice(0, 81)).toEqual(expected);
                expect(rootIds(read)).toHaveLength(82);
            }
        });
        it('B-959: a team over 2 MB of open-task messages writes, archives all but the newest 50 per task, and reads still show them', async () => {
            const team = await store.createTeam(accountId, { name: 'Open incident', machineId });
            const joined = await act(team.id, 'join', { type: 'join', name: 'Lead', sessionId });
            const leadToken = { token: joined.credential!.token };
            const { state: stored } = await store.teamStoreTesting.load(db as any, team.id, accountId);
            const lead = stored.bots[0];
            const old = Date.now() - 3 * 24 * 60 * 60 * 1000;
            const root = { id: 'root', parentTaskId: null, goal: 'Run the project', acceptance: ['a'], goalVersion: 1, ownerBotId: null, assigneeBotId: lead.id, status: 'running', attempts: [{ id: 'ra', botId: lead.id, generation: lead.generation, goalVersion: 1, status: 'running', result: null }], currentAttemptId: 'ra', cleanup: 'none' };
            await db.$executeRaw`UPDATE "AgentTeam" SET "state"=${JSON.stringify({ ...stored, messages: undefined, operations: undefined, projectId: undefined, tasks: [root] })}::jsonb WHERE "id"=${team.id}`;
            const body = 'y'.repeat(1800);
            const ids = Array.from({ length: 1200 }, (_, i) => `m${String(i).padStart(4, '0')}`);
            for (const [i, mid] of ids.entries()) {
                const m = { id: mid, taskId: 'root', senderBotId: null, recipientBotId: lead.id, body, deliveredAt: old + i, createdAt: old + i };
                await db.$executeRaw`INSERT INTO "TeamMessage" ("id","teamId","state") VALUES (${m.id},${team.id},${JSON.stringify(m)}::jsonb)`;
            }
            const before = await store.readTeam(team.id, { accountId });
            expect(before.capacity!.metrics.bytes.used).toBeGreaterThan(2_000_000);
            const after = (await act(team.id, 'after-open-incident', { type: 'message', taskId: 'root', body: 'still there?' })).team;
            expect(after.capacity!.metrics.bytes.used).toBeLessThan(before.capacity!.metrics.bytes.used / 5);
            const liveRows = await db.$queryRaw<{ id: string }[]>`SELECT "id" FROM "TeamMessage" WHERE "teamId"=${team.id} AND "state"->>'taskId'='root' ORDER BY "id"`;
            expect(liveRows.map(r => r.id)).toEqual(expect.arrayContaining(ids.slice(-50)));
            expect(liveRows).toHaveLength(51); // the newest 50 + the new, undelivered one
            const archived = await db.$queryRaw<{ count: bigint }[]>`SELECT count(*) AS count FROM "TeamArchive" WHERE "teamId"=${team.id} AND "kind"='message'`;
            expect(Number(archived[0].count)).toBe(1150);
            // Every read still shows the open task's whole conversation (team_inspect taskId / full, the Web page).
            const rootIds = (t: { messages: { id: string; taskId: string | null }[] }) => t.messages.filter(m => m.taskId === 'root').map(m => m.id);
            expect(rootIds(after).slice(0, 1200)).toEqual(ids);
            expect(rootIds(after)).toHaveLength(1201);
            const ownerRead = await store.readTeam(team.id, { accountId });
            expect(rootIds(ownerRead).slice(0, 1200)).toEqual(ids);
            expect(ownerRead.capacity!.metrics.bytes.used).toBe(after.capacity!.metrics.bytes.used); // capacity is the live record's
            expect(ownerRead.capacity!.metrics.messages.used).toBeLessThan(60);
            expect(rootIds(await store.readTeam(team.id, leadToken)).slice(0, 1200)).toEqual(ids);
            expect(rootIds((await store.listTeams(accountId)).find(t => t.id === team.id)!)).toHaveLength(1201);
            expect(rootIds((await store.listTeams(accountId, machineId)).find(t => t.id === team.id)!)).toHaveLength(51); // daemon poll: live only
            // The next write does not re-insert what the read merged back.
            await act(team.id, 'after-open-incident-2', { type: 'set-defaults', defaults: { maxParallel: 3 } });
            const again = await db.$queryRaw<{ count: bigint }[]>`SELECT count(*) AS count FROM "TeamMessage" WHERE "teamId"=${team.id}`;
            expect(Number(again[0].count)).toBeLessThan(60);
        });
        it('keeps the spawn a waiting stop cleans up when the daemon claims that stop (P1 repro: reused bot, task > 24 h)', async () => {
            const team = await store.createTeam(accountId, { name: 'Reused', machineId });
            await act(team.id, 'join', { type: 'join', name: 'Lead', sessionId });
            const { state: stored } = await store.teamStoreTesting.load(db as any, team.id, accountId);
            const lead = stored.bots[0];
            const s1 = (await db.session.create({ data: { accountId, tag: crypto.randomUUID(), metadata: 'metadata' } })).id;
            const s2 = (await db.session.create({ data: { accountId, tag: crypto.randomUUID(), metadata: 'metadata' } })).id;
            const now = Date.now(); const hour = 60 * 60 * 1000;
            const worker = { id: 'w', name: 'Worker', root: false, managed: true, sessionId: s2, generation: 2, assistant: 'claude', directory: '/wt2' };
            const task = (id: string, closedAt: number, cleanup: string) => ({ id, parentTaskId: null, goal: id, acceptance: ['a'], goalVersion: 1, ownerBotId: lead.id, assigneeBotId: 'w', status: 'done', attempts: [{ id: `${id}-a`, botId: 'w', generation: id === 'A' ? 1 : 2, goalVersion: 1, status: 'accepted', result: 'r' }], currentAttemptId: `${id}-a`, cleanup, closedAt });
            await db.$executeRaw`UPDATE "AgentTeam" SET "state"=${JSON.stringify({ ...stored, messages: undefined, operations: undefined, projectId: undefined, bots: [...stored.bots, worker], tasks: [task('A', now - 90 * hour, 'done'), task('B', now - 60_000, 'pending')] })}::jsonb WHERE "id"=${team.id}`;
            const op = (id: string, taskId: string, type: string, status: string, generation: number, opSession: string, createdAt: number) => ({ id, teamId: team.id, machineId, taskId, botId: 'w', attemptId: `${taskId}-a`, generation, type, status, claimId: status === 'pending' ? null : 'c', claimedAt: status === 'pending' ? null : createdAt, error: null, sessionId: opSession, directory: '/repo', assistant: 'claude', prompt: '', createdAt });
            for (const o of [op('spawn-gen1', 'A', 'spawn', 'completed', 1, s1, now - 100 * hour), op('spawn-gen2', 'B', 'spawn', 'completed', 2, s2, now - 50 * hour), op('stop-B', 'B', 'stop', 'pending', 2, s2, now - 60_000)]) {
                await db.$executeRaw`INSERT INTO "TeamOperation" ("id","teamId","state") VALUES (${o.id},${team.id},${JSON.stringify(o)}::jsonb)`;
            }
            const claimed = await act(team.id, 'claim-stop-b', { type: 'claim-operation', operationId: 'stop-B', machineId });
            expect(claimed.operation?.status).toBe('claimed');
            // worker.ts: exactly one spawn with the stop's (botId, generation, sessionId), or the worktree leaks.
            expect(claimed.team.operations.filter(o => o.type === 'spawn' && o.botId === 'w' && o.generation === 2 && o.sessionId === s2)).toHaveLength(1);
            const archived = await db.$queryRaw<{ id: string }[]>`SELECT "id" FROM "TeamArchive" WHERE "teamId"=${team.id} AND "kind"='operation'`;
            expect(archived.map(r => r.id)).not.toContain('spawn-gen2');
            const { inTx } = await import('@/storage/inTx');
            await expect(inTx(async tx => {
                const row = await store.teamStoreTesting.load(tx, team.id, accountId);
                const next = structuredClone(row.state); next.version++; next.operations = next.operations.filter(o => o.id !== 'spawn-gen2');
                await store.teamStoreTesting.persistTransition(tx, row, next);
            })).rejects.toMatchObject({ code: 'unsafe_operation_prune' });
        });
        it('refuses to drop an undelivered message, an open task or an operation that may still act', async () => {
            const team = await store.createTeam(accountId, { name: 'Guards', machineId });
            await act(team.id, 'join', { type: 'join', name: 'Lead', sessionId });
            const state = (await act(team.id, 'delegate', { type: 'delegate', goal: 'open', acceptance: ['a'], directory: '/repo' })).team;
            await act(team.id, 'message', { type: 'message', taskId: state.tasks.at(-1)!.id, body: 'pending' });
            const { inTx } = await import('@/storage/inTx');
            const drop = (mutate: (team: import('@slopus/happy-wire').TeamState) => void) => inTx(async tx => {
                const row = await store.teamStoreTesting.load(tx, team.id, accountId);
                const next = structuredClone(row.state); next.version++; mutate(next);
                await store.teamStoreTesting.persistTransition(tx, row, next);
            });
            await expect(drop(t => { t.messages = []; })).rejects.toMatchObject({ code: 'unsafe_message_prune' });
            await expect(drop(t => { t.tasks = []; })).rejects.toMatchObject({ code: 'unsafe_task_prune' });
            await expect(drop(t => { t.operations = []; })).rejects.toMatchObject({ code: 'unsafe_operation_prune' });
            const live = await store.readTeam(team.id, { accountId });
            expect([live.tasks.length, live.messages.length, live.operations.length]).toEqual([1, 1, 1]);
        });
    });
});
