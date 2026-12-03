import os from 'node:os';
import { isSessionPeerPrompt } from './nonUserPrompt';
import { planExitUndelivered } from './exitUndelivered';
import { isStoredMessageLocalId } from '@/projects/injector';
import { MAIN_AGENT_PROVENANCE_SYSTEM_PROMPT, mainAgentPromptText } from '@/assistant/turnOrigin';
import { registerSystemCardRunner, systemCardPromptText } from '@/assistant/systemCardChoice';
import { applyReconnectReplay, applyServerSnapshot, exitCursorStamp, mergeReconnectMetadata, withoutServerSnapshot, type ReconnectReplay } from '@/utils/reconnectSession';
import { AUTO_RESTART_CAPABILITY, takeAutoRestartedEvent } from '@/update/autoRestartPolicy';
import { takeRestartEffort } from '@/update/idleRestartPolicy';
import { HIBERNATION_CAPABILITY, evaluateWrapperIdle, latchKeepAwake, resolveCheckMs, type WrapperIdleSnapshot } from '@/hibernation/hibernationPolicy';
import { HibernationProbe, commitHibernation } from '@/hibernation/hibernationProbe';
import { randomUUID } from 'node:crypto';

// B-512: only what the pre-webhook half needs is imported statically. The
// post-webhook half (SDK loop, MCP/hook servers, scanners…) comes from
// ./runClaudeDeps, prefetched while the session is being created — see there.
import { ApiClient } from '@/api/api';
import type { ApiSessionClient } from '@/api/apiSession';
import { logger } from '@/ui/logger';
import { AgentState, Metadata } from '@/api/types';
import { sessionWorktreeMetadata } from '@/worktree/sessionWorktree';
import packageJson from '../../package.json';
import { Credentials, readSettings } from '@/persistence';
import type { EnhancedMode, PermissionMode } from './loop';
import type { MessageMeta } from '@/api/types';
import type { QueueDiscardEntry } from '@/utils/MessageQueue2';
import { spawnOriginTags } from '@/utils/createSessionMetadata';
import { AGENT_PROFILE_SESSION_CAPABILITY, ATTACHMENT_REUSE_CAPABILITY, CLAUDE_CONFIG_MODEL_CAPABILITY, CLAUDE_NATIVE_MODES_CAPABILITY, ISSUE_SESSION_CAPABILITY, PROMPT_QUEUE_CAPABILITY, PROJECT_SESSION_CAPABILITY, RUN_INTENT_CAPABILITY, TURN_FAILURE_CAPABILITY, WORKTREE_DYNAMIC_CAPABILITY, restoredEffort, restoredModel } from '@slopus/happy-wire';
import { parseClaudeRemoteArgs } from './remoteArgs';
import { recordRunIntents, registerRunIntentRpc, withoutEffort } from '@/utils/runIntent';
import { announceForkBackfill, FORK_BACKFILL_CAPABILITY, publishForkBackfillWhenCommitted } from '@/utils/forkBackfill';
import { configuration } from '@/configuration';
import { resolveFileEventAttachment } from '@/utils/attachmentReuse';
import { loadWrapperAccount, type WrapperAccount } from '@/agentProfiles/wrapperAccount';
import { SPAWN_ACCOUNT_ENV } from '@/agentProfiles/store';
import { checkDaemonHibernation, notifyDaemonSessionStarted } from '@/daemon/controlClient';
import { getInitialMachineMetadata } from '@/daemon/machineMetadata';
import { projectPath } from '../projectPath';
import { resolve } from 'node:path';
import { startOfflineReconnection, connectionState } from '@/utils/serverConnectionErrors';
import { createSessionForStartup } from '@/utils/startupSessionCreate';
import { claimSessionOrExit } from '@/utils/sessionLock';
import type { Session } from './session';
import { applySandboxPermissionPolicy, mapToClaudeMode, resolveInitialClaudePermissionMode, resolveRemoteClaudePermissionMode, reconcilePublishedPermissionMode } from './utils/permissionMode';
import { decodeBase64, encodeBase64 } from '@/api/encryption';
import type { Session as ApiSession } from '@/api/types';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { BoardTaskRef } from './utils/boardAnalyzer';
import { DEFAULT_CLAUDE_PERMISSION_MODE } from '@/utils/defaultPermissionMode';
import { CLAUDE_ATTACHMENT_KINDS, stripAttachmentManifest } from './utils/attachmentContent';
import { readClaudeConfiguredModel, readClaudeMergedSettings } from './claudeConfiguredModel';
import { createLongContextPolicy, longContextKey, longContextStorePath, messageModelIntent, readLongContextVerdict, withoutRefusedLongContext } from './claudeLongContext';
import { TranscriptPathHints } from './utils/transcriptCursor';
import { planClaudeStartup } from './startupPlan';
import { takeReconnectEnv } from '@/utils/reconnectEnv';
import { issueSessionMetadata } from '@/issues/sessionMetadata';
import { modelTaggingStatus, startClaudeRequestTagging } from '@/modelTagging/claudeTagging';
import { withTaggedBaseUrl } from '@/modelTagging/conversationBaseUrl';

/** JavaScript runtime to use for spawning Claude Code */
export type JsRuntime = 'node' | 'bun'

export interface StartOptions {
    model?: string
    permissionMode?: PermissionMode
    startingMode?: 'local' | 'remote'
    shouldStartDaemon?: boolean
    claudeEnvVars?: Record<string, string>
    claudeArgs?: string[]
    startedBy?: 'daemon' | 'terminal'
    noSandbox?: boolean
    /** JavaScript runtime to use for spawning Claude Code (default: 'node') */
    jsRuntime?: JsRuntime
}

// B-103: model/effort default to UNDEFINED — nothing is passed to the SDK, so
// a fresh remote chat runs whatever the machine's own `claude` is configured
// with (/model, adaptive thinking), exactly like a local invocation. The old
// hardcoded 'opus'/'medium' silently overrode that and defeated the web-side
// "default = follow the machine" contract (agentDefaults.ts).
const DEFAULT_CLAUDE_MODEL: string | undefined = undefined;
const DEFAULT_CLAUDE_EFFORT: 'low' | 'medium' | 'high' | 'xhigh' | 'max' | undefined = undefined;
const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
/** B-849b: a restored effort Claude accepts; null (auto) / unknown → none. */
function restoredClaudeEffort(effort: string | null | undefined): (typeof CLAUDE_EFFORTS)[number] | undefined {
    return (CLAUDE_EFFORTS as readonly string[]).includes(effort ?? '') ? effort as (typeof CLAUDE_EFFORTS)[number] : undefined;
}

const importRunClaudeDeps = () => import('./runClaudeDeps');

