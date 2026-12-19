/**
 * Daemon-side executor for B-496 Automations. Its own loop next to the
 * Teams worker: claim due runs for this machine, execute them (spawn a
 * session, continue a sticky one, send into a fixed one, or run a script),
 * renew leases, and decide completion.
 *
 * The server owns run state (claim fencing by claimId, lease expiry, maxRuntime).
 * Locally only two things matter: the receipt file, which guarantees a run id
 * is never spawned twice across restarts, and the completion judgement —
 * an explicit `automation_report` from the agent wins (we learn it from the
 * lease-renewal response); otherwise the wrapper's B-466 turn edge
 * (turn_started → turn_ended) followed by a log read anchored on this run's
 * own prompt confirms the turn ended and takes the agent's final text as the
 * summary.
 *
 * B-548: an automation with a `precheck` runs it first (tracked like a script,
 * so leases renew and a cancel kills it); exit 0 runs the action, anything
 * else reports the run `skipped` with a reason code. Claims announce the
 * `precheck` capability — the server never hands a precheck run to a daemon
 * that does not.
 *
 * Two independent timers: lease renewal (never blocked by a slow spawn) and
 * the claim/monitor tick. Claimed runs execute concurrently, bounded by
 * AUTOMATION_MAX_CONCURRENT minus what is already tracked.
 */
import { homedir } from 'node:os';
import { realpathSync } from 'node:fs';
import { join, isAbsolute, resolve } from 'node:path';
import type { ChildProcess } from 'node:child_process';
import {
    AUTOMATION_DAEMON_CAPABILITY_STICKY_TARGET, isPiSession, AUTOMATION_CLAIM_MAX_RUNS, AUTOMATION_DAEMON_CAPABILITY_MAIN_AGENT, AUTOMATION_DAEMON_CAPABILITY_PRECHECK, AUTOMATION_DEFAULT_LEASE_MS, AUTOMATION_SUMMARY_MAX_CHARS, isAutomationRunTerminal, resolveLaunchAgentProfile,
    type AutomationAction, type AutomationClaimedRun, type AutomationReport,
} from '@slopus/happy-wire';
import { configuration } from '@/configuration';
import { readPersistedSessions } from '@/persistence';
import { sendUserMessage, waitForSessionKey } from '@/commands/sessionMessage';
import { resolveFirstMessageMeta, resolveSpawnPermissionMode } from '@/commands/spawnDefaults';
import { readSessionLog, TURN_WINDOW } from '@/sessions/sessionOps';
import { analyzeLatestTurn, userPromptText, type TurnState } from '@/sessions/turnState';
import { sanitizeSpawnPermissionMode } from '@/daemon/spawnPermissionMode';
import { isSpawnAgent } from '@/utils/spawnAgents';
import { accountUnavailableError } from '@/agentProfiles/launchAccount';
import type { SpawnSessionOptions, SpawnSessionResult } from '@/modules/common/registerCommonHandlers';
import { AutomationsRequestError, createAutomationsClient, isAutomationsUnavailable, type AutomationsClient } from '@/automations/client';
import { clipAutomationReport, clipText, renderAction, renderTemplate, type TemplateContext } from '@/automations/template';
import { matchesAutomationWorktree, prepareTeamWorktree } from '@/daemon/teams/worktree';
import { readReceipts, writeReceipt, type AutomationReceipt } from './receipts';
import { runScript as defaultRunScript, terminateScriptTree, type ScriptRunOptions, type ScriptRunResult } from './script';
import { appendPrecheckOutput, defaultPrecheckCwd, selfCommand, evaluatePrecheck, precheckTimeoutMs, runPrecheck as defaultRunPrecheck, type PrecheckResult, type PrecheckRunOptions } from './precheck';

export const AUTOMATION_TICK_MS = 5_000;
export const AUTOMATION_LEASE_RENEW_MS = 30_000;
/** Log reads for a session that has not confirmed its turn end are spaced by this. */
export const AUTOMATION_LOG_READ_MS = 30_000;
/** How often "automations unavailable (404)" may be logged. */
export const AUTOMATION_UNAVAILABLE_LOG_MS = 10 * 60_000;
export const AUTOMATION_MAX_CONCURRENT = AUTOMATION_CLAIM_MAX_RUNS;
export const AUTOMATION_SPAWNED_BY = 'automation';

