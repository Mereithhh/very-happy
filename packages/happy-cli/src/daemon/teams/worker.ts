import { ROLE_WORKER_VERSION } from '@slopus/happy-wire';
import axios from 'axios';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, unlinkSync } from 'node:fs';
import { sessionLaunchReceipt, teamExitMarkerPath, teamRestorePointerPath, writeTeamRestorePointer } from './relaunchScope';
import { agentProfileUnavailableReason, MODEL_INTENT_CONFIG, teamRestoreFreshNote, type TeamOperation, type TeamState, type TeamResponse, type TeamAction } from '@slopus/happy-wire';
import { configuration } from '@/configuration';
import { readPersistedSessions } from '@/persistence';
import { sendUserMessage, waitForSessionKey } from '@/commands/sessionMessage';
import { teamInitialPrompt } from './initialPrompt';
import { formatTeamMessage } from './messageEnvelope';
import { detectTeamUserLanguage, teamOwnerText } from '@/teams/language';
import { accountUnavailableHint } from '@/agentProfiles/launchAccount';
import { archiveSession } from '@/sessions/sessionOps';
import type { SpawnSessionOptions, SpawnSessionResult } from '@/modules/common/registerCommonHandlers';
import { ensurePrivateDirectorySync, writePrivateFileSync } from '@/utils/secureFiles';
import { readReceipt, writeReceipt, type TeamEffectReceipt } from './journal';
import { prepareTeamWorktree, removeTeamWorktree, resolveTeamRepository } from './worktree';
import { afterStartupFailure, consumeOwnerRetry, ownerRetryPending, spawnGate, startupFailureMessage, TEAM_CLEANUP_RETRY_MS, TEAM_SPAWN_MAX_ATTEMPTS } from './spawnRetry';

/**
 * B-849b2 (QA28 P2-5): a member's model choice, recorded by the wrapper as the
 * session's intent. A member without one runs what its machine is configured
 * for, so that is its choice (`default`, 本机配置) — never the model it
 * happened to resolve to.
 */
export function teamInitialModelMeta(model: string | undefined): { model?: string; modelIntent: string } {
    return model ? { model, modelIntent: model } : { modelIntent: MODEL_INTENT_CONFIG };
}

export interface TeamWorkerDeps {
    machineId: string;
    token: string;
    spawn: (options: SpawnSessionOptions) => Promise<SpawnSessionResult>;
    stopAndWait: (sessionId: string) => Promise<void>;
    live: (sessionId: string) => boolean;
    log: (message: string) => void;
    /** B-850d: the daemon's spawn-time account check (throws `agent-profile-unavailable:<reason>`). Absent = no account support. */
    resolveAccount?: (agent: 'claude' | 'codex' | 'agy' | 'dsh', requested: string | null | undefined) => string | null;
    home?: string;
    serverUrl?: string;
    /** B-962: continue an existing session in place (restart a live one, resume a stopped one) with the env its relaunch derives. Absent = restores start fresh. */
    relaunch?: (sessionId: string) => Promise<SpawnSessionResult>;
}

/** B-850d: the spawn's `agentProfileId` for an operation (undefined = the machine default). */
export function teamOperationAccount(op: Pick<TeamOperation, 'agentProfile'>): string | null | undefined {
    if (op.agentProfile === undefined) return undefined;
    return op.agentProfile === null ? null : op.agentProfile.id;
}

/**
 * B-850d (Q3): why this member must not start, or null. A member whose account
 * is missing / expired / invalid is refused — never started on the machine
 * login. The error keeps the daemon's `agent-profile-unavailable:<reason>:`
 * prefix (the server turns it into a 「需要我决策」 item) plus the way out.
 */
export function teamAccountRefusal(resolve: TeamWorkerDeps['resolveAccount'], op: Pick<TeamOperation, 'agentProfile' | 'assistant'>): string | null {
    const agent = op.assistant === 'claude' || op.assistant === 'codex' || op.assistant === 'agy' || op.assistant === 'dsh' ? op.assistant : null;
    const requested = teamOperationAccount(op);
    if (!resolve) return null;
    if (!agent) return typeof requested === 'string' ? `agent-profile-unavailable:agent-mismatch: accounts are not supported for ${op.assistant} yet` : null;
    try {
        resolve(agent, requested);
        return null;
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return agentProfileUnavailableReason(message) ? teamAccountError(message) : null;
    }
}

