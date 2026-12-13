import { TEAM_AGENT_ENGINES } from './agentRoles';
import { z } from 'zod';
import { AgentProfileChoiceSchema, type AgentProfileRef } from './agentProfiles';

export const TeamPermissionModeSchema = z.enum(['default', 'bypassPermissions']);
export type TeamPermissionMode = z.infer<typeof TeamPermissionModeSchema>;
export const TeamWorkerPermissionModeSchema = z.enum([
    'default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions', 'read-only', 'safe-yolo', 'yolo',
]);
export type TeamWorkerPermissionMode = z.infer<typeof TeamWorkerPermissionModeSchema>;

const id = z.string().min(1).max(128);
const text = z.string().min(1).max(32000);
export const TeamAssistantSchema = z.enum(TEAM_AGENT_ENGINES);
export type TeamAssistant = z.infer<typeof TeamAssistantSchema>;
export const TeamModelSchema = z.string().trim().min(1).max(256);
/** B-850d: `agentProfile` everywhere below = the account (id + label, no secret; null = machine login; absent = not chosen). */
export const TeamLaunchSchema = z.object({ goal: text, directory: z.string().min(1).max(4096), assistant: TeamAssistantSchema, model: TeamModelSchema.optional(), agentProfile: AgentProfileChoiceSchema.optional() });
/** Upper bound of a team's parallel task limit; matches the 32-member limit (server `team_bot_limit`). */
export const TEAM_MAX_PARALLEL = 32;
export const TeamDefaultsSchema = z.object({ assistant: TeamAssistantSchema.optional(), model: TeamModelSchema.optional(), maxParallel: z.number().int().min(1).max(TEAM_MAX_PARALLEL).optional(), agentProfile: AgentProfileChoiceSchema.optional() });
export type TeamLaunch = z.infer<typeof TeamLaunchSchema>;
export type TeamDefaults = z.infer<typeof TeamDefaultsSchema>;
export const TeamActionSchema = z.discriminatedUnion('type', [
    /** B-877: `keepLeadSession` = 「退出团队模式」: archive as usual but leave the root bots' sessions running
     *  (the lead goes on as an ordinary session). An old server strips it and stops the lead as before. */
    z.object({ type: z.literal('archive'), keepLeadSession: z.literal(true).optional(), /** B-962: where the person triggered it (recorded in `archive.source`); an old server strips it. */ source: z.enum(['web', 'cli']).optional() }),
    /** B-962: 「恢复团队」— the owner brings back what an archive cancelled, within `TEAM_RESTORE_WINDOW_MS`. `skipBotIds`: members whose
     *  previous session is bound in another live team start a fresh session instead (the other team keeps it). An old server answers invalid action. */
    z.object({ type: z.literal('restore'), skipBotIds: z.array(id).max(128).optional() }),
    /** B-1006 (C-154): 「换到另一台电脑」— the owner moves the team to `machineId` (the old one died or is offline). Members whose work is
     *  open relaunch there in fresh sessions; `directory` = the team's repository on the new computer (absent = same path). An old server answers invalid action. */
    z.object({ type: z.literal('move-machine'), machineId: id, directory: z.string().min(1).max(4096).optional() }),
    z.object({ type: z.literal('start'), launch: TeamLaunchSchema }),
    z.object({ type: z.literal('set-defaults'), defaults: TeamDefaultsSchema }),
    z.object({ type: z.literal('set-permission-mode'), permissionMode: TeamPermissionModeSchema }),
    /** B-850d: a member's account for its next spawn (absent = follow the team default). An old server answers invalid action. */
    z.object({ type: z.literal('set-bot-account'), botId: id, agentProfile: AgentProfileChoiceSchema.optional() }),
    z.object({ type: z.literal('schedule-create'), name: id, botId: id, body: text, runAt: z.number().int().positive().max(8640000000000000), intervalMs: z.number().int().min(60000).max(366 * 86400000).optional() }),
    z.object({ type: z.literal('schedule-pause'), scheduleId: id, version: z.number().int().positive() }),
    z.object({ type: z.literal('schedule-resume'), scheduleId: id, version: z.number().int().positive() }),
    z.object({ type: z.literal('schedule-cancel'), scheduleId: id, version: z.number().int().positive() }),
    z.object({ type: z.literal('reconcile-operation'), operationId: id, claimId: id, note: z.string().trim().min(1).max(4000) }),
    // B-689: owner asks the execution computer to run a failed/uncertain operation again.
    z.object({ type: z.literal('retry-operation'), operationId: id, claimId: id }),
    /** B-945: the owner relaunches a stopped lead that still owns open tasks (「接回负责人」): same root bot, new generation, a new root task and worktree. An old server answers invalid action. */
    z.object({ type: z.literal('revive-lead'), botId: id }),
    /** B-730: `transfer` = the owner confirmed moving a session that is bound in another live team (Web adopt); without it the server answers `session_in_other_team`. An old server strips it. */
    z.object({ type: z.literal('join'), name: id, sessionId: id, botId: id.optional(), transfer: z.literal(true).optional() }),
    z.object({ type: z.literal('delegate'), goal: text, acceptance: z.array(text).min(1).max(32), parentTaskId: id.optional(), assigneeBotId: id.optional(), botName: id.optional(), directory: z.string().min(1).max(4096).optional(), assistant: TeamAssistantSchema.optional(), model: TeamModelSchema.optional(), agentProfile: AgentProfileChoiceSchema.optional(), effort: z.string().trim().min(1).max(32).optional(), permissionMode: TeamWorkerPermissionModeSchema.optional(), worktreeMode: z.enum(['new', 'none']).optional(), baseBranch: z.string().trim().min(1).max(256).optional() }),
    z.object({ type: z.literal('message'), taskId: id, body: text, recipientBotId: id.optional() }),
    z.object({ type: z.literal('submit'), taskId: id, attemptId: id, goalVersion: z.number().int().positive(), result: text }),
    z.object({ type: z.literal('accept'), taskId: id, attemptId: id, goalVersion: z.number().int().positive() }),
    z.object({ type: z.literal('return'), taskId: id, attemptId: id, goalVersion: z.number().int().positive(), reason: text }),
    z.object({ type: z.literal('cancel'), taskId: id, attemptId: id, goalVersion: z.number().int().positive(), reason: text }),
    z.object({ type: z.literal('handoff'), taskId: id, attemptId: id, goalVersion: z.number().int().positive(), assigneeBotId: id }),
    z.object({ type: z.literal('claim-operation'), operationId: id, machineId: id, workerVersion: z.number().int().positive().optional(), teamLaunchVersion: z.literal(1).optional() }),
    z.object({ type: z.literal('complete-operation'), operationId: id, machineId: id, claimId: id, sessionId: id.optional(), workingDirectory: z.string().min(1).max(4096).optional(), /** B-962c: a restore launch that started fresh instead of continuing its session, and why. */ restoreFallback: z.string().min(1).max(300).optional() }),
    z.object({ type: z.literal('fail-operation'), operationId: id, machineId: id, claimId: id, error: text, unknown: z.boolean().optional(), /** B-775: a failed cleanup whose wrapper was already stopped (only resources retained). */ sessionStopped: z.boolean().optional() }),
    z.object({ type: z.literal('session-event'), sessionId: id, event: z.enum(['idle', 'blocked', 'exited']) }),
    z.object({ type: z.literal('message-delivered'), messageId: id, recipientBotId: id, generation: z.number().int().positive(), sessionId: id }),
]);
export const TeamActionRequestSchema = z.object({ requestId: id, action: TeamActionSchema });
/**
 * B-726 (`specs/2026-10-team-project.md`): which project a new team belongs to.
 * Precedence: `projectId` (attach an existing project) > `inheritFromSessionId`
 * (the creating session's own project, if it has one) > `create` (a new
 * project named after the team, folder = launch directory or `directory`).
 * Absent = no project (what an older client sends); an older server strips it.
 */
