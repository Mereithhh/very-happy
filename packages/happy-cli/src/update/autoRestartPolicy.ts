/**
 * B-852 — restart a session whose wrapper still runs older code than the
 * daemon, automatically, once it is provably safe: the pure rules (spec
 * `specs/2026-10-auto-restart-stale-wrappers.md`).
 *
 * The proof is the wrapper's own idle check-in (B-587 `WrapperIdleSnapshot`),
 * taken the moment it arrives; the daemon adds what only it knows (turn and
 * background leases, Automations runs, the conversation on disk, its own
 * pacing). Every rule fails closed: anything unknown means "not now".
 */
import { compareExactVersions } from './cliUpdate';
import { takeRestartedOnRequestEvent } from './idleRestartPolicy';
import type { WrapperIdleSnapshot } from '@/hibernation/hibernationPolicy';

/** Session capability: this wrapper reports quiescence whatever its spawn origin (teams, automation, pi). */
export const AUTO_RESTART_CAPABILITY = 'auto-restart-v1';

/** §2 condition 6 — no user input or agent activity for this long. */
export const AUTO_RESTART_QUIET_MS = 10 * 60 * 1000;
/**
 * §1 — the daemon never lets a wrapper sleep its check-in longer than this
 * while the switch is on, so after the NEXT upgrade every wrapper is looked
 * at within minutes (hibernation alone may schedule hours ahead).
 */
export const AUTO_RESTART_RECHECK_CAP_MS = 10 * 60 * 1000;

/** `HAPPY_AUTO_RESTART_QUIET_MS` (any value ≥ 0, tests) or the default. */
export function resolveQuietMs(env: Record<string, string | undefined> = process.env): number {
    const raw = env.HAPPY_AUTO_RESTART_QUIET_MS;
    if (raw !== undefined && raw.trim() !== '') {
        const value = Number(raw);
        if (Number.isFinite(value) && value >= 0) return Math.round(value);
    }
    return AUTO_RESTART_QUIET_MS;
}
/** §3 — at most this many automatic restarts at once on one machine … */
export const AUTO_RESTART_MAX_CONCURRENT = 1;
/** … and at least this long between two of them. */
export const AUTO_RESTART_MIN_GAP_MS = 15_000;
/** §3 — attempts per (session, target version); after the last failure it is left to the user. */
export const AUTO_RESTART_MAX_ATTEMPTS = 2;
/** §3 — wait after a failed attempt before the next one. */
export const AUTO_RESTART_BACKOFF_MS = 10 * 60 * 1000;
/** Floor for any `nextCheckMs` we hand back (the probe clamps to 1 s anyway). */
export const AUTO_RESTART_MIN_CHECK_MS = 15_000;

/** Flavors whose `restart-session` reopens the same agent conversation (§2 condition 8). */
export const AUTO_RESTART_FLAVORS: readonly string[] = ['claude', 'codex', 'acp', 'agy', 'dsh', 'gemini'];

/** B-1079: ACP runners whose daemon-spawned wrappers report idle check-ins for automatic CLI restarts. */
export const AUTO_RESTART_ACP_AGENTS: readonly string[] = ['pi', 'agy', 'dsh', 'gemini'];

export function acpSupportsAutoRestart(agentName: string, startedBy?: string | null): boolean {
    return startedBy === 'daemon' && AUTO_RESTART_ACP_AGENTS.includes(agentName);
}

export function acpHasResumeId(
    agentName: string,
    meta: { piSessionId?: string | null; agySessionId?: string | null; dshSessionId?: string | null; geminiSessionId?: string | null } | null | undefined,
): boolean {
    if (!meta) return false;
    const id = agentName === 'pi' ? meta.piSessionId
        : agentName === 'agy' ? meta.agySessionId
        : agentName === 'dsh' ? meta.dshSessionId
        : agentName === 'gemini' ? meta.geminiSessionId
        : null;
    return typeof id === 'string' && id.length > 0;
}

export type AutoRestartRefusal =
    | 'disabled'
    | 'not-stale'
    | 'not-tracked'
    | 'exiting'
    | 'local-terminal'
    | 'assistant'
    | 'no-auto-update'
    | 'unsupported-flavor'
    | 'not-resumable'
    | 'turn-active'
    | 'pending-request'
    | 'queued-input'
    | 'background-tasks'
    | 'scheduled-wakeup'
    | 'recent-activity'
    | 'automation-running'
    | 'backoff'
    | 'gave-up'
    | 'machine-busy'
    | 'upgrade-pending';

export type AutoRestartVerdict = { ok: true } | { ok: false; reason: AutoRestartRefusal };