export interface AutomationRunnerDeps {
    machineId: string;
    token: string;
    spawn: (options: SpawnSessionOptions) => Promise<SpawnSessionResult>;
    /** The daemon tracks a live wrapper process for this session. */
    live: (sessionId: string) => boolean;
    serverMetadata?: (id: string) => Promise<import('@/api/types').Metadata | null>;
    sessionMetadata?: (id: string) => import('@/api/types').Metadata | undefined;
    /**
     * B-587 review P2-5: bring a HIBERNATED target back (same path as the web's
     * wake) and resolve true once it is live again; false = not hibernated /
     * could not wake in time. Absent = old wiring: no wake attempt.
     */
    wakeHibernated?: (sessionId: string) => Promise<boolean>;
    /** B-587: the session's wrapper exited by idle hibernation (its restore record says so). */
    isHibernated?: (sessionId: string) => boolean;
    /** A turn is in flight per the wrapper's B-466 heartbeat. */
    turnActive: (sessionId: string) => boolean;
    /** B-507: background tasks still in flight per the wrapper's report (0 when
     *  unknown / lease expired). A run whose turn ended is not done while > 0. */
    backgroundTasks?: (sessionId: string) => number;
    log: (message: string) => void;
    /** B-649: put a spawned session in the automation's project (quiet variant) before its first message. */
    joinProject?: (sessionId: string, projectId: string) => Promise<unknown>;
    /**
     * B-850d: this machine's accounts. `resolve` = the daemon's spawn check
     * (throws `agent-profile-unavailable:<reason>` for a missing / unusable
     * account); `rebind` moves a sticky session onto the run's account (in-place
     * restart, history kept). Absent = no account support: runs ignore it.
     */
    accounts?: {
        isRebinding?: (id: string) => boolean;
        sessionAccount: (sessionId: string) => string | null;
        resolve: (agent: AccountAgent, requested: string | null | undefined) => string | null;
        rebind: (sessionId: string, accountId: string | null) => Promise<void>;
    };
    home?: string;
    serverUrl?: string;
    client?: AutomationsClient;
    runScript?: (options: ScriptRunOptions) => Promise<ScriptRunResult>;
    runPrecheck?: (options: PrecheckRunOptions) => Promise<PrecheckResult>;
    /** Turn state of `sessionId` anchored on the prompt of `runId`. */
    readTurn?: (sessionId: string, runId: string) => Promise<TurnState>;
    send?: (sessionId: string, text: string, meta: { localId: string; model?: string | null; permissionMode?: string; effort?: string | null; modelIntent?: string; effortIntent?: string }) => Promise<void>;
    prepareWorktree?: (home: string, repository: string, id: string, origin: 'automation') => Promise<{ directory: string }>;
    now?: () => number;
    tickMs?: number;
}

interface Tracked {
    runId: string;
    automationId: string;
    claimId: string;
    kind: 'spawn' | 'send' | 'script';
    sessionId?: string;
    child?: ChildProcess;
    /** A turn_started was observed (or assumed after a restart). */
    sawTurn: boolean;
    startedAt: number;
    lastLeaseAt: number;
    /** Earliest time for the next log read while the turn has not confirmed its end. */
    nextLogReadAt: number;
    attentionReported: boolean;
    exited: boolean;
    /** B-587: the target session is being woken from hibernation; monitor leaves it alone (lease renewal does not). */
    waking?: boolean;
    /** B-507: the turn ended but background tasks were still running (logged once). */
    waitingOnBackground?: boolean;
    /** `running` report not yet accepted; re-attached to every renewal until it is. */
    pendingRunning?: { sessionId: string; stickyKey?: string };
    /** Final report that failed to send; retried each tick. */
    pendingFinal?: AutomationReport;
    /** B-850d: the sticky key this run continued (cleared when the new account rejects the history). */
    stickyKey?: string;
}

/** B-850d: a run refused because its account is missing / expired / invalid (「需要我决策」). */
export const AUTOMATION_ACCOUNT_UNAVAILABLE = 'account_unavailable';

/**
 * B-850d: a sticky Codex session moved to an account that rejects its history
 * (another org's encrypted reasoning). The run fails with this reason — it is
 * not re-run (its side effects may have started) — and the sticky binding is
 * cleared, so the next run starts a fresh session on the new account.
 */
export const AUTOMATION_ACCOUNT_HISTORY_REJECTED = 'account_history_rejected';

/** attentionReason of a failed / cancelled turn: an account refusal (B-850d) is its own reason. */
export function turnFailureReason(turn: Pick<TurnState, 'status' | 'refusal'>): string {
    if (turn.refusal === 'agent-profile-unavailable') return AUTOMATION_ACCOUNT_UNAVAILABLE;
    if (turn.refusal === 'agent-profile-history-rejected') return AUTOMATION_ACCOUNT_HISTORY_REJECTED;
    return `turn_${turn.status}`;
}

/** The agents whose automation runs carry an account (B-850d; B-970b dsh; gemini/agy). */
export type AccountAgent = 'claude' | 'codex' | 'dsh' | 'gemini' | 'agy';

/**
 * B-850d: before a sticky session gets this run, make it run on the run's
 * account (`requested` undefined = keep its own). Returns the refusal, or null.
 * Unusable → refused (not rebound, not sent); different → rebound in place.
 */
export async function alignStickyAccount(
    accounts: NonNullable<AutomationRunnerDeps['accounts']>,
    agent: AccountAgent,
    sessionId: string,
    requested: string | null | undefined,
): Promise<{ error: string; reason: string } | null> {
    if (accounts.isRebinding?.(sessionId)) return { error: 'Session account switch still in progress', reason: 'session_busy' };
    const current = accounts.sessionAccount(sessionId);
    let target: string | null;
    try {
        target = accounts.resolve(agent, requested !== undefined ? requested : current);
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { error: accountUnavailableError(message, 'automation') ?? message, reason: AUTOMATION_ACCOUNT_UNAVAILABLE };
    }
    if (target === current) return null;
    try { await accounts.rebind(sessionId, target); }
    catch (error) { return { error: `Could not move the sticky session to the run's account: ${error instanceof Error ? error.message : String(error)}`, reason: 'send_failed' }; }
    return null;
}

/** The prompt line the daemon prefixes every run with — also the completion anchor. */
export function automationPromptHeader(name: string, runId: string): string {
    return `[Very Happy automation "${name}" run ${runId}; finish with automation_report (runId ${runId}) or \`very-happy auto report --run ${runId}\`]`;
}

/** Matches the user prompt this run delivered (see automationPromptHeader). */
export function automationRunAnchor(runId: string): (body: unknown) => boolean {
    const marker = ` run ${runId};`;
    return (body) => userPromptText(body)?.startsWith('[Very Happy automation ') === true && (userPromptText(body) as string).includes(marker);
}