export const TeamProjectChoiceSchema = z.object({
    projectId: id.optional(),
    inheritFromSessionId: id.optional(),
    create: z.boolean().optional(),
    directory: z.string().min(1).max(4096).optional(),
});
export type TeamProjectChoice = z.infer<typeof TeamProjectChoiceSchema>;
/** B-730: `sessionId` = the session that will lead the new team (team_create / Web adopt); the server refuses with `session_in_other_team` when it is bound in another live team, unless `transfer`. An old server strips both. */
export const TeamCreateSchema = z.object({ name: id, machineId: id, requestId: id.optional(), launch: TeamLaunchSchema.optional(), project: TeamProjectChoiceSchema.optional(), sessionId: id.optional(), transfer: z.literal(true).optional() });
/** B-726: owner changes a team's project — attach (`projectId`), detach (`projectId: null`) or create a same-name project and attach (`create`). */
export const TeamProjectBindSchema = z.object({
    projectId: id.nullable().optional(),
    create: z.boolean().optional(),
    requestId: id.optional(),
}).refine(v => (v.projectId !== undefined) !== (v.create === true), 'exactly one of projectId / create');
export type TeamProjectBind = z.infer<typeof TeamProjectBindSchema>;
export type TeamAction = z.infer<typeof TeamActionSchema>;
export type TeamActionRequest = z.infer<typeof TeamActionRequestSchema>;
export type TeamBot = { /** B-1006: the repository this member launches from on the team's current computer, set by 「换到另一台电脑」 (absent = its first launch's). */ repository?: string; /** B-1006: the team moved to another computer after this member's last conversation (cleared when it binds a session there); a restore cannot continue that conversation. */ machineMovedAt?: number; /** B-692: server-derived (teamBotActivity); absent from old servers. */ activity?: 'active' | 'stopping' | 'idle' | 'inactive'; /** B-692: names before a reuse renamed this member, oldest first. */ previousNames?: string[]; /** B-729: conversations this member had before a join (adopt / rebind) or cleanup unbound them, oldest first (max 32); absent from old servers. */ previousSessionIds?: string[]; /** B-730: the owner moved this member's session to another team (Web adopt with confirmation); absent from old servers. */ transferredTo?: { teamId: string; sessionId: string; at: number }; model?: string; /** B-850d: the account this member spawns on (absent = machine default). */ agentProfile?: AgentProfileRef | null; id: string; name: string; sessionId: string | null; generation: number; root: boolean; managed: boolean; assistant: TeamAssistant; directory: string | null; lastEvent?: 'idle' | 'blocked' | 'exited'; lastEventAt?: number; /** B-769: `lastEventAt` of the idle stretch whose long-idle notice the task owner already got; absent from old servers. */ idleEscalatedAt?: number; /** B-769b: when this bot last got new work (a new attempt or a completed launch); an idle from before it belongs to the previous work. Absent from old servers. */ workAssignedAt?: number };
/** B-769: a member idle (turn ended) with an unsubmitted task the reader owns; server-derived, response-only. */
export type TeamIdleMember = { botId: string; name: string; since: number; taskIds: string[] };
/** B-775: a member cleanup that failed and waits for the owner (`teamCleanupIssues`). */
export type TeamCleanupIssue = { botId: string; name: string; operationId: string; taskId: string; error: string | null; holdsSession: boolean; waitingTaskIds: string[]; hint?: string };
export type TeamAttempt = { id: string; botId: string; generation: number; goalVersion: number; status: 'pending' | 'running' | 'submitted' | 'accepted' | 'cancelled' | 'superseded'; result: string | null };
export type TeamTask = { /** B-822: when the task became done / cancelled (compaction age); absent from old servers and tasks closed before B-822. */ closedAt?: number; id: string; parentTaskId: string | null; goal: string; acceptance: string[]; goalVersion: number; ownerBotId: string | null; assigneeBotId: string; status: 'queued' | 'running' | 'submitted' | 'done' | 'cancelled'; attempts: TeamAttempt[]; currentAttemptId: string; cleanup: 'none' | 'pending' | 'done' | 'failed' };
export type TeamMessage = { id: string; taskId: string | null; scheduleId?: string; cancelledAt?: number; senderBotId: string | null; source?: 'agent' | 'user' | 'system'; recipientBotId: string; body: string; deliveredAt: number | null; createdAt: number };
export type TeamOperation = { /** B-1018: optional per-task execution overrides from delegate. */ effort?: string; worktreeMode?: 'new' | 'none'; baseBranch?: string; /** B-1006: a launch of 「换到另一台电脑」 (fresh session on the new computer; a submitted task stays bound for review). */ machineMove?: true; /** B-962c: why this restore launch did not continue `resumeSessionId` (`teamRestoreFallbackKind` classifies it); absent when it did, or from old servers/daemons. */ restoreFallback?: string; teamLaunchVersion?: 1; /** B-962: a 「恢复团队」 launch continues this previous session in its own worktree (falls back to a fresh launch when it cannot); only a daemon polling with `teamRestoreVersion=1` sees it. */ resumeSessionId?: string; /** B-962: the launch belongs to a restore (`teamRestoreVersion`). */ restoreVersion?: 1; model?: string; /** B-850d: spawn on this account (absent = machine default; null = machine login). */ agentProfile?: AgentProfileRef | null; /** B-850d: when the last fail-operation landed (absent from old servers). */ failedAt?: number; permissionMode?: TeamWorkerPermissionMode; manualResolution?: { note: string; at: number }; retryRequestedAt?: number; id: string; teamId: string; machineId: string; taskId: string; botId: string; attemptId: string; generation: number; type: 'spawn' | 'stop'; status: 'pending' | 'claimed' | 'completed' | 'failed' | 'unknown'; claimId: string | null; claimedAt: number | null; error: string | null; sessionId: string | null; directory: string | null; assistant: TeamAssistant; prompt: string; createdAt: number };
/** B-1006: one 「换到另一台电脑」. `relaunched`: members that started again on `to`. */
export type TeamMachineMove = { from: string; to: string; at: number; relaunched: number };
export type TeamSchedule = { finishedAt?: number; id: string; name: string; botId: string; machineId: string; body: string; status: 'active' | 'paused' | 'cancelled' | 'completed'; version: number; nextRunAt: number | null; intervalMs?: number; pendingMessageId?: string; lastFiredAt?: number; fireCount: number; createdAt: number };
/**
 * B-962: an archive's record. `by`: `owner-login` = a person signed in to the Web; `machine` = a machine token
 * (CLI / daemon, allowed only while the owner guard is in observe / off mode); `agent` never archives (refused).
 * `restorable`: what this archive cancelled and its state before, so 「恢复团队」 brings back exactly that.
 */