/** Why a wrapper is behind: its own CLI code, or (Codex) the agent binary it started with. */
export type StaleKind = 'cli' | 'agent';

export interface Staleness {
    kind: StaleKind;
    /** What it runs now. */
    from: string;
    /** What a restart lands on. */
    target: string;
}

/**
 * §2 condition 0. The wrapper's CLI version against the daemon's; for Codex
 * also the agent version it started with against the installed one. An
 * unparsable version is never "behind".
 */
export function wrapperStaleness(input: {
    wrapperVersion: string | null | undefined;
    daemonVersion: string;
    agentVersion?: string | null;
    installedAgentVersion?: string | null;
}): Staleness | null {
    const wrapper = input.wrapperVersion?.trim();
    if (wrapper) {
        const cmp = compareExactVersions(wrapper, input.daemonVersion);
        if (cmp !== null && cmp < 0) return { kind: 'cli', from: wrapper, target: input.daemonVersion };
    }
    const running = input.agentVersion?.trim();
    const installed = input.installedAgentVersion?.trim();
    if (running && installed) {
        const cmp = compareExactVersions(running, installed);
        if (cmp !== null && cmp < 0) return { kind: 'agent', from: running, target: installed };
    }
    return null;
}

/** Per (session, target) bookkeeping kept by the scheduler. */
export interface AttemptRecord {
    target: string;
    attempts: number;
    /** No new attempt before this. */
    notBefore: number;
    lastError?: string;
}

export interface AutoRestartInput {
    enabled: boolean;
    now: number;
    /** Condition 6 threshold (default AUTO_RESTART_QUIET_MS). */
    quietMs?: number;
    staleness: Staleness | null;
    /** The daemon tracks a live wrapper with this pid for this session. */
    trackedLive: boolean;
    report: WrapperIdleSnapshot;
    /** Daemon-side leases (B-466 / B-507). */
    turnActive: boolean;
    backgroundTasks: number;
    /** An Automations run is in flight on this session. */
    automationRunning: boolean;
    /** `resumePrecheck` passed: the restart reopens this conversation. */
    resumable: boolean;
    attempt: AttemptRecord | null;
    /**
     * B-856: the version this daemon is about to be replaced by (an install is
     * queued, running or done, or a newer bundle is already on disk). A restart
     * now would land on code that is replaced minutes later and the new daemon
     * would restart the session a second time, so it waits for the new daemon.
     */
    upgradePending?: string | null;
    /** Automatic restarts running right now / when the last one started. */
    inFlight: number;
    lastStartedAt: number | null;
}

/**
 * Spec §2 — every condition, in order. Cheap, wrapper-reported facts first;
 * pacing last, so a refusal names the real blocker rather than "busy".
 */
export function decideAutoRestart(input: AutoRestartInput): AutoRestartVerdict {
    const { report } = input;
    if (!input.enabled) return { ok: false, reason: 'disabled' };
    if (!input.staleness) return { ok: false, reason: 'not-stale' };
    if (!input.trackedLive) return { ok: false, reason: 'not-tracked' };
    if (report.exiting) return { ok: false, reason: 'exiting' };
    // 4: never the user's own terminal (local mode / controlledByUser / not daemon-spawned).
    if (!report.uiSession) return { ok: false, reason: 'local-terminal' };
    if (report.variant) return { ok: false, reason: 'assistant' };
    // B-1092: user locked this session against automatic updates / archiving.
    if (report.noAutoUpdateOrArchive) return { ok: false, reason: 'no-auto-update' };
    // 8: only agents whose restart reopens the same conversation.
    if (!AUTO_RESTART_FLAVORS.includes(report.flavor)) return { ok: false, reason: 'unsupported-flavor' };
    if (!input.resumable) return { ok: false, reason: 'not-resumable' };
    // B-856: a newer daemon is on its way; it restarts the session once, onto the new code.
    if (input.upgradePending) return { ok: false, reason: 'upgrade-pending' };
    // 1: no turn in flight (wrapper flag and daemon lease).
    if (report.thinking || input.turnActive) return { ok: false, reason: 'turn-active' };
    // 2: no pending permission request / question.
    if (report.pendingRequests > 0) return { ok: false, reason: 'pending-request' };
    // 3: input queue empty and the runner parked on the next message.
    if (report.queuedInputs > 0 || !report.waitingForInput) return { ok: false, reason: 'queued-input' };
    // 5: no background shell / sub-agent / scheduled wakeup.
    if (report.backgroundTasks > 0 || input.backgroundTasks > 0) return { ok: false, reason: 'background-tasks' };
    if ((report.scheduledWakeups ?? 0) > 0) return { ok: false, reason: 'scheduled-wakeup' };
    // 6: nobody touched it for N minutes.
    if (!(input.now - report.lastActivityAt >= (input.quietMs ?? AUTO_RESTART_QUIET_MS))) return { ok: false, reason: 'recent-activity' };
    // 7: an Automations run in flight would fail with session_exited.
    if (input.automationRunning) return { ok: false, reason: 'automation-running' };
    // 11: failure backoff, give-up.
    const attempt = input.attempt && input.attempt.target === input.staleness.target ? input.attempt : null;
    if (attempt && attempt.attempts >= AUTO_RESTART_MAX_ATTEMPTS) return { ok: false, reason: 'gave-up' };
    if (attempt && input.now < attempt.notBefore) return { ok: false, reason: 'backoff' };
    // 10: machine pacing.
    if (input.inFlight >= AUTO_RESTART_MAX_CONCURRENT) return { ok: false, reason: 'machine-busy' };
    if (input.lastStartedAt !== null && input.now - input.lastStartedAt < AUTO_RESTART_MIN_GAP_MS) return { ok: false, reason: 'machine-busy' };
    return { ok: true };
}

