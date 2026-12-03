import { isDeepStrictEqual } from 'node:util';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { TEAM_RESTORE_WINDOW_MS, projectAgentProfilesFor, type TeamActionRequest, type TeamResponse, type TeamState, type TeamOperation, type TeamMessage, type TeamLaunch, type TeamProjectChoice } from '@slopus/happy-wire';
import { readDefaults } from '@/app/projects/rules';
import { bindNewTeamProjectTx } from '@/app/projects/store';
import { applyTeamTransitionsTx } from '@/app/attention/store';
import { db } from '@/storage/db';
import { inTx, type Tx } from '@/storage/inTx';
import { encryptString, decryptString } from '@/modules/encrypt';
import { advanceSchedules } from './schedules';
import { escalateIdleMembers, TEAM_IDLE_ESCALATE_MS } from './teamIdle';
import { capacityCrossing, extremeCrossing, TEAM_EXTREME_FACTOR, TEAM_SOFT_LIMITS, compactTeam, messageArchivable, operationArchivable, repositorySpawnIds, taskArchivable, mergeArchivedMessages } from './compaction';
import { requireCapacity } from './errors';
import { machineJoinRefusal, ownerGuardMode } from '@/app/auth/ownerGuard';
import { OWNER_LOGIN_REQUIRED } from '@/app/auth/tokenKind';
import { log, warn, error as logError } from '@/utils/log';
import { renewTeamCredentialTx, TEAM_CREDENTIAL_TTL_MS } from './credentials';
import { adoptLeadAccount, otherTeamBinding, reduceTeam, restoreBots, restoreSessionId, requireTeam, sessionInOtherTeamMessage, teamView, transferSessionOut, TeamError, type TeamActor } from './reducer';

type Principal = { accountId: string; actor: TeamActor; credentialId?: string };
type Row = { id: string; accountId: string; version: number; projectId?: string | null; state: TeamState };
/** B-502: `VH_AGENT_TEAMS_ENABLED` is the only gate; the former `VH_AGENT_TEAMS_ACCOUNT_IDS` allowlist is ignored. */
export function assertTeamsEnabled(_accountId: string) {
    requireTeam(process.env.VH_AGENT_TEAMS_ENABLED === 'true', 'teams_disabled', 404);
}
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const path = (teamId: string, botId: string) => ['teams', teamId, botId, 'credential'];

async function load(tx: Tx, teamId: string, accountId?: string): Promise<Row> {
    const rows = accountId
        ? await tx.$queryRaw<Row[]>`SELECT * FROM "AgentTeam" WHERE "id"=${teamId} AND "accountId"=${accountId}`
        : await tx.$queryRaw<Row[]>`SELECT * FROM "AgentTeam" WHERE "id"=${teamId}`;
    requireTeam(rows[0], 'team_not_found', 404);
    const row = rows[0];
    const ops = await tx.$queryRaw<{ state: TeamOperation }[]>`SELECT "state" FROM "TeamOperation" WHERE "teamId"=${teamId} ORDER BY "createdAt", "id"`;
    const msgs = await tx.$queryRaw<{ state: TeamMessage }[]>`SELECT "state" FROM "TeamMessage" WHERE "teamId"=${teamId} ORDER BY "createdAt", "id"`;
    // B-726: `projectId` lives in its own column; it rides on the view only and is never persisted into `state`.
    row.state = { ...row.state, version: row.version, operations: ops.map(o => o.state), messages: msgs.map(m => m.state), projectId: row.projectId ?? undefined };
    return row;
}
/**
 * B-822: a record missing from `team` is archived (`TeamArchive`) — only when the compaction
 * predicates allow it against the state it leaves; the DELETEs re-check the stored row. Finished
 * schedule messages are still dropped outright (their own retention, schedules.pruneScheduleMessages).
 */