export async function runClaude(credentials: Credentials, options: StartOptions = {}): Promise<void> {
    logger.debug(`[CLAUDE] ===== CLAUDE MODE STARTING =====`);
    logger.debug(`[CLAUDE] This is the Claude agent, NOT Gemini`);

    // B-105 double-upload guard (spec M-2, MAIN deterministic defense): every
    // claude happy launches carries HAPPY_MANAGED=1, so the GLOBAL terminal
    // mirror hook forwarder exits silently for it — its session already flows
    // through happy's own pipeline. Injected HERE, where claudeEnvVars is
    // still shared by BOTH paths: claudeLocal spreads it into the spawn env,
    // claudeRemote copies it into process.env which the SDK spawn inherits.
    // Patching only the local path would leak double uploads on remote mode.
    options = { ...options, claudeEnvVars: { ...options.claudeEnvVars, HAPPY_MANAGED: '1' } };

    // B-515: spawn-time prewarm facts (daemon claudeAuth verdict, `very-happy
    // spawn --prompt`). Read once and removed from process.env so they never
    // reach Claude / MCP / Bash or a daemon started from inside the session.
    const prewarmSpawnEnv: Record<string, string | undefined> = {};
    for (const key of ['HAPPY_CLAUDE_AUTH_STATUS', 'HAPPY_FIRST_MESSAGE_FROM_CLI'] as const) {
        prewarmSpawnEnv[key] = process.env[key];
        delete process.env[key];
    }
    // B-850a: the account the daemon picked for a NEW session; recorded as
    // this session's binding once its id exists, never passed further down.
    const spawnAccountId = process.env[SPAWN_ACCOUNT_ENV] || undefined;
    delete process.env[SPAWN_ACCOUNT_ENV];

    const workingDirectory = process.cwd();

    // B-051: assistant variant (meta-agent / dispatcher session). The daemon
    // injects HAPPY_SESSION_VARIANT=assistant at spawn time (spawn options
    // `variant: 'assistant'`); it flips two things here: `variant: 'assistant'`
    // in the session metadata, and the assistant MCP management tool surface.
    // Session-row reuse is handled daemon-side via HAPPY_RECONNECT_* re-attach,
    // NOT via a special session tag.
    const isAssistantVariant = process.env.HAPPY_SESSION_VARIANT === 'assistant';
    if (isAssistantVariant) {
        // Defensive re-bootstrap: the daemon already did this before spawning,
        // but a manually-launched assistant (HAPPY_SESSION_VARIANT=assistant
        // very-happy claude) should not start with a missing CLAUDE.md. Never
        // overwrites existing files.
        try {
            const { bootstrapAssistantHome } = await import('@/assistant/bootstrap');
            await bootstrapAssistantHome();
        } catch (error) {
            logger.debug('[START] Assistant home bootstrap failed:', error);
        }
    }

    // B-512: the full environment dump (getEnvironmentInfo) is logged after the
    // daemon webhook — it pulls the doctor module graph and is not needed to
    // create the session.
    logger.debug(`[START] Happy process started pid=${process.pid} node=${process.version} cwd=${workingDirectory}`);
    logger.debug(`[START] Options: startedBy=${options.startedBy}, startingMode=${options.startingMode}`);

    // Validate daemon spawn requirements - fail fast on invalid config
    if (options.startedBy === 'daemon' && options.startingMode === 'local') {
        throw new Error('Daemon-spawned sessions cannot use local/interactive mode. Use --happy-starting-mode remote or spawn sessions directly from terminal.');
    }

    // B-512: the post-webhook half (SDK loop, MCP + hook servers, scanners) is
    // loaded lazily. It is NOT prefetched before the webhook: evaluating those
    // modules is CPU-bound on the only thread and, on a loaded dev-sg, pushed
    // the webhook back by ~0.6 s (spawned→webhook 1.5–2.2 s in production
    // 0.2.160 logs). `loadDeps()` starts it right after the daemon is told the
    // session exists. The `.catch` only marks the promise handled — an
    // unhandled rejection runs the archive-on-crash cleanup; the real error
    // still surfaces where it is awaited.
    let depsLoadPromise: ReturnType<typeof importRunClaudeDeps> | null = null;
    const loadDeps = () => {
        if (!depsLoadPromise) {
            depsLoadPromise = importRunClaudeDeps();
            depsLoadPromise.catch(() => { /* awaited (and rethrown) by the caller */ });
        }
        return depsLoadPromise;
    };

    // B-858: read once and kept off process.env (see utils/reconnectEnv).
    const reconnectEnv = takeReconnectEnv();
    const reconnectRequested = Boolean(
        reconnectEnv.HAPPY_RECONNECT_SESSION_ID
        && reconnectEnv.HAPPY_RECONNECT_ENCRYPTION_KEY
        && reconnectEnv.HAPPY_RECONNECT_ENCRYPTION_VARIANT,
    );
    const startupPlan = planClaudeStartup({ startedBy: options.startedBy, reconnect: reconnectRequested });

    // Set backend for offline warnings (before any API calls)
    connectionState.setBackend('Claude');

    // Create session service
    const api = await ApiClient.create(credentials);

    // Create a new session
    let state: AgentState = {};

    // Get machine ID from settings (should already be set up)
    const settings = await readSettings();
    let machineId = settings?.machineId
    const sandboxConfig = options.noSandbox ? undefined : settings?.sandboxConfig;
    const sandboxEnabled = Boolean(sandboxConfig?.enabled);
    const initialPermissionMode = applySandboxPermissionPolicy(
        resolveInitialClaudePermissionMode(options.permissionMode ?? DEFAULT_CLAUDE_PERMISSION_MODE, options.claudeArgs),
        sandboxEnabled,
    );
    const dangerouslySkipPermissions =
        initialPermissionMode === 'bypassPermissions' ||
        initialPermissionMode === 'yolo' ||
        sandboxEnabled ||
        Boolean(options.claudeArgs?.includes('--dangerously-skip-permissions'));
    if (!machineId) {
        console.error(`[START] No machine ID found in settings, which is unexpected since authAndSetupMachineIfNeeded should have created it. Please report this issue on https://github.com/Mereithhh/very-happy/issues`);
        process.exit(1);
    }
    logger.debug(`Using machineId: ${machineId}`);

    // Session tag: a fresh UUID per launch — every run creates a brand-new
    // session row (and key). This holds for the assistant variant too: reuse
    // of an existing assistant session goes through the daemon's re-attach
    // path (HAPPY_RECONNECT_*, which carries the original encryption key).
    // A FIXED per-machine assistant tag was tried here and removed: the
    // server keeps the FIRST dataEncryptionKey for an existing tag while
    // getOrCreateSession mints a fresh key per launch, so any fresh spawn
    // onto the old tag produced a session row the client could not decrypt.
    const sessionTag = randomUUID();

    // Create machine if it doesn't exist. B-512: skipped for daemon spawns —
    // the daemon registered this machine before it could spawn us, and the
    // result is unused (see startupPlan.ts).
    if (startupPlan.registerMachine) {
        await api.getOrCreateMachine({
            machineId,
            metadata: getInitialMachineMetadata()
        });
    }

    // Lineage from the daemon's spawn RPC (set by app-side fork / duplicate).
    const forkedFromSessionId = process.env.HAPPY_FORKED_FROM_SESSION_ID;
    const forkedFromMessageId = process.env.HAPPY_FORKED_FROM_MESSAGE_ID;
    // B-290: import of a claude CLI / desktop / claude.ai transcript.
    const importedFromClaudeSessionId = process.env.HAPPY_IMPORTED_FROM_CLAUDE_SESSION_ID;
    // B-294: carry the source conversation's title into the fresh session. The
    // title generator never runs for an import (it only fires on a new user
    // message), so without this the session shows as "New chat".
    const importTitle = process.env.HAPPY_IMPORT_TITLE;

    const originTags = spawnOriginTags(process.env, 'claude');

    // B-883b: this machine's verdict on 1M context for the provider/login this wrapper uses.
    const claudeEnv = { ...process.env, ...options.claudeEnvVars };
    const longContextStore = longContextStorePath(configuration.happyHomeDir);
    const longContextStoreKey = longContextKey(claudeEnv, readClaudeMergedSettings(claudeEnv, workingDirectory).env);
    const longContextVerdict = () => readLongContextVerdict(longContextStore, longContextStoreKey);

    let metadata: Metadata = {
        path: workingDirectory,
        host: os.hostname(),
        version: packageJson.version,
        os: os.platform(),
        machineId: machineId,
        homeDir: os.homedir(),
        happyHomeDir: configuration.happyHomeDir,
        happyLibDir: projectPath(),
        happyToolsDir: resolve(projectPath(), 'tools', 'unpacked'),
        startedFromDaemon: options.startedBy === 'daemon',
        hostPid: process.pid,
        startedBy: options.startedBy || 'terminal',
        // Initialize lifecycle state
        lifecycleState: 'running',
        lifecycleStateSince: Date.now(),
        flavor: 'claude',
        ...(process.env.VH_TEAM_OPERATION_ID ? { teamOperationId: process.env.VH_TEAM_OPERATION_ID } : {}),
        ...issueSessionMetadata(),
        // Advertise composer support before the first SDK response. Otherwise
        // a brand-new session cannot pick a PDF until after sending once.
        attachmentKinds: [...CLAUDE_ATTACHMENT_KINDS],
        queueCancellation: true,
        capabilities: ['claude-steer-v1', 'claude-live-permission-v1', 'claude-live-permission-v2', 'claude-btw-v1', 'claude-runtime-controls-v1', 'claude-opus-5-5-v1', 'claude-fable-5-2-v1', 'claude-sonnet-5-5-v1', 'claude-haiku-5-5-v1', PROMPT_QUEUE_CAPABILITY, FORK_BACKFILL_CAPABILITY, HIBERNATION_CAPABILITY, AUTO_RESTART_CAPABILITY, PROJECT_SESSION_CAPABILITY, RUN_INTENT_CAPABILITY, CLAUDE_CONFIG_MODEL_CAPABILITY, AGENT_PROFILE_SESSION_CAPABILITY, ATTACHMENT_REUSE_CAPABILITY],
        // B-849b: this session's model / thinking choice (wrapper is the sole
        // writer; a reconnect keeps the server copy). A spawn-time model is a choice.
        modelIntent: options.model ?? null,
        effortIntent: null,
        // B-883: known before the first message, so follow-latest defers to it there too.
        configuredModel: readClaudeConfiguredModel(claudeEnv, workingDirectory),
        longContextUnsupported: longContextVerdict(),
        stickyModel: options.model ?? null,
        // Effective mode this process enforces. Kept current by
        // publishPermissionMode below; the web renders it instead of guessing.
        permissionMode: mapToClaudeMode(initialPermissionMode ?? 'default'),
        sandbox: sandboxConfig?.enabled ? sandboxConfig : null,
        dangerouslySkipPermissions,
        ...(forkedFromSessionId ? { parentSessionId: forkedFromSessionId } : {}),
        ...(forkedFromMessageId ? { forkedFromMessageId } : {}),
        ...(importedFromClaudeSessionId ? { importedFromClaudeSessionId } : {}),
        ...(importTitle ? { summary: { text: importTitle, updatedAt: Date.now() } } : {}),
        ...(isAssistantVariant ? { variant: 'assistant' as const } : {}),
        // B-091/B-303: dispatched sessions (daemon spawn RPC exports
        // HAPPY_SPAWNED_BY, B-069) are born tagged with their spawn origin so
        // every list shows where the work came from. NOT on the meta-agent
        // itself — that one is the variant above and never joins the lists at
        // all. (Shared helper: the other flavors get the same tag via
        // createSessionMetadata.)
        ...(originTags ? { tags: originTags } : {}),
        // B-586: linked git worktree → branch shown in the session list.
        ...sessionWorktreeMetadata(workingDirectory),
    };
    // B-874: issue_* tools + issue digest (spec §5).
    metadata.capabilities = [...(metadata.capabilities ?? []), ISSUE_SESSION_CAPABILITY];
    // B-913: this wrapper records model / API turn failures (agentState.turnFailure).
    metadata.capabilities = [...metadata.capabilities, TURN_FAILURE_CAPABILITY];
    // B-1015 / B-1018: native permission modes (auto / dontAsk) and live EnterWorktree/ExitWorktree metadata updates.
    metadata.capabilities = [...metadata.capabilities, CLAUDE_NATIVE_MODES_CAPABILITY, WORKTREE_DYNAMIC_CAPABILITY];

    // Check for session reconnection env vars (set by daemon for resume-in-place)
    const reconnectSessionId = reconnectEnv.HAPPY_RECONNECT_SESSION_ID;
    const reconnectKeyBase64 = reconnectEnv.HAPPY_RECONNECT_ENCRYPTION_KEY;
    const reconnectVariant = reconnectEnv.HAPPY_RECONNECT_ENCRYPTION_VARIANT as 'legacy' | 'dataKey' | undefined;
    const reconnectSeq = reconnectEnv.HAPPY_RECONNECT_SEQ;
    const reconnectMetadataVersion = reconnectEnv.HAPPY_RECONNECT_METADATA_VERSION;
    const reconnectAgentStateVersion = reconnectEnv.HAPPY_RECONNECT_AGENT_STATE_VERSION;

    let response: ApiSession | null;
    if (reconnectSessionId && reconnectKeyBase64 && reconnectVariant) {
        logger.debug(`[START] Reconnecting to existing session ${reconnectSessionId}`);
        response = {
            id: reconnectSessionId,
            seq: parseInt(reconnectSeq || '0', 10),
            encryptionKey: decodeBase64(reconnectKeyBase64),
            encryptionVariant: reconnectVariant,
            metadata,
            metadataVersion: parseInt(reconnectMetadataVersion || '0', 10),
            agentState: state,
            agentStateVersion: parseInt(reconnectAgentStateVersion || '0', 10),
        };
    } else {
        // B-689: a daemon spawn retries briefly and fails with a reason; only a
        // terminal start may continue offline.
        response = await createSessionForStartup(() => api.getOrCreateSession({ tag: sessionTag, metadata, state }), { startedBy: options.startedBy, log: (m) => logger.debug(m) });
    }

    // Handle server unreachable case - run Claude locally with hot reconnection
    // Note: connectionState.notifyOffline() was already called by api.ts with error details
    if (!response) {
        let offlineSessionId: string | null = null;
        const { claudeLocal } = await import('@/claude/claudeLocal');
        const { createSessionScanner } = await loadDeps();

        const reconnection = startOfflineReconnection({
            serverUrl: configuration.serverUrl,
            onReconnected: async () => {
                const resp = await api.getOrCreateSession({ tag: randomUUID(), metadata, state });
                if (!resp) throw new Error('Server unavailable');
                const session = api.sessionSyncClient(resp);
                const scanner = await createSessionScanner({
                    sessionId: null,
                    workingDirectory,
                    onMessage: (msg) => session.sendClaudeSessionMessage(msg)
                });
                if (offlineSessionId) scanner.onNewSession(offlineSessionId);
                return { session, scanner };
            },
            onNotify: console.log,
            onCleanup: () => {
                // Scanner cleanup handled automatically when process exits
            }
        });

        try {
            await claudeLocal({
                path: workingDirectory,
                sessionId: null,
                onSessionFound: (id) => { offlineSessionId = id; },
                onThinkingChange: () => {},
                abort: new AbortController().signal,
                claudeEnvVars: options.claudeEnvVars,
                claudeArgs: options.claudeArgs,
                mcpServers: {},
                allowedTools: [],
                sandboxConfig,
            });
        } finally {
            reconnection.cancel();
        }
        process.exit(0);
    }

    logger.debug(`Session created: ${response.id}`);

    // B-272: single-writer lock — before reactivate/connect. A reconnect
    // (resume / restart) REPLACES whatever runs this session: the holder is
    // terminated and gone before we touch the server, so its shutdown cannot
    // archive the row under us. If it cannot be removed, yield: never be the
    // second SDK run on one conversation.
    await claimSessionOrExit(response.id, { takeover: !!reconnectSessionId, flavor: 'claude' });

    if (reconnectSessionId && !await api.reactivateSession(response.id)) {
        throw new Error(`Failed to reactivate archived session ${response.id}`);
    }

    // B-265: seed the reconnect from the server's current snapshot — message
    // cursor (so history is neither replayed nor skipped wholesale), metadata
    // and agent state with their real versions. Without it (old server /
    // transient failure after retries) fall back to the legacy skip-all-history
    // reconnect with zeroed versions so the first write pulls the server copy.
    let reconnectSeeded = false;
    let wakingFromHibernation = false;
    let reconnectReplay: ReconnectReplay | null = null;
    if (reconnectSessionId) {
        const snapshot = await api.getSession(response.id, response.encryptionKey, response.encryptionVariant);
        if (snapshot.ok) {
            response = applyServerSnapshot(response, snapshot.session);
            reconnectSeeded = true;
            logger.debug(`[START] Reconnect seeded from server: seq=${snapshot.session.seq} metadataVersion=${snapshot.session.metadataVersion}`);
            // B-587 / B-679: waking from hibernation, or resuming after an
            // offline exit → replay what arrived after the previous cursor.
            const wake = applyReconnectReplay(response);
            response = wake.response;
            reconnectReplay = wake.replay;
            wakingFromHibernation = wake.replay?.source === 'hibernation';
            if (wake.replay) logger.debug(`[START] Resuming (${wake.replay.source}): replaying records after seq=${response.seq}`);
        } else {
            response = withoutServerSnapshot(response);
            logger.debug(`[START] Reconnect without server snapshot (${snapshot.reason}); skipping existing messages`);
        }
    }
    // B-849b (QA23b P2-1): a resumed / woken wrapper keeps running what the
    // session was set to, not the start defaults — a message without meta (CLI
    // send, team wake) would otherwise run another model / effort than every
    // device shows.
    const restoredRun = reconnectSeeded ? { model: restoredModel(response.metadata), effort: restoredEffort(response.metadata) } : null;

    // B-512: a fresh session opens its socket now, so the connect handshake
    // overlaps the webhook and the post-webhook setup (the first message used
    // to wait for it). Reconnects keep the original order (socket after the
    // webhook, seeded from the snapshot above). Messages that arrive before the
    // handlers are registered are buffered by ApiSessionClient.
    const earlySession = startupPlan.sessionClientBeforeWebhook ? api.sessionSyncClient(response) : null;

    // Always report to daemon if it exists
    try {
        logger.debug(`[START] Reporting session ${response.id} to daemon`);
        const result = await notifyDaemonSessionStarted(response.id, metadata, {
            encryptionKey: encodeBase64(response.encryptionKey),
            encryptionVariant: response.encryptionVariant,
            seq: response.seq,
            metadataVersion: response.metadataVersion,
            agentStateVersion: response.agentStateVersion,
        });
        if (result.error) {
            logger.debug(`[START] Failed to report to daemon (may not be running):`, result.error);
        } else {
            logger.debug(`[START] Reported session ${response.id} to daemon`);
        }
    } catch (error) {
        logger.debug('[START] Failed to report to daemon (may not be running):', error);
    }
    // Start loading the post-webhook half now that the daemon (and the web) know
    // the session exists.
    loadDeps();

    // SDK metadata (tools, slash commands) is now extracted from the
    // system.init message in claudeRemote.ts via onSDKMetadata callback

    // B-512 review: the daemon-spawned wrapper skipped getOrCreateMachine before
    // the session create, but it used to be what (re)created the machine row
    // when the daemon had started offline (createMinimalMachine fallback, no
    // server row → the machine socket is rejected with "Machine not found").
    // Register it now, off the critical path; never an unhandled rejection.
    if (!startupPlan.registerMachine) {
        void Promise.resolve()
            .then(() => api.getOrCreateMachine({ machineId: machineId!, metadata: getInitialMachineMetadata() }))
            .catch((error) => logger.debug('[START] Background machine registration failed:', error));
    }

    // Post-webhook half, prefetched above. B-512 review: if it cannot load, the
    // session row exists and the daemon was told it started — do not leave it
    // looking alive. Mark it offline (deactivate, never archive: this is an
    // infrastructure failure, AGENTS constraint 7) and exit non-zero.
    let deps: Awaited<ReturnType<typeof loadDeps>>;
    try {
        deps = await loadDeps();
    } catch (error) {
        logger.warn(`[START] Failed to load the Claude runner modules for session ${response.id}; marking it offline and exiting: ${error instanceof Error ? error.message : String(error)}`);
        try { await earlySession?.close(); } catch { /* best effort */ }
        try { await api.deactivateSession(response.id); } catch { /* best effort */ }
        process.exit(1);
    }
    const {
        loop, MessageQueue2, claudeModeHash, parseSpecialCommand, getEnvironmentInfo,
        startHappyServer, startHookServer, EditReportThrottle, extractClaudeEditPaths,
        reportSessionEditToDaemon, generateHookSettingsFile, cleanupHookSettingsFile,
        registerKillSessionHandler, SessionExitGate, exitIntentFromArchiveFlag, settleSessionOnExit,
        registerSideQuestionHandler, writeSideQuestionSettingsFile, describePendingApprovals, claudeCheckSession,
        createSessionScanner, getProjectPath, replayClaudeForkJsonl, snapshotTree, terminateSurvivors, TitleGenerator, BoardAnalyzer,
        FileRateLimiter, createSelfReportState, withAssistantDenylist, contentLogMetadata,
        resolveMessageMode, claudePrewarmEligibility, claudePrewarmSessionEligibility, prewarmCacheFile,
        readPrewarmCache, writePrewarmCache, prewarmPredictionMeta, evaluatePrewarmPrediction,
        acquirePrewarmSlot, prewarmSlotDir, PrewarmHookGate,
        createClaudePrewarmLease, disposeAllClaudePrewarms, formatPrewarmLine,
    } = deps;

    // Log environment info (moved off the pre-webhook path, B-512)
    logger.debugLargeJson('[START] Happy process started', getEnvironmentInfo());

    // Create realtime session
    // B-940b: `redeliver` — what the previous wrapper held undelivered when it went offline.
    const session = earlySession ?? api.sessionSyncClient(response, reconnectSeeded ? { initialSeq: response.seq, ...(reconnectReplay?.redeliver ? { redeliver: reconnectReplay.redeliver } : {}) } : undefined);

    // On reconnect, un-archive the session; with a server-seeded cursor the
    // history needs neither replay nor skip, otherwise skip it wholesale.
    if (reconnectSessionId) {
        session.suppressNextArchiveSignal();
        if (!reconnectSeeded) session.skipExistingMessages();
        // B-332: whatever the previous wrapper still held in its queue is gone
        // now — seeded or skipped, this process will never see it. Tombstone
        // it so the web stops showing it as「排队中」/ delivered. Best-effort.
        // B-587: not when waking from hibernation — its queue was empty by
        // definition, and the scan would tombstone the records being replayed.
        // B-679: after an offline exit only what the old wrapper saw (≤ its
        // cursor) can have been lost in its queue; above it is being replayed.
        // B-940b: input the previous wrapper held undelivered is re-delivered, never tombstoned.
        if (!wakingFromHibernation) void session.cancelUndeliveredQueuedInputs(reconnectReplay ? {
            maxSeq: reconnectReplay.redeliver?.upToSeq ?? reconnectReplay.seq,
            ...(reconnectReplay.redeliver ? { keep: reconnectReplay.redeliver.localIds } : {}),
        } : undefined);
        // First write: server truth (handler arg) + this process's identity
        // (the local `metadata` object) + lifecycle back to running.
        session.updateMetadata((meta) => ({
            ...mergeReconnectMetadata(meta, metadata, Date.now()),
            queueCancellation: true,
            // B-262 batch 2 (B5): a reconnected process re-publishes the mode
            // IT enforces; the server copy may still carry the previous
            // process's value.
            permissionMode: mapToClaudeMode(initialPermissionMode ?? 'default'),
        }));
    }

    // Fork backfill: when this Happy session was just spawned as a fork
    // of another (HAPPY_FORK_CLAUDE_SESSION_ID is set by the daemon at
    // spawn time), the fresh server-side message log is empty but the
    // copied Claude JSONL on disk has the full prior conversation. The
    // SDK with `resume:` reads that JSONL silently — it never re-emits
    // historical messages back to the Happy client — so without an
    // explicit backfill the user lands in an empty chat.
    //
    // Read the JSONL once before any SDK invocation and push every line
    // through sendClaudeSessionMessage so the protocol mapper produces
    // proper user/agent envelopes. SDK messages from later turns then
    // continue from the same mapper state.
    //
    // Skipped on reconnect (HAPPY_RECONNECT_*) — that path reattaches
    // to the existing Happy session, where the server already has every
    // message it needs.
    const forkClaudeSessionId = process.env.HAPPY_FORK_CLAUDE_SESSION_ID;
    if (!reconnectSessionId && forkClaudeSessionId) {
        const jsonlPath = join(getProjectPath(workingDirectory), `${forkClaudeSessionId}.jsonl`);
        announceForkBackfill(session);
        try {
            const file = await readFile(jsonlPath, 'utf-8');
            // B-880: uploaded as a history backfill (own batches, budget and progress).
            const backfilled = session.replayHistory(() => replayClaudeForkJsonl(file, {
                send: (line) => session.sendClaudeSessionMessage(line),
                closeTurn: () => session.closeReplayedClaudeTurn(),
            }));
            logger.debug(`[FORK BACKFILL] Replayed ${backfilled} historical messages from ${jsonlPath}`);
            // Bind the new Happy session to the forked Claude UUID up
            // front so the metadata is consistent the moment the app
            // opens this session — even before the SDK's hook callback
            // fires.
            session.updateMetadata((meta) => ({ ...meta, claudeSessionId: forkClaudeSessionId }));
            // B-531: the replay above is only QUEUED. Tell `spawn --fork
            // --prompt` (waiting on metadata.forkBackfill) once the server has
            // given every replayed message its seq — not before, or the
            // prompt lands inside the history. Off the startup path.
            void publishForkBackfillWhenCommitted(session, { count: backfilled })
                .then((published) => logger.debug(`[FORK BACKFILL] ${published ? 'Committed' : 'Session closed before commit of'} ${backfilled} replayed messages`));
        } catch (error) {
            logger.debug(`[FORK BACKFILL] Failed to read ${jsonlPath}:`, error);
            // Nothing to order against — release the waiting CLI now.
            void publishForkBackfillWhenCommitted(session, { count: 0, failed: true });
        }
    }

    // Ring buffer of user prompts that just arrived from the app via the
    // legacy `sentFrom: 'web'` channel. The remote-mode session scanner
    // (started below) walks the on-disk Claude JSONL looking for prompts
    // that landed in the file but never reached the server — i.e. the
    // ones the user typed in a `claude --resume <id>` terminal sitting
    // alongside this Happy session. App-sent prompts also land in the
    // JSONL once the SDK writes them, so we'd double-forward them
    // without this dedupe. Match by content within a short time window;
    // entries older than 5 minutes roll off so unrelated future prompts
    // with identical text still get through from the terminal side.
    const recentAppPromptsMaxAgeMs = 5 * 60 * 1000;
    const recentAppPrompts: Array<{ text: string; addedAt: number }> = [];
    /**
     * The single normalisation both sides of the dedupe go through (B-355).
     *
     * Trimming has to happen on BOTH sides or not at all: the manifest branch
     * used to trim and the plain branch didn't, so a prompt with trailing
     * whitespace (MCP `sessions_send`, webhooks and the Tanka bridge don't go
     * through the composer's `text.trim()`) missed the dedupe and produced a
     * duplicate bubble. Stripping the manifest is belt-and-braces now that
     * `onPromptFinalized` records the post-augmentation string, but it keeps
     * the comparison correct if a future path records the pre-augmentation one.
     */
    const promptDedupeKey = (text: string): string => stripAttachmentManifest(text).trim();
    const recordAppPrompt = (text: string) => {
        const now = Date.now();
        recentAppPrompts.push({ text: promptDedupeKey(text), addedAt: now });
        const cutoff = now - recentAppPromptsMaxAgeMs;
        while (recentAppPrompts.length > 0 && recentAppPrompts[0].addedAt < cutoff) {
            recentAppPrompts.shift();
        }
    };
    const consumeAppPrompt = (text: string): boolean => {
        const cutoff = Date.now() - recentAppPromptsMaxAgeMs;
        const key = promptDedupeKey(text);
        for (let i = 0; i < recentAppPrompts.length; i++) {
            const entry = recentAppPrompts[i];
            if (entry.addedAt < cutoff) continue;
            if (entry.text === key) {
                recentAppPrompts.splice(i, 1);
                return true;
            }
        }
        return false;
    };

    let currentRunMode: 'local' | 'remote' = options.startingMode ?? 'local';

    // Auto-title generator (LLM bypass — independent of the change_title MCP
    // tool). Self-gates so only the first user message of a title-less session
    // triggers a one-shot `claude -p --model haiku` call; fire-and-forget.
    const titleGenerator = new TitleGenerator(session);

    // Task Board V2 analyzer (LLM bypass, same contract as titleGenerator).
    // Opt-in via machine-local settings (`boardLlm: true` in
    // ~/.happy/settings.json) — the synced web settings blob is client-side
    // encrypted, so the CLI cannot read a synced toggle. Disabled = all
    // methods are no-ops; nothing is spawned and no tokens are burned.
    // B-132: 自报水位在这里创建，analyzer 与 MCP server 共享同一个对象
    // （两者都活在本 session 进程里，所以不需要落文件）。
    const boardSelfReport = createSelfReportState();
    const boardAnalyzer = new BoardAnalyzer(session, {
        enabled: settings?.boardLlm === true,
        selfReportState: boardSelfReport,
        fetchTasks: async (): Promise<BoardTaskRef[] | null> => {
            // Board task titles live in account KV `vh.board-tasks.v1` as plain
            // base64 JSON (same non-e2e convention as `vh.terminal-sessions`).
            const item = await api.kvGet('vh.board-tasks.v1');
            if (!item) return null;
            try {
                const parsed = JSON.parse(Buffer.from(item.value, 'base64').toString('utf8')) as {
                    tasks?: Array<{ id?: unknown; title?: unknown; status?: unknown }>
                };
                if (!Array.isArray(parsed.tasks)) return null;
                return parsed.tasks
                    .filter((t) => typeof t?.id === 'string' && typeof t?.title === 'string' && t.status === 'open')
                    .map((t) => ({ id: t.id as string, title: t.title as string }));
            } catch {
                return null;
            }
        },
        rateLimiter: new FileRateLimiter(resolve(configuration.happyHomeDir, 'board-analyzer-rate.json')),
    });
    // Passive taps: raw Claude lines (assistant tail + TodoWrite snapshots)
    // and turn ends. Both listeners are cheap and swallow their own errors.
    session.on('claude-session-message', (body) => boardAnalyzer.noteClaudeMessage(body));
    session.on('turn-ended', () => boardAnalyzer.onTurnEnd());
    // B-497: every Edit/Write/MultiEdit/NotebookEdit call goes to the daemon's
    // conflict table (same tap, remote SDK and local scanner alike). Throttled
    // per path, fire-and-forget; an old daemon just ignores it.
    const editThrottle = new EditReportThrottle();
    session.on('claude-session-message', (body) => {
        try {
            for (const edit of editThrottle.take(extractClaudeEditPaths(body))) {
                reportSessionEditToDaemon({ sessionId: response.id, path: edit.path, tool: edit.tool, cwd: workingDirectory, ...(edit.at !== undefined ? { at: edit.at } : {}) });
            }
        } catch (error) {
            logger.debug('[START] edit report failed:', error);
        }
    });
    // B-497: let `very-happy sessions message|peers` run from this session's
    // shell identify the session. A DEDICATED variable: HAPPY_SESSION_ID would
    // also switch `very-happy teams …` in that shell to session identity and
    // refuse `teams permissions` (teams/permissions.ts) — not this feature's call.
    options = { ...options, claudeEnvVars: { ...options.claudeEnvVars, VH_PEER_SESSION_ID: response.id } };

    // B-850a (supersedes B-794's provider binding): this session's account
    // (agentProfiles/). It rewrites THIS wrapper's env before any Claude child
    // exists, so only this session moves; an unbound session keeps today's env.
    // Subscription → CLAUDE_CODE_OAUTH_TOKEN, API → apiKeyHelper in our
    // --settings file: neither reaches Bash, hooks or stdio MCP (spec §实测).
    // A binding that cannot be honoured is reported and every turn refused —
    // never a silent run on the machine login (Owner Q3), never a crash (a
    // crash would archive the session).
    let account: WrapperAccount;
    try {
        account = loadWrapperAccount(configuration.happyHomeDir, response.id, spawnAccountId);
    } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        logger.debug(`[START] B-850a account resolution failed: ${reason}`);
        account = spawnAccountId
            ? { profile: { id: spawnAccountId, label: spawnAccountId, kind: 'unknown', status: 'unavailable', reason: 'error' }, settings: {}, unavailable: true, notices: [`Account "${spawnAccountId}" could not be loaded: ${reason}`], cleanup: () => {} }
            : { profile: null, settings: {}, unavailable: false, notices: [], cleanup: () => {} };
    }
    // B-980: tag this session's model requests when the instance config asks for its gateway.
    await startModelRequestTagging({ session, credentials, account, workingDirectory, claudeEnvVars: options.claudeEnvVars });
    const providerPinnedModel: string | undefined = account.pinnedModel;
    if (providerPinnedModel) options = { ...options, model: providerPinnedModel };
    logger.debug(`[START] B-850a account: ${account.profile ? `${account.profile.id} ${account.profile.kind} ${account.profile.status}` : 'machine login'}`);
    session.updateMetadata((current) => ({ ...current, agentProfile: account.profile }));
    for (const notice of account.notices) {
        session.sendSessionEvent({ type: 'message', message: notice, kind: account.unavailable ? 'agent-profile-unavailable' : 'agent-profile-warning' });
    }

    // Remote-mode session scanner: catches user-typed prompts that
    // appeared in the Claude JSONL while we weren't looking — typically
    // because the user opened `claude --resume <id>` in a terminal next
    // to the running Happy session. SDK-emitted assistant + tool_result
    // user messages keep flowing through the existing sdkToLogConverter
    // pipeline; the scanner here only forwards things that pipeline
    // can't see.
    const initialScannerSessionId = forkClaudeSessionId
        ?? (metadata.claudeSessionId ?? null);
    // B-551: transcript paths Claude reported through the SessionStart hook,
    // preferred by every scanner of this wrapper over the cwd-derived guess.
    const transcriptPathHints = new TranscriptPathHints();
    const remoteScanner = await createSessionScanner({
        sessionId: initialScannerSessionId,
        workingDirectory,
        transcriptPathHints,
        onMessage: (raw) => {
            if (currentRunMode !== 'remote') return;
            // Only user-typed prompts. SDK pipeline owns assistant and
            // tool_result-bearing user messages.
            if (raw.type !== 'user') return;
            if ((raw as any).isSidechain) return;
            const content = (raw as any).message?.content;
            if (typeof content !== 'string') return;
            // Drop empty / whitespace-only lines.
            if (content.trim().length === 0) return;
            // App-sent prompts will show up here because the SDK
            // writes them to the JSONL — dedupe by content.
            if (consumeAppPrompt(content)) return;
            // Local path (user-typed prompt in `claude --resume <id>`):
            // attempt auto-title on the first such prompt.
            titleGenerator.maybeGenerate(content);
            boardAnalyzer.noteUserMessage(content);
            session.sendClaudeSessionMessage(raw);
        },
    });

    // Start Happy MCP server (assistant variant additionally registers the
    // machine management tool surface — see assistant/assistantTools.ts)
    // B-916c: the main agent (assistant variant outside any team) gets gate 1
    // (outbound denylist), gate 2 (risk → decision card) and its skill segment.
    const mainAgent = isAssistantVariant && !process.env.VH_TEAM_SCOPE_FILE ? await prepareMainAgentForSession(api, session, credentials) : undefined;
    // B-924g: the gate-1 / gate-2 cards' owner choices are run by the wrapper (systemCardChoice.ts).
    if (mainAgent) registerSystemCardRunner('gates', mainAgent.boardChoice);
    const initialRemoteArgs = parseClaudeRemoteArgs(options.claudeArgs, { env: claudeEnv });
    const happyServer = await startHappyServer(session, { assistant: isAssistantVariant, mainAgent, selfReportState: boardSelfReport, mcpProfile: initialRemoteArgs.mcpProfile, push: { sendAttention: (input) => api.push().sendAttention(input) } });
    logger.debug(`[START] Happy MCP server started at ${happyServer.url}`);

    // Variable to track current session instance (updated via onSessionReady callback)
    // Used by hook server to notify Session when Claude changes session ID
    let currentSession: Session | null = null;

    // B-515: SessionStart hooks from a warm (prewarmed, not yet adopted)
    // Claude process arrive tagged `?source=prewarm-…` and are ignored until
    // that process is adopted — see claudePrewarm.ts.
    const prewarmHookGate = new PrewarmHookGate();

    // Tell the remote scanner which JSONL to watch. Every path that learns a
    // Claude session id comes through here — the SessionStart hook AND the
    // system/init path (Session.onSessionFound → callback below; before B-515
    // the init path never told the scanner, B-355). Deduped: both paths
    // usually report the same id.
    let scannerAnnouncedSessionId: string | null = null;
    const announceSessionToScanner = (sessionId: string) => {
        if (sessionId === scannerAnnouncedSessionId) return;
        scannerAnnouncedSessionId = sessionId;
        // In remote mode every user prompt arrives via the SDK or the
        // app channel — both of which already deliver their messages
        // to the server before they hit disk. Anything the scanner
        // finds in the JSONL at the moment it learns the session id
        // is therefore already on the server; treating it as fresh
        // (the previous behavior) replayed the whole history back to
        // the chat on reconnect. The scanner's real job is forwarding
        // *future* JSONL writes from a parallel `claude --resume`
        // terminal, which the file watcher will pick up.
        void Promise.resolve(remoteScanner.onNewSession(sessionId, { treatExistingAsProcessed: true }))
            .catch((error) => logger.debug('[START] remote scanner onNewSession failed:', error));
    };

    // Start Hook server for receiving Claude session notifications
    const hookServer = await startHookServer({
        onSessionHook: (sessionId, data, hookMeta) => {
            if (!prewarmHookGate.accepts(hookMeta?.source)) {
                logger.debug(`[START] Session hook from an unadopted warm Claude process ignored (${hookMeta?.source})`);
                return;
            }
            logger.debug(`[START] Session hook received: ${sessionId}`, contentLogMetadata(data));

            // B-551: record Claude's own transcript path BEFORE anyone is told
            // about the id, so the scanners' first read already uses it.
            transcriptPathHints.note(sessionId, data.transcript_path);

            // Tell the remote scanner about this sessionId so it knows
            // which JSONL to watch (and so it can fire onNewSession for
            // claude --resume hand-offs that mint a fresh session id).
            announceSessionToScanner(sessionId);

            // Update session ID in the Session instance
            if (currentSession) {
                const previousSessionId = currentSession.sessionId;
                if (previousSessionId !== sessionId) {
                    logger.debug(`[START] Claude session ID changed: ${previousSessionId} -> ${sessionId}`);
                    currentSession.onSessionFound(sessionId);
                }
            }
        }
    });
    logger.debug(`[START] Hook server started on port ${hookServer.port}`);

    // Generate hook settings file for Claude
    const hookSettingsPath = generateHookSettingsFile(hookServer.port, undefined, withTaggedBaseUrl(account.settings, 'conversation'));
    logger.debug(`[START] Generated hook settings file: ${hookSettingsPath}`);

    // Print log file path
    const logPath = logger.logFilePath;
    logger.infoDeveloper(`Session: ${response.id}`);
    logger.infoDeveloper(`Logs: ${logPath}`);

    // Set initial agent state
    session.updateAgentState((currentState) => ({
        ...currentState,
        controlledByUser: options.startingMode !== 'remote'
    }));

    // Import MessageQueue2 and create message queue
    const messageQueue = new MessageQueue2<EnhancedMode>(claudeModeHash);
    // B-509: the server-side prompt queue drains through this process only
    // when its own input queue is empty AND the runner is blocked waiting for
    // the next message (= the turn is over, nothing parked, nothing pending).
    const promptQueueDrain = session.attachPromptQueueDrain({
        isIdle: () => messageQueue.size() === 0 && messageQueue.isWaiting(),
    });
    messageQueue.setOnWait(() => promptQueueDrain.onIdle());
    // B-332: every item the queue destroys on its own (`/clear`/`/compact`
    // via pushIsolateAndClear, local-mode abort via reset) gets a tombstone, so
    // the web stops showing it as 「排队中」 and later as delivered. Items
    // without a sourceId (CLI-internal pushes) have no web counterpart to mark.
    messageQueue.setOnDiscard((entries) => {
        const byReason = new Map<QueueDiscardEntry['reason'], string[]>();
        for (const entry of entries) {
            if (!entry.sourceId) continue;
            const list = byReason.get(entry.reason) ?? [];
            list.push(entry.sourceId);
            byReason.set(entry.reason, list);
        }
        for (const [reason, keys] of byReason) session.sendQueueCancelReason(keys, reason);
    });

    session.rpcHandlerManager.registerHandler<
        { localKey?: unknown; text?: unknown },
        { removed: boolean }
    >('cancelQueuedMessage', async (params) => ({
        removed: messageQueue.cancelPending(
            typeof params?.localKey === 'string' ? params.localKey : undefined,
            typeof params?.text === 'string' ? params.text : undefined,
        ),
    }));

    // Forward messages to the queue
    // Permission modes: Use the unified 7-mode type, mapping happens at SDK boundary in claudeRemote.ts
    let currentPermissionMode: PermissionMode | undefined = initialPermissionMode;
    // Single writer for the published effective mode. Every path that moves
    // the mode (message meta, live/idle RPC, plan approval) goes through here
    // so session.metadata.permissionMode never disagrees with what
    // canUseTool enforces.
    let publishedPermissionMode: string = mapToClaudeMode(initialPermissionMode ?? 'default');
    const publishPermissionMode = (mode: PermissionMode | undefined) => {
        currentPermissionMode = mode;
        const published = mapToClaudeMode(mode ?? 'default');
        if (published === publishedPermissionMode) return;
        publishedPermissionMode = published;
        session.updateMetadata((meta) => ({ ...meta, permissionMode: published }));
    };
    // B-262 batch 2 (B2): the SDK's system/init verdict is the truth the web
    // displays. If settings vetoed our request, publish what Claude Code will
    // really do and say so in the log; the local enforcer keeps the intent so a
    // later explicit switch re-publishes normally.
    const publishEffectivePermissionMode = (effective: string) => {
        const decision = reconcilePublishedPermissionMode({
            intent: mapToClaudeMode(currentPermissionMode ?? 'default'),
            published: publishedPermissionMode,
            effective,
        });
        if (!decision) return;
        if (decision.mismatch) {
            logger.warn(`[loop] Claude Code enforces permission mode '${effective}' but this process asked for '${mapToClaudeMode(currentPermissionMode ?? 'default')}' — check ~/.claude settings (permissions.deny/ask/defaultMode/disableBypassPermissionsMode). Publishing the effective mode.`);
        }
        if (decision.publish !== publishedPermissionMode) {
            publishedPermissionMode = decision.publish;
            session.updateMetadata((meta) => ({ ...meta, permissionMode: decision.publish }));
        }
    };
    // B-262 batch 2 (B4): a message's meta.permissionMode is a snapshot from
    // when the client enqueued it. An explicit switch (RPC / approval) that
    // happened AFTER that snapshot is newer and must not be undone by it.
    let lastExplicitModeSwitchAt = 0;
    // B-849b: a resume restores the session's recorded model over the spawn
    // args (null = machine default); a fresh spawn starts on its args.
    let currentModel: string | undefined = restoredRun?.model !== undefined ? (restoredRun.model ?? undefined) : options.model ?? DEFAULT_CLAUDE_MODEL; // Track current model state
    let currentFallbackModel: string | undefined = undefined; // Track current fallback model
    let currentCustomSystemPrompt: string | undefined = undefined; // Track current custom system prompt
    let currentAppendSystemPrompt: string | undefined = undefined; // Track current append system prompt
    let currentAllowedTools: string[] | undefined = undefined; // Track current allowed tools
    // B-063: assistant (dispatcher) sessions have the mutating built-ins
    // hard-denied — see assistant/dispatcherTools.ts.
    let currentDisallowedTools: string[] | undefined = withAssistantDenylist(undefined, isAssistantVariant);
    // B-911: a restart of a wrapper that recorded no effort intent (≤0.2.190) carries what it was running.
    const restartEffort = takeRestartEffort(process.env);
    let currentEffort: 'low' | 'medium' | 'high' | 'xhigh' | 'max' | undefined = restoredClaudeEffort(restoredRun?.effort) ?? (restoredRun?.effort === undefined ? restartEffort ?? undefined : undefined) ?? DEFAULT_CLAUDE_EFFORT; // Track current Claude effort (thinking depth)
    if (restoredRun) logger.debug(`[START] Restored run intent: model=${currentModel ?? 'default'} effort=${currentEffort ?? 'default'}`);

    // B-283 `/btw` side questions: answered by a separate single-turn query that
    // forks the live Claude session. Registered here (not in the launcher) so
    // it works in both modes and sees the process-level model selection.
    // Context source is the LIVE id only: server metadata keeps the pre-/clear
    // id, and a reported-but-not-yet-written transcript must fall back to
    // "no context" (same guard the main resume path uses) instead of a raw
    // SDK "No conversation found" failure.
    registerSideQuestionHandler(session.rpcHandlerManager, {
        getClaudeSessionId: () => {
            const id = currentSession?.sessionId ?? null;
            return id && claudeCheckSession(id, workingDirectory) ? id : null;
        },
        getModel: () => currentModel,
        cwd: workingDirectory,
        getEnv: () => options.claudeEnvVars,
        settingsPath: writeSideQuestionSettingsFile(configuration.happyHomeDir, withTaggedBaseUrl(account.settings, 'other')),
        // B-482: in remote mode the launcher parks the live Query's /btw entry
        // on the session while the Query is alive; local mode never sets it.
        getLiveQuery: () => currentSession?.getSideQuestionLive() ?? null,
        getMainStatus: () => describePendingApprovals(session.getAgentState()?.requests),
    });

    const resetCurrentModeDefaults = () => {
        // permissionMode deliberately survives an abort: the user's latest
        // selection is process state, not a per-turn override. B-849b: so do
        // the model and the effort — they are the session's recorded intent,
        // and every device keeps showing them after a Stop.
        currentFallbackModel = undefined;
        currentCustomSystemPrompt = undefined;
        currentAppendSystemPrompt = undefined;
        currentAllowedTools = undefined;
        currentDisallowedTools = withAssistantDenylist(undefined, isAssistantVariant);
        logger.debug('[loop] Reset current mode defaults after abort');
    };

    // B-849b: a picker change lands now, not with the next message — every
    // device sees it, and a message without meta runs it.
    registerRunIntentRpc(session.rpcHandlerManager, session, (request) => {
        const resolved = resolveMessageMode(currentModeState(), request as MessageMeta, { sandboxEnabled, isAssistantVariant, staleModeSnapshot: true, pinnedModel: providerPinnedModel });
        currentModel = resolved.next.model;
        currentEffort = resolved.next.effort;
        logger.debug(`[loop] Run intent set: model=${currentModel ?? 'default'} effort=${currentEffort ?? 'default'}`);
        // B-849b2: an effort Claude cannot take kept the current one; not recorded.
        return { facts: { stickyModel: currentModel ?? null }, effortRefused: resolved.ignoredEffort !== undefined };
    });

    const currentModeState = () => ({
        permissionMode: currentPermissionMode,
        model: currentModel,
        fallbackModel: currentFallbackModel,
        customSystemPrompt: currentCustomSystemPrompt,
        appendSystemPrompt: currentAppendSystemPrompt,
        allowedTools: currentAllowedTools,
        disallowedTools: currentDisallowedTools,
        effort: currentEffort,
    });

    // B-515 phase 1: Claude prewarm. The prediction for the first message is
    // the CLI's own state plus what the last web first message of an eligible
    // session on this machine carried (appendSystemPrompt — a constant that
    // only changes on a web deploy — and the web's effort default), cached
    // under HAPPY_HOME_DIR. Without a cache there is no prewarm.
    const prewarmCachePath = prewarmCacheFile(configuration.happyHomeDir);
    let prewarmCache = readPrewarmCache(prewarmCachePath);
    const prewarmSessionInput = {
        env: { ...process.env, ...prewarmSpawnEnv },
        startedBy: options.startedBy,
        startingMode: options.startingMode,
        claudeArgs: options.claudeArgs,
        reconnect: reconnectRequested,
        setting: settings?.claudePrewarm,
    };
    const prewarmCtx = () => ({ sandboxEnabled, isAssistantVariant, staleModeSnapshot: false, pinnedModel: providerPinnedModel });
    const predictFirstMessageMode = () => prewarmCache
        ? resolveMessageMode(currentModeState(), prewarmPredictionMeta(prewarmCache), prewarmCtx()).mode
        : null;
    /**
     * Only an eligible session's FIRST message, and only when it came from the
     * web, may teach the cache — assistant/teams/automation/CLI traffic would
     * poison the prediction. Also scores the prediction (hit/miss) whether or
     * not a warm process ran, so an auto-disabled machine re-enables itself as
     * soon as a prediction would have hit.
     */
    let firstMessageScored = false;
    const scoreFirstMessage = (meta: MessageMeta | undefined, predicted: EnhancedMode | null, actual: EnhancedMode) => {
        if (firstMessageScored) return;
        firstMessageScored = true;
        if (meta?.sentFrom !== 'web') return;
        if (!claudePrewarmSessionEligibility({ ...prewarmSessionInput, env: { ...process.env, ...prewarmSpawnEnv } }).eligible) return;
        const { outcome, next } = evaluatePrewarmPrediction({ predicted, actual, meta, previous: prewarmCache });
        logger.debug(`[CLAUDE PREWARM] prediction ${outcome}${next ? ` consecutiveMisses=${next.consecutiveMisses}` : ''}`);
        if (next && writePrewarmCache(prewarmCachePath, next)) prewarmCache = next;
    };
    let userMessageSeen = false;
    const prewarmTagFiles = new Set<string>();
    const createPrewarm = () => {
        // B-850a: an unusable account would only prewarm a process that 401s.
        if (account.unavailable) return null;
        const eligibility = claudePrewarmEligibility({
            ...prewarmSessionInput,
            env: { ...process.env, ...prewarmSpawnEnv },
            cache: prewarmCache,
        });
        if (!eligibility.eligible) {
            logger.debug(formatPrewarmLine('skipped', eligibility.reason));
            return null;
        }
        // A message is already on its way: a warm process would only race it.
        if (userMessageSeen) {
            logger.debug(formatPrewarmLine('skipped', 'message-already-received'));
            return null;
        }
        const slot = acquirePrewarmSlot(prewarmSlotDir(configuration.happyHomeDir));
        if (!slot) {
            logger.debug(formatPrewarmLine('skipped', 'concurrency-limit'));
            return null;
        }
        const predicted = predictFirstMessageMode();
        if (!predicted) {
            slot.release();
            return null;
        }
        const tag = prewarmHookGate.newTag();
        let tagHookSettingsPath: string;
        try {
            tagHookSettingsPath = generateHookSettingsFile(hookServer.port, tag, withTaggedBaseUrl(account.settings, 'conversation'));
        } catch (error) {
            slot.release();
            logger.debug(formatPrewarmLine('skipped', 'hook-settings'));
            return null;
        }
        prewarmTagFiles.add(tagHookSettingsPath);
        return createClaudePrewarmLease({
            mode: predicted,
            hookSettingsPath: tagHookSettingsPath,
            tag,
            gate: prewarmHookGate,
            slot,
            // Only removed on discard: an adopted process keeps reading its
            // settings file (later SessionStart events, e.g. /compact); it goes
            // with the other hook files at exit.
            cleanupHookSettings: () => {
                cleanupHookSettingsFile(tagHookSettingsPath);
                prewarmTagFiles.delete(tagHookSettingsPath);
            },
            log: (line) => logger.debug(line),
        });
    };
    const cleanupPrewarm = () => {
        disposeAllClaudePrewarms('shutdown');
        for (const file of prewarmTagFiles) cleanupHookSettingsFile(file);
        prewarmTagFiles.clear();
    };

    // Handle file events — each download promise resolves to its own decoded
    // attachment (or null). drainAttachmentsForUserMessage on the next text
    // claims the in-flight set atomically; later file events go into a fresh
    // bucket bound to the next message — no shared push-array between batches.
    session.onFileEvent((fileEvent) => {
        const ev = fileEvent.content.data.ev;
        logger.debug(`[loop] File event received: ${ev.name} (${ev.size} bytes, ref: ${ev.ref})`);
        // B-961b: a ref this machine already staged (an edit / retry re-sends
        // it) reuses the staged copy instead of downloading it again.
        const downloadPromise = resolveFileEventAttachment({
            happyHomeDir: configuration.happyHomeDir,
            sessionId: session.sessionId,
            download: (ref) => session.downloadAndDecryptAttachment(ref),
        }, {
            ref: ev.ref,
            name: ev.name,
            ...(ev.mimeType ? { mimeType: ev.mimeType } : {}),
        }).then((resolved) => {
            if (!resolved) logger.debug(`[loop] Failed to resolve attachment: ${ev.name}`);
            else logger.debug(`[loop] Attachment ready: ${ev.name}${resolved.path ? ' (staged copy)' : ''}`);
            return resolved;
        });
        session.trackAttachmentDownload(downloadPromise);
    });

    session.onUserMessage(async (message) => {
        userMessageSeen = true;

        // B-850a: bound to an account that cannot run — the message is marked
        // not run (「未执行」, put back into the composer) instead of going to
        // Claude on the machine login.
        if (account.unavailable && account.profile) {
            if (message.localKey) session.sendQueueCancelReason([message.localKey], 'failed');
            session.sendSessionEvent({ type: 'message', message: account.notices[0] ?? `Account "${account.profile.label}" is unavailable.`, kind: 'agent-profile-unavailable' });
            return;
        }

        // NOTE: the JSONL-scanner dedupe is NOT stamped here any more (B-355).
        // What the SDK writes to disk is the FINALISED prompt: the queue batches
        // same-mode messages with `join('\n')` (MessageQueue2.collectBatch) and
        // the remote launcher appends the attachment manifest afterwards, so a
        // per-message stamp taken here missed the dedupe for every batch of ≥2
        // and for every message carrying an attachment — each one came back as a
        // duplicate bubble. `loop({ onPromptFinalized })` stamps the real string.
        if (message?.content?.text) {
            // Remote path (prompt sent from the app/web): attempt auto-title
            // on the first message of a title-less session. Fire-and-forget.
            titleGenerator.maybeGenerate(message.content.text);
            boardAnalyzer.noteUserMessage(message.content.text);
        }

        // Claim every file attachment that arrived strictly before this text.
        // New file events from this point on belong to the next user message.
        const attachmentsForThisMessage = await session.drainAttachmentsForUserMessage();

        // B-515: one pure resolver (claude/messageMode.ts) — the prewarm
        // predicts the first message's mode with the same function.
        const messageCreatedAt = (message as { createdAt?: number }).createdAt;
        const staleModeSnapshot = message.meta?.permissionMode !== undefined
            && typeof messageCreatedAt === 'number'
            && messageCreatedAt < lastExplicitModeSwitchAt;
        if (staleModeSnapshot) {
            logger.debug(`[loop] Ignoring stale meta.permissionMode=${message.meta?.permissionMode} (message ${messageCreatedAt} predates explicit switch ${lastExplicitModeSwitchAt}); keeping ${currentPermissionMode}`);
        }
        const previousPermissionMode = currentPermissionMode;
        const predictedFirstMode = firstMessageScored ? null : predictFirstMessageMode();
        const resolved = resolveMessageMode(currentModeState(), message.meta, { sandboxEnabled, isAssistantVariant, staleModeSnapshot, pinnedModel: providerPinnedModel });
        if ('publishPermissionMode' in resolved) {
            publishPermissionMode(resolved.publishPermissionMode);
            const ignoredDefaultDowngrade =
                (previousPermissionMode === 'bypassPermissions' || previousPermissionMode === 'yolo')
                && message.meta?.permissionMode === 'default'
                && currentPermissionMode === previousPermissionMode;
            logger.debug(ignoredDefaultDowngrade
                ? `[loop] Ignoring permission mode downgrade from ${previousPermissionMode} to default`
                : `[loop] Permission mode updated from user message to: ${currentPermissionMode}`);
        }
        // B-883b: following latest on a machine known to refuse 1M runs the plain id.
        const refusedLongContext = withoutRefusedLongContext(resolved.mode.model, messageModelIntent(message.meta, session.getMetadata()?.modelIntent), session.getMetadata()?.longContextUnsupported ?? longContextVerdict());
        if (refusedLongContext !== resolved.mode.model) {
            logger.debug(`[loop] ${resolved.mode.model} follows latest on a machine without 1M context; running ${refusedLongContext}`);
            resolved.mode.model = refusedLongContext;
            resolved.next.model = refusedLongContext;
        }
        currentModel = resolved.next.model;
        currentFallbackModel = resolved.next.fallbackModel;
        currentCustomSystemPrompt = resolved.next.customSystemPrompt;
        currentAppendSystemPrompt = resolved.next.appendSystemPrompt;
        currentAllowedTools = resolved.next.allowedTools;
        currentDisallowedTools = resolved.next.disallowedTools;
        currentEffort = resolved.next.effort;
        if (resolved.ignoredEffort !== undefined) {
            logger.debug(`[loop] Ignoring invalid effort from user message: ${resolved.ignoredEffort}`);
        }
        // B-849b: the choice this message carried becomes the session's intent.
        // B-849b2 (QA28 P2-4): an ignored effort is not the session's choice.
        recordRunIntents(session, resolved.ignoredEffort !== undefined ? withoutEffort(message.meta) : message.meta, { stickyModel: currentModel ?? null });
        logger.debug(`[loop] Message mode: permission=${resolved.mode.permissionMode} model=${resolved.mode.model || 'default'} effort=${resolved.mode.effort ?? 'default'} appendSystemPrompt=${resolved.mode.appendSystemPrompt ? 'set' : 'none'} customSystemPrompt=${resolved.mode.customSystemPrompt ? 'set' : 'none'}`);
        // B-515: score the prediction and teach the cache (first web message
        // of an eligible session only).
        scoreFirstMessage(message.meta, predictedFirstMode, resolved.mode);
        const resolvedMode = resolved.mode;

        // Check for special commands before processing
        const specialCommand = parseSpecialCommand(message.content.text);

        if (specialCommand.type === 'compact') {
            logger.debug('[start] Detected /compact command');
            const enhancedMode: EnhancedMode = resolvedMode;
            messageQueue.pushIsolateAndClear(specialCommand.originalMessage || message.content.text, enhancedMode, attachmentsForThisMessage, message.localKey);
            logger.debug('[start] /compact command pushed to queue:', {
                ...contentLogMetadata(message.content.text),
                attachmentCount: attachmentsForThisMessage?.length ?? 0,
                hasMetadata: Boolean(message.meta),
            });
            return;
        }

        if (specialCommand.type === 'clear') {
            logger.debug('[start] Detected /clear command');
            const enhancedMode: EnhancedMode = resolvedMode;
            messageQueue.pushIsolateAndClear(specialCommand.originalMessage || message.content.text, enhancedMode, attachmentsForThisMessage, message.localKey);
            logger.debug('[start] /clear command pushed to queue:', {
                ...contentLogMetadata(message.content.text),
                attachmentCount: attachmentsForThisMessage?.length ?? 0,
                hasMetadata: Boolean(message.meta),
            });
            return;
        }

        if (specialCommand.type === 'mcp' || specialCommand.type === 'skills') {
            // In local mode, let Claude Code handle these commands natively
            if (currentRunMode === 'local') {
                logger.debug(`[start] /${specialCommand.type} in local mode — passing through to Claude Code`);
            } else {
                logger.debug(`[start] Detected /${specialCommand.type} command in remote mode`);
                const metadata = session.getMetadata();
                let responseText: string;

                if (specialCommand.type === 'mcp') {
                    const servers = metadata?.mcpServers;
                    if (servers && servers.length > 0) {
                        responseText = '**MCP Servers**\n\n' + servers.map(s => `- **${s.name}** — ${s.status}`).join('\n');
                    } else {
                        responseText = 'No MCP servers configured. Session may still be initializing — try again after sending a message.';
                    }
                } else {
                    const skills = metadata?.skills ?? metadata?.slashCommands;
                    if (skills && skills.length > 0) {
                        responseText = '**Available Skills**\n\n' + skills.map(s => `- /${s}`).join('\n');
                    } else {
                        responseText = 'No skills available. Session may still be initializing — try again after sending a message.';
                    }
                }

                session.sendClaudeSessionMessage({
                    type: 'assistant',
                    uuid: randomUUID(),
                    parentUuid: null,
                    isSidechain: false,
                    sessionId: session.sessionId || 'unknown',
                    timestamp: new Date().toISOString(),
                    message: {
                        role: 'assistant',
                        model: 'system',
                        content: [{ type: 'text', text: responseText }],
                    },
                } as any);
                return;
            }
        }

        // Push with resolved permission mode, model, system prompts, and tools
        const enhancedMode: EnhancedMode = resolvedMode;
        // B-924d: the main agent's model sees who sent a prompt that is not the owner's (a marked block);
        // the server copy and the Web keep the original text. Same per-prompt verdict as the turn tracker.
        const routedLocalId = typeof session.routedLocalIdOf === 'function' ? session.routedLocalIdOf(message) : message.localKey;
        // B-924g (QA-T P2-2): an owner choice on a system card is carried out here (the gate runs the bound call);
        // the model gets the system receipt instead of the card text (systemCardChoice.ts).
        const systemText = mainAgent ? await systemCardPromptText(routedLocalId, (line) => logger.debug(line)) : null;
        const modelText = systemText ?? mainAgentPromptText(Boolean(mainAgent), message.content.text, routedLocalId, message.meta);

        // B-940: another session's message (session message, edit-conflict
        // notice) never reaches the model as the user's (claude/nonUserPrompt.ts).
        const fromPeer = isSessionPeerPrompt(message.meta);
        if (message.meta?.delivery === 'steer' && currentRunMode === 'remote') {
            const accepted = await currentSession?.trySteer({
                message: modelText,
                mode: enhancedMode,
                attachments: attachmentsForThisMessage,
                // B-631: the localKey rides along as the steer's uuid, so Claude
                // Code's command_lifecycle / interrupt receipt can name it when a
                // Stop sweeps it before the model read it.
                localKey: message.localKey,
                ...(fromPeer ? { synthetic: true } : {}),
            }) === true;
            if (accepted) {
                logger.debug('User message steered into current turn:', {
                    ...contentLogMetadata(message.content.text),
                    attachmentCount: attachmentsForThisMessage?.length ?? 0,
                });
                return;
            }
            logger.debug('[start] Steer arrived without a compatible live turn; falling back to queue');
        }

        if (fromPeer) messageQueue.pushNonUser(modelText, enhancedMode, attachmentsForThisMessage, message.localKey);
        else messageQueue.push(modelText, enhancedMode, attachmentsForThisMessage, message.localKey);
        logger.debug(fromPeer ? 'Session-peer message pushed to queue (non-user):' : 'User message pushed to queue:', {
            ...contentLogMetadata(message.content.text),
            attachmentCount: attachmentsForThisMessage?.length ?? 0,
            hasMetadata: Boolean(message.meta),
        })
    });

    // Setup signal handlers for graceful shutdown
    //
    // `archive`: whether to stamp lifecycleState='archived' on the way
    // out. Two reasons we'd want to skip it:
    //   - The user pressed Ctrl-C in their terminal. They almost
    //     certainly want to come back to this session later — pinning
    //     it as `archived` would hide it from the active sessions list
    //     and force them to dig it up by URL just to hit Resume.
    //   - Same for SIGTERM (e.g. the system shutting us down).
    //
    // Browser-side "Archive" is intentionally explicit and DOES want
    // the metadata stamped — it routes through the killSession RPC
    // handler which calls cleanup({ archive: true }).
    //
    // Crashes (uncaughtException / unhandledRejection) keep archiving
    // because the session is genuinely toast at that point.
    //
    // B-505: the intent is decided ONCE. An `offline` exit (SIGTERM from a
    // daemon stop / systemd restart / shutdown) must never be escalated to
    // `archive` by whatever arrives while cleanup is in flight — the server's
    // `session-archive` echo, or teardown noise from the dying SDK child.
    const exitGate = new SessionExitGate();
    let hibernationProbe: HibernationProbe | null = null;
    const cleanup = async (opts: { archive?: boolean; hibernation?: NonNullable<Metadata['hibernation']>; superseded?: boolean } = { archive: true }) => {
        // B-587: a hibernation claimed the gate itself (commitHibernation) before calling here.
        const intent = opts.hibernation ? 'hibernate' as const : exitGate.claim(opts.superseded ? 'superseded' : exitIntentFromArchiveFlag(opts.archive));
        if (intent === null) {
            logger.debug(`[START] Termination (archive=${opts.archive ?? true}) ignored: cleanup already running as ${exitGate.current}`);
            return;
        }
        hibernationProbe?.stop();
        // B-939d: before any await — the launcher starts no new Query and acks nothing pushed from here on.
        currentSession?.beginExit();
        logger.debug(`[START] Received termination signal, cleaning up (archive=${intent === 'archive'})...`);
        // B-509: first thing — never pop another server-queued prompt into a
        // process that is leaving (a popped item is a message the next wrapper
        // will not run; see spec §5 「派发后退出窗口」).
        promptQueueDrain.close();
        // B-515: a warm Claude process never outlives the wrapper.
        cleanupPrewarm();
        // B-634 ①: what runs under this wrapper (Claude Code, its MCP servers,
        // tool commands), snapshotted while it is all still parented here.
        const wrapperTree = snapshotTree(process.pid);

        try {
            if (session) {
                // B-679: an offline exit pins its cursor and routes nothing more
                // (same tick: no record can slip between the two) — everything
                // above it is the next wrapper's to replay, never both.
                // B-940b: what this wrapper received but never handed to Claude
                // Code (its queue; the launcher's parked / held / in-hand
                // prompts) is not dropped with it. An offline exit lists it on
                // the stamp so the next wrapper routes it again (same record,
                // same sender — a session message stays non-user); whatever
                // cannot ride there, and every other exit, gets a tombstone.
                // B-939c: a stored project message routed here has no server record — not handed on or tombstoned; it stays unread
                // on the server and the next wrapper routes it again.
                const exitDisposal = planExitUndelivered(intent, [...messageQueue.pendingSourceIds(), ...(currentSession?.undeliveredSourceIds() ?? [])].filter((id) => !isStoredMessageLocalId(id)), session);
                const exitCursor = intent === 'offline' ? exitCursorStamp(session.messageCursor, Date.now(), exitDisposal.redeliver) : undefined;
                if (exitCursor) session.freezeInbound();
                // B-940c: only for the launcher's log line on a message handed back after this.
                if (currentSession) currentSession.exitDisposed = true;
                if (exitDisposal.redeliver.length > 0) logger.debug(`[START] Exit: ${exitDisposal.redeliver.length} undelivered message(s) handed to the next wrapper via the exit cursor`);
                if (exitDisposal.tombstone.length > 0) {
                    logger.debug(`[START] Exit: ${exitDisposal.tombstone.length} undelivered message(s) marked not delivered (${exitDisposal.reason})`);
                    session.sendQueueCancelReason(exitDisposal.tombstone, exitDisposal.reason);
                }

                // Cleanup session resources (intervals, callbacks)
                currentSession?.cleanup();

                // Server-side lifecycle by intent: `archive` stamps metadata
                // and POSTs /archive (tombstone); `offline` only sends
                // session-end + POST /deactivate, so the row lands exactly
                // where a dropped link leaves it — visible and resumable.
                await settleSessionOnExit(session.sessionId, intent, {
                    updateMetadata: (handler) => session.updateMetadata(handler),
                    updateMetadataAndWait: (handler, timeoutMs) => session.updateMetadataAndWait(handler, timeoutMs),
                    exitCursor,
                    sendSessionDeath: () => session.sendSessionDeath(),
                    archiveSession: (id) => api.archiveSession(id),
                    deactivateSession: (id) => api.deactivateSession(id),
                    log: (message, ...args) => logger.debug(message, ...args),
                });

                // B-864: a superseded client is already closed; nothing it still
                // holds is the successor's to receive.
                if (intent !== 'superseded') await session.flush();
                await session.close();
            }

            // Stop Happy MCP server
            happyServer.stop();

            // Stop Hook server and cleanup settings file
            hookServer.stop();
            cleanupHookSettingsFile(hookSettingsPath);
            account.cleanup();

            // Stop the remote JSONL scanner (file watchers + intervals).
            await remoteScanner.cleanup();

            logger.debug('[START] Cleanup complete, exiting');
            await terminateSurvivors(wrapperTree);
            process.exit(0);
        } catch (error) {
            logger.debug('[START] Error during cleanup:', error);
            await terminateSurvivors(wrapperTree).catch(() => undefined);
            process.exit(1);
        }
    };

    // Handle termination signals — Ctrl-C / SIGTERM are user-initiated
    // exits, treat as "I'll come back to this session later" rather than
    // "archive forever".
    process.on('SIGTERM', () => { void cleanup({ archive: false }); });
    process.on('SIGINT', () => { void cleanup({ archive: false }); });

    // Crashes archive on the way out so the session shows up correctly
    // in the app rather than masquerading as live.
    //
    // EXCEPTION (the "点终止就 archive" bug): a user-initiated abort tears down
    // the SDK query — its in-flight tool calls, MCP transports and the aborted
    // streaming generator can surface a stray rejection AFTER the turn was
    // already cancelled. That is benign teardown noise, not a crash. Treating
    // it as a crash force-archived the whole session (unrecoverable together
    // with a missing transcript). During the short abort window, swallow it:
    // the query stays alive and the session stays usable.
    process.on('uncaughtException', (error) => {
        logger.debug('[START] Uncaught exception:', error);
        if (currentSession?.isAborting()) {
            logger.debug('[START] Uncaught exception during abort teardown — swallowing, not archiving');
            return;
        }
        void cleanup({ archive: true });
    });

    process.on('unhandledRejection', (reason) => {
        logger.debug('[START] Unhandled rejection:', reason);
        if (currentSession?.isAborting()) {
            logger.debug('[START] Unhandled rejection during abort teardown — swallowing, not archiving');
            return;
        }
        void cleanup({ archive: true });
    });

    // Browser-side "Archive" button routes through this RPC and DOES
    // want the metadata stamped — it's the user explicitly choosing to
    // retire the session, not just disconnecting.
    registerKillSessionHandler(session.rpcHandlerManager, () => cleanup({ archive: true }), session);
    // B-864: the server gave this session to a newer wrapper process — stop
    // the agent and leave without touching the session (it is not ours now).
    session.on('superseded', () => { void cleanup({ superseded: true }); });

    // B-587: idle hibernation (spec 2026-10-idle-agent-hibernation). Only a
    // daemon-spawned remote UI session checks in; the daemon decides, this
    // process re-checks its own state at commit and goes offline (never archive).
    let keepAwakeLatch = false;
    const hibernationSnapshot = (): WrapperIdleSnapshot => {
        const agentState = session.getAgentState();
        const current = currentSession as Session | null;
        const meta = session.getMetadata();
        return {
            flavor: 'claude',
            resumable: typeof meta?.claudeSessionId === 'string' && meta.claudeSessionId.length > 0,
            uiSession: options.startedBy === 'daemon' && options.startingMode === 'remote' && agentState?.controlledByUser !== true,
            ...(isAssistantVariant ? { variant: 'assistant' } : {}),
            ...(process.env.HAPPY_SPAWNED_BY ? { spawnedBy: process.env.HAPPY_SPAWNED_BY } : {}),
            ...(meta?.tags ? { tags: meta.tags } : {}),
            keepAwake: (keepAwakeLatch = latchKeepAwake(meta?.keepAwake, keepAwakeLatch)),
            ...(typeof meta?.keepAwake === 'boolean' ? { keepAwakeSetting: meta.keepAwake } : {}),
            thinking: current?.thinking === true,
            queuedInputs: messageQueue.size() + (session.promptQueueHasPending() ? 1 : 0),
            waitingForInput: messageQueue.isWaiting(),
            pendingRequests: Object.keys(agentState?.requests ?? {}).length,
            backgroundTasks: current?.backgroundTasks.length ?? 0,
            scheduledWakeups: current?.scheduledWakeups.pending() ?? 0,
            lastActivityAt: session.lastActivityAt,
            ...(exitGate.current && exitGate.current !== 'hibernate' ? { exiting: true } : {}),
        };
    };
    if (options.startedBy === 'daemon' && options.startingMode === 'remote' && !isAssistantVariant) {
        hibernationProbe = new HibernationProbe({
            checkMs: resolveCheckMs(),
            snapshot: hibernationSnapshot,
            ask: (report) => checkDaemonHibernation({ sessionId: session.sessionId, pid: process.pid, report }),
            commit: (idleMs) => commitHibernation({
                client: session,
                claimExit: () => exitGate.claim('hibernate') !== null,
                exitRequested: () => exitGate.exitRequested,
                markCommitted: () => exitGate.commitHibernate(),
                // Review P1-1: an archive / kill / SIGTERM deferred during the
                // commit window runs now instead of being lost.
                releaseExit: () => {
                    const deferred = exitGate.release('hibernate');
                    if (deferred) void cleanup(deferred === 'superseded' ? { superseded: true } : { archive: deferred === 'archive' });
                },
                recheck: () => evaluateWrapperIdle(hibernationSnapshot(), idleMs, Date.now()),
                idleMs,
                finish: (stamp) => cleanup({ archive: false, hibernation: stamp }),
            }),
            // Review P3-3: the daemon still holds keep-awake but an old web
            // stripped the field — put it back so every web shows it checked.
            onKeepAwakeLatched: () => {
                if (session.getMetadata()?.keepAwake === undefined) session.updateMetadata((m) => (m.keepAwake === undefined ? { ...m, keepAwake: true } : m));
            },
        });
        hibernationProbe.start();
    }
    // B-852: the daemon restarted this session onto new code by itself — say so, quietly.
    const autoUpdated = takeAutoRestartedEvent(process.env, { cliVersion: packageJson.version });
    if (autoUpdated) session.sendSessionEvent(autoUpdated);

    // Create claude loop
    const exitCode = await loop({
        path: workingDirectory,
        model: options.model,
        permissionMode: initialPermissionMode,
        startingMode: options.startingMode,
        messageQueue,
        api,
        allowedTools: happyServer.toolNames.map(toolName => `mcp__happy__${toolName}`),
        onModeChange: (newMode) => {
            currentRunMode = newMode;
            session.sendSessionEvent({ type: 'switch', mode: newMode });
            session.updateAgentState((currentState) => ({
                ...currentState,
                controlledByUser: newMode === 'local'
            }));
        },
        onSessionReady: (sessionInstance) => {
            // Store reference for hook server callback
            currentSession = sessionInstance;
            sessionInstance.longContextPolicy = createLongContextPolicy({ session, storePath: longContextStore, key: longContextStoreKey });
            // B-916c: gate 1 hook + skillRoots mount for the main agent's SDK queries.
            if (mainAgent) sessionInstance.mainAgentGuard = { preToolUse: mainAgent.preToolUse, extraDirectories: mainAgent.extraDirectories, systemPrompt: MAIN_AGENT_PROVENANCE_SYSTEM_PROMPT };
            // B-551: the local launcher's scanner reads the same hints.
            sessionInstance.transcriptPathHints = transcriptPathHints;
            // B-515: the system/init path (an adopted warm process, whose
            // SessionStart hook was ignored) must reach the scanner too.
            sessionInstance.addSessionFoundCallback?.(announceSessionToScanner);
        },
        // B-515: lease for a warm Claude process, taken once by the first
        // remote launch (null when not eligible).
        claudePrewarm: createPrewarm,
        // B-355: remember exactly what the SDK is about to write to the Claude
        // transcript, so the JSONL scanner below recognises it as ours.
        onPromptFinalized: recordAppPrompt,
        onAbort: resetCurrentModeDefaults,
        onPermissionModeChange: (mode) => {
            lastExplicitModeSwitchAt = Date.now();
            publishPermissionMode(mode);
            logger.debug(`[loop] Permission mode updated from session RPC / approval to: ${mode}`);
        },
        onEffectivePermissionMode: (mode) => publishEffectivePermissionMode(mode),
        mcpServers: {
            'happy': {
                type: 'http' as const,
                url: happyServer.url,
            }
        },
        session,
        claudeEnvVars: options.claudeEnvVars,
        claudeArgs: options.claudeArgs,
        sandboxConfig,
        hookSettingsPath,
        jsRuntime: options.jsRuntime
    });

    // B-939d: the launcher returned because the exit cleanup started — that
    // cleanup owns the rest (terminateSurvivors, process.exit); running the
    // normal teardown too would race it.
    if ((currentSession as Session | null)?.exiting) {
        logger.debug('[START] Launcher stopped for the exit cleanup; leaving the exit to it');
        await new Promise<never>(() => { });
    }

    // Cleanup session resources (intervals, callbacks) - prevents memory leak
    // Note: currentSession is set by onSessionReady callback during loop()
    (currentSession as Session | null)?.cleanup();
    cleanupPrewarm();

    // Send session death message
    session.sendSessionDeath();

    // Wait for socket to flush
    logger.debug('Waiting for socket to flush...');
    await session.flush();

    // Close session
    logger.debug('Closing session...');
    await session.close();

    // Stop Happy MCP server
    happyServer.stop();
    logger.debug('Stopped Happy MCP server');

    // Stop Hook server and cleanup settings file
    hookServer.stop();
    cleanupHookSettingsFile(hookSettingsPath);
    account.cleanup();
    logger.debug('Stopped Hook server and cleaned up settings file');

    // Exit with the code from Claude
    process.exit(exitCode);
}