/**
 * When the wrapper should check in again for this session's restart; null
 * when auto-restart has nothing to wait for (the hibernation cadence rules).
 * `jitter` ∈ [0, 1) spreads a burst of busy refusals.
 */
export function autoRestartNextCheck(verdict: AutoRestartVerdict, input: Pick<AutoRestartInput, 'now' | 'report' | 'attempt' | 'lastStartedAt' | 'quietMs'>, jitter = 0): number | null {
    if (verdict.ok) return null;
    switch (verdict.reason) {
        case 'recent-activity':
            return Math.max(AUTO_RESTART_MIN_CHECK_MS, input.report.lastActivityAt + (input.quietMs ?? AUTO_RESTART_QUIET_MS) - input.now);
        case 'machine-busy':
            return AUTO_RESTART_MIN_GAP_MS + Math.round(Math.min(Math.max(jitter, 0), 0.999) * 2 * AUTO_RESTART_MIN_GAP_MS);
        case 'backoff':
            return Math.max(AUTO_RESTART_MIN_CHECK_MS, (input.attempt?.notBefore ?? input.now) - input.now);
        default:
            return null;
    }
}

/** Record a finished attempt. Success clears it (the wrapper is no longer behind). */
export function recordAttempt(previous: AttemptRecord | null, target: string, ok: boolean, now: number, error?: string): AttemptRecord | null {
    if (ok) return null;
    const attempts = (previous && previous.target === target ? previous.attempts : 0) + 1;
    return { target, attempts, notBefore: now + AUTO_RESTART_BACKOFF_MS * attempts, ...(error ? { lastError: error } : {}) };
}

/** What the daemon publishes per behind session (spec §4). */
export type AutoRestartSessionState = 'waiting' | 'restarting' | 'failed' | 'manual';

/**
 * B-856: the newer CLI this daemon is about to hand over to, or null. The
 * update controller's own word (a queued / running / finished install of a
 * newer version) or a newer bundle already on disk (`npm i -g` by hand).
 * A failed or manual-required install keeps this daemon, so it is not pending.
 */
export function pendingUpgradeVersion(input: {
    daemonVersion: string;
    autoUpdate: { state: string; version: string | null } | null | undefined;
    bundleReplaced: boolean;
}): string | null {
    const update = input.autoUpdate;
    if (update?.version && ['waiting_idle', 'installing', 'installed'].includes(update.state)
        && compareExactVersions(update.version, input.daemonVersion) === 1) return update.version;
    return input.bundleReplaced ? 'on-disk' : null;
}

export interface AutoRestartSessionStatus {
    state: AutoRestartSessionState;
    reason?: string;
    since: number;
    target: string;
    /** `failed` only: the old wrapper is stopped and no new one came up, so the session is offline (spec §3). */
    offline?: boolean;
    /** `failed` + `offline` only: the daemon retries once by itself at this time; absent = left to Restore. */
    retryAt?: number;
}

/** Refusals that will never clear on their own for this wrapper: hand it to the user now. */
const MANUAL_REASONS: ReadonlySet<AutoRestartRefusal> = new Set(['local-terminal', 'assistant', 'no-auto-update', 'unsupported-flavor', 'not-resumable']);

