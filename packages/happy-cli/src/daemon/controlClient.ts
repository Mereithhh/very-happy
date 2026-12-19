/**
 * HTTP client helpers for daemon communication
 * Used by CLI commands to interact with running daemon
 */

import type { AgentProfilesState } from '@slopus/happy-wire';
import { logger } from '@/ui/logger';
import { clearDaemonState, readDaemonState } from '@/persistence';
import { Metadata } from '@/api/types';
import { configuration } from '@/configuration';
import { sanitizeImportTitle } from './importTitle';
import type { PeerSessionInfo } from './types';
import type { BackgroundTaskInfo } from '@/claude/backgroundTasks';
import type { RateLimitReport } from '@/rateLimits/rateLimitWindows';
import type { DaemonListInfo } from './controlServer';

function daemonControlHeaders(controlToken?: string): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    ...(controlToken ? { Authorization: `Bearer ${controlToken}` } : {}),
  };
}

const DEFAULT_DAEMON_HTTP_TIMEOUT_MS = 10_000;
const LIFECYCLE_DAEMON_HTTP_TIMEOUT_MS = 45_000;
const LIFECYCLE_DAEMON_ROUTES = new Set([
  '/spawn-session',
  '/main-agent/start',
  '/resume-session',
  '/restart-session',
  '/team-exit-session',
]);

/** B-1035: spawn/resume/restart wait longer than SPAWN_WEBHOOK_TIMEOUT_MS + kill grace so the caller gets the sessionId or terminal error instead of timing out mid-spawn. */
export function daemonPostTimeoutMs(path: string, env: NodeJS.ProcessEnv = process.env): number {
  const configured = env.HAPPY_DAEMON_HTTP_TIMEOUT ? Number.parseInt(env.HAPPY_DAEMON_HTTP_TIMEOUT, 10) : Number.NaN;
  if (Number.isFinite(configured) && configured > 0) {
    return configured;
  }
  return LIFECYCLE_DAEMON_ROUTES.has(path) ? LIFECYCLE_DAEMON_HTTP_TIMEOUT_MS : DEFAULT_DAEMON_HTTP_TIMEOUT_MS;
}

async function daemonPost(path: string, body?: any): Promise<{ error?: string } | any> {
  const state = await readDaemonState();
  if (!state?.httpPort) {
    const errorMessage = 'No daemon running, no state file found';
    logger.debug(`[CONTROL CLIENT] ${errorMessage}`);
    return {
      error: errorMessage
    };
  }

  try {
    process.kill(state.pid, 0);
  } catch (error) {
    const errorMessage = 'Daemon is not running, file is stale';
    logger.debug(`[CONTROL CLIENT] ${errorMessage}`);
    return {
      error: errorMessage
    };
  }

  try {
    const timeout = daemonPostTimeoutMs(path);
    const response = await fetch(`http://127.0.0.1:${state.httpPort}${path}`, {
      method: 'POST',
      // A state written by an old daemon has no token and must remain callable;
      // a new daemon always writes one and rejects requests without it.
      headers: daemonControlHeaders(state.controlToken),
      body: JSON.stringify(body || {}),
      // Mostly increased for stress test
      signal: AbortSignal.timeout(timeout)
    });
    
    if (!response.ok) {
      // The daemon puts the reason in `error` (e.g. /spawn-session 500 with the
      // pi-acp install hint); surface it instead of only the status code so the
      // CLI can show the user what to do.
      const failure = await response.json().catch(() => null) as { error?: unknown } | null;
      const reason = typeof failure?.error === 'string' && failure.error ? failure.error : `HTTP ${response.status}`;
      const errorMessage = `Request failed: ${path}, ${reason}`;
      logger.debug(`[CONTROL CLIENT] ${errorMessage}`);
      return {
        error: errorMessage
      };
    }
    
    return await response.json();
  } catch (error) {
    const errorMessage = `Request failed: ${path}, ${error instanceof Error ? error.message : 'Unknown error'}`;
    logger.debug(`[CONTROL CLIENT] ${errorMessage}`);
    return {
      error: errorMessage
    }
  }
}