/**
 * B-916c: build the main agent runtime. Gate 1 always holds its defaults; a
 * failure anywhere else leaves gate 2 failing closed (no board → non-none
 * dispatches are refused).
 */
async function prepareMainAgentForSession(api: ApiClient, session: ApiSessionClient, credentials: Credentials) {
    const [{ prepareMainAgent, attentionDispatchBoard, accountCardLang, MAIN_AGENT_GATES_CAPABILITY, MAIN_AGENT_SAFETY_CAPABILITY }, { setAssistantExtraDenied, setAssistantBuiltinsAllowed, assistantBuiltinsAllowedBy }, { sharedAttentionClient }, { runClaudeOneShot, resolveClaudeBinary }, { sessionWebUrl }, { httpKvIo }] = await Promise.all([
        import('@/assistant/gates/setup'),
        import('@/assistant/dispatcherTools'),
        import('@/attention/client'),
        import('@/claude/utils/titleGenerator'),
        import('@/commands/sessionMessage'),
        import('@/assistant/mainAgentPointer'),
    ]);
    const log = (line: string) => logger.debug(line);
    const binary = resolveClaudeBinary();
    // B-922: a KV that throws (not 404) reads as the strict preset, so read through the throwing client.
    const kv = httpKvIo(configuration.serverUrl, () => credentials.token);
    const runtime = await prepareMainAgent({
        kvGet: (key) => kv.get(key),
        kv,
        board: attentionDispatchBoard(sharedAttentionClient(), () => session.sessionId),
        classify: process.env.HAPPY_MAIN_AGENT_CLASSIFIER === 'off' ? null : (prompt) => runClaudeOneShot(binary, prompt),
        approvalLink: (boardItemId) => `${sessionWebUrl(session.sessionId)}?panel=board （决策 ${boardItemId}）`,
        lang: await accountCardLang(),
        log,
    });
    setAssistantExtraDenied(runtime.denylist.sdkDisallowed);
    setAssistantBuiltinsAllowed(assistantBuiltinsAllowedBy(runtime.safety.policy));
    try {
        session.updateMetadata((metadata) => ({ ...metadata, capabilities: [...new Set([...(metadata.capabilities ?? []), MAIN_AGENT_GATES_CAPABILITY, MAIN_AGENT_SAFETY_CAPABILITY])] }));
    } catch (error) {
        logger.debug('[START] main agent capability publish failed:', error);
    }
    logger.debug(`[START] Main agent gates on: ${runtime.denylist.patterns.length} deny patterns, ${runtime.extraDirectories.length} skill root(s), safety ${runtime.safety.safety.preset}${runtime.safety.failedClosed ? " (fail-closed)" : ""}`);
    return runtime;
}