async function defaultReadTurn(sessionId: string, runId: string): Promise<TurnState> {
    const persisted = readPersistedSessions()[sessionId];
    if (!persisted) throw new Error(`No local key for session ${sessionId}`);
    return analyzeLatestTurn(await readSessionLog(sessionId, persisted, TURN_WINDOW), { anchor: automationRunAnchor(runId) });
}

async function defaultSend(sessionId: string, text: string, meta: { localId: string; model?: string | null; permissionMode?: string; effort?: string | null; modelIntent?: string; effortIntent?: string }): Promise<void> {
    const persisted = await waitForSessionKey(sessionId, 15_000);
    await sendUserMessage(sessionId, persisted, text, 'automation', { ...meta, sentFrom: 'automation' });
}

function expandHome(path: string): string {
    if (path === '~') return homedir();
    if (path.startsWith('~/')) return join(homedir(), path.slice(2));
    return path;
}

/** The server has settled (or deleted) the run: nothing more to send. */
function isSettledByServer(error: unknown): boolean {
    if (!(error instanceof AutomationsRequestError)) return false;
    if (error.status === 409 && (error.code === 'run_finished' || error.code === 'claim_mismatch')) return true;
    return error.status === 404 && error.code === 'run_not_found';
}

function scriptAlive(item: Tracked): boolean {
    return !!item.child && item.child.exitCode === null && item.child.signalCode === null;
}