export type TeamArchiveRecord = { at: number; source: 'web' | 'cli' | 'unknown'; by: 'owner-login' | 'machine' | 'unknown'; keepLeadSession?: true; restorable?: { tasks: { id: string; status: 'queued' | 'running' | 'submitted'; attemptStatus: TeamAttempt['status'] }[]; schedules: { id: string; status: 'active' | 'paused'; nextRunAt: number | null }[]; messageIds: string[] }; restoredAt?: number };
/** B-962: an archived team can be restored this long after its archive (worktrees and sessions are kept; the daemon tracks sessions 14 days). */
export const TEAM_RESTORE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
/** B-822: what counts against a team's record limits. `used` / `limit` per metric; `warning` once any reaches 80%. */
export type TeamCapacityMetric = 'bytes' | 'messages' | 'operations' | 'tasks';
export type TeamCapacity = { metrics: Record<TeamCapacityMetric, { used: number; limit: number }>; warning?: string };
export type TeamState = { /** B-1006: the computers this team moved from (oldest first, max 8); absent from old servers and teams never moved. */ machineMoves?: TeamMachineMove[]; /** B-822: server-derived (response-only): record size and limit usage. Absent from old servers. */ capacity?: TeamCapacity; /** B-822: metrics the lead was already warned about (cleared below 70%). */ capacityWarned?: TeamCapacityMetric[]; /** B-822: records moved to the archive by compaction (totals) and when it last ran. Absent until the first compaction. */ compacted?: { messages: number; operations: number; tasks: number; at: number }; /** B-775: server-derived for an agent reader (team_inspect): member cleanups waiting for the owner; absent from old servers. */ cleanupIssues?: TeamCleanupIssue[]; /** B-769: server-derived for an agent reader (team_inspect): its members currently idle with unsubmitted tasks; absent from old servers. */ idleMembers?: TeamIdleMember[]; /** B-726: project this team belongs to (`AgentTeam.projectId`); absent from old servers and when unattached. */ projectId?: string; /** B-692: server-derived (teamMemberCounts); absent from old servers. */ memberCounts?: { active: number; stopping: number; idle: number; inactive: number }; defaults?: TeamDefaults; creationLaunch?: TeamLaunch; permissionMode?: TeamPermissionMode; schedules?: TeamSchedule[]; archivedAt?: number; /** B-962: who archived the team, from where, and what that archive cancelled (for 「恢复团队」); absent from old servers and archives before B-962. */ archive?: TeamArchiveRecord; /** B-962: earlier archives that were restored (newest last, max 8). */ archiveHistory?: TeamArchiveRecord[]; id: string; name: string; machineId: string; version: number; bots: TeamBot[]; tasks: TeamTask[]; messages: TeamMessage[]; operations: TeamOperation[]; createdAt: number };
/**
 * B-911: what `POST /v1/teams/:id/agent` (the scoped team_* write path) answers — a receipt, never
 * the team. Old wrappers (≤0.2.186) hand this JSON to the model verbatim, so its size is the server's
 * job. `taskId` is the task the write named or created (absent only for schedule writes).
 */
export type TeamActionReceipt = {
    ok: true; receipt: 1; action: string; taskId?: string; scheduleId?: string; scheduleRecordRetained?: boolean;
    task?: { id: string; parentTaskId: string | null; status: TeamTask['status']; goal: string; assigneeBotId: string | null; ownerBotId: string | null; currentAttemptId: string | null; goalVersion: number; cleanup: TeamTask['cleanup']; attempts: number; currentAttempt?: { id: string; botId: string; status: string; goalVersion: number; generation: number } };
    operation?: { id: string; type: TeamOperation['type']; botId: string; status: TeamOperation['status']; error: string | null };
    taskOperations?: NonNullable<TeamActionReceipt['operation']>[];
    schedule?: TeamSchedule;
    team: { id: string; name: string; version: number; openTasks: number; capacity?: TeamCapacity; idleMembers?: TeamIdleMember[]; cleanupIssues?: TeamCleanupIssue[] };
    omitted?: Record<string, number>;
    hint: string;
};
export type TeamResponse = { scheduleRecordRetained?: boolean; taskId?: string; scheduleId?: string; team: TeamState; operation?: TeamOperation; credential?: { botId: string; token: string } };