export function statusFromVerdict(verdict: AutoRestartVerdict, previous: AutoRestartSessionStatus | undefined, staleness: Staleness, now: number, attempt: AttemptRecord | null): AutoRestartSessionStatus | null {
    if (verdict.ok) return null;
    if (verdict.reason === 'disabled' || verdict.reason === 'not-stale' || verdict.reason === 'not-tracked') return null;
    const since = previous && previous.target === staleness.target ? previous.since : now;
    if (verdict.reason === 'gave-up') {
        return { state: 'failed', reason: attempt?.lastError ?? 'gave-up', since, target: staleness.target };
    }
    return {
        state: MANUAL_REASONS.has(verdict.reason) ? 'manual' : 'waiting',
        reason: verdict.reason,
        since,
        target: staleness.target,
    };
}

/**
 * A wrapper that never checks in can never be proven idle (spec §1): B-587
 * check-ins exist only in UI Claude/Codex wrappers, and before this version
 * only for sessions without a spawn origin.
 */
export function wrapperReportsIdle(input: {
    flavor: string | null | undefined;
    capabilities: readonly string[] | null | undefined;
    spawnedBy?: string | null;
    tags?: readonly string[] | null;
    variant?: string | null;
}): boolean {
    const caps = input.capabilities ?? [];
    if (input.variant) return false;
    if (caps.includes(AUTO_RESTART_CAPABILITY)) return true;
    if (!caps.includes('agent-hibernation-v1')) return false;
    if (input.flavor !== 'claude' && input.flavor !== 'codex') return false;
    if (input.spawnedBy && input.spawnedBy.trim()) return false;
    return !(input.tags ?? []).some((tag) => tag === 'teams' || tag === 'automation' || tag === 'assistant');
}

/**
 * B-882: how long a pre-`auto-restart-v1` wrapper may stay `awaiting-check-in`
 * before it is handed to the user. Its probe asks every 5 min when locally idle
 * and backs off 30 min after a handover gap; past that, silence means it never
 * will (dev-sg: a 0.2.187 wrapper spawned with an origin refuses locally as
 * `spawn-origin`, while the recovered daemon tracking lost that origin).
 */
export const LEGACY_CHECK_IN_GRACE_MS = 40 * 60 * 1000;

/** `HAPPY_AUTO_RESTART_CHECK_IN_GRACE_MS` (any value ≥ 0, tests) or the default. */
export function resolveCheckInGraceMs(env: Record<string, string | undefined> = process.env): number {
    const raw = env.HAPPY_AUTO_RESTART_CHECK_IN_GRACE_MS;
    if (raw !== undefined && raw.trim() !== '') {
        const value = Number(raw);
        if (Number.isFinite(value) && value >= 0) return Math.round(value);
    }
    return LEGACY_CHECK_IN_GRACE_MS;
}

/**
 * The sweep's status for a stale wrapper that has not checked in (yet) in
 * this daemon run. `awaitingSince` = when this run started waiting for it.
 * A wrapper that does check in later is still judged normally on that check-in.
 */
export function uncheckedWrapperStatus(input: {
    reportsIdle: boolean;
    capabilities: readonly string[] | null | undefined;
    awaitingSince: number | null;
    now: number;
    graceMs?: number;
}): { state: 'waiting'; reason: 'awaiting-check-in' } | { state: 'manual'; reason: 'no-report' | 'no-check-in' } {
    if (!input.reportsIdle) return { state: 'manual', reason: 'no-report' };
    const legacy = !(input.capabilities ?? []).includes(AUTO_RESTART_CAPABILITY);
    if (legacy && input.awaitingSince !== null && input.now - input.awaitingSince >= (input.graceMs ?? LEGACY_CHECK_IN_GRACE_MS)) {
        return { state: 'manual', reason: 'no-check-in' };
    }
    return { state: 'waiting', reason: 'awaiting-check-in' };
}

/** The service line the restarted wrapper posts (spec §5); the web localizes it by `kind`. */
export const AUTO_UPDATED_EVENT_KIND = 'session-auto-updated';

/** Env the daemon hands an automatically restarted wrapper: `<StaleKind>:<target version>`. */
export const AUTO_RESTARTED_ENV = 'HAPPY_AUTO_RESTARTED';

export function encodeAutoRestarted(kind: StaleKind, target: string): string {
    return `${kind}:${target}`;
}

export function decodeAutoRestarted(raw: string | undefined): { kind: StaleKind; target: string } | null {
    const match = /^(cli|agent):(\S{1,64})$/.exec(raw?.trim() ?? '');
    return match ? { kind: match[1] as StaleKind, target: match[2] } : null;
}

/**
 * The event text (English; old webs show it verbatim). `agent` = the agent
 * CLI (Codex) was updated, not Very Happy.
 */
