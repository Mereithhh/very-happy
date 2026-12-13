import { ROLE_WORKER_VERSION } from '@slopus/happy-wire';
import { archiveRestorable, restoreSessionId, teamMoveFreshNote, teamMoveRepository, teamWorktreeSource, teamBotSourceRepository, TEAM_MOVE_DIRECTORY, teamRestoreFreshNote, TEAM_RESTORE_WINDOW_MS, TEAM_OWNED_TASKS_UNFINISHED, teamBotActivity, teamCleanupHoldsSession, teamCleanupIssues, teamLeadReviveBlock, teamMemberCounts, teamOwnedOpenTasks, type TeamOwnedOpenTasks, type TeamAction, type TeamArchiveRecord, type TeamCleanupIssue, type TeamState, type TeamBot, type TeamTask, type TeamOperation, type ProjectAgentProfile } from '@slopus/happy-wire';

export type TeamActor = { kind: 'owner' } | { kind: 'agent'; botId: string; generation: number };
export { TeamError, requireTeam } from './errors';
export { archiveRestorable, restoreSessionId } from '@slopus/happy-wire';
import { requireCapacity, requireTeam, TeamError } from './errors';
import { teamCapacity, warnCapacity } from './compaction';
import { applyScheduleAction, acknowledgeScheduleMessage } from './schedules';
import { idleDigest, idleMembersFor } from './teamIdle';
export function inTaskTree(state: TeamState, task: TeamTask, ancestorId: string): boolean {
    const seen = new Set<string>();
    let current: TeamTask | undefined = task;
    while (current && !seen.has(current.id)) {
        if (current.id === ancestorId) return true;
        seen.add(current.id);
        current = state.tasks.find(t => t.id === current!.parentTaskId);
    }
    return false;
}
/** B-729: every conversation a member has had stays attributable to the team —
 *  a join (adopt / rebind) or cleanup that drops `bot.sessionId` keeps it in
 *  `previousSessionIds` (oldest first). Spawn receipts already keep theirs. */
const PREVIOUS_SESSION_LIMIT = 32;
function releaseBotSession(bot: TeamBot): void {
    if (bot.sessionId && !bot.previousSessionIds?.includes(bot.sessionId)) bot.previousSessionIds = [...(bot.previousSessionIds ?? []), bot.sessionId].slice(-PREVIOUS_SESSION_LIMIT);
    bot.sessionId = null;
}
/**
 * B-730 (`specs/2026-10-team-scope-reattach.md`): a session leads or works in at
 * most one live team. The first other unarchived team that binds `sessionId`, or
 * null. The incident: a restarted lead lost its scope env, was told
 * "Join or create a team first" and created a second team for itself.
 */
export function otherTeamBinding(teams: readonly Pick<TeamState, 'id' | 'name' | 'archivedAt' | 'bots'>[], sessionId: string, exceptTeamId?: string): { teamId: string; teamName: string; botId: string; root: boolean } | null {
    for (const team of teams) {
        if (team.id === exceptTeamId || team.archivedAt !== undefined) continue;
        const bot = team.bots.find(b => b.sessionId === sessionId);
        if (bot) return { teamId: team.id, teamName: team.name, botId: bot.id, root: bot.root };
    }
    return null;
}
export function sessionInOtherTeamMessage(binding: { teamId: string; teamName: string }): string {
    return `This session is already the lead or a member of team "${binding.teamName}" (${binding.teamId}). Call team_inspect and use team_delegate to assign work inside that team; do not create or join another team. 你已经是团队「${binding.teamName}」的成员或负责人，请先 team_inspect，再用 team_delegate 在本团队内派活，不要新建或加入其他团队。`;
}
/** B-730: the owner confirmed moving `sessionId` into `toTeamId` — the old member
 *  keeps the conversation in its history, loses its credential (generation++) and
 *  records where the session went. */
export function transferSessionOut(input: TeamState, sessionId: string, toTeamId: string, now: number): TeamState {
    const s = structuredClone(input);
    for (const bot of s.bots) {
        if (bot.sessionId !== sessionId) continue;
        releaseBotSession(bot);
        bot.generation++;
        bot.transferredTo = { teamId: toTeamId, sessionId, at: now };
    }
    s.version++;
    return s;
}
export function actorCanReadTask(state: TeamState, actor: TeamActor, task: TeamTask): boolean {
    if (actor.kind === 'owner') return true;
    if (state.bots.some(b => b.id === actor.botId && b.root)) return true;
    return state.tasks.some(t => (t.assigneeBotId === actor.botId || t.ownerBotId === actor.botId) && inTaskTree(state, task, t.id));
}
/** `live`: the stored record when `state` carries read-only extras (B-959: archived messages of open tasks). */
export function teamView(state: TeamState, actor: TeamActor, live: TeamState = state): TeamState {
    // B-822: capacity is the whole live record's, whoever reads it. B-966: no metric refuses a write; they are observed only.
    const view = { ...withMemberActivity(scopedTeamView(state, actor), state), capacity: teamCapacity(live) };
    return actor.kind === 'agent' ? { ...view, idleMembers: idleMembersFor(state, actor.botId), cleanupIssues: cleanupIssuesFor(state, view) } : view;
}
/** B-775: what the reader must know about a member cleanup that failed — agents cannot
 *  resolve it (reconcile / retry are owner actions), so the hint says who can and what waits. */
export const CLEANUP_HELD_HINT = 'New work for this member cannot start until the owner retries this cleanup or marks it handled on the team page (需要处理). Delegate to another member meanwhile.';
export const CLEANUP_RETAINED_HINT = 'The member\'s session is stopped; new work for it starts in a fresh worktree. The retained worktree waits for the owner (team page → 需要处理).';
function cleanupIssuesFor(state: TeamState, view: TeamState): TeamCleanupIssue[] {
    const visible = new Set(view.bots.map(b => b.id));
    return teamCleanupIssues(state).filter(issue => visible.has(issue.botId)).map(issue => ({ ...issue, error: issue.error?.slice(0, 300) ?? null, hint: issue.holdsSession ? CLEANUP_HELD_HINT : CLEANUP_RETAINED_HINT }));
}
/** B-692: response-only derived fields (never persisted): each bot's activity
 *  and the team's member counts, from the full state. */
function withMemberActivity(view: TeamState, full: TeamState): TeamState {
    const now = Date.now(); // archived sessions are only known to the Web; it re-derives with that
    return { ...view, memberCounts: teamMemberCounts(full, { now }), bots: view.bots.map(bot => ({ ...bot, activity: teamBotActivity(full, bot, { now }) })) };
}
function scopedTeamView(state: TeamState, actor: TeamActor): TeamState {
    if (actor.kind === 'owner') return state;
    const tasks = state.tasks.filter(t => actorCanReadTask(state, actor, t));
    const taskIds = new Set(tasks.map(t => t.id));
    const botIds = new Set([actor.botId, ...tasks.flatMap(t => [t.assigneeBotId, t.ownerBotId].filter((x): x is string => !!x))]);
    return { ...state, tasks, bots: state.bots.filter(b => botIds.has(b.id)), schedules: state.schedules?.filter(s => s.botId === actor.botId), messages: state.messages.filter(m => (m.taskId === null ? m.recipientBotId === actor.botId : taskIds.has(m.taskId) && (m.recipientBotId === actor.botId || m.senderBotId === actor.botId))), operations: state.operations.filter(o => taskIds.has(o.taskId)) };
}
/** Work slots describe active leaves, not retained OS processes. A parent waits
 * for its unfinished children; accepted work can retain its worktree safely
 * without blocking unrelated work. Uncertain effects always reserve a slot.
 * B-984: a `failed` launch is definite (nothing started). Once its task closed or
 * its attempt was superseded it can never run again (the daemon re-checks the task
 * before every relaunch; retry-operation needs the current queued attempt), so it
 * no longer reserves a slot — those leaked slots kept teams at the limit forever. */