const SESSION_STARTED_RETRY_TIMEOUT_MS = 3000;
const SESSION_STARTED_RETRY_INTERVAL_MS = 100;

export async function notifyDaemonSessionStarted(
  sessionId: string,
  metadata: Metadata,
  encryption?: {
    encryptionKey: string;
    encryptionVariant: 'legacy' | 'dataKey';
    seq: number;
    metadataVersion: number;
    agentStateVersion: number;
  }
): Promise<{ error?: string } | any> {
  // Retry briefly — ensureDaemonRunning already waits for readiness, but we may
  // race a daemon that is mid-restart (version upgrade, crash recovery). Without
  // this, the session's encryption data never reaches the daemon and the mobile
  // app's resume-happy-session RPC fails with "not tracked by this daemon".
  const payload = { sessionId, metadata, encryption };
  const deadline = Date.now() + SESSION_STARTED_RETRY_TIMEOUT_MS;
  let result: { error?: string } | any;

  while (true) {
    result = await daemonPost('/session-started', payload);
    if (!result?.error) {
      return result;
    }
    if (Date.now() >= deadline) {
      return result;
    }
    await new Promise(resolve => setTimeout(resolve, SESSION_STARTED_RETRY_INTERVAL_MS));
  }
}

export async function listDaemonSessions(): Promise<any[]> {
  const result = await daemonPost('/list');
  return result.children || [];
}

/** B-856: the sessions plus the daemon-wide facts (version, pending upgrade, auto-restart switch); `daemon` is absent on older daemons. */
export async function listDaemonSessionsWithInfo(): Promise<{ children: any[]; daemon?: DaemonListInfo }> {
  const result = await daemonPost('/list');
  return { children: result.children || [], ...(result.daemon ? { daemon: result.daemon } : {}) };
}

export async function stopDaemonSession(sessionId: string): Promise<boolean> {
  const result = await daemonPost('/stop-session', { sessionId });
  return result.success || false;
}

export async function startDaemonMainAgent(agent: import('@slopus/happy-wire').MainAgentEngine, forceNew: boolean, agentProfileId?: string | null): Promise<string> {
  const result = await daemonPost('/main-agent/start', { agent, forceNew, agentProfileId });
  if (typeof result?.sessionId !== 'string' || !result.sessionId) {
    throw new Error(result?.error ?? 'Start or upgrade the daemon before choosing a main agent');
  }
  return result.sessionId;
}