export function createAutomationRunner(deps: AutomationRunnerDeps) {
    const home = deps.home ?? configuration.happyHomeDir;
    const client = deps.client ?? createAutomationsClient({ serverUrl: deps.serverUrl ?? configuration.serverUrl, token: deps.token, client: 'daemon-auto' });
    const runScript = deps.runScript ?? defaultRunScript;
    const runPrecheck = deps.runPrecheck ?? defaultRunPrecheck;
    const readTurn = deps.readTurn ?? defaultReadTurn;
    const send = deps.send ?? defaultSend;
    const metadataOf = (id: string) => deps.sessionMetadata?.(id) ?? readPersistedSessions()[id]?.metadata;
    const stickyMeta = (action: AutomationAction, id: string) => {
        if (action.kind !== 'spawn' || (!action.model && !action.permissionMode)) return {};
        const metadata = metadataOf(id);
        const { model, modelIntent, permissionMode } = resolveFirstMessageMeta({ useAgentDefaults: true,
            agent: action.agent, permissionMode: resolveSpawnPermissionMode(action.agent, action.permissionMode ?? undefined),
            explicitModel: action.model ?? undefined, capabilities: metadata?.capabilities, catalog: metadata?.models, configuredModel: metadata?.configuredModel,
        });
        return { ...(action.model ? { model, modelIntent } : {}), ...(action.permissionMode ? { permissionMode } : {}) };
    };
    const matchesTarget = async (action: Extract<AutomationAction, { kind: 'spawn' }>, id: string) => {
        let meta = metadataOf(id);
        // A legacy pi-acp wrapper publishes piSessionId after the local
        // startup webhook. Verify its identity from the same server session.
        if (action.agent === 'pi' && meta?.flavor === 'acp' && !isPiSession(meta)) {
            meta = await deps.serverMetadata?.(id).catch(() => null) ?? meta;
        }
        if (!meta?.path || meta.machineId !== deps.machineId) return false;
        const agent = isPiSession(meta) ? 'pi' : meta.flavor;
        if (agent !== action.agent) return false;
        const directory = expandHome(action.directory);
        if (!isAbsolute(directory)) return false;
        if (action.worktree) return matchesAutomationWorktree(home, directory, meta.path).catch(() => false);
        if (resolve(directory) === resolve(meta.path)) return true;
        try { return realpathSync(directory) === realpathSync(meta.path); } catch { return false; }
    };
    const prepareWorktree = deps.prepareWorktree ?? prepareTeamWorktree;
    const now = deps.now ?? (() => Date.now());
    const tracked = new Map<string, Tracked>();
    let running = false;
    let renewing = false;
    let closed = false;
    let disabledUntil = 0;
    let lastUnavailableLogAt = -Infinity;
    let recovered = false;
    /** Runs whose precheck is executing detached from the tick. */
    let gating = 0;

    function persist(receipt: Omit<AutomationReceipt, 'updatedAt'>): void { writeReceipt(home, receipt, now()); }

    /** Terminal report + receipt; anything but a server-side settlement keeps the run tracked for a retry. */
    async function finish(item: Tracked, input: AutomationReport): Promise<void> {
        // B-767: an over-long turn error / reason would be a 400 on every retry, keeping the run tracked until its lease ends.
        const { report, clipped } = clipAutomationReport(input);
        if (clipped.length) deps.log(`Automation run ${item.runId} report clipped: ${clipped.map(c => `${c.field} ${c.from}→${c.to}`).join(', ')}`);
        try {
            await client.report(item.runId, report);
        } catch (error) {
            // A server that does not know `skipped` (rolled back mid-run): record it as failed — the action still never ran.
            if (report.status === 'skipped' && error instanceof AutomationsRequestError && error.status === 400) { await finish(item, { ...report, status: 'failed' }); return; }
            if (!isSettledByServer(error)) { item.pendingFinal = report; deps.log(`Automation run ${item.runId} final report deferred`); return; }
        }
        persist({ runId: item.runId, automationId: item.automationId, kind: item.kind, phase: 'finished', claimId: item.claimId, sessionId: item.sessionId });
        tracked.delete(item.runId);
    }

    function track(claimed: { run: { id: string; claimId: string }; automation: { id: string } }, kind: Tracked['kind'], sessionId?: string, child?: ChildProcess): Tracked {
        const at = now();
        const item: Tracked = { runId: claimed.run.id, automationId: claimed.automation.id, claimId: claimed.run.claimId, kind, sessionId, child, sawTurn: false, startedAt: at, lastLeaseAt: at, nextLogReadAt: at + AUTOMATION_LOG_READ_MS, attentionReported: false, exited: false };
        tracked.set(item.runId, item);
        return item;
    }

    async function failNow(claimed: { run: { id: string; claimId: string }; automation: { id: string } }, kind: Tracked['kind'], error: string, attentionReason?: string, sessionId?: string): Promise<void> {
        const item = track(claimed, kind, sessionId);
        await finish(item, { claimId: item.claimId, status: 'failed', error: clipText(error, AUTOMATION_SUMMARY_MAX_CHARS), ...(sessionId ? { sessionId } : {}), ...(attentionReason ? { needsAttention: true, attentionReason } : {}) });
    }

    /** `running` report; on transport failure the binding rides along with every renewal until accepted (sticky must not be lost). */
    async function reportRunning(item: Tracked, sessionId?: string, stickyKey?: string): Promise<void> {
        const body: AutomationReport = { claimId: item.claimId, status: 'running', ...(sessionId ? { sessionId } : {}), ...(stickyKey ? { stickyKey } : {}) };
        try { await client.report(item.runId, body); }
        catch (error) {
            if (isSettledByServer(error)) { settleExternally(item); return; }
            if (sessionId) item.pendingRunning = { sessionId, ...(stickyKey ? { stickyKey } : {}) };
            deps.log(`Automation run ${item.runId} running report deferred`);
        }
    }

    /**
     * B-548: run the automation's precheck. Resolves with its stdout when it
     * passed (the action may run), or null when the run was reported skipped or
     * settled by the server meanwhile (the action must not run).
     */
    async function gate(claimed: AutomationClaimedRun, action: AutomationAction, context: TemplateContext, env: Record<string, string>): Promise<{ stdout: string; truncated: boolean } | null> {
        const { run, automation } = claimed;
        const precheck = automation.precheck!;
        const timeoutMs = precheckTimeoutMs(precheck);
        const item = track(claimed, 'script');
        const rawCwd = precheck.cwd ?? defaultPrecheckCwd(action) ?? homedir();
        const cwd = expandHome(rawCwd);
        const result: PrecheckResult = isAbsolute(cwd)
            ? await runPrecheck({
                // argv renders templates like a script; a shell line never does (payload only via $VH_AUTOMATION_PAYLOAD).
                ...(precheck.shell !== undefined ? { shell: precheck.shell } : { command: selfCommand((precheck.command ?? []).map((part) => renderTemplate(part, context))) }),
                cwd, timeoutMs, env, onStart: (child) => { item.child = child; },
            })
            : { exitCode: null, signal: null, timedOut: false, stdout: '', output: '', error: `working directory must be absolute: ${rawCwd}`, durationMs: 0 };
        if (!tracked.has(run.id)) return null; // cancelled / deleted while checking
        // The daemon is stopping (a real shutdown kills the check): report nothing — the lease
        // lapses and the server marks the run expired with attention; the action never ran.
        if (closed) return null;
        const verdict = evaluatePrecheck(result, timeoutMs);
        // Passed: the entry stays tracked (lease renewal continues) until the action re-tracks the run.
        if (verdict.pass) return { stdout: verdict.stdout, truncated: verdict.truncated };
        await finish(item, { claimId: run.claimId, status: 'skipped', error: verdict.reason, summary: verdict.summary, exitCode: verdict.exitCode, ...(verdict.attention ? { needsAttention: true, attentionReason: verdict.reason } : {}) });
        return null;
    }

    async function execute(claimed: AutomationClaimedRun): Promise<void> {
        const { run, automation } = claimed;
        const existing = readReceipts(home)[run.id];
        if (existing) {
            if (existing.phase === 'finished' || tracked.has(run.id)) return;
            if (existing.phase === 'starting') { await failNow(claimed, existing.kind, 'Local execution outcome unknown after restart; verify before re-running', 'unknown_outcome'); return; }
            // 'running' with a live claim again: re-attach rather than redo.
            if (existing.kind === 'script') { await failNow(claimed, 'script', 'Daemon restarted while the script was running', 'daemon_restarted'); return; }
            track(claimed, existing.kind, existing.sessionId).sawTurn = true;
            return;
        }
        const context: TemplateContext = { payload: run.payload, runId: run.id, automationName: automation.name, ...(automation.trigger.kind === 'cron' ? { tz: automation.trigger.tz } : {}), now: now() };
        const action = renderAction(automation.action, context);
        const env: Record<string, string> = { VH_AUTOMATION_RUN_ID: run.id, VH_AUTOMATION_NAME: automation.name };
        if (!automation.precheck) { await perform(claimed, action, context, env); return; }
        // A precheck may take minutes: it must not hold the claim/monitor tick, so it runs detached (counted in `busy`).
        gating++;
        void (async () => {
            try {
                const passed = await gate(claimed, action, context, { ...env, ...(run.payload ? { VH_AUTOMATION_PAYLOAD: run.payload } : {}) });
                if (!passed) return;
                const item = tracked.get(run.id);
                if (closed) { if (item) await finish(item, { claimId: run.claimId, status: 'failed', error: 'Daemon stopped after the precheck passed; the action was not run', needsAttention: true, attentionReason: 'daemon_restarted' }); return; }
                // Precheck output is data, never a template: appended after rendering.
                if (action.kind === 'script') await perform(claimed, action, context, { ...env, VH_AUTOMATION_PRECHECK_OUTPUT: passed.stdout });
                else await perform(claimed, automation.precheck!.includeOutput ? { ...action, prompt: appendPrecheckOutput(action.prompt, passed.stdout, passed.truncated) } : action, context, env);
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                deps.log(`Automation run ${run.id} failed to start: ${message}`);
                // Settle it here: a tracked entry left behind would hold a concurrency slot and renew the lease forever.
                const item = tracked.get(run.id);
                if (item) await finish(item, { claimId: run.claimId, status: 'failed', error: clipText(`Automation failed to start after its precheck passed: ${message}`, AUTOMATION_SUMMARY_MAX_CHARS), ...(item.sessionId ? { sessionId: item.sessionId } : {}), needsAttention: true, attentionReason: 'unknown_outcome' });
            } finally { gating--; }
        })();
    }

    /**
     * B-587 review: deliver into a HIBERNATED session. The wake (bounded but up
     * to ~75 s) runs detached from the tick like a precheck (counted in `busy`),
     * the run is tracked first so its lease keeps renewing, and a failed wake
     * is reported as `session_wake_failed`, not "not running on this machine".
     */
    function wakeThenSend(claimed: AutomationClaimedRun, sessionId: string, text: string, stickyKey?: string): void {
        const { run, automation } = claimed;
        const item = track(claimed, 'send', sessionId);
        if (stickyKey) item.stickyKey = stickyKey;
        item.waking = true;
        gating++;
        void (async () => {
            try {
                const woke = await deps.wakeHibernated!(sessionId).catch(() => false);
                if (!tracked.has(run.id) || closed) return; // settled by the server, or the daemon is stopping (lease lapses)
                item.waking = false;
                if (!woke || !deps.live(sessionId)) {
                    await finish(item, { claimId: run.claimId, status: 'failed', sessionId, error: `Session ${sessionId} was hibernated and could not be woken in time`, needsAttention: true, attentionReason: 'session_wake_failed' });
                    return;
                }
                if (stickyKey && automation.action.kind === 'spawn' && !await matchesTarget(automation.action, sessionId)) {
                    await finish(item, { claimId: run.claimId, status: 'failed', sessionId, error: 'Woken session does not match the automation target', needsAttention: true, attentionReason: 'sticky_target_mismatch' });
                    return;
                }
                persist({ runId: run.id, automationId: automation.id, kind: 'send', phase: 'running', claimId: run.claimId, sessionId, ...(stickyKey ? { stickyKey } : {}) });
                try { await send(sessionId, text, { localId: `automation-${run.id}`, ...(stickyKey ? stickyMeta(automation.action, sessionId) : {}) }); }
                catch (error) {
                    await finish(item, { claimId: run.claimId, status: 'failed', sessionId, error: clipText(`Message delivery failed: ${error instanceof Error ? error.message : String(error)}`, AUTOMATION_SUMMARY_MAX_CHARS), needsAttention: true, attentionReason: 'send_failed' });
                    return;
                }
                await reportRunning(item, sessionId, stickyKey);
            } finally { item.waking = false; gating--; }
        })();
    }

    const wakeable = (sessionId: string) => !deps.live(sessionId) && !!deps.wakeHibernated && deps.isHibernated?.(sessionId) === true;

    /** The action itself (after any precheck passed). */
    async function perform(claimed: AutomationClaimedRun, action: AutomationAction, context: TemplateContext, env: Record<string, string>): Promise<void> {
        const { run, automation } = claimed;
        const header = automationPromptHeader(automation.name, run.id);

        if (action.kind === 'script') {
            const timeoutMs = action.timeoutMs ?? automation.maxRuntimeMs;
            persist({ runId: run.id, automationId: automation.id, kind: 'script', phase: 'starting', claimId: run.claimId });
            const item = track(claimed, 'script');
            const finished = runScript({
                command: action.command, cwd: action.cwd ? expandHome(action.cwd) : undefined, timeoutMs,
                env: { ...(action.env ?? {}), ...env, ...(run.payload ? { VH_AUTOMATION_PAYLOAD: run.payload } : {}) },
                onStart: (child) => { item.child = child; },
            });
            persist({ runId: run.id, automationId: automation.id, kind: 'script', phase: 'running', claimId: run.claimId });
            await reportRunning(item);
            void finished.then(async (result) => {
                if (!tracked.has(run.id)) return; // settled by the server (cancel / delete) meanwhile
                const ok = result.exitCode === 0 && !result.timedOut && !result.error;
                const error = result.error ? `Launch failed: ${result.error}` : result.timedOut ? `Timed out after ${timeoutMs}ms` : result.exitCode !== 0 ? `Exit ${result.exitCode ?? `signal ${result.signal}`}` : undefined;
                await finish(item, { claimId: run.claimId, status: ok ? 'done' : 'failed', summary: clipText(result.output, AUTOMATION_SUMMARY_MAX_CHARS, 'tail'), exitCode: result.exitCode, ...(error ? { error } : {}) });
            });
            return;
        }

        if (action.kind === 'send') {
            // B-924: a `target` send arrives with the server-resolved sessionId; without one (an older server) it cannot run.
            if (!action.sessionId) { await failNow(claimed, 'send', 'This automation sends to the main agent, but the server did not resolve it to a session (upgrade the server)', 'main_agent_unavailable'); return; }
            if (wakeable(action.sessionId)) { wakeThenSend(claimed, action.sessionId, `${header}\n${action.prompt}`); return; }
            if (!deps.live(action.sessionId)) { await failNow(claimed, 'send', `Session ${action.sessionId} is not running on this machine`, 'session_not_live', action.sessionId); return; }
            persist({ runId: run.id, automationId: automation.id, kind: 'send', phase: 'running', claimId: run.claimId, sessionId: action.sessionId });
            try { await send(action.sessionId, `${header}\n${action.prompt}`, { localId: `automation-${run.id}` }); }
            catch (error) { await failNow(claimed, 'send', `Message delivery failed: ${error instanceof Error ? error.message : String(error)}`, 'send_failed', action.sessionId); return; }
            await reportRunning(track(claimed, 'send', action.sessionId), action.sessionId);
            return;
        }

        // spawn (possibly sticky)
        const agent = action.agent;
        if (!isSpawnAgent(agent)) { await failNow(claimed, 'spawn', `Unknown agent "${agent}"`, 'invalid_action'); return; }
        if (action.permissionMode && sanitizeSpawnPermissionMode(action.permissionMode) === null) { await failNow(claimed, 'spawn', `Invalid permission mode "${action.permissionMode}"`, 'invalid_action'); return; }
        const permissionMode = resolveSpawnPermissionMode(agent, action.permissionMode ?? undefined);
        const stickyKey = action.sticky ? renderTemplate(action.sticky.key, context) : undefined;
        // B-850d: the run's account — its own choice > the project's for this agent here > (absent) the machine default.
        const requestedAccount = resolveLaunchAgentProfile({ explicit: action.agentProfile, project: claimed.projectAgentProfiles, agent, machineId: deps.machineId }).agentProfileId;
        // B-970b: dsh sessions take DeepSeek accounts too (agent-profile-bind is agent-agnostic).
        const accountAgent = agent === 'claude' || agent === 'codex' || agent === 'dsh' || agent === 'gemini' || agent === 'agy' ? agent : null;
        if (stickyKey) {
            const bound = claimed.stickies.find((sticky) => sticky.key === stickyKey);
            const reusable = bound && (wakeable(bound.sessionId) || deps.live(bound.sessionId));
            if (bound && reusable && (automation.machineId !== deps.machineId || !await matchesTarget(action, bound.sessionId))) {
                await failNow(claimed, 'send', 'Cannot verify the sticky session machine, agent or directory. Check the target or clear the binding.', 'sticky_target_mismatch', bound.sessionId);
                return;
            }
            if (bound && reusable && accountAgent && !deps.accounts && requestedAccount !== undefined) {
                await failNow(claimed, 'send', 'Cannot verify the requested account', AUTOMATION_ACCOUNT_UNAVAILABLE, bound.sessionId);
                return;
            }
            if (bound && reusable && deps.accounts && accountAgent) {
                // Q3: a sticky session runs this round on the run's account or not at all.
                if (requestedAccount !== undefined && deps.accounts.sessionAccount(bound.sessionId) !== requestedAccount &&
                    (deps.turnActive(bound.sessionId) || (deps.backgroundTasks?.(bound.sessionId) ?? 0) > 0)) {
                    await failNow(claimed, 'send', 'Cannot change accounts during an active turn', 'session_busy', bound.sessionId);
                    return;
                }
                const problem = await alignStickyAccount(deps.accounts, accountAgent, bound.sessionId, requestedAccount);
                if (problem) { await failNow(claimed, 'send', problem.error, problem.reason, bound.sessionId); return; }
            }
            if (bound && reusable && !wakeable(bound.sessionId) && (!deps.live(bound.sessionId) || !await matchesTarget(action, bound.sessionId))) {
                await failNow(claimed, 'send', 'Could not confirm the sticky session after account verification', 'sticky_target_mismatch', bound.sessionId);
                return;
            }
            if (bound && wakeable(bound.sessionId)) { wakeThenSend(claimed, bound.sessionId, `${header}\n${action.prompt}`, stickyKey); return; }
            if (bound && deps.live(bound.sessionId)) {
                persist({ runId: run.id, automationId: automation.id, kind: 'send', phase: 'running', claimId: run.claimId, sessionId: bound.sessionId, stickyKey });
                try { await send(bound.sessionId, `${header}\n${action.prompt}`, { localId: `automation-${run.id}`, ...stickyMeta(action, bound.sessionId) }); }
                catch (error) { await failNow(claimed, 'send', `Sticky session delivery failed: ${error instanceof Error ? error.message : String(error)}`, 'send_failed', bound.sessionId); return; }
                const item = track(claimed, 'send', bound.sessionId);
                item.stickyKey = stickyKey;
                await reportRunning(item, bound.sessionId, stickyKey);
                return;
            }
            if (bound) await client.deleteSticky(automation.id, stickyKey).catch(() => deps.log(`Automation ${automation.name}: stale sticky ${stickyKey} not cleared`));
        }
        let directory = expandHome(action.directory);
        if (!isAbsolute(directory)) { await failNow(claimed, 'spawn', `Directory must be absolute: ${action.directory}`, 'invalid_action'); return; }
        if (action.worktree) {
            try { directory = (await prepareWorktree(home, directory, `auto-${run.id}`, 'automation')).directory; }
            catch (error) { await failNow(claimed, 'spawn', `Worktree preparation failed: ${error instanceof Error ? error.message : String(error)}`, 'worktree_failed'); return; }
        }
        persist({ runId: run.id, automationId: automation.id, kind: 'spawn', phase: 'starting', claimId: run.claimId, stickyKey, ...(action.worktree ? { directory } : {}) });
        // VH_AUTOMATION_STICKY: later runs wake this session again, so it keeps the 1h prompt-cache default (B-840).
        const spawned = await deps.spawn({ directory, agent, permissionMode, spawnedBy: AUTOMATION_SPAWNED_BY, environmentVariables: stickyKey ? { ...env, VH_AUTOMATION_STICKY: '1' } : env, ...(requestedAccount !== undefined ? { agentProfileId: requestedAccount } : {}) });
        if (spawned.type !== 'success') {
            // Q3: an unusable account refuses the run (never the machine login) → 「需要我决策」.
            const accountError = spawned.type === 'error' ? accountUnavailableError(spawned.errorMessage, 'automation') : null;
            if (accountError) { await failNow(claimed, 'spawn', accountError, AUTOMATION_ACCOUNT_UNAVAILABLE); return; }
            await failNow(claimed, 'spawn', spawned.type === 'error' ? spawned.errorMessage : 'Directory approval required', 'spawn_failed');
            return;
        }
        persist({ runId: run.id, automationId: automation.id, kind: 'spawn', phase: 'running', claimId: run.claimId, sessionId: spawned.sessionId, stickyKey, ...(action.worktree ? { directory } : {}) });
        const item = track(claimed, 'spawn', spawned.sessionId);
        // B-649: Automation.projectId → the session joins (via 'automation' = quiet variant) before its first message.
        if (automation.projectId && deps.joinProject) await deps.joinProject(spawned.sessionId, automation.projectId).catch(() => undefined);
        try {
            const metadata = metadataOf(spawned.sessionId);
            const meta = resolveFirstMessageMeta({
                useAgentDefaults: true, agent, permissionMode, explicitModel: action.model ?? undefined,
                capabilities: metadata?.capabilities, catalog: metadata?.models, configuredModel: metadata?.configuredModel,
            });
            await send(spawned.sessionId, `${header}\n${action.prompt}`, { localId: `automation-${run.id}`, ...meta });
        } catch (error) {
            await finish(item, { claimId: run.claimId, status: 'failed', sessionId: spawned.sessionId, error: `First message failed: ${error instanceof Error ? error.message : String(error)}`, needsAttention: true, attentionReason: 'first_message_failed' });
            return;
        }
        await reportRunning(item, spawned.sessionId, stickyKey);
    }

    /** Completion pass over tracked session runs (scripts settle from their own promise). */
    async function monitor(): Promise<void> {
        for (const item of [...tracked.values()]) {
            if (closed) return;
            if (item.pendingFinal) { await finish(item, item.pendingFinal); continue; }
            if (item.kind === 'script' || item.waking) continue;
            const sessionId = item.sessionId!;
            const active = deps.turnActive(sessionId);
            if (active) item.sawTurn = true;
            const alive = deps.live(sessionId) && !item.exited;
            if (!alive) {
                // Exited: whatever the log says is final.
                const turn = await readTurn(sessionId, item.runId).catch(() => null);
                if (turn?.ended && turn.status !== 'failed' && turn.status !== 'cancelled') await finish(item, { claimId: item.claimId, status: 'done', sessionId, summary: clipText(turn.answer, AUTOMATION_SUMMARY_MAX_CHARS) });
                else await finish(item, { claimId: item.claimId, status: 'failed', sessionId, error: turn?.error ?? 'Session exited before the turn ended', needsAttention: true, attentionReason: 'session_exited' });
                continue;
            }
            // Read the log on the falling turn edge; otherwise (no B-466 reporting, or a
            // turn that ended without the log showing it yet) at most once per interval.
            const edgeFell = item.sawTurn && !active;
            if (!edgeFell && now() < item.nextLogReadAt) continue;
            item.nextLogReadAt = now() + AUTOMATION_LOG_READ_MS;
            if (edgeFell) item.sawTurn = false; // one read per edge; a renewed turn sets it again
            const turn = await readTurn(sessionId, item.runId).catch(() => null);
            if (!turn?.ended) continue;
            // B-507: a turn that ended with background tasks still running (an
            // async sub-agent, a backgrounded command) is not the run's end —
            // their completion wakes the session for another turn, whose
            // falling edge (or the next periodic read) judges the run.
            const background = deps.backgroundTasks?.(sessionId) ?? 0;
            if (background > 0 && turn.status !== 'failed' && turn.status !== 'cancelled') {
                if (!item.waitingOnBackground) deps.log(`Automation run ${item.runId}: turn ended but ${background} background task(s) still running; not done yet`);
                item.waitingOnBackground = true;
                continue;
            }
            item.waitingOnBackground = false;
            const reason = turn.status === 'failed' || turn.status === 'cancelled' ? turnFailureReason(turn) : null;
            if (reason === AUTOMATION_ACCOUNT_HISTORY_REJECTED && item.stickyKey) {
                await client.deleteSticky(item.automationId, item.stickyKey).catch(() => deps.log(`Automation run ${item.runId}: sticky ${item.stickyKey} not cleared`));
            }
            if (reason) await finish(item, { claimId: item.claimId, status: 'failed', sessionId, error: turn.error ?? `Turn ${turn.status}`, needsAttention: true, attentionReason: reason });
            else await finish(item, { claimId: item.claimId, status: 'done', sessionId, summary: clipText(turn.answer, AUTOMATION_SUMMARY_MAX_CHARS) });
        }
    }

    /** Lease renewal on its own timer: a slow spawn must never let a running run expire. */
    async function renewAll(): Promise<void> {
        if (renewing || closed) return;
        renewing = true;
        try {
            const at = now();
            for (const item of [...tracked.values()]) {
                if (closed) return;
                if (at - item.lastLeaseAt < AUTOMATION_LEASE_RENEW_MS) continue;
                item.lastLeaseAt = at;
                const body: AutomationReport = { claimId: item.claimId, leaseMs: AUTOMATION_DEFAULT_LEASE_MS, ...(item.pendingRunning ? { status: 'running', ...item.pendingRunning } : {}) };
                try {
                    const run = await client.report(item.runId, body);
                    item.pendingRunning = undefined;
                    if (isAutomationRunTerminal(run.status)) settleExternally(item);
                } catch (error) {
                    if (isSettledByServer(error)) settleExternally(item);
                    else deps.log(`Automation run ${item.runId} lease renewal failed`);
                }
            }
        } finally { renewing = false; }
    }

    /** The server closed the run (explicit report, cancel, expiry, delete): stop local work. */
    function settleExternally(item: Tracked): void {
        if (item.child && scriptAlive(item)) terminateScriptTree(item.child);
        persist({ runId: item.runId, automationId: item.automationId, kind: item.kind, phase: 'finished', claimId: item.claimId, sessionId: item.sessionId });
        tracked.delete(item.runId);
    }

    /** Receipts left by a previous daemon process. */
    async function recover(): Promise<void> {
        recovered = true;
        let receipts: Record<string, AutomationReceipt>;
        try { receipts = readReceipts(home); } catch { deps.log('Automation receipts unreadable; refusing to execute until repaired'); closed = true; return; }
        for (const receipt of Object.values(receipts)) {
            if (receipt.phase === 'finished') continue;
            const item = track({ run: { id: receipt.runId, claimId: receipt.claimId }, automation: { id: receipt.automationId } }, receipt.kind, receipt.sessionId);
            item.sawTurn = true; item.lastLeaseAt = 0;
            if (receipt.phase === 'starting') await finish(item, { claimId: receipt.claimId, status: 'failed', error: 'Daemon restarted before the launch outcome was known', needsAttention: true, attentionReason: 'unknown_outcome' });
            else if (receipt.kind === 'script') await finish(item, { claimId: receipt.claimId, status: 'failed', error: 'Daemon restarted while the script was running', needsAttention: true, attentionReason: 'daemon_restarted' });
            // Session runs keep being monitored with the recovered claim.
        }
    }

    async function tick(): Promise<void> {
        if (running || closed) return;
        running = true;
        try {
            if (!recovered) await recover();
            if (closed) return;
            await monitor();
            const capacity = AUTOMATION_MAX_CONCURRENT - tracked.size;
            if (now() >= disabledUntil && capacity > 0) {
                try {
                    const claimed = await client.claim({ machineId: deps.machineId, limit: capacity, leaseMs: AUTOMATION_DEFAULT_LEASE_MS, capabilities: [AUTOMATION_DAEMON_CAPABILITY_PRECHECK, AUTOMATION_DAEMON_CAPABILITY_MAIN_AGENT, AUTOMATION_DAEMON_CAPABILITY_STICKY_TARGET] });
                    // Concurrent: one slow spawn (key wait, worktree) must not delay the others.
                    await Promise.all(claimed.runs.map((entry) => closed ? Promise.resolve() : execute(entry).catch((error) => deps.log(`Automation run ${entry.run.id} failed to start: ${error instanceof Error ? error.message : String(error)}`))));
                } catch (error) {
                    if (isAutomationsUnavailable(error)) {
                        // Old server or gate off: never noisy (spec: ≤1 debug line / 10 min).
                        disabledUntil = now() + 60_000;
                        if (now() - lastUnavailableLogAt >= AUTOMATION_UNAVAILABLE_LOG_MS) { lastUnavailableLogAt = now(); deps.log('Automations unavailable on this server (404); claim loop idle'); }
                    } else {
                        disabledUntil = now() + 10_000;
                        deps.log(`Automation claim failed${error instanceof AutomationsRequestError ? ` (${error.status})` : ''}`);
                    }
                }
            }
        } finally { running = false; }
    }

    /** Session lifecycle from the daemon: blocked → attention, exited → settle on the log. */
    function report(sessionId: string, event: 'idle' | 'blocked' | 'exited'): void {
        for (const item of tracked.values()) {
            if (item.sessionId !== sessionId) continue;
            if (event === 'exited') item.exited = true;
            // B-508: the server clears needs_input when the owner replies; a later block must raise it again.
            if (event === 'idle') item.attentionReported = false;
            if (event === 'blocked' && !item.attentionReported) {
                item.attentionReported = true;
                void client.report(item.runId, { claimId: item.claimId, needsAttention: true, attentionReason: 'needs_input' }).catch(() => deps.log(`Automation run ${item.runId} attention report failed`));
            }
        }
    }

    const tickMs = deps.tickMs ?? AUTOMATION_TICK_MS;
    const timer = setInterval(() => { void tick(); }, tickMs);
    timer.unref();
    const leaseTimer = setInterval(() => { void renewAll(); }, tickMs);
    leaseTimer.unref();
    void tick();
    return {
        tick, renewAll, report,
        hasSession: (id: string) => [...tracked.values()].some((item) => item.sessionId === id),
        trackedRunIds: () => [...tracked.keys()],
        /** Executing a claim, or a script child is still alive — handover and auto-update wait for this. */
        get busy() { return running || gating > 0 || [...tracked.values()].some(scriptAlive); },
        /**
         * Stop the loops. `killScripts` (real shutdown) terminates live script
         * trees; the next daemon's recovery reports them failed + attention from
         * the receipt, never re-running them. A handover waits on `busy` instead.
         */
        stop: (options: { killScripts?: boolean } = {}) => {
            closed = true; clearInterval(timer); clearInterval(leaseTimer);
            if (options.killScripts) for (const item of tracked.values()) if (item.child && scriptAlive(item)) terminateScriptTree(item.child);
        },
    };
}
