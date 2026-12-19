import { isMainAgentEngine } from '@slopus/happy-wire';
import { probeAgentVersion, startAgentVersionChecks } from './agentVersions';
import { autoRestartLandingStore } from './autoRestartLandingStore';
import { FS_MKDIR_CAPABILITY_VERSION } from '@/modules/fs/fsMkdir';
import { resolveRelaunchMetadata } from './relaunchMetadata';
import { sanitizeSpawnModel } from './spawnModel';
import fs from 'fs/promises';
import os from 'os';
import * as tmp from 'tmp';
import axios from 'axios';
import { issueRelaunchEnv } from '@/issues/sessionMetadata';
import { teamRelaunchEnv } from './teams/relaunchScope';
import { exitTeamMode } from './teams/exitTeamMode';

import { ApiClient } from '@/api/api';
import type { ApiMachineClient } from '@/api/apiMachine';
import { TrackedSession, SessionEncryptionData } from './types';
import type { AgentVersions } from '@slopus/happy-wire';
import { MachineMetadata, DaemonState, Metadata, CliUpdateState } from '@/api/types';
import { SpawnSessionOptions, SpawnSessionResult } from '@/modules/common/registerCommonHandlers';
import { isSpawnAgent } from '@/utils/spawnAgents';
import { logger } from '@/ui/logger';
import { pruneLogsDir } from '@/ui/logPrune';
import { pruneStaleCompileCaches } from '@/utils/compileCache';
import { createSpawnTimer, type SpawnTimer } from './spawnTiming';
import { authAndSetupMachineIfNeeded } from '@/ui/auth';
import { configuration } from '@/configuration';
import { startCaffeinate, stopCaffeinate } from '@/utils/caffeinate';
import packageJson from '../../package.json';
import { getEnvironmentInfo } from '@/ui/doctor';
import { spawnHappyCLI } from '@/utils/spawnHappyCLI';
import { writeDaemonState, DaemonLocallyPersistedState, readDaemonState, readDaemonStatePidSync, acquireDaemonLock, releaseDaemonLock, readPersistedSessions, persistSession, deletePersistedSessions, touchPersistedSessions } from '@/persistence';
import type { PersistedSession } from '@/persistence';

import { cleanupDaemonState, isDaemonRunningCurrentlyInstalledHappyVersion, stopDaemon } from './controlClient';
import { MAIN_AGENT_KV_KEY, parseMainAgentPointer, encodeMainAgentPointer, checkMainAgentMachine, httpKvIo, mainAgentOnOtherMachineMessage } from '@/assistant/mainAgentPointer';
import { installMainAgentDefaultsOnce } from '@/mainAgent/installOnce';
import { requestedMainMove, eligibleMainAgentRequest, mainAgentEnvironment, assistantSpawnMode, createSpawnGate, findLiveAssistant, isAssistantTracked, pickLatestAssistantEntry, resolveAssistantClaudeSessionId } from './assistantSpawn';
import { decideAssistantReport, formatAssistantReportMessage, resolveReportSessionTitle, type AssistantReportEvent } from './assistantReport';
import { sendUserMessage } from '@/commands/sessionMessage';
import { sanitizeSpawnPermissionMode } from './spawnPermissionMode';
import { publishedRelaunchPermissionMode } from './relaunchPermissionMode';
import { resumePrecheck, resumeStartsFreshConversation, sanitizeResumeModel } from './resumePrecheck';
import { createPiModelRefresher, detectPiModels, piConfigFingerprint, piListModelsCommand, relaunchModel } from './piModels';
import { decideRestart, recordRestartAttempt, restartBudget, type RestartBudget } from './restartBreaker';
import type { SpawnGate } from './assistantSpawn';
import { startDaemonControlServer } from './controlServer';
import { createPeerCoordinator } from './peerCoordinator';
import { createRemoteSessionOpsHandlers } from './remoteSessionOps';
import { assistantHome, bootstrapAssistantHome } from '@/assistant/bootstrap';
import { refreshAgentHomes, agentHomeSpawnEnv, locateClaudeConversation, describeAgentHome } from '@/agentHome';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs';
import { basename, join } from 'path';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { bundleChanged, handoverWindow, waitForTreeStop } from './restartSafety';
import { projectPath } from '@/projectPath';
import { getTmuxUtilities, isTmuxAvailable, parseTmuxSessionIdentifier, formatTmuxSessionIdentifier } from '@/utils/tmux';
import { expandEnvironmentVariables } from '@/utils/expandEnvVars';
import { daemonEndpointsMatch, resolveClaudeCredentialReadiness } from '@/ui/doctorReadiness';
import { summarizeSpawnSessionForLog } from '@/utils/spawnSessionLog';
import { spawnAgentUnavailableError } from '@/daemon/spawnAgentAvailability';
import type { CLIAvailability } from '@/utils/detectCLI';
import { getInitialMachineMetadata, getStartupCliAvailability, withRunningCliFacts } from './machineMetadata';
import { currentWorktreeService } from '@/worktree/service';
import { WORKTREE_CAPABILITY_VERSION } from '@/worktree/worktreeRpc';
import { ModelConfigService } from '@/modules/modelConfig/service';
import { MODEL_CONFIG_CAPABILITY_VERSION } from '@/modules/modelConfig/types';
import { commandOnPath } from '@/utils/detectCLI';
import { agentSpawnPathEnv, relaunchAgentPathEnv } from '@/utils/agentBinResolver';
import { buildResumeLaunch } from '@/resume/handleResumeCommand';
import { startWebPanelsSync } from '@/webPanels/webPanelsSync';
import { readSettings, updateSettings, readCredentials, rewriteCredentialsForRelay } from '@/persistence';
import { applyServerMigration } from './serverMigration';
import { PluginRuntime, pluginRpcHandlers, trackedPluginSessions } from '@/plugins/runtime';
import { PluginServerClient, fetchServerPluginSupport } from '@/plugins/serverOp';
import { readSessionLog, readSessionSummary } from '@/sessions/sessionOps';
import { describeMachineIdentityConflict, detectMachineIdentityConflict } from './machineIdentityConflict';
import { decideHandover, type HandoverPreflight } from './handoverPreflight';
import { serialTask } from '@/update/serialTask';
import { installCliSafely } from '@/update/npmInstall';
import { createUpdateController, resolveBusyInstallGrace } from '@/update/updateController';
import { installCliStaged } from '@/update/stagedInstall';
import { lastInstallStore } from '@/update/lastInstall';
import { createPolicyAnnouncementHandler } from '@/update/policyAnnouncement';
import { createPolicyRefreshTrigger, createWakeDetector } from '@/update/policyRefreshTrigger';
import { createDaemonOwnership } from '@/daemon/daemonOwnership';
import { createHarnessInstaller, resolveOnPath } from '@/harness/harnessInstaller';
import { createAgentAutoUpdater, resolveAgentAutoUpdateTickMs } from '@/harness/agentAutoUpdate';
import { agentAutoUpdateStore } from '@/harness/agentAutoUpdateStore';
import { runNpm } from '@/update/npmInstall';
import { HARNESS_INSTALL_CAPABILITY_VERSION } from '@slopus/happy-wire';
import { createProjectPresenceReporter } from './projectPresence';
import { createProjectsClient } from '@/projects/client';
import { joinProject } from '@/projects/attribution';
import { TurnActivityTracker } from '@/update/turnActivity';
import { createDaemonHibernation, collectAutomationBindings, waitForPidsToExit, waitForSessionLive } from '@/hibernation/daemonHibernation';
import { resolveCheckMs, resolveIdleMs, settingIdleMs } from '@/hibernation/hibernationPolicy';
import { createAutoRestart } from './autoRestart';
import { createIdleRestart, ownerRestartRequest, type IdleRestart, type IdleRestartPersisted, type IdleRestartSessionFacts } from './idleRestart';
import { createStaleWrapperNotices } from './staleWrapperNotice';
import { claudeChildRunIntent } from './agentChildIntent';
import { createAttentionClient } from '@/attention/client';
import { IDLE_RESTART_MIN_OBSERVE_MS, RESTARTED_ON_REQUEST_ENV, RESTART_EFFORT_ENV, resolveIdleRestartTiming } from '@/update/idleRestartPolicy';
import { AUTO_RESTARTED_ENV, AUTO_RESTART_RECHECK_CAP_MS, encodeAutoRestarted, pendingUpgradeVersion, resolveCheckInGraceMs, resolveQuietMs, restartIdleRefusal, type StaleKind } from '@/update/autoRestartPolicy';
import { compareExactVersions } from '@/update/cliUpdate';
import { createAutomationsClient, isAutomationsUnavailable } from '@/automations/client';
import { BackgroundTaskTracker } from '@/update/backgroundTaskActivity';
import { ClaudeAuthService } from './claudeAuth/claudeAuthService';
import { AccountService } from '@/agentProfiles/accountService';
import { forkSpawnAccount } from '@/agentProfiles/launchAccount';
import { SPAWN_ACCOUNT_ENV, spawnSetupTokenPty, watchAccountFiles } from '@/agentProfiles/daemonAccounts';
import { startGlobalChannelSync } from '@/agentProfiles/globalChannelSync';
import { encodeBase64, decodeBase64, decrypt } from '@/api/encryption';
import { createMirrorManager, type MirrorManager } from '@/mirror/mirrorManager';
import { createDaemonControlToken } from './controlAuth';
import { withDaemonHeartbeat } from './daemonState';
import { DEFAULT_CLI_UPDATE_CHECK_INTERVAL_MS, fetchCliUpdateState, resolveCliUpdateCheckInterval } from '@/update/cliUpdate';
import { isProcessAlive, terminateProcessTree, type TerminateTreeDeps } from './processTermination';
import { ancestorsOf, readProcessTable } from '@/utils/processTreeSnapshot';
import { describeStartupExit, readStartupExitReason, type StartupExit } from './startupExit';
import { findAllHappyProcesses } from './doctor';
import { findSessionWrapperPids, mergeRestoreMetadata } from './sessionProcessRecovery';
import { readSessionLock } from '@/utils/sessionLock';
import { createTeamWorker } from './teams/worker';
import { TEAM_RETRY_CAPABILITY_VERSION } from './teams/spawnRetry';
import { createAutomationRunner } from './automations/runner';
import { createOrgRoomWorker } from './orgRooms/worker';
import { createIssueWorker, issueExitEvent } from './issues/worker';
import { createIssuesClient } from '@/issues/client';
import { teamRequest } from '@/teams/client';
import { createMainAgentProactive, type MainAgentProactive } from './mainAgentProactive';
import { sendRemoteMessage } from '@/sessions/remoteSessionClient';
import { waitForSessionKey } from '@/commands/sessionMessage';
import { daemonExitCode, HANDOVER_EXIT_CODE, type ShutdownSource } from './shutdownExit';
import { daemonLineage, detectDaemonSupervisor, probeLaunchdJob, probeSystemdUnitWithRetry, handoverSupervisor, probeSystemdKillMode, wrappersSurviveHandover, handoverWaitsForSessions } from './daemonSupervisor';

import { shellescape } from '@/utils/shellescape';
import { sanitizeImportTitle } from './importTitle';
import { closeDanglingTurn, settleExitedWrapper } from '@/sessions/danglingTurn';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** B-294: an imported session's title rides an env var into the wrapper (see ./importTitle). */
export { sanitizeImportTitle };


/**
 * B-321: run the replacement bundle before trusting it. `--version` exercises
 * the module graph and the native addons that a half-finished npm install
 * breaks (B-512: the entry stub answers it by importing every lazily loaded
 * module — see src/selfCheck.ts), in an isolated HAPPY_HOME_DIR so it cannot
 * disturb the daemon's own state. Never throws: any failure is a reason to
 * hold, not to crash.
 */
async function preflightNewBundle(bundlePath: string): Promise<HandoverPreflight> {
  const home = mkdtempSync(join(tmpdir(), 'vh-preflight-'));
  try {
    return await new Promise<HandoverPreflight>((resolve) => {
      let stdout = '';
      let settled = false;
      const done = (run: Parameters<typeof decideHandover>[0]) => {
        if (settled) return;
        settled = true;
        resolve(decideHandover(run));
      };
      let child: ReturnType<typeof spawn>;
      try {
        child = spawn(process.execPath, ['--no-warnings', '--no-deprecation', bundlePath, '--version'], {
          env: { ...process.env, HAPPY_HOME_DIR: home },
          stdio: ['ignore', 'pipe', 'ignore'],
        });
      } catch (error) {
        done({ exitCode: null, stdout: '', timedOut: false, spawnError: String(error) });
        return;
      }
      const timer = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch { /* already gone */ }
        done({ exitCode: null, stdout, timedOut: true });
      }, HANDOVER_PREFLIGHT_TIMEOUT_MS);
      child.stdout?.on('data', (chunk: Buffer) => { if (stdout.length < 8192) stdout += chunk.toString('utf8'); });
      child.on('error', (error) => { clearTimeout(timer); done({ exitCode: null, stdout, timedOut: false, spawnError: String(error) }); });
      child.on('close', (code) => { clearTimeout(timer); done({ exitCode: code, stdout, timedOut: false }); });
    });
  } finally {
    try { rmSync(home, { recursive: true, force: true }); } catch { /* best effort */ }
  }
}