export async function spawnDaemonSession(
  directory: string,
  sessionId?: string,
  opts?: {
    /** B-069: spawn-origin tag ('assistant' = the assistant's session_spawn).
     *  An old daemon's zod body schema strips the unknown key, so it simply
     *  never sees the tag (compatible). */
    spawnedBy?: string;
    /** B-306: forwarded to the spawned CLI as `--permission-mode <v>` after
     *  daemon-side allowlist validation. WITHOUT it the session runs in
     *  `default` and blocks on the first un-allowlisted tool — fatal for an
     *  unattended dispatcher, since nobody is there to approve. */
    permissionMode?: string;
    /** B-306: which backend to run (daemon zod enum; unknown values rejected there). */
    agent?: string;
    /** B-306: extra env for the session process. The daemon expands ${VAR}
     *  against its own env and fails the spawn on an unresolved reference. */
    environmentVariables?: Record<string, string>;
    /** B-492 fork: attach the new session to a copied Claude conversation /
     *  forked Codex thread. The daemon answers `resumed: true` when it honoured
     *  it; an older daemon strips these keys and spawns a FRESH session, so the
     *  caller must check that flag. */
    resumeClaudeSessionId?: string;
    resumeCodexThreadId?: string;
    resumeAgySessionId?: string;
    /** Lineage: the Happy session this fork branched from. */
    parentSessionId?: string;
    /** B-850a: account (null = machine login; absent = the machine default). An older daemon strips it. */
    agentProfileId?: string | null;
    /** B-916b: first title of the new session. An older daemon strips the key (no title, never a failed spawn). */
    title?: string;
  }
): Promise<any> {
  // B-916b: the title travels twice — `importTitle` for a daemon that knows it,
  // HAPPY_IMPORT_TITLE for an older one (it strips the key but passes env through).
  // A caller's own --env HAPPY_IMPORT_TITLE wins. Sanitized here: env values are ${VAR}-expanded.
  const title = sanitizeImportTitle(opts?.title)
  const environmentVariables = title ? { HAPPY_IMPORT_TITLE: title, ...opts?.environmentVariables } : opts?.environmentVariables
  const result = await daemonPost('/spawn-session', {
    directory,
    sessionId,
    spawnedBy: opts?.spawnedBy,
    permissionMode: opts?.permissionMode,
    agent: opts?.agent,
    environmentVariables,
    resumeClaudeSessionId: opts?.resumeClaudeSessionId,
    resumeCodexThreadId: opts?.resumeCodexThreadId,
    resumeAgySessionId: opts?.resumeAgySessionId,
    parentSessionId: opts?.parentSessionId,
    ...(opts?.agentProfileId !== undefined ? { agentProfileId: opts.agentProfileId } : {}),
    ...(title ? { importTitle: title } : {}),
  });
  return result;
}

/** What an old daemon (no `/resume-session` route) makes fastify answer. */
const ROUTE_NOT_FOUND_RE = /, (Not Found|HTTP 404)$/;

/**
 * B-501: resume an archived / offline session in place on THIS machine via
 * the local daemon (`/resume-session` — the control-server twin of the
 * `resume-happy-session` machine RPC). Never throws: `{ success: false,
 * error }` for no daemon, an old daemon without the route, and every
 * `resume-precheck:*` refusal (passed through verbatim).
 */
export async function resumeDaemonSession(
  sessionId: string,
  opts?: { model?: string; permissionMode?: string },
): Promise<{ success: boolean; sessionId?: string; error?: string }> {
  const result = await daemonPost('/resume-session', {
    sessionId,
    ...(opts?.model !== undefined ? { model: opts.model } : {}),
    ...(opts?.permissionMode !== undefined ? { permissionMode: opts.permissionMode } : {}),
  });
  if (result?.error) {
    const raw: string = String(result.error);
    // daemonPost wraps the daemon's own `error` body; unwrap it so a
    // `resume-precheck:<reason>` string reaches the caller verbatim.
    const error = ROUTE_NOT_FOUND_RE.test(raw)
      ? 'daemon too old to resume sessions (no /resume-session route); upgrade very-happy-cli and run `very-happy daemon start`'
      : raw.replace(/^Request failed: \/resume-session, /, '');
    return { success: false, error };
  }
  if (result?.success === true && typeof result.sessionId === 'string') {
    return { success: true, sessionId: result.sessionId };
  }
  return { success: false, error: typeof result?.error === 'string' ? result.error : 'unexpected daemon response' };
}

/** B-794: restart a live session in place via the local daemon. Never throws. */
/** B-850a: the running daemon's account state (null = no daemon / older daemon). */
export async function getDaemonAgentProfiles(): Promise<AgentProfilesState | null> {
  const result = await daemonPost('/agent-profiles');
  return result && Array.isArray(result.accounts) ? result as AgentProfilesState : null;
}

export async function restartDaemonSession(sessionId: string): Promise<{ success: boolean; sessionId?: string; error?: string }> {
  const result = await daemonPost('/restart-session', { sessionId });
  if (result?.error) {
    const raw: string = String(result.error);
    const error = ROUTE_NOT_FOUND_RE.test(raw)
      ? 'daemon too old to restart sessions (no /restart-session route); upgrade very-happy-cli and run `very-happy daemon start`'
      : raw.replace(/^Request failed: \/restart-session, /, '');
    return { success: false, error };
  }
  if (result?.success === true && typeof result.sessionId === 'string') return { success: true, sessionId: result.sessionId };
  return { success: false, error: 'unexpected daemon response' };
}