async function persistTransition(tx: Tx, row: Row, team: TeamState): Promise<void> {
    const state = JSON.stringify({ ...team, messages: undefined, operations: undefined, projectId: undefined });
    // B-1006: 「换到另一台电脑」 — the column is what a daemon's poll and schedule tick select by.
    const updated = await tx.$executeRaw`UPDATE "AgentTeam" SET "version"=${team.version},"machineId"=${team.machineId},"state"=${state}::jsonb,"updatedAt"=now() WHERE "id"=${row.id} AND "accountId"=${row.accountId} AND "version"=${row.version}`;
    requireTeam(updated === 1, 'team_version_conflict');
    // B-966: no metric refuses a write any more; crossing a soft limit is logged (once, until it drops below 70%).
    const crossing = capacityCrossing(row.state, team);
    if (crossing) warn({ module: 'teams', teamId: row.id, metrics: crossing.metrics, used: crossing.used, softLimits: TEAM_SOFT_LIMITS }, `team record crossed ${crossing.metrics.join(', ')} soft limit (80%); writes continue, compaction archives closed work`);
    // Bytes before / after from the encodings the diff below makes anyway (records + the state column; `state` of the old row re-encoded once).
    let beforeBytes = JSON.stringify({ ...row.state, messages: undefined, operations: undefined, projectId: undefined }).length;
    let afterBytes = state.length;
    const oldOperations = new Map(row.state.operations.map(op => { const e = JSON.stringify(op); beforeBytes += e.length; return [op.id, e]; }));
    for (const op of team.operations) {
        const encoded = JSON.stringify(op);
        afterBytes += encoded.length;
        if (oldOperations.get(op.id) === encoded) continue;
        await tx.$executeRaw`INSERT INTO "TeamOperation" ("id","teamId","state") VALUES (${op.id},${row.id},${encoded}::jsonb) ON CONFLICT ("id") DO UPDATE SET "state"=EXCLUDED."state"`;
    }
    const oldMessages = new Map(row.state.messages.map(message => { const e = JSON.stringify(message); beforeBytes += e.length; return [message.id, e]; }));
    for (const message of team.messages) {
        const encoded = JSON.stringify(message);
        afterBytes += encoded.length;
        if (oldMessages.get(message.id) === encoded) continue;
        await tx.$executeRaw`INSERT INTO "TeamMessage" ("id","teamId","state") VALUES (${message.id},${row.id},${encoded}::jsonb) ON CONFLICT ("id") DO UPDATE SET "state"=EXCLUDED."state"`;
    }
    const usage = (t: TeamState, bytes: number) => ({ bytes, messages: t.messages.length, operations: t.operations.length, tasks: t.tasks.length });
    const extreme = extremeCrossing(usage(row.state, beforeBytes), usage(team, afterBytes));
    if (extreme.length) logError({ module: 'teams', teamId: row.id, metrics: extreme, used: usage(team, afterBytes), softLimits: TEAM_SOFT_LIMITS, factor: TEAM_EXTREME_FACTOR }, `team record reached ${TEAM_EXTREME_FACTOR}x its ${extreme.join(', ')} soft limit; writes continue but every write and read now scales with this size`);
    // Batched: the first compaction of a team that ran for days moves thousands of rows (10 s transaction budget).
    const archive = async (kind: 'task' | 'message' | 'operation', records: { id: string }[]) => {
        if (!records.length) return;
        const encoded = JSON.stringify(records);
        await tx.$executeRaw`INSERT INTO "TeamArchive" ("teamId","kind","id","state") SELECT ${row.id}, ${kind}, e->>'id', e FROM jsonb_array_elements(${encoded}::jsonb) AS e ON CONFLICT ("teamId","kind","id") DO UPDATE SET "state"=EXCLUDED."state"`;
    };
    const ids = (records: { id: string }[]) => JSON.stringify(records.map(r => r.id));
    const taskIds = new Set(team.tasks.map(t => t.id));
    const tasks = row.state.tasks.filter(old => !taskIds.has(old.id));
    for (const old of tasks) requireTeam(taskArchivable(old, team), 'unsafe_task_prune');
    await archive('task', tasks);
    const repository = repositorySpawnIds(row.state);
    const operationIds = new Set(team.operations.map(o => o.id));
    const operations = row.state.operations.filter(old => !operationIds.has(old.id));
    for (const old of operations) requireTeam(operationArchivable(old, team, repository), 'unsafe_operation_prune');
    if (operations.length) {
        await archive('operation', operations);
        const removed = await tx.$executeRaw`DELETE FROM "TeamOperation" WHERE "teamId"=${row.id} AND "id" IN (SELECT jsonb_array_elements_text(${ids(operations)}::jsonb)) AND ("state"->>'status'='completed' OR ("state"->>'status'='failed' AND "state"->>'error'='task_closed_before_spawn'))`;
        requireTeam(removed === operations.length, 'operation_prune_conflict');
    }
    const messageIds = new Set(team.messages.map(m => m.id));
    const gone = row.state.messages.filter(old => !messageIds.has(old.id));
    for (const old of gone.filter(m => m.scheduleId)) {
        requireTeam(old.deliveredAt !== null || old.cancelledAt !== undefined, 'unsafe_message_prune');
        const removed = await tx.$executeRaw`DELETE FROM "TeamMessage" WHERE "teamId"=${row.id} AND "id"=${old.id} AND "state"->>'scheduleId' IS NOT NULL AND ("state"->>'deliveredAt' IS NOT NULL OR "state"->>'cancelledAt' IS NOT NULL)`;
        requireTeam(removed === 1, 'message_prune_conflict');
    }
    const messages = gone.filter(m => !m.scheduleId);
    for (const old of messages) requireTeam(messageArchivable(old, team), 'unsafe_message_prune');
    if (messages.length) {
        await archive('message', messages);
        const removed = await tx.$executeRaw`DELETE FROM "TeamMessage" WHERE "teamId"=${row.id} AND "id" IN (SELECT jsonb_array_elements_text(${ids(messages)}::jsonb)) AND "state"->>'scheduleId' IS NULL AND ("state"->>'deliveredAt' IS NOT NULL OR "state"->>'cancelledAt' IS NOT NULL)`;
        requireTeam(removed === messages.length, 'message_prune_conflict');
    }
}
/**
 * B-959: compaction archives the older delivered messages of an open task too; reads (team_inspect
 * taskId / full, the Web team page) still show that task's whole conversation. Response only — the
 * reducer, persistTransition and capacity see the live record. Closed tasks' messages stay archived
 * out of view (B-822).
 */