export function occupiedTeamWorkSlots(state: TeamState, includePending = false): Set<string> {
    const active = state.tasks.filter(task => !['done', 'cancelled'].includes(task.status));
    const liveAttempts = new Set(active.map(task => task.currentAttemptId));
    const waitingParents = new Set(active.flatMap(task => task.parentTaskId ? [task.parentTaskId] : []));
    const leaves = new Set(active.filter(task => !waitingParents.has(task.id)).map(task => task.assigneeBotId));
    const roots = new Set(state.bots.filter(bot => bot.root).map(bot => bot.id));
    const occupied = new Set(state.bots.filter(bot => !bot.root && bot.sessionId && leaves.has(bot.id)).map(bot => bot.id));
    for (const operation of state.operations) {
        if (operation.type !== 'spawn' || roots.has(operation.botId) || operation.error === 'task_closed_before_spawn') continue;
        if (operation.status === 'failed' && !liveAttempts.has(operation.attemptId)) continue;
        if (['claimed', 'unknown', 'failed'].includes(operation.status)
            || (includePending && operation.status === 'pending' && leaves.has(operation.botId))) occupied.add(operation.botId);
    }
    return occupied;
}

/**
 * B-706: the checkout a bot's launches create worktrees from. A completed spawn
 * overwrites `bot.directory` with that launch's worktree, which is removed by its
 * cleanup; the bot's first launch still records the source (operations are kept).
 */
export function teamBotRepository(state: Pick<TeamState, 'operations'>, bot: TeamBot): string | null {
    // B-1006: after 「换到另一台电脑」, the repository on the new computer (`bot.repository`).
    return teamBotSourceRepository(state, bot);
}

/** B-850d: two member account choices are the same (absent ≠ null: machine default vs machine login). */
export function sameTeamAccount(a: TeamBot['agentProfile'], b: TeamBot['agentProfile']): boolean {
    if (a === undefined || b === undefined) return a === b;
    if (a === null || b === null) return a === b;
    return a.id === b.id;
}

/**
 * B-1007 (C-166): the model a member launches with — its own, else the team default model when that is for
 * the member's agent, else the agent's default on the machine. A member without its own model used to launch
 * on the agent default forever, so changing 「默认模型」 never reached it.
 */
export function teamBotModel(s: Pick<TeamState, 'defaults'>, bot: Pick<TeamBot, 'model' | 'assistant'>): string | undefined {
    if (bot.model) return bot.model;
    return bot.assistant === (s.defaults?.assistant ?? 'claude') ? s.defaults?.model : undefined;
}

/**
 * B-1007: members created while the old default model was in force carry a copy of it (the delegate path
 * writes it onto the bot). Changing the default model moves them along: they followed the default, not a
 * model of their own. Same agent only — a new member agent keeps the old members as they were.
 */
export function followDefaultModel(s: TeamState, next: TeamState['defaults']): void {
    const before = s.defaults;
    if (!before?.model || before.model === next?.model) return;
    const agent = before.assistant ?? 'claude';
    if ((next?.assistant ?? 'claude') !== agent) return;
    for (const bot of s.bots) if (bot.assistant === agent && bot.model === before.model) delete bot.model;
}

/** B-850d: a new member's account — the delegate's choice, else the team default when it is for the same agent. */
export function delegateAccount(explicit: TeamBot['agentProfile'], assistant: TeamBot['assistant'], defaults: TeamState['defaults'], project?: readonly ProjectAgentProfile[] | null): TeamBot['agentProfile'] {
    if (explicit !== undefined) return explicit;
    if (defaults?.agentProfile !== undefined && (defaults.assistant ?? 'claude') === assistant) return defaults.agentProfile;
    // B-902: no team default for this agent (a Codex member of a Claude team) — the project's
    // account for this agent on the team's machine, before the machine default.
    const entry = project?.find(e => e.agent === assistant);
    if (!entry) return undefined;
    return entry.id === null ? null : { id: entry.id, ...(entry.label ? { label: entry.label } : {}) };
}

/**
 * B-850d2: a team created into a project starts its Lead before the project's
 * defaults are snapshotted. A Lead that follows the defaults (no account of its
 * own) takes the team default for its agent, on the bot and on its spawn still
 * waiting to be claimed — so the Lead resolves like a member (explicit >
 * project > machine default) instead of silently running on the machine login.
 * Returns null when nothing changes.
 */
export function adoptLeadAccount(input: TeamState): TeamState | null {
    const lead = input.bots.find(b => b.root);
    if (!lead || lead.agentProfile !== undefined || lead.sessionId) return null;
    const account = delegateAccount(undefined, lead.assistant, input.defaults);
    if (account === undefined) return null;
    const s: TeamState = structuredClone(input);
    s.bots.find(b => b.id === lead.id)!.agentProfile = account;
    for (const op of s.operations) {
        if (op.botId === lead.id && op.type === 'spawn' && op.status === 'pending' && op.claimId === null && op.agentProfile === undefined) op.agentProfile = account;
    }
    s.version++;
    return s;
}

