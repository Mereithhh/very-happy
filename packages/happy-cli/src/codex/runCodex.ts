import { codexExecutable } from '@/harness/managedCodex';
import { codexProfile } from './nativeLaunch';
import { runtimeExecutable } from '@/utils/runtimeExecutable';
import { isManagedEngine, prepareManagedEngine } from '@/assistant/sessionRuntime';
import { AGENT_PROFILE_SESSION_CAPABILITY, ATTACHMENT_REUSE_CAPABILITY, CODEX_BTW_CAPABILITY, CODEX_COMPACT_CAPABILITY, CODEX_CONTEXT_CAPABILITY, CODEX_CONTEXT_DEFAULT_MODE, CODEX_CONTEXT_MODE_CAPABILITY, readCodexContextMode, CODEX_GOAL_CAPABILITY, CODEX_REWIND_CAPABILITY, CODEX_V2_PARITY_CAPABILITY, normalizeCodexCollaborationMode, normalizeCodexServiceTier, parseCodexGoalCommand, CODEX_LIVE_PERMISSION_CAPABILITY, CODEX_STEER_CAPABILITY, ISSUE_SESSION_CAPABILITY, readCodexContextUsage, PROMPT_QUEUE_CAPABILITY, PROJECT_SESSION_CAPABILITY, RUN_INTENT_CAPABILITY, TURN_FAILURE_CAPABILITY, WORKTREE_DYNAMIC_CAPABILITY, EFFORT_INTENT_AUTO, readEffortIntent, restoredEffort, type SessionEnvelope, type TurnFailure } from '@slopus/happy-wire';
import { isSessionPeerPrompt } from '@/claude/nonUserPrompt';
import { codexTurnFailure } from './codexTurnFailure';
import { issueSessionMetadata } from '@/issues/sessionMetadata';
import { recordRunIntents, registerRunIntentRpc, withoutEffort } from '@/utils/runIntent';
import { createProjectInjector } from '@/projects/injector';
import { sharedProjectsClient } from '@/projects/client';
import { unlink } from 'node:fs/promises';
import { announceForkBackfill, FORK_BACKFILL_CAPABILITY, publishForkBackfillWhenCommitted } from '@/utils/forkBackfill';
import { isDescendantThread, readChildThread } from './readChildThread';
import { registerAgentAttachmentDownloads } from '@/utils/agentAttachments';
import { ensureRewindAttachments } from '@/utils/attachmentReuse';
import { appendStagedAttachmentsToPrompt, stageClaudeAttachments, CLAUDE_ATTACHMENT_KINDS } from '@/claude/utils/attachmentContent';
import type { PendingAttachment } from '@/utils/MessageQueue2';
import { render } from "ink";
import { claimSessionOrExit } from '@/utils/sessionLock';
import React from "react";
import { ApiClient } from '@/api/api';
import { CodexAppServerClient } from './codexAppServerClient';
import { wrapperRateLimitReporter } from '@/rateLimits/rateLimitReporter';
import type { ReasoningEffort } from './codexAppServerTypes';
import { CodexPermissionHandler, HAPPY_MCP_SERVER_NAME } from './utils/permissionHandler';
import { ReasoningProcessor } from './utils/reasoningProcessor';
import { DiffProcessor } from './utils/diffProcessor';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { logger } from '@/ui/logger';
import { Credentials, readSettings } from '@/persistence';
import { getInitialMachineMetadata } from '@/daemon/machineMetadata';
import { configuration } from '@/configuration';
import packageJson from '../../package.json';
import { MessageQueue2 } from '@/utils/MessageQueue2';
import { HeldInput } from '@/utils/heldInput';
import { projectPath } from '@/projectPath';
import { dirname, join } from 'node:path';
import { createSessionMetadata } from '@/utils/createSessionMetadata';
import { startHappyServer } from '@/claude/utils/startHappyServer';
import { MessageBuffer } from "@/ui/ink/messageBuffer";
import { CodexDisplay } from "@/ui/ink/CodexDisplay";
import { trimIdent } from "@/utils/trimIdent";
import { checkDaemonHibernation, notifyDaemonSessionStarted } from "@/daemon/controlClient";
import { AUTO_RESTART_CAPABILITY, AUTO_RESTARTED_ENV, takeAutoRestartedEvent } from '@/update/autoRestartPolicy';
import { RESTARTED_ON_REQUEST_ENV } from '@/update/idleRestartPolicy';
import { HIBERNATION_CAPABILITY, evaluateWrapperIdle, latchKeepAwake, latchNoAutoUpdateOrArchive, resolveCheckMs, type HibernationStamp, type WrapperIdleSnapshot } from '@/hibernation/hibernationPolicy';
import { HibernationExitLatch, HibernationProbe, commitHibernation } from '@/hibernation/hibernationProbe';
import { settleCodexSession } from './codexTermination';
import { encodeBase64, decodeBase64 } from '@/api/encryption';
import type { Session as ApiSession } from '@/api/types';
import { applyReconnectReplay, applyServerSnapshot, exitCursorStamp, mergeReconnectMetadata, withoutServerSnapshot, type ReconnectReplay } from '@/utils/reconnectSession';
import { registerKillSessionHandler } from "@/claude/registerKillSessionHandler";
import { connectionState } from '@/utils/serverConnectionErrors';
import { setupOfflineReconnection } from '@/utils/setupOfflineReconnection';
import { createSessionForStartup } from '@/utils/startupSessionCreate';
import type { PermissionMode } from '@/api/types';
import type { ApiSessionClient } from '@/api/apiSession';
import { resolveCodexExecutionPolicy } from './executionPolicy';
import { settleTurnEffort, unsupportedEffortReason } from './effortSupport';
import { CodexContextModeController } from './codexContextMode';
import { readCodexModelWindows } from './codexModelWindows';
import { codexModelFacts, resolveCodexTurnModel } from './turnModel';
import { describeCodexFailure, describeCodexRetry, describeThrownTurnError, processLossMessage } from './codexFailureText';
import { crashLoopNotice, isCrashLoopBlocked, readCodexResumeCrash, recordCodexCrash } from './codexCrashLoop';
import {
    codexPatchResult,
    mapCodexMcpMessageToSessionEnvelopes,
    mapCodexProcessorMessageToSessionEnvelopes,
    mapCodexThreadToSessionEnvelopes,
} from './utils/sessionProtocolMapper';
import { resumeExistingThread } from './resumeExistingThread';
import { importCodexThread, IMPORT_CODEX_THREAD_ENV } from './importCodexThread';
import { emitReadyIfIdle } from './emitReadyIfIdle';
import { CODEX_IDLE_RELEASE_ENV, CodexIdleReleaseTimer, resolveCodexIdleReleaseMs, shouldReleaseIdleCodex } from './codexIdleRelease';
import { CodexContextTracker } from './codexContextTracker';
import { codexCompactCommand, codexGoalText, codexReviewCommand, enqueueCodexUserText, isCodexClearText, isCodexControlText } from './codexClearCommand';
import type { ParsedCodexNativeArgs } from './cliArgs';
import { runCodexCompact } from './codexCompact';
import { describeGoalTransition, GOAL_PAUSED_ON_STOP, restoreCodexGoal, runCodexGoal, toAgentStateGoal, type CodexThreadGoal } from './codexGoal';
import { createCodexConversationRewind, CodexTurnSourceMap, fileCodexTurnStore, persistCodexRewindRecord } from './codexConversationRewind';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { steerIntoRunningTurn } from './codexSteer';
import { runCodexSideQuestion } from './codexSideQuestion';
import { registerSideQuestionHandler } from '@/claude/registerSideQuestionHandler';
import { describePendingApprovals } from '@/claude/sideQuestion';
import {
    buildCodexTurnPrompt,
    hashCodexEnhancedMode,
    type CodexEnhancedMode,
} from './codexPrompt';
import { codexEventLogMetadata, logValueMetadata, safeCodexErrorMetadata } from './logMetadata';
import { codexConfigReportFields, type CodexConfigReport } from './codexConfigReport';
import { DEFAULT_CODEX_PERMISSION_MODE } from '@/utils/defaultPermissionMode';
import { CODEX_REMOTE_PERMISSION_MODES, codexLaunchPublishablePermissionMode, codexPublishablePermissionMode } from './codexPermissionMode';
import { EditReportThrottle, extractCodexPatchPaths } from '@/sessions/editPaths';
import { reportSessionEditToDaemon } from '@/daemon/controlClient';
import { takeReconnectEnv } from '@/utils/reconnectEnv';
import { SPAWN_ACCOUNT_ENV } from '@/agentProfiles/store';
import { MACHINE_CODEX_ACCOUNT, loadCodexWrapperAccount, markCodexAccountRejected, type CodexWrapperAccount } from '@/agentProfiles/codexWrapperAccount';
import { readCodexDefaultProvider } from '@/agentProfiles/codexConfig';
import { startCodexRequestTagging } from '@/modelTagging/codexTaggingStart';
import { accountModelsAsCatalog, codexAccountDefaultModel, codexAccountSwitched, isCodexAuthRejection, isHistoryRejectedError } from '@/agentProfiles/codexAccount';

/**
 * Extracts a human-readable error from a codex task_complete/turn_aborted event.
 * Returns null if the event represents a successful/clean completion.
 */
/**
 * B-844: no wrapper-side model default. A turn without an explicit model runs
 * what the machine's Codex config (config.toml / profile) or Codex itself
 * picks — the web sends one only for an explicit pick, or for "follow latest"
 * when the config pins nothing. The hardcoded gpt-5.5 here (ported 05-22)
 * silently overrode every config.toml model.
 */
const DEFAULT_CODEX_MODEL: string | undefined = undefined;
const DEFAULT_CODEX_EFFORT: ReasoningEffort = 'medium';

/**
 * Main entry point for the codex command with ink UI
 */