async function withOpenTaskArchive(tx: Tx, state: TeamState): Promise<TeamState> {
    const open = state.tasks.filter(t => t.status !== 'done' && t.status !== 'cancelled').map(t => t.id);
    if (!open.length) return state;
    const rows = await tx.$queryRaw<{ state: TeamMessage }[]>`SELECT "state" FROM "TeamArchive" WHERE "teamId"=${state.id} AND "kind"='message' AND "state"->>'taskId' IN (SELECT jsonb_array_elements_text(${JSON.stringify(open)}::jsonb))`;
    if (!rows.length) return state;
    return { ...state, messages: mergeArchivedMessages(state.messages, rows.map(r => r.state)) };
}
const readView = async (tx: Tx, state: TeamState, actor: TeamActor) => teamView(await withOpenTaskArchive(tx, state), actor, state);
async function principal(tx: Tx, teamId: string, auth: { accountId: string } | { token: string }): Promise<Principal> {
    if ('accountId' in auth) { assertTeamsEnabled(auth.accountId); return { accountId: auth.accountId, actor: { kind: 'owner' } }; }
    requireTeam(auth.token.startsWith('vh_team_'), 'invalid_team_token', 401);
    const tokenHash = hash(auth.token);
    const rows = await tx.$queryRaw<{ id: string; accountId: string; botId: string; generation: number; expiresAt: Date }[]>`
        SELECT c."id", t."accountId", c."botId", c."generation", c."expiresAt" FROM "TeamAgentCredential" c
        JOIN "AgentTeam" t ON t."id"=c."teamId"
        WHERE c."teamId"=${teamId} AND c."tokenHash"=${tokenHash} AND c."revokedAt" IS NULL AND c."expiresAt">now()`;
    requireTeam(rows[0], 'invalid_team_token', 401);
    assertTeamsEnabled(rows[0].accountId);
    // B-944: slide a live credential back to 30 days (same transaction: only a request that succeeds keeps it).
    await renewTeamCredentialTx(tx, { ...rows[0], teamId });
    return { accountId: rows[0].accountId, actor: { kind: 'agent', botId: rows[0].botId, generation: rows[0].generation }, credentialId: rows[0].id };
}
/**
 * B-730: a session leads or works in at most one live team. Without `transfer`
 * a bound session is refused with `session_in_other_team`; with it (the owner
 * confirmed on the Web) the old binding is released and marked transferred in
 * the same transaction. Archived teams never block.
 */