/** B-877: 「退出团队模式」 for a team lead session via the local daemon. Never throws. */
export async function exitDaemonTeamMode(sessionId: string): Promise<{ success: boolean; teamId?: string; restarted?: boolean; leadStopped?: boolean; error?: string }> {
  const result = await daemonPost('/team-exit-session', { sessionId });
  if (result?.error) {
    const raw = String(result.error);
    return { success: false, error: ROUTE_NOT_FOUND_RE.test(raw)
      ? 'daemon too old to exit team mode; upgrade very-happy-cli and run `very-happy daemon start`'
      : raw.replace(/^Request failed: \/team-exit-session, /, '') };
  }
  return result?.success === true ? result : { success: false, error: 'unexpected daemon response' };
}

/**
 * B-069: report a stable session state transition to the local daemon
 * (`completed` = turn ended and idle, `needs_input` = blocked on a permission
 * request). Single best-effort POST — a missing/old daemon returns an error
 * object which callers may ignore. `spawnedBy` echoes the session's own
 * HAPPY_SPAWNED_BY tag so the daemon's assistant-report sink still works
 * after a daemon restart lost its in-memory tracking.
 */
export async function notifyDaemonSessionEvent(
  sessionId: string,
  event: 'completed' | 'needs_input',
  spawnedBy?: string
): Promise<{ error?: string } | any> {
  return daemonPost('/session-event', { sessionId, event, spawnedBy });
}

/**
 * B-276: tell the daemon a Claude Code turn ended with `authentication_failed`
 * so it re-runs the auth preflight now instead of at the next 10-minute tick.
 * Bypasses the HAPPY_SPAWNED_BY gate on purpose (every remote session reports).
 * Fire-and-forget: an old daemon rejects the enum value with 400 and
 * `daemonPost` returns `{error}` without throwing.
 */
export async function notifyDaemonClaudeAuthFailed(sessionId: string): Promise<{ error?: string } | any> {
  return daemonPost('/session-event', { sessionId, event: 'auth_failed' });
}

/**
 * B-466: tell the daemon this session's turn started (or is still running —
 * sent again as a lease renewal) or ended, so it never installs or hands over
 * while an agent is mid-answer. Every wrapper reports, no origin gate.
 * Fire-and-forget: an old daemon answers 400 and `daemonPost` returns `{error}`.
 */
export async function notifyDaemonTurnEvent(
  sessionId: string,
  event: 'turn_started' | 'turn_ended',
): Promise<{ error?: string } | any> {
  return daemonPost('/session-event', { sessionId, event });
}

/**
 * B-507: tell the daemon which background tasks this session still has in
 * flight (the full set; empty = none). Sent on every change and as a 60s
 * lease renewal while non-empty (`update/backgroundTaskActivity.ts`), so the
 * daemon can gate auto-update / handover, hold an Automations run open and
 * answer `/list` with it. Fire-and-forget: an old daemon rejects the enum
 * value with 400 and `daemonPost` returns `{error}` without throwing.
 */
export async function notifyDaemonBackgroundTasks(
  sessionId: string,
  backgroundTasks: readonly BackgroundTaskInfo[],
): Promise<{ error?: string } | any> {
  return daemonPost('/session-event', { sessionId, event: 'background_tasks', backgroundTasks });
}

/**
 * B-555: hand the daemon the rate-limit windows this wrapper just observed.
 * Fire-and-forget: an old daemon answers 404, no daemon at all is fine too —
 * the only cost is that nothing shows on the web.
 */