/** B-945: what an agent reads when its submit is refused because tasks it delegated are still open. */
export function ownedTasksUnfinishedHint(open: TeamOwnedOpenTasks): string {
    return `${open.total} task(s) you delegated are not closed (${open.submitted} submitted, ${open.queued} queued, ${open.running} running). Accept or return the submitted ones and finish, cancel or hand off the rest before submitting: accepting this task stops you, and no one would be left to review them. 你派出的任务还有 ${open.total} 个没收尾（待验收 ${open.submitted}、排队 ${open.queued}、进行中 ${open.running}）；先验收/退回、取消或转交，再提交。`;
}
/** B-945: refuses closing a task whose assignee still owns open tasks — its acceptance would stop that assignee. */
function refuseOwnedOpenTasks(s: TeamState, botId: string): void {
    const open = teamOwnedOpenTasks(s, botId);
    if (open.total > 0) throw new TeamError(TEAM_OWNED_TASKS_UNFINISHED, 409, { openTasks: open.total, submitted: open.submitted, queued: open.queued, running: open.running, taskIds: open.taskIds.slice(0, 20), hint: ownedTasksUnfinishedHint(open) });
}
/** B-945: the root task a relaunched lead works on — the open delegations it must close. */
export function leadReviveGoal(s: TeamState, open: TeamOwnedOpenTasks, leadId: string): string {
    const previous = [...s.tasks].reverse().find(t => t.parentTaskId === null && t.ownerBotId === null && t.assigneeBotId === leadId);
    const original = previous ? `\nThe team's goal was: ${previous.goal.slice(0, 2000)}` : '';
    return `Resume as the team lead. The owner relaunched you: your previous lead session was stopped while ${open.total} task(s) you delegated were still open (${open.submitted} submitted and waiting for your review, ${open.queued} queued, ${open.running} running). Run team_inspect first, then review and accept or return each submitted task, keep queued and running work moving, and cancel or hand off what is no longer needed. Submit this task once every task you own is accepted or cancelled.${original}`;
}
/** B-962: why an archive must be confirmed by the person on the Web — what agents and the CLI are told. */
export const TEAM_ARCHIVE_HUMAN_HINT = 'Exiting team mode or archiving a team stops every member and cancels their unfinished tasks, so only you can do it: open the team page (or the lead conversation) on the Web, choose ⋯ → 「退出团队模式」 or 「归档」, and confirm. Agents and the CLI cannot do this. 退出团队模式/归档会停掉所有成员、取消未完成的任务，需要你本人在网页团队页（或负责人对话）的 ⋯ 菜单里点「退出团队模式」或「归档」确认；agent 和命令行都不能代为执行。';
/** B-962: the members a restore relaunches (each assignee of a restored task), lead first. */
export function restoreBots(team: TeamState): TeamBot[] {
    const restorable = archiveRestorable(team);
    if (!restorable) return [];
    const ids = new Set(restorable.tasks.map(r => team.tasks.find(t => t.id === r.id)?.assigneeBotId).filter((x): x is string => !!x));
    return team.bots.filter(b => ids.has(b.id)).sort((a, b) => Number(b.root) - Number(a.root));
}
/** B-962: the first prompt a member gets when the restore continues its own conversation. */
export function restoreResumePrompt(task: TeamTask, root: boolean): string {
    const what = root
        ? `The owner restored this team after it was archived (exit from team mode). You are its lead again: your team tools work, your members are being relaunched in their own conversations and their tasks are back. Run team_inspect first, then keep the team's work moving: review submitted tasks and follow up on running ones.`
        : `The owner restored this team after it was archived. Your task ${task.id} is back and your team tools work again (a new attempt: call team_inspect for its attemptId before team_submit). Continue where you left off; the work you already did in this worktree is still here.`;
    return `Task ${task.id}\n[Very Happy: team restored] ${what}\n\nYour task:\n${task.goal}\nAcceptance:\n${task.acceptance.join('\n')}`;
}
export function reduceTeam(input: TeamState, actor: TeamActor, action: TeamAction, ctx: { now: number; id: () => string; quiet?: boolean; /** B-962: who the owner is on this request (Web login or machine token), recorded on an archive. */ ownerBy?: 'owner-login' | 'machine'; /** B-902: the team's project accounts on the team's machine */ projectAccounts?: readonly ProjectAgentProfile[] | null }): { team: TeamState; credentialBotId?: string; operationId?: string; taskId?: string; scheduleId?: string } {
    requireTeam(input.archivedAt === undefined || ['archive', 'restore', 'move-machine', 'claim-operation', 'complete-operation', 'fail-operation', 'reconcile-operation', 'session-event'].includes(action.type), 'team_archived');
    const s = structuredClone(input);
    const { now, id } = ctx;
    const currentBot = actor.kind === 'agent' ? s.bots.find(b => b.id === actor.botId) : undefined;
    if (actor.kind === 'agent') requireTeam(currentBot?.generation === actor.generation, 'stale_agent', 403);
    const owner = () => requireTeam(actor.kind === 'owner', 'owner_required', 403);
    const getTask = (taskId: string) => { const t = s.tasks.find(t => t.id === taskId); requireTeam(t && actorCanReadTask(s, actor, t), 'task_not_found', 404); return t; };
    const controls = (t: TeamTask) => requireTeam(actor.kind === 'owner' || t.ownerBotId === actor.botId, 'task_owner_required', 403);
    const msg = (t: TeamTask, recipientBotId: string | null, body: string) => {
        // A root task (ownerBotId null) is owned by the person, not a bot: no team message. Its submit reaches
        // the owner as a「待你验收」briefing item (B-766, attention/store `applyTeamTransitionsTx`).
        if (!recipientBotId) return;
        // `quiet`: the caller tells the recipient itself (the briefing board's「退回」sends the owner's chat line, B-766 S-1d).
        if (ctx.quiet) return;
        // B-769: idle members are reported here, on a message that wakes the recipient anyway.
        const digest = idleDigest(s, recipientBotId, now, actor.kind === 'agent' ? [actor.botId] : []);
        s.messages.push({ id: id(), taskId: t.id, senderBotId: actor.kind === 'agent' ? actor.botId : null, recipientBotId, body: body + digest, deliveredAt: null, createdAt: now });
    };
    const operation = (t: TeamTask, bot: TeamBot, type: 'spawn' | 'stop', attemptId = t.currentAttemptId) => {
        // B-706: a launch creates its worktree from the bot's source repository, never
        // from the previous launch's worktree (bot.directory after a completed spawn).
        const directory = type === 'spawn' ? teamBotRepository(s, bot) : bot.directory;
        const op: TeamOperation = { ...(type === 'spawn' ? { teamLaunchVersion: 1 as const } : {}), ...(teamBotModel(s, bot) ? { model: teamBotModel(s, bot) } : {}), ...(type === 'spawn' && bot.agentProfile !== undefined ? { agentProfile: bot.agentProfile } : {}), permissionMode: s.permissionMode === 'bypassPermissions' ? 'bypassPermissions' : 'default', id: id(), teamId: s.id, machineId: s.machineId, taskId: t.id, botId: bot.id, attemptId, generation: bot.generation, type, status: 'pending', claimId: null, claimedAt: null, error: null, sessionId: bot.sessionId, directory, assistant: bot.assistant, prompt: type === 'spawn' ? `Task ${t.id}\n${t.goal}\nAcceptance:\n${t.acceptance.join('\n')}` : '', createdAt: now };
        s.operations.push(op);
        return op;
    };
    // B-769b: new work restarts the bot's idle clock — an idle (and its long-idle notice) from
    // before belongs to the previous task, not to this attempt (teamIdle.idleSince).
    const assigned = (bot: TeamBot) => { bot.workAssignedAt = now; delete bot.idleEscalatedAt; };
    // B-775: work for a member whose failed cleanup still holds its session would wait for the owner
    // indefinitely (the launch is never claimable) — refuse it now, with the reason, instead.
    const refuseFailedCleanup = (bot: TeamBot) => {
        const held = teamCleanupHoldsSession(s, bot.id);
        if (held && (held.status === 'failed' || held.status === 'unknown')) throw new TeamError('bot_cleanup_failed', 409, { botId: bot.id, botName: bot.name, operationId: held.id, cleanupError: held.error?.slice(0, 300) ?? null, hint: CLEANUP_HELD_HINT });
    };
    const cleanup = (t: TeamTask) => {
        const bot = s.bots.find(b => b.id === t.assigneeBotId)!;
        const spawn = s.operations.find(o => o.type === 'spawn' && o.attemptId === t.currentAttemptId);
        if (spawn?.status === 'pending') { spawn.status = 'failed'; spawn.error = 'task_closed_before_spawn'; }
        const otherWork = s.tasks.some(other => other.id !== t.id && other.assigneeBotId === bot.id && !['done', 'cancelled'].includes(other.status));
        // B-775: a session an unresolved cleanup already targets is not this task's: its launch
        // never ran (it waited behind that cleanup). A second stop for it could never find its
        // worktree ("Original worktree ownership is unknown") and blocked the member for good.
        if (bot.managed && !otherWork && !teamCleanupHoldsSession(s, bot.id) && (bot.sessionId || spawn?.status === 'claimed' || spawn?.status === 'unknown')) {
            t.cleanup = 'pending';
            if (bot.sessionId) operation(t, bot, 'stop');
        }
    };
    let credentialBotId: string | undefined;
    let operationId: string | undefined;
    let taskId: string | undefined;
    let scheduleId: string | undefined;
    switch (action.type) {
        case 'start': {
            owner();
            requireTeam(s.bots.length === 0 && s.tasks.length === 0 && s.operations.length === 0, 'team_already_started');
            const bot: TeamBot = { id: id(), name: 'Lead', root: true, managed: true, sessionId: null, generation: 1, assistant: action.launch.assistant, directory: action.launch.directory, ...(action.launch.model ? { model: action.launch.model } : {}), ...(action.launch.agentProfile !== undefined ? { agentProfile: action.launch.agentProfile } : {}) };
            s.bots.push(bot);
            s.defaults = { assistant: action.launch.assistant, ...(action.launch.model ? { model: action.launch.model } : {}), ...(action.launch.agentProfile !== undefined ? { agentProfile: action.launch.agentProfile } : {}), maxParallel: 3 };
            const attemptId = id();
            const task: TeamTask = { id: id(), parentTaskId: null, goal: action.launch.goal, acceptance: ['Complete the requested goal and provide verification evidence.'], goalVersion: 1, ownerBotId: null, assigneeBotId: bot.id, status: 'queued', attempts: [{ id: attemptId, botId: bot.id, generation: 1, goalVersion: 1, status: 'pending', result: null }], currentAttemptId: attemptId, cleanup: 'none' };
            s.tasks.push(task); taskId = task.id;
            operationId = operation(task, bot, 'spawn').id;
            break;
        }
        case 'set-defaults': {
            owner(); followDefaultModel(s, action.defaults); s.defaults = { ...action.defaults }; break;
        }
        case 'set-bot-account': {
            // B-850d: the member's account for its next spawn; a live member keeps its
            // session's binding (the Web switches that with agent-profile-bind).
            owner();
            const bot = s.bots.find(b => b.id === action.botId);
            requireTeam(bot, 'bot_not_found', 404);
            if (action.agentProfile === undefined) delete bot.agentProfile;
            else bot.agentProfile = action.agentProfile;
            break;
        }
        case 'set-permission-mode': {
            owner();
            s.permissionMode = action.permissionMode;
            break;
        }
        case 'schedule-create':
        case 'schedule-pause':
        case 'schedule-resume':
        case 'schedule-cancel': {
            scheduleId = applyScheduleAction(s, actor, action, now, id);
            break;
        }
        case 'archive': {
            if (actor.kind === 'agent') throw new TeamError('owner_required', 403, { hint: TEAM_ARCHIVE_HUMAN_HINT });
            owner();
            if (s.archivedAt !== undefined) break;
            // B-962: what this archive cancels, with its state before, so 「恢复团队」 brings back exactly that.
            const restorable: NonNullable<TeamArchiveRecord['restorable']> = {
                tasks: s.tasks.filter(t => !['done', 'cancelled'].includes(t.status)).map(t => ({ id: t.id, status: t.status as 'queued' | 'running' | 'submitted', attemptStatus: t.attempts.find(a => a.id === t.currentAttemptId)?.status ?? 'pending' })),
                schedules: (s.schedules ?? []).filter(x => x.status === 'active' || x.status === 'paused').map(x => ({ id: x.id, status: x.status as 'active' | 'paused', nextRunAt: x.nextRunAt })),
                messageIds: s.messages.filter(m => m.deliveredAt === null && m.cancelledAt === undefined && !m.scheduleId).map(m => m.id),
            };
            s.archive = { at: now, source: action.source ?? 'unknown', by: ctx.ownerBy ?? 'unknown', ...(action.keepLeadSession ? { keepLeadSession: true as const } : {}), restorable };
            for (const schedule of [...(s.schedules ?? [])]) {
                if (['active', 'paused'].includes(schedule.status)) applyScheduleAction(s, actor, { type: 'schedule-cancel', scheduleId: schedule.id, version: schedule.version }, now, id);
            }
            // Close every task before cleanup so shared bots have no remaining work.
            for (const task of s.tasks) {
                if (!['done', 'cancelled'].includes(task.status)) {
                    task.status = 'cancelled'; task.closedAt = now;
                    const attempt = task.attempts.find(a => a.id === task.currentAttemptId);
                    if (attempt) attempt.status = 'cancelled';
                }
            }
            for (const message of s.messages) if (message.deliveredAt === null) message.cancelledAt ??= now;
            for (const task of s.tasks) {
                const bot = s.bots.find(b => b.id === task.assigneeBotId);
                // B-877: 「退出团队模式」 keeps the lead's session; its daemon drops the team scope and restarts it.
                if (action.keepLeadSession && bot?.root) continue;
                const existingStop = s.operations.some(o => o.type === 'stop' && o.botId === bot?.id && o.generation === bot?.generation && o.status !== 'completed');
                if (!existingStop) cleanup(task);
            }
            s.archivedAt = now;
            break;
        }
        case 'restore': {
            // B-962: 「恢复团队」— only what the archive cancelled comes back; members continue their own conversations.
            owner();
            requireTeam(s.archivedAt !== undefined, 'team_not_archived');
            if (now - s.archivedAt > TEAM_RESTORE_WINDOW_MS) throw new TeamError('restore_expired', 409, { archivedAt: s.archivedAt, windowMs: TEAM_RESTORE_WINDOW_MS });
            const restorable = archiveRestorable(s)!;
            const bots = restoreBots(s);
            // A member's cleanup must have finished: its stopped session is the one to continue.
            for (const bot of bots) {
                if (s.operations.some(o => o.botId === bot.id && o.type === 'stop' && o.status !== 'completed')) throw new TeamError('restore_cleanup_pending', 409, { botId: bot.id, botName: bot.name });
            }
            const skip = new Set(action.skipBotIds ?? []);
            const archivedAt = s.archivedAt;
            s.archiveHistory = [...(s.archiveHistory ?? []), { ...(s.archive && s.archive.at === archivedAt ? s.archive : { at: archivedAt, source: 'unknown' as const, by: 'unknown' as const }), restoredAt: now }].slice(-8);
            delete s.archive; delete s.archivedAt;
            for (const r of restorable.schedules) {
                const schedule = s.schedules?.find(x => x.id === r.id);
                if (!schedule || schedule.status !== 'cancelled') continue;
                schedule.status = r.status; schedule.nextRunAt = r.status === 'active' ? Math.max(now, r.nextRunAt ?? now) : r.nextRunAt;
                delete schedule.finishedAt; schedule.version++;
            }
            for (const messageId of restorable.messageIds) {
                const m = s.messages.find(x => x.id === messageId);
                if (m && m.deliveredAt === null && m.cancelledAt === archivedAt) delete m.cancelledAt;
            }
            for (const bot of bots) {
                const tasks = restorable.tasks.map(r => ({ r, t: s.tasks.find(t => t.id === r.id) })).filter((x): x is { r: typeof x.r; t: TeamTask } => !!x.t && x.t.assigneeBotId === bot.id && x.t.status === 'cancelled');
                if (!tasks.length) continue;
                const resume = skip.has(bot.id) || bot.transferredTo || bot.machineMovedAt !== undefined ? null : restoreSessionId(bot);
                releaseBotSession(bot); bot.generation++; assigned(bot);
                delete bot.lastEvent; delete bot.lastEventAt; delete bot.idleEscalatedAt;
                let launch: TeamTask | undefined;
                for (const { r, t } of tasks) {
                    delete t.closedAt; t.cleanup = 'none';
                    if (r.status === 'submitted') {
                        // Back to the owner's review, same attempt and result.
                        t.status = 'submitted'; t.attempts.find(a => a.id === t.currentAttemptId)!.status = 'submitted';
                    } else {
                        t.currentAttemptId = id(); t.status = 'queued';
                        t.attempts.push({ id: t.currentAttemptId, botId: bot.id, generation: bot.generation, goalVersion: t.goalVersion, status: 'pending', result: null });
                    }
                    if (!launch || (launch.status === 'submitted' && t.status !== 'submitted')) launch = t;
                }
                const op = operation(launch!, bot, 'spawn');
                op.restoreVersion = 1;
                if (resume) { op.resumeSessionId = resume; op.prompt = restoreResumePrompt(launch!, bot.root); }
                else {
                    // B-962c: the actual reason (it used to say「in use elsewhere」for every case).
                    op.restoreFallback = bot.machineMovedAt !== undefined ? 'moved: its conversation is on the computer the team moved from'
                        : skip.has(bot.id) ? 'conflict: its conversation is in another team now'
                        : bot.transferredTo ? 'transferred: its conversation was moved to another team'
                        : 'no-session: no earlier conversation of this member was recorded';
                    op.prompt = `${teamRestoreFreshNote(op.restoreFallback)}\n\n${op.prompt}`;
                }
            }
            break;
        }
        case 'move-machine': {
            // B-1006 (C-154): 「换到另一台电脑」— the team's computer died or is offline; continue on another one.
            owner();
            requireTeam(action.machineId !== s.machineId, 'same_machine');
            requireTeam(action.directory === undefined || TEAM_MOVE_DIRECTORY.test(action.directory), 'directory_not_absolute', 400);
            const from = s.machineId;
            // A member delegated from inside the lead's worktree records that worktree as its repository; it does not exist on
            // the new computer, so follow it back to the checkout it came from (the daemon does the same from its receipts).
            const source = (repository: string | null) => teamWorktreeSource(s, repository);
            const leadRepository = teamMoveRepository(s);
            // On the new computer the team's repository is `directory` (absent = the same path); any other repository keeps its path.
            // A worktree path that could not be followed back (its launch was compacted away) is the team's repository too.
            const mapped = (repository: string | null) => repository === null || repository === leadRepository || /[\\/]teams[\\/]worktrees[\\/]/.test(repository) ? action.directory ?? leadRepository : repository;
            const note = `Moved to another computer at ${new Date(now).toISOString()}: this did not finish on the previous one, whose sessions and worktrees stay there.`;
            // Nothing the old computer was asked to do can finish now (its daemon no longer lists this team).
            for (const op of s.operations) {
                if (op.status === 'completed' || (op.status === 'failed' && op.error === 'task_closed_before_spawn')) continue;
                op.status = 'completed'; op.manualResolution = { note, at: now };
                const t = s.tasks.find(x => x.id === op.taskId);
                if (op.type === 'stop' && t && t.currentAttemptId === op.attemptId && ['pending', 'failed'].includes(t.cleanup)) t.cleanup = 'done';
            }
            for (const t of s.tasks) if (['pending', 'failed'].includes(t.cleanup) && ['done', 'cancelled'].includes(t.status)) t.cleanup = 'done';
            for (const schedule of s.schedules ?? []) schedule.machineId = action.machineId;
            // Accounts are per computer: members start on the new computer's default login.
            if (s.defaults) delete s.defaults.agentProfile;
            const open = (bot: TeamBot) => s.tasks.filter(t => t.assigneeBotId === bot.id && ['queued', 'running', 'submitted'].includes(t.status));
            let relaunched = 0; let leadOp: TeamOperation | undefined;
            for (const bot of s.bots) {
                delete bot.agentProfile;
                const had = !!bot.sessionId || !!bot.previousSessionIds?.length;
                releaseBotSession(bot);
                if (had) bot.machineMovedAt = now;
                delete bot.lastEvent; delete bot.lastEventAt; delete bot.idleEscalatedAt;
                const repository = mapped(source(teamBotRepository(s, bot)));
                if (repository) bot.repository = repository;
                if (s.archivedAt !== undefined) continue; // 「恢复团队」 relaunches them on the new computer.
                let tasks = open(bot);
                let revived: string | null = null;
                // A lead with no task of its own but open delegations comes back to close them (as 「接回负责人」).
                if (!tasks.length && bot.root && teamOwnedOpenTasks(s, bot.id).total > 0) {
                    const owned = teamOwnedOpenTasks(s, bot.id);
                    const attemptId = id(); revived = id();
                    s.tasks.push({ id: revived, parentTaskId: null, goal: leadReviveGoal(s, owned, bot.id), acceptance: ['Every task you delegated is accepted or cancelled (team_inspect shows none open).', 'Report what you accepted, returned, cancelled or handed off.'], goalVersion: 1, ownerBotId: null, assigneeBotId: bot.id, status: 'queued', attempts: [{ id: attemptId, botId: bot.id, generation: bot.generation + 1, goalVersion: 1, status: 'pending', result: null }], currentAttemptId: attemptId, cleanup: 'none' });
                    tasks = open(bot);
                }
                if (!tasks.length) { if (had) bot.generation++; continue; }
                if (!repository) throw new TeamError('directory_required', 400, { botId: bot.id, botName: bot.name });
                bot.generation++; bot.managed = true; assigned(bot);
                let launch: TeamTask | undefined;
                for (const t of tasks) {
                    t.cleanup = 'none';
                    if (t.status !== 'submitted' && t.id !== revived) {
                        // A new attempt for the new session; the one on the old computer can no longer submit.
                        const previous = t.attempts.find(a => a.id === t.currentAttemptId);
                        if (previous) previous.status = 'superseded';
                        t.currentAttemptId = id(); t.status = 'queued';
                        t.attempts.push({ id: t.currentAttemptId, botId: bot.id, generation: bot.generation, goalVersion: t.goalVersion, status: 'pending', result: null });
                    }
                    if (!launch || (launch.status === 'submitted' && t.status !== 'submitted')) launch = t;
                }
                const op = operation(launch!, bot, 'spawn');
                op.machineId = action.machineId; op.machineMove = true;
                const review = launch!.status === 'submitted' ? `\nThis task is submitted and waiting for review; you will get a message if it is returned.` : '';
                op.prompt = `${teamMoveFreshNote(bot.root)}\n\n${op.prompt}${review}`;
                relaunched++;
                if (bot.root) leadOp = op;
            }
            s.machineMoves = [...(s.machineMoves ?? []), { from, to: action.machineId, at: now, relaunched }].slice(-8);
            s.machineId = action.machineId;
            operationId = leadOp?.id;
            break;
        }
        case 'join': {
            owner();
            if (action.botId) requireTeam(!s.bots.some(b => b.sessionId === action.sessionId && b.id !== action.botId), 'session_already_bound');
            let bot = action.botId ? s.bots.find(b => b.id === action.botId) : s.bots.find(b => b.sessionId === action.sessionId);
            if (action.botId) requireTeam(bot, 'bot_not_found', 404);
            if (bot && bot.sessionId === action.sessionId) { bot.name = action.name; credentialBotId = bot.id; break; }
            if (bot) {
                requireTeam(!s.operations.some(o => o.botId === bot!.id && o.status !== 'completed' && !(o.status === 'failed' && o.error === 'task_closed_before_spawn')), 'bot_has_unresolved_operations');
                requireTeam(!s.tasks.some(t => t.assigneeBotId === bot!.id && ['pending', 'failed'].includes(t.cleanup)), 'bot_cleanup_unfinished');
                releaseBotSession(bot); bot.generation++; bot.sessionId = action.sessionId; bot.name = action.name; assigned(bot);
                for (const task of s.tasks.filter(t => t.assigneeBotId === bot!.id && !['done', 'cancelled'].includes(t.status))) {
                    task.attempts.find(a => a.id === task.currentAttemptId)!.status = 'superseded';
                    task.currentAttemptId = id(); task.status = 'running';
                    task.attempts.push({ id: task.currentAttemptId, botId: bot.id, generation: bot.generation, goalVersion: task.goalVersion, status: 'running', result: null });
                }
            } else {
                requireCapacity(s.bots.length < 32, 'team_bot_limit', s.bots.length, 32);
                bot = { id: id(), name: action.name, sessionId: action.sessionId, generation: 1, root: true, managed: false, assistant: 'claude', directory: null };
                s.bots.push(bot);
            }
            credentialBotId = bot.id;
            break;
        }
        case 'delegate': {
            const parent = action.parentTaskId ? getTask(action.parentTaskId) : undefined;
            if (actor.kind === 'agent') requireTeam(parent ? parent.assigneeBotId === actor.botId : currentBot?.root, 'delegation_denied', 403);
            if (parent) requireTeam(!['done', 'cancelled', 'submitted'].includes(parent.status), 'parent_not_running');
            if (parent) {
                let depth = 1; let p: TeamTask | undefined = parent;
                while (p?.parentTaskId) { depth++; p = s.tasks.find(t => t.id === p!.parentTaskId); }
                requireCapacity(depth < 8, 'team_depth_limit', depth, 8);
            }
            let bot = action.assigneeBotId ? s.bots.find(b => b.id === action.assigneeBotId) : undefined;
            if (action.assigneeBotId) requireTeam(bot, 'bot_not_found', 404);
            if (bot && actor.kind === 'agent') requireTeam(currentBot?.root || bot.id === actor.botId || s.tasks.some(t => actorCanReadTask(s, actor, t) && t.assigneeBotId === bot!.id), 'bot_outside_scope', 403);
            let reused = false;
            if (!bot) {
                const fresh: TeamBot = { id: id(), name: action.botName ?? 'Worker', sessionId: null, generation: 1, root: false, managed: true, assistant: action.assistant ?? s.defaults?.assistant ?? 'claude', ...(action.model ? { model: action.model } : (!action.assistant || action.assistant === s.defaults?.assistant) && s.defaults?.model ? { model: s.defaults.model } : {}), directory: action.directory ?? currentBot?.directory ?? (s.machineMoves?.length ? teamMoveRepository(s) : s.bots.find(b => b.root)?.directory) ?? null };
                // B-850d: the delegate's account > the team default (same agent only: accounts are per agent) > B-902 the project's for this agent on this machine.
                const account = delegateAccount(action.agentProfile, fresh.assistant, s.defaults, ctx.projectAccounts);
                if (account !== undefined) fresh.agentProfile = account;
                // B-692: reuse a stopped member of the same shape (agent, model, folder —
                // its source repository, B-706: bot.directory is its last worktree)
                // instead of growing the roster with one-shot bots. Oldest first.
                // Only an unbound one: a bot that still holds a session (exited / stale) is
                // inactive for counting but would be messaged rather than relaunched.
                const candidate = s.bots.find(b => b.managed && !b.root && !b.sessionId && b.assistant === fresh.assistant && (teamBotModel(s, b) ?? null) === (teamBotModel(s, fresh) ?? null) && teamBotRepository(s, b) === fresh.directory && sameTeamAccount(b.agentProfile, fresh.agentProfile) && teamBotActivity(s, b, { now }) === 'inactive' && (actor.kind === 'owner' || currentBot?.root));
                if (candidate) {
                    bot = candidate; reused = true;
                    // The old name stays in the record so its history still reads right.
                    if (action.botName && action.botName !== bot.name) { bot.previousNames = [...(bot.previousNames ?? []), bot.name].slice(-16); bot.name = action.botName; }
                } else {
                    // B-692: the limit counts members, not stopped bots; the total bounds the record.
                    const members = s.bots.filter(b => teamBotActivity(s, b, { now }) !== 'inactive').length;
                    requireCapacity(members < 32, 'team_bot_limit', members, 32);
                    requireCapacity(s.bots.length < 128, 'team_bot_record_limit', s.bots.length, 128);
                    bot = fresh;
                    s.bots.push(bot);
                }
            }
            requireTeam(bot.sessionId || bot.managed, 'bot_not_bound');
            // B-850d: naming an account for an existing member sets it for its next spawn.
            if (!reused && action.assigneeBotId && action.agentProfile !== undefined) bot.agentProfile = action.agentProfile;
            // B-692: a bot whose cleanup has not finished is no longer refused (409
            // made leads create a new bot every time): the task queues and its launch
            // is claimable only after the cleanup completes (see claim-operation).
            refuseFailedCleanup(bot);
            const stopping = s.operations.some(o => o.botId === bot!.id && o.type === 'stop' && o.status !== 'completed');
            requireTeam(!s.tasks.some(t => t.assigneeBotId === bot!.id && !['done', 'cancelled'].includes(t.status)), 'bot_busy');
            const bound = !!bot.sessionId && !stopping;
            if ((action.assigneeBotId || reused) && !bound) bot.generation++;
            const attemptId = id();
            const t: TeamTask = { id: id(), parentTaskId: parent?.id ?? null, goal: action.goal, acceptance: action.acceptance, goalVersion: 1, ownerBotId: actor.kind === 'agent' ? actor.botId : null, assigneeBotId: bot.id, status: bound ? 'running' : 'queued', attempts: [{ id: attemptId, botId: bot.id, generation: bot.generation, goalVersion: 1, status: bound ? 'running' : 'pending', result: null }], currentAttemptId: attemptId, cleanup: 'none' };
            s.tasks.push(t); taskId = t.id; assigned(bot);
            if (bound) msg(t, bot.id, `New task ${t.id}: ${t.goal}\nAcceptance:\n${t.acceptance.join('\n')}`);
            else {
                // A launch never inherits the session being cleaned up.
                const op = operation(t, bot, 'spawn');
                op.sessionId = null;
                // B-1018: Optional per-delegation effort, permissionMode, worktreeMode, baseBranch.
                if (action.effort) op.effort = action.effort;
                if (action.permissionMode) {
                    const isBypass = action.permissionMode === 'bypassPermissions' || action.permissionMode === 'yolo';
                    if (!isBypass || actor.kind === 'owner' || s.permissionMode === 'bypassPermissions') {
                        op.permissionMode = action.permissionMode;
                    }
                }
                if (action.worktreeMode) op.worktreeMode = action.worktreeMode;
                if (action.baseBranch) op.baseBranch = action.baseBranch;
                if (s.defaults?.maxParallel) {
                    const reserved = occupiedTeamWorkSlots(s, true);
                    if (reserved.size > s.defaults.maxParallel) {
                        const lead = s.bots.find(b => b.root);
                        if (lead) {
                            msg(t, lead.id, `Task ${t.id} is queued for a member slot (limit ${s.defaults.maxParallel}). Parents waiting for unfinished children do not occupy work slots. Review and accept finished work to free slots, or ask the user to adjust the parallel task limit in team settings.`);
                            s.messages[s.messages.length - 1].source = 'system';
                        }
                    }
                }
            }
            break;
        }
        case 'message': {
            const t = getTask(action.taskId);
            const recipient = action.recipientBotId ?? t.assigneeBotId;
            // B-912: name the owner (the member's lead) so a member's refusal says whom to send it to instead.
            if (recipient !== t.assigneeBotId && recipient !== t.ownerBotId) throw new TeamError('recipient_outside_task', 403, t.ownerBotId ? { ownerBotId: t.ownerBotId } : undefined);
            msg(t, recipient, action.body); break;
        }
        case 'submit': {
            const t = getTask(action.taskId);
            requireTeam(actor.kind === 'owner' || actor.botId === t.assigneeBotId, 'assignee_required', 403);
            requireTeam(t.currentAttemptId === action.attemptId && t.goalVersion === action.goalVersion, 'stale_attempt');
            requireTeam(t.status === 'running', 'task_not_running');
            requireTeam(!s.tasks.some(child => child.parentTaskId === t.id && !['done', 'cancelled'].includes(child.status)), 'children_unfinished');
            refuseOwnedOpenTasks(s, t.assigneeBotId);
            const attempt = t.attempts.find(a => a.id === t.currentAttemptId)!;
            requireTeam(actor.kind === 'owner' || attempt.generation === actor.generation, 'stale_attempt');
            t.status = 'submitted'; attempt.status = 'submitted'; attempt.result = action.result;
            msg(t, t.ownerBotId, `Task ${t.id} submitted:\n${action.result}`); break;
        }
        case 'accept': {
            const t = getTask(action.taskId); controls(t); requireTeam(t.currentAttemptId === action.attemptId && t.goalVersion === action.goalVersion, 'stale_attempt'); requireTeam(t.status === 'submitted', 'task_not_submitted');
            // B-945: a task submitted before this check (or by an owner) still cannot close while its assignee owns open work.
            refuseOwnedOpenTasks(s, t.assigneeBotId);
            t.status = 'done'; t.closedAt = now; t.attempts.find(a => a.id === t.currentAttemptId)!.status = 'accepted'; cleanup(t); break;
        }
        case 'return': {
            const t = getTask(action.taskId); controls(t); requireTeam(t.currentAttemptId === action.attemptId && t.goalVersion === action.goalVersion, 'stale_attempt'); requireTeam(t.status === 'submitted', 'task_not_submitted');
            t.attempts.find(a => a.id === t.currentAttemptId)!.status = 'superseded';
            const bot = s.bots.find(b => b.id === t.assigneeBotId)!;
            t.currentAttemptId = id(); t.status = 'running';
            t.attempts.push({ id: t.currentAttemptId, botId: bot.id, generation: bot.generation, goalVersion: t.goalVersion, status: 'running', result: null }); assigned(bot);
            msg(t, t.assigneeBotId, `Revision requested (attempt ${t.currentAttemptId}): ${action.reason}`); break;
        }
        case 'cancel': {
            const t = getTask(action.taskId); controls(t); requireTeam(t.currentAttemptId === action.attemptId && t.goalVersion === action.goalVersion, 'stale_attempt'); requireTeam(!['done', 'cancelled'].includes(t.status), 'task_already_closed');
            const descendants = s.tasks.filter(child => inTaskTree(s, child, t.id) && !['done', 'cancelled'].includes(child.status));
            for (const child of descendants) { child.status = 'cancelled'; child.closedAt = now; child.attempts.find(a => a.id === child.currentAttemptId)!.status = 'cancelled'; }
            for (const child of descendants) { msg(child, child.assigneeBotId, `Cancelled: ${action.reason}`); cleanup(child); }
            break;
        }
        case 'handoff': {
            const t = getTask(action.taskId); controls(t); requireTeam(t.currentAttemptId === action.attemptId && t.goalVersion === action.goalVersion, 'stale_attempt'); requireTeam(!['done', 'cancelled'].includes(t.status), 'task_already_closed');
            requireTeam(!s.tasks.some(child => child.parentTaskId === t.id && !['done', 'cancelled'].includes(child.status)), 'children_unfinished');
            const bot = s.bots.find(b => b.id === action.assigneeBotId); requireTeam(bot, 'bot_not_found', 404);
            requireTeam(bot.id !== t.assigneeBotId, 'same_assignee');
            refuseFailedCleanup(bot);
            requireTeam(!teamCleanupHoldsSession(s, bot.id), 'bot_cleanup_pending');
            requireTeam(!s.tasks.some(other => other.assigneeBotId === bot.id && !['done', 'cancelled'].includes(other.status)), 'bot_busy');
            if (actor.kind === 'agent') requireTeam(currentBot?.root || s.tasks.some(other => actorCanReadTask(s, actor, other) && other.assigneeBotId === bot.id), 'bot_outside_scope', 403);
            cleanup(t); t.attempts.find(a => a.id === t.currentAttemptId)!.status = 'superseded';
            if (!bot.sessionId) bot.generation++;
            t.assigneeBotId = bot.id; t.currentAttemptId = id(); t.cleanup = 'none';
            t.attempts.push({ id: t.currentAttemptId, botId: bot.id, generation: bot.generation, goalVersion: t.goalVersion, status: bot.sessionId ? 'running' : 'pending', result: null });
            t.status = bot.sessionId ? 'running' : 'queued'; assigned(bot);
            if (bot.sessionId) msg(t, bot.id, `Task handed off: ${t.goal}`); else operation(t, bot, 'spawn');
            break;
        }
        case 'reconcile-operation': {
            owner();
            const op = s.operations.find(o => o.id === action.operationId); requireTeam(op, 'operation_not_found', 404);
            requireTeam(op.claimId === action.claimId && ['claimed', 'unknown', 'failed'].includes(op.status), 'stale_claim');
            const task = s.tasks.find(t => t.id === op.taskId)!;
            const attempt = task.attempts.find(a => a.id === op.attemptId);
            requireTeam(['done', 'cancelled'].includes(task.status) || attempt?.status === 'superseded', 'operation_task_still_active');
            op.status = 'completed'; op.manualResolution = { note: action.note, at: now };
            if (task.currentAttemptId === op.attemptId) task.cleanup = 'done';
            const bot = s.bots.find(b => b.id === op.botId);
            if (bot && bot.generation === op.generation && bot.sessionId === op.sessionId && !s.tasks.some(t => t.assigneeBotId === bot.id && !['done', 'cancelled'].includes(t.status))) releaseBotSession(bot);
            // B-692: a reconciled cleanup releases its session even if a launch is queued behind it.
            else if (bot && op.type === 'stop' && op.sessionId && bot.sessionId === op.sessionId) releaseBotSession(bot);
            operationId = op.id;
            break;
        }
        case 'retry-operation': {
            // B-689: the owner's「重试启动」. Only marks the request; the execution
            // computer decides what is safe to rerun against its local receipt.
            owner();
            const op = s.operations.find(o => o.id === action.operationId); requireTeam(op, 'operation_not_found', 404);
            requireTeam(op.claimId === action.claimId && ['unknown', 'failed'].includes(op.status), 'stale_claim');
            if (op.type === 'spawn') {
                const task = s.tasks.find(t => t.id === op.taskId);
                requireTeam(task?.currentAttemptId === op.attemptId && task.status === 'queued', 'operation_task_not_waiting');
            }
            op.retryRequestedAt = Math.max(now, (op.retryRequestedAt ?? 0) + 1);
            // B-706: launches queued before the fix carry the old worktree path; a retry
            // re-reads the source repository so the relaunch can succeed.
            if (op.type === 'spawn') { const bot = s.bots.find(b => b.id === op.botId); if (bot) op.directory = teamBotRepository(s, bot); }
            operationId = op.id;
            break;
        }
        case 'revive-lead': {
            // B-945: 「接回负责人」— the owner relaunches a stopped lead that still owns open tasks. Same root bot
            // (its delegations stay its own), new generation (the old credential is stale), a new root task for
            // the relaunch and a launch from the lead's source repository (B-706: never the removed worktree).
            owner();
            const bot = s.bots.find(b => b.id === action.botId); requireTeam(bot, 'bot_not_found', 404);
            const block = teamLeadReviveBlock(s, bot);
            const open = teamOwnedOpenTasks(s, bot.id);
            if (block) throw new TeamError(block, 409, { openTasks: open.total });
            refuseFailedCleanup(bot);
            bot.generation++;
            const attemptId = id();
            const task: TeamTask = { id: id(), parentTaskId: null, goal: leadReviveGoal(s, open, bot.id), acceptance: ['Every task you delegated is accepted or cancelled (team_inspect shows none open).', 'Report what you accepted, returned, cancelled or handed off.'], goalVersion: 1, ownerBotId: null, assigneeBotId: bot.id, status: 'queued', attempts: [{ id: attemptId, botId: bot.id, generation: bot.generation, goalVersion: 1, status: 'pending', result: null }], currentAttemptId: attemptId, cleanup: 'none' };
            s.tasks.push(task); taskId = task.id; assigned(bot);
            operationId = operation(task, bot, 'spawn').id;
            break;
        }
        case 'claim-operation': {
            owner(); requireTeam(action.machineId === s.machineId, 'machine_mismatch', 403);
            const op = s.operations.find(o => o.id === action.operationId); requireTeam(op, 'operation_not_found', 404);
            requireTeam(op.status === 'pending', 'operation_not_pending');
            requireTeam(op.assistant !== 'dsh' || (action.workerVersion ?? 1) >= ROLE_WORKER_VERSION, 'team_launch_upgrade_required');
            requireTeam(!op.teamLaunchVersion || action.teamLaunchVersion === 1, 'team_launch_upgrade_required');
            // B-692: a launch queued behind its bot's cleanup waits for it (the daemon retries the claim).
            // B-775: only while that cleanup still holds the member's session — a failed cleanup whose
            // session was stopped keeps just its worktree, and the launch gets a fresh one.
            if (op.type === 'spawn') requireTeam(!teamCleanupHoldsSession(s, op.botId), 'bot_cleanup_pending');
            if (op.type === 'spawn' && !s.bots.find(b => b.id === op.botId)?.root && s.defaults?.maxParallel) {
                const occupied = occupiedTeamWorkSlots(s);
                requireTeam(occupied.size < s.defaults.maxParallel, 'team_parallel_limit');
            }
            op.status = 'claimed'; op.claimId = id(); op.claimedAt = now; operationId = op.id;
            if (op.type === 'spawn') credentialBotId = op.botId;
            break;
        }
        case 'complete-operation':
        case 'fail-operation': {
            owner(); requireTeam(action.machineId === s.machineId, 'machine_mismatch', 403);
            const op = s.operations.find(o => o.id === action.operationId); requireTeam(op, 'operation_not_found', 404);
            requireTeam(op.claimId === action.claimId && ['claimed', 'unknown', 'failed'].includes(op.status), 'stale_claim');
            const bot = s.bots.find(b => b.id === op.botId)!;
            const t = s.tasks.find(t => t.id === op.taskId)!;
            if (action.type === 'fail-operation') {
                const first = op.status === 'claimed';
                op.status = action.unknown ? 'unknown' : 'failed'; op.error = action.error; op.failedAt = now;
                if (op.type === 'stop') {
                    t.cleanup = 'failed';
                    // B-775: the wrapper is gone and only its worktree is retained — unbind the session
                    // so the member can take new work (a fresh worktree); the owner still resolves this op.
                    if (action.sessionStopped && op.sessionId && bot.sessionId === op.sessionId) releaseBotSession(bot);
                    // Best effort: a full message log must never make the failure report itself fail.
                    if (first && s.messages.length < 2000) {
                        msg(t, t.ownerBotId, `Cleanup of ${bot.name} after task ${t.id} kept its resources: ${action.error.slice(0, 300)}\n${teamCleanupHoldsSession(s, bot.id) ? CLEANUP_HELD_HINT : CLEANUP_RETAINED_HINT}`);
                        if (t.ownerBotId) s.messages[s.messages.length - 1].source = 'system';
                    }
                }
            } else {
                if (op.type === 'spawn') {
                    requireTeam(action.sessionId, 'session_required', 400);
                    requireTeam(bot.generation === op.generation, 'stale_generation');
                    requireTeam(!s.bots.some(other => other.id !== bot.id && other.sessionId === action.sessionId), 'session_already_bound');
                    requireTeam(!bot.sessionId || bot.sessionId === action.sessionId, 'bot_already_bound');
                    // B-761: a newly bound session starts with no turn event — the previous
                    // generation's「idle 19:50」/「exited」described another conversation.
                    if (bot.sessionId !== action.sessionId) { delete bot.lastEvent; delete bot.lastEventAt; delete bot.idleEscalatedAt; }
                    bot.sessionId = action.sessionId; op.sessionId = action.sessionId; assigned(bot);
                    delete bot.machineMovedAt;
                    // B-962c: the daemon could not continue this member's session (the Web lists it).
                    if (op.restoreVersion === 1 && action.restoreFallback) op.restoreFallback = action.restoreFallback;
                    if (action.workingDirectory) bot.directory = action.workingDirectory;
                    if (t.currentAttemptId === op.attemptId && t.status === 'queued') { t.status = 'running'; t.attempts.find(a => a.id === op.attemptId)!.status = 'running'; }
                    // B-962: a restored member whose task waits for review is bound again (a return reaches it).
                    // B-1006: so is one relaunched by 「换到另一台电脑」.
                    else if ((op.restoreVersion === 1 || op.machineMove === true) && t.currentAttemptId === op.attemptId && t.status === 'submitted') { /* bound, awaiting review */ }
                    // B-1006: a relaunch (move / restore) whose submitted task was returned before the session came up: the
                    // returned attempt is this member's (same generation) and its revision message waits for this session.
                    else if ((op.restoreVersion === 1 || op.machineMove === true) && t.status === 'running' && t.assigneeBotId === bot.id && t.attempts.find(a => a.id === t.currentAttemptId)?.generation === op.generation) { /* bound to the returned attempt */ }
                    else operation(t, bot, 'stop', op.attemptId);
                } else {
                    if (t.currentAttemptId === op.attemptId) t.cleanup = 'done';
                    // B-692: the stopped session is unbound even when a newer launch is
                    // already queued for this bot (its generation moved on).
                    if (op.sessionId && bot.sessionId === op.sessionId) releaseBotSession(bot);
                }
                op.status = 'completed';
                // B-951: a completed operation no longer carries the text of an earlier failed try
                // (a cleanup stop that failed, then succeeded, still read as failing).
                op.error = null;
            }
            operationId = op.id; break;
        }
        case 'session-event': {
            owner();
            const bot = s.bots.find(b => b.sessionId === action.sessionId);
            requireTeam(bot, 'session_not_bound', 404);
            bot.lastEvent = action.event; bot.lastEventAt = now;
            // B-769: a turn-end idle is not a wake-up — it rides the owner's next team message
            // (digest) and team_inspect; teamIdle.escalateIdleMembers wakes on a long idle.
            if (action.event === 'idle') break;
            for (const task of s.tasks.filter(t => t.assigneeBotId === bot.id && !['done', 'cancelled'].includes(t.status))) {
                const before = s.messages.length;
                msg(task, task.ownerBotId, `Agent ${bot.name}: ${action.event}. Task ${task.id} still requires explicit submission and acceptance.`);
                if (s.messages.length > before) s.messages[s.messages.length - 1].source = 'system';
            }
            break;
        }
        case 'message-delivered': {
            const m = s.messages.find(m => m.id === action.messageId); requireTeam(m, 'message_not_found', 404);
            requireTeam(actor.kind === 'owner' || m.recipientBotId === actor.botId, 'recipient_required', 403);
            requireTeam(action.recipientBotId === m.recipientBotId, 'recipient_required', 403);
            const recipient = s.bots.find(b => b.id === m.recipientBotId);
            requireTeam(recipient?.generation === action.generation && recipient.sessionId === action.sessionId, 'stale_delivery');
            requireTeam(m.cancelledAt === undefined, 'message_cancelled');
            m.deliveredAt ??= now; acknowledgeScheduleMessage(s, m.id, now); break;
        }
    }
    s.version++;
    // B-959 / B-966: size and counts are observed (capacity, the 80% warning), never a refusal — a team over 2 MB stayed stuck for 16 h.
    warnCapacity(s, JSON.stringify(s).length, now, id);
    return { team: s, credentialBotId, operationId, taskId, scheduleId };
}