async function guardSessionTeam(tx: Tx, accountId: string, sessionId: string, targetTeamId: string, transfer: boolean): Promise<void> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "AgentTeam" WHERE "accountId"=${accountId} AND "id"<>${targetTeamId} AND "state"->>'archivedAt' IS NULL
        AND EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE("state"->'bots', '[]'::jsonb)) b WHERE b->>'sessionId'=${sessionId})
        ORDER BY "createdAt"`;
    for (const { id } of rows) {
        const row = await load(tx, id, accountId);
        const binding = otherTeamBinding([row.state], sessionId, targetTeamId);
        if (!binding) continue;
        if (!transfer) throw new TeamError('session_in_other_team', 409, { teamId: binding.teamId, teamName: binding.teamName, message: sessionInOtherTeamMessage(binding) });
        await persistTransition(tx, row, transferSessionOut(row.state, sessionId, targetTeamId, Date.now()));
    }
}
/**
 * B-962: tasks and undelivered messages an archive cancelled that compaction already moved to `TeamArchive`
 * (possible before B-962 under record pressure) go back into the state a restore reads. Recorded ids first,
 * else the archive's moment (`closedAt` / `cancelledAt` == `archivedAt`).
 */
async function withRestoreArchive(tx: Tx, state: TeamState): Promise<TeamState> {
    const at = state.archivedAt!;
    const ids = JSON.stringify([...(state.archive?.at === at ? state.archive.restorable?.tasks.map(t => t.id) ?? [] : []), ...(state.archive?.at === at ? state.archive.restorable?.messageIds ?? [] : [])]);
    const rows = await tx.$queryRaw<{ kind: string; state: any }[]>`SELECT "kind","state" FROM "TeamArchive" WHERE "teamId"=${state.id} AND (
        ("kind"='task' AND ("id" IN (SELECT jsonb_array_elements_text(${ids}::jsonb)) OR ("state"->>'closedAt')::numeric=${at}))
        OR ("kind"='message' AND "state"->>'scheduleId' IS NULL AND "state"->'deliveredAt'='null'::jsonb AND ("id" IN (SELECT jsonb_array_elements_text(${ids}::jsonb)) OR ("state"->>'cancelledAt')::numeric=${at})))`;
    if (!rows.length) return state;
    const taskIds = new Set(state.tasks.map(t => t.id)); const messageIds = new Set(state.messages.map(m => m.id));
    const tasks = rows.filter(r => r.kind === 'task' && !taskIds.has(r.state.id)).map(r => r.state as TeamState['tasks'][number]);
    const messages = rows.filter(r => r.kind === 'message' && !messageIds.has(r.state.id)).map(r => r.state as TeamMessage);
    return { ...state, tasks: [...state.tasks, ...tasks], messages: mergeArchivedMessages(state.messages, messages) };
}
/** B-962: a restored member continues its own conversation unless another live team holds it now — then the owner chooses to skip it. */
async function guardRestore(tx: Tx, accountId: string, state: TeamState, skip: Set<string>): Promise<void> {
    const count = await tx.$queryRaw<{ count: bigint }[]>`SELECT count(*) AS count FROM "AgentTeam" WHERE "accountId"=${accountId} AND "state"->>'archivedAt' IS NULL`;
    requireCapacity(Number(count[0].count) < 32, 'team_limit', Number(count[0].count), 32);
    const conflicts: { botId: string; botName: string; root: boolean; sessionId: string; teamId: string; teamName: string }[] = [];
    for (const bot of restoreBots(state)) {
        // B-1006: a member whose conversation stayed on the computer the team moved from starts fresh anyway.
        if (skip.has(bot.id) || bot.transferredTo || bot.machineMovedAt !== undefined) continue;
        const sessionId = restoreSessionId(bot);
        if (!sessionId) continue;
        const rows = await tx.$queryRaw<{ id: string }[]>`
            SELECT "id" FROM "AgentTeam" WHERE "accountId"=${accountId} AND "id"<>${state.id} AND "state"->>'archivedAt' IS NULL
            AND EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE("state"->'bots', '[]'::jsonb)) b WHERE b->>'sessionId'=${sessionId}) ORDER BY "createdAt" LIMIT 1`;
        if (!rows[0]) continue;
        const other = await load(tx, rows[0].id, accountId);
        const binding = otherTeamBinding([other.state], sessionId, state.id);
        if (binding) conflicts.push({ botId: bot.id, botName: bot.name, root: bot.root, sessionId, teamId: binding.teamId, teamName: binding.teamName });
    }
    if (conflicts.length) throw new TeamError('restore_conflict', 409, { conflicts, hint: 'Some conversations of this team are now in another live team. Restore again with those members skipped: each starts a fresh session from its repository, and the other team keeps the original conversation untouched. 部分成员的原会话已在另一个团队里；可跳过它们恢复：这些成员会在原仓库新起会话，原会话不动。' });
}
async function credential(tx: Tx, team: TeamState, botId: string): Promise<{ botId: string; token: string }> {
    const bot = team.bots.find(b => b.id === botId)!;
    const prior = await tx.$queryRaw<{ tokenEnc: string }[]>`SELECT "tokenEnc" FROM "TeamAgentCredential" WHERE "teamId"=${team.id} AND "botId"=${botId} AND "generation"=${bot.generation} AND "revokedAt" IS NULL AND "expiresAt">now() LIMIT 1`;
    if (prior[0]) return { botId, token: decryptString(path(team.id, botId), Buffer.from(prior[0].tokenEnc, 'base64')) };
    await tx.$executeRaw`UPDATE "TeamAgentCredential" SET "revokedAt"=now() WHERE "teamId"=${team.id} AND "botId"=${botId} AND "revokedAt" IS NULL`;
    const token = `vh_team_${randomBytes(32).toString('base64url')}`;
    const tokenHash = hash(token);
    const tokenEnc = Buffer.from(encryptString(path(team.id, botId), token)).toString('base64');
    const credentialId = randomUUID();
    const expiresAt = new Date(Date.now() + TEAM_CREDENTIAL_TTL_MS);
    await tx.$executeRaw`INSERT INTO "TeamAgentCredential" ("id","teamId","botId","generation","tokenHash","tokenEnc","expiresAt") VALUES (${credentialId},${team.id},${botId},${bot.generation},${tokenHash},${tokenEnc},${expiresAt})`;
    return { botId, token };
}
export async function createTeam(accountId: string, input: { name: string; machineId: string; requestId?: string; launch?: TeamLaunch; project?: TeamProjectChoice; sessionId?: string; transfer?: true }): Promise<TeamState> {
    assertTeamsEnabled(accountId);
    return inTx(async tx => {
        requireTeam(await tx.machine.findFirst({ where: { id: input.machineId, accountId }, select: { id: true } }), 'machine_not_found', 404);
        const teamId = input.requestId ? hash(`create:${accountId}:${input.requestId}`) : randomUUID();
        if (input.requestId) {
            const existing = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "AgentTeam" WHERE "id"=${teamId} AND "accountId"=${accountId}`;
            if (existing[0]) {
                const existingTeam = (await load(tx, teamId, accountId)).state;
                requireTeam(existingTeam.name === input.name && existingTeam.machineId === input.machineId && isDeepStrictEqual(existingTeam.creationLaunch, input.launch), 'request_id_conflict');
                return existingTeam;
            }
        }
        // B-730: the leading session (or, from a pre-B-730 CLI, the session it inherits its project from).
        // A transfer is applied by the join that follows, so create only refuses here.
        const leadSessionId = input.sessionId ?? input.project?.inheritFromSessionId;
        if (leadSessionId && !input.transfer) await guardSessionTeam(tx, accountId, leadSessionId, teamId, false);
        const count = await tx.$queryRaw<{ count: bigint }[]>`SELECT count(*) AS count FROM "AgentTeam" WHERE "accountId"=${accountId} AND "state"->>'archivedAt' IS NULL`;
        requireCapacity(Number(count[0].count) < 32, 'team_limit', Number(count[0].count), 32);
        const team: TeamState = { permissionMode: 'bypassPermissions', id: teamId, name: input.name, machineId: input.machineId, version: 0, bots: [], tasks: [], messages: [], operations: [], createdAt: Date.now(), ...(input.launch ? { creationLaunch: input.launch } : {}) };
        const state = JSON.stringify({ ...team, messages: undefined, operations: undefined });
        await tx.$executeRaw`INSERT INTO "AgentTeam" ("id","accountId","machineId","state") VALUES (${team.id},${accountId},${team.machineId},${state}::jsonb)`;
        if (input.launch) {
            const started = reduceTeam(team, { kind: 'owner' }, { type: 'start', launch: input.launch }, { now: Date.now(), id: randomUUID }).team;
            await persistTransition(tx, { id: team.id, accountId, version: 0, state: team }, started);
            if (!input.project) return started;
        }
        if (!input.project) return team;
        // B-726: same transaction, so a retried create (same requestId) returns the team already bound, never a second project.
        await bindNewTeamProjectTx(tx, accountId, team.id, input.project);
        const bound = await load(tx, team.id, accountId);
        // B-850d2: the Lead started before the project defaults landed; same transaction, so no daemon has claimed its spawn.
        const adopted = adoptLeadAccount(bound.state);
        if (!adopted) return bound.state;
        await persistTransition(tx, bound, adopted);
        return { ...adopted, projectId: bound.state.projectId };
    });
}
async function loadMany(tx: Tx, rows: Row[]): Promise<TeamState[]> {
    if (rows.length === 0) return [];
    const teamIdsJson = JSON.stringify(rows.map(r => r.id));
    const [ops, msgs] = await Promise.all([
        tx.$queryRaw<{ teamId: string; state: TeamOperation }[]>`SELECT "teamId", "state" FROM "TeamOperation" WHERE "teamId" IN (SELECT jsonb_array_elements_text(${teamIdsJson}::jsonb)) ORDER BY "createdAt", "id"`,
        tx.$queryRaw<{ teamId: string; state: TeamMessage }[]>`SELECT "teamId", "state" FROM "TeamMessage" WHERE "teamId" IN (SELECT jsonb_array_elements_text(${teamIdsJson}::jsonb)) ORDER BY "createdAt", "id"`,
    ]);
    const opsByTeam = new Map<string, TeamOperation[]>();
    for (const row of ops) {
        const list = opsByTeam.get(row.teamId);
        if (list) list.push(row.state);
        else opsByTeam.set(row.teamId, [row.state]);
    }
    const msgsByTeam = new Map<string, TeamMessage[]>();
    for (const row of msgs) {
        const list = msgsByTeam.get(row.teamId);
        if (list) list.push(row.state);
        else msgsByTeam.set(row.teamId, [row.state]);
    }
    return rows.map(row => ({
        ...row.state,
        version: row.version,
        operations: opsByTeam.get(row.id) ?? [],
        messages: msgsByTeam.get(row.id) ?? [],
        projectId: row.projectId ?? undefined,
    }));
}