export function reportRateLimitsToDaemon(report: RateLimitReport): void {
  void daemonPost('/rate-limits', report).then((result) => {
    if (result?.error) logger.debug(`[CONTROL CLIENT] rate-limits not recorded: ${result.error}`);
  }).catch((error) => {
    logger.debug('[CONTROL CLIENT] rate-limits failed:', error);
  });
}

/**
 * B-497: tell the daemon this session just called an edit tool on `path`.
 * Fire-and-forget: the caller never awaits the conflict decision, and an old
 * daemon (404) or no daemon at all is silently fine.
 */
export function reportSessionEditToDaemon(edit: { sessionId: string; path: string; tool: string; cwd?: string; at?: number }): void {
  void daemonPost('/session-edit', edit).then((result) => {
    if (result?.error) logger.debug(`[CONTROL CLIENT] session-edit not recorded: ${result.error}`);
  }).catch((error) => {
    logger.debug('[CONTROL CLIENT] session-edit failed:', error);
  });
}

/**
 * B-497: live sessions on this machine with their recent edits. Throws with
 * a precise reason when there is no daemon, or when the daemon predates the
 * endpoint (the wrapper is newer than the daemon it reports to).
 */
export async function listDaemonPeers(): Promise<PeerSessionInfo[]> {
  const result = await daemonPost('/peers');
  if (result?.error) {
    const reason = String(result.error);
    if (/404|Not Found/i.test(reason)) {
      throw new Error('The running daemon does not support session peers; restart it on a CLI that does (`very-happy daemon start` after updating)');
    }
    throw new Error(reason);
  }
  return Array.isArray(result?.sessions) ? result.sessions as PeerSessionInfo[] : [];
}

/**
 * B-911: ask the daemon to restart THIS wrapper's session once it is idle
 * (`request_idle_restart`). The daemon matches `{ sessionId, pid }` against the
 * wrappers it tracks, so a caller can only queue its own restart.
 */
export async function requestIdleRestartViaDaemon(sessionId: string, pid: number): Promise<import('./controlServer').IdleRestartReply> {
  const result = await daemonPost('/session-restart-request', { sessionId, pid });
  if (result?.error) {
    const reason = String(result.error);
    if (/404|Not Found/i.test(reason)) return { ok: false, code: 'daemon-too-old' };
    return { ok: false, code: 'daemon-unreachable' };
  }
  return result;
}

/** B-919: the main agent's `session_restart` through the local daemon. Never throws. */
export async function requestOwnerRestartViaDaemon(sessionId: string, when: 'idle' | 'now'): Promise<import('./controlServer').OwnerRestartReply> {
  return ownerRestartReplyFrom(await daemonPost('/session-restart-owner', { sessionId, when }));
}

/**
 * B-919: the daemon's reply carries its own `error` on a refusal (`{ ok: false, code: 'busy', error }`),
 * so only an answer WITHOUT `ok` is daemonPost's transport failure.
 */
export function ownerRestartReplyFrom(result: any): import('./controlServer').OwnerRestartReply {
  if (typeof result?.ok === 'boolean') return result;
  const reason = String(result?.error ?? 'no answer');
  if (/404|Not Found/i.test(reason)) return { ok: false, code: 'daemon-too-old' };
  return { ok: false, code: 'daemon-unreachable', error: reason };
}

export async function stopDaemonHttp(): Promise<void> {
  await daemonPost('/stop');
}

/**
 * Push text to the user's web-client clipboard via the local daemon.
 * Used by the `very-happy mcp` stdio server (terminal-path claude).
 */
export async function pushClipboardViaDaemon(text: string, terminalId?: string): Promise<{
  delivered: boolean;
  truncated?: boolean;
  totalBytes?: number;
  error?: string;
}> {
  const result = await daemonPost('/clipboard', { text, ...(terminalId ? { terminalId } : {}) });
  if (result?.error && result.delivered === undefined) {
    return { delivered: false, error: result.error };
  }
  return result;
}