export async function runCodex(opts: {
    credentials: Credentials;
    startedBy?: 'daemon' | 'terminal';
    noSandbox?: boolean;
    resumeThreadId?: string;
    permissionMode?: PermissionMode;
    nativeArgs?: ParsedCodexNativeArgs;
    profileConfig?: Record<string, unknown>;
}): Promise<void> {
    // Early check: ensure Codex CLI is installed before proceeding
    try {
        execFileSync(codexExecutable(), ['--version'], { shell: process.platform === 'win32', encoding: 'utf8', stdio: 'pipe', windowsHide: true });
    } catch {
        console.error('\n\x1b[1m\x1b[33mCodex CLI is not installed\x1b[0m\n');
        console.error('Please install Codex CLI using one of these methods:\n');
        console.error('\x1b[1mOption 1 - npm (recommended):\x1b[0m');
        console.error('  \x1b[36mnpm install -g @openai/codex\x1b[0m\n');
        console.error('\x1b[1mOption 2 - Homebrew (macOS):\x1b[0m');
        console.error('  \x1b[36mbrew install --cask codex\x1b[0m\n');
        console.error('Alternatively, use Claude Code:');
        console.error('  \x1b[36mvery-happy claude\x1b[0m\n');
        process.exit(1);
    }

    type EnhancedMode = CodexEnhancedMode;

    // B-850b: the account the daemon picked for a NEW session; recorded as
    // this session's binding once its id exists, never passed further down.
    const spawnAccountId = process.env[SPAWN_ACCOUNT_ENV] || undefined;
    delete process.env[SPAWN_ACCOUNT_ENV];

    //
    // Define session
    //

    const sessionTag = randomUUID();

    // Set backend for offline warnings (before any API calls)
    connectionState.setBackend('Codex');

    const managed = isManagedEngine('codex');
    const api = await ApiClient.create(opts.credentials);

    // Log startup options
    logger.debug(`[codex] Starting with options: startedBy=${opts.startedBy || 'terminal'}`);

    //
    // Machine
    //

    const settings = await readSettings();
    let machineId = settings?.machineId;
    const sandboxConfig = opts.noSandbox ? undefined : settings?.sandboxConfig;
    if (!machineId) {
        console.error(`[START] No machine ID found in settings, which is unexpected since authAndSetupMachineIfNeeded should have created it. Please report this issue on https://github.com/Mereithhh/very-happy/issues`);
        process.exit(1);
    }
    logger.debug(`Using machineId: ${machineId}`);
    await api.getOrCreateMachine({
        machineId,
        metadata: getInitialMachineMetadata()
    });

    //
    // Create session
    //

    const initialPermissionMode = opts.permissionMode ?? DEFAULT_CODEX_PERMISSION_MODE;
    // Lineage from the daemon's spawn RPC (set by app-side fork / duplicate).
    const forkedFromSessionId = process.env.HAPPY_FORKED_FROM_SESSION_ID;
    const forkedFromMessageId = process.env.HAPPY_FORKED_FROM_MESSAGE_ID;

    const { state, metadata } = createSessionMetadata({
        flavor: 'codex',
        ...(process.env.VH_TEAM_OPERATION_ID ? { teamOperationId: process.env.VH_TEAM_OPERATION_ID } : {}),
        ...issueSessionMetadata(),
        machineId,
        startedBy: opts.startedBy,
        sandbox: sandboxConfig,
        dangerouslySkipPermissions: initialPermissionMode === 'yolo' || initialPermissionMode === 'bypassPermissions',
        ...(forkedFromSessionId ? { parentSessionId: forkedFromSessionId } : {}),
        ...(forkedFromMessageId ? { forkedFromMessageId } : {}),
        capabilities: [PROMPT_QUEUE_CAPABILITY, FORK_BACKFILL_CAPABILITY, HIBERNATION_CAPABILITY, AUTO_RESTART_CAPABILITY, CODEX_STEER_CAPABILITY, PROJECT_SESSION_CAPABILITY, CODEX_COMPACT_CAPABILITY, RUN_INTENT_CAPABILITY, AGENT_PROFILE_SESSION_CAPABILITY, CODEX_BTW_CAPABILITY, CODEX_LIVE_PERMISSION_CAPABILITY],
    });
    if (managed) {
        metadata.variant = 'assistant';
        metadata.mainAgentEngine = 'codex';
    }
    // B-874: issue_* tools + issue digest (spec §5).
    metadata.capabilities = [...(metadata.capabilities ?? []), ISSUE_SESSION_CAPABILITY];
    // B-913: this wrapper records model / API turn failures (agentState.turnFailure).
    metadata.capabilities = [...metadata.capabilities, TURN_FAILURE_CAPABILITY];
    // B-953: `/goal` runs through thread/goal/*; the goal is mirrored in agentState.codexGoal.
    metadata.capabilities = [...metadata.capabilities, CODEX_GOAL_CAPABILITY, CODEX_V2_PARITY_CAPABILITY, WORKTREE_DYNAMIC_CAPABILITY];
    // B-963: context occupancy is mirrored in agentState.codexContextUsage.
    metadata.capabilities = [...metadata.capabilities, CODEX_CONTEXT_CAPABILITY];
    // B-977: 「上下文」 standard / extended (meta.codexContext → metadata.codexContextMode).
    metadata.capabilities = [...metadata.capabilities, CODEX_CONTEXT_MODE_CAPABILITY];
    metadata.codexContextMode = CODEX_CONTEXT_DEFAULT_MODE;
    // B-961: conversation-rewind (thread/revert).
    metadata.capabilities = [...metadata.capabilities, CODEX_REWIND_CAPABILITY];
    // B-961b: edit / retry re-sends a prompt's attachments by reference.
    metadata.capabilities = [...new Set([...metadata.capabilities, ATTACHMENT_REUSE_CAPABILITY])];

    metadata.attachmentKinds = [...CLAUDE_ATTACHMENT_KINDS];
    // B-844c: no sticky model yet (DEFAULT_CODEX_MODEL is undefined); the
    // effort a turn without one runs is the wrapper's default, not the catalog's.
    metadata.stickyModel = null;
    metadata.currentThoughtLevelCode = DEFAULT_CODEX_EFFORT;
    // B-849b: this session's model / thinking choice (wrapper is the sole
    // writer; a reconnect keeps the server copy).
    metadata.modelIntent = null;
    metadata.effortIntent = null;
    // B-464: import of a Codex CLI / desktop thread. The original id is stamped
    // from birth (lineage, and the picker's "imported before" label — B-600:
    // never a reason to hide the original, since the fork below can fail);
    // the title rides along like the Claude import (B-294) — the title
    // generator never fires for an imported session.
    const importCodexThreadId = process.env[IMPORT_CODEX_THREAD_ENV];
    if (importCodexThreadId) {
        metadata.importedFromCodexThreadId = importCodexThreadId;
        const importTitle = process.env.HAPPY_IMPORT_TITLE;
        if (importTitle) metadata.summary = { text: importTitle, updatedAt: Date.now() };
    }

    // Check for session reconnection env vars (set by daemon for resume-in-place).
    // B-858: read once and kept off process.env (see utils/reconnectEnv).
    const reconnectEnv = takeReconnectEnv();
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
        // B-689: daemon spawns never run on an offline stub (see startupSessionCreate).
        response = await createSessionForStartup(() => api.getOrCreateSession({ tag: sessionTag, metadata, state }), { startedBy: opts.startedBy, waitForConnection: true, log: (m) => logger.debug(m) });
    }

    // B-272: single-writer lock — see runClaude / utils/sessionLock.ts.
    if (response) {
        await claimSessionOrExit(response.id, { takeover: !!reconnectSessionId, flavor: 'codex' });
    }

    if (reconnectSessionId && response && !await api.reactivateSession(response.id)) {
        throw new Error(`Failed to reactivate archived session ${response.id}`);
    }

    // B-265: seed the reconnect from the server snapshot (see runClaude).
    let reconnectSeeded = false;
    let wakingFromHibernation = false;
    let reconnectReplay: ReconnectReplay | null = null;
    if (reconnectSessionId && response) {
        const snapshot = await api.getSession(response.id, response.encryptionKey, response.encryptionVariant);
        if (snapshot.ok) {
            response = applyServerSnapshot(response, snapshot.session);
            reconnectSeeded = true;
            logger.debug(`[START] Reconnect seeded from server: seq=${snapshot.session.seq} metadataVersion=${snapshot.session.metadataVersion}`);
            // B-587 / B-679: hibernation wake or offline-exit resume → replay
            // what arrived after the previous cursor (see runClaude).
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
    // B-849b (QA23b P2-1): a resumed wrapper keeps the session's effort — the
    // recorded intent, else what the previous (older) wrapper reported running —
    // instead of restarting the thread at medium under an xhigh label. The
    // thread itself keeps its model across a resume.
    const profileName = opts.nativeArgs?.profile ?? (reconnectSeeded ? response?.metadata?.agentRuntime?.profile : undefined);
    const orgReadOnly = process.env.VH_ORG_READONLY === '1';
    const profileConfig = orgReadOnly
        ? { sandbox_mode: 'read-only', approval_policy: 'never', mcp_servers: {}, web_search: 'disabled' }
        : opts.profileConfig ?? (profileName ? codexProfile(profileName) : undefined);
    const resumedEffort = reconnectSeeded && response ? restoredEffort(response.metadata, { useReportedLevel: true }) : undefined;
    // B-977: so is its 「上下文」 — Codex does not persist it with the thread.
    const resumedContextMode = reconnectSeeded && response ? readCodexContextMode(response.metadata?.codexContextMode) : null;
    const resumedThreadModel = reconnectSeeded && response ? response.metadata?.currentModelCode : undefined;

    // B-850b: this session's account (agentProfiles/codexAccount.ts). Resolved
    // before the app-server exists; an unbound session keeps today's env. A
    // binding that cannot be honoured refuses every turn — never a silent run
    // on the machine login (Owner Q3), never a crash (that would archive).
    let codexAccount: CodexWrapperAccount = MACHINE_CODEX_ACCOUNT;
    if (response) {
        try {
            codexAccount = loadCodexWrapperAccount(configuration.happyHomeDir, response.id, spawnAccountId);
        } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            logger.debug(`[START] B-850b account resolution failed: ${reason}`);
            if (spawnAccountId) {
                codexAccount = { ...MACHINE_CODEX_ACCOUNT, profile: { id: spawnAccountId, label: spawnAccountId, kind: 'unknown', status: 'unavailable', reason: 'error' }, unavailable: true, notices: [`Account "${spawnAccountId}" could not be loaded: ${reason}`] };
            }
        }
    }
    // A restart onto another account (agent-profile-bind): resume on the new
    // account's model and forget the old sticky model / model intent (B-844c/d)
    // — the old model rarely exists on the new endpoint.
    const accountSwitched = !!reconnectSessionId && reconnectSeeded && !!response && codexAccountSwitched(response.metadata?.agentProfile, codexAccount.profile);
    // Back on the machine login from an account: the thread's recorded
    // provider (`vh-<id>`) exists only in that account's override, so name the
    // machine's own provider or thread/resume fails to load it.
    if (accountSwitched && !codexAccount.profile) codexAccount = { ...codexAccount, overrides: { env: {}, modelProvider: readCodexDefaultProvider() } };
    logger.debug(`[START] B-850b account: ${codexAccount.profile ? `${codexAccount.profile.id} ${codexAccount.profile.kind} ${codexAccount.profile.status}` : 'machine login'}${accountSwitched ? ' (switched)' : ''}`);

    // Handle server unreachable case - create offline stub with hot reconnection
    let session: ApiSessionClient;
    // Permission handler declared here so it can be updated in onSessionSwap callback
    // (assigned later at line ~385 after client setup)
    let permissionHandler: CodexPermissionHandler;
    let client!: CodexAppServerClient;
    let reasoningProcessor!: ReasoningProcessor;
    let abortInProgress: Promise<void> | null = null;
    // True from dequeue until the turn's finally block; gates the idle release (B-461).
    let turnActive = false;
    // B-961: which turn each web prompt started (conversation-rewind), and the hold a rewind puts on prompts.
    let turnSources = new CodexTurnSourceMap();
    let rewindHold: Promise<void> | null = null;
    const { session: initialSession, reconnectionHandle } = setupOfflineReconnection({
        api,
        sessionTag,
        metadata,
        state,
        response,
        sessionClientOptions: reconnectSeeded && response ? { initialSeq: response.seq } : undefined,
        onSessionSwap: (newSession) => {
            session = newSession;
            // Update permission handler with new session to avoid stale reference
            if (permissionHandler) {
                permissionHandler.updateSession(newSession);
            }
            attachPromptQueueDrain(newSession);
        }
    });
    session = initialSession;
    const mainAgent = managed ? await prepareManagedEngine(session, opts.credentials, 'codex') : undefined;

    // On reconnect, un-archive the session; with a server-seeded cursor the
    // history needs neither replay nor skip, otherwise skip it wholesale.
    if (reconnectSessionId) {
        session.suppressNextArchiveSignal();
        if (!reconnectSeeded) session.skipExistingMessages();
        // B-332: see runClaude — the previous wrapper's undelivered queue is
        // lost either way; tell the web.
        // B-587: not when waking from hibernation (see runClaude).
        if (!wakingFromHibernation) void session.cancelUndeliveredQueuedInputs(reconnectReplay ? { maxSeq: reconnectReplay.seq } : undefined);
        session.updateMetadata((meta) => mergeReconnectMetadata(meta, metadata, Date.now()));
    }
    session.updateMetadata((current) => ({
        ...current,
        agentProfile: codexAccount.profile,
        ...(accountSwitched ? { stickyModel: null, modelIntent: null } : {}),
    }));
    for (const notice of codexAccount.notices) {
        session.sendSessionEvent({ type: 'message', message: notice, kind: codexAccount.unavailable ? 'agent-profile-unavailable' : 'agent-profile-warning' });
    }
    // B-850b: a failure that says the new account rejected this thread's
    // history (another org's encrypted reasoning) gets one actionable line;
    // a 401 marks the account so the daemon republishes it.
    let historyRejectionReported = false;
    const noteAccountFailure = (text: string) => {
        if (!codexAccount.profile || codexAccount.unavailable) return;
        if (accountSwitched && !historyRejectionReported && isHistoryRejectedError(text)) {
            historyRejectionReported = true;
            session.sendSessionEvent({ type: 'message', message: `This conversation's history cannot continue on account "${codexAccount.profile.label}". Start a new session on it, or switch back to the previous account.`, kind: 'agent-profile-history-rejected' });
        } else if (isCodexAuthRejection(text)) {
            const marked = markCodexAccountRejected(configuration.happyHomeDir, codexAccount.profile.id);
            if (marked) session.sendSessionEvent({ type: 'message', message: `Account "${codexAccount.profile.label}" was rejected (${marked}). Sign in again or switch accounts.`, kind: 'agent-profile-auth-failed' });
        }
    };

    // Ordinary sessions keep their early registration.
    if (response && !managed) {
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
                logger.debug('[START] Failed to report to daemon (may not be running)', safeCodexErrorMetadata(result.error));
            } else {
                logger.debug(`[START] Reported session ${response.id} to daemon`);
            }
        } catch (error) {
            logger.debug('[START] Failed to report to daemon (may not be running)', safeCodexErrorMetadata(error));
        }
    }

    const messageQueue = new MessageQueue2<EnhancedMode>(hashCodexEnhancedMode);
    // B-509: server-side prompt queue — one item per turn, only while idle.
    // Re-attached on every session-client swap (offline reconnection).
    function attachPromptQueueDrain(client: ApiSessionClient) {
        const drain = client.attachPromptQueueDrain({
            isIdle: () => messageQueue.size() === 0 && messageQueue.isWaiting(),
        });
        messageQueue.setOnWait(() => drain.onIdle());
    }
    attachPromptQueueDrain(session);
    // B-332: `/clear` (pushIsolateAndClear) destroys whatever was queued — tell
    // the web, or those messages stay「排队中」and later render as delivered.
    messageQueue.setOnDiscard((entries) => {
        const keys = entries.map((entry) => entry.sourceId).filter((key): key is string => typeof key === 'string');
        if (keys.length > 0) session.sendQueueCancelReason(keys, entries[0].reason);
    });
    // B-854: the batch between dequeue and Codex accepting its turn.
    const heldInput = new HeldInput((keys, reason) => session.sendQueueCancelReason(keys, reason));

    // Track current overrides to apply per message
    // Use shared PermissionMode type from api/types for cross-agent compatibility
    const profileReadOnly = profileConfig?.sandbox_mode === 'read-only';
    let currentPermissionMode: PermissionMode | undefined = profileReadOnly ? 'read-only' : initialPermissionMode;
    let currentModel: string | undefined = DEFAULT_CODEX_MODEL;
    if (opts.nativeArgs?.model) currentModel = opts.nativeArgs.model;
    let currentServiceTier: string | undefined = undefined;
    let currentCollaborationMode: string | undefined = undefined;
    let currentAdditionalDirectories: string[] = [...(opts.nativeArgs?.additionalDirectories ?? [])];
    let effortPickedByUser = resumedEffort !== undefined;
    // B-977: standard / extended context window; config goes out on every thread start / resume / fork.
    const contextModes = new CodexContextModeController(resumedContextMode ?? (reconnectSeeded && response ? 'standard' : CODEX_CONTEXT_DEFAULT_MODE), (fields) => {
        session.updateMetadata((metadata) => ({ ...metadata, ...fields }));
    });
    // Before a turn: the config for the model it runs; a loaded thread reloads when it differs.
    const applyContextConfig = async (model: string | null | undefined) => {
        const config = contextModes.configFor(model);
        if (!client.hasActiveThread()) {
            client.setThreadContextConfig(config);
            return;
        }
        try {
            if (await client.applyThreadContextConfig(config)) logger.debug(`[Codex] Thread reloaded for context mode ${contextModes.current}`);
        } catch (error) {
            logger.debug('[Codex] Context mode reload failed; the thread keeps its window', safeCodexErrorMetadata(error));
        }
    };
    let currentEffort: ReasoningEffort | undefined = resumedEffort !== undefined ? (resumedEffort ?? undefined) as ReasoningEffort | undefined : DEFAULT_CODEX_EFFORT;
    // B-849b: the RPC set 「本机配置」; the next turn without a model resets to it.
    let pendingModelReset = false;
    // B-849b2 (QA28 P2-4): the last level a turn really started with — where a
    // refused level rolls back to.
    let lastStartedEffort: ReasoningEffort | undefined = currentEffort;
    // The model a turn would run now (the catalog judges efforts per model).
    const effortJudgeModel = (model: string | undefined, modelReset: boolean) =>
        resolveCodexTurnModel({ model, modelReset }, machineDefaultModel) ?? (client as CodexAppServerClient | undefined)?.threadModel ?? machineDefaultModel;
    let currentAppendSystemPrompt: string | undefined = undefined;

    // B-844c: publish the sticky model so the web can clear it with `model:
    // null` once its picker follows the machine config again, and the effort
    // turns really run (QA22c P2-1: the picker showed the catalog's `low`
    // while every turn ran this wrapper's `medium`). No effort → Codex's own
    // default for the model, which the web then reads from the catalog.
    // B-844d: both model facts come from the thread's real model (the client
    // tracks thread/start|resume and accepted turn models), so they survive a
    // restarted wrapper (`send --resume`) and an abort.
    let reportedStickyModel: string | null = null;
    let reportedCurrentModel: string | undefined;
    let reportedEffort: string | undefined = DEFAULT_CODEX_EFFORT;
    const reportModeFacts = () => {
        const facts = codexModelFacts({ threadModel: client.threadModel, pendingModel: currentModel, machineDefault: machineDefaultModel });
        const effort = currentEffort;
        if (facts.stickyModel === reportedStickyModel && facts.currentModelCode === reportedCurrentModel && effort === reportedEffort) return;
        reportedStickyModel = facts.stickyModel;
        reportedCurrentModel = facts.currentModelCode;
        reportedEffort = effort;
        session.updateMetadata((metadata) => {
            const { currentThoughtLevelCode: _previous, currentModelCode: _model, ...rest } = metadata;
            return {
                ...rest,
                stickyModel: facts.stickyModel,
                ...(facts.currentModelCode ? { currentModelCode: facts.currentModelCode } : {}),
                ...(effort ? { currentThoughtLevelCode: effort } : {}),
            };
        });
    };

    const resetCurrentModeDefaults = () => {
        // B-845b: the permission mode is the user's choice, not a per-turn override — an abort
        // keeps it (and the published `metadata.permissionMode` stays true). Resetting it here
        // ran the next meta-less send (CLI send, team wake) on `default` while the session
        // still reported read-only / yolo.
        // B-844d: the model is not reset — the Codex thread keeps it across an
        // abort anyway, so forgetting it here only made the published facts lie.
        // B-849b (QA23b P2-1): nor is the effort — it is the session's choice;
        // resetting it to medium ran the next meta-less turn below the label.
        currentAppendSystemPrompt = undefined;
        logger.debug('[Codex] Reset current mode defaults after abort');
    };

    const VALID_REMOTE_PERMISSION_MODES = CODEX_REMOTE_PERMISSION_MODES;
    // B-845: the mode a resume relaunches with (codexPermissionMode.ts).
    let publishedPermissionMode: PermissionMode | null = null;
    const publishPermissionMode = (mode: unknown) => {
        const publishable = codexPublishablePermissionMode(mode);
        if (!publishable || publishable === publishedPermissionMode) return;
        publishedPermissionMode = publishable;
        session.updateMetadata((currentMetadata) => ({ ...currentMetadata, permissionMode: publishable }));
    };
    // B-884: the launch flag alone may publish bypassPermissions (as yolo).
    publishPermissionMode(profileReadOnly ? 'read-only' : codexLaunchPublishablePermissionMode(opts.permissionMode));

    let discoveredModels: Awaited<ReturnType<CodexAppServerClient['listModels']>> = [];
    let codexAgentVersion: string | null = null;
    // B-844c: what a turn without an explicit model runs (see turnModel.ts).
    let machineDefaultModel: string | undefined;

    registerAgentAttachmentDownloads(session, { happyHomeDir: configuration.happyHomeDir });
    const CODEX_IMAGE_MIME_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
    // B-628: `delivery: 'steer'` → the running turn (codexSteer.ts). `ownsTurn` is true from
    // dequeue to the turn's finally — including the seconds a released app-server takes to
    // come back (B-461), which is exactly when client.steerTurn waits (≤5 s) for the turn
    // to open; that wait holds the serialized user-message chain below, bounded.
    const steerDeps = {
        ownsTurn: () => turnActive && !abortInProgress && !shouldExit,
        steer: (input: { text: string; images: string[]; clientId?: string }) => client.steerTurn(input),
        stage: (attachments: PendingAttachment[]) => stageClaudeAttachments(attachments, {
            happyHomeDir: configuration.happyHomeDir, sessionId: session.sessionId,
        }),
        withAttachments: appendStagedAttachmentsToPrompt,
        unlink: (path: string) => unlink(path),
        isImage: (file: { mimeType: string }) => CODEX_IMAGE_MIME_TYPES.includes(file.mimeType),
        onSteered: (text: string, localKey?: string) => {
            messageBuffer.addMessage(text, 'user');
            turnSources.steered(client.turnId, localKey);
        },
        log: (message: string) => logger.debug(message),
    };
    let userMessageDelivery = Promise.resolve();
    session.onUserMessage((message) => {
        // B-850b: bound to an account that cannot run — the message is marked
        // not run (「未执行」, put back into the composer) instead of going to
        // Codex on the machine login.
        if (codexAccount.unavailable && codexAccount.profile) {
            if (message.localKey) session.sendQueueCancelReason([message.localKey], 'failed');
            session.sendSessionEvent({ type: 'message', message: codexAccount.notices[0] ?? `Account "${codexAccount.profile.label}" is unavailable.`, kind: 'agent-profile-unavailable' });
            return;
        }
        // Claim synchronously, then preserve message order while downloads finish.
        const downloads = session.drainAttachmentsForUserMessage();
        userMessageDelivery = userMessageDelivery.then(async () => {
            const attachments = await downloads;
            // Resolve permission mode (validate against Codex-native modes)
            let messagePermissionMode = currentPermissionMode;
            if (message.meta?.permissionMode) {
                const incoming = message.meta.permissionMode as PermissionMode;
                if (VALID_REMOTE_PERMISSION_MODES.includes(incoming)) {
                    messagePermissionMode = profileReadOnly ? 'read-only' : incoming;
                    currentPermissionMode = messagePermissionMode;
                    publishPermissionMode(messagePermissionMode);
                    logger.debug('[Codex] Valid permission mode override applied');
                } else {
                    logger.debug('[Codex] Ignoring invalid permission mode override', logValueMetadata(message.meta.permissionMode));
                }
            } else {
                logger.debug('[Codex] User message received without a permission mode override');
            }

            // Resolve model; explicit null resets to default (undefined)
            let messageModel = currentModel;
            let messageModelReset = false;
            if (message.meta?.hasOwnProperty('model')) {
                messageModel = message.meta.model || undefined;
                messageModelReset = !messageModel;
                currentModel = messageModel;
                reportModeFacts();
                logger.debug('[Codex] Model override updated', logValueMetadata(message.meta.model));
            } else {
                messageModelReset = pendingModelReset && !messageModel;
                logger.debug('[Codex] User message received without a model override');
            }
            pendingModelReset = false;

            // Resolve effort — passed straight to sendTurnAndWait. Validate the
            // incoming value against ReasoningEffort so a stale/garbage entry on
            // the wire doesn't poison the per-turn options.
            let messageEffort = currentEffort;
            let effortExplicit = false;
            let effortRefused = false;
            if (message.meta?.hasOwnProperty('effort')) {
                const incoming = (message.meta as Record<string, unknown>).effort;
                if (incoming === null || incoming === undefined) {
                    messageEffort = undefined;
                    currentEffort = undefined;
                    reportModeFacts();
                    logger.debug(`[Codex] Effort reset to default`);
                } else if (typeof incoming === 'string') {
                    messageEffort = incoming as ReasoningEffort;
                    effortExplicit = true;
                    // B-849b2 (QA28 P2-4): a level the model cannot run fails
                    // this turn (it says why) but never becomes the sticky level
                    // or the session's intent.
                    effortRefused = unsupportedEffortReason(discoveredModels, effortJudgeModel(messageModel, messageModelReset), messageEffort) !== null;
                    if (effortRefused) {
                        logger.debug('[Codex] Effort override refused by the model catalog; sticky level kept', logValueMetadata(incoming));
                    } else {
                        currentEffort = messageEffort;
                        reportModeFacts();
                        logger.debug('[Codex] Valid effort override applied');
                    }
                } else {
                    logger.debug('[Codex] Ignoring invalid effort override', logValueMetadata(incoming));
                }
            } else {
                logger.debug('[Codex] User message received without an effort override');
            }

            // B-849b: the choice this message carried becomes the session's intent.
            recordRunIntents(session, effortRefused ? withoutEffort(message.meta) : message.meta);
            // B-977: 「上下文」 for this and later turns (applied before the next turn starts).
            if (contextModes.pick((message.meta as Record<string, unknown> | undefined)?.codexContext)) logger.debug(`[Codex] Context mode → ${contextModes.current}`);

            let messageAppendSystemPrompt = currentAppendSystemPrompt;
            if (message.meta?.hasOwnProperty('appendSystemPrompt')) {
                messageAppendSystemPrompt = message.meta.appendSystemPrompt || undefined;
                currentAppendSystemPrompt = messageAppendSystemPrompt;
                logger.debug('[Codex] Append system prompt override updated', logValueMetadata(message.meta.appendSystemPrompt));
            } else {
                logger.debug('[Codex] User message received without an append system prompt override');
            }

            if (message.meta && Object.prototype.hasOwnProperty.call(message.meta, 'serviceTier')) {
                currentServiceTier = normalizeCodexServiceTier((message.meta as Record<string, unknown>).serviceTier);
            }
            if (message.meta && Object.prototype.hasOwnProperty.call(message.meta, 'codexCollaborationMode')) {
                currentCollaborationMode = normalizeCodexCollaborationMode((message.meta as Record<string, unknown>).codexCollaborationMode);
            }
            if (message.meta && Object.prototype.hasOwnProperty.call(message.meta, 'additionalDirectories')) {
                const rawDirs = (message.meta as Record<string, unknown>).additionalDirectories;
                currentAdditionalDirectories = Array.isArray(rawDirs)
                    ? rawDirs.filter((d): d is string => typeof d === 'string' && d.trim().length > 0)
                    : [];
            }

            const enhancedMode: EnhancedMode = {
                permissionMode: messagePermissionMode || 'default',
                model: messageModel,
                ...(messageModelReset ? { modelReset: true } : {}),
                appendSystemPrompt: messageAppendSystemPrompt,
                effort: messageEffort,
                ...(effortExplicit ? { effortExplicit: true } : {}),
                ...(currentServiceTier ? { serviceTier: currentServiceTier } : {}),
                ...(currentCollaborationMode ? { collaborationMode: currentCollaborationMode } : {}),
                ...(currentAdditionalDirectories.length > 0 ? { additionalDirectories: currentAdditionalDirectories } : {}),
            };
            // B-940: another session's message never joins a running turn — Codex has no
            // non-user channel inside a turn (steered text is the user's input); it waits
            // for the next turn, a turn of its own, under its "not from the user" envelope.
            const fromPeer = isSessionPeerPrompt(message.meta);
            if (!mainAgent && message.meta?.delivery === 'steer' && !fromPeer && !isCodexControlText(message.content.text)) {
                if (await steerIntoRunningTurn(steerDeps, message.content.text, attachments, message.localKey)) {
                    logger.debug('[Codex] User message steered into the current turn');
                    return;
                }
            }
            const enqueueResult = enqueueCodexUserText({
                text: mainAgent && !isCodexControlText(message.content.text)
                    ? await mainAgent.prompt(message.content.text, message.localKey, message.meta)
                    : message.content.text,
                mode: enhancedMode,
                queue: messageQueue,
                attachments,
                sourceId: message.localKey,
                ...(fromPeer ? { nonUser: true } : {}),
            });
            if (enqueueResult === 'clear' || enqueueResult === 'compact' || enqueueResult === 'goal') {
                logger.debug(`[Codex] /${enqueueResult} command pushed to isolated queue`);
            }
        }).catch((error) => {
            logger.warn('[Codex] Failed to prepare user attachments', safeCodexErrorMetadata(error));
            session.sendSessionEvent({ type: 'message', message: 'Could not prepare this message. Please send it again.' });
            // B-854: it never reached the queue — mark it so it can be put back.
            if (message.localKey) session.sendQueueCancelReason([message.localKey], 'failed');
        });
    });
    let thinking = false;
    let currentTurnId: string | null = null;
    const closedNativeTurns = new Set<string>();
    // B-985: request ids of this session's tagging forwarder (turn-end carries them) and its closer.
    let takeCodexRequestIds: (() => string[]) | undefined;
    let closeCodexTagging: (() => Promise<void>) | undefined;
    let codexStartedSubagents = new Set<string>();
    let codexActiveSubagents = new Set<string>();
    let codexProviderSubagentToSessionSubagent = new Map<string, string>();
    // B-628: child-thread cards whose title (spawn prompt) has been sent.
    let codexLabeledSubagents = new Set<string>();
    session.keepAlive(thinking, 'remote');
    // Periodic keep-alive; store handle so we can clear on exit
    const keepAliveInterval = setInterval(() => {
        session.keepAlive(thinking, 'remote');
    }, 2000);

    // B-913: the failure the current turn ended on (agentState turnFailure);
    // the ready push becomes the one "turn failed" push.
    let turnFailure: TurnFailure | null = null;
    const noteTurnFailure = (failure: string | null) => {
        const next = codexTurnFailure(failure);
        if (!next) return;
        turnFailure = next;
        session.setTurnFailure(next);
    };

    // B-953: the thread's goal as Codex last reported it. Lines only for changes a
    // person acts on (describeGoalTransition); agentState follows every change of
    // status/objective/budget at once, token counts at most every 15 s.
    let codexGoal: CodexThreadGoal | null = null;
    const contextTracker = new CodexContextTracker(
        (usage) => session.setCodexContextUsage(usage), undefined, undefined,
        () => readCodexContextUsage(session.getAgentState()?.codexContextUsage),
    );
    let goalTokensWrittenAt = 0;
    /** An unrequested (goal) turn ran since the last ready; its end owes one. */
    let goalReadyOwed = false;
    const applyGoal = (goal: CodexThreadGoal | null, opts: { silent?: boolean } = {}) => {
        const line = opts.silent ? null : describeGoalTransition(codexGoal, goal);
        const structural = !goal || !codexGoal || goal.status !== codexGoal.status
            || goal.objective !== codexGoal.objective || (goal.tokenBudget ?? null) !== (codexGoal.tokenBudget ?? null);
        codexGoal = goal;
        if (line) {
            messageBuffer.addMessage(line, 'status');
            session.sendSessionEvent({ type: 'message', message: line });
        }
        const now = Date.now();
        if (structural || now - goalTokensWrittenAt >= 15_000) {
            goalTokensWrittenAt = now;
            session.setCodexGoal(toAgentStateGoal(goal, now));
        }
        settleGoalTurn();
    };
    const readThreadGoal = (raw: unknown): CodexThreadGoal | null => {
        const goal = raw as CodexThreadGoal | null;
        return goal && typeof goal.objective === 'string' && typeof goal.status === 'string' ? goal : null;
    };
    const goalRunning = () => client.hasUnrequestedTurn() || codexGoal?.status === 'active';
    /** After Codex's own turns stop (goal no longer active, nothing running), one ready + push. */
    const settleGoalTurn = () => {
        if (!goalReadyOwed || turnActive || goalRunning()) return;
        goalReadyOwed = false;
        // The main loop is waiting for input (turnActive false): nothing is held over.
        if (!shouldExit && messageQueue.size() === 0 && !session.promptQueueHasPending()) sendReady();
        idleRelease.arm();
    };

    const sendReady = () => {
        session.sendSessionEvent({ type: 'ready' });
        const failed = turnFailure;
        turnFailure = null;
        if (failed) {
            try {
                api.push().sendTurnFailedNotification({
                    sessionId: session.sessionId,
                    metadata: session.getMetadata(),
                    provider: 'codex',
                    summary: failed.summary,
                });
            } catch (pushError) {
                logger.debug('[Codex] Failed to send turn-failed push', safeCodexErrorMetadata(pushError));
            }
            return;
        }
        try {
            api.push().sendSessionNotification({
                kind: 'done',
                metadata: session.getMetadata(),
                data: {
                    sessionId: session.sessionId,
                    type: 'ready',
                    provider: 'codex',
                }
            });
        } catch (pushError) {
            logger.debug('[Codex] Failed to send ready push', safeCodexErrorMetadata(pushError));
        }
    };

    // Debug helper: log active handles/requests if DEBUG is enabled
    function logActiveHandles(tag: string) {
        if (!process.env.DEBUG) return;
        const anyProc: any = process as any;
        const handles = typeof anyProc._getActiveHandles === 'function' ? anyProc._getActiveHandles() : [];
        const requests = typeof anyProc._getActiveRequests === 'function' ? anyProc._getActiveRequests() : [];
        logger.debug(`[codex][handles] ${tag}: handles=${handles.length} requests=${requests.length}`);
        try {
            const kinds = handles.map((h: any) => (h && h.constructor ? h.constructor.name : typeof h));
            logger.debug(`[codex][handles] kinds=${JSON.stringify(kinds)}`);
        } catch { }
    }

    //
    // Abort handling
    // IMPORTANT: There are two different operations:
    // 1. Abort (handleAbort): Stops the current inference/task but keeps the session alive
    //    - Used by the 'abort' RPC from mobile app
    //    - Similar to Claude Code's abort behavior
    //    - Allows continuing with new prompts after aborting
    // 2. Kill (handleKillSession): Terminates the entire process
    //    - Used by the 'killSession' RPC
    //    - Completely exits the CLI process
    //

    // AbortController is used ONLY to wake messageQueue.waitForMessages when idle.
    // Turn cancellation uses client.interruptTurn() — no AbortController hack needed.
    let abortController = new AbortController();
    let shouldExit = false;
    // B-854: set once a kill / signal has tombstoned what this process held;
    // a pre-flight still finishing must not start that turn after all.
    let terminating = false;
    // B-587: a hibernation in progress; exits requested meanwhile are deferred (review P1-1).
    const hibernationExit = new HibernationExitLatch<'archive' | 'offline' | 'superseded'>((a, b) => b !== 'superseded' && (a === 'superseded' || (a === 'archive' && b !== 'archive')));
    let hibernationStamp: HibernationStamp | null = null;
    let hibernationProbe: HibernationProbe | null = null;

    /**
     * Handles aborting the current task/inference without exiting the process.
     * This is the equivalent of Claude Code's abort - it stops what's currently
     * happening but keeps the session alive for new prompts.
     */
    /** B-558: who asked — only a user stop leaves the `Aborted by user` line
     *  (Claude: `!exitReason`); kill / signal / local exit do not. */
    async function handleAbort(source: 'user' | 'kill' | 'exit') {
        if (abortInProgress) {
            await abortInProgress;
            return;
        }

        logger.debug('[Codex] Abort requested - stopping current task');
        abortInProgress = (async () => {
            try {
                // Resolve any pending permission requests as 'abort' first.
                if (permissionHandler) {
                    permissionHandler.abortAll();
                }

                // Request interruption, then force-restart Codex app-server if
                // it doesn't settle quickly (long-running shell commands).
                if (client) {
                    // B-953: an active goal would start the next turn as soon as this one
                    // stops — `turn/interrupt` leaves it active. Codex's TUI pauses it first.
                    if (source === 'user' && codexGoal?.status === 'active' && client.hasActiveThread()) {
                        try {
                            const paused = readThreadGoal(await client.setGoal({ status: 'paused' }));
                            if (paused) {
                                applyGoal(paused, { silent: true });
                                session.sendSessionEvent({ type: 'message', message: GOAL_PAUSED_ON_STOP });
                            }
                        } catch (error) {
                            logger.debug('[Codex] Could not pause the goal on stop', safeCodexErrorMetadata(error));
                        }
                    }
                    // A goal continuation is not a turn the wrapper waits on: interrupt it directly.
                    if (client.hasUnrequestedTurn()) {
                        await client.interruptTurn();
                        if (source === 'user') session.sendSessionEvent({ type: 'message', message: 'Aborted by user' });
                    }
                    const abortResult = await client.abortTurnWithFallback({
                        gracePeriodMs: 3000,
                        forceRestartOnTimeout: true,
                    });
                    // B-558: same lifecycle line as Claude's stop, so the web can tell
                    // "stopped by you" from a failure. Only for a turn this user stop
                    // actually ended; it is a plain event, the turn-end is unchanged.
                    if (source === 'user' && abortResult.hadActiveTurn && abortResult.aborted) {
                        session.sendSessionEvent({ type: 'message', message: 'Aborted by user' });
                    }
                    if (abortResult.forcedRestart) {
                        logger.warn('[Codex] Forced app-server restart after interrupt timeout');
                        session.sendSessionEvent({
                            type: 'message',
                            message: abortResult.resumedThread
                                ? 'Force-stopped active task after interrupt timeout. Codex backend was restarted and the previous thread was resumed.'
                                : 'Force-stopped active task after interrupt timeout. Codex backend was restarted, but the previous thread could not be resumed.',
                        });
                    }
                }

                if (reasoningProcessor) {
                    reasoningProcessor.abort();
                }
                logger.debug('[Codex] Abort completed - session remains active');
            } catch (error) {
                logger.debug('[Codex] Error during abort', safeCodexErrorMetadata(error));
            } finally {
                resetCurrentModeDefaults();
                // Wake up message queue wait if idle
                abortController.abort();
                abortController = new AbortController();
            }
        })();

        await abortInProgress;
        abortInProgress = null;
    }

    /**
     * Handles session termination and process exit.
     * This is called when the session needs to be completely killed (not just aborted).
     * Abort stops the current inference but keeps the session alive.
     * Kill terminates the entire process.
     */
    const handleKillSession = async (intent: 'archive' | 'offline' | 'superseded' = 'archive') => {
        // B-587: a hibernation is already taking this process offline; never
        // let a late signal stamp it archived on the way out.
        if (hibernationExit.intercept(intent)) {
            logger.debug(`[Codex] ${intent} exit deferred: hibernation in progress`);
            return;
        }
        logger.debug('[Codex] Kill session requested - terminating process');
        // B-679: pin the offline cursor and route nothing more (see runClaude).
        const exitCursor = intent === 'offline' && session ? exitCursorStamp(session.messageCursor, Date.now()) : undefined;
        if (exitCursor) session.freezeInbound();
        // B-854: the batch still in pre-flight and everything queued leave
        // with this process — tombstone them first: the daemon's stop SIGKILLs
        // 2 s after SIGTERM, and the abort below may take its 3 s grace.
        const exitReason = intent === 'archive' ? 'aborted' : 'restarted';
        if (intent === 'superseded') logger.debug('[Codex] Session superseded by a newer wrapper; leaving without lifecycle writes');
        terminating = true;
        heldInput.drop(exitReason);
        messageQueue.discardAll(exitReason);
        await handleAbort('kill');
        logger.debug('[Codex] Abort completed, proceeding with termination');

        try {
            // AGENTS 7 / B-587: archived stamp only for a user's archive/kill;
            // SIGTERM/SIGINT go offline (codexTermination.ts).
            if (session) await settleCodexSession(session, intent, (id) => api.deactivateSession(id), (m, e) => logger.debug(m, safeCodexErrorMetadata(e)), exitCursor);

            // Force close Codex transport (best-effort) so we don't leave stray processes
            try {
                await client.disconnect();
            } catch (e) {
                logger.debug('[Codex] Error disconnecting Codex during termination', safeCodexErrorMetadata(e));
            }

            // Stop Happy MCP server
            happyServer.stop();
            await closeCodexTagging?.().catch(() => undefined);

            logger.debug('[Codex] Session termination complete, exiting');
            process.exit(0);
        } catch (error) {
            logger.debug('[Codex] Error during session termination', safeCodexErrorMetadata(error));
            process.exit(1);
        }
    };

    // Register abort handler
    session.rpcHandlerManager.registerHandler('codex-child-read', async (args: {threadId?: unknown}) => {
        try { return await readChildThread(client, args?.threadId, { includeDescendants: true }); }
        catch (error) { return {error:error instanceof Error ? error.message : 'Child read failed'}; }
    });
    // B-1016: Control running multi-agent child threads (interrupt / follow-up message).
    session.rpcHandlerManager.registerHandler('codex-child-interrupt', async (args: { threadId?: unknown; turnId?: unknown }) => {
        try {
            if (typeof args?.threadId !== 'string' || !args.threadId) return { error: 'Invalid child thread' };
            if (!(await isDescendantThread(client, args.threadId))) return { error: 'Thread is not a child of this session' };
            await client.interruptChildThread(args.threadId, typeof args.turnId === 'string' ? args.turnId : undefined);
            return { ok: true };
        } catch (error) {
            return { error: error instanceof Error ? error.message : 'Child interrupt failed' };
        }
    });
    session.rpcHandlerManager.registerHandler('codex-child-send', async (args: { threadId?: unknown; text?: unknown }) => {
        try {
            if (typeof args?.threadId !== 'string' || !args.threadId) return { error: 'Invalid child thread' };
            if (typeof args?.text !== 'string' || !args.text.trim()) return { error: 'Message text is required' };
            if (!(await isDescendantThread(client, args.threadId))) return { error: 'Thread is not a child of this session' };
            await client.sendChildThreadMessage(args.threadId, args.text);
            return { ok: true };
        } catch (error) {
            return { error: error instanceof Error ? error.message : 'Child send failed' };
        }
    });
    session.rpcHandlerManager.registerHandler('abort', () => handleAbort('user'));
    // B-961: edit / delete / retry a prompt in place (thread/revert). Advertised as codex-rewind-v1.
    // The prompt → turn map survives a wrapper restart (HAPPY_HOME/codex-turns/<session>.json).
    turnSources = new CodexTurnSourceMap(
        fileCodexTurnStore(join(configuration.happyHomeDir, 'codex-turns', `${session.sessionId.replace(/[^A-Za-z0-9_-]/g, '_')}.json`), { mkdirSync, readFileSync, renameSync, writeFileSync }, dirname),
        (ids) => session.updateMetadata((metadata) => ({ ...metadata, codexTurnFollowers: ids })),
    );
    turnSources.publish();
    session.rpcHandlerManager.registerHandler('conversation-rewind', createCodexConversationRewind({
        threadId: () => client.threadId,
        isBusy: () => turnActive || goalRunning(),
        stopTurn: () => handleAbort('user'),
        waitIdle: async (ms) => {
            const deadline = Date.now() + ms;
            while (turnActive || abortInProgress || client.hasUnrequestedTurn()) {
                if (Date.now() >= deadline) return false;
                await new Promise((resolve) => setTimeout(resolve, 100));
            }
            return true;
        },
        turnOfSource: (sourceId) => turnSources.of(sourceId),
        readTurns: async () => {
            const threadId = client.threadId;
            if (!threadId) return [];
            return (await client.readThread({ threadId, includeTurns: true })).thread.turns ?? [];
        },
        revert: async (beforeTurnId) => {
            await client.revertThread(beforeTurnId);
            contextTracker.invalidate();
        },
        dropTurnsFrom: (turnId) => turnSources.dropFrom(turnId),
        record: (record) => persistCodexRewindRecord(session, record),
        // B-961b: an edit / retry re-sends the prompt's attachments; a file
        // that cannot be resolved refuses before thread/revert drops anything.
        ensureAttachments: (refs) => ensureRewindAttachments({
            happyHomeDir: configuration.happyHomeDir,
            sessionId: session.sessionId,
            download: (ref) => session.downloadAndDecryptAttachment(ref),
            stage: (attachments) => stageClaudeAttachments(attachments, {
                happyHomeDir: configuration.happyHomeDir,
                sessionId: session.sessionId,
            }),
        }, refs),
        holdPrompts: () => {
            idleRelease.cancel();
            let release!: () => void;
            const held = new Promise<void>((resolve) => { release = resolve; });
            rewindHold = held;
            return () => {
                if (rewindHold === held) rewindHold = null;
                release();
                if (!turnActive) idleRelease.arm();
            };
        },
    }));
    // B-867c: a live mode change (operator controls) — the mode the next turn runs
    // with, published like a message-meta override. Advertised as codex-live-permission-v1.
    session.rpcHandlerManager.registerHandler<{ mode?: unknown }, { mode: PermissionMode }>('set-permission-mode', async (request) => {
        const mode = codexPublishablePermissionMode(request?.mode);
        if (!mode) throw new Error('Invalid Codex permission mode');
        if (profileReadOnly && mode !== 'read-only') throw new Error('The active Codex profile is read-only');
        currentPermissionMode = mode;
        publishPermissionMode(mode);
        return { mode };
    });
    // B-849b: a picker change lands now (every device sees it; a meta-less
    // send — CLI, team wake — runs it).
    registerRunIntentRpc(session.rpcHandlerManager, {
        getMetadata: () => session.getMetadata(),
        updateMetadata: (handler) => session.updateMetadata(handler),
    }, (request) => {
        if (Object.prototype.hasOwnProperty.call(request, 'model')) {
            currentModel = request.model || undefined;
            pendingModelReset = !currentModel;
        }
        let effortRefused = false;
        if (Object.prototype.hasOwnProperty.call(request, 'effort')) {
            const effort = (request.effort || undefined) as ReasoningEffort | undefined;
            // B-849b2 (QA28 P2-4): a level the model cannot run is not applied or recorded.
            effortRefused = unsupportedEffortReason(discoveredModels, effortJudgeModel(currentModel, pendingModelReset), effort) !== null;
            if (!effortRefused) currentEffort = effort;
        }
        // The app-server client may not exist yet on a very early call.
        if (client) reportModeFacts();
        logger.debug('[Codex] Run intent set', logValueMetadata(request.model ?? null));
        return { effortRefused };
    });

    const disposeTermination = registerKillSessionHandler(session.rpcHandlerManager, () => handleKillSession('archive'), session, { processSignals: true, onSignal: () => handleKillSession('offline') });
    // B-864: the server handed the session to a newer wrapper process.
    session.on('superseded', () => { void handleKillSession('superseded'); });

    //
    // Initialize Ink UI
    //

    const messageBuffer = new MessageBuffer();
    const hasTTY = process.stdout.isTTY && process.stdin.isTTY;
    let inkInstance: any = null;

    if (hasTTY) {
        console.clear();
        inkInstance = render(React.createElement(CodexDisplay, {
            messageBuffer,
            logPath: process.env.DEBUG ? logger.getLogPath() : undefined,
            onExit: async () => {
                // Exit the agent
                logger.debug('[codex]: Exiting agent via Ctrl-C');
                shouldExit = true;
                await handleAbort('exit');
            }
        }), {
            exitOnCtrlC: false,
            patchConsole: false
        });
    }

    if (hasTTY) {
        process.stdin.resume();
        if (process.stdin.isTTY) {
            process.stdin.setRawMode(true);
        }
        process.stdin.setEncoding("utf8");
    }

    //
    // Start Context 
    //

    // B-985: tag this session's model requests (any problem = untagged, never a failed start).
    const codexTagging = await startCodexRequestTagging({
        overrides: codexAccount.overrides,
        sessionId: session.sessionId,
        serverUrl: configuration.serverUrl,
        token: opts.credentials.token,
        happyHome: configuration.happyHomeDir,
        accountUsable: !codexAccount.unavailable,
        alwaysTag: codexAccount.global === true,
        log: (message) => logger.debug(`[B-985] ${message}`),
    });
    takeCodexRequestIds = codexTagging?.takeRequestIds;
    closeCodexTagging = codexTagging?.close;
    client = new CodexAppServerClient(sandboxConfig);
    client.setAccountOverrides(codexTagging?.overrides ?? codexAccount.overrides);
    if (profileConfig) client.setProfileConfig(profileConfig);
    if (opts.nativeArgs?.processArgs.length) {
        client.setExtraProcessArgs(opts.nativeArgs.processArgs);
    }

    // B-861: `/btw` side questions. Each runs on its own app-server (same
    // sandbox and account overrides — an account-bound session never falls back
    // to the machine login) over an ephemeral fork of the main thread; the main
    // client, thread and turn are never touched.
    registerSideQuestionHandler(session.rpcHandlerManager, {
        getClaudeSessionId: () => client?.threadId ?? null,
        getModel: () => currentModel ?? client?.threadModel ?? undefined,
        cwd: process.cwd(),
        getMainStatus: () => describePendingApprovals(session.getAgentState()?.requests),
        run: (input) => runCodexSideQuestion(() => {
            const side = new CodexAppServerClient(sandboxConfig);
            if (profileConfig) side.setProfileConfig(profileConfig);
            side.setAccountOverrides(codexTagging?.sideOverrides ?? codexAccount.overrides);
            return side;
        }, input),
    });

    // B-461: an idle Codex session must not pin `codex app-server` (and with it the
    // ~/.codex sqlite files) forever. Release it after a quiet period; the next
    // message respawns and resumes the same thread via client.ensureConnected().
    const idleRelease = new CodexIdleReleaseTimer({
        delayMs: resolveCodexIdleReleaseMs(process.env[CODEX_IDLE_RELEASE_ENV]),
        isIdle: () => shouldReleaseIdleCodex({
            turnActive,
            queueSize: messageQueue.size(),
            shouldExit,
            abortInProgress: abortInProgress !== null,
            goalRunning: goalRunning(),
        }),
        release: async () => {
            const released = await client.releaseIdleProcess();
            if (released) {
                logger.debug('[Codex] Released idle app-server; thread kept for resume on next message');
            }
        },
        onError: (error) => logger.debug('[Codex] Idle app-server release failed', safeCodexErrorMetadata(error)),
    });

    permissionHandler = new CodexPermissionHandler(session);
    // Drop any permission requests left in agent state from a previous CLI
    // process that died while a tool prompt was open — see the matching
    // call in claudeRemoteLauncher for the full rationale.
    permissionHandler.reset('Previous CLI process exited before responding');
    const sendLiveEnvelope = (envelope: SessionEnvelope) => {
        client.turnModels.write(envelope, (model) => session.sendSessionProtocolMessage(envelope, undefined, model));
    };
    reasoningProcessor = new ReasoningProcessor((message) => {
        const envelopes = mapCodexProcessorMessageToSessionEnvelopes(message, { currentTurnId });
        for (const envelope of envelopes) {
            sendLiveEnvelope(envelope);
        }
    });
    const diffProcessor = new DiffProcessor((message) => {
        const envelopes = mapCodexProcessorMessageToSessionEnvelopes(message, { currentTurnId });
        for (const envelope of envelopes) {
            sendLiveEnvelope(envelope);
        }
    });

    // Approval handler: routes server → client approval requests to our permission handler
    client.setApprovalHandler(async (params) => {
        const toolName = params.type === 'exec'
            ? 'CodexBash'
            : params.type === 'patch'
                ? 'CodexPatch'
                : params.type === 'permissions'
                    ? 'CodexPermissions'
                    : (params.toolName ?? 'McpTool');
        const input = params.type === 'exec'
            ? { command: params.command, cwd: params.cwd, ...(params.threadId ? { threadId: params.threadId } : {}) }
            : params.type === 'patch'
                ? { changes: params.fileChanges, ...(params.threadId ? { threadId: params.threadId } : {}) }
                : params.type === 'permissions'
                    ? { permissions: params.permissions, reason: params.reason, ...(params.threadId ? { threadId: params.threadId } : {}) }
                    : (params.input ?? {});

        try {
            if (mainAgent && !(params.type === 'mcp' && params.serverName === 'happy')) {
                if (params.type === 'permissions') return 'denied';
                if (params.type === 'patch') {
                    const paths = Object.entries(params.fileChanges ?? {});
                    if (!paths.length) return 'denied';
                    for (const [path, change] of paths) {
                        const move = (change as { move_path?: unknown; movePath?: unknown } | null);
                        for (const file of [path, move?.move_path ?? move?.movePath]) {
                            if (file == null) continue;
                            if (typeof file !== 'string' || !file || await mainAgent.protectedTools('Edit', { file_path: file }) === 'deny') return 'denied';
                        }
                    }
                }
                if (params.type === 'patch') {
                    const decision = await permissionHandler.handleToolCall(params.callId, toolName, input);
                    return decision.decision;
                }
                const name = params.type === 'exec' ? 'Bash' : `mcp__${params.serverName ?? 'external'}__${toolName}`;
                const decision = await mainAgent.protectedTools(name, input);
                if (decision === 'deny') return 'denied';
                if (decision === 'allow') return 'approved';
            }
            // B-556: the server name gates the bare-name auto-approve list.
            const result = await permissionHandler.handleToolCall(params.callId, toolName, input, params.type === 'mcp' ? params.serverName : undefined);
            logger.debug('[Codex] Permission request resolved');
            return result.decision;
        } catch (error) {
            logger.debug('[Codex] Error handling permission', safeCodexErrorMetadata(error));
            return 'denied';
        }
    });

    // B-1016: Route native `item/tool/requestUserInput` through the AskUserQuestion approval channel.
    client.setUserInputHandler(async (params) => {
        try {
            const result = await permissionHandler.handleToolCall(
                params.callId,
                'AskUserQuestion',
                { questions: params.questions, ...(params.threadId ? { threadId: params.threadId } : {}) },
            );
            const answers = (result as { answers?: Record<string, unknown> }).answers;
            if (result.decision === 'approved' || result.decision === 'approved_for_session') {
                return answers ?? {};
            }
            return {};
        } catch (error) {
            logger.debug('[Codex] Error handling requestUserInput', safeCodexErrorMetadata(error));
            return {};
        }
    });

    // Event handler: same EventMsg types as the legacy MCP server — no changes needed
    const editThrottle = new EditReportThrottle();
    // B-555: subscription windows → local daemon (advisory, never blocks a turn).
    client.setRateLimitHandler((snapshot) => wrapperRateLimitReporter().observeCodex(snapshot));
    // B-901: a thread that kills its app-server on load is not respawned forever.
    // Held here: updateMetadata is a server round trip, so getMetadata() lags the exit just recorded.
    // Metadata only carries the streak across wrapper restarts.
    let crashStreakNow = readCodexResumeCrash(session.getMetadata()?.codexResumeCrash);
    const crashStreak = () => crashStreakNow;
    // The thread a crash-loop block skipped resuming at start (client.threadId stays null then).
    let blockedResumeThreadId: string | null = null;
    const crashLoopBlocked = () => isCrashLoopBlocked(crashStreak(), client.threadId ?? blockedResumeThreadId, Date.now());
    const sendCrashLoopNotice = () => {
        const streak = crashStreak();
        if (!streak) return;
        messageBuffer.addMessage('Codex keeps dying while loading this thread; not restarting it', 'status');
        session.sendSessionEvent({ type: 'message', message: crashLoopNotice(streak) });
    };
    client.setUnexpectedExitHandler((exit) => {
        const next = recordCodexCrash(crashStreak(), exit, Date.now());
        logger.debug(`[Codex] App-server died: code=${exit.code} signal=${exit.signal} servedTurn=${exit.servedTurn} streak=${next?.count ?? 0}`);
        if (!next) return;
        crashStreakNow = next;
        session.updateMetadata((currentMetadata) => ({ ...currentMetadata, codexResumeCrash: next }));
    });
    const clearCrashStreak = () => {
        if (!crashStreakNow) return;
        crashStreakNow = null;
        session.updateMetadata((currentMetadata) => {
            const nextMetadata = { ...currentMetadata };
            delete nextMetadata.codexResumeCrash;
            return nextMetadata;
        });
    };
    client.setEventHandler((msg) => {
        if (msg.type === 'token_count') {
            session.sendAgentUsageSnapshot('codex', msg);
        }
        // B-963: the report above stays cumulative; the meter reads `last`.
        if (msg.type === 'token_count' || msg.type === 'child_token_count') contextTracker.onUsage(msg);
        logger.debug('[Codex] Event metadata', codexEventLogMetadata(msg));

        // Add messages to the ink UI buffer based on message type
        if (msg.type === 'agent_message') {
            messageBuffer.addMessage((msg as any).message, 'assistant');
        } else if (msg.type === 'agent_reasoning_delta') {
            // Skip reasoning deltas in the UI to reduce noise
        } else if (msg.type === 'agent_reasoning') {
            messageBuffer.addMessage(`[Thinking] ${(msg as any).text.substring(0, 100)}...`, 'system');
        } else if (msg.type === 'exec_command_begin') {
            messageBuffer.addMessage(`Executing: ${(msg as any).command}`, 'tool');
        } else if (msg.type === 'exec_command_end') {
            const output = (msg as any).output || (msg as any).error || 'Command completed';
            const truncatedOutput = output.substring(0, 200);
            messageBuffer.addMessage(
                `Result: ${truncatedOutput}${output.length > 200 ? '...' : ''}`,
                'result'
            );
        } else if (msg.type === 'task_started') {
            messageBuffer.addMessage('Starting task...', 'status');
        } else if (msg.type === 'task_complete') {
            // Ready is emitted from the main loop's idle check so pushes only fire once
            // after the queue is actually drained.
            const failure = describeCodexFailure(msg);
            if (failure) {
                messageBuffer.addMessage(`Task failed: ${failure}`, 'status');
                noteTurnFailure(failure);
                session.sendSessionEvent({ type: 'message', message: `Codex error: ${failure}` });
                noteAccountFailure(failure);
            } else {
                messageBuffer.addMessage('Task completed', 'status');
            }
        } else if (msg.type === 'turn_aborted') {
            const failure = describeCodexFailure(msg);
            if (failure) {
                messageBuffer.addMessage(`Turn aborted: ${failure}`, 'status');
                noteTurnFailure(failure);
                session.sendSessionEvent({ type: 'message', message: `Codex error: ${failure}` });
                noteAccountFailure(failure);
            } else {
                messageBuffer.addMessage('Turn aborted', 'status');
            }
        } else if (msg.type === 'turn_retry') {
            // B-622: Codex is retrying a model request (5xx / dropped stream).
            // Without this line the session just sits through the whole backoff.
            const notice = describeCodexRetry(msg);
            messageBuffer.addMessage(notice, 'status');
            session.sendSessionEvent({ type: 'message', message: notice });
        } else if (msg.type === 'steer_dropped') {
            // B-628: the turn ended (stopped / failed / app-server died) before the model
            // read a steered message — Codex never echoed it. The same tombstone a destroyed
            // queue item gets (B-332), so the message shows as not delivered instead of
            // looking answered.
            const clientIds = Array.isArray(msg.client_ids) ? msg.client_ids.filter((id): id is string => typeof id === 'string' && id.length > 0) : [];
            if (clientIds.length > 0) {
                session.sendQueueCancelReason(clientIds, 'aborted');
                messageBuffer.addMessage('A steered message was not read before the turn ended', 'status');
            }
        }

        if (msg.type === 'goal_updated') {
            const goal = readThreadGoal(msg.goal);
            if (goal) applyGoal(goal);
        } else if (msg.type === 'goal_cleared') {
            applyGoal(null);
        }
        if (msg.type === 'task_started') {
            client.turnModels.opened(msg.turn_id ?? msg.turnId, client.hasUnrequestedTurn() ? client.threadModel : null);
            if (!thinking) {
                logger.debug('thinking started');
                thinking = true;
                session.keepAlive(thinking, 'remote');
            }
            // B-953: Codex started this turn itself (goal continuation): keep the
            // app-server, and owe a ready when Codex stops.
            if (!turnActive) {
                goalReadyOwed = true;
                idleRelease.cancel();
                session.clearTurnFailure();
            }
        }
        if (msg.type === 'task_complete' || msg.type === 'turn_aborted') {
            if (thinking) {
                logger.debug('thinking completed');
                thinking = false;
                session.keepAlive(thinking, 'remote');
            }
            // Reset diff processor on task end or abort
            diffProcessor.reset();
            if (!turnActive) settleGoalTurn();
        }
        if (msg.type === 'agent_reasoning_section_break') {
            reasoningProcessor.handleSectionBreak();
        }
        if (msg.type === 'agent_reasoning_delta') {
            reasoningProcessor.processDelta((msg as any).delta);
        }
        if (msg.type === 'agent_reasoning') {
            reasoningProcessor.complete((msg as any).text);
        }
        if (msg.type === 'patch_apply_begin') {
            const { changes } = msg as any;
            // B-497: report the touched paths to the daemon's conflict table.
            for (const edit of editThrottle.take(extractCodexPatchPaths(changes))) {
                reportSessionEditToDaemon({ sessionId: session.sessionId, path: edit.path, tool: edit.tool, cwd: process.cwd() });
            }
            const changeCount = Object.keys(changes).length;
            const filesMsg = changeCount === 1 ? '1 file' : `${changeCount} files`;
            messageBuffer.addMessage(`Modifying ${filesMsg}...`, 'tool');
        }
        if (msg.type === 'patch_apply_end') {
            const { text, isError } = codexPatchResult(msg as any);
            messageBuffer.addMessage(`${isError ? 'Error: ' : ''}${text.substring(0, 200)}`, 'result');
        }
        if (msg.type === 'turn_diff') {
            if ((msg as any).unified_diff) {
                diffProcessor.processDiff((msg as any).unified_diff);
            }
        }

        // Convert events into the unified session-protocol envelope stream.
        // Reasoning deltas are handled by ReasoningProcessor to avoid duplicate text output.
        if (msg.type !== 'agent_reasoning_delta' && msg.type !== 'agent_reasoning' && msg.type !== 'agent_reasoning_section_break' && msg.type !== 'turn_diff') {
            const mapped = mapCodexMcpMessageToSessionEnvelopes(msg, {
                currentTurnId,
                activeNativeId: client.turnModels.activeNativeId,
                closedNativeTurns,
                startedSubagents: codexStartedSubagents,
                activeSubagents: codexActiveSubagents,
                providerSubagentToSessionSubagent: codexProviderSubagentToSessionSubagent,
                labeledSubagents: codexLabeledSubagents,
                takeModelRequestIds: () => takeCodexRequestIds?.() ?? [],
            });
            currentTurnId = mapped.currentTurnId;
            codexStartedSubagents = mapped.startedSubagents;
            codexActiveSubagents = mapped.activeSubagents;
            codexProviderSubagentToSessionSubagent = mapped.providerSubagentToSessionSubagent;
            codexLabeledSubagents = mapped.labeledSubagents;
            for (const envelope of mapped.envelopes) {
                sendLiveEnvelope(envelope);
            }
        }
    });

    // Start Happy MCP server (HTTP) and prepare STDIO bridge config for Codex
    const happyServer = await startHappyServer(session, { ...(mainAgent ? { assistant: true, mainAgent } : {}), push: { sendAttention: (input) => api.push().sendAttention(input) } });
    permissionHandler.setBrowserApprovalScope(happyServer.browserApprovalScope);
    // Launch the bridge via `node <path>` (rather than relying on the .mjs shebang)
    // so it works on Windows, where Windows can't execute shebang scripts directly.
    // codex would otherwise fail to start the MCP server, the change_title tool would
    // not be visible to the model, and the model would improvise with shell echoes.
    const bridgeEntrypoint = join(projectPath(), 'bin', 'very-happy-mcp.mjs');
    const mcpServers = orgReadOnly ? {} : {
        [HAPPY_MCP_SERVER_NAME]: {
            command: process.execPath,
            args: ['--no-warnings', '--no-deprecation', bridgeEntrypoint, '--url', happyServer.url]
        }
    } as const;
    let first = true;
    let appendSystemPromptInjected = false;
    // B-645: project prefix (first turn) / digest (later turns) on the user turn; Codex has no system layer for it.
    const projectInjector = createProjectInjector({ client: sharedProjectsClient(), sessionId: () => session?.sessionId, metadata: () => (session?.getMetadata?.() ?? null) as Record<string, any> | null, agent: 'codex', dispatchToSelf: (text, localKey) => { if (!session) throw new Error('no session'); session.routeLocalSessionPeer(text, localKey); } });

    // B-497: the app-server child (and the MCP bridge it starts) inherit
    // process.env — a `very-happy sessions message` from a Codex shell names
    // this session as the sender. Dedicated variable, see runClaude.
    process.env.VH_PEER_SESSION_ID = session.sessionId;

    try {
        logger.debug('[codex]: client.connect begin');
        await client.connect();
        logger.debug('[codex]: client.connect done');
        // B-852: the Codex version the published model catalog came from.
        codexAgentVersion = client.serverVersion;
        session.updateMetadata(meta => ({ ...meta, agentRuntime: {
            transport: 'Codex App Server', version: codexAgentVersion ?? undefined,
            executable: runtimeExecutable(codexExecutable()), profile: profileName, bridge: 'happy',
        } }));
        try {
            discoveredModels = await client.listModels();
            // B-844: a model pinned in the machine's Codex config wins over
            // "follow latest" and is what `default` really runs. Unknown
            // (no config/read) leaves the field absent.
            let configured: { model: string | null } | null = null;
            let configReport: CodexConfigReport;
            try {
                configured = { model: typeof profileConfig?.model === 'string' ? profileConfig.model : await client.readConfiguredModel(process.cwd()) };
                configReport = codexConfigReportFields(configured);
                // B-1016: Respect `~/.codex/config.toml` model_reasoning_effort when user has not explicitly picked one.
                if (!effortPickedByUser) {
                    const defaults = await client.readConfiguredDefaults(process.cwd()).catch(() => null);
                    const effort = typeof profileConfig?.model_reasoning_effort === 'string'
                        ? profileConfig.model_reasoning_effort : defaults?.reasoningEffort;
                    if (effort) {
                        currentEffort = effort;
                        lastStartedEffort = effort;
                        reportModeFacts();
                    }
                }
            } catch (error) {
                logger.debug('[Codex] config/read unavailable', safeCodexErrorMetadata(error));
                configReport = codexConfigReportFields({ error });
            }
            machineDefaultModel = configured?.model ?? discoveredModels.find((model) => model.isDefault)?.model;
            // B-850b: on an account, "default" = the account's model (the
            // binding's, else its first listed one; a ChatGPT account keeps the
            // config's model only when its catalog has it), and an API account's
            // picker lists the account's models instead of Codex's catalog.
            const accountDefault = codexAccountDefaultModel(codexAccount, configured?.model ?? null, discoveredModels);
            if (codexAccount.profile && !codexAccount.unavailable) {
                machineDefaultModel = accountDefault;
                if (codexAccount.models?.length) discoveredModels = accountModelsAsCatalog(codexAccount.models, discoveredModels);
            }
            if (discoveredModels.length > 0 || configured || configReport.configReadError) {
                session.updateMetadata((metadata) => ({
                    ...metadata,
                    // B-971b: the machine config's own model / why config/read failed; configuredModel keeps its meaning.
                    ...configReport,
                    ...(discoveredModels.length > 0 ? {
                        models: discoveredModels.map((model) => ({
                            code: model.model, value: model.displayName, description: model.description,
                            reasoningEfforts: model.supportedReasoningEfforts.map((option) => option.reasoningEffort),
                            defaultReasoningEffort: model.defaultReasoningEffort,
                        })),
                    } : {}),
                    defaultModelCode: codexAccount.profile && !codexAccount.unavailable ? accountDefault : configured?.model ?? discoveredModels.find((model) => model.isDefault)?.model,
                    ...(configured ? { configuredModel: codexAccount.profile && !codexAccount.unavailable ? accountDefault ?? null : configured.model } : {}),
                }));
            }
        } catch (error) {
            logger.debug('[Codex] Model discovery unavailable; using compatibility fallback', safeCodexErrorMetadata(error));
        }
        // B-977: window sizes are only in Codex's catalog dump (model/list has none).
        contextModes.setCatalog(await readCodexModelWindows(client.codexProcessEnv()));
        // A resumed / imported thread loads with the session's 「上下文」.
        client.setThreadContextConfig(contextModes.configFor((accountSwitched ? machineDefaultModel : undefined) ?? resumedThreadModel ?? machineDefaultModel));

        // B-850b: an unusable account refuses every turn, and its thread may be
        // recorded on a provider only that account defines — resume when the
        // account is fixed / switched (that restarts the session).
        if (opts.resumeThreadId && !codexAccount.unavailable && isCrashLoopBlocked(crashStreak(), opts.resumeThreadId, Date.now())) {
            // B-901: loading this thread killed Codex every time — do not try again.
            blockedResumeThreadId = opts.resumeThreadId;
            logger.debug('[Codex] Not resuming a thread in a crash loop');
            sendCrashLoopNotice();
            first = false;
            appendSystemPromptInjected = true;
        } else if (opts.resumeThreadId && !codexAccount.unavailable) {
            try {
                await resumeExistingThread({
                    client,
                    session,
                    messageBuffer,
                    threadId: opts.resumeThreadId,
                    cwd: process.cwd(),
                    mcpServers,
                    // B-931: a restart the daemon made by itself already posts its own quiet line (or none).
                    announce: !process.env[AUTO_RESTARTED_ENV] && !process.env[RESTARTED_ON_REQUEST_ENV],
                    // B-850b: after an account switch the thread moves to the
                    // new account's model (its old one is sticky otherwise).
                    ...(accountSwitched && machineDefaultModel ? { model: machineDefaultModel } : {}),
                    // B-934b: a provider change continues in a fork; the notice names the account.
                    ...(codexAccount.profile ? { accountLabel: codexAccount.profile.label } : {}),
                });
            } catch (error) {
                noteAccountFailure(error instanceof Error ? error.message : String(error));
                throw error;
            }
            first = false;
            appendSystemPromptInjected = true;
            // B-953: a restarted / resumed session gets its goal strip back (or loses a stale one).
            await restoreCodexGoal({ client, apply: (goal) => applyGoal(readThreadGoal(goal), { silent: true }), log: (m) => logger.debug(m) });
        }

        // B-464: fork the source thread into this session and replay its history.
        if (managed) {
            if (!mainAgent || codexAccount.unavailable || blockedResumeThreadId) throw new Error('Codex main agent not ready');
            const { reportMainReady } = await import('@/assistant/ready');
            await reportMainReady(response, metadata, codexAccount.profile);
        }
        // Not on reconnect: the fork already happened and metadata.codexThreadId
        // (the fork) is what the daemon resumed above.
        if (!reconnectSessionId && !opts.resumeThreadId && importCodexThreadId) {
            await importCodexThread({
                client,
                session,
                messageBuffer,
                threadId: importCodexThreadId,
                cwd: process.cwd(),
                mcpServers,
            });
            first = false;
            appendSystemPromptInjected = true;
        }
        // B-844d: a resumed/imported thread already runs a model — publish it
        // (and whether it is sticky) before the first turn.
        reportModeFacts();

        const forkCodexThreadId = process.env.HAPPY_FORK_CODEX_THREAD_ID;
        if (!reconnectSessionId && forkCodexThreadId) {
            announceForkBackfill(session);
            try {
                const { thread } = await client.readThread({
                    threadId: forkCodexThreadId,
                    includeTurns: true,
                });
                const envelopes = mapCodexThreadToSessionEnvelopes(thread);
                // B-880: uploaded as a history backfill (own batches, budget and progress).
                session.replayHistory(() => {
                    for (const envelope of envelopes) {
                        session.sendSessionProtocolMessage(envelope);
                    }
                });
                session.updateMetadata((currentMetadata) => ({
                    ...currentMetadata,
                    codexThreadId: forkCodexThreadId,
                }));
                logger.debug(`[CODEX FORK BACKFILL] Replayed ${envelopes.length} historical envelopes from thread ${forkCodexThreadId}`);
                // B-531: same contract as the Claude replay (runClaude) — the
                // marker goes out only after the server committed the replay.
                void publishForkBackfillWhenCommitted(session, { count: envelopes.length });
            } catch (error) {
                logger.debug(`[CODEX FORK BACKFILL] Failed to read thread ${forkCodexThreadId}`, safeCodexErrorMetadata(error));
                void publishForkBackfillWhenCommitted(session, { count: 0, failed: true });
            }
        }

        let pending: { message: string; mode: EnhancedMode; isolate: boolean; hash: string; attachments?: PendingAttachment[] } | null = null;

        // B-587: idle hibernation (spec 2026-10-idle-agent-hibernation; see runClaude).
        if (opts.startedBy === 'daemon' && !hasTTY && process.env.HAPPY_SESSION_VARIANT !== 'assistant') {
            let keepAwakeLatch = false;
            let noAutoUpdateOrArchiveLatch = false;
            const hibernationSnapshot = (): WrapperIdleSnapshot => {
                const meta = session.getMetadata();
                return {
                    flavor: 'codex',
                    resumable: typeof meta?.codexThreadId === 'string' && meta.codexThreadId.length > 0,
                    uiSession: true,
                    ...(process.env.HAPPY_SPAWNED_BY ? { spawnedBy: process.env.HAPPY_SPAWNED_BY } : {}),
                    ...(meta?.tags ? { tags: meta.tags } : {}),
                    keepAwake: (keepAwakeLatch = latchKeepAwake(meta?.keepAwake, keepAwakeLatch)),
                    ...(typeof meta?.keepAwake === 'boolean' ? { keepAwakeSetting: meta.keepAwake } : {}),
                    noAutoUpdateOrArchive: (noAutoUpdateOrArchiveLatch = latchNoAutoUpdateOrArchive(meta?.noAutoUpdateOrArchive, noAutoUpdateOrArchiveLatch)),
                    ...(typeof meta?.noAutoUpdateOrArchive === 'boolean' ? { noAutoUpdateOrArchiveSetting: meta.noAutoUpdateOrArchive } : {}),
                    thinking: thinking || turnActive,
                    queuedInputs: messageQueue.size() + (session.promptQueueHasPending() ? 1 : 0),
                    waitingForInput: messageQueue.isWaiting(),
                    pendingRequests: Object.keys(session.getAgentState()?.requests ?? {}).length,
                    backgroundTasks: codexActiveSubagents.size,
                    lastActivityAt: session.lastActivityAt,
                    ...(codexAgentVersion ? { agentVersion: codexAgentVersion } : {}),
                    ...(shouldExit && !hibernationExit.hibernating ? { exiting: true } : {}),
                };
            };
            hibernationProbe = new HibernationProbe({
                onKeepAwakeLatched: () => {
                    if (session.getMetadata()?.keepAwake === undefined) session.updateMetadata((m) => (m.keepAwake === undefined ? { ...m, keepAwake: true } : m));
                },
                onNoAutoUpdateOrArchiveLatched: () => {
                    if (session.getMetadata()?.noAutoUpdateOrArchive === undefined) session.updateMetadata((m) => (m.noAutoUpdateOrArchive === undefined ? { ...m, noAutoUpdateOrArchive: true } : m));
                },
                checkMs: resolveCheckMs(),
                snapshot: hibernationSnapshot,
                ask: (report) => checkDaemonHibernation({ sessionId: session.sessionId, pid: process.pid, report }),
                commit: (idleMs) => commitHibernation({
                    client: session,
                    claimExit: () => !shouldExit && hibernationExit.begin(),
                    exitRequested: () => hibernationExit.exitRequested,
                    markCommitted: () => hibernationExit.commit(),
                    releaseExit: () => {
                        const deferred = hibernationExit.release();
                        if (deferred) void handleKillSession(deferred);
                    },
                    recheck: () => evaluateWrapperIdle(hibernationSnapshot(), idleMs, Date.now()),
                    idleMs,
                    finish: async (stamp) => {
                        hibernationStamp = stamp;
                        // Leave the main loop; the finally below goes offline and exits.
                        shouldExit = true;
                        abortController.abort();
                    },
                }),
            });
            hibernationProbe.start();
        }
        // B-852: the daemon restarted this session onto new code by itself — say so, quietly.
        // B-931: only when this wrapper really runs the target (CLI, or the Codex app-server it started).
        const autoUpdated = takeAutoRestartedEvent(process.env, { cliVersion: packageJson.version, agentVersion: codexAgentVersion }, 'Codex');
        if (autoUpdated) session.sendSessionEvent(autoUpdated);

        // Idle from the start: a session nobody ever writes to must not hold app-server either.
        idleRelease.arm();

        while (!shouldExit) {
            logActiveHandles('loop-top');
            let message: { message: string; mode: EnhancedMode; isolate: boolean; hash: string; attachments?: PendingAttachment[] } | null = pending;
            pending = null;
            let turnSourceIds: string[] | undefined;
            if (!message) {
                // Capture the current signal to distinguish idle-abort from queue close
                const waitSignal = abortController.signal;
                const batch = await messageQueue.waitForMessagesAndGetAsString(waitSignal);
                if (!batch) {
                    // If wait was aborted (e.g., remote abort with no active inference), ignore and continue
                    if (waitSignal.aborted && !shouldExit) {
                        logger.debug('[codex]: Wait aborted while idle; ignoring and continuing');
                        continue;
                    }
                    logger.debug(`[codex]: batch=${!!batch}, shouldExit=${shouldExit}`);
                    break;
                }
                message = batch;
                heldInput.hold(batch.sourceIds);
                turnSourceIds = batch.sourceIds;
            }

            // Defensive check for TS narrowing
            if (!message) {
                break;
            }
            // B-961: a rewind in flight decides which history this prompt joins.
            while (rewindHold) await rewindHold;

            // B-913: a new prompt — the last turn's failure is over.
            turnFailure = null;
            session.clearTurnFailure();

            // B-622: the wrapper owns a prompt from here — respawning a released
            // app-server (B-461 drops it after 5 idle minutes), resuming the
            // thread, starting the turn — and the web reads `thinking` as "is
            // anything happening". Claude raises it when it dispatches the
            // prompt; raising it only on Codex's own task_started left the
            // spinner off for the whole restart plus whatever the model gateway
            // took before Codex reported the turn (a user 2026-10-18).
            if (!thinking) {
                thinking = true;
                session.keepAlive(thinking, 'remote');
            }

            idleRelease.cancel();
            turnActive = true;

            if (isCodexClearText(message.message)) {
                logger.debug('[Codex] Handling /clear command - resetting Codex thread state');
                heldInput.delivered();
                client.clearThreadState();
                contextTracker.reset();
                turnSources.clear();
                blockedResumeThreadId = null;
                currentTurnId = null;
                codexStartedSubagents = new Set<string>();
                codexActiveSubagents = new Set<string>();
                codexProviderSubagentToSessionSubagent = new Map<string, string>();
                codexLabeledSubagents = new Set<string>();
                permissionHandler.reset();
                reasoningProcessor.abort();
                diffProcessor.reset();
                appendSystemPromptInjected = false;
                // B-845: the new thread never saw the project prefix — send it in full again.
                projectInjector.reset();
                thinking = false;
                session.keepAlive(thinking, 'remote');
                messageBuffer.addMessage('Context was reset', 'status');
                session.sendSessionEvent({ type: 'message', message: 'Context was reset' });
                session.updateMetadata((currentMetadata) => {
                    const nextMetadata = { ...currentMetadata };
                    delete nextMetadata.codexThreadId;
                    return nextMetadata;
                });
                emitReadyIfIdle({
                    pending,
                    // B-509: server-queued prompts count as pending input (no ready/push per item).
                    queueSize: () => messageQueue.size() + (session.promptQueueHasPending() ? 1 : 0),
                    shouldExit,
                    sendReady,
                });
                turnActive = false;
                idleRelease.arm();
                continue;
            }

            // Display user messages in the UI
            messageBuffer.addMessage(message.message, 'user');

            const compactCommand = codexCompactCommand(message.message);
            const goalCommand = codexGoalText(message.message) !== null ? parseCodexGoalCommand(message.message) : null;
            const reviewCommand = codexReviewCommand(message.message);
            try {
                if (crashLoopBlocked()) {
                    // B-901: respawning would load the same thread and die again.
                    // The message never ran: 「未执行」 with put-back, plus the way out.
                    heldInput.drop('failed');
                    sendCrashLoopNotice();
                    continue;
                }
                if (reviewCommand !== null) {
                    // B-1016: `/review [target]` runs native `review/start`.
                    await client.ensureConnected();
                    if (!client.hasActiveThread()) {
                        const policy = resolveCodexExecutionPolicy(message.mode.permissionMode, client.sandboxEnabled, mainAgent?.safety.policy, profileConfig);
                        const turnModel = resolveCodexTurnModel(message.mode, machineDefaultModel);
                        await applyContextConfig(turnModel ?? machineDefaultModel);
                        const startedThread = await client.startThread({
                            model: turnModel ?? (codexAccount.profile && !codexAccount.unavailable ? machineDefaultModel : undefined),
                            cwd: process.cwd(),
                            approvalPolicy: policy.approvalPolicy,
                            sandbox: policy.sandbox,
                            mcpServers,
                        });
                        session.updateMetadata((currentMetadata) => ({ ...currentMetadata, codexThreadId: startedThread.threadId }));
                        reportModeFacts();
                    }
                    heldInput.delivered();
                    await client.startReviewAndWait({ target: reviewCommand.target || undefined });
                    continue;
                }
                if (compactCommand !== null) {
                    // Owner 10-30: Codex compacts the thread itself; the text never reaches the model.
                    await client.ensureConnected();
                    heldInput.delivered();
                    const outcome = await runCodexCompact(compactCommand, {
                        client,
                        notify: (text) => {
                            messageBuffer.addMessage(text, 'status');
                            session.sendSessionEvent({ type: 'message', message: text });
                        },
                    });
                    logger.debug(`[Codex] /compact ${outcome}`);
                    continue;
                }
                if (goalCommand !== null) {
                    // B-953: Codex keeps the goal (thread/goal/*); the text never reaches the model.
                    await client.ensureConnected();
                    heldInput.delivered();
                    const outcome = await runCodexGoal(goalCommand, {
                        client,
                        ensureThread: async () => {
                            const policy = resolveCodexExecutionPolicy(message.mode.permissionMode, client.sandboxEnabled, mainAgent?.safety.policy, profileConfig);
                            const turnModel = resolveCodexTurnModel(message.mode, machineDefaultModel);
                            await applyContextConfig(turnModel ?? machineDefaultModel);
                            const startedThread = await client.startThread({
                                model: turnModel ?? (codexAccount.profile && !codexAccount.unavailable ? machineDefaultModel : undefined),
                                cwd: process.cwd(),
                                approvalPolicy: policy.approvalPolicy,
                                sandbox: policy.sandbox,
                                mcpServers,
                            });
                            session.updateMetadata((currentMetadata) => ({ ...currentMetadata, codexThreadId: startedThread.threadId }));
                            reportModeFacts();
                        },
                        notify: (text) => {
                            messageBuffer.addMessage(text, 'status');
                            session.sendSessionEvent({ type: 'message', message: text });
                        },
                        onGoal: (goal) => applyGoal(goal ? readThreadGoal(goal) : null),
                    });
                    logger.debug(`[Codex] /goal ${goalCommand.kind} ${outcome}`);
                    continue;
                }

                // Bring a released/crashed app-server back before reading
                // client.sandboxEnabled — it is only meaningful for a live process.
                await client.ensureConnected();

                // Map permission mode to approval policy and sandbox.
                // With app-server, these are per-turn — no restart needed on mode change.
                const sandboxManagedByHappy = client.sandboxEnabled;
                const executionPolicy = resolveCodexExecutionPolicy(
                    message.mode.permissionMode,
                    sandboxManagedByHappy,
                    mainAgent?.safety.policy,
                    profileConfig,
                );

                const turnModel = resolveCodexTurnModel(message.mode, machineDefaultModel);
                // B-849b2 (QA28 P2-4): a refused level the wrapper holds (sticky,
                // or restored from an intent recorded before this fix) rolls back
                // to the last level a turn started with, and so does the intent;
                // only a level the message itself named fails the turn.
                const turnEffort = settleTurnEffort(discoveredModels, turnModel ?? client.threadModel ?? machineDefaultModel, message.mode.effort, {
                    explicit: message.mode.effortExplicit === true,
                    fallback: lastStartedEffort,
                });
                if (turnEffort.changed) {
                    const refused = message.mode.effort;
                    if (currentEffort === refused) {
                        currentEffort = turnEffort.effort;
                        reportModeFacts();
                    }
                    if (readEffortIntent(session.getMetadata()?.effortIntent) === refused) {
                        recordRunIntents(session, { effort: turnEffort.effort ?? null, effortIntent: turnEffort.effort ?? EFFORT_INTENT_AUTO });
                    }
                    logger.debug('[Codex] Refused effort settled', logValueMetadata(turnEffort.effort ?? null));
                }
                if (turnEffort.refusal) {
                    throw new Error(turnEffort.refusal);
                }

                // B-977: 「上下文」 for the model this turn runs (a new thread starts with it;
                // a loaded one is reloaded — same id and history — when it changed).
                await applyContextConfig(turnModel ?? client.threadModel ?? machineDefaultModel);

                // Start thread on first turn (thread persists across mode changes)
                if (!client.hasActiveThread()) {
                    const startedThread = await client.startThread({
                        // B-850b: a new thread on an account starts on the account's
                        // model — Codex would otherwise pick config.toml's, which
                        // belongs to the machine's own provider.
                        model: turnModel ?? (codexAccount.profile && !codexAccount.unavailable ? machineDefaultModel : undefined),
                        cwd: process.cwd(),
                        approvalPolicy: executionPolicy.approvalPolicy,
                        sandbox: executionPolicy.sandbox,
                        mcpServers,
                    });
                    session.updateMetadata((currentMetadata) => ({
                        ...currentMetadata,
                        codexThreadId: startedThread.threadId,
                    }));
                    reportModeFacts();
                }

                const includeAppendSystemPrompt = Boolean(
                    message.mode.appendSystemPrompt && !appendSystemPromptInjected,
                );
                const turnPrompt = buildCodexTurnPrompt({
                    message: await projectInjector.decorate(message.message),
                    mode: message.mode,
                    includeAppendSystemPrompt,
                    includeTitleInstruction: first,
                    suppressPersonalPrompts: orgReadOnly || process.env.VH_ORG_DELEGATED === '1',
                });

                const staged = message.attachments?.length ? await stageClaudeAttachments(message.attachments, {
                    happyHomeDir: configuration.happyHomeDir, sessionId: session.sessionId,
                }) : [];
                if (terminating) {
                    logger.debug('[Codex] Session is ending; not starting the turn');
                    continue;
                }
                const requestedBefore = client.lastRequestedTurnId;
                const extraTurnOpts = {
                    writableRoots: message.mode.additionalDirectories,
                    serviceTier: message.mode.serviceTier,
                    collaborationMode: message.mode.collaborationMode,
                };
                const result = await client.sendTurnAndWait(appendStagedAttachmentsToPrompt(turnPrompt, staged), {
                    ...extraTurnOpts,
                    images: staged.filter((file) => ['image/jpeg', 'image/png', 'image/gif', 'image/webp'].includes(file.mimeType)).map((file) => file.path),
                    model: turnModel,
                    approvalPolicy: executionPolicy.approvalPolicy,
                    sandbox: executionPolicy.sandbox,
                    effort: turnEffort.effort,
                    onTurnStarted: () => {
                        lastStartedEffort = turnEffort.effort;
                        heldInput.delivered();
                    },
                });
                reportModeFacts();
                first = false;
                // B-961: the turn this batch started — before turnActive drops, so a rewind waiting on it sees it.
                if (client.lastRequestedTurnId && client.lastRequestedTurnId !== requestedBefore) turnSources.started(client.lastRequestedTurnId, turnSourceIds);
                if (!result.aborted) clearCrashStreak();
                if (includeAppendSystemPrompt) {
                    appendSystemPromptInjected = true;
                }

                if (result.aborted) {
                    // Turn was aborted (user abort or permission cancel).
                    // UI handling already done by the event handler (turn_aborted).
                    logger.debug('[Codex] Turn aborted');
                }
            } catch (error) {
                // Only actual errors reach here (process crash, connection failure, etc.)
                logger.warn('Error in codex session', safeCodexErrorMetadata(error));
                // B-854: failed before Codex took the turn (effort refusal,
                // app-server / thread start): the message never ran. The web
                // gets 「未执行」 with put-back below the error line.
                if (heldInput.drop('failed')) logger.debug('[Codex] Message failed before its turn started; tombstoned');
                // B-487: a rejected request or pre-flight refusal says why;
                // only a lost app-server gets the generic crash line.
                const reason = describeThrownTurnError(error);
                if (reason) {
                    messageBuffer.addMessage(`Task failed: ${reason}`, 'status');
                    session.sendSessionEvent({ type: 'message', message: `Codex error: ${reason}` });
                    noteAccountFailure(reason);
                } else {
                    // B-625/B-901: with Codex's own last words (its stderr tail) and how it
                    // ended (code/signal) — an OOM kill leaves no stderr, only SIGKILL.
                    messageBuffer.addMessage('Process exited unexpectedly', 'status');
                    session.sendSessionEvent({ type: 'message', message: processLossMessage(error) });
                    logger.debug(`[Codex] Crash-loop check: streak=${crashStreak()?.count ?? 0} thread=${client.threadId ?? blockedResumeThreadId ?? 'none'} blocked=${crashLoopBlocked()}`);
                    if (crashLoopBlocked()) sendCrashLoopNotice();
                }
            } finally {
                // Reset permission handler, reasoning processor, and diff processor
                permissionHandler.reset();
                reasoningProcessor.abort();  // Use abort to properly finish any in-progress tool calls
                diffProcessor.reset();
                // B-953: a goal turn Codex started (by `/goal`, or right after this turn)
                // is still running: the session is busy and its end owes the ready.
                const goalTurn = client.hasUnrequestedTurn();
                thinking = goalTurn;
                session.keepAlive(thinking, 'remote');
                if (goalTurn) {
                    goalReadyOwed = true;
                } else {
                    emitReadyIfIdle({
                        pending,
                        // B-509: server-queued prompts count as pending input (no ready/push per item).
                        queueSize: () => messageQueue.size() + (session.promptQueueHasPending() ? 1 : 0),
                        shouldExit,
                        sendReady,
                    });
                }
                // Harmless during a goal turn: the release re-checks goalRunning when it fires.
                turnActive = false;
                idleRelease.arm();
                logActiveHandles('after-turn');
            }
        }

    } finally {
        // Clean up resources when main loop exits
        disposeTermination?.();
        contextTracker.dispose();
        hibernationProbe?.stop();
        session.closePromptQueueDrain(); // B-509: no more pops into a process that is leaving
        // B-854: leaving the loop (Ctrl-C, closed queue) — nothing goes silently.
        heldInput.drop('aborted');
        messageQueue.discardAll('aborted');
        logger.debug('[codex]: Final cleanup start');
        logActiveHandles('cleanup-start');

        // Cancel offline reconnection if still running
        if (reconnectionHandle) {
            logger.debug('[codex]: Cancelling offline reconnection');
            reconnectionHandle.cancel();
        }

        try {
            logger.debug('[codex]: sendSessionDeath');
            session.sendSessionDeath();
            logger.debug('[codex]: flush begin');
            await session.flush();
            logger.debug('[codex]: flush done');
            logger.debug('[codex]: session.close begin');
            await session.close();
            logger.debug('[codex]: session.close done');
        } catch (e) {
            logger.debug('[codex]: Error while closing session', safeCodexErrorMetadata(e));
        }
        idleRelease.cancel();
        logger.debug('[codex]: client.disconnect begin');
        await client.disconnect();
        logger.debug('[codex]: client.disconnect done');
        // Stop Happy MCP server
        logger.debug('[codex]: happyServer.stop');
        happyServer.stop();
        await closeCodexTagging?.().catch(() => undefined);

        // Clean up ink UI
        if (process.stdin.isTTY) {
            logger.debug('[codex]: setRawMode(false)');
            try { process.stdin.setRawMode(false); } catch { }
        }
        // Stop reading from stdin so the process can exit
        if (hasTTY) {
            logger.debug('[codex]: stdin.pause()');
            try { process.stdin.pause(); } catch { }
        }
        // Clear periodic keep-alive to avoid keeping event loop alive
        logger.debug('[codex]: clearInterval(keepAlive)');
        clearInterval(keepAliveInterval);
        if (inkInstance) {
            logger.debug('[codex]: inkInstance.unmount()');
            inkInstance.unmount();
        }
        messageBuffer.clear();

        logActiveHandles('cleanup-end');
        logger.debug('[codex]: Final cleanup completed');
        if (hibernationExit.hibernating && hibernationStamp) {
            // B-587: offline, never archive — the HTTP fallback for session-end.
            try { await api.deactivateSession(session.sessionId); } catch (error) { logger.debug('[codex]: deactivate after hibernation failed', safeCodexErrorMetadata(error)); }
            logger.debug('[codex]: hibernated; exiting');
            process.exit(0);
        }
    }
}