async function withOpenTaskArchiveMany(tx: Tx, states: TeamState[]): Promise<TeamState[]> {
    const openByTeam = new Map<string, Set<string>>();
    const allOpenTaskIds = new Set<string>();
    for (const state of states) {
        const open = state.tasks.filter(t => t.status !== 'done' && t.status !== 'cancelled').map(t => t.id);
        if (open.length) {
            openByTeam.set(state.id, new Set(open));
            for (const id of open) allOpenTaskIds.add(id);
        }
    }
    if (openByTeam.size === 0) return states;
    const archivedRows = await tx.$queryRaw<{ teamId: string; state: TeamMessage }[]>`
        SELECT "teamId", "state" FROM "TeamArchive"
        WHERE "teamId" IN (SELECT jsonb_array_elements_text(${JSON.stringify([...openByTeam.keys()])}::jsonb))
          AND "kind"='message'
          AND "state"->>'taskId' IN (SELECT jsonb_array_elements_text(${JSON.stringify([...allOpenTaskIds])}::jsonb))`;
    if (!archivedRows.length) return states;
    const archivedByTeam = new Map<string, TeamMessage[]>();
    for (const row of archivedRows) {
        const open = openByTeam.get(row.teamId);
        if (!open || !row.state.taskId || !open.has(row.state.taskId)) continue;
        const list = archivedByTeam.get(row.teamId);
        if (list) list.push(row.state);
        else archivedByTeam.set(row.teamId, [row.state]);
    }
    return states.map(state => {
        const extra = archivedByTeam.get(state.id);
        return extra?.length ? { ...state, messages: mergeArchivedMessages(state.messages, extra) } : state;
    });
}