/** Terminal previews use the same authenticated daemon IPC as clipboard pushes. */
export async function pushFilePreviewViaDaemon(terminalId: string, path: string, mode: 'file' | 'diff' = 'file', intent?: 'download'): Promise<{ delivered: boolean; error?: string }> {
  const result = await daemonPost('/file-preview', { terminalId, path, mode, ...(intent ? { intent } : {}) });
  if (result?.error) return { delivered: false, error: result.error };
  return { delivered: result?.delivered === true, ...(result?.delivered === true ? {} : { error: 'preview was not delivered' }) };
}

/**
 * `very-happy mcp` change_title (VH_TERMINAL_ID context) → daemon /terminal-title.
 * Resolves `{ ok: false, error }` for every failure shape (no daemon, 4xx/5xx,
 * tmux refused) so the MCP tool can report it without throwing.
 */
export async function setTerminalTitleViaDaemon(
  terminalId: string,
  title: string,
  ifAbsent = false,
): Promise<{ ok: boolean; error?: string }> {
  const result = await daemonPost('/terminal-title', { terminalId, title, ifAbsent });
  if (result?.error) {
    return { ok: false, error: result.error };
  }
  return { ok: result?.status === 'ok', error: result?.status === 'ok' ? undefined : 'unexpected daemon response' };
}

/**
 * The version check is still quite naive.
 * For instance we are not handling the case where we upgraded happy,
 * the daemon is still running, and it recieves a new message to spawn a new session.
 * This is a tough case - we need to somehow figure out to restart ourselves,
 * yet still handle the original request.
 * 
 * Options:
 * 1. Periodically check during the health checks whether our version is the same as CLIs version. If not - restart.
 * 2. Wait for a command from the machine session, or any other signal to
 * check for version & restart.
 *   a. Handle the request first
 *   b. Let the request fail, restart and rely on the client retrying the request
 * 
 * I like option 1 a little better.
 * Maybe we can ... wait for it ... have another daemon to make sure 
 * our daemon is always alive and running the latest version.
 * 
 * That seems like an overkill and yet another process to manage - lets not do this :D
 * 
 * TODO: This function should return a state object with
 * clear state - if it is running / or errored out or something else.
 * Not just a boolean.
 * 
 * We can destructure the response on the caller for richer output.
 * For instance when running `very-happy daemon status` we can show more information.
 */
/**
 * B-864: why the control-port probe of a live daemon PID failed.
 *   - `unresponsive`: the connection was accepted (or is still pending) but no
 *     answer came in time — a busy daemon. Never grounds for deleting its state.
 *   - `not-listening`: refused / reset / unreachable — nothing of ours serves
 *     that port, so the PID belongs to someone else.
 */
export function daemonProbeFailure(error: unknown): 'unresponsive' | 'not-listening' {
  const err = error as { name?: unknown; code?: unknown; cause?: { code?: unknown; name?: unknown } } | null;
  const name = err?.name ?? err?.cause?.name;
  if (name === 'TimeoutError' || name === 'AbortError') return 'unresponsive';
  const code = err?.cause?.code ?? err?.code;
  if (code === 'UND_ERR_HEADERS_TIMEOUT' || code === 'UND_ERR_BODY_TIMEOUT' || code === 'UND_ERR_CONNECT_TIMEOUT' || code === 'ETIMEDOUT') return 'unresponsive';
  return 'not-listening';
}