function teamAccountError(raw: string): string {
    const reason = agentProfileUnavailableReason(raw);
    return `${raw}${reason ? ` — ${accountUnavailableHint(reason, 'team member')}` : ''}`.slice(0, 1000);
}

/** B-775: ` (<code>)` for a server refusal such as `bot_cleanup_pending`; never other response content. */
export function refusalCode(error: unknown): string {
    const code = axios.isAxiosError(error) ? (error.response?.data as { error?: unknown } | undefined)?.error : undefined;
    return typeof code === 'string' && /^[a-z_]{1,64}$/.test(code) ? ` (${code})` : '';
}

function persistedSpawnMatches(operationId: string) {
    return Object.entries(readPersistedSessions()).filter(([, entry]) => entry.metadata?.teamOperationId === operationId);
}

/** A daemon-owned effect runner. Server owns state; the local receipt only fences OS side effects. */
export function createTeamWorker(deps: TeamWorkerDeps) {
    const home = deps.home ?? configuration.happyHomeDir;
    const server = deps.serverUrl ?? configuration.serverUrl;
    const http = axios.create({ baseURL: server, timeout: 20_000, headers: { Authorization: `Bearer ${deps.token}` } });
    let running = false;
    let closed = false;
    let disabledUntil = 0;
    let knownSessionIds = new Set<string>();
    const action = async (teamId: string, requestId: string, value: TeamAction): Promise<TeamResponse> =>
        (await http.post(`/v1/teams/${encodeURIComponent(teamId)}/actions`, { requestId, action: value })).data;

    /** B-933: already archived on the server? Unknown (old server, network) = no, archive as before. */
    async function sessionArchived(sessionId: string): Promise<boolean> {
        try {
            const ids = (await http.post('/v1/sessions/archive-status', { sessionIds: [sessionId] })).data?.archivedSessionIds;
            return Array.isArray(ids) && ids.includes(sessionId);
        } catch {
            return false;
        }
    }

    async function complete(op: TeamOperation, receipt: TeamEffectReceipt) {
        await action(op.teamId, `complete-${op.id}`, { type: 'complete-operation', operationId: op.id, machineId: deps.machineId, claimId: receipt.claimId, ...(receipt.sessionId ? { sessionId: receipt.sessionId } : {}), ...(op.type === 'spawn' && receipt.directory ? { workingDirectory: receipt.directory } : {}), ...(op.type === 'spawn' && op.restoreVersion === 1 && receipt.restoreFallback ? { restoreFallback: receipt.restoreFallback } : {}) });
        writeReceipt(home, { ...receipt, phase: 'completed' });
    }

    /** Definite failure, no automatic relaunch (it would be refused again): the owner retries after a fix. */
    async function refuseForAccount(op: TeamOperation, receipt: TeamEffectReceipt, error: string) {
        const { retryAt: _retryAt, sessionId: _sessionId, ...rest } = receipt;
        const next: TeamEffectReceipt = { ...rest, phase: 'prepared', spawnFailures: (receipt.spawnFailures ?? 0) + 1 };
        writeReceipt(home, next);
        await action(op.teamId, `account-refused-${op.id}-${receipt.retryConsumed ?? 0}`, { type: 'fail-operation', operationId: op.id, machineId: deps.machineId, claimId: receipt.claimId, error }).catch(() => {});
        deps.log(`Teams operation ${op.id} refused: account unavailable`);
    }

    async function execute(op: TeamOperation) {
        let receipt = readReceipt(home, op.id);
        let credential: TeamResponse['credential'];
        if (!receipt) {
            // A claimed operation with no local receipt may have executed on a previous installation.
            // Only a pending operation is safe to claim and start here.
            if (op.status !== 'pending') {
                if (op.status === 'claimed' && op.claimId) {
                    await action(op.teamId, `missing-receipt-${op.id}`, { type: 'fail-operation', operationId: op.id, machineId: deps.machineId, claimId: op.claimId, error: 'Local execution receipt missing; verify the old process before manual reconciliation', unknown: true });
                }
                return;
            }
            const claimed = await action(op.teamId, `claim-${op.id}`, { type: 'claim-operation', operationId: op.id, ...(op.assistant === 'dsh' ? { workerVersion: ROLE_WORKER_VERSION } : {}), machineId: deps.machineId, ...(op.teamLaunchVersion === 1 ? { teamLaunchVersion: 1 as const } : {}) });
            if (!claimed.operation?.claimId) throw new Error('Operation claim did not return a receipt');
            op = claimed.operation;
            credential = claimed.credential;
            receipt = { operationId: op.id, teamId: op.teamId, claimId: op.claimId!, phase: 'prepared' };
            writeReceipt(home, receipt);
        }
        if (receipt.phase === 'completed') return;
        let sessionStopped = false;
        try {
            if (op.type === 'spawn') {
                // B-689: the owner's「重试启动」. For an uncertain spawn the owner has confirmed
                // the old process is gone; a wrapper that DID report for this op still wins.
                if (ownerRetryPending(op, receipt) && (receipt.phase === 'prepared' || (receipt.phase === 'spawning' && persistedSpawnMatches(op.id).length === 0))) {
                    receipt = consumeOwnerRetry(op, receipt);
                    writeReceipt(home, receipt);
                    deps.log(`Teams operation ${op.id} relaunch requested by owner`);
                }
                if (receipt.phase === 'prepared' && spawnGate(receipt, Date.now()) !== 'run') return;
                if (receipt.phase === 'prepared') {
                    // Retrying a prepared receipt is safe: spawning has not begun. Re-read the same
                    // claim response to recover the credential if this daemon restarted.
                    if (!credential) credential = (await action(op.teamId, `claim-${op.id}`, { type: 'claim-operation', operationId: op.id, ...(op.assistant === 'dsh' ? { workerVersion: ROLE_WORKER_VERSION } : {}), machineId: deps.machineId, ...(op.teamLaunchVersion === 1 ? { teamLaunchVersion: 1 as const } : {}) })).credential;
                    if (!credential) throw new Error('No scoped credential for worker');
                    const current: TeamState = (await http.get(`/v1/teams/${encodeURIComponent(op.teamId)}`)).data.team;
                    const task = current.tasks.find(t => t.id === op.taskId);
                    if (!task) throw new Error('Task state unavailable; refusing to start');
                    if (task.currentAttemptId !== op.attemptId || ['done', 'cancelled'].includes(task.status)) {
                        await action(op.teamId, `cancelled-before-spawn-${op.id}`, { type: 'fail-operation', operationId: op.id, machineId: deps.machineId, claimId: receipt.claimId, error: 'task_closed_before_spawn' });
                        writeReceipt(home, { ...receipt, phase: 'completed' });
                        return;
                    }
                    if (!op.directory) throw new Error('No repository selected for worker');
                    // B-850d: refuse before preparing anything; waits for the owner's「重试启动」after a fix.
                    const refusal = teamAccountRefusal(deps.resolveAccount, op);
                    if (refusal) { await refuseForAccount(op, receipt, refusal); return; }
                    // B-962: 「恢复团队」 — continue the member's own conversation in its own worktree.
                    if (op.restoreVersion === 1 && op.resumeSessionId && !receipt.restoreFallback) {
                        const continued = await continueSession(op, receipt, credential);
                        if (continued) receipt = continued;
                        else receipt = readReceipt(home, op.id)!;
                    }
                }
                if (receipt.phase === 'prepared') {
                    if (!credential) credential = (await action(op.teamId, `claim-${op.id}`, { type: 'claim-operation', operationId: op.id, ...(op.assistant === 'dsh' ? { workerVersion: ROLE_WORKER_VERSION } : {}), machineId: deps.machineId, ...(op.teamLaunchVersion === 1 ? { teamLaunchVersion: 1 as const } : {}) })).credential;
                    if (!credential) throw new Error('No scoped credential for worker');
                    if (!op.directory) throw new Error('No repository selected for worker');
                    let resource: { directory: string; repository: string; branch?: string; noWorktree?: true };
                    try {
                        if (op.worktreeMode === 'none') {
                            // B-1018: run directly in the specified directory without creating a worktree.
                            if (!existsSync(op.directory)) throw new Error(`Directory does not exist: ${op.directory}`);
                            resource = { directory: op.directory, repository: op.directory, noWorktree: true };
                        } else {
                            // B-706: reactivating a bot must never reuse its removed worktree path.
                            const repository = await resolveTeamRepository(home, op.directory, id => { try { return readReceipt(home, id)?.repository; } catch { return undefined; } });
                            resource = op.baseBranch
                                ? await prepareTeamWorktree(home, repository, op.id, 'teams', deps.log, op.baseBranch)
                                : await prepareTeamWorktree(home, repository, op.id, 'teams', deps.log);
                        }
                    } catch (error) {
                        // A preflight failure is definite (nothing was spawned): report the cause and
                        // back off like a startup failure instead of failing again on every poll.
                        const now = Date.now();
                        receipt = afterStartupFailure(receipt, now);
                        writeReceipt(home, receipt);
                        const detail = error instanceof Error ? error.message : 'Team worktree could not be prepared';
                        await action(op.teamId, `preflight-failure-${op.id}-${receipt.retryConsumed ?? 0}-${receipt.spawnFailures}`, { type: 'fail-operation', operationId: op.id, machineId: deps.machineId, claimId: receipt.claimId, error: startupFailureMessage(detail, receipt, now).slice(0, 1000) }).catch(() => {});
                        deps.log(`Teams operation ${op.id} preflight failed (${receipt.spawnFailures}/${TEAM_SPAWN_MAX_ATTEMPTS})`);
                        return;
                    }
                    const scopes = join(home, 'teams', 'scopes');
                    ensurePrivateDirectorySync(scopes);
                    const scopeFile = join(scopes, `${op.id}.json`);
                    writePrivateFileSync(scopeFile, JSON.stringify({ serverUrl: server, scopeToken: credential.token, teamId: op.teamId, botId: op.botId, taskId: op.taskId, attemptId: op.attemptId }));
                    receipt = { ...receipt, ...resource, scopeFile, phase: 'spawning' };
                    writeReceipt(home, receipt); // BEFORE spawn; uncertainty never authorizes a second spawn
                    const account = teamOperationAccount(op);
                    const spawnPermissionMode = op.permissionMode === 'bypassPermissions' ? 'bypassPermissions' : (op.permissionMode ?? 'default');
                    const spawned = await deps.spawn({ directory: resource.directory, agent: op.assistant === 'pi-acp' ? 'pi' : op.assistant, permissionMode: spawnPermissionMode, spawnedBy: 'teams', environmentVariables: { VH_TEAM_SCOPE_FILE: scopeFile, VH_TEAM_OPERATION_ID: op.id }, ...(account !== undefined ? { agentProfileId: account } : {}) });
                    if (spawned.type === 'error' && agentProfileUnavailableReason(spawned.errorMessage)) {
                        // The account went bad between the check and the spawn: nothing started.
                        await refuseForAccount(op, receipt, teamAccountError(spawned.errorMessage));
                        return;
                    }
                    if (spawned.type === 'error' && spawned.startupExit?.exited) {
                        // B-689: the wrapper is confirmed gone — a definite failure, not an
                        // uncertain spawn. Back to `prepared` with a backed-off relaunch.
                        const now = Date.now();
                        receipt = afterStartupFailure(receipt, now);
                        writeReceipt(home, receipt);
                        await action(op.teamId, `startup-failure-${op.id}-${receipt.retryConsumed ?? 0}-${receipt.spawnFailures}`, { type: 'fail-operation', operationId: op.id, machineId: deps.machineId, claimId: receipt.claimId, error: startupFailureMessage(spawned.errorMessage, receipt, now).slice(0, 1000) }).catch(() => {});
                        deps.log(`Teams operation ${op.id} startup failed (${receipt.spawnFailures}/${TEAM_SPAWN_MAX_ATTEMPTS}); ${receipt.retryAt !== undefined ? 'will relaunch' : 'waiting for owner retry'}`);
                        return;
                    }
                    if (spawned.type !== 'success') throw new Error(spawned.type === 'error' ? spawned.errorMessage : 'Directory approval required');
                    receipt = { ...receipt, sessionId: spawned.sessionId, phase: 'spawned' };
                    writeReceipt(home, receipt);
                }
                if (receipt.phase === 'spawning' && receipt.restoring) {
                    // B-962: a continued session is the receipt's own; it either came back or the relaunch is retried.
                    if (!deps.live(receipt.sessionId!)) throw new Error('Restored session did not come back; it will be relaunched');
                    receipt = { ...receipt, phase: 'spawned' };
                    writeReceipt(home, receipt);
                }
                if (receipt.phase === 'spawning') {
                    // The wrapper registers metadata + key before spawn completes. A persisted exact
                    // correlation is positive evidence, while absence is NOT evidence of failure.
                    const matches = persistedSpawnMatches(op.id);
                    if (matches.length !== 1) throw new Error('Spawn outcome unknown; reconcile the worker before retrying');
                    receipt = { ...receipt, sessionId: matches[0][0], phase: 'spawned' };
                    writeReceipt(home, receipt);
                }
                if (receipt.phase === 'spawned') {
                    const current: TeamState = (await http.get(`/v1/teams/${encodeURIComponent(op.teamId)}`)).data.team;
                    const task = current.tasks.find(t => t.id === op.taskId);
                    const bot = current.bots.find(b => b.id === op.botId);
                    const active = task?.currentAttemptId === op.attemptId && !['done', 'cancelled'].includes(task.status) && bot?.generation === op.generation;
                    if (!active) {
                        // A late wrapper must never receive the withdrawn task. Stop it first;
                        // then report the known session so the server can retain cleanup work.
                        await deps.stopAndWait(receipt.sessionId!);
                        await complete(op, receipt);
                        return;
                    }
                    const key = await waitForSessionKey(receipt.sessionId!, 10_000);
                    // B-962: a continued conversation already has the team skill; it reads what changed.
                    // B-962c: op.prompt is the「continue where you left off」text; a fresh session gets the task with the actual reason.
                    const base = receipt.restoreFallback && task ? `Task ${task.id}\n${teamRestoreFreshNote(receipt.restoreFallback)}\n\nYour task:\n${task.goal}\nAcceptance:\n${task.acceptance.join('\n')}` : op.prompt;
                    const prompt = receipt.restoring ? op.prompt : teamInitialPrompt(base, bot?.root === true, receipt.directory, detectTeamUserLanguage(teamOwnerText(current.tasks) ?? op.prompt));
                    await sendUserMessage(receipt.sessionId!, key, prompt, 'teams', { localId: `teams-initial-${op.id}`, ...(op.effort ? { effort: op.effort } : {}), sentFrom: 'team', ...(receipt.restoring ? {} : teamInitialModelMeta(op.model)) });
                    receipt = { ...receipt, phase: 'delivered' };
                    writeReceipt(home, receipt);
                }
                await complete(op, receipt);
            } else {
                // B-691: a retained cleanup is re-checked every few minutes (it used to
                // stop/archive/inspect every 5 s, ~2000 times a week per entry), and at
                // once when the owner chooses「重试清理」.
                if (ownerRetryPending(op, receipt)) {
                    const { retryAt: _retryAt, ...rest } = receipt;
                    receipt = { ...rest, retryConsumed: op.retryRequestedAt };
                    writeReceipt(home, receipt);
                    deps.log(`Teams operation ${op.id} cleanup retry requested by owner`);
                } else if (receipt.retryAt !== undefined && Date.now() < receipt.retryAt) return;
                const team: TeamState = (await http.get(`/v1/teams/${encodeURIComponent(op.teamId)}`)).data.team;
                const latest = team.operations.find(candidate => candidate.id === op.id);
                if (latest?.status === 'completed') { writeReceipt(home, { ...receipt, phase: 'completed' }); return; }
                const bot = team.bots.find(candidate => candidate.id === op.botId);
                // B-775: the target is the op's own session, whatever the member's generation now is:
                // a task delegated while this cleanup ran bumps the generation (its launch waits for
                // us), and requiring the old one made every retry fail with "binding changed", so
                // the member could never take work again. Only a session moved to another team
                // (B-730) is no longer ours to stop.
                if (!bot || (op.sessionId && bot.transferredTo?.sessionId === op.sessionId)) throw new Error('Worker binding changed; preserve resources for reconciliation');
                if (op.sessionId) {
                    await deps.stopAndWait(op.sessionId);
                    // B-933: a cleanup stuck on its worktree step re-archived the same session on
                    // every retry. Archive once; the server's audit names the source.
                    if (!(await sessionArchived(op.sessionId))) await archiveSession(op.sessionId, { source: 'team-cleanup' });
                    sessionStopped = true;
                }
                // Archiving hides a team, it never authorizes deleting its worktrees.
                if (team.archivedAt !== undefined) { await complete(op, receipt); return; }
                // Cleanup targets the exact wrapper's original resource receipt, never arbitrary paths.
                // A return creates a new attempt while keeping the same wrapper/worktree.
                // Resource ownership follows that exact binding, not the latest attempt id.
                const origins = team.operations.filter(candidate => candidate.type === 'spawn' && candidate.botId === op.botId && candidate.generation === op.generation && candidate.sessionId === op.sessionId);
                if (origins.length !== 1) throw new Error('Original worktree ownership is unknown; manual reconciliation required');
                const resource = readReceipt(home, origins[0].id);
                if (resource?.noWorktree || origins[0].worktreeMode === 'none') {
                    // B-1018: worker ran directly in the target directory without a dedicated worktree.
                    await complete(op, receipt);
                    return;
                }
                if (!resource?.directory || !resource.repository || !resource.branch) throw new Error('Original worktree receipt is missing; manual reconciliation required');
                // B-945: a member delegated from its lead's worktree recorded that worktree as its repository;
                // once the lead's cleanup removed it, every member cleanup failed (`git -C <removed>`). Follow
                // the removed team worktree back to its source checkout, as a launch does (B-706).
                const repository = await resolveTeamRepository(home, resource.repository, id => { try { return readReceipt(home, id)?.repository; } catch { return undefined; } }).catch(() => resource.repository!);
                await removeTeamWorktree({ ...resource, repository });
                await complete(op, receipt);
            }
        } catch (error) {
            const unknown = op.type === 'spawn' && receipt.phase === 'spawning';
            // Keep the receipt and claim: a subsequent pass can recover partial spawn/message/cleanup.
            const detail = error instanceof Error ? error.message : 'Team operation failed';
            if (op.type === 'stop') {
                receipt = { ...receipt, retryAt: Date.now() + TEAM_CLEANUP_RETRY_MS };
                try { writeReceipt(home, receipt); } catch { /* retried on the next pass */ }
            }
            // B-691: one request per distinct reason, so a changed reason (e.g. the owner
            // pushed but left a file) replaces the stale one instead of replaying it.
            // B-775: a cleanup that already stopped its wrapper says so — the server then unbinds the
            // session so the member can take new work while the worktree waits for the owner.
            await action(op.teamId, `failure-${op.id}-${receipt.phase}-${createHash('sha256').update(detail).digest('hex').slice(0, 12)}${sessionStopped ? '-stopped' : ''}`, { type: 'fail-operation', operationId: op.id, machineId: deps.machineId, claimId: receipt.claimId, error: detail.slice(0, 1000), unknown, ...(sessionStopped ? { sessionStopped: true } : {}) }).catch(() => {});
            deps.log(`Teams operation ${op.id} ${unknown ? 'needs reconciliation' : 'will retry'}`);
        }
    }

    /**
     * B-962: the restore launch of a member continues `op.resumeSessionId` in the worktree it ran in:
     * scope for the new launch, this machine forgets the exit (a lead that left team mode), relaunches
     * point at this launch, then the session restarts (live) or resumes (stopped). Returns the receipt
     * in `spawned`, or null after recording a fallback (the caller then launches fresh, like B-945).
     */
    async function continueSession(op: TeamOperation, receipt: TeamEffectReceipt, credential: TeamResponse['credential']): Promise<TeamEffectReceipt | null> {
        const sessionId = op.resumeSessionId!;
        const fallback = (reason: string) => { writeReceipt(home, { ...receipt, restoreFallback: reason.slice(0, 300) }); deps.log(`Teams operation ${op.id}: ${sessionId} not continued (${reason}); launching fresh`); return null; };
        if (!deps.relaunch) return fallback('this daemon cannot relaunch sessions');
        if (!credential) return fallback('no scoped credential');
        const origin = sessionLaunchReceipt(home, sessionId);
        if (!origin) return fallback('not-tracked: its launch is not known on this machine');
        if (!existsSync(origin.directory!)) return fallback(`cwd-missing: its worktree ${origin.directory} is gone`);
        const scopes = join(home, 'teams', 'scopes');
        ensurePrivateDirectorySync(scopes);
        const scopeFile = join(scopes, `${op.id}.json`);
        writePrivateFileSync(scopeFile, JSON.stringify({ serverUrl: server, scopeToken: credential.token, teamId: op.teamId, botId: op.botId, taskId: op.taskId, attemptId: op.attemptId }));
        const next: TeamEffectReceipt = { ...receipt, directory: origin.directory, repository: origin.repository, branch: origin.branch, scopeFile, sessionId, restoring: true, phase: 'spawning' };
        writeReceipt(home, next);
        try { unlinkSync(teamExitMarkerPath(home, sessionId)); } catch (error: any) { if (error?.code !== 'ENOENT') throw error; }
        writeTeamRestorePointer(home, sessionId, op.id);
        const result = await deps.relaunch(sessionId);
        if (result.type !== 'success') {
            try { unlinkSync(teamRestorePointerPath(home, sessionId)); } catch { /* best effort */ }
            receipt = { ...next, phase: 'prepared', restoring: undefined, sessionId: undefined, directory: undefined, repository: undefined, branch: undefined, scopeFile: undefined };
            return fallback(result.type === 'error' ? result.errorMessage : result.type);
        }
        const spawned: TeamEffectReceipt = { ...next, phase: 'spawned' };
        writeReceipt(home, spawned);
        deps.log(`Teams operation ${op.id}: continued ${sessionId} in ${origin.directory}`);
        return spawned;
    }

    async function deliver(team: TeamState) {
        for (const message of team.messages) {
            if (closed || message.deliveredAt !== null || message.cancelledAt !== undefined) continue;
            const bot = team.bots.find(b => b.id === message.recipientBotId);
            // Do not deliver into a dead session and call it consumed; leave it pending for rebind.
            if (!bot?.sessionId || !deps.live(bot.sessionId)) continue;
            try {
                const key = await waitForSessionKey(bot.sessionId, 0);
                if (message.scheduleId) {
                    // Pause/cancel can race the poll snapshot. Re-check immediately before sending;
                    // a request already in flight still cannot be recalled from the session queue.
                    const current: TeamState = (await http.get(`/v1/teams/${encodeURIComponent(team.id)}`)).data.team;
                    const pending = current.messages.find(m => m.id === message.id);
                    const binding = current.bots.find(b => b.id === bot.id);
                    if (!pending || pending.cancelledAt !== undefined || pending.deliveredAt !== null || binding?.generation !== bot.generation || binding.sessionId !== bot.sessionId) continue;
                }
                const sender = message.source === 'system' ? 'System' : message.senderBotId ? team.bots.find(b => b.id === message.senderBotId)?.name ?? 'teammate' : 'Owner';
                const body = formatTeamMessage({ id: message.id, taskId: message.taskId, scheduleId: message.scheduleId, sender, body: message.body, language: detectTeamUserLanguage(teamOwnerText(team.tasks) ?? message.body) });
                await sendUserMessage(bot.sessionId, key, body, 'teams', { localId: `teams-message-${message.id}-${bot.generation}`, sentFrom: 'team' });
                await action(team.id, `delivered-${message.id}-${bot.generation}`, { type: 'message-delivered', messageId: message.id, recipientBotId: bot.id, generation: bot.generation, sessionId: bot.sessionId });
            } catch { deps.log(`Teams message ${message.id} remains pending`); }
        }
    }

    const eventDir = join(home, 'teams', 'events');
    function report(sessionId: string, event: 'idle' | 'blocked' | 'exited') {
        if (closed) return;
        try {
            ensurePrivateDirectorySync(eventDir);
            const id = randomUUID();
            writePrivateFileSync(join(eventDir, `${id}.json`), JSON.stringify({ id, sessionId, event, createdAt: Date.now() }));
        } catch { deps.log('Teams event could not be persisted'); }
    }
    async function flushEvents(teams: TeamState[]) {
        let files: string[];
        try { files = readdirSync(eventDir); } catch { return; }
        for (const file of files) {
            if (!/^[a-f0-9-]+\.json$/.test(file)) continue;
            const path = join(eventDir, file);
            try {
                const event = JSON.parse(readFileSync(path, 'utf8'));
                const team = teams.find(t => t.bots.some(b => b.sessionId === event.sessionId));
                if (!team) {
                    // The successful full machine snapshot proves this binding is retired.
                    // Keep a short window for a spawn whose server acknowledgement is in flight.
                    if (typeof event.createdAt === 'number' && Date.now() - event.createdAt > 60_000) unlinkSync(path);
                    continue;
                }
                await action(team.id, event.id, { type: 'session-event', sessionId: event.sessionId, event: event.event });
                unlinkSync(path);
            } catch { /* preserved for reconciliation */ }
        }
    }

    async function tick() {
        if (running || closed || Date.now() < disabledUntil) return;
        running = true;
        try {
            try {
                await http.post('/v1/teams/schedules/tick', { machineId: deps.machineId });
            } catch (error) {
                // Older servers do not have schedules; ordinary Teams must keep working.
                const status = axios.isAxiosError(error) ? error.response?.status : undefined;
                if (status !== 404) deps.log('Teams schedule advancement unavailable; regular reconciliation continues');
            }
            const { data } = await http.get<{ operations: TeamOperation[]; teams: TeamState[] }>('/v1/teams/operations', { params: { machineId: deps.machineId, schedulesVersion: 1, teamLaunchVersion: 1, teamArchiveVersion: 1, teamRestoreVersion: 1, workerVersion: ROLE_WORKER_VERSION } });
            knownSessionIds = new Set((data.teams ?? []).flatMap(team => team.bots.flatMap(bot => bot.sessionId ? [bot.sessionId] : [])));
            // Limit simultaneous launch IO; a running model does not occupy this polling slot.
            for (const op of data.operations) {
                if (closed) break;
                // B-775: say why (e.g. bot_cleanup_pending) — a bare "remains pending" every 5 s hid a launch
                // that could never be claimed. Only the server's error code is logged, never the body.
                try { await execute(op); } catch (error) { deps.log(`Teams operation ${op.id} remains pending${refusalCode(error)}`); }
            }
            await flushEvents(data.teams ?? []);
            for (const team of data.teams ?? []) await deliver(team);
        } catch (error) {
            const status = axios.isAxiosError(error) ? error.response?.status : undefined;
            disabledUntil = Date.now() + (status === 404 || status === 403 ? 60_000 : 10_000);
            // Never log Axios config/headers or response bodies (may contain scoped credentials).
            if (status !== 404 && status !== 403) deps.log(`Teams reconciliation unavailable${status ? ` (${status})` : ''}`);
        } finally { running = false; }
    }
    const timer = setInterval(() => { void tick(); }, 5_000);
    timer.unref();
    void tick();
    /**
     * B-730: rebuild a relaunched member's missing scope file. Replaying this
     * daemon's own claim request returns the bot's current credential; only an
     * unchanged binding (same session, same generation, live team) qualifies.
     */
    async function recoverScope(operationId: string, sessionId: string, scopeFile: string): Promise<void> {
        const teams: TeamState[] = (await http.get('/v1/teams')).data.teams ?? [];
        const team = teams.find(candidate => candidate.archivedAt === undefined && candidate.operations.some(op => op.id === operationId));
        const op = team?.operations.find(candidate => candidate.id === operationId);
        if (!team || !op || op.type !== 'spawn' || op.machineId !== deps.machineId) throw new Error('No live team launch for this session');
        const bot = team.bots.find(candidate => candidate.id === op.botId);
        if (!bot || bot.sessionId !== sessionId || bot.generation !== op.generation) throw new Error('Team binding changed; not restoring its scope');
        const claimed = await action(op.teamId, `claim-${op.id}`, { type: 'claim-operation', operationId: op.id, ...(op.assistant === 'dsh' ? { workerVersion: ROLE_WORKER_VERSION } : {}), machineId: deps.machineId, ...(op.teamLaunchVersion === 1 ? { teamLaunchVersion: 1 as const } : {}) });
        if (!claimed.credential?.token || claimed.credential.botId !== op.botId) throw new Error('Team did not reissue the member credential');
        ensurePrivateDirectorySync(join(home, 'teams', 'scopes'));
        writePrivateFileSync(scopeFile, JSON.stringify({ serverUrl: server, scopeToken: claimed.credential.token, teamId: op.teamId, botId: op.botId, taskId: op.taskId, attemptId: op.attemptId }));
    }
    return { tick, report, recoverScope, hasSession: (id: string) => knownSessionIds.has(id), get busy() { return running; }, stop: () => { closed = true; clearInterval(timer); } };
}