export async function listTeams(accountId: string, machineId?: string, opts: { restorable?: boolean } = {}): Promise<TeamState[]> {
    assertTeamsEnabled(accountId);
    return inTx(async tx => {
        const rows = machineId
            ? await tx.$queryRaw<Row[]>`
                SELECT * FROM "AgentTeam" t
                WHERE t."accountId"=${accountId} AND t."machineId"=${machineId}
                  AND (
                    t."state"->>'archivedAt' IS NULL
                    OR EXISTS (
                      SELECT 1 FROM "TeamOperation" o
                      WHERE o."teamId"=t."id"
                        AND o."state"->>'status' IN ('pending', 'claimed', 'unknown', 'failed')
                        AND COALESCE(o."state"->>'error', '') <> 'task_closed_before_spawn'
                    )
                  )
                ORDER BY t."createdAt"`
            : opts.restorable
                ? await tx.$queryRaw<Row[]>`SELECT * FROM "AgentTeam" WHERE "accountId"=${accountId} AND ("state"->>'archivedAt' IS NULL OR ("state"->>'archivedAt')::numeric > ${Date.now() - TEAM_RESTORE_WINDOW_MS}) ORDER BY "createdAt"`
                : await tx.$queryRaw<Row[]>`SELECT * FROM "AgentTeam" WHERE "accountId"=${accountId} AND "state"->>'archivedAt' IS NULL ORDER BY "createdAt"`;
        if (rows.length === 0) return [];
        const loaded = await loadMany(tx, rows);
        // B-959: the Web list carries open tasks' archived messages; the daemon's poll (machineId) does not need them.
        const teams = machineId ? loaded : await withOpenTaskArchiveMany(tx, loaded);
        return teams.filter(team => team.archivedAt === undefined || (opts.restorable && !machineId) || (machineId && team.operations.some(op => ['pending', 'claimed', 'unknown', 'failed'].includes(op.status) && op.error !== 'task_closed_before_spawn')));
    }, { isolationLevel: 'RepeatableRead' });
}
export async function readTeam(teamId: string, auth: { accountId: string } | { token: string }): Promise<TeamState> {
    return inTx(async tx => {
        const p = await principal(tx, teamId, auth);
        const { state } = await load(tx, teamId, p.accountId);
        if (p.actor.kind === 'agent') { const a = p.actor; requireTeam(state.bots.some(b => b.id === a.botId && b.generation === a.generation), 'stale_agent', 403); }
        return readView(tx, state, p.actor);
    });
}
export async function actOnTeam(teamId: string, auth: { accountId: string; machine?: boolean } | { token: string }, request: TeamActionRequest, opts: { quiet?: boolean } = {}): Promise<TeamResponse> {
    return inTx(async tx => {
        const p = await principal(tx, teamId, auth);
        const row = await load(tx, teamId, p.accountId);
        const actorKey = p.actor.kind === 'owner' ? `owner:${p.accountId}` : `agent:${p.actor.botId}:${p.actor.generation}`;
        const requestHash = hash(JSON.stringify(request.action));
        const prior = await tx.$queryRaw<{ actorKey: string; requestHash: string; response: { credentialBotId?: string; credentialGeneration?: number; operationId?: string; taskId?: string; scheduleId?: string } }[]>`SELECT * FROM "TeamRequest" WHERE "teamId"=${teamId} AND "requestId"=${request.requestId}`;
        if (p.actor.kind === 'agent') {
            const a = p.actor;
            requireTeam(row.state.bots.some(b => b.id === a.botId && b.generation === a.generation), 'stale_agent', 403);
        }
        if (prior[0]) {
            requireTeam(prior[0].actorKey === actorKey && prior[0].requestHash === requestHash, 'request_id_conflict');
            const result: TeamResponse = { team: await readView(tx, row.state, p.actor), taskId: prior[0].response.taskId, scheduleId: prior[0].response.scheduleId, ...(prior[0].response.scheduleId ? { scheduleRecordRetained: !!row.state.schedules?.some(s => s.id === prior[0].response.scheduleId) } : {}) };
            if (prior[0].response.operationId) result.operation = row.state.operations.find(o => o.id === prior[0].response.operationId);
            if (prior[0].response.credentialBotId) {
                requireTeam(row.state.bots.find(b => b.id === prior[0].response.credentialBotId)?.generation === prior[0].response.credentialGeneration, 'stale_credential_request');
                result.credential = await credential(tx, row.state, prior[0].response.credentialBotId);
            }
            return result;
        }
        const action = request.action;
        if (action.type === 'join' || (action.type === 'complete-operation' && action.sessionId)) {
            const sessionId = action.sessionId!;
            requireTeam(await tx.session.findFirst({ where: { id: sessionId, accountId: p.accountId }, select: { id: true } }), 'session_not_found', 404);
        }
        // B-927a: an account machine token may re-attach a seat from the seat's own session, never take it over.
        const refusal = 'accountId' in auth && auth.machine ? machineJoinRefusal(action, row.state.bots) : null;
        if (refusal) {
            const mode = ownerGuardMode();
            if (mode !== 'off') {
                (mode === 'enforce' ? warn : log)({ module: 'owner-guard', mode, kind: 'machine', operation: `teams.actions.join.${refusal}`, accountId: p.accountId }, `owner guard ${mode === 'enforce' ? 'refused' : 'observed'} a machine join (${refusal})`);
                requireTeam(mode !== 'enforce', OWNER_LOGIN_REQUIRED, 403);
            }
        }
        if (action.type === 'join' && action.botId) {
            const old = row.state.bots.find(b => b.id === action.botId);
            if (old?.sessionId && old.sessionId !== action.sessionId) {
                const oldSession = await tx.session.findFirst({ where: { id: old.sessionId, accountId: p.accountId }, select: { active: true } });
                requireTeam(!oldSession?.active, 'old_session_still_active');
            }
        }
        if (action.type === 'join' && p.actor.kind === 'owner' && row.state.archivedAt === undefined) await guardSessionTeam(tx, p.accountId, action.sessionId, teamId, action.transfer === true);
        // B-1006: the computer a team moves to is one of the account's.
        if (action.type === 'move-machine') requireTeam(await tx.machine.findFirst({ where: { id: action.machineId, accountId: p.accountId }, select: { id: true } }), 'machine_not_found', 404);
        const now = Date.now();
        // B-962: 「恢复团队」 — put back what compaction moved out (before B-962 it could), refuse a session another live team holds.
        let base = row.state;
        if (action.type === 'restore' && p.actor.kind === 'owner' && base.archivedAt !== undefined) {
            base = await withRestoreArchive(tx, base);
            await guardRestore(tx, p.accountId, base, new Set(action.skipBotIds ?? []));
        }
        // B-822: closed work moves to the archive before the action, so a team at a limit is unblocked by its next write.
        const projectAccounts = action.type === 'delegate' && action.agentProfile === undefined ? await teamProjectAccounts(tx, teamId, row.projectId) : null;
        const reduced = reduceTeam(compactTeam(base, now), p.actor, action, { now, id: randomUUID, quiet: opts.quiet, projectAccounts, ownerBy: 'accountId' in auth ? (auth.machine ? 'machine' : 'owner-login') : undefined });
        if (base !== row.state) {
            // The records taken back from the archive live in the team again.
            const liveTasks = new Set(row.state.tasks.map(t => t.id)); const liveMessages = new Set(row.state.messages.map(m => m.id));
            const taken = JSON.stringify([...base.tasks.filter(t => !liveTasks.has(t.id)).map(t => `task:${t.id}`), ...base.messages.filter(m => !liveMessages.has(m.id)).map(m => `message:${m.id}`)]);
            await tx.$executeRaw`DELETE FROM "TeamArchive" WHERE "teamId"=${teamId} AND ("kind" || ':' || "id") IN (SELECT jsonb_array_elements_text(${taken}::jsonb))`;
        }
        await persistTransition(tx, row, reduced.team);
        // B-766: a root task's submit has no recipient in the reducer — it becomes a「待你验收」briefing item instead.
        await applyTeamTransitionsTx(tx, p.accountId, row.state, reduced.team);
        const memo = JSON.stringify({ credentialBotId: reduced.credentialBotId, credentialGeneration: reduced.team.bots.find(b => b.id === reduced.credentialBotId)?.generation, operationId: reduced.operationId, taskId: reduced.taskId, scheduleId: reduced.scheduleId });
        await tx.$executeRaw`INSERT INTO "TeamRequest" ("teamId","requestId","actorKey","requestHash","response") VALUES (${teamId},${request.requestId},${actorKey},${requestHash},${memo}::jsonb)`;
        const response: TeamResponse = { team: await readView(tx, reduced.team, p.actor), taskId: reduced.taskId, scheduleId: reduced.scheduleId, ...(reduced.scheduleId ? { scheduleRecordRetained: !!reduced.team.schedules?.some(s => s.id === reduced.scheduleId) } : {}) };
        if (reduced.operationId) response.operation = reduced.team.operations.find(o => o.id === reduced.operationId);
        if (reduced.credentialBotId) response.credential = await credential(tx, reduced.team, reduced.credentialBotId);
        return response;
    });
}