export async function checkIfDaemonRunningAndCleanupStaleState(): Promise<boolean> {
  const state = await readDaemonState();
  if (!state) {
    return false;
  }

  // Check if the PID is alive
  try {
    process.kill(state.pid, 0);
  } catch {
    logger.debug('[DAEMON RUN] Daemon PID not running, cleaning up state');
    await cleanupDaemonState();
    return false;
  }

  // PID is alive, but on Windows PIDs get reused after reboot.
  // Verify it's actually our daemon by HTTP pinging its control server.
  if (state.httpPort) {
    try {
      const response = await fetch(`http://127.0.0.1:${state.httpPort}/list`, {
        method: 'POST',
        headers: daemonControlHeaders(state.controlToken),
        body: '{}',
        signal: AbortSignal.timeout(2000)
      });
      if (response.ok) {
        return true;
      }
    } catch (error) {
      // B-864: a daemon that is merely slow (event loop busy for >2 s during an
      // upgrade, a large adoption, a laptop waking up) is still THE daemon.
      // Deleting its state + lock here let the caller's `daemon start-sync`
      // take a fresh lock and run a SECOND daemon beside it — two schedulers
      // restarting the same sessions, two wrappers on one session. Only a
      // port nobody listens on proves the PID is not ours (reused after reboot).
      if (daemonProbeFailure(error) === 'unresponsive') {
        logger.debug(`[DAEMON RUN] PID ${state.pid} is alive but did not answer on port ${state.httpPort} within 2s; treating it as a busy daemon (state kept)`);
        return true;
      }
      logger.debug(`[DAEMON RUN] PID ${state.pid} is alive but nothing serves its control port ${state.httpPort}, cleaning up stale state`);
      await cleanupDaemonState();
      return false;
    }
  }

  return true;
}

/**
 * Check if the running daemon version matches the current CLI version.
 * This should work from both the daemon itself & a new CLI process.
 * Works via the daemon.state.json file.
 * 
 * @returns true if versions match, false if versions differ or no daemon running
 */
export async function isDaemonRunningCurrentlyInstalledHappyVersion(): Promise<boolean> {
  logger.debug('[DAEMON CONTROL] Checking if daemon is running same version');
  const runningDaemon = await checkIfDaemonRunningAndCleanupStaleState();
  if (!runningDaemon) {
    logger.debug('[DAEMON CONTROL] No daemon running, returning false');
    return false;
  }

  const state = await readDaemonState();
  if (!state) {
    logger.debug('[DAEMON CONTROL] No daemon state found, returning false');
    return false;
  }
  
  // Compare the running daemon's recorded version against THIS CLI invocation's
  // bundled version. Both are read from the same source of truth: the `version`
  // field baked into `dist/` at build time via `import packageJson from '../package.json'`.
  //
  // Previously we read `package.json` fresh from disk on every check, but that
  // produced infinite restart loops (#1107) when `package.json.version` diverged
  // from the bundled version — e.g. when `happy-coder@0.13.1` was published as
  // a deprecation stub that bumped the manifest without rebuilding `dist/`.
  // The daemon would write its bundled version (0.13.0), read 0.13.1 from disk,
  // detect a mismatch, self-restart, and the new daemon would repeat the cycle.
  //
  // Using `configuration.currentCliVersion` instead guarantees the writer and
  // reader agree whenever they're executing the same `dist/` bundle, and still
  // correctly detects real npm upgrades (the new bundle has a new baked version).
  const currentCliVersion = configuration.currentCliVersion;
  logger.debug(`[DAEMON CONTROL] Current CLI version: ${currentCliVersion}, Daemon started with version: ${state.startedWithCliVersion}`);
  return currentCliVersion === state.startedWithCliVersion;
}

/** B-864: a daemon cleaning up after itself passes its own pid (see clearDaemonState). */
export async function cleanupDaemonState(ownerPid?: number): Promise<void> {
  try {
    await clearDaemonState(ownerPid);
    logger.debug('[DAEMON RUN] Daemon state file removed');
  } catch (error) {
    logger.debug('[DAEMON RUN] Error cleaning up daemon metadata', error);
  }
}

export async function stopDaemon() {
  try {
    const state = await readDaemonState();
    if (!state) {
      logger.debug('No daemon state found');
      return;
    }

    logger.debug(`Stopping daemon with PID ${state.pid}`);

    // Try HTTP graceful stop
    try {
      await stopDaemonHttp();

      // Wait for daemon to die
      await waitForProcessDeath(state.pid, 2000);
      logger.debug('Daemon stopped gracefully via HTTP');
      return;
    } catch (error) {
      logger.debug('HTTP stop failed, will force kill', error);
    }

    // Force kill
    try {
      process.kill(state.pid, 'SIGKILL');
      logger.debug('Force killed daemon');
    } catch (error) {
      logger.debug('Daemon already dead');
    }
  } catch (error) {
    logger.debug('Error stopping daemon', error);
  }
}