/**
 * B-980: start the tagging forwarder (never fails the session: on any problem
 * the session runs untagged). C-143: the outcome (or why not) goes to the log
 * and to `metadata.modelTagging`, so the Web can say why an answer has no
 * feedback buttons.
 */
async function startModelRequestTagging(input: { session: ApiSessionClient; credentials: Credentials; account: WrapperAccount; workingDirectory: string; claudeEnvVars?: Record<string, string> }): Promise<void> {
    const log = (message: string) => logger.debug(`[B-980] ${message}`);
    let status = 'untagged:start-failed';
    try {
        // claudeEnvVars land in process.env later (claudeRemote); they count as process env here.
        const env = { ...process.env, ...input.claudeEnvVars };
        const result = await startClaudeRequestTagging({
            env: process.env,
            flagSettings: input.account.settings,
            settingsEnv: readClaudeMergedSettings(env, input.workingDirectory).env,
            sessionId: input.session.sessionId,
            serverUrl: configuration.serverUrl,
            token: input.credentials.token,
            happyHome: configuration.happyHomeDir,
            accountUsable: !input.account.unavailable,
            // B-981: a global model channel is always tagged when tagging is configured.
            alwaysTag: input.account.global === true,
            log,
        });
        status = modelTaggingStatus(result);
        if (!result.tagged) {
            log(`not tagged: ${result.reason}`);
        } else {
            const { tagger } = result;
            input.session.setModelRequestIdSource(tagger.takeRequestIds);
            const previous = input.account.cleanup;
            input.account.cleanup = () => {
                previous();
                void tagger.close();
            };
        }
    } catch (error) {
        log(`not tagged: start-failed (${error instanceof Error ? error.message : String(error)})`);
    }
    try {
        input.session.updateMetadata((current) => ({ ...current, modelTagging: status }));
    } catch (error) {
        logger.debug('[B-980] modelTagging metadata publish failed:', error);
    }
}