/**
 * B-902: the team's project accounts that apply on the team's machine — what a
 * new member without its own account, and without a team default for its
 * agent, starts on (a Codex member of a Claude team in a company project).
 */
async function teamProjectAccounts(tx: Tx, teamId: string, projectId: string | null | undefined) {
    if (!projectId) return null;
    const team = await tx.agentTeam.findUnique({ where: { id: teamId }, select: { machineId: true } });
    const project = await tx.project.findUnique({ where: { id: projectId }, select: { defaults: true } });
    if (!team || !project) return null;
    return projectAgentProfilesFor(readDefaults(project.defaults).agentProfiles, team.machineId);
}

/**
 * Pure pre-filter for `tickTeamSchedules`: returns true if `advanceSchedules` or
 * `escalateIdleMembers` could possibly fire for this team at `now`. Operates on
 * `AgentTeam.state` alone so empty 5 s polls skip opening a SERIALIZABLE tx and
 * loading `TeamOperation` / `TeamMessage`. Sound superset — when true, the caller
 * still loads full messages inside `inTx` for exact `idleSince` evaluation.
 */
export function teamNeedsScheduleTick(
    state: {
        archivedAt?: number;
        schedules?: ReadonlyArray<{ status: string; nextRunAt: number | null; pendingMessageId?: string }>;
        bots?: ReadonlyArray<{ id: string; sessionId?: string | null; lastEvent?: string; lastEventAt?: number; workAssignedAt?: number; idleEscalatedAt?: number }>;
        tasks?: ReadonlyArray<{ assigneeBotId?: string | null; ownerBotId?: string | null; status: string }>;
    },
    now: number,
): boolean {
    if (state.archivedAt !== undefined) return false;
    for (const schedule of state.schedules ?? []) {
        if (schedule.status === 'active' && schedule.nextRunAt !== null && schedule.nextRunAt <= now && !schedule.pendingMessageId) {
            return true;
        }
    }
    for (const bot of state.bots ?? []) {
        if (!bot.sessionId || bot.lastEvent !== 'idle' || bot.lastEventAt === undefined) continue;
        const at = Math.max(bot.lastEventAt, bot.workAssignedAt ?? -Infinity);
        if (now - at < TEAM_IDLE_ESCALATE_MS || bot.idleEscalatedAt === at) continue;
        if ((state.tasks ?? []).some(t => t.assigneeBotId === bot.id && !!t.ownerBotId && (t.status === 'queued' || t.status === 'running'))) {
            return true;
        }
    }
    return false;
}