async function waitForProcessDeath(pid: number, timeout: number): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try {
      process.kill(pid, 0);
      await new Promise(resolve => setTimeout(resolve, 100));
    } catch {
      return; // Process is dead
    }
  }
  throw new Error('Process did not die within timeout');
}

/**
 * B-587: ask the daemon whether this idle session may hibernate (spec
 * 2026-10-idle-agent-hibernation §1). An old daemon has no route (404) and no
 * daemon at all means nobody may decide — both map to `unsupported`, which the
 * probe answers with a long back-off. Never throws.
 */
export async function checkDaemonHibernation(
  body: { sessionId: string; pid: number; report: import('@/hibernation/hibernationPolicy').WrapperIdleSnapshot },
): Promise<import('@/hibernation/hibernationProbe').HibernateCheckResult> {
  const result = await daemonPost('/session-hibernate-check', body);
  if (result && typeof result === 'object' && typeof result.error === 'string') {
    return /404|Not Found|No daemon running|not running/.test(result.error) ? 'unsupported' : 'error';
  }
  if (!result || typeof result.hibernate !== 'boolean') return 'error';
  return {
    hibernate: result.hibernate,
    ...(typeof result.reason === 'string' ? { reason: result.reason } : {}),
    ...(typeof result.idleMs === 'number' ? { idleMs: result.idleMs } : {}),
    ...(typeof result.nextCheckMs === 'number' ? { nextCheckMs: result.nextCheckMs } : {}),
    ...(result.keepAwake === true ? { keepAwake: true } : {}),
    ...(result.noAutoUpdateOrArchive === true ? { noAutoUpdateOrArchive: true } : {}),
  };
}

/**
 * B-920: `very-happy settings set --scope machine` through the running daemon,
 * so the write is serialized with the daemon's own and in-memory settings
 * (hibernation, auto-restart, agent auto-update, credential store) apply at once.
 * `no-daemon` (none running, or an older daemon without the route) → the caller
 * writes the file under the settings lock itself.
 */
export async function setMachineSettingViaDaemon(key: string, value: unknown): Promise<'ok' | 'no-daemon' | string> {
  const state = await readDaemonState();
  if (!state?.httpPort) return 'no-daemon';
  try { process.kill(state.pid, 0); } catch { return 'no-daemon'; }
  const result = await daemonPost('/machine-setting', { key, value });
  if (result?.ok === true) return 'ok';
  const error = typeof result?.error === 'string' ? result.error : 'unknown';
  return /HTTP 404|Not Found/i.test(error) ? 'no-daemon' : error;
}

/** B-974c: tell a running daemon that plugin state on disk changed. `null` = no daemon. */
export async function reloadDaemonPlugins(): Promise<Array<{ id: string; installId: string; state: string; grants: string[]; queued: number; pendingEvents: number }> | null> {
  const state = await readDaemonState();
  if (!state?.httpPort) return null;
  try { process.kill(state.pid, 0); } catch { return null; }
  const result = await daemonPost('/plugins/reload', {});
  return Array.isArray(result?.plugins) ? result.plugins : null;
}

/** B-974c: `plugin doctor` — a signed `ping` from the daemon to the plugin's callback. */
export async function pingDaemonPlugin(id: string): Promise<{ status: number | null; error?: string }> {
  const result = await daemonPost('/plugins/ping', { id });
  if (typeof result?.error === 'string' && result.status === undefined) return { status: null, error: result.error };
  return { status: typeof result?.status === 'number' ? result.status : null, ...(typeof result?.error === 'string' ? { error: result.error } : {}) };
}