export function autoUpdatedEventText(kind: StaleKind, version: string, agentName = 'Codex'): string {
    return kind === 'agent'
        ? `Updated ${agentName} to ${version} (session restarted in place, history kept)`
        : `Updated to Very Happy ${version} (session restarted in place, history kept)`;
}

/** What the restarted wrapper really runs (B-931): its own CLI, and for Codex the app-server it started. */
export interface RunningVersions {
    cliVersion: string;
    agentVersion?: string | null;
}

/** B-931: the restart landed on its target — never claim an update the session does not run. */
export function restartLanded(kind: StaleKind, target: string, running: RunningVersions): boolean {
    const now = kind === 'cli' ? running.cliVersion : running.agentVersion?.trim();
    if (!now) return false;
    const cmp = compareExactVersions(now, target);
    return cmp !== null && cmp >= 0;
}

/**
 * Read (and remove, so it never leaks into the agent's own child processes)
 * the restart marker; returns the event to post, or null. B-931: the
 * "updated to X" line only when the wrapper really runs X now.
 */
export function takeAutoRestartedEvent(env: NodeJS.ProcessEnv, running: RunningVersions, agentName?: string): { type: 'message'; kind: string; message: string } | null {
    const decoded = decodeAutoRestarted(env[AUTO_RESTARTED_ENV]);
    delete env[AUTO_RESTARTED_ENV];
    // B-911: or the restart the agent asked for (`request_idle_restart`).
    const requested = takeRestartedOnRequestEvent(env);
    if (!decoded) return requested;
    if (!restartLanded(decoded.kind, decoded.target, running)) return null;
    return { type: 'message', kind: AUTO_UPDATED_EVENT_KIND, message: autoUpdatedEventText(decoded.kind, decoded.target, agentName) };
}

/**
 * B-931 — a successful automatic restart, remembered (persisted) until the
 * session runs something else. If the next look finds the same session still
 * on the same `from` for the same `target`, the restart changed nothing (the
 * installed agent was swapped back, or the wrapper resolves another binary):
 * restarting again would loop forever, so it is left to the user, once.
 */
export interface AutoRestartLanding {
    kind: StaleKind;
    from: string;
    target: string;
    at: number;
    /** Set once the no-effect verdict was logged and published. */
    noEffect?: boolean;
}

/** Records older than this are dropped on load (sessions that never came back). */
export const AUTO_RESTART_LANDING_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export type LandingVerdict = 'none' | 'progress' | 'no-effect';

/**
 * `none`: no record applies (keep going, drop the record if any);
 * `progress`: the session moved since (drop it, judge normally);
 * `no-effect`: same kind / from / target as the restart that already ran.
 */
export function judgeLanding(landing: AutoRestartLanding | undefined, staleness: Staleness | null): LandingVerdict {
    if (!landing) return 'none';
    if (!staleness || staleness.kind !== landing.kind || staleness.target !== landing.target) return 'none';
    return staleness.from === landing.from ? 'no-effect' : 'progress';
}

export function noEffectReason(landing: Pick<AutoRestartLanding, 'from' | 'target'>): string {
    return `no-effect: still ${landing.from} after a restart onto ${landing.target}`;
}

export function parseAutoRestartLandings(raw: unknown, now: number): Record<string, AutoRestartLanding> {
    const out: Record<string, AutoRestartLanding> = {};
    if (!raw || typeof raw !== 'object') return out;
    for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
        if (!value || typeof value !== 'object') continue;
        const v = value as Record<string, unknown>;
        if ((v.kind !== 'cli' && v.kind !== 'agent') || typeof v.from !== 'string' || typeof v.target !== 'string' || typeof v.at !== 'number') continue;
        if (!(now - v.at < AUTO_RESTART_LANDING_TTL_MS)) continue;
        out[id] = { kind: v.kind, from: v.from, target: v.target, at: v.at, ...(v.noEffect === true ? { noEffect: true } : {}) };
    }
    return out;
}

/**
 * B-894: a Web 「重启空闲的旧会话」 restart carries `ifIdle`; the daemon refuses
 * it (error `busy:<reason>`) when what it knows says the session is busy, so a
 * Web snapshot that lagged a new turn never kills it. Pending approvals are
 * only known to the Web (agentState) and are skipped there.
 */
export type RestartIdleRefusal = 'turn-active' | 'background-tasks';
export function restartIdleRefusal(input: { turnActive: boolean; backgroundTasks: number }): RestartIdleRefusal | null {
    if (input.turnActive) return 'turn-active';
    if (input.backgroundTasks > 0) return 'background-tasks';
    return null;
}