/** Server clock + per-team transaction: empty polls never grow the idempotency ledger. */
export async function tickTeamSchedules(accountId: string, machineId: string): Promise<{ fired: number; errors: { teamId: string; error: string }[] }> {
    assertTeamsEnabled(accountId);
    requireTeam(await db.machine.findFirst({ where: { id: machineId, accountId }, select: { id: true } }), 'machine_not_found', 404);
    const rows = await db.$queryRaw<{ id: string; state: TeamState }[]>`SELECT "id", "state" FROM "AgentTeam" WHERE "accountId"=${accountId} AND "machineId"=${machineId} AND "state"->>'archivedAt' IS NULL`;
    const checkNow = Date.now();
    const candidates = rows.filter(row => teamNeedsScheduleTick(row.state, checkNow));
    let fired = 0;
    const errors: { teamId: string; error: string }[] = [];
    for (const { id } of candidates) {
        try {
            fired += await inTx(async tx => {
                const row = await load(tx, id, accountId);
                const now = Date.now();
                const next = advanceSchedules(compactTeam(row.state, now), now);
                // B-769: the same per-machine 5 s tick (old daemons included) wakes owners of long-idle members.
                const idle = escalateIdleMembers(next.team, now, randomUUID);
                if (next.fired || idle.fired) await persistTransition(tx, row, idle.team);
                return next.fired;
            });
        } catch (error) {
            if (error instanceof Error && 'code' in error && typeof error.code === 'string') errors.push({ teamId: id, error: error.code });
            else errors.push({ teamId: id, error: 'schedule_tick_failed' });
        }
    }
    return { fired, errors };
}

/** B-822: the persistence guards are tested against hand-made unsafe removals. */
export const teamStoreTesting = { load, persistTransition };