const HANDOVER_PREFLIGHT_TIMEOUT_MS = 30_000;
/** How long a spawned wrapper has to report its session (POST /session-started). */
const SPAWN_WEBHOOK_TIMEOUT_MS = 25_000;
export async function startDaemon(): Promise<void> {
    // The daemon itself can be bootstrapped from inside a managed agent's shell.
    delete process.env.HAPPY_MAIN_AGENT_ENGINE;
    delete process.env.HAPPY_SESSION_VARIANT;
  // B-512: computed here (not at module load) so importing this module is free
  // of the CLI availability `execSync` probes.
  const initialMachineMetadata = getInitialMachineMetadata();
  const startupCliAvailability = getStartupCliAvailability();
  // B-276: hoisted so spawnSession (defined below, called later) never hits the TDZ.
  let claudeAuthServiceRef: ClaudeAuthService | null = null;
  // B-850a: account store + `agent-profile-*` RPCs (agentProfiles/accountService.ts).
  let accountServiceRef: AccountService | null = null;
  // B-321: the last published update policy, so a handover hold can be attached
  // to it, and the reason of the hold currently reported (to avoid re-pushing
  // the same one on every heartbeat).
  let cliUpdateStateRef: CliUpdateState | null = null;
  let lastHandoverHold: string | null = null;
  // B-920: `very-happy settings set --scope machine` keys whose value the daemon also holds in memory;
  // filled in where each setting's own handler is wired. Other keys: the locked file write.
  const machineSettingSetters = new Map<string, (value: unknown) => Promise<void>>();
  let claudeCredentialStoreSetting: 'auto' | 'file' = (await readSettings()).claudeCredentialStore === 'file' ? 'file' : 'auto';
  // B-587: machine-local idle hibernation threshold (undefined = default 6h, 0 = off).
  let agentHibernationSetting: number | undefined = (await readSettings()).agentHibernationIdleMs;
  // B-852: machine-local switch for automatic restarts of stale wrappers (default on).
  let autoRestartSetting: boolean = (await readSettings()).autoRestartSessions !== false;
  // B-894: machine-local「自动更新 agent」 (default OFF — installs a newer Codex CLI by itself).
  let agentAutoUpdateSetting: boolean = (await readSettings()).agentAutoUpdate === true;
  // B-1092: machine-local「CLI 自动更新」 (default ON = 'idle').
  let cliAutoUpdateSetting: boolean = ((await readSettings()).cliAutoUpdate ?? 'idle') !== 'off';
  // B-478: align the daemon's own CLAUDE_CONFIG_DIR / CODEX_HOME with the
  // user's login shell (and settings.json) before anything reads them.
  try {
    const homes = await refreshAgentHomes();
    logger.debug(`[DAEMON RUN] Claude config dir: ${describeAgentHome(homes.claudeConfigDir)}; Codex home: ${describeAgentHome(homes.codexHome)}`);
  } catch (error) {
    logger.debug('[DAEMON RUN] agent home resolution failed; using the daemon environment as-is', error);
  }
  // We don't have cleanup function at the time of server construction
  // Control flow is:
  // 1. Create promise that will resolve when shutdown is requested
  // 2. Setup signal handlers to resolve this promise with the source of the shutdown
  // 3. Once our setup is complete - if all goes well - we await this promise
  // 4. When it resolves we can cleanup and exit
  //
  // In case the setup malfunctions - our signal handlers will not properly
  // shut down. We will force exit the process with code 1.
  let requestShutdown: (source: ShutdownSource, errorMessage?: string) => void;
  let shutdownForceTimer: ReturnType<typeof setTimeout> | null = null;
  let resolvesWhenShutdownRequested = new Promise<({ source: ShutdownSource, errorMessage?: string })>((resolve) => {
    requestShutdown = (source, errorMessage) => {
      logger.debug(`[DAEMON RUN] Requesting shutdown (source: ${source}, errorMessage: ${errorMessage})`);

      if (shutdownForceTimer) clearTimeout(shutdownForceTimer);
      shutdownForceTimer = setTimeout(async () => {
        logger.debug(`[DAEMON RUN] Shutdown did not complete in time, forcing exit with code ${daemonExitCode(source)}`);

        // Give time for logs to be flushed
        await new Promise(resolve => setTimeout(resolve, 100))

        process.exit(daemonExitCode(source));
      }, 3_000);
      shutdownForceTimer.unref?.();

      // Start graceful shutdown
      resolve({ source, errorMessage });
    };
  });

  // Setup signal handlers
  process.on('SIGINT', () => {
    logger.debug('[DAEMON RUN] Received SIGINT');
    requestShutdown('os-signal');
  });

  process.on('SIGTERM', () => {
    logger.debug('[DAEMON RUN] Received SIGTERM');
    requestShutdown('os-signal');
  });

  process.on('uncaughtException', (error) => {
    logger.debug('[DAEMON RUN] FATAL: Uncaught exception', error);
    logger.debug(`[DAEMON RUN] Stack trace: ${error.stack}`);
    requestShutdown('exception', error.message);
  });

  // Retention sweep: ~/.happy/logs grows unbounded otherwise (746MB found in
  // the field). Age+size capped, own log file protected, never throws.
  const prunedLogs = pruneLogsDir(configuration.logsDir, new Set([logger.logFilePath]));
  if (prunedLogs > 0) {
    logger.debug(`[DAEMON RUN] Pruned ${prunedLogs} old log file(s) from ${configuration.logsDir}`);
  }
  // B-512: compile caches of previous CLI versions (~10 MB each). Background,
  // never throws (pruneStaleCompileCaches catches everything itself).
  void pruneStaleCompileCaches(configuration.happyHomeDir, packageJson.version)
    .then((removed) => { if (removed.length > 0) logger.debug(`[DAEMON RUN] Pruned compile caches: ${removed.join(', ')}`); })
    .catch(() => { /* best effort */ });

  process.on('unhandledRejection', (reason, promise) => {
    logger.debug('[DAEMON RUN] FATAL: Unhandled promise rejection', reason);
    logger.debug(`[DAEMON RUN] Rejected promise:`, promise);
    const error = reason instanceof Error ? reason : new Error(`Unhandled promise rejection: ${reason}`);
    logger.debug(`[DAEMON RUN] Stack trace: ${error.stack}`);
    requestShutdown('exception', error.message);
  });

  process.on('exit', (code) => {
    logger.debug(`[DAEMON RUN] Process exiting with code: ${code}`);
  });

  process.on('beforeExit', (code) => {
    logger.debug(`[DAEMON RUN] Process about to exit with code: ${code}`);
  });

  logger.debug('[DAEMON RUN] Starting daemon process...');
  logger.debugLargeJson('[DAEMON RUN] Environment', getEnvironmentInfo());

  // Check if already running
  // Check if running daemon version matches current CLI version
  const runningDaemonVersionMatches = await isDaemonRunningCurrentlyInstalledHappyVersion();
  const runningDaemonState = await readDaemonState();
  const runningDaemonEndpointsMatch = Boolean(runningDaemonState) && daemonEndpointsMatch(
    runningDaemonState?.serverUrl,
    runningDaemonState?.webappUrl,
    configuration.serverUrl,
    configuration.webappUrl,
  );
  if (!runningDaemonVersionMatches || !runningDaemonEndpointsMatch) {
    // TODO: This hand-rolled self-restart path is awkward to reason about and awkward to test.
    // We should probably migrate this daemon to native system service management
    // (launchd/systemd, similar to OpenClaw's model), so startup/start-at-login and upgrades
    // are owned by the OS instead of by the daemon trying to replace itself in-process.
    logger.debug('[DAEMON RUN] Daemon version or endpoint mismatch detected, restarting daemon');
    await stopDaemon();
  } else {
    logger.debug('[DAEMON RUN] Daemon version matches, keeping existing daemon');
    console.log('Daemon already running with matching version');
    process.exit(0);
  }

  // Acquire exclusive lock (proves daemon is running)
  const daemonLockHandle = await acquireDaemonLock(5, 200);
  if (!daemonLockHandle) {
    logger.debug('[DAEMON RUN] Daemon lock file already held, another daemon is running');
    process.exit(0);
  }

  // At this point we should be safe to startup the daemon:
  // 1. Not have a stale daemon state
  // 2. Should not have another daemon process running

  try {
    // Start caffeinate
    const caffeinateStarted = startCaffeinate();
    if (caffeinateStarted) {
      logger.debug('[DAEMON RUN] Sleep prevention enabled');
    }

    // Ensure auth and machine registration BEFORE anything else
    const { credentials, machineId } = await authAndSetupMachineIfNeeded();
    logger.debug('[DAEMON RUN] Auth and machine setup complete');

    // Setup state - key by PID
    const pidToTrackedSession = new Map<number, TrackedSession>();
    // B-466: which sessions have a turn in flight (wrapper-reported, TTL'd).
    // The only thing the auto-update install/handover gate waits for.
    const turnActivity = new TurnActivityTracker();
    // B-874: turn start / end of an issue run's session → its run goes running / idle.
    turnActivity.onEvent((sessionId, event) => issueWorker?.report(sessionId, event === 'turn_started' ? 'running' : 'idle'));
    // B-911: a queued 「空闲后重启」 watches every turn edge (late-bound: created with the auto-restart scheduler).
    let idleRestart: IdleRestart | undefined;
    turnActivity.onEvent((sessionId, event) => idleRestart?.noteTurn(sessionId, event));
    // B-507: background tasks still in flight per session (wrapper-reported, lease-expired).
    const backgroundTasks = new BackgroundTaskTracker();
    // B-497: who edited which real path lately, and the conflict notices.
    const peerCoordinator = createPeerCoordinator({ getChildren: () => Array.from(pidToTrackedSession.values()) });
    // B-587: idle hibernation (spec 2026-10-idle-agent-hibernation). Wrappers
    // ask, this decides from policy + the trackers above; exits it approved are
    // recorded as hibernations (offline, restorable for 90 days).
    const hibernationAutomations = createAutomationsClient({ serverUrl: configuration.serverUrl, token: credentials.token, client: 'daemon-hibernate' });
    const daemonHibernation = createDaemonHibernation({
      idleMs: () => resolveIdleMs(agentHibernationSetting),
      checkMs: resolveCheckMs(),
      tracked: (sessionId, pid) => {
        const tracked = pidToTrackedSession.get(pid);
        if (!tracked || tracked.happySessionId !== sessionId) return null;
        const live = isProcessAlive(pid);
        return { live, ...(tracked.spawnedBy ? { spawnedBy: tracked.spawnedBy } : {}) };
      },
      teamsMember: (sessionId) => teamWorker?.hasSession(sessionId) === true,
      turnActive: (sessionId) => turnActivity.activeSessions().includes(sessionId),
      backgroundTasks: (sessionId) => backgroundTasks.count(sessionId),
      loadAutomationBindings: async () => {
        try {
          return await collectAutomationBindings(hibernationAutomations, machineId);
        } catch (error) {
          if (isAutomationsUnavailable(error)) return []; // old/gated server: no automations exist
          throw error;
        }
      },
      log: (message) => logger.debug(`[DAEMON RUN] ${message}`),
      readKeepAwake: (sessionId) => readPersistedSessions()[sessionId]?.keepAwake === true,
      writeKeepAwake: (sessionId, value) => {
        const record = readPersistedSessions()[sessionId];
        if (record) persistSession(sessionId, { ...record, keepAwake: value || undefined });
      },
      readNoAutoUpdateOrArchive: (sessionId) => readPersistedSessions()[sessionId]?.noAutoUpdateOrArchive === true,
      writeNoAutoUpdateOrArchive: (sessionId, value) => {
        const record = readPersistedSessions()[sessionId];
        if (record) persistSession(sessionId, { ...record, noAutoUpdateOrArchive: value || undefined });
      },
    });

    // Retain session data after process exits so resume can still find it.
    // Pre-populate from disk so sessions survive daemon restarts.
    const sessionIdToFinishedSession = new Map<string, TrackedSession>();
    let teamWorker: ReturnType<typeof createTeamWorker> | undefined;
    // B-852: created next to the control server (late-bound like teamWorker).
    let autoRestart: ReturnType<typeof createAutoRestart> | undefined;
    // B-856: the heartbeat saw a newer bundle on disk (a hand-run `npm i -g`); a handover follows.
    let bundleReplacedSeen = false;
    let automationRunner: ReturnType<typeof createAutomationRunner> | undefined;
    // B-1034: OrgRoom @mention dispatch worker (late-bound like teamWorker).
    let orgRoomWorker: ReturnType<typeof createOrgRoomWorker> | undefined;
    // B-925: event wake-ups + follow-up ledger of the account's main agent (only on its machine).
    let mainAgentProactive: MainAgentProactive | undefined;
    // B-874: issue dispatch worker (late-bound like teamWorker).
    let issueWorker: ReturnType<typeof createIssueWorker> | undefined;
    let projectPresence: ReturnType<typeof createProjectPresenceReporter> | undefined;
    const persisted = readPersistedSessions();
    const liveHappyProcesses = await findAllHappyProcesses();
    // B-965: a daemon started by a session wrapper (an older CLI replacing
    // its daemon during an upgrade) is that wrapper's child. Say so: stopping
    // that wrapper later must spare this daemon's subtree (processTermination).
    {
      const table = readProcessTable();
      const ancestors = new Set(table ? ancestorsOf(process.pid, table) : []);
      const wrapperAncestors = liveHappyProcesses.filter((p) => ancestors.has(p.pid) && p.type !== 'daemon' && p.type !== 'dev-daemon');
      for (const wrapper of wrapperAncestors) {
        logger.warn(`[DAEMON RUN] This daemon runs under session wrapper ${wrapper.pid} (${wrapper.type}); stopping that session will spare the daemon and its sessions`);
      }
    }
    for (const [id, s] of Object.entries(persisted)) {
      const tracked: TrackedSession = {
        startedBy: 'persisted',
        happySessionId: id,
        happySessionMetadataFromLocalWebhook: s.metadata,
        encryption: {
          encryptionKey: decodeBase64(s.encryptionKey),
          encryptionVariant: s.encryptionVariant,
          seq: s.seq,
          metadataVersion: s.metadataVersion,
          agentStateVersion: s.agentStateVersion,
        },
        pid: 0,
        ...(s.orgEnv ? { orgEnv: s.orgEnv } : {}),
        ...(s.requestedPermissionMode ? { requestedPermissionMode: s.requestedPermissionMode } : {}),
      };
      // B-272: by persisted pid first, then by the daemon-spawned
      // `--resume <id>` command line — the record's hostPid can be stale
      // (see sessionProcessRecovery.ts), which used to orphan a live wrapper
      // and let the next restart-session spawn a second one next to it.
      const livePids = findSessionWrapperPids(s.metadata, liveHappyProcesses, { excludePid: process.pid, lockPid: readSessionLock(id)?.pid });
      if (livePids.length > 0) {
        const [livePid, ...duplicates] = livePids;
        tracked.pid = livePid;
        tracked.startedBy = 'recovered after daemon restart';
        pidToTrackedSession.set(livePid, tracked);
        if (livePid !== s.metadata?.hostPid) {
          logger.debug(`[DAEMON RUN] Session ${id}: persisted hostPid ${s.metadata?.hostPid} is stale; adopted live wrapper ${livePid} by its --resume command line`);
        }
        for (const dup of duplicates) {
          // Two live wrappers on one session = two SDK runs on one conversation.
          // Track the extra under the same session id so restart-session stops
          // ALL of them before relaunching. Never kill here: a wrapper's
          // deactivate archives the row, which takes every sibling down too.
          logger.warn(`[DAEMON RUN] Session ${id} has a duplicate live wrapper ${dup} (kept ${livePid}); restart the session to collapse them`);
          pidToTrackedSession.set(dup, { ...tracked, pid: dup, startedBy: 'recovered after daemon restart (duplicate wrapper)' });
        }
        // B-265: seen alive → the 14-day restore retention restarts from now.
        // B-272: and the record now names the wrapper actually adopted.
        persistSession(id, { ...s, metadata: { ...s.metadata, hostPid: livePid }, savedAt: Date.now() });
      } else {
        sessionIdToFinishedSession.set(id, tracked);
      }
    }
    if (Object.keys(persisted).length > 0) {
      logger.debug(`[DAEMON RUN] Loaded ${Object.keys(persisted).length} persisted sessions from disk`);
    }

    // B-965: every wrapper tree stop from here spares this daemon's own subtree
    // (processTermination prunes it); this only adds the log line.
    const wrapperStopDeps: TerminateTreeDeps = {
      onAncestor: (pid) => logger.warn(`[DAEMON RUN] Wrapper ${pid} is an ancestor of this daemon; stopping it without the daemon's subtree`),
    };

    // Session spawning awaiter system
    const pidToAwaiter = new Map<number, (session: TrackedSession) => void>();

    // Helper functions
    const getCurrentChildren = () => Array.from(pidToTrackedSession.values());

    // Handle webhook from happy session reporting itself
    const onHappySessionWebhook = (sessionId: string, sessionMetadata: Metadata, encryption?: SessionEncryptionData) => {
      logger.debugLargeJson(`[DAEMON RUN] Session reported`, sessionMetadata);

      const pid = sessionMetadata.hostPid;
      if (!pid) {
        logger.debug(`[DAEMON RUN] Session webhook missing hostPid for sessionId: ${sessionId}`);
        return;
      }

      logger.debug(`[DAEMON RUN] Session webhook: ${sessionId}, PID: ${pid}, started by: ${sessionMetadata.startedBy || 'unknown'}, hasEncryption: ${!!encryption}`);
      logger.debug(`[DAEMON RUN] Current tracked sessions before webhook: ${Array.from(pidToTrackedSession.keys()).join(', ')}`);

      // Persist encryption data to disk so it survives daemon restarts
      if (encryption) {
        const trackedByPid = pidToTrackedSession.get(pid);
        persistSession(sessionId, {
          encryptionKey: encodeBase64(encryption.encryptionKey),
          encryptionVariant: encryption.encryptionVariant,
          seq: encryption.seq,
          metadataVersion: encryption.metadataVersion,
          agentStateVersion: encryption.agentStateVersion,
          metadata: sessionMetadata,
          savedAt: Date.now(),
          ...(trackedByPid?.orgEnv ? { orgEnv: trackedByPid.orgEnv } : {}),
          ...(trackedByPid?.requestedPermissionMode ? { requestedPermissionMode: trackedByPid.requestedPermissionMode } : {}),
        });
      }

      // B-272: two live wrappers on one session are two writers on one
      // conversation. Surface it loudly; restart-session is the collapse path.
      for (const [otherPid, other] of pidToTrackedSession.entries()) {
        if (other.happySessionId === sessionId && otherPid !== pid && isPidAlive(otherPid)) {
          logger.warn(`[DAEMON RUN] Session ${sessionId} now has two live wrappers (${otherPid} and ${pid}); restart the session to collapse them`);
        }
      }

      // Check if we already have this PID (daemon-spawned)
      const existingSession = pidToTrackedSession.get(pid);

      if (existingSession && existingSession.startedBy === 'daemon') {
        // Update daemon-spawned session with reported data
        existingSession.happySessionId = sessionId;
        existingSession.happySessionMetadataFromLocalWebhook = sessionMetadata;
        existingSession.encryption = encryption;
        logger.debug(`[DAEMON RUN] Updated daemon-spawned session ${sessionId} with metadata`);

        // Resolve any awaiter for this PID
        const awaiter = pidToAwaiter.get(pid);
        if (awaiter) {
          pidToAwaiter.delete(pid);
          awaiter(existingSession);
          logger.debug(`[DAEMON RUN] Resolved session awaiter for PID ${pid}`);
        }
      } else if (!existingSession) {
        // New session started externally
        const trackedSession: TrackedSession = {
          startedBy: 'happy directly - likely by user from terminal',
          happySessionId: sessionId,
          happySessionMetadataFromLocalWebhook: sessionMetadata,
          encryption,
          pid
        };
        pidToTrackedSession.set(pid, trackedSession);
        logger.debug(`[DAEMON RUN] Registered externally-started session ${sessionId}`);
      }
    };

    // C2a (B-051): serialize assistant spawns — concurrent requests join the
    // same in-flight promise (no double-spawn race); forceNew waits for any
    // in-flight spawn to settle, then replaces it with a fresh run.
    const assistantSpawnGate = createSpawnGate<SpawnSessionResult>();

    // B-644/B-649: one projects client for the daemon (shared 404 backoff for presence + attribution).
    const projectsClient = createProjectsClient({ token: async () => credentials.token });
    // B-916b: account KV pointer to the main agent (one per account, §2.1 of the main agent spec).
    const mainAgentKv = httpKvIo(configuration.serverUrl, () => credentials.token);
    // Spawn a new session (sessionId reserved for future --resume functionality)
    const spawnSession = async (options: SpawnSessionOptions): Promise<SpawnSessionResult> => {
      // B-478: re-read where Claude/Codex keep their state before every spawn
      // (cached; a login-shell probe at most once a minute) so a directory the
      // user moved after `daemon start` is honoured without a daemon restart.
      // B-512: settings are re-read every time; an expired login-shell answer
      // (< 10 min) is served while it re-probes in the background — resume
      // and restart below keep waiting for a fresh one.
      const timer = createSpawnTimer();
      await refreshAgentHomes(Date.now(), { allowStale: true });
      timer.mark('agentHome');
      let result: SpawnSessionResult;
      if (options.mainAgent && !eligibleMainAgentRequest(options)) {
        return { type: 'error', errorMessage: 'Invalid main agent launch', notStarted: true };
      }
      if (!options.mainAgent && assistantSpawnMode(options) !== 'claude-singleton') {
        result = await spawnSessionImpl(options, timer);
      } else {
        // B-916b: one main agent per account — a pointer naming another machine refuses here.
        const verdict = await checkMainAgentMachine(mainAgentKv, machineId);
        if (!verdict.ok && !requestedMainMove(options)) {
          logger.warn(`[DAEMON RUN] Refusing assistant spawn: the main agent is on machine ${verdict.machineId}`);
          return { type: 'error', errorMessage: mainAgentOnOtherMachineMessage(verdict.machineId), notStarted: true };
        }
        const launch = async (): Promise<SpawnSessionResult> => {
          // A stale or failed candidate must never become the new account pointer.
          let before;
          try { before = await mainAgentKv.get(MAIN_AGENT_KV_KEY); }
          catch { return { type: 'error', errorMessage: 'main_agent_pointer_unavailable', notStarted: true }; }
          const pointer = parseMainAgentPointer(before?.value);
          const moving = requestedMainMove(options);
          if (moving && (!pointer || pointer.machineId === machineId || before?.version !== options.mainAgentMoveVersion)) {
            return { type: 'error', errorMessage: 'main_agent_pointer_changed', notStarted: true };
          }
          if (!moving && pointer && pointer.machineId !== machineId) {
            return { type: 'error', errorMessage: mainAgentOnOtherMachineMessage(pointer.machineId), notStarted: true };
          }
          const previous = options.forceNew
            ? [...pidToTrackedSession.values()].filter(s => isAssistantTracked(s) && isProcessAlive(s.pid)) : [];
          const busy = () => previous.some(s => !s.happySessionId || turnActivity.activeSessions().includes(s.happySessionId)
            || backgroundTasks.count(s.happySessionId) > 0);
          if (busy()) return { type: 'error', errorMessage: 'main_agent_busy', notStarted: true };
          const next = await spawnSessionImpl(options, timer, moving ? null : pointer?.sessionId ?? null);
          if (next.type !== 'success') return next;
          if (pointer?.sessionId === next.sessionId) return next;
          const candidate = [...pidToTrackedSession.values()].find(s => s.happySessionId === next.sessionId && isProcessAlive(s.pid));
          const meta = candidate?.happySessionMetadataFromLocalWebhook;
          const usable = meta?.variant === 'assistant' && meta.path === assistantHome() &&
            (!options.mainAgent || (options.agent === meta.flavor && (meta.flavor === 'claude' || meta.mainAgentEngine === meta.flavor) && (options.agentProfileId === undefined || options.agentProfileId === (meta.agentProfile?.id ?? null))));
          const wasBusy = busy();
          const written = usable && !wasBusy && await mainAgentKv.set(MAIN_AGENT_KV_KEY, encodeMainAgentPointer({
            v: 1, machineId, sessionId: next.sessionId, generation: (pointer?.generation ?? 0) + 1, updatedAt: Date.now(),
          }), before?.version ?? -1).catch(() => 'unavailable');
          if (written !== 'ok') {
            if (candidate && !turnActivity.activeSessions().includes(next.sessionId)) stopSession(next.sessionId);
            return { type: 'error', errorMessage: wasBusy ? 'main_agent_busy' : 'main_agent_switch_failed' };
          }
          // Keep the history and all persisted keys. A failed launch never tears down the existing session.
          for (const old of previous) if (!busy() && old.happySessionId && old.happySessionId !== next.sessionId) stopSession(old.happySessionId);
          return next;
        };
        result = await (options.forceNew || options.mainAgent ? assistantSpawnGate.replace(launch) : assistantSpawnGate.join(launch));
        if (result.type === 'success') {
          // B-924: the first main agent on this machine installs its default automations (once; best-effort).
          void installMainAgentDefaultsOnce(machineId)
            .then(created => { if (created?.length) logger.debug(`[DAEMON RUN] main agent default automations: ${created.join(', ')}`); })
            .catch(error => logger.debug(`[DAEMON RUN] main agent default automations not installed: ${error instanceof Error ? error.message : String(error)}`));
        }
      }
      logger.debug(timer.format({ agent: options.agent ?? 'claude', outcome: result.type }));
      // B-649 lineage: a fork joins its source's project before the caller sends
      // anything (bounded; never fails the spawn). Explicit choices come from the caller.
      if (result.type === 'success' && options.parentSessionId) {
        const outcome = await joinProject(projectsClient, result.sessionId, { kind: 'lineage', parentSessionId: options.parentSessionId });
        if (outcome.joined) logger.debug(`[DAEMON RUN] fork ${result.sessionId} joined project ${outcome.projectId} (lineage)`);
      }
      return result;
    };

    // The same availability the machine metadata advertises: keep-alive
    // re-probes once connected, startup probe before that.
    const currentCliAvailability = (): CLIAvailability =>
      apiMachineRef?.getCLIAvailability() ?? startupCliAvailability;

    const spawnSessionImpl = async (options: SpawnSessionOptions, timer?: SpawnTimer, preferredAssistantId?: string | null): Promise<SpawnSessionResult> => {
      logger.debugLargeJson('[DAEMON RUN] Spawning session', summarizeSpawnSessionForLog(options));

      // Client-requested permission mode (allowlist-validated; used by the
      // assistant "skip permission approvals" setting). Sanitized ONCE here so
      // all three spawn paths (assistant re-attach, tmux, plain) agree; an
      // invalid value is ignored (spawn proceeds without the flag) — old webs
      // never send the field, so behavior is unchanged for them.
      const spawnModel = (options.agent === 'pi' || options.agent === 'gemini' || options.agent === 'agy' || options.agent === 'dsh') ? sanitizeSpawnModel(options.model) : null;
      const spawnPermissionMode = sanitizeSpawnPermissionMode(options.permissionMode);
      if (options.permissionMode !== undefined && spawnPermissionMode === null) {
        logger.warn('[DAEMON RUN] Ignoring invalid permissionMode in spawn request');
      }

      // Fail fast (before any tmux/plain spawn) when this machine cannot run
      // the requested agent — the wrapper's own ENOENT hint is invisible from
      // here (stdio 'ignore'). See spawnAgentAvailability.ts.
      let unavailable = spawnAgentUnavailableError(options.agent, currentCliAvailability());
      // B-956: the CLI may have been installed since the last (5-minute) probe —
      // look again once before refusing; the probe is async and bounded.
      if (unavailable && apiMachineRef) {
        await apiMachineRef.recheckCliAvailability();
        unavailable = spawnAgentUnavailableError(options.agent, currentCliAvailability());
      }
      if (unavailable) {
        logger.warn(`[DAEMON RUN] Refusing spawn of agent '${options.agent}': ${unavailable.errorMessage}`);
        return unavailable;
      }

      // ── B-051 assistant variant ────────────────────────────────────────────
      // The machine's meta-agent session. cwd is FORCED to ~/.happy/assistant
      // (any passed directory is ignored), the home is bootstrapped on first
      // use, and the session is a per-machine singleton (spawn requests are
      // serialized through assistantSpawnGate):
      //   1. a live assistant process → return its session id (no new spawn);
      //   2. a persisted assistant session (sessions.json) → re-attach via
      //      HAPPY_RECONNECT_* so the SAME session row + encryption key are
      //      reused (with dataKey credentials getOrCreateSession mints a fresh
      //      key per launch, so only reconnect can reuse a row cleanly);
      //   3. nothing known → fresh spawn with a random tag = a brand-new
      //      session row and key (nothing can decrypt-mismatch old rows).
      // forceNew skips 1–2: it stops any surviving assistant process, purges
      // the sessions.json entries, and always takes path 3.
      //
      // Only a CLAUDE assistant request enters this block. For any other runner
      // (`assistantSpawnMode` = 'env-only') the variant means just the
      // HAPPY_SESSION_VARIANT env on the child (set with the other extraEnv
      // below): requested directory honoured, no singleton, TrackedSession not
      // tagged — see assistantSpawn.ts for why.
      const assistantMode = assistantSpawnMode(options);
      const managedAssistant = assistantMode === 'claude-singleton' || assistantMode === 'managed';
      const trackedVariant = managedAssistant ? options.variant : undefined;
      if (managedAssistant) {
        options = { ...options, directory: assistantHome() };

        if (!options.forceNew) {
          const live = findLiveAssistant([...pidToTrackedSession.values()].filter(s => !preferredAssistantId || s.happySessionId === preferredAssistantId), (pid) => isProcessAlive(pid));
          if (live?.happySessionId) {
            const actual = live.happySessionMetadataFromLocalWebhook?.flavor ?? 'claude';
            if (options.mainAgent && actual !== options.agent) {
              return { type: 'error', errorMessage: 'main_agent_engine_changed', notStarted: true };
            }
            if (options.agentProfileId !== undefined && (live.happySessionMetadataFromLocalWebhook?.agentProfile?.id ?? null) !== options.agentProfileId) {
              return { type: 'error', errorMessage: 'main_agent_account_changed', notStarted: true };
            }
            logger.debug(`[DAEMON RUN] Assistant already running (session ${live.happySessionId}, pid ${live.pid})`);
            return { type: 'success', sessionId: live.happySessionId };
          }
          if (live) {
            // Alive process whose webhook hasn't arrived yet — never double-spawn.
            return { type: 'error', errorMessage: `Assistant session is still starting (pid ${live.pid}). Try again in a few seconds.` };
          }
        }

        try {
          const { created } = await bootstrapAssistantHome();
          if (created.length > 0) {
            logger.debug(`[DAEMON RUN] Assistant home bootstrapped: ${created.join(', ')}`);
          }
        } catch (error) {
          const errorMessage = error instanceof Error ? error.message : String(error);
          return { type: 'error', errorMessage: `Failed to bootstrap assistant home: ${errorMessage}` };
        }

        // (2) Re-attach to the persisted assistant session with its ORIGINAL
        // encryption key (same mechanism as resume-in-place).
        const saved = readPersistedSessions();
        const assistantEntry = options.forceNew ? undefined : preferredAssistantId
          ? (saved[preferredAssistantId]?.metadata?.variant === 'assistant' ? [preferredAssistantId, saved[preferredAssistantId]] as const : undefined)
          : options.mainAgent ? undefined : pickLatestAssistantEntry(saved);
        if (!options.forceNew && preferredAssistantId && !assistantEntry) {
          return { type: 'error', errorMessage: 'main_agent_history_unavailable', notStarted: true };
        }
        if (assistantEntry) {
          const [assistantSessionId, s] = assistantEntry;
          const actual = s.metadata?.flavor ?? 'claude';
          if (options.mainAgent && actual !== options.agent) {
            return { type: 'error', errorMessage: 'main_agent_engine_changed', notStarted: true };
          }
          if (options.agentProfileId !== undefined && (s.metadata?.agentProfile?.id ?? null) !== options.agentProfileId) {
            return { type: 'error', errorMessage: 'main_agent_account_changed', notStarted: true };
          }
          if (actual !== 'claude' || options.mainAgent) {
            if (s.metadata?.path !== assistantHome()) return { type: 'error', errorMessage: 'Invalid main agent directory' };
            return resumeSession(assistantSessionId, { permissionMode: options.permissionMode, keepPublishedPermissionMode: true });
          }
          logger.debug(`[DAEMON RUN] Re-attaching assistant session ${assistantSessionId}`);
          // C3: the sessions.json metadata is a webhook-time snapshot taken
          // BEFORE Claude assigned its conversation id (that later update
          // only reaches the server), so fetch fresh metadata from the
          // server first — same mechanism as resumeSession — and only
          // --resume when the JSONL is actually on disk (a dangling
          // --resume would crash the spawn).
          const serverMetadata = await fetchServerSessionMetadata(
            assistantSessionId,
            decodeBase64(s.encryptionKey),
            s.encryptionVariant,
          );
          const claudeSessionId = resolveAssistantClaudeSessionId(s.metadata, serverMetadata);
          const canResumeClaude = !!claudeSessionId
            && locateClaudeConversation(assistantHome(), claudeSessionId) !== null;
          return spawnTrackedHappyProcess({
            args: [
              'claude',
              '--happy-starting-mode', 'remote',
              '--started-by', 'daemon',
              // Re-attach honors the CURRENT request's permission mode (the
              // user may have just toggled the assistant permission setting).
              ...(spawnPermissionMode ? ['--permission-mode', spawnPermissionMode] : []),
              ...(canResumeClaude ? ['--resume', claudeSessionId!] : []),
            ],
            cwd: assistantHome(),
            timer,
            env: {
              ...process.env,
              // B-297: see the resume/restart paths — every spawn carries the
              // credentialStore=file shim, not just fresh sessions (B-276 D8).
              ...(claudeAuthServiceRef?.claudeProcessEnvOverrides() ?? {}),
              // B-478: point Claude at the directory the transcript was found in.
              ...(canResumeClaude ? agentHomeSpawnEnv({ workingDirectory: assistantHome(), claudeSessionId }) : {}),
              HAPPY_SESSION_VARIANT: 'assistant',
              HAPPY_RECONNECT_SESSION_ID: assistantSessionId,
              HAPPY_RECONNECT_ENCRYPTION_KEY: s.encryptionKey,
              HAPPY_RECONNECT_ENCRYPTION_VARIANT: s.encryptionVariant,
              HAPPY_RECONNECT_SEQ: String(s.seq),
              HAPPY_RECONNECT_METADATA_VERSION: String(s.metadataVersion),
              HAPPY_RECONNECT_AGENT_STATE_VERSION: String(s.agentStateVersion),
            },
            variant: 'assistant',
          });
        }
        // (3) Nothing known locally — fall through to a fresh spawn; the
        // HAPPY_SESSION_VARIANT env is injected via extraEnv below.
      }

      const { directory, sessionId, machineId, approvedNewDirectoryCreation = true } = options;
      let directoryCreated = false;

      try {
        await fs.access(directory);
        logger.debug(`[DAEMON RUN] Directory exists: ${directory}`);
      } catch (error) {
        logger.debug(`[DAEMON RUN] Directory doesn't exist, creating: ${directory}`);

        // Check if directory creation is approved
        if (!approvedNewDirectoryCreation) {
          logger.debug(`[DAEMON RUN] Directory creation not approved for: ${directory}`);
          return {
            type: 'requestToApproveDirectoryCreation',
            directory
          };
        }

        try {
          await fs.mkdir(directory, { recursive: true });
          logger.debug(`[DAEMON RUN] Successfully created directory: ${directory}`);
          directoryCreated = true;
        } catch (mkdirError: any) {
          let errorMessage = `Unable to create directory at '${directory}'. `;

          // Provide more helpful error messages based on the error code
          if (mkdirError.code === 'EACCES') {
            errorMessage += `Permission denied. You don't have write access to create a folder at this location. Try using a different path or check your permissions.`;
          } else if (mkdirError.code === 'ENOTDIR') {
            errorMessage += `A file already exists at this path or in the parent path. Cannot create a directory here. Please choose a different location.`;
          } else if (mkdirError.code === 'ENOSPC') {
            errorMessage += `No space left on device. Your disk is full. Please free up some space and try again.`;
          } else if (mkdirError.code === 'EROFS') {
            errorMessage += `The file system is read-only. Cannot create directories here. Please choose a writable location.`;
          } else {
            errorMessage += `System error: ${mkdirError.message || mkdirError}. Please verify the path is valid and you have the necessary permissions.`;
          }

          logger.debug(`[DAEMON RUN] Directory creation failed: ${errorMessage}`);
          return {
            type: 'error',
            errorMessage,
            notStarted: true,
          };
        }
      }

      try {

        // Build environment variables for session spawning
        // Authentication tokens are resolved here

        // Resolve authentication token if provided
        const authEnv: Record<string, string> = {};
        if (options.token) {
          if (options.agent === 'codex') {

            // Create a temporary directory for Codex
            const codexHomeDir = tmp.dirSync();

            // Write the token to the temporary directory
            await fs.writeFile(join(codexHomeDir.name, 'auth.json'), options.token);

            // Set the environment variable for Codex
            authEnv.CODEX_HOME = codexHomeDir.name;
          } else { // Assuming claude
            authEnv.CLAUDE_CODE_OAUTH_TOKEN = options.token;
          }
        }

        let extraEnv: Record<string, string> = {
          ...authEnv,
          ...(options.environmentVariables ?? {}),
          // B-276 D8: credentialStore=file pins the spawned Claude Code (SDK
          // Query, title/board one-shots — all inside this wrapper) to
          // ~/.claude/.credentials.json via the keychain-off `security` shim.
          ...(claudeAuthServiceRef?.claudeProcessEnvOverrides() ?? {}),
        };
        if (options.parentSessionId) {
          extraEnv.HAPPY_FORKED_FROM_SESSION_ID = options.parentSessionId;
        }
        if (options.forkedFromMessageId) {
          extraEnv.HAPPY_FORKED_FROM_MESSAGE_ID = options.forkedFromMessageId;
        }
        // For fork: spawned Happy CLI needs to know which Claude JSONL to
        // backfill into the fresh Happy session row. Without this, the
        // SDK reads the JSONL silently as context but never re-emits the
        // historical messages, so the app shows an empty chat.
        if (options.resumeClaudeSessionId) {
          extraEnv.HAPPY_FORK_CLAUDE_SESSION_ID = options.resumeClaudeSessionId;
        }
        if (options.importedFromClaudeSessionId && UUID_RE.test(options.importedFromClaudeSessionId)) {
          extraEnv.HAPPY_IMPORTED_FROM_CLAUDE_SESSION_ID = options.importedFromClaudeSessionId;
        }
        const importTitle = sanitizeImportTitle(options.importTitle);
        if (importTitle) {
          extraEnv.HAPPY_IMPORT_TITLE = importTitle;
        }
        if (options.resumeCodexThreadId) {
          extraEnv.HAPPY_FORK_CODEX_THREAD_ID = options.resumeCodexThreadId;
        }
        if (options.resumeAgySessionId) {
          extraEnv.HAPPY_FORK_AGY_SESSION_ID = options.resumeAgySessionId;
        }
        // B-464: the wrapper forks the source thread itself (see
        // codex/importCodexThread.ts); the id came off the wire, so it only
        // travels when it is a UUID.
        if (options.importCodexThreadId && UUID_RE.test(options.importCodexThreadId)) {
          extraEnv.HAPPY_IMPORT_CODEX_THREAD_ID = options.importCodexThreadId;
        }
        // B-051: mark the spawned CLI as the assistant variant (fresh-spawn
        // path; the re-attach path above sets it directly on its env). This is
        // the ONE thing 'env-only' mode (non-Claude meta-agent) shares with the
        // Claude singleton: the runner passes the env to its agent, the agent
        // to its MCP servers, and `very-happy mcp` reads it (mcpToolSurface.ts).
        delete extraEnv.HAPPY_SESSION_VARIANT;
        delete extraEnv.HAPPY_MAIN_AGENT_ENGINE;
        if (options.mainAgent && options.agent) extraEnv.HAPPY_MAIN_AGENT_ENGINE = options.agent;
        if (options.variant === 'assistant') {
          extraEnv.HAPPY_SESSION_VARIANT = 'assistant';
        }
        // B-069: export the spawn-origin tag so the session process knows to
        // report its stable state transitions back to this daemon
        // (/session-event → assistant 主动汇报 sink).
        if (options.spawnedBy) {
          extraEnv.HAPPY_SPAWNED_BY = options.spawnedBy;
        }
        // B-850a: the account a NEW Claude session starts on — the spawn's
        // choice, else this machine's default. The wrapper records it as the
        // session's binding (so resume keeps it) and drops the variable. An
        // account that is gone or unusable fails the spawn: never a silent
        // fallback to the machine login (Owner Q3).
        let spawnAccountId: string | null = null;
        // Only the validated choice below may set it — never `--env` / environmentVariables.
        delete extraEnv[SPAWN_ACCOUNT_ENV];
        // B-850b: Codex sessions too (ChatGPT overlay / API provider).
        // B-952: DeepSeek Harness sessions too (dsh-api: the key reaches the dsh child only).
        // Gemini CLI & Antigravity CLI custom API accounts too (`gemini-api` / `agy-api`).
        const resolvedAgent = options.agent ?? 'claude';
        const accountAgent = (resolvedAgent === 'claude' || resolvedAgent === 'codex' || resolvedAgent === 'dsh' || resolvedAgent === 'gemini' || resolvedAgent === 'agy')
          ? resolvedAgent
          : null;
        if (accountAgent && accountServiceRef) {
          try {
            // B-850d: a fork continues on its parent's account (transcript and
            // org stay together; an unbound parent = machine login) unless the
            // spawn names one — Web fork (B-851) and `spawn --fork` alike.
            const requested = forkSpawnAccount(options.agentProfileId, options.parentSessionId, (id) => accountServiceRef!.sessionAccount(id));
            spawnAccountId = accountServiceRef.resolveSpawnAccount(accountAgent, requested);
          } catch (error) {
            return { type: 'error', errorMessage: error instanceof Error ? error.message : String(error), notStarted: true };
          }
          if (spawnAccountId) extraEnv[SPAWN_ACCOUNT_ENV] = spawnAccountId;
        } else if (options.agentProfileId) {
          return { type: 'error', errorMessage: `agent-profile-unavailable:agent-mismatch: accounts are not supported for ${options.agent} yet`, notStarted: true };
        }
        // B-515: the wrapper cannot see daemonState.claudeAuth (constraint 16);
        // hand it the daemon's last verdict so a fresh Claude session does not
        // prewarm a process that is known to be unable to authenticate. An old
        // daemon sets nothing (the wrapper then prewarms as if 'ok'). The
        // machine login's verdict says nothing about a bound account.
        const claudeAuthStatus = claudeAuthServiceRef?.current()?.status;
        if ((options.agent ?? 'claude') === 'claude' && claudeAuthStatus && !spawnAccountId) {
          extraEnv.HAPPY_CLAUDE_AUTH_STATUS = claudeAuthStatus;
        }
        logger.debug(`[DAEMON RUN] Environment variable keys (before expansion) (${Object.keys(extraEnv).length}): ${Object.keys(extraEnv).join(', ')}`);

        // Expand ${VAR} references from daemon's process.env
        // This ensures variable substitution works in both tmux and non-tmux modes
        // Example: ANTHROPIC_AUTH_TOKEN="${Z_AI_AUTH_TOKEN}" → ANTHROPIC_AUTH_TOKEN="sk-real-key"
        extraEnv = expandEnvironmentVariables(extraEnv, process.env);
        logger.debug(`[DAEMON RUN] After variable expansion: ${Object.keys(extraEnv).join(', ')}`);

        // Fail fast if any passed-through environment variable still contains an
        // unresolved ${VAR} reference after expansion.
        const unresolvedEnvEntries = Object.entries(extraEnv).flatMap(([key, value]) => {
          if (typeof value !== 'string' || !value.includes('${')) {
            return [];
          }

          const unresolvedMatch = value.match(/\$\{([^}]+)\}/);
          if (!unresolvedMatch) {
            return [];
          }

          const expression = unresolvedMatch[1];
          const defaultSeparatorIndex = expression.indexOf(':-');
          const missingVar = defaultSeparatorIndex === -1
            ? expression
            : expression.slice(0, defaultSeparatorIndex);

          return [`${key} references \${${missingVar}} which is not defined`];
        });

        if (unresolvedEnvEntries.length > 0) {
          const errorMessage = `Session environment is invalid - environment variables not found in daemon: ${unresolvedEnvEntries.join('; ')}. ` +
            `Ensure these variables are set in the daemon's environment before starting sessions.`;
          logger.warn(`[DAEMON RUN] ${errorMessage}`);
          return {
            type: 'error',
            errorMessage,
            notStarted: true,
          };
        }

        // Get tmux session name from environment variables (now set by profile system)
        // Empty string means "use current/most recent session" (tmux default behavior)
        let tmuxSessionName: string | undefined = extraEnv.TMUX_SESSION_NAME;

        // Check if tmux is available and should be used. B-512: only probed
        // when a session name asks for tmux — web spawns never set one, and
        // the probe is a child process on the spawn's critical path.
        const tmuxAvailable = tmuxSessionName !== undefined && await isTmuxAvailable();
        let useTmux = tmuxAvailable;

        // If tmux is not available or session name is explicitly undefined, fall back to regular spawning
        // Note: Empty string is valid (means use current/most recent tmux session)
        if (!tmuxAvailable || tmuxSessionName === undefined) {
          useTmux = false;
          if (tmuxSessionName !== undefined) {
            logger.debug(`[DAEMON RUN] tmux session name specified but tmux not available, falling back to regular spawning`);
          }
        }

        if (useTmux && tmuxSessionName !== undefined) {
          // Try to spawn in tmux session
          const sessionDesc = tmuxSessionName || 'current/most recent session';
          logger.debug(`[DAEMON RUN] Attempting to spawn session in tmux: ${sessionDesc}`);

          const tmux = getTmuxUtilities(tmuxSessionName);

          // Construct command for the CLI
          const cliPath = join(projectPath(), 'dist', 'index.mjs');
          // Determine agent command. Unknown agents are rejected here exactly like
          // the plain-spawn path below: silently falling back to claude would, with
          // variant:'assistant', start a Claude carrying HAPPY_SESSION_VARIANT in the
          // user's cwd (full in-process assistant tools, untracked) whenever a newer
          // client names a backend this daemon does not know.
          const agent = options.agent ?? 'claude';
          if (!isSpawnAgent(agent)) {
            return {
              type: 'error',
              errorMessage: `Unsupported agent type: '${options.agent}'. Please update your CLI to the latest version.`,
              notStarted: true,
            };
          }
          const resumeId = agent === 'claude'
            ? options.resumeClaudeSessionId
            : (agent === 'codex'
              ? options.resumeCodexThreadId
              : (agent === 'agy' ? options.resumeAgySessionId : undefined));
          const resumeFragment = resumeId
            ? ` --resume ${shellescape(resumeId)}`
            : '';
          const permissionModeFragment = spawnPermissionMode
            ? ` --permission-mode ${shellescape(spawnPermissionMode)}`
            : '';
          const modelFragment = spawnModel ? ` --model ${shellescape(spawnModel)}` : '';
          const fullCommand = `node --no-warnings --no-deprecation ${cliPath} ${agent} --happy-starting-mode remote --started-by daemon${resumeFragment}${permissionModeFragment}${modelFragment}`;

          // Spawn in tmux with environment variables
          // IMPORTANT: Pass complete environment (process.env + extraEnv) because:
          // 1. tmux sessions need daemon's expanded auth variables (e.g., ANTHROPIC_AUTH_TOKEN)
          // 2. Regular spawn uses env: { ...process.env, ...extraEnv }
          // 3. tmux needs explicit environment via -e flags to ensure all variables are available
          const windowName = `happy-${Date.now()}-${agent}`;
          const tmuxEnv: Record<string, string> = {};

          // Add all daemon environment variables (filtering out undefined)
          for (const [key, value] of Object.entries(process.env)) {
            if (value !== undefined) {
              tmuxEnv[key] = value;
            }
          }

          // B-478: same per-spawn home override as the direct path.
          Object.assign(tmuxEnv, agentHomeSpawnEnv({ workingDirectory: directory, claudeSessionId: options.resumeClaudeSessionId, codexThreadId: options.resumeCodexThreadId }));
          // B-956: the dir the agent CLI was found in, outside the daemon's PATH.
          Object.assign(tmuxEnv, agentSpawnPathEnv(agent));
          // Add extra environment variables (these should already be filtered)
          Object.assign(tmuxEnv, extraEnv);

          const tmuxResult = await tmux.spawnInTmux([fullCommand], {
            sessionName: tmuxSessionName,
            windowName: windowName,
            cwd: directory
          }, tmuxEnv);  // Pass complete environment for tmux session

          if (tmuxResult.success) {
            timer?.mark('spawned');
            logger.debug(`[DAEMON RUN] Successfully spawned in tmux session: ${tmuxResult.sessionId}, PID: ${tmuxResult.pid}`);

            // Validate we got a PID from tmux
            if (!tmuxResult.pid) {
              throw new Error('Tmux window created but no PID returned');
            }

            // Create a tracked session for tmux windows - now we have the real PID!
            const trackedSession: TrackedSession = {
              startedBy: 'daemon',
              pid: tmuxResult.pid, // Real PID from tmux -P flag
              tmuxSessionId: tmuxResult.sessionId,
              variant: trackedVariant,
              spawnedBy: options.spawnedBy,
              directoryCreated,
              message: directoryCreated
                ? `The path '${directory}' did not exist. We created a new folder and spawned a new session in tmux session '${tmuxSessionName}'. Use 'tmux attach -t ${tmuxSessionName}' to view the session.`
                : `Spawned new session in tmux session '${tmuxSessionName}'. Use 'tmux attach -t ${tmuxSessionName}' to view the session.`
            };

            // Add to tracking map so webhook can find it later
            pidToTrackedSession.set(tmuxResult.pid, trackedSession);

            // Wait for webhook to populate session with happySessionId (exact same as regular flow)
            logger.debug(`[DAEMON RUN] Waiting for session webhook for PID ${tmuxResult.pid} (tmux)`);

            return new Promise((resolve) => {
              // Set timeout for webhook (same as regular flow)
              const timeout = setTimeout(() => {
                pidToAwaiter.delete(tmuxResult.pid!);
                logger.debug(`[DAEMON RUN] Session webhook timeout for PID ${tmuxResult.pid} (tmux)`);
                resolve({
                  type: 'error',
                  errorMessage: `Session webhook timeout for PID ${tmuxResult.pid} (tmux)`
                });
              }, 15_000); // Same timeout as regular sessions

              // Register awaiter for tmux session (exact same as regular flow)
              pidToAwaiter.set(tmuxResult.pid!, (completedSession) => {
                clearTimeout(timeout);
                logger.debug(`[DAEMON RUN] Session ${completedSession.happySessionId} fully spawned with webhook (tmux)`);
                resolve({
                  type: 'success',
                  sessionId: completedSession.happySessionId!
                });
              });
            });
          } else {
            logger.debug(`[DAEMON RUN] Failed to spawn in tmux: ${tmuxResult.error}, falling back to regular spawning`);
            useTmux = false;
          }
        }

        // Regular process spawning (fallback or if tmux not available)
        if (!useTmux) {
          logger.debug(`[DAEMON RUN] Using regular process spawning`);

          // Construct arguments for the CLI - support claude, codex, and gemini
          let agentCommand: string;
          switch (options.agent) {
            case 'claude':
            case undefined:
              agentCommand = 'claude';
              break;
            case 'codex':
              agentCommand = 'codex';
              break;
            case 'gemini':
              agentCommand = 'gemini';
              break;
            case 'openclaw':
              agentCommand = 'openclaw';
              break;
            case 'pi':
              // `very-happy pi` = the generic ACP runner with the pi-acp adapter
              agentCommand = 'pi';
              break;
            case 'dsh':
              // B-952: `very-happy dsh` = the generic ACP runner on `dsh --profile acp`
              agentCommand = 'dsh';
              break;
            case 'agy':
              // Antigravity CLI over ACP (`agy acp --process-per-session`)
              agentCommand = 'agy';
              break;
            default:
              return {
                type: 'error',
                errorMessage: `Unsupported agent type: '${options.agent}'. Please update your CLI to the latest version.`,
                notStarted: true,
              };
          }
          const args = [
            agentCommand,
            '--happy-starting-mode', 'remote',
            '--started-by', 'daemon'
          ];

          // Resume ids attach the new Happy session to a pre-existing provider
          // conversation created by the fork / duplicate RPC.
          if (options.resumeClaudeSessionId && agentCommand === 'claude') {
            args.push('--resume', options.resumeClaudeSessionId);
          }
          if (options.resumeCodexThreadId && agentCommand === 'codex') {
            args.push('--resume', options.resumeCodexThreadId);
          }
          if (options.resumeAgySessionId && agentCommand === 'agy') {
            args.push('--resume', options.resumeAgySessionId);
          }

          if (spawnModel) args.push('--model', spawnModel);
          if (spawnPermissionMode) {
            args.push('--permission-mode', spawnPermissionMode);
          }

          // TODO: In future, sessionId could be used with --resume to continue existing sessions
          // For now, we ignore it - each spawn creates a new session
          return spawnTrackedHappyProcess({
            args,
            cwd: directory,
            timer,
            env: {
              ...process.env,
              // B-478: a fork/duplicate resumes a transcript that may live in
              // a moved config dir. Explicit environmentVariables still win.
              ...agentHomeSpawnEnv({ workingDirectory: directory, claudeSessionId: options.resumeClaudeSessionId, codexThreadId: options.resumeCodexThreadId }),
              // B-956: the dir the agent CLI was found in (nvm/fnm/… or the login
              // shell's PATH); the wrapper puts it in front of PATH for the CLI only.
              ...agentSpawnPathEnv(options.agent),
              ...extraEnv
            },
            directoryCreated,
            message: directoryCreated ? `The path '${directory}' did not exist. We created a new folder and spawned a new session there.` : undefined,
            variant: trackedVariant,
            spawnedBy: options.spawnedBy,
          });
        }

        // This should never be reached, but TypeScript requires a return statement
        return {
          type: 'error',
          errorMessage: 'Unexpected error in session spawning'
        };
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        logger.debug('[DAEMON RUN] Failed to spawn session:', error);
        return {
          type: 'error',
          errorMessage: `Failed to spawn session: ${errorMessage}`
        };
      }
    };

    const spawnTrackedHappyProcess = ({
      args,
      cwd,
      env,
      directoryCreated = false,
      message,
      variant,
      spawnedBy,
      timer,
    }: {
      args: string[];
      cwd: string;
      env: NodeJS.ProcessEnv;
      /** B-512: `[SPAWN TIMING]` of a new-session request (not resume/restart). */
      timer?: SpawnTimer;
      directoryCreated?: boolean;
      message?: string;
      /** C2b (B-051): tag the TrackedSession as assistant AT SPAWN TIME, not
       *  only when the webhook backfills metadata — the singleton live-check
       *  must hold in the pre-webhook window. */
      variant?: 'assistant';
      /** B-069: spawn-origin tag (see TrackedSession.spawnedBy). */
      spawnedBy?: string;
    }): Promise<SpawnSessionResult> => {
      const happyProcess = spawnHappyCLI(args, {
        cwd,
        detached: true,
        stdio: 'ignore',
        env,
      });

      if (!happyProcess.pid) {
        logger.debug('[DAEMON RUN] Failed to spawn process - no PID returned');
        return Promise.resolve({
          type: 'error',
          errorMessage: 'Failed to spawn Happy process - no PID returned',
          notStarted: true,
        });
      }

      timer?.mark('spawned');
      logger.debug(`[DAEMON RUN] Spawned process with PID ${happyProcess.pid}`);

      const orgEnvEntries = Object.entries(env).filter(
        (pair): pair is [string, string] => pair[0].startsWith('VH_ORG_') && typeof pair[1] === 'string' && pair[1].length > 0,
      );
      const pmFlagIdx = args.indexOf('--permission-mode');
      const requestedPermissionMode = pmFlagIdx >= 0 ? sanitizeSpawnPermissionMode(args[pmFlagIdx + 1]) ?? undefined : undefined;
      const trackedSession: TrackedSession = {
        startedBy: 'daemon',
        pid: happyProcess.pid,
        childProcess: happyProcess,
        directoryCreated,
        message,
        variant,
        spawnedBy,
        ...(orgEnvEntries.length > 0 ? { orgEnv: Object.fromEntries(orgEnvEntries) } : {}),
        ...(requestedPermissionMode ? { requestedPermissionMode } : {}),
      };

      pidToTrackedSession.set(happyProcess.pid, trackedSession);

      happyProcess.on('exit', (code, signal) => {
        logger.debug(`[DAEMON RUN] Child PID ${happyProcess.pid} exited with code ${code}, signal ${signal}`);
        if (happyProcess.pid) {
          onChildExited(happyProcess.pid, { code, signal });
        }
      });

      happyProcess.on('error', (error) => {
        logger.debug(`[DAEMON RUN] Child process error:`, error);
        if (happyProcess.pid) {
          onChildExited(happyProcess.pid);
        }
      });

      logger.debug(`[DAEMON RUN] Waiting for session webhook for PID ${happyProcess.pid}`);

      return new Promise((resolve) => {
        const pid = happyProcess.pid!;
        let settled = false;
        const fail = (startupExit: StartupExit) => {
          if (settled) return;
          settled = true;
          clearTimeout(timeout);
          pidToAwaiter.delete(pid);
          startupExit.reason ??= readStartupExitReason(configuration.logsDir, pid);
          const errorMessage = describeStartupExit(startupExit, SPAWN_WEBHOOK_TIMEOUT_MS);
          logger.debug(`[DAEMON RUN] Spawn of PID ${pid} failed: ${errorMessage}`);
          resolve({ type: 'error', errorMessage, startupExit });
        };
        // B-689: a wrapper that dies before its webhook is a definite failure
        // with a cause in its log — not a 15 s "webhook timeout" (10-21: exit 1
        // at +11 s was reported as a timeout at +15 s, with no reason).
        happyProcess.once('exit', (code, signal) => fail({ exited: true, code, signal }));
        const timeout = setTimeout(() => {
          if (settled) return;
          pidToAwaiter.delete(pid);
          logger.debug(`[DAEMON RUN] Session webhook timeout for PID ${pid}`);
          // B-264: kill the leaked child. Without this the timed-out process
          // keeps running and later webhooks in as an externally-started
          // session, so a caller that retries after the error (or a restart
          // sweep) double-spawns onto the same session row + key. Killing it
          // makes the error terminal — the caller retries onto a clean slate.
          // B-689: report only once it is confirmed gone (SIGTERM → 2 s →
          // SIGKILL), so the caller may retry the launch without a second writer.
          try {
            // B-864b: with its tree — a wrapper that got as far as starting Claude
            // Code but not the webhook would otherwise leave it running.
            const started = terminateProcessTree(pid, (stopped) => fail({ exited: stopped, code: null, signal: null, timedOut: true }), wrapperStopDeps);
            if (!started) fail({ exited: false, code: null, signal: null, timedOut: true });
          } catch {
            fail({ exited: false, code: null, signal: null, timedOut: true });
          }
        }, SPAWN_WEBHOOK_TIMEOUT_MS);

        pidToAwaiter.set(pid, (completedSession) => {
          if (settled) return;
          settled = true;
          clearTimeout(timeout);
          logger.debug(`[DAEMON RUN] Session ${completedSession.happySessionId} fully spawned with webhook`);
          resolve({
            type: 'success',
            sessionId: completedSession.happySessionId!
          });
        });
      });
    };

    const findTrackedSessionById = (happySessionId: string): TrackedSession | undefined => {
      for (const session of pidToTrackedSession.values()) {
        if (session.happySessionId === happySessionId) return session;
      }
      return sessionIdToFinishedSession.get(happySessionId);
    };
    const trackedSessionFlavor = (happySessionId: string): string =>
      findTrackedSessionById(happySessionId)?.happySessionMetadataFromLocalWebhook?.flavor ?? 'claude';

    // B-272: the restore record written after a resume/restart spawn succeeded.
    // The webhook has just persisted the NEW wrapper's identity and versions;
    // this write only adds the conversation truth (claudeSessionId etc.) the
    // webhook snapshot lacks. It must not clobber that identity with the
    // pre-spawn copy — a stale hostPid meant the next daemon restart could not
    // re-adopt the wrapper, and restart-session then double-spawned onto it.
    const persistRestoreRecord = (happySessionId: string, fallback: TrackedSession, metadata: Metadata) => {
      const candidates = [...pidToTrackedSession.values()].filter((s) => s.happySessionId === happySessionId && isPidAlive(s.pid));
      const live = candidates.find((s) => s.childProcess) ?? candidates[0];
      const encryption = live?.encryption ?? fallback.encryption;
      if (!encryption) return;
      persistSession(happySessionId, {
        encryptionKey: encodeBase64(encryption.encryptionKey),
        encryptionVariant: encryption.encryptionVariant,
        seq: encryption.seq,
        metadataVersion: encryption.metadataVersion,
        agentStateVersion: encryption.agentStateVersion,
        metadata: mergeRestoreMetadata(metadata, live?.happySessionMetadataFromLocalWebhook),
        savedAt: Date.now(),
        ...(live?.orgEnv ?? fallback.orgEnv ? { orgEnv: live?.orgEnv ?? fallback.orgEnv } : {}),
        ...(live?.requestedPermissionMode ?? fallback.requestedPermissionMode ? { requestedPermissionMode: live?.requestedPermissionMode ?? fallback.requestedPermissionMode } : {}),
      });
    };

    const fetchServerSessionMetadata = async (sessionId: string, encryptionKey: Uint8Array, encryptionVariant: 'legacy' | 'dataKey'): Promise<Metadata | null> => {
      // B-265: by-id first (a session older than the list's 150-row window is
      // otherwise unresolvable); old servers 404 → the list as before.
      try {
        const byId = await axios.get(`${configuration.serverUrl}/v1/sessions/${encodeURIComponent(sessionId)}`, {
          headers: { Authorization: `Bearer ${credentials.token}` },
          timeout: 10_000,
          validateStatus: (status) => (status >= 200 && status < 300) || status === 404,
        });
        if (byId.status !== 404) {
          const row = (byId.data as { session?: { metadata: string } }).session;
          if (row?.metadata) return decrypt(encryptionKey, encryptionVariant, decodeBase64(row.metadata)) as Metadata | null;
        }
      } catch (error) {
        logger.debug(`[DAEMON RUN] by-id session metadata fetch failed, falling back to list: ${error instanceof Error ? error.message : error}`);
      }
      try {
        const response = await axios.get(`${configuration.serverUrl}/v1/sessions`, {
          headers: { Authorization: `Bearer ${credentials.token}` },
          timeout: 10_000,
        });
        const sessions = (response.data as { sessions: { id: string; metadata: string }[] }).sessions;
        const matched = sessions.find(s => s.id === sessionId);
        if (!matched) return null;
        const decrypted = decrypt(encryptionKey, encryptionVariant, decodeBase64(matched.metadata));
        return decrypted as Metadata | null;
      } catch (error) {
        logger.debug(`[DAEMON RUN] Failed to fetch session metadata from server: ${error instanceof Error ? error.message : error}`);
        return null;
      }
    };

    // B-265: one in-flight resume per session (the RPC layer runs handlers
    // concurrently; a double click or two devices must not spawn twice), and a
    // live process wins outright. Precheck failures carry a fixed
    // `resume-precheck:<reason>` prefix the web maps to user-facing text.
    const resumeGates = new Map<string, SpawnGate<SpawnSessionResult>>();
    const teamRelaunchEnvFor = (happySessionId: string, metadata: Metadata) => teamRelaunchEnv({
      home: configuration.happyHomeDir,
      sessionId: happySessionId,
      metadata,
      recover: teamWorker ? (operationId, scopeFile) => teamWorker!.recoverScope(operationId, happySessionId, scopeFile) : undefined,
      team: async (teamId) => (await axios.get(`${configuration.serverUrl}/v1/teams/${encodeURIComponent(teamId)}`, { timeout: 5_000, headers: { Authorization: `Bearer ${credentials.token}` } })).data.team,
      log: (message) => logger.debug(`[DAEMON RUN] ${message}`),
    });
    const resumeSession = async (happySessionId: string, options?: { model?: string; permissionMode?: string; keepPublishedPermissionMode?: boolean }): Promise<SpawnSessionResult> => {
      let gate = resumeGates.get(happySessionId);
      if (!gate) {
        gate = createSpawnGate<SpawnSessionResult>();
        resumeGates.set(happySessionId, gate);
      }
      await refreshAgentHomes(); // B-478
      try {
        return await gate.join(() => resumeSessionImpl(happySessionId, options));
      } finally {
        if (!gate.inFlight()) resumeGates.delete(happySessionId);
      }
    };

    const resumeSessionImpl = async (happySessionId: string, options?: { model?: string; permissionMode?: string; keepPublishedPermissionMode?: boolean }): Promise<SpawnSessionResult> => {
      try {
        // B-587 review P1-2: the wrapper we just let hibernate has sent
        // session-end but may still be exiting. Its pid is not "already
        // running" — wait for it (bounded) so this wake actually spawns.
        if (daemonHibernation.pendingExit(happySessionId)) {
          const dying = [...pidToTrackedSession.entries()].filter(([, s]) => s.happySessionId === happySessionId).map(([pid]) => pid);
          const exited = await waitForPidsToExit(dying, isPidAlive);
          logger.debug(`[DAEMON RUN] resume ${happySessionId}: waited for hibernating wrapper(s) ${dying.join(', ')} → ${exited ? 'exited' : 'still alive after timeout'}`);
          if (!exited) return { type: 'error', errorMessage: `Session ${happySessionId} is still going to sleep; try again in a few seconds.` };
          for (const pid of dying) if (pidToTrackedSession.has(pid)) onChildExited(pid);
        }
        for (const [pid, live] of pidToTrackedSession.entries()) {
          if (live.happySessionId !== happySessionId) continue;
          if (isPidAlive(pid)) {
            logger.debug(`[DAEMON RUN] resume ${happySessionId}: process ${pid} already alive — idempotent success`);
            return { type: 'success', sessionId: happySessionId };
          }
          // An externally started session that died never fires onChildExited;
          // finalize it now so the entry moves to the resumable set.
          onChildExited(pid);
        }
        const tracked = findTrackedSessionById(happySessionId);
        if (!tracked) {
          return { type: 'error', errorMessage: `resume-precheck:not-tracked: Session ${happySessionId} is not tracked by this daemon. It may have been started before the daemon, more than 14 days ago, or on another machine.` };
        }
        // B-272: a wrapper this daemon never tracked (spawned by a previous
        // daemon, record's hostPid stale) is still the live writer for this
        // session — adopt it instead of spawning a second one next to it.
        const orphans = findSessionWrapperPids(tracked.happySessionMetadataFromLocalWebhook, await findAllHappyProcesses(), { excludePid: process.pid, lockPid: readSessionLock(happySessionId)?.pid })
          .filter((pid) => isPidAlive(pid) && !pidToTrackedSession.has(pid));
        if (orphans.length > 0) {
          for (const pid of orphans) {
            pidToTrackedSession.set(pid, { ...tracked, pid, startedBy: 'adopted untracked wrapper' });
          }
          logger.debug(`[DAEMON RUN] resume ${happySessionId}: adopted untracked live wrapper(s) ${orphans.join(', ')} — idempotent success`);
          return { type: 'success', sessionId: happySessionId };
        }
        if (!tracked.happySessionMetadataFromLocalWebhook) {
          return { type: 'error', errorMessage: `resume-precheck:no-metadata: Session ${happySessionId} has no metadata. Cannot resume.` };
        }
        if (!tracked.encryption) {
          return { type: 'error', errorMessage: `resume-precheck:no-encryption: Session ${happySessionId} has no stored encryption data. It was likely started before this feature was available. Restart the daemon and start a new session to enable resume.` };
        }

        // The server copy is authoritative (see relaunchMetadata.ts).
        const encryption = tracked.encryption;
        const relaunch = await resolveRelaunchMetadata(tracked.happySessionMetadataFromLocalWebhook,
          () => fetchServerSessionMetadata(happySessionId, encryption.encryptionKey, encryption.encryptionVariant));
        const metadata = relaunch.metadata;
        if (metadata.variant === 'assistant' && metadata.flavor && metadata.flavor !== 'claude') {
          // Only a matching, locally registered managed session may reclaim the account role.
          const local = tracked.happySessionMetadataFromLocalWebhook;
          const current = parseMainAgentPointer((await mainAgentKv.get(MAIN_AGENT_KV_KEY))?.value);
          if (local?.mainAgentEngine !== metadata.flavor || !isMainAgentEngine(metadata.flavor)
            || metadata.path !== assistantHome() || current?.machineId !== machineId || current.sessionId !== happySessionId) {
            return { type: 'error', errorMessage: 'main_agent_pointer_changed', notStarted: true };
          }
          metadata.mainAgentEngine = metadata.flavor;
        }
        tracked.happySessionMetadataFromLocalWebhook = metadata;
        logger.debug(`[DAEMON RUN] Session ${happySessionId} relaunch metadata from ${relaunch.source}`);

        const precheck = resumePrecheck(metadata, {
          cwdExists: (p) => existsSync(p),
          // B-478: also looks in every other Claude config dir the user's shell
          // or settings point at, not just the one the daemon was started with.
          conversationExists: (cwd, claudeSessionId) => locateClaudeConversation(cwd, claudeSessionId) !== null,
        });
        // A missing transcript is NOT a dead end: the conversation history lives
        // on the server and stays visible. Rather than strand the user on
        // "conversation-missing" (unrestorable forever), fall back to a fresh
        // agent conversation in the same directory — the session becomes usable
        // again. B-680: same for a session that never ran a turn (no backend id
        // yet) — there is nothing to reopen, so start its first conversation.
        // A bad cwd or an unsupported flavor is still fatal.
        let freshConversation = false;
        if (!precheck.ok) {
          if (metadata.variant !== 'assistant' && resumeStartsFreshConversation(precheck.reason)) {
            logger.debug(`[DAEMON RUN] resume: ${precheck.reason} for ${happySessionId} (${precheck.detail}); starting a fresh conversation in ${metadata.path}`);
            freshConversation = true;
          } else {
            return { type: 'error', errorMessage: `resume-precheck:${precheck.reason}: ${precheck.detail}` };
          }
        }

        const launch = buildResumeLaunch(
          { id: happySessionId, active: true, metadata },
          { startedBy: 'daemon', claudeStartingMode: 'remote', freshConversation },
        );

        // B-978: pi keeps its `provider/id` and, with no model sent, the model it ran.
        const model = relaunchModel(options?.model, metadata, sanitizeResumeModel);
        if (model) launch.args.push('--model', model);
        else if (options?.model !== undefined) logger.debug(`[DAEMON RUN] resume: ignoring invalid model ${JSON.stringify(options.model)}`);
        // B-696: a daemon-initiated wake has no client to supply the mode —
        // keep the one the last wrapper published (an explicit one still wins).
        const requestedMode = options?.permissionMode
          ?? (options?.keepPublishedPermissionMode ? publishedRelaunchPermissionMode(metadata, tracked.requestedPermissionMode) : undefined);
        const permissionMode = sanitizeSpawnPermissionMode(requestedMode);
        if (permissionMode) launch.args.push('--permission-mode', permissionMode);
        else if (requestedMode !== undefined) logger.debug(`[DAEMON RUN] resume: ignoring invalid permission mode ${JSON.stringify(requestedMode)}`);

        // B-730: a team member/lead relaunches inside its team (scope env + file).
        const teamEnv = await teamRelaunchEnvFor(happySessionId, metadata);
        // B-958: the agent CLI dir (nvm/fnm/… or login shell) rides relaunches too.
        const agentPathEnv = await relaunchAgentPathEnv(launch.args[0], apiMachineRef ? () => apiMachineRef!.recheckCliAvailability() : undefined);
        const result = await spawnTrackedHappyProcess({
          args: launch.args,
          cwd: launch.cwd,
          ...(teamEnv.VH_TEAM_SCOPE_FILE ? { spawnedBy: 'teams' } : {}),
          env: {
            ...process.env,
            // B-297: the credentialStore=file shim must ride every spawn path,
            // not just fresh sessions — a resumed/restarted wrapper that silently
            // fell back to `auto` reads a different credential store than the
            // fresh one next to it (B-276 D8).
            ...(claudeAuthServiceRef?.claudeProcessEnvOverrides() ?? {}),
            // B-478: if the transcript lives in a Claude/Codex home other than
            // the resolved one, this spawn is pointed there.
            ...(freshConversation ? {} : agentHomeSpawnEnv({ workingDirectory: launch.cwd, claudeSessionId: metadata.claudeSessionId, codexThreadId: metadata.codexThreadId })),
            ...agentPathEnv,
            HAPPY_RECONNECT_SESSION_ID: happySessionId,
            HAPPY_RECONNECT_ENCRYPTION_KEY: encodeBase64(tracked.encryption.encryptionKey),
            HAPPY_RECONNECT_ENCRYPTION_VARIANT: tracked.encryption.encryptionVariant,
            HAPPY_RECONNECT_SEQ: String(tracked.encryption.seq),
            HAPPY_RECONNECT_METADATA_VERSION: String(tracked.encryption.metadataVersion),
            HAPPY_RECONNECT_AGENT_STATE_VERSION: String(tracked.encryption.agentStateVersion),
            ...teamEnv,
            // B-874c: an issue run's binding rides every relaunch (digest, MCP context).
            ...issueRelaunchEnv(metadata),
            // B-1046: OrgRoom security & room bindings must ride resume as well as restart.
            ...(tracked.orgEnv ?? {}),
            ...(!tracked.orgEnv && !teamEnv.VH_TEAM_SCOPE_FILE ? mainAgentEnvironment(metadata, assistantHome()) : {}),
          },
        });
        if (result.type === 'success') {
          // Refresh the on-disk restore record: `savedAt` (14-day retention now
          // measured from the last time we saw the session alive) and the
          // server-side metadata (claudeSessionId etc.) on top of the NEW
          // wrapper's identity + versions (B-272).
          persistRestoreRecord(happySessionId, tracked, metadata);
        }
        return result;
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : (error && typeof error === 'object' ? JSON.stringify(error) : String(error));
        logger.debug(`[DAEMON RUN] Failed to resume session: ${errorMessage}`, error instanceof Error ? error.stack : undefined);
        return {
          type: 'error',
          errorMessage: `Failed to resume session: ${errorMessage}`,
        };
      }
    };

    // ── B-264 session restart ────────────────────────────────────────────────
    // Restart differs from resume: resume treats a LIVE wrapper as healthy and
    // returns idempotent success (resumeSessionImpl's live-check) — but a
    // B-266 corpse is a live-but-broken wrapper whose SDK query keeps failing.
    // Restart therefore STOPS the live wrapper first, waits for its exit, then
    // relaunches on the current CLI code. It reuses the same per-session gate as
    // resume (so restart/resume/concurrent-restart never double-spawn) and is
    // bounded by a per-daemon-lifetime circuit breaker.
    // B-850a: account switches count separately; B-962c: so do exit-team-mode/restore (restartBreaker.ts).
    const restartCounts: Record<RestartBudget, Map<string, number>> = { manual: new Map(), account: new Map(), 'team-mode': new Map() };
    // B-852: `auto` = the daemon's own idle restart after an upgrade. It has its
    // own attempt limit (autoRestartPolicy) and must not use up the user's
    // manual-restart breaker; the respawned wrapper posts the "updated" line.
    // B-911: `effort` = the effort an old wrapper (no recorded intent) was running; `requested` = the agent asked
    // (`request_idle_restart`: the new wrapper says so); `queued` = a queued idle restart (own limits, not the breaker).
    type RestartSessionOptions = { model?: string; permissionMode?: string; keepPublishedPermissionMode?: boolean; auto?: { kind: StaleKind; target: string }; account?: true; teamMode?: true; ifIdle?: true; effort?: string; requested?: true; queued?: true };
    // B-852: sessions whose wrapper exit is an automatic restart, not an exit
    // worth telling a team lead about.
    const autoRestartExits = new Set<string>();

    // Promise-returning stop: kill the live wrapper for a session and resolve
    // when it has actually exited (terminateProcess settles after SIGTERM→2s→
    // SIGKILL), or immediately when there is no live process. A safety timeout
    // guards a wedged SIGKILL so a restart can never hang forever.
    const stopSessionAndWait = async (happySessionId: string, timeoutMs = 8_000): Promise<boolean> => {
      const targets = new Set<number>();
      for (const [pid, s] of pidToTrackedSession.entries()) {
        if (s.happySessionId === happySessionId && isPidAlive(pid)) targets.add(pid);
      }
      // B-272: also wrappers this daemon never tracked (spawned by a previous
      // daemon and not re-adopted because the record's hostPid was stale).
      // Leaving one alive here IS the double-spawn: the relaunch would be its
      // second writer.
      const known = findTrackedSessionById(happySessionId)?.happySessionMetadataFromLocalWebhook;
      for (const pid of findSessionWrapperPids(known, await findAllHappyProcesses(), { excludePid: process.pid, lockPid: readSessionLock(happySessionId)?.pid })) {
        if (isPidAlive(pid)) targets.add(pid);
      }
      if (targets.size === 0) return true;
      const results = await Promise.all([...targets].map(async pid => {
        requestedWrapperStops.add(pid);
        const stopped = await waitForTreeStop(done => terminateProcessTree(pid, done, wrapperStopDeps), timeoutMs);
        if (!stopped) {
          requestedWrapperStops.delete(pid);
          return false;
        }
        const tracked = pidToTrackedSession.get(pid);
        if (tracked?.happySessionId === happySessionId) {
          if (tracked.encryption) sessionIdToFinishedSession.set(happySessionId, tracked);
          pidToTrackedSession.delete(pid);
        }
        return true;
      }));
      return results.every(Boolean);
    };

    // B-877: 「退出团队模式」 (daemon/teams/exitTeamMode.ts). The team is archived without stopping
    // this lead; a Teams-spawned wrapper then restarts in place (history kept) without its team env.
    const exitTeamModeForSession = async (happySessionId: string) => {
      const metadata = findTrackedSessionById(happySessionId)?.happySessionMetadataFromLocalWebhook ?? readPersistedSessions()[happySessionId]?.metadata;
      const http = axios.create({ baseURL: configuration.serverUrl, timeout: 20_000, headers: { Authorization: `Bearer ${credentials.token}` } });
      const result = await exitTeamMode({ home: configuration.happyHomeDir, sessionId: happySessionId, metadata, http });
      const live = [...pidToTrackedSession.values()].some((s) => s.happySessionId === happySessionId && isPidAlive(s.pid));
      if (!result.managed || !live || result.leadStopped || result.alreadyExited) return { ...result, restarted: false };
      const restart = await restartSession(happySessionId, { keepPublishedPermissionMode: true, teamMode: true });
      if (restart.type !== 'success') throw new Error(`Team archived, but the session did not restart: ${restart.type === 'error' ? restart.errorMessage : restart.type}`);
      return { ...result, restarted: true };
    };

    const restartSession = async (happySessionId: string, options?: RestartSessionOptions): Promise<SpawnSessionResult> => {
      let gate = resumeGates.get(happySessionId);
      if (!gate) {
        gate = createSpawnGate<SpawnSessionResult>();
        resumeGates.set(happySessionId, gate);
      }
      await refreshAgentHomes(); // B-478
      try {
        // `replace` (not `join`): a restart must actually run and must serialize
        // AFTER any in-flight resume for the same session rather than dedupe
        // into it — otherwise a "Restart" click could no-op onto a resume.
        return await gate.replace(() => restartSessionImpl(happySessionId, options));
      } finally {
        if (!gate.inFlight()) resumeGates.delete(happySessionId);
      }
    };

    const restartSessionImpl = async (happySessionId: string, options?: RestartSessionOptions): Promise<SpawnSessionResult> => {
      try {
        // B-894: the Web's batch restart of idle old sessions — never stop one that is busy now.
        if (options?.ifIdle) {
          const busy = restartIdleRefusal({
            turnActive: turnActivity.activeSessions().includes(happySessionId),
            backgroundTasks: backgroundTasks.count(happySessionId),
          });
          if (busy) {
            logger.debug(`[DAEMON RUN] restart-session ${happySessionId} refused (ifIdle): ${busy}`);
            return { type: 'error', errorMessage: `busy:${busy}` };
          }
        }
        const { budget, max } = restartBudget(options);
        const counts = restartCounts[budget];
        const prior = counts.get(happySessionId) ?? 0;
        const decision = options?.auto || options?.queued ? { allowed: true as const } : decideRestart(prior, max);
        if (!decision.allowed) {
          return { type: 'error', errorMessage: `restart:${decision.reason}` };
        }

        // Stop the live (broken) wrapper and wait for it to exit; finalization
        // moves the tracked entry into the resumable set with its encryption.
        if (!await stopSessionAndWait(happySessionId)) {
          return { type: 'error', errorMessage: 'busy:previous session process still stopping' };
        }

        const tracked = findTrackedSessionById(happySessionId);
        if (!tracked) {
          return { type: 'error', errorMessage: `restart-precheck:not-tracked: Session ${happySessionId} is not tracked by this daemon.` };
        }
        if (!tracked.happySessionMetadataFromLocalWebhook) {
          return { type: 'error', errorMessage: `restart-precheck:no-metadata: Session ${happySessionId} has no metadata. Cannot restart.` };
        }
        if (!tracked.encryption) {
          return { type: 'error', errorMessage: `restart-precheck:no-encryption: Session ${happySessionId} has no stored encryption data. Restart the daemon and start a new session.` };
        }

        // The server copy is authoritative (see relaunchMetadata.ts).
        const encryption = tracked.encryption;
        const relaunch = await resolveRelaunchMetadata(tracked.happySessionMetadataFromLocalWebhook,
          () => fetchServerSessionMetadata(happySessionId, encryption.encryptionKey, encryption.encryptionVariant));
        const metadata = relaunch.metadata;
        if (metadata.variant === 'assistant' && metadata.flavor && metadata.flavor !== 'claude') {
          // Only a matching, locally registered managed session may reclaim the account role.
          const local = tracked.happySessionMetadataFromLocalWebhook;
          const current = parseMainAgentPointer((await mainAgentKv.get(MAIN_AGENT_KV_KEY))?.value);
          if (local?.mainAgentEngine !== metadata.flavor || !isMainAgentEngine(metadata.flavor)
            || metadata.path !== assistantHome() || current?.machineId !== machineId || current.sessionId !== happySessionId) {
            return { type: 'error', errorMessage: 'main_agent_pointer_changed', notStarted: true };
          }
          metadata.mainAgentEngine = metadata.flavor;
        }
        tracked.happySessionMetadataFromLocalWebhook = metadata;
        logger.debug(`[DAEMON RUN] Session ${happySessionId} relaunch metadata from ${relaunch.source}`);

        // Build the relaunch. Guarded: --resume only when the agent conversation
        // is genuinely resumable (id present + transcript on disk). A B-266
        // corpse (claude session that died at 0s, never got a claudeSessionId)
        // falls through to a FRESH reconnect that reuses the same session row
        // via HAPPY_RECONNECT — no --resume, which would crash on a missing
        // transcript. Mirrors the assistant re-attach path.
        const precheck = resumePrecheck(metadata, {
          cwdExists: (p) => existsSync(p),
          // B-478: also looks in every other Claude config dir the user's shell
          // or settings point at, not just the one the daemon was started with.
          conversationExists: (cwd, claudeSessionId) => locateClaudeConversation(cwd, claudeSessionId) !== null,
        });
        let args: string[];
        let cwd: string;
        if (precheck.ok) {
          const launch = buildResumeLaunch(
            { id: happySessionId, active: true, metadata },
            { startedBy: 'daemon', claudeStartingMode: 'remote' },
          );
          args = launch.args;
          cwd = launch.cwd;
        } else if ((metadata.flavor ?? 'claude') === 'claude' && typeof metadata.path === 'string' && metadata.path.length > 0) {
          cwd = metadata.path;
          if (!existsSync(cwd)) {
            return { type: 'error', errorMessage: `restart-precheck:cwd-missing: ${cwd}` };
          }
          // Fresh reconnect for a corpse: no --resume.
          args = ['claude', '--happy-starting-mode', 'remote', '--started-by', 'daemon'];
        } else {
          // Codex without a thread id, or any other non-relaunchable shape.
          return { type: 'error', errorMessage: `restart-precheck:${precheck.ok ? 'unknown' : precheck.reason}: ${precheck.ok ? '' : precheck.detail}` };
        }

        // B-978: see resumeSessionImpl — keep pi's `provider/id` model on a restart.
        const model = relaunchModel(options?.model, metadata, sanitizeResumeModel);
        if (model) args.push('--model', model);
        // B-794: a local restart (`very-happy session provider`) keeps the
        // mode the last wrapper published, like the B-707 resume path.
        const permissionMode = sanitizeSpawnPermissionMode(options?.permissionMode
          ?? (options?.keepPublishedPermissionMode ? publishedRelaunchPermissionMode(metadata, tracked.requestedPermissionMode) : undefined));
        if (permissionMode) args.push('--permission-mode', permissionMode);

        // Count the attempt now that we are actually spawning (a pre-flight
        // rejection above never burns a slot).
        if (!options?.auto && !options?.queued) counts.set(happySessionId, recordRestartAttempt(prior));

        // B-730: see resumeSessionImpl.
        const teamEnv = await teamRelaunchEnvFor(happySessionId, metadata);
        // B-958: see resumeSessionImpl.
        const agentPathEnv = await relaunchAgentPathEnv(args[0], apiMachineRef ? () => apiMachineRef!.recheckCliAvailability() : undefined);
        const result = await spawnTrackedHappyProcess({
          args,
          cwd,
          ...(teamEnv.VH_TEAM_SCOPE_FILE ? { spawnedBy: 'teams' } : {}),
          env: {
            ...process.env,
            // B-297: the credentialStore=file shim must ride every spawn path,
            // not just fresh sessions — a resumed/restarted wrapper that silently
            // fell back to `auto` reads a different credential store than the
            // fresh one next to it (B-276 D8).
            ...(claudeAuthServiceRef?.claudeProcessEnvOverrides() ?? {}),
            // B-478: see resumeSession.
            ...(precheck.ok ? agentHomeSpawnEnv({ workingDirectory: cwd, claudeSessionId: metadata.claudeSessionId, codexThreadId: metadata.codexThreadId }) : {}),
            ...agentPathEnv,
            HAPPY_RECONNECT_SESSION_ID: happySessionId,
            HAPPY_RECONNECT_ENCRYPTION_KEY: encodeBase64(tracked.encryption.encryptionKey),
            HAPPY_RECONNECT_ENCRYPTION_VARIANT: tracked.encryption.encryptionVariant,
            HAPPY_RECONNECT_SEQ: String(tracked.encryption.seq),
            HAPPY_RECONNECT_METADATA_VERSION: String(tracked.encryption.metadataVersion),
            HAPPY_RECONNECT_AGENT_STATE_VERSION: String(tracked.encryption.agentStateVersion),
            ...teamEnv,
            // B-1044: preserve VH_ORG_* room binding env across auto-restarts so org_room_* MCP tools stay active.
            ...(tracked.orgEnv ?? {}),
            ...(!tracked.orgEnv && !teamEnv.VH_TEAM_SCOPE_FILE ? mainAgentEnvironment(metadata, assistantHome()) : {}),
            // B-874c: see resumeSessionImpl.
            ...issueRelaunchEnv(metadata),
            ...(options?.auto ? { [AUTO_RESTARTED_ENV]: encodeAutoRestarted(options.auto.kind, options.auto.target) } : {}),
            // B-911: see RestartSessionOptions.
            ...(options?.effort ? { [RESTART_EFFORT_ENV]: options.effort } : {}),
            ...(options?.requested ? { [RESTARTED_ON_REQUEST_ENV]: packageJson.version } : {}),
          },
        });
        if (result.type === 'success') {
          persistRestoreRecord(happySessionId, tracked, metadata);
        }
        return result;
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        logger.debug(`[DAEMON RUN] Failed to restart session: ${errorMessage}`, error instanceof Error ? error.stack : undefined);
        return { type: 'error', errorMessage: `Failed to restart session: ${errorMessage}` };
      }
    };

    // B-942: wrapper PIDs this daemon asked to stop — their open turn ends as cancelled, not failed.
    const requestedWrapperStops = new Set<number>();

    // Stop a session by sessionId or PID fallback
    const stopSession = (sessionId: string): boolean => {
      logger.debug(`[DAEMON RUN] Attempting to stop session ${sessionId}`);

      // Try to find by sessionId first
      for (const [pid, session] of pidToTrackedSession.entries()) {
        if (session.happySessionId === sessionId ||
          (sessionId.startsWith('PID-') && pid === parseInt(sessionId.replace('PID-', '')))) {

          // B-634 ①: the wrapper's tree too (Claude Code, MCP servers, tool commands).
          requestedWrapperStops.add(pid);
          const requested = terminateProcessTree(pid, (stopped) => {
            if (!stopped) {
              logger.debug(`[DAEMON RUN] Session ${sessionId} survived SIGTERM and SIGKILL attempts`);
              return;
            }
            const tracked = pidToTrackedSession.get(pid);
            if (!tracked) return; // child exit handler already finalized it
            if (tracked.happySessionId && tracked.encryption) {
              sessionIdToFinishedSession.set(tracked.happySessionId, tracked);
            }
            pidToTrackedSession.delete(pid);
            logger.debug(`[DAEMON RUN] Verified session ${sessionId} stopped and removed it from tracking`);
          }, wrapperStopDeps);
          if (requested) {
            logger.debug(`[DAEMON RUN] Requested verified termination for session ${sessionId} (PID ${pid})`);
          } else {
            logger.debug(`[DAEMON RUN] Failed to signal session ${sessionId} (PID ${pid})`);
          }
          return requested;
        }
      }

      logger.debug(`[DAEMON RUN] Session ${sessionId} not found`);
      return false;
    };

    // Handle child process exit — preserve session data for resume
    const onChildExited = (pid: number, exit?: { code: number | null; signal: NodeJS.Signals | null }) => {
      const session = pidToTrackedSession.get(pid);
      const stopRequested = requestedWrapperStops.delete(pid);
      // B-942: a wrapper gone mid-turn never writes the turn-end it owed, and one that was killed never
      // deactivated its server row (`send` would deliver to nobody for 10 minutes). Settle both for it
      // (sessions/danglingTurn.ts). A hibernating wrapper is idle by definition. Best effort.
      if (session?.happySessionId && !daemonHibernation.pendingExit(session.happySessionId)) {
        const sessionId = session.happySessionId;
        const runsAgain = autoRestartExits.has(sessionId)
          || [...pidToTrackedSession.entries()].some(([otherPid, other]) => otherPid !== pid && other.happySessionId === sessionId);
        void settleExitedWrapper(
          { sessionId, pid, persisted: readPersistedSessions()[sessionId], exit, stopRequested, runsAgain, exitedAt: Date.now() },
          {
            closeTurn: (id, persisted, verdict, exitedAt) => closeDanglingTurn(id, persisted, verdict, undefined, exitedAt),
            deactivate: (id) => api.deactivateSession(id),
          },
        ).then(({ closedTurn, deactivated }) => {
          if (closedTurn) logger.debug(`[DAEMON RUN] Closed turn ${closedTurn} of ${sessionId}: its process (PID ${pid}) exited mid-turn`);
          if (deactivated !== null) logger.debug(`[DAEMON RUN] Session ${sessionId} marked offline after PID ${pid} exited abnormally: ${deactivated}`);
        }).catch((error) => logger.debug(`[DAEMON RUN] Could not settle ${sessionId} after PID ${pid} exited`, error));
      }
      // B-925: an abnormal exit is a wake event (sources.ts decides); before hibernation consumes its mark.
      if (session?.happySessionId && exit) {
        mainAgentProactive?.onSessionExit({
          sessionId: session.happySessionId, pid, code: exit.code, signal: exit.signal,
          title: resolveReportSessionTitle(session.happySessionMetadataFromLocalWebhook, session.happySessionId),
          requested: false, hibernated: daemonHibernation.pendingExit(session.happySessionId), autoRestart: autoRestartExits.has(session.happySessionId),
          isMainAgent: isAssistantTracked(session),
        });
      }
      // B-874: an auto-restart keeps the session (and its run) going; a hibernation is the run going idle.
      if (session?.happySessionId && !autoRestartExits.has(session.happySessionId) && issueWorker?.hasSession(session.happySessionId)) {
        issueWorker.report(session.happySessionId, daemonHibernation.pendingExit(session.happySessionId) ? 'idle' : issueExitEvent(exit));
      }
      if (session?.happySessionId && !autoRestartExits.has(session.happySessionId) && (session.spawnedBy === 'teams' || teamWorker?.hasSession(session.happySessionId))) teamWorker?.report(session.happySessionId, 'exited');
      if (session?.happySessionId && automationRunner?.hasSession(session.happySessionId)) automationRunner.report(session.happySessionId, 'exited');
      if (session?.happySessionId && orgRoomWorker?.hasSession(session.happySessionId)) orgRoomWorker.report(session.happySessionId, 'exited');
      if (session?.happySessionId) turnActivity.forget(session.happySessionId);
      if (session?.happySessionId) backgroundTasks.forget(session.happySessionId);
      if (session?.happySessionId) autoRestart?.forget(session.happySessionId);
      if (session?.happySessionId) idleRestart?.forget(session.happySessionId);
      if (session?.happySessionId) peerCoordinator.forget(session.happySessionId);
      // B-587: an exit we approved is a hibernation — keep the restore record 90 days.
      if (session?.happySessionId && daemonHibernation.consumeExit(session.happySessionId)) {
        const persisted = readPersistedSessions()[session.happySessionId];
        if (persisted) {
          const at = Date.now();
          persistSession(session.happySessionId, { ...persisted, savedAt: at, hibernatedAt: at });
        }
        logger.debug(`[DAEMON RUN] Session ${session.happySessionId} hibernated (PID ${pid} exited)`);
      }
      if (session?.happySessionId && session.encryption) {
        sessionIdToFinishedSession.set(session.happySessionId, session);
        logger.debug(`[DAEMON RUN] Process PID ${pid} exited, preserved session ${session.happySessionId} for resume`);
      } else {
        logger.debug(`[DAEMON RUN] Removing exited process PID ${pid} from tracking`);
      }
      pidToTrackedSession.delete(pid);
    };

    // ── B-069: 主动汇报 sink ────────────────────────────────────────────────
    // A session the assistant dispatched reports its stable state transitions
    // here (via /session-event, emitted from the session process's turn-end /
    // permission chain — the chat-session counterpart of the B-012 terminal
    // tracker). When it completed or needs input and a live assistant session
    // exists on this machine, forward a [系统通报] user message into the
    // assistant so it verifies with session_read and reports aloud. All gates
    // (origin tag / self-report / live target / 5min per-session cooldown) are
    // pure in assistantReport.ts; failures only ever debug-log.
    const assistantReportLastSentAt = new Map<string, number>();
    const isPidAlive = (pid: number): boolean => isProcessAlive(pid);
    // B-882: the spawn origin a wrapper echoes on its state events. A daemon
    // restart drops tracked.spawnedBy (not persisted), and an old wrapper with
    // an origin never checks in — this lets auto-restart call it manual at once.
    const echoedSpawnedBy = new Map<string, string>();
    const onSessionStateEvent = (sessionId: string, event: AssistantReportEvent, spawnedByFromSession?: string): void => {
      if (spawnedByFromSession) echoedSpawnedBy.set(sessionId, spawnedByFromSession);
      if (event === 'needs_input') mainAgentProactive?.onNeedsInput(sessionId);
      // B-496: a run's session blocking on input is an attention signal for that run.
      if (automationRunner?.hasSession(sessionId)) automationRunner.report(sessionId, event === 'completed' ? 'idle' : 'blocked');
      if (orgRoomWorker?.hasSession(sessionId)) orgRoomWorker.report(sessionId, event === 'completed' ? 'idle' : 'blocked');
      if (spawnedByFromSession === 'teams' || teamWorker?.hasSession(sessionId) || [...pidToTrackedSession.values()].some(s => s.happySessionId === sessionId && s.spawnedBy === 'teams')) {
        teamWorker?.report(sessionId, event === 'completed' ? 'idle' : 'blocked');
        return; // Teams has its own recipient; never route to the legacy assistant singleton.
      }
      // B-925: on the main agent's machine its follow-up ledger reports dispatched work (one merged wake-up), not B-069.
      if (mainAgentProactive?.active()) return;
      void (async () => {
        try {
          let tracked: TrackedSession | undefined;
          for (const s of pidToTrackedSession.values()) {
            if (s.happySessionId === sessionId) {
              tracked = s;
              break;
            }
          }
          const liveAssistant = findLiveAssistant(pidToTrackedSession.values(), isPidAlive);
          const decision = decideAssistantReport({
            // The tracked tag is authoritative; the session's own echo covers
            // a daemon restart that lost the in-memory tracking.
            spawnedBy: tracked?.spawnedBy ?? spawnedByFromSession,
            isAssistantSession: tracked ? isAssistantTracked(tracked) : false,
            sessionId,
            assistantSessionId: liveAssistant?.happySessionId,
            lastReportAt: assistantReportLastSentAt.get(sessionId),
            now: Date.now(),
          });
          if (!decision.send) {
            logger.debug(`[DAEMON RUN] Assistant report skipped for ${sessionId} (${event}): ${decision.reason}`);
            return;
          }
          const persisted = readPersistedSessions();
          const assistantEntry = persisted[decision.assistantSessionId];
          if (!assistantEntry) {
            logger.debug(`[DAEMON RUN] Assistant report skipped for ${sessionId} (${event}): no session key for assistant ${decision.assistantSessionId}`);
            return;
          }
          const title = resolveReportSessionTitle(
            tracked?.happySessionMetadataFromLocalWebhook ?? persisted[sessionId]?.metadata,
            sessionId,
          );
          // Burn the cooldown slot before the network call so a slow send
          // can't let a burst through.
          assistantReportLastSentAt.set(sessionId, Date.now());
          await sendUserMessage(
            decision.assistantSessionId,
            assistantEntry,
            formatAssistantReportMessage(title, sessionId, event),
            'assistant-report',
          );
          logger.debug(`[DAEMON RUN] Assistant report sent: session ${sessionId} ${event} → assistant ${decision.assistantSessionId}`);
        } catch (error) {
          logger.debug(`[DAEMON RUN] Assistant report failed for ${sessionId} (${event}):`, error);
        }
      })();
    };

    // Start control server. The clipboard push needs the machine socket, which
    // is created further down — late-bind through a ref so /clipboard picked up
    // the client once it exists (requests before that get delivered: false).
    let apiMachineRef: ApiMachineClient | null = null;
    // B-852 (spec 2026-10-auto-restart-stale-wrappers): restart wrappers an
    // upgrade left on old code once their own idle check-in proves it safe.
    let latestAgentVersions: AgentVersions | null = null;
    const trackedFacts = (tracked: TrackedSession) => {
      const metadata = tracked.happySessionMetadataFromLocalWebhook as (Metadata & { tags?: string[] }) | undefined;
      return {
        live: isPidAlive(tracked.pid),
        wrapperVersion: metadata?.version ?? null,
        flavor: metadata?.flavor ?? 'claude',
        capabilities: metadata?.capabilities ?? null,
        spawnedBy: tracked.spawnedBy ?? (tracked.happySessionId ? echoedSpawnedBy.get(tracked.happySessionId) : undefined) ?? null,
        tags: metadata?.tags ?? null,
        variant: tracked.variant ?? (metadata as { variant?: string } | undefined)?.variant ?? null,
        // The wrapper's own word: tracked.startedBy turns into "persisted" /
        // "recovered" across the very daemon restart an upgrade does.
        startedBy: metadata?.startedBy ?? null,
      };
    };
    // B-856: while this daemon waits to be replaced, restarting onto its code
    // only means a second restart by the next daemon minutes later.
    const upgradePending = () => pendingUpgradeVersion({
      daemonVersion: packageJson.version,
      autoUpdate: cliUpdateStateRef?.autoUpdate,
      bundleReplaced: bundleReplacedSeen,
    });
    // B-911: the 「需要我决策」 card for a stale wrapper the daemon cannot restart by itself.
    const staleWrapperAttention = createAttentionClient({ token: async () => credentials.token });
    const staleWrapperNotices = createStaleWrapperNotices({
      client: () => staleWrapperAttention,
      log: (message) => logger.debug(`[DAEMON RUN] ${message}`),
    });
    const sessionDisplayName = (sessionId: string): string => {
      const metadata = findTrackedSessionById(sessionId)?.happySessionMetadataFromLocalWebhook;
      const title = metadata?.summary?.text?.trim();
      if (title) return title;
      if (typeof metadata?.path === 'string' && metadata.path) return basename(metadata.path) || metadata.path;
      return sessionId.slice(0, 8);
    };
    const autoRestartScheduler = createAutoRestart({
      enabled: () => autoRestartSetting,
      isProtected: (sessionId) => readPersistedSessions()[sessionId]?.noAutoUpdateOrArchive === true,
      quietMs: resolveQuietMs(),
      checkInGraceMs: resolveCheckInGraceMs(),
      daemonVersion: packageJson.version,
      installedAgentVersion: (flavor) => flavor === 'codex'
        ? latestAgentVersions?.agents.find((agent) => agent.id === 'codex')?.installed ?? null
        : null,
      // B-931: the binary a restarted wrapper will start (same PATH), asked right before restarting.
      probeInstalledAgentVersion: async (flavor) => {
        if (flavor !== 'codex') return null;
        const { version } = await probeAgentVersion('codex');
        const cached = latestAgentVersions?.agents.find((agent) => agent.id === 'codex')?.installed ?? null;
        if (version && version !== cached) void stopAgentVersionChecks.refresh();
        return version;
      },
      landings: autoRestartLandingStore(configuration.happyHomeDir),
      tracked: (sessionId, pid) => {
        const tracked = pidToTrackedSession.get(pid);
        if (!tracked || tracked.happySessionId !== sessionId) return null;
        return trackedFacts(tracked);
      },
      liveSessions: () => [...pidToTrackedSession.values()]
        .filter((tracked) => tracked.happySessionId && tracked.happySessionMetadataFromLocalWebhook && isPidAlive(tracked.pid))
        .map((tracked) => ({ sessionId: tracked.happySessionId!, ...trackedFacts(tracked) })),
      turnActive: (sessionId) => turnActivity.activeSessions().includes(sessionId),
      backgroundTasks: (sessionId) => backgroundTasks.count(sessionId),
      automationRunning: (sessionId) => automationRunner?.hasSession(sessionId) === true,
      // The local copy may predate the agent's conversation id (it is the spawn
      // webhook's); judge the server copy, exactly as restartSessionImpl will.
      resumable: async (sessionId) => {
        const tracked = findTrackedSessionById(sessionId);
        const local = tracked?.happySessionMetadataFromLocalWebhook;
        const encryption = tracked?.encryption;
        if (!local || !encryption) return false;
        const { metadata } = await resolveRelaunchMetadata(local,
          () => fetchServerSessionMetadata(sessionId, encryption.encryptionKey, encryption.encryptionVariant));
        return resumePrecheck(metadata, {
          cwdExists: (p) => existsSync(p),
          conversationExists: (cwd, claudeSessionId) => locateClaudeConversation(cwd, claudeSessionId) !== null,
        }).ok;
      },
      restart: async (sessionId, staleness) => {
        autoRestartExits.add(sessionId);
        try {
          const result = await restartSession(sessionId, { keepPublishedPermissionMode: true, auto: { kind: staleness.kind, target: staleness.target } });
          if (result.type !== 'success') return { ok: false, error: result.type === 'error' ? result.errorMessage : result.type };
          // The new wrapper must actually run the target code (never "success" onto the old one).
          const after = findTrackedSessionById(sessionId)?.happySessionMetadataFromLocalWebhook?.version;
          if (staleness.kind === 'cli' && after && (compareExactVersions(after, staleness.target) ?? 0) < 0) {
            return { ok: false, error: `still-behind: ${after}` };
          }
          return { ok: true };
        } finally {
          autoRestartExits.delete(sessionId);
        }
      },
      // Offline-failure retry guard: nobody restored, archived or resumed it meanwhile.
      serverSession: async (sessionId) => {
        const response = await axios.get(`${configuration.serverUrl}/v1/sessions/${encodeURIComponent(sessionId)}`, {
          headers: { Authorization: `Bearer ${credentials.token}` },
          timeout: 10_000,
        });
        const row = (response.data as { session?: { active?: unknown; archivedAt?: unknown } }).session;
        if (!row || typeof row.active !== 'boolean') return null;
        return { active: row.active, archived: row.archivedAt != null };
      },
      upgradePending,
      publish: (sessions) => { void apiMachineRef?.setAutoRestartSessions(sessions); },
      onStuck: (sessionId, status, session) => {
        void staleWrapperNotices.stuck(sessionId, { name: sessionDisplayName(sessionId), from: session.wrapperVersion ?? '?', target: status.target, reason: status.reason ?? 'no-report' });
      },
      onUnstuck: (sessionId) => {
        // A queued idle restart settles the card itself (its own stop also lands here).
        if (idleRestart?.status(sessionId)) return;
        const live = [...pidToTrackedSession.values()].some((s) => s.happySessionId === sessionId && isPidAlive(s.pid));
        const status = autoRestartScheduler.statuses()[sessionId];
        void staleWrapperNotices.settle(sessionId, live && !status ? 'done' : 'superseded',
          !live ? '会话已停止。' : status ? 'daemon 会在它空闲时自动重启。' : `已在 CLI ${packageJson.version} 上运行。`);
      },
      log: (message) => logger.debug(`[DAEMON RUN] ${message}`),
    });
    autoRestart = autoRestartScheduler;
    // B-911: 「空闲后重启」 queue — the owner's card button (`restart-session` + `whenIdle`) and the agent's
    // `request_idle_restart`. Persisted so a daemon handover keeps it.
    const idleRestartFile = join(configuration.happyHomeDir, 'idle-restarts.json');
    const idleRestartTiming = resolveIdleRestartTiming();
    // B-919: turn and background-task leases are only known from this moment on (≤60 s to the first renewal).
    const idleRestartWatchingSince = Date.now();
    const idleRestartFacts = (sessionId: string): IdleRestartSessionFacts | null => {
      for (const tracked of pidToTrackedSession.values()) {
        if (tracked.happySessionId !== sessionId || !tracked.happySessionMetadataFromLocalWebhook || !isPidAlive(tracked.pid)) continue;
        const facts = trackedFacts(tracked);
        return { live: facts.live, wrapperVersion: facts.wrapperVersion, flavor: facts.flavor, variant: facts.variant, startedBy: facts.startedBy };
      }
      return null;
    };
    idleRestart = createIdleRestart({
      ...idleRestartTiming,
      session: idleRestartFacts,
      turnActive: (sessionId) => turnActivity.activeSessions().includes(sessionId),
      backgroundTasks: (sessionId) => backgroundTasks.count(sessionId),
      automationRunning: (sessionId) => automationRunner?.hasSession(sessionId) === true,
      upgradePending,
      resumable: async (sessionId) => {
        const tracked = findTrackedSessionById(sessionId);
        const local = tracked?.happySessionMetadataFromLocalWebhook;
        const encryption = tracked?.encryption;
        if (!local || !encryption) return false;
        const { metadata } = await resolveRelaunchMetadata(local,
          () => fetchServerSessionMetadata(sessionId, encryption.encryptionKey, encryption.encryptionVariant));
        return resumePrecheck(metadata, {
          cwdExists: (p) => existsSync(p),
          conversationExists: (cwd, claudeSessionId) => locateClaudeConversation(cwd, claudeSessionId) !== null,
        }).ok;
      },
      restart: async (sessionId, entry) => {
        const tracked = [...pidToTrackedSession.values()].find((s) => s.happySessionId === sessionId && isPidAlive(s.pid));
        const facts = tracked ? trackedFacts(tracked) : null;
        // Fallbacks only: a wrapper that recorded a run intent restores it over these (runClaude).
        const intent = tracked && facts?.flavor === 'claude' ? await claudeChildRunIntent(tracked.pid) : {};
        const behind = !!facts?.wrapperVersion && (compareExactVersions(facts.wrapperVersion, packageJson.version) ?? 0) < 0;
        logger.debug(`[DAEMON RUN] [idle-restart] ${sessionId}: ${facts?.wrapperVersion ?? '?'} → ${packageJson.version}, kept model=${intent.model ?? '-'} effort=${intent.effort ?? '-'}`);
        autoRestartExits.add(sessionId);
        try {
          const result = await restartSession(sessionId, {
            keepPublishedPermissionMode: true,
            queued: true,
            ...(intent.model ? { model: intent.model } : {}),
            ...(intent.effort ? { effort: intent.effort } : {}),
            ...(entry.source === 'agent' ? { requested: true as const } : behind ? { auto: { kind: 'cli' as const, target: packageJson.version } } : {}),
          });
          return result.type === 'success' ? { ok: true } : { ok: false, error: result.type === 'error' ? result.errorMessage : result.type };
        } finally {
          autoRestartExits.delete(sessionId);
        }
      },
      load: () => {
        try {
          const raw = JSON.parse(readFileSync(idleRestartFile, 'utf8')) as IdleRestartPersisted;
          return raw?.version === 1 ? raw : null;
        } catch {
          return null;
        }
      },
      save: (state) => writeFileSync(idleRestartFile, JSON.stringify(state), { mode: 0o600 }),
      onQueued: (sessionId, entry) => { if (entry.source === 'owner') void staleWrapperNotices.queued(sessionId); },
      onSettled: (sessionId, _entry, outcome) => {
        // Re-classify now (the card's status would otherwise show the old wrapper until the next minute's sweep).
        // The card says why it closed first; the re-sweep then finds it closed (no second resolve).
        if (outcome.ok) void staleWrapperNotices.settle(sessionId, 'done', `已在空闲时重启到 CLI ${packageJson.version}，历史保留。`).finally(() => autoRestartScheduler.sweep());
        else void staleWrapperNotices.failed(sessionId, outcome.error);
      },
      log: (message) => logger.debug(`[DAEMON RUN] ${message}`),
    });
    idleRestart.start();
    const idleRestartRequestFromOwner = async (sessionId: string): Promise<SpawnSessionResult> => {
      const result = await idleRestart!.request({ sessionId, source: 'owner', target: autoRestartScheduler.statuses()[sessionId]?.target ?? null });
      return result.ok ? { type: 'success', sessionId, queued: true } : { type: 'error', errorMessage: `idle-restart:${result.code}` };
    };
    // B-919: the main agent's `session_restart` (the owner asked it to restart a session on this machine).
    // idle = the owner's 「本轮结束后重启」 queue; now = only a session that passes the same guards and is idle
    // right now (B-894 `ifIdle`) — a busy one, the owner's own terminal or an assistant is never killed.
    const requestOwnerRestart = (body: { sessionId: string; when: 'idle' | 'now' }) => ownerRestartRequest(body, {
      queue: (sessionId) => idleRestart!.request({ sessionId, source: 'owner', target: autoRestartScheduler.statuses()[sessionId]?.target ?? null }),
      facts: idleRestartFacts,
      queued: (sessionId) => !!idleRestart!.status(sessionId),
      activity: (sessionId) => ({
        turnActive: turnActivity.activeSessions().includes(sessionId),
        backgroundTasks: backgroundTasks.count(sessionId),
        automationRunning: automationRunner?.hasSession(sessionId) === true,
        upgradePending: upgradePending(),
        lastTurnEventAt: idleRestart!.lastTurnEventAt(sessionId),
      }),
      quietMs: idleRestartTiming.quietMs,
      now: Date.now,
      watchingSince: idleRestartWatchingSince,
      minObserveMs: IDLE_RESTART_MIN_OBSERVE_MS,
      restartIfIdle: async (sessionId) => {
        const result = await restartSession(sessionId, { keepPublishedPermissionMode: true, ifIdle: true });
        return result.type === 'success' ? { ok: true } : { ok: false, error: result.type === 'error' ? result.errorMessage : 'working directory needs to be created first' };
      },
      version: packageJson.version,
    });
    const autoRestartSweep = setInterval(() => autoRestartScheduler.sweep(), 60_000);
    autoRestartSweep.unref?.();
    // B-105: mirror manager is constructed after the API client below —
    // late-bind so /terminal-hook requests during startup are dropped safely.
    let mirrorManagerRef: MirrorManager | null = null;
    const controlToken = createDaemonControlToken();
    // B-974c: Web plugins — `/plugin/v1` on this port; server ops late-bind to the machine client.
    const pluginRuntime = new PluginRuntime({
      home: configuration.happyHomeDir,
      machineId: () => machineId,
      serverOp: (installId, op, payload, requestId) => apiMachineRef ? apiMachineRef.pluginOp(installId, op, payload, requestId) : Promise.resolve({ kind: 'offline' as const }),
      sessions: trackedPluginSessions({
        machineId,
        children: getCurrentChildren,
        isTurnActive: (sessionId) => turnActivity.activeSessions().includes(sessionId),
        // §5.7: read and decrypted here with this machine's session key; the server only audits.
        readLog: async (sessionId, limit, beforeSeq) => {
          const persisted = readPersistedSessions()[sessionId];
          if (!persisted) throw new Error('no local key for this session');
          return readSessionLog(sessionId, persisted, limit, beforeSeq);
        },
        // B-974h P3-10: the spawn-time snapshot has no title / update time; read the live ones.
        liveInfo: async (sessionId) => {
          const persisted = readPersistedSessions()[sessionId];
          return persisted ? readSessionSummary(sessionId, persisted) : null;
        },
      }),
      probeServerSupport: () => fetchServerPluginSupport(configuration.serverUrl, credentials.token, configuration.currentCliVersion),
      // B-974h P3-9: per-install origin hosts for X-Forwarded-Host.
      fetchOriginHosts: () => new PluginServerClient(configuration.serverUrl, credentials.token, configuration.currentCliVersion, machineId).origins(),
    });
    const { port: controlPort, stop: stopControlServer } = await startDaemonControlServer({
      controlToken,
      getChildren: getCurrentChildren,
      stopSession,
      spawnSession,
      resumeSession, // B-501: `very-happy send --resume`
      restartSession, // B-794: `very-happy session provider`
      exitTeamMode: exitTeamModeForSession, // B-877: `very-happy teams exit`
      getAgentProfiles: () => accountServiceRef?.state() ?? null, // B-850a: `very-happy account list`
      setMachineSetting: async (key, value) => {
        logger.debug(`[DAEMON RUN] machine setting ${key} (very-happy settings)`);
        const setter = machineSettingSetters.get(key);
        if (setter) await setter(value);
        else await updateSettings((current) => ({ ...current, [key]: value }));
      },
      requestShutdown: () => requestShutdown('happy-cli'),
      onHappySessionWebhook,
      onSessionStateEvent,
      onClaudeAuthFailed: (sessionId: string) => claudeAuthServiceRef?.signalAuthFailed(sessionId),
      onSessionTurnEvent: (sessionId, event) => { turnActivity.apply(sessionId, event); mainAgentProactive?.onTurnEvent(sessionId, event); orgRoomWorker?.onTurnEvent(sessionId, event); },
      onSessionBackgroundTasks: (sessionId, tasks) => backgroundTasks.apply(sessionId, tasks),
      getBackgroundTasks: (sessionId) => backgroundTasks.report(sessionId),
      onSessionEdit: (edit) => { peerCoordinator.onEdit(edit); },
      // B-555: late-bound like the clipboard push — reports before the machine
      // client exists are dropped; the wrapper re-sends on the next change.
      onRateLimits: (report) => { apiMachineRef?.reportRateLimits(report); },
      // B-852: the same idle check-in also decides an automatic restart of a
      // stale wrapper; hibernation (exit) wins when both say yes.
      onHibernateCheck: async (body) => {
        const reply = await daemonHibernation.check(body);
        if (reply.hibernate) return reply;
        const auto = await autoRestartScheduler.onCheckIn(body);
        // Never let a wrapper sleep past the cap — with the switch off too, so
        // turning it back on (or the NEXT upgrade) gets it looked at within
        // minutes, not at its hibernation point hours away.
        return { ...reply, nextCheckMs: Math.min(reply.nextCheckMs ?? AUTO_RESTART_RECHECK_CAP_MS, AUTO_RESTART_RECHECK_CAP_MS, auto.nextCheckMs ?? Infinity) };
      },
      listPeers: () => peerCoordinator.list(),
      // B-505: `daemon list` shows which sessions have a turn in flight, so an
      // operator can check the WHOLE machine before a supervised restart.
      isTurnActive: (sessionId: string) => turnActivity.activeSessions().includes(sessionId),
      // B-856: the auto-restart classification, readable locally (it is encrypted on the server).
      getAutoRestartStatus: (sessionId: string) => autoRestartScheduler.statuses()[sessionId],
      // B-911: the agent's own 「空闲后重启」: only the wrapper this daemon tracks under that pid may ask.
      requestIdleRestart: async ({ sessionId, pid }) => {
        const tracked = pidToTrackedSession.get(pid);
        if (!tracked || tracked.happySessionId !== sessionId || !isPidAlive(pid)) return { ok: false, code: 'not-caller' };
        return idleRestart!.request({ sessionId, source: 'agent' });
      },
      getIdleRestartStatus: (sessionId: string) => idleRestart?.status(sessionId),
      requestOwnerRestart,
      getDaemonInfo: () => ({ version: packageJson.version, upgradePending: upgradePending(), autoRestartEnabled: autoRestartSetting }),
      pushClipboard: (text: string, terminalId?: string) => {
        if (!apiMachineRef) {
          return { delivered: false, truncated: false, totalBytes: 0, error: 'daemon is still starting up' };
        }
        return apiMachineRef.pushClipboard(text, terminalId);
      },
      pushFilePreview: (terminalId, path, mode, intent) => {
        if (!apiMachineRef) return { delivered: false, error: 'daemon is still starting up' };
        return apiMachineRef.pushFilePreview(terminalId, path, mode, intent);
      },
      onTerminalHook: (body: unknown) => {
        mirrorManagerRef?.handleHookPayload(body);
      },
      // B-547: before the machine client exists there is no terminal manager
      // to own the record — drop; the next hook (or the screen) catches up.
      onTerminalAgentHook: (body: unknown) => {
        apiMachineRef?.ingestTerminalAgentHook(body);
      },
      setTerminalTitle: (terminalId: string, title: string, ifAbsent: boolean) => {
        if (!apiMachineRef) return 'starting';
        return apiMachineRef.setTerminalTitle(terminalId, title, ifAbsent);
      },
      plugins: {
        handleApi: (req) => pluginRuntime.handleApi(req),
        reload: () => { pluginRuntime.reload(); void pluginRuntime.onConnected(); return pluginRuntime.describe(); },
        ping: async (pluginId) => {
          const entry = pluginRuntime.registry.get(pluginId);
          return entry ? pluginRuntime.events.ping(entry) : { status: null, error: 'unknown plugin' };
        },
      },
    });
    pluginRuntime.start(controlPort);

    // Write initial daemon state (no lock needed for state file)
    const daemonClaudeCredentials = resolveClaudeCredentialReadiness();
    // B-505/B-770: decides how the auto-update handover leaves this process.
    const launchdJob = process.platform === 'darwin' ? await probeLaunchdJob() : null;
    // B-965: a systemd claim from the env needs the unit's own word (active, MainPID = us or an ancestor).
    const systemdUnit = process.platform === 'linux' ? await probeSystemdUnitWithRetry() : null;
    const daemonSupervisor = detectDaemonSupervisor(process.env, process.platform, launchdJob, systemdUnit);
    if (daemonSupervisor === 'none' && (process.env.INVOCATION_ID || process.env.HAPPY_DAEMON_SUPERVISOR?.trim().toLowerCase() === 'systemd')) {
      logger.warn(`[DAEMON RUN] The environment says systemd, but this daemon is not its unit's main process (${systemdUnit ? `ActiveState=${systemdUnit.activeState} MainPID=${systemdUnit.mainPid}` : 'unit unreadable'}); running unsupervised`);
    }
    const lineage = daemonLineage(daemonSupervisor, process.env, process.platform, launchdJob);
    logger.debug(`[DAEMON RUN] Supervisor: ${daemonSupervisor} (lineage ${lineage}${launchdJob ? `, launchd job pid ${launchdJob.jobPid ?? '-'}` : ''})`);
    // B-817b: whether the handover may leave mid-turn (see wrappersSurviveHandover).
    const systemdKillMode = daemonSupervisor === 'systemd' ? await probeSystemdKillMode() : null;
    const handoverSparesWrappers = wrappersSurviveHandover({
      supervisor: daemonSupervisor, env: process.env, platform: process.platform, pid: process.pid, ppid: process.ppid,
      inContainer: existsSync('/.dockerenv') || existsSync('/run/.containerenv'), systemdKillMode,
    });
    logger.debug(`[DAEMON RUN] Handover spares wrappers: ${handoverSparesWrappers}${daemonSupervisor === 'systemd' ? ` (KillMode ${systemdKillMode ?? 'unknown'})` : ''}`);
    let fileState: DaemonLocallyPersistedState = {
      pid: process.pid,
      httpPort: controlPort,
      controlToken,
      startTime: new Date().toLocaleString(),
      startedWithCliVersion: packageJson.version,
      serverUrl: configuration.serverUrl,
      webappUrl: configuration.webappUrl,
      daemonLogPath: logger.logFilePath,
      claudeCredentialSource: daemonClaudeCredentials.source,
      supervisor: daemonSupervisor,
    };
    writeDaemonState(fileState);
    logger.debug('[DAEMON RUN] Daemon state written');

    // Capture the bundled CLI's mtime at startup so the heartbeat can detect
    // when npm replaces `dist/index.mjs` on disk (= the user ran `npm i -g happy`).
    // We previously compared disk `package.json.version` to our bundled version,
    // but that produced infinite restart loops (#1107) when the manifest version
    // diverged from the bundled version (e.g. `happy-coder@0.13.1` deprecation
    // stub bumped package.json without rebuilding dist). File mtime is a more
    // reliable signal: it only changes when the bundle is actually replaced.
    const bundlePath = join(projectPath(), 'dist', 'index.mjs');
    let initialBundleMtimeMs = 0;
    try {
      initialBundleMtimeMs = statSync(bundlePath).mtimeMs;
    } catch {
      // dist/index.mjs not present (e.g. dev mode via tsx) — skip upgrade detection.
      logger.debug(`[DAEMON RUN] Bundle at ${bundlePath} not found; self-restart on upgrade disabled`);
    }

    // Prepare initial daemon state
    const initialDaemonState: DaemonState = {
      status: 'offline',
      pid: process.pid,
      httpPort: controlPort,
      startedAt: Date.now()
    };

    // Create API client
    const api = await ApiClient.create(credentials);

    // Get or create machine
    const machine = await api.getOrCreateMachine({
      machineId,
      metadata: initialMachineMetadata,
      daemonState: initialDaemonState
    });
    logger.debug(`[DAEMON RUN] Machine registered: ${machine.id}`);

    // B-297: a machine id is a randomUUID stored in ~/.happy, so a second host can
    // only ever claim this row if ~/.happy was copied here. `getOrCreateMachine`
    // returns the row as the server already had it (it never overwrites metadata
    // for an existing machine), so what comes back is the OTHER machine's facts
    // whenever that happened. The daemon runs detached, so the log is the surface.
    const identityConflict = detectMachineIdentityConflict(machine.metadata, {
      host: initialMachineMetadata.host,
      platform: initialMachineMetadata.platform,
      homeDir: initialMachineMetadata.homeDir,
    });
    if (identityConflict) {
      logger.warn(`[DAEMON RUN] machine identity conflict (${identityConflict.confidence}): ${describeMachineIdentityConflict(identityConflict)}`);
    }

    // Create realtime machine session
    const apiMachine = await api.machineSyncClient(machine);
    apiMachineRef = apiMachine;

    // ── B-105: terminal mirror ──────────────────────────────────────────────
    // Hand-typed claude sessions inside vh web terminals get mirrored into
    // read-only shadow sessions hosted by THIS process. Hooks arrive on the
    // control server's /terminal-hook; terminal lifecycle (close, claude exit
    // observed on the pane) flows in from the web-terminal tracker.
    const mirrorManager = createMirrorManager({
      api,
      machineId,
      onBindingsChanged: () => apiMachine.requestTerminalListRefresh(),
      onEdit: (edit) => peerCoordinator.onEdit(edit),
      onSessionEnded: (sessionId) => peerCoordinator.forget(sessionId),
    });
    mirrorManagerRef = mirrorManager;
    peerCoordinator.setMirrorSource(() => mirrorManager.listActiveMirrors());
    apiMachine.setMirrorIntegration({
      resolveMirrorSessionId: (terminalId) => mirrorManager.resolveMirrorSessionId(terminalId),
      onTerminalClosed: (terminalId) => mirrorManager.onTerminalClosed(terminalId),
      onTerminalList: (terminals) => mirrorManager.observeTerminalList(terminals),
      onTerminalListTick: (terminals) => mirrorManager.reconcile(terminals),
      isMirrorInputAllowed: (terminalId) => mirrorManager.isMirrorInputAllowed(terminalId),
    });
    // Re-adopt mirrors for terminals that survived the daemon restart (tail
    // replay is idempotent via mirror localIds).
    mirrorManager.restore().catch((error) => {
      logger.debug('[DAEMON RUN] Mirror restore failed:', error);
    });

    // Set RPC handlers
    apiMachine.setRPCHandlers({
      spawnSession,
      resumeSession,
      // B-911 `whenIdle`: the stale-wrapper card's 「本轮结束后重启」 queues instead of restarting now.
      restartSession: (sessionId, options) => options?.whenIdle ? idleRestartRequestFromOwner(sessionId) : restartSession(sessionId, options),
      stopSession,
      listTrackedSessionIds: () => [...pidToTrackedSession.values()]
        .map((session) => session.happySessionId)
        .filter((sessionId): sessionId is string => typeof sessionId === 'string'),
      requestShutdown: () => requestShutdown('happy-app')
    });

    // B-506: answer `sessions.*` from the account's other machines with this
    // machine's keys (specs/2026-09-cross-machine-session-ops.md).
    apiMachine.setRemoteSessionOpsHandlers(createRemoteSessionOpsHandlers(machineId));
    apiMachine.setTeamExitHandler(exitTeamModeForSession);

    // B-276: daemon-context Claude auth preflight (spec 2026-09-claude-auth-preflight).
    const claudeAuthService = new ClaudeAuthService({
      happyHomeDir: configuration.happyHomeDir,
      happyLibDir: projectPath(),
      credentialSource: daemonClaudeCredentials.source,
      getCredentialStore: () => claudeCredentialStoreSetting,
      setCredentialStore: async (store) => {
        // B-920: under the settings lock, like every other writer of settings.json.
        await updateSettings((current) => ({ ...current, claudeCredentialStore: store }));
        claudeCredentialStoreSetting = store;
      },
      publish: (state) => apiMachine.setClaudeAuthState(state),
      lineage,
    });
    claudeAuthServiceRef = claudeAuthService;
    machineSettingSetters.set('claudeCredentialStore', async (value) => { await claudeAuthService.setStore(value as 'auto' | 'file'); });
    apiMachine.setClaudeAuthHandlers({
      probe: () => claudeAuthService.probe('rpc', true),
      repair: (action) => claudeAuthService.repair(action),
      setStore: (store) => claudeAuthService.setStore(store),
    });
    claudeAuthService.start();

    // B-688: read/write the harnesses' own model/provider config files
    // (specs/2026-10-custom-models.md). A Claude change re-runs the auth
    // preflight so daemonState.claudeAuth reflects the new credentials.
    apiMachine.setModelConfigService(new ModelConfigService({
      home: os.homedir(),
      env: process.env,
      happyHomeDir: configuration.happyHomeDir,
      isInstalled: commandOnPath,
      onChanged: (harness) => { if (harness === 'claude') void claudeAuthService.probe('model-config', true); },
    }));

    // B-587: the machine page's「空闲休眠」setting.
    const setAgentHibernation = async (requested: number) => {
      const value = requested <= 0 ? 0 : settingIdleMs(requested);
      await updateSettings((current) => ({ ...current, agentHibernationIdleMs: value }));
      agentHibernationSetting = value;
      daemonHibernation.invalidateBindings();
      return resolveIdleMs(agentHibernationSetting);
    };
    apiMachine.setAgentHibernationHandlers(resolveIdleMs(agentHibernationSetting), setAgentHibernation);
    machineSettingSetters.set('agentHibernationIdleMs', async (value) => { await setAgentHibernation(value as number); });
    // B-852: the machine page's「会话自动更新」switch.
    const setAutoRestart = async (enabled: boolean) => {
      await updateSettings((current) => ({ ...current, autoRestartSessions: enabled }));
      autoRestartSetting = enabled;
      autoRestartScheduler.sweep();
      return autoRestartSetting;
    };
    apiMachine.setAutoRestartHandlers(autoRestartSetting, setAutoRestart);
    machineSettingSetters.set('autoRestartSessions', async (value) => { await setAutoRestart(value as boolean); });
    setTimeout(() => autoRestartScheduler.sweep(), 5_000).unref?.();
    // B-894: the machine page's「自动更新 agent」switch; the updater is created with the harness installer below.
    let agentAutoUpdater: ReturnType<typeof createAgentAutoUpdater> | null = null;
    const setAgentAutoUpdate = async (enabled: boolean) => {
      await updateSettings((current) => ({ ...current, agentAutoUpdate: enabled }));
      agentAutoUpdateSetting = enabled;
      void agentAutoUpdater?.tick();
      return agentAutoUpdateSetting;
    };
    apiMachine.setAgentAutoUpdateHandlers(agentAutoUpdateSetting, setAgentAutoUpdate);
    machineSettingSetters.set('agentAutoUpdate', async (value) => { await setAgentAutoUpdate(value as boolean); });
    // B-1092: the machine page's「CLI 自动更新」switch; the update controller is created below.
    let updateControllerRef: ReturnType<typeof createUpdateController> | null = null;
    const setCliAutoUpdate = async (enabled: boolean) => {
      await updateSettings((current) => ({ ...current, cliAutoUpdate: enabled ? 'idle' : 'off' }));
      cliAutoUpdateSetting = enabled;
      void updateControllerRef?.tick();
      return cliAutoUpdateSetting;
    };
    apiMachine.setCliAutoUpdateHandlers(cliAutoUpdateSetting, setCliAutoUpdate);
    machineSettingSetters.set('cliAutoUpdate', async (value) => {
      const enabled = value !== 'off';
      await setCliAutoUpdate(enabled);
      await apiMachine.setCliAutoUpdateEnabled(enabled);
    });

    // B-850a: accounts. Registered before connect so the connect snapshot
    // carries `agentProfiles` (= the capability). A `very-happy account …`
    // edit in a terminal, or a token expiring, republishes via the watcher.
    const accountService = new AccountService({
      home: configuration.happyHomeDir,
      env: process.env,
      daemonPid: process.pid,
      spawnPty: (env) => spawnSetupTokenPty(os.homedir(), env),
      restartSession: async (sessionId) => {
        const result = await restartSession(sessionId, { keepPublishedPermissionMode: true, account: true });
        if (result.type === 'success') return { ok: true };
        const error = result.type === 'error' ? result.errorMessage : 'unexpected restart result';
        // stillRunning: the old wrapper is alive on the OLD credential → the bind rolls back.
        const stillRunning = [...pidToTrackedSession.values()].some((s) => s.happySessionId === sessionId && isPidAlive(s.pid));
        return { ok: false, notRunning: error.startsWith('restart-precheck:not-tracked'), stillRunning, error };
      },
      onChanged: () => { void apiMachine.publishAgentProfiles(); },
      // B-850b: a Codex account never binds to a Claude session and vice versa.
      sessionAgent: (sessionId) => {
        for (const tracked of pidToTrackedSession.values()) {
          if (tracked.happySessionId !== sessionId) continue;
          const flavor = tracked.happySessionMetadataFromLocalWebhook?.flavor ?? 'claude';
          return flavor === 'codex' ? 'codex' : flavor === 'claude' ? 'claude' : flavor;
        }
        return undefined;
      },
    });
    accountServiceRef = accountService;
    apiMachine.setAgentProfileService(accountService);
    const stopAccountWatch = watchAccountFiles(configuration.happyHomeDir, () => { void apiMachine.publishAgentProfiles(); });
    // B-981: the server's global model channels → read-only `global-<id>` accounts (start + every 5 min).
    const globalChannelSync = startGlobalChannelSync({
      home: configuration.happyHomeDir,
      serverUrl: configuration.serverUrl,
      token: () => credentials.token,
      onChanged: (result) => { accountService.globalChannelsChanged(result.removed).catch((error) => logger.debug(`[B-981] applying removed global channels failed: ${error instanceof Error ? error.message : String(error)}`)); },
      log: (message) => logger.debug(message),
    });

    // B-510: mirror the local `webPanels` declaration (settings.json) into
    // daemonState. Started before connect so the connect snapshot carries it.
    const webPanelsSync = startWebPanelsSync({
      statMtime: async () => (await fs.stat(configuration.settingsFile).catch(() => null))?.mtimeMs ?? null,
      readRaw: async () => (await readSettings()).webPanels,
      publish: (panels) => apiMachine.setWebPanels(panels),
      logProblems: (problems) => logger.warn(`[DAEMON RUN] settings.json webPanels: skipped ${problems.length} entr${problems.length === 1 ? 'y' : 'ies'}: ${problems.map((p) => `#${p.index}${p.id ? ` (${p.id})` : ''} ${p.reason}`).join('; ')}`),
    });

    // B-974c: plugin RPCs + install sync / queue replay on every connect.
    apiMachine.setPluginHandlers(pluginRpcHandlers(pluginRuntime), {
      onConnected: () => { void pluginRuntime.onConnected(); },
      onEventsDue: (installId) => { void pluginRuntime.onEventsDue(installId); },
      onInstallChanged: (installId) => { void pluginRuntime.onInstallChanged(installId); },
    });

    // Connect to server
    apiMachine.connect();

    // B-302: a `weak` conflict is a hostname that no longer matches, and at a
    // single start the innocent cause — the box was renamed — is
    // indistinguishable from the guilty one, because `getOrCreateMachine`
    // freezes the metadata written at first registration and never refreshes
    // it. Left alone, one rename warns on every start forever; mac-office did
    // exactly that the moment B-297 shipped.
    //
    // Claiming the row heals it: a rename mismatches once and is quiet after.
    // Two daemons genuinely sharing a machine id keep overwriting each other, so
    // the warning returns on every start of BOTH — that flapping is the real
    // signal, and a much better one than a single stale comparison.
    //
    // A `strong` conflict (platform or home dir differs) is not something a
    // rename explains and is never healed; the record stays as evidence.
    //
    // Deliberately not awaited: `updateMachineMetadata` retries with backoff
    // behind the socket, and daemon startup must not block on it.
    if (identityConflict?.confidence === 'weak') {
      void apiMachine.updateMachineMetadata((current) => ({
        ...(current ?? initialMachineMetadata),
        host: initialMachineMetadata.host,
      }))
        .then(() => logger.debug(`[DAEMON RUN] claimed the machine record for host ${initialMachineMetadata.host}`))
        .catch((error) => logger.debug('[DAEMON RUN] could not refresh the recorded host:', error));
    }

    // B-864/B-876b: once daemon.state.json names another pid, this daemon fetches, installs
    // and writes nothing more, and exits — whichever path (connect, wake, heartbeat…) notices first.
    const daemonOwnership = createDaemonOwnership({
      pid: process.pid,
      statePid: readDaemonStatePidSync,
      onSuperseded: (ownerPid) => {
        logger.debug(`[DAEMON RUN] Somehow a different daemon (pid ${ownerPid}) was started without killing us. We should kill ourselves.`);
        requestShutdown('exception', 'A different daemon was started without killing us. We should kill ourselves.');
      },
    });

    let lastUpdateLog = '';
    // B-719: created below (needs apiMachine); the CLI update waits while it writes the npm tree.
    let harnessInstaller: ReturnType<typeof createHarnessInstaller> | null = null;
    // B-719: the handover preflight runs the new bundle and then releases ownership;
    // a harness install must not start inside that window.
    let handoverInFlight = false;
    const updateController = createUpdateController({
      policy: () => fetchCliUpdateState(configuration.serverUrl, packageJson.version),
      enabled: async () => ((await readSettings()).cliAutoUpdate ?? 'idle') !== 'off',
      // B-466: "idle" = no agent turn in flight. Idle wrappers survive a
      // handover (they talk to the server themselves) and web terminals live
      // in tmux, so neither is a reason to hold an update. B-507: a session
      // whose turn ended but still has background tasks is busy too.
      idle: () => !turnActivity.hasActiveTurn() && !backgroundTasks.hasAny() && !harnessInstaller?.isRunning(),
      install: installCliSafely,
      // B-817: a machine that is never idle installs after the grace period
      // through the staged path, which never leaves the live tree incomplete.
      installWhileBusy: async (version) => {
        const report = await installCliStaged(version);
        logger.warn(`[DAEMON RUN] CLI update: staged install while busy -> ${JSON.stringify(report.outcome)} keptChunks=${report.keptChunks ?? 0}`);
        return report.outcome;
      },
      installFenced: () => !!harnessInstaller?.isRunning(),
      busyGraceMs: resolveBusyInstallGrace(process.env.HAPPY_CLI_UPDATE_BUSY_GRACE_MS),
      lastInstall: lastInstallStore(configuration.happyHomeDir),
      owned: daemonOwnership.owns,
      publish: (state) => {
        // B-876b: never write our state over the daemon that replaced us.
        if (!daemonOwnership.owns()) return;
        cliUpdateStateRef = state;
        fileState = { ...fileState, cliUpdate: state };
        writeDaemonState(fileState);
        apiMachine.setCliUpdateState(state);
        const logKey = JSON.stringify([state.autoUpdate?.state, state.autoUpdate?.version, state.autoUpdate?.detail]);
        if (logKey !== lastUpdateLog) {
          lastUpdateLog = logKey;
          logger.warn(`[DAEMON RUN] CLI update: ${state.autoUpdate?.state} target=${state.autoUpdate?.version ?? 'none'} detail=${state.autoUpdate?.detail ?? 'none'}`);
        } else { logger.debug('[DAEMON RUN] CLI update policy refreshed'); }
      },
    });
    apiMachine.setCliUpdateRetryHandler(updateController.retry);
    apiMachine.setCliUpdateRequestHandler(updateController.request);
    updateControllerRef = updateController;
    // B-635: the relay is retiring and told us where the account now lives.
    // serverMigration.ts rewrites settings + credentials; the heartbeat below
    // then hands over to a fresh `daemon start` the same way a CLI update does.
    let pendingRelayMove: { serverUrl: string } | null = null;
    let relayMoveInFlight: Promise<void> | null = null;
    apiMachine.setServerMigrateHandler((notice) => {
      if (relayMoveInFlight || pendingRelayMove) return;
      relayMoveInFlight = applyServerMigration(notice, {
        configuredServerUrl: configuration.serverUrl,
        env: process.env,
        clientId: `cli-daemon/${configuration.currentCliVersion}`,
        fetch,
        readCredentials,
        rewriteCredentials: rewriteCredentialsForRelay,
        updateSettings,
        log: (message) => logger.warn(message),
      }).then((outcome) => {
        if (outcome.action === 'moved') pendingRelayMove = { serverUrl: outcome.serverUrl };
      }).catch((error) => {
        logger.warn('[RELAY MOVE] Failed:', error);
      }).finally(() => { relayMoveInFlight = null; });
    });
    // B-876: reconnect / wake / stale policy re-read the policy at once (paced), not on the next hourly check.
    const policyRefresh = createPolicyRefreshTrigger({
      refresh: () => updateController.refresh(),
      log: (message, level) => level === 'warn' ? logger.warn(`[DAEMON RUN] ${message}`) : logger.debug(`[DAEMON RUN] ${message}`),
    });
    const refreshCliUpdate = () => updateController.refresh().then(policyRefresh.noteRefreshed).catch((error) => {
      logger.debug('[DAEMON RUN] CLI update policy check failed:', error);
    });
    apiMachine.setControlConnectedHandler(() => { policyRefresh.request('connect'); });
    policyRefresh.request('startup');
    const cliUpdateIntervalMs = resolveCliUpdateCheckInterval(process.env.HAPPY_CLI_UPDATE_CHECK_INTERVAL);
    if (process.env.HAPPY_CLI_UPDATE_CHECK_INTERVAL && cliUpdateIntervalMs === DEFAULT_CLI_UPDATE_CHECK_INTERVAL_MS
      && process.env.HAPPY_CLI_UPDATE_CHECK_INTERVAL.trim() !== String(DEFAULT_CLI_UPDATE_CHECK_INTERVAL_MS)) {
      logger.warn(`[DAEMON RUN] Ignoring invalid HAPPY_CLI_UPDATE_CHECK_INTERVAL; using ${DEFAULT_CLI_UPDATE_CHECK_INTERVAL_MS}ms`);
    }
    const cliUpdateInterval = setInterval(() => void refreshCliUpdate(), cliUpdateIntervalMs);
    // B-718: the relay announces a newly promoted CLI; re-read the policy within
    // minutes instead of waiting for the hourly check (which stays the fallback).
    const policyAnnouncements = createPolicyAnnouncementHandler({
      refresh: refreshCliUpdate,
      currentTarget: updateController.currentTarget,
    });
    apiMachine.setCliUpdatePolicyHandler((payload) => {
      const delay = policyAnnouncements.onAnnouncement(payload);
      if (delay !== null) logger.warn(`[DAEMON RUN] CLI update policy announced; re-checking in ${Math.round(delay / 1000)}s`);
    });
    // B-978: the pi model table the Web picker reads before any pi session
    // exists. Re-probed when pi's version, the resolved path or pi's config
    // files change, or the last table is 6h old; a failed probe keeps the last
    // table (an empty one would drop every model from the picker).
    const piModelRefresher = createPiModelRefresher({
      detect: (command) => detectPiModels(undefined, Date.now(), process.pid, command),
      publish: (table) => apiMachine.updateDaemonState(state => ({ ...state, status: state?.status ?? 'running', piModels: table })),
      key: () => ({
        version: latestAgentVersions?.agents.find((agent) => agent.id === 'pi')?.installed ?? null,
        config: piConfigFingerprint(),
        command: piListModelsCommand(),
      }),
      log: (message) => logger.debug(`[DAEMON RUN] ${message}`),
    });
    const piModelsInterval = setInterval(() => void piModelRefresher.refresh(), 5 * 60 * 1000);
    piModelsInterval.unref();
    const stopAgentVersionChecks = startAgentVersionChecks(
      snapshot => {
        latestAgentVersions = snapshot;
        void piModelRefresher.refresh();
        return apiMachine.updateDaemonState(state => ({ ...state, status: state?.status ?? 'running', agentVersions: snapshot }))
          .finally(() => { void agentAutoUpdater?.tick(); });
      },
      error => logger.debug('[DAEMON RUN] Agent version check failed', error),
    );
    // B-719: install / update a coding-agent CLI only when the owner clicks it in the Web.
    harnessInstaller = createHarnessInstaller({
      resolveCodex: () => resolveOnPath('codex'),
      npm: runNpm,
      runningPackageDir: projectPath(),
      commandOnPath,
      cliUpdateBusy: () => updateController.isRunning() || handoverInFlight,
      publish: (state) => {
        agentAutoUpdater?.onInstallState(state);
        void apiMachine.updateDaemonState(current => ({ ...current, status: current?.status ?? 'running', harnessInstall: state }))
          .catch(error => logger.debug('[DAEMON RUN] harness install state publish failed', error));
      },
      afterInstall: async () => {
        await apiMachine.recheckCliAvailability();
        await stopAgentVersionChecks.refresh();
      },
      log: message => logger.warn(`[DAEMON RUN] ${message}`),
    });
    apiMachine.setHarnessInstallHandler(params => harnessInstaller!.request(params));
    // B-894: install a newer Codex CLI by itself when the owner turned it on and no Codex turn is running.
    agentAutoUpdater = createAgentAutoUpdater({
      enabled: () => agentAutoUpdateSetting,
      versions: () => latestAgentVersions,
      turnActive: (harness) => turnActivity.activeSessions().some((id) => trackedSessionFlavor(id) === harness),
      installerBusy: () => !!harnessInstaller?.isRunning() || updateController.isRunning() || handoverInFlight,
      request: (harness) => harnessInstaller!.request({ harness }, 'auto-update'),
      publish: (status) => { void apiMachine.setAgentAutoUpdateStatus(status); },
      log: (message) => logger.warn(`[DAEMON RUN] ${message}`),
      store: agentAutoUpdateStore(configuration.happyHomeDir),
    });
    const agentAutoUpdateInterval = setInterval(() => { void agentAutoUpdater?.tick(); }, resolveAgentAutoUpdateTickMs(process.env.HAPPY_AGENT_AUTO_UPDATE_TICK_MS));
    agentAutoUpdateInterval.unref?.();

    // Every 60 seconds:
    // 1. Prune stale sessions
    // 2. Check if daemon needs update
    // 3. If outdated, restart with latest version
    // 4. Write heartbeat
    const heartbeatIntervalMs = parseInt(process.env.HAPPY_DAEMON_HEARTBEAT_INTERVAL || '60000');
    const wakeDetector = createWakeDetector(heartbeatIntervalMs);
    const restartOnStaleVersionAndHeartbeat = setInterval(serialTask(async () => {
      try {

      if (process.env.DEBUG) {
        logger.debug(`[DAEMON RUN] Health check started at ${new Date().toLocaleString()}`);
      }

      // Prune stale sessions
      for (const [pid, _] of pidToTrackedSession.entries()) {
        // B-864b: EPERM is alive — only a pid that is really gone is finalized.
        if (!isProcessAlive(pid)) {
          // Recovered processes have no ChildProcess 'exit' listener after a
          // daemon restart. Route stale pruning through the same finalizer so
          // their persisted encryption/resume state remains discoverable.
          logger.debug(`[DAEMON RUN] Finalizing stale session with PID ${pid} (process no longer exists)`);
          onChildExited(pid);
        }
      }

      // B-876b: a superseded daemon neither installs nor hands over; it is on its way out.
      if (!daemonOwnership.owns()) return;
      // Reconsider busy waits on the existing heartbeat; never hand over during npm writes.
      await updateController.tick();
      await updateController.withHandover(async () => {
      // B-719: preflight + ownership release write nothing, but they must not overlap a harness install.
      handoverInFlight = true;
      try {

      // Check if daemon needs update by detecting whether `dist/index.mjs` was
      // replaced on disk since the daemon started (npm install rewrites the file).
      // Skip if we never captured an initial mtime (dev mode).
      let bundleReplaced = false;
      if (initialBundleMtimeMs > 0) {
        try {
          const currentMtimeMs = statSync(bundlePath).mtimeMs;
          bundleReplaced = bundleChanged(currentMtimeMs !== initialBundleMtimeMs, packageJson.version,
            cliUpdateStateRef?.autoUpdate, () => JSON.parse(readFileSync(join(projectPath(), 'package.json'), 'utf8')).version);
          if (bundleReplaced) bundleReplacedSeen = true;
        } catch {
          // File temporarily missing (e.g. mid-install) — retry on next heartbeat.
        }
      }
      const relayMove = pendingRelayMove;
      // B-817: turns and background tasks no longer hold the handover. Wrappers
      // are detached and talk to the relay themselves, re-read daemon.state.json
      // on every call and renew their turn/task leases every 60s, so a turn runs
      // straight through the few seconds without a daemon — and once the bundle
      // is replaced, waiting only keeps old daemon code running on new files.
      // What still holds it is work this process owns and would lose. A relay
      // move (B-635) keeps its original gate, also when it coincides with a
      // replaced bundle; it is not an upgrade. B-817b: so does an exit that
      // would take the wrappers with it (a hand-written systemd unit with the
      // default KillMode=control-group, a container's init).
      // B-1046: Keep live sessions fresh in sessions.json so >14d sessions are never silently pruned.
      const liveIdsForTouch = new Set<string>();
      for (const s of pidToTrackedSession.values()) {
        if (s.happySessionId && isPidAlive(s.pid)) liveIdsForTouch.add(s.happySessionId);
      }
      touchPersistedSessions(liveIdsForTouch);

      const sessionsHold = () => handoverWaitsForSessions({ bundleReplaced, relayMove: !!relayMove, sparesWrappers: handoverSparesWrappers }) && (turnActivity.hasActiveTurn() || backgroundTasks.hasAny());
      const workersBusy = () => !!(teamWorker?.busy || automationRunner?.busy || orgRoomWorker?.busy || issueWorker?.busy);
      const windowOpen = () => handoverWindow(workersBusy, () => daemonOwnership.owns());
      if ((bundleReplaced || relayMove) && workersBusy() && !await windowOpen()) return;
      if (!daemonOwnership.owns()) return;
      if ((bundleReplaced || relayMove) && !teamWorker?.busy && !automationRunner?.busy && !orgRoomWorker?.busy && !issueWorker?.busy && !updateController.isRunning() && !harnessInstaller?.isRunning() && !sessionsHold()) {
        // TODO: We probably do not want to keep this in-process self-restart logic long-term.
        // A native service manager would make startup and upgrades much simpler: the CLI would
        // ask the OS to start the latest daemon instead of hand-rolling respawn/kill behavior here.

        // B-321: prove the new bundle runs BEFORE giving up ownership. Everything
        // below this point is irreversible — once the state, lock and socket are
        // released this process exits no matter what happens, and a supervisor
        // only restarts a bundle that starts, so a bad bundle means a machine that
        // stays offline until a person notices.
        // (A relay move hands over on the bundle we already run: nothing to preflight.)
        const preflight = bundleReplaced ? await preflightNewBundle(bundlePath) : { action: 'proceed' as const };
        // B-874: never hand over in the middle of an issue spawn (its receipt fences, but the first message would wait).
        if (preflight.action === 'hold') {
          if (lastHandoverHold !== preflight.reason) {
            lastHandoverHold = preflight.reason;
            logger.warn(`[DAEMON RUN] holding handover: ${preflight.reason}`);
          }
          updateController.holdHandover(preflight.reason);
          // Keep serving on the code we have. The next heartbeat re-checks, so a
          // still-finishing install is picked up moments later.
          return;
        }
        if (workersBusy() && !await windowOpen()) return;
        if (!daemonOwnership.owns()) return;
        // Final synchronous check after the last await, before releasing ownership.
        if (teamWorker?.busy || automationRunner?.busy || orgRoomWorker?.busy || issueWorker?.busy || updateController.isRunning() || harnessInstaller?.isRunning() || sessionsHold()) return;
        lastHandoverHold = null;
        logger.debug(relayMove
          ? `[DAEMON RUN] Relay moved to ${relayMove.serverUrl}; handing off to a new daemon on the new settings`
          : '[DAEMON RUN] Daemon bundle replaced on disk and verified, handing off to new daemon');
        webPanelsSync.stop();
        const handoverScrollbackFlush = apiMachine.flushTerminalScrollback();
        teamWorker?.stop();
        automationRunner?.stop();
        orgRoomWorker?.stop();
        issueWorker?.stop();
        mainAgentProactive?.stop();
        projectPresence?.stop();
        currentWorktreeService()?.stopAll();

        clearInterval(restartOnStaleVersionAndHeartbeat);
        clearInterval(cliUpdateInterval);
        clearInterval(agentAutoUpdateInterval);
        clearInterval(autoRestartSweep);
        idleRestart?.stop();
        policyAnnouncements.stop();
        policyRefresh.stop();
        stopAgentVersionChecks();
        clearInterval(piModelsInterval);
        claudeAuthService.stop();
        stopAccountWatch();
        globalChannelSync.stop();
        accountService.dispose();
        await handoverScrollbackFlush;
        try { await mirrorManager.shutdown(); } catch {}

        // Release ownership BEFORE spawning the new daemon. Otherwise the spawned
        // `very-happy daemon start` reads our still-present daemon.state.json, sees
        // isDaemonRunningCurrentlyInstalledHappyVersion() === true, and exits —
        // leaving nothing running once we also exit.
        pluginRuntime.stop();
        apiMachine.shutdown();
        await stopControlServer();
        await cleanupDaemonState(process.pid);
        await releaseDaemonLock(daemonLockHandle);
        await stopCaffeinate();

        // B-505/B-770: a supervisor restarts us on the new bundle (systemd
        // Restart=on-failure, launchd KeepAlive.SuccessfulExit=false). A daemon
        // spawned from in here would be unsupervised — under launchd it
        // escapes the job and the exit 0 below leaves the job `not running`;
        // under systemd the default KillMode would also SIGTERM every wrapper.
        // See daemonSupervisor.ts, ops/dev-sg and ops/mac-office.
        // B-965: a systemd claim is re-checked right before the exit is chosen; this answer wins.
        const exitSupervisor = await handoverSupervisor(daemonSupervisor, process.env, process.platform);
        if (exitSupervisor !== daemonSupervisor) logger.warn(`[DAEMON RUN] supervisor re-checked for the handover: ${daemonSupervisor} → ${exitSupervisor}`);
        if (exitSupervisor !== 'none') {
          logger.debug(`[DAEMON RUN] ${exitSupervisor}-supervised: exiting ${HANDOVER_EXIT_CODE} for the supervisor to restart on the new bundle`);
          process.exit(HANDOVER_EXIT_CODE);
        }

        try {
          spawnHappyCLI(['daemon', 'start'], {
            detached: true,
            stdio: 'ignore'
          });
        } catch (error) {
          logger.debug('[DAEMON RUN] Failed to spawn new daemon, this is quite likely to happen during integration tests as we are cleaning out dist/ directory', error);
        }

        process.exit(0);
      }

      } finally { handoverInFlight = false; }
      });

      // Before wrecklessly overriting the daemon state file, we should check if we are the ones who own it
      // Race condition is possible, but thats okay for the time being :D
      // B-864: and stop here — the heartbeat below would overwrite the other daemon's state with ours.
      // (daemonOwnership's onSuperseded requests the shutdown.)
      if (!daemonOwnership.owns()) return;

      // B-876: after a suspend (sleep, DarkWake) or with an expired policy, fetch instead of only reporting policy_stale.
      const woke = wakeDetector.beat();
      if (woke || updateController.policyStale()) policyRefresh.request(woke ? 'wake' : 'stale');

      // Heartbeat
      try {
        // Preserve the process control token (and any future state fields)
        // instead of silently dropping them on the first heartbeat.
        fileState = withDaemonHeartbeat(fileState, new Date().toLocaleString());
        writeDaemonState(fileState);
        if (process.env.DEBUG) {
          logger.debug(`[DAEMON RUN] Health check completed at ${fileState.lastHeartbeat}`);
        }
      } catch (error) {
        logger.debug('[DAEMON RUN] Failed to write heartbeat', error);
      }

      } catch (error) {
        logger.debug('[DAEMON RUN] Heartbeat failed:', error);
      }
    }), heartbeatIntervalMs); // Every 60 seconds in production

    teamWorker = createTeamWorker({
      machineId, token: credentials.token, spawn: spawnSession,
      stopAndWait: async id => {
        if (!await stopSessionAndWait(id)) throw new Error('Worker stop unconfirmed; cleanup retained');
        const metadata = findTrackedSessionById(id)?.happySessionMetadataFromLocalWebhook ?? readPersistedSessions()[id]?.metadata;
        const remaining = findSessionWrapperPids(metadata, await findAllHappyProcesses(), { excludePid: process.pid, lockPid: readSessionLock(id)?.pid });
        if (remaining.some(isPidAlive)) throw new Error('Worker still running; cleanup retained');
      },
      live: id => [...pidToTrackedSession.values()].some(s => s.happySessionId === id && isPidAlive(s.pid)),
      // B-962: 「恢复团队」 continues a member in place — a live session (a lead that left team mode) restarts with its team env, a stopped one resumes.
      relaunch: async id => [...pidToTrackedSession.values()].some(s => s.happySessionId === id && isPidAlive(s.pid))
        ? restartSession(id, { keepPublishedPermissionMode: true, teamMode: true })
        : resumeSession(id, { keepPublishedPermissionMode: true }),
      ...(accountServiceRef ? { resolveAccount: (agent: 'claude' | 'codex' | 'agy' | 'dsh', requested: string | null | undefined) => accountServiceRef!.resolveSpawnAccount(agent, requested) } : {}),
      log: message => logger.debug(`[DAEMON RUN] ${message}`),
    });

    // B-496: account automations — its own 5s claim loop; a 404 from an old or
    // gated server keeps it idle (≤1 debug line / 10 min).
    automationRunner = createAutomationRunner({
      sessionMetadata: id => findTrackedSessionById(id)?.happySessionMetadataFromLocalWebhook,
      serverMetadata: async id => {
        const saved = readPersistedSessions()[id];
        return saved ? fetchServerSessionMetadata(id, decodeBase64(saved.encryptionKey), saved.encryptionVariant) : null;
      },
      machineId, token: credentials.token, spawn: spawnSession,
      live: id => [...pidToTrackedSession.values()].some(s => s.happySessionId === id && isPidAlive(s.pid)),
      turnActive: id => turnActivity.activeSessions().includes(id),
      backgroundTasks: id => backgroundTasks.count(id),
      // B-587 review P2-5: a hibernated target is woken (resume) and the send
      // waits until its wrapper is back; anything else stays session_not_live.
      isHibernated: (id) => {
        const record = readPersistedSessions()[id];
        return !!record && typeof record.hibernatedAt === 'number' && record.hibernatedAt >= record.savedAt;
      },
      wakeHibernated: async (id) => {
        // B-696: the woken wrapper keeps the permission mode it ran with.
        const result = await resumeSession(id, { keepPublishedPermissionMode: true });
        if (result.type !== 'success') return false;
        return waitForSessionLive(id, (sid) => [...pidToTrackedSession.values()].some(s => s.happySessionId === sid && isPidAlive(s.pid)));
      },
      joinProject: (sessionId, projectId) => joinProject(projectsClient, sessionId, { kind: 'explicit', projectId }, { via: 'automation' }),
      // B-850d: sticky sessions follow the run's account; unusable → refused.
      ...(accountServiceRef ? {
        accounts: {
          isRebinding: (id: string) => accountServiceRef!.isRebinding(id),
          sessionAccount: (id: string) => accountServiceRef!.sessionAccount(id),
          resolve: (agent: 'claude' | 'codex' | 'dsh' | 'gemini' | 'agy', requested: string | null | undefined) => accountServiceRef!.resolveSpawnAccount(agent, requested),
          rebind: async (sessionId: string, accountId: string | null) => {
            const result = await accountServiceRef!.bind({ sessionId, accountId });
            if (result.restart === 'failed') throw new Error(result.error ?? 'restart failed');
            if (result.restart === 'pending' ||
                (result.restart === 'skipped' && findTrackedSessionById(sessionId))) {
              throw new Error(result.error ?? 'Account switch has not been confirmed');
            }
          },
        },
      } : {}),
      log: message => logger.debug(`[DAEMON RUN] ${message}`),
    });

    // B-1034 / B-1046: OrgRoom @mention dispatch worker — wakes on `org-room-dispatch` WS event + 15s fallback poll.
    orgRoomWorker = createOrgRoomWorker({
      stop: id => {
        if ([...pidToTrackedSession.values()].some(s => s.happySessionId === id && (s.spawnedBy === 'org-room' || !!s.orgEnv?.VH_ORG_AGENT_ID))) stopSession(id);
      },
      binding: id => [...pidToTrackedSession.values()].find(s => s.happySessionId === id && (s.spawnedBy === 'org-room' || !!s.orgEnv?.VH_ORG_AGENT_ID))?.orgEnv?.VH_ORG_BINDING,
      machineId,
      token: credentials.token,
      spawn: spawnSession,
      live: id => [...pidToTrackedSession.values()].some(s => s.happySessionId === id && isPidAlive(s.pid)),
      hasBackgroundTasks: id => backgroundTasks.count(id) > 0,
      log: message => logger.debug(`[DAEMON RUN] ${message}`),
    });
    apiMachine.setOrgRoomDispatchHandler(() => orgRoomWorker?.wake());
    apiMachine.setOrgRoomDispatchCancelHandler((dispatchId) => orgRoomWorker?.cancel(dispatchId));

    // B-925: proactive main agent — a 60 s poll (board, failed runs, follow-ups) and the session events above.
    {
      const proactiveIssues = createIssuesClient({ token: async () => credentials.token });
      const proactiveRuns = createAutomationsClient({ serverUrl: configuration.serverUrl, token: credentials.token, client: 'daemon-auto' });
      const proactiveBoard = createAttentionClient({ token: async () => credentials.token });
      const liveMainAgent = () => findLiveAssistant(pidToTrackedSession.values(), isPidAlive)?.happySessionId ?? null;
      const localLive = (id: string) => [...pidToTrackedSession.values()].some(s => s.happySessionId === id && isPidAlive(s.pid));
      mainAgentProactive = createMainAgentProactive({
        home: assistantHome(), machineId,
        kv: httpKvIo(configuration.serverUrl, () => credentials.token),
        board: {
          list: async () => (await proactiveBoard.list({ state: 'open', needsOwner: '1', limit: 200 })).items,
          post: async (input) => { await proactiveBoard.post({ sessionId: input.sessionId, source: 'agent', kind: 'report', key: input.key, title: input.title, bodyMd: input.bodyMd }); },
        },
        recentRuns: () => proactiveRuns.runs({ limit: 100 }),
        listTeams: async () => {
          const result = await teamRequest('/v1/teams', 'GET', credentials.token, false);
          return Array.isArray(result?.teams) ? result.teams : [];
        },
        issue: {
          status: async (ref) => (await proactiveIssues.get(ref)).issue.status,
          comment: async (ref, body) => { await proactiveIssues.comment(ref, { body }); },
        },
        liveMainAgent,
        startMainAgent: async () => {
          const pointer = parseMainAgentPointer((await mainAgentKv.get(MAIN_AGENT_KV_KEY))?.value);
          if (!pointer || pointer.machineId !== machineId || !pointer.sessionId) return null;
          const last = readPersistedSessions()[pointer.sessionId]?.metadata?.flavor ?? 'claude';
          if (!isMainAgentEngine(last)) return null;
          const result = await spawnSession({ directory: assistantHome(), agent: last, variant: 'assistant', mainAgent: true, permissionMode: 'default' });
          return result.type === 'success' ? result.sessionId : null;
        },
        sendWake: async (sessionId, text, localId) => {
          const persisted = await waitForSessionKey(sessionId, 20_000);
          await sendUserMessage(sessionId, persisted, text, 'daemon-auto/main-agent-wake', { localId, sentFrom: 'automation' });
        },
        nudge: async (sessionId, text, localId) => {
          const persisted = readPersistedSessions()[sessionId];
          if (persisted) {
            if (!localLive(sessionId)) return false;
            await sendUserMessage(sessionId, persisted, text, 'daemon-auto/main-agent-followup', { localId, sentFrom: 'automation' });
            return true;
          }
          const remote = await sendRemoteMessage(sessionId, text, { resume: false, sentFrom: 'automation', localId });
          return remote.delivered;
        },
        busy: (id) => turnActivity.activeSessions().includes(id),
        // The session's own title only (no path / id fallback): unknown stays empty in the wake's PRECHECK.
        sessionTitle: (id) => findTrackedSessionById(id)?.happySessionMetadataFromLocalWebhook?.summary?.text?.trim() || null,
        log: message => logger.debug(`[DAEMON RUN] ${message}`),
      });
      mainAgentProactive.start();
    }

    // B-874: issue dispatches — its own 5s poll; an old or gated server (404) keeps it idle (1 probe / 10 min).
    issueWorker = createIssueWorker({
      machineId, client: createIssuesClient({ token: async () => credentials.token }), spawn: spawnSession,
      live: id => [...pidToTrackedSession.values()].some(s => s.happySessionId === id && isPidAlive(s.pid)),
      ...(accountServiceRef ? { resolveAccount: (agent: 'claude' | 'codex' | 'agy' | 'dsh', requested: string | null | undefined) => accountServiceRef!.resolveSpawnAccount(agent, requested) } : {}),
      joinProject: (sessionId, projectId) => joinProject(projectsClient, sessionId, { kind: 'explicit', projectId }, { via: 'issue' }),
      log: message => logger.debug(`[DAEMON RUN] ${message}`),
    });

    // B-645: coarse project presence (agent, branch, running/idle) for every live
    // session, one batched PUT per minute on its own rate bucket; an old server
    // 404s and the client backs off for 10 minutes.
    projectPresence = createProjectPresenceReporter({
      machineId,
      client: projectsClient,
      live: () => [...pidToTrackedSession.values()]
        .filter(s => s.happySessionId && isPidAlive(s.pid))
        .map(s => ({
          sessionId: s.happySessionId!,
          flavor: s.happySessionMetadataFromLocalWebhook?.flavor ?? null,
          branch: (s.happySessionMetadataFromLocalWebhook as { worktree?: { branch?: string } } | undefined)?.worktree?.branch ?? null,
          running: turnActivity.activeSessions().includes(s.happySessionId!),
        })),
      log: message => logger.debug(`[DAEMON RUN] ${message}`),
    });

    // Existing machine rows retain their original metadata at registration.
    // Publish the executing daemon's capability after the worker is installed.
    void apiMachine.updateMachineMetadata(current => ({
      // B-718: the running CLI version, not the one that first registered the row.
      ...withRunningCliFacts(current, initialMachineMetadata), teamsVersion: 1, teamLaunchVersion: 1, teamRestoreVersion: 1, // B-962
      // B-689: this daemon acts on the owner's retry-operation (web gates「重试启动」).
      teamRetryVersion: TEAM_RETRY_CAPABILITY_VERSION,
      // B-586: this daemon serves the worktree-* RPCs (web gates 「在新 worktree 中」 on it).
      worktreeVersion: WORKTREE_CAPABILITY_VERSION,
      // B-688: this daemon serves the model-config-* RPCs (web gates 「模型与 Provider」 on it).
      modelConfigVersion: MODEL_CONFIG_CAPABILITY_VERSION,
      // B-719: this daemon serves `harness-install` (web gates the Install / Update buttons on it).
      harnessInstallVersion: HARNESS_INSTALL_CAPABILITY_VERSION,
      officialPluginsVersion: 2,
      // B-755: this daemon serves `fs-mkdir` (web gates 「新建工作目录」 on it).
      fsMkdirVersion: FS_MKDIR_CAPABILITY_VERSION,
    })).catch(() => logger.debug('[DAEMON RUN] Teams capability publication will retry on reconnect'));

    // Setup signal handlers
    const cleanupAndShutdown = async (source: ShutdownSource, errorMessage?: string) => {
      webPanelsSync.stop();
      logger.debug(`[DAEMON RUN] Starting proper cleanup (source: ${source}, errorMessage: ${errorMessage})...`);
      // B-550: last scrollback checkpoint — async + bounded (~300ms), overlapping
      // the daemon-state update below; awaited before teardown, cannot block it.
      const scrollbackFlush = apiMachine.flushTerminalScrollback();
      teamWorker?.stop();
      // Real shutdown: kill live script trees; the next daemon reports them from the receipt, never re-runs them.
      automationRunner?.stop({ killScripts: true });
      orgRoomWorker?.stop();
      issueWorker?.stop();
      mainAgentProactive?.stop();
      projectPresence?.stop();
      // B-585: kill running worktree setup trees; the next daemon records them as interrupted.
      currentWorktreeService()?.stopAll();

      // Clear health check interval
      if (restartOnStaleVersionAndHeartbeat) {
        clearInterval(restartOnStaleVersionAndHeartbeat);
        logger.debug('[DAEMON RUN] Health check interval cleared');
      }
      clearInterval(cliUpdateInterval);
      clearInterval(agentAutoUpdateInterval);
      clearInterval(autoRestartSweep);
      idleRestart?.stop();
      policyAnnouncements.stop();
      policyRefresh.stop();
      stopAgentVersionChecks();
      clearInterval(piModelsInterval);

      // Update daemon state before shutting down
      await apiMachine.updateDaemonState((state: DaemonState | null) => ({
        ...state,
        status: 'shutting-down',
        shutdownRequestedAt: Date.now(),
        shutdownSource: source
      }));

      // Give time for metadata update to send
      await new Promise(resolve => setTimeout(resolve, 100));
      await scrollbackFlush;

      // Flush mirror outboxes and close their sockets — WITHOUT archiving
      // (a restart re-adopts live mirrors via restore()).
      try {
        await mirrorManager.shutdown();
      } catch (error) {
        logger.debug('[DAEMON RUN] Mirror shutdown failed:', error);
      }

      // B-850a: a pending remote login's `claude setup-token` pty dies with us.
      stopAccountWatch();
      globalChannelSync.stop();
      accountService.dispose();

      pluginRuntime.stop();
      apiMachine.shutdown();
      await stopControlServer();
      await cleanupDaemonState(process.pid);
      await stopCaffeinate();
      await releaseDaemonLock(daemonLockHandle);

      // B-477: an exception-sourced shutdown must not report success, or
      // launchd's KeepAlive.SuccessfulExit=false leaves the machine with no
      // daemon until a human notices. See daemon/shutdownExit.ts.
      if (shutdownForceTimer) {
        clearTimeout(shutdownForceTimer);
        shutdownForceTimer = null;
      }
      logger.debug(`[DAEMON RUN] Cleanup completed, exiting process with code ${daemonExitCode(source)}`);
      process.exit(daemonExitCode(source));
    };

    // B-917: refresh the offline copy of the `very-happy` skill (best effort, never blocks).
    void import('@/skill/install').then(({ refreshVeryHappySkillOnDaemonStart }) => refreshVeryHappySkillOnDaemonStart({ happyHomeDir: configuration.happyHomeDir, home: os.homedir(), log: (message) => logger.debug(message) })).catch(() => {});

    logger.debug('[DAEMON RUN] Daemon started successfully, waiting for shutdown request');

    // Wait for shutdown request
    const shutdownRequest = await resolvesWhenShutdownRequested;
    await cleanupAndShutdown(shutdownRequest.source, shutdownRequest.errorMessage);
  } catch (error) {
    logger.debug('[DAEMON RUN][FATAL] Failed somewhere unexpectedly - exiting with code 1', error);
    process.exit(1);
  }
}
