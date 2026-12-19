import { isManagedEngine, prepareManagedEngine } from '@/assistant/sessionRuntime';
import { isOrgPersonalPromptSuppressed, VERY_HAPPY_DISCOVERY } from '@/skill/discovery';
import { dshLaunch, dshStartupModel } from '@/agentProfiles/dshLaunch';
import { newerPiModel, piHasModelPin } from '@/pi/startupModel';
import { dshHintContext, loadDshWrapperAccount, MACHINE_DSH_ACCOUNT, type DshWrapperAccount } from '@/agentProfiles/dshAccount';
import { loadGeminiWrapperAccount, MACHINE_GEMINI_ACCOUNT, type GeminiWrapperAccount } from '@/agentProfiles/geminiAccount';
import { SPAWN_ACCOUNT_ENV } from '@/agentProfiles/store';
import { startAcpRequestTagging } from '@/modelTagging/acpTagging';
import { DSH_AUTO_APPROVED_REASON, DSH_COMPACT_NOTICE, DSH_LIVE_PERMISSION_CAPABILITY, DSH_SESSION_NOTICE, dshAutoApprovedNotice, acpPendingRequestExtras, dshAutoApproves, dshContextUsageOf, dshFailureHint } from './dshRunner';
import { AGY_AUTH_METHOD_API_KEY, AGY_TRANSIENT_404_BACKOFF_MS, AGY_TRANSIENT_404_MAX_RETRIES, GEMINI_API_KEY_ENV, AGY_AUTO_APPROVED_REASON, AGY_LIVE_PERMISSION_CAPABILITY, agyAcpModeFor, agyAutoApproves, agyFailureHint, agyTransientNotFoundRetryPrompt, normalizeAgyPermissionMode, resolveAgyStartupEffort, resolveAgyStartupModel, shouldRetryAgyTransientNotFound, shouldSteerAgyTurn, splitAgyModelEffortAlias, waitForRetryBackoff } from './agyRunner';
import { rewindAgyBefore } from './agyFork';
import { createAgyConversationRewind, persistAgyRewindRecord } from './agyConversationRewind';
import { isSessionPeerPrompt } from '@/claude/nonUserPrompt';
import { readPiModelsJson, resolvePiContextUsage, type PiContextReport } from './piContextUsage';
import { buildAcpPrompt, routeAcpUserText } from './acpSlashCommand';
import { registerAgentAttachmentDownloads } from '@/utils/agentAttachments';
import { configuration } from '@/configuration';
import { appendStagedAttachmentsToPrompt, CLAUDE_ATTACHMENT_KINDS, stageClaudeAttachments } from '@/claude/utils/attachmentContent';
import { ensureRewindAttachments, uniqueAttachmentsByRef } from '@/utils/attachmentReuse';
import { acpAttachmentKinds, hydrateReusedImageAttachments } from './promptAttachments';
import { preparePiTeamsRuntime } from '@/teams/piRuntime';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { ApiClient } from '@/api/api';
import type { ApiSessionClient } from '@/api/apiSession';
import type { AgentMessage } from '@/agent/core';
import { AcpBackend, type AcpPermissionHandler } from './AcpBackend';
import { acpNoticeMessage, classifyPiRpcNotice, classifyPiUiNotify, type AcpNotice } from './acpNotices';
import { describeAcpTurnFailure } from './acpTurnFailure';
import { DefaultTransport } from '@/agent/transport';
import { AcpSessionManager } from './AcpSessionManager';
import { dshApiModelId, ACP_SESSION_MODE_CAPABILITY, GEMINI_SESSION_MODEL_CAPABILITY, PI_SESSION_CAPABILITY, RUN_INTENT_CAPABILITY, RUN_INTENT_RPC, RunIntentRequestSchema, readModelIntent, AGENT_PROFILE_SESSION_CAPABILITY, AGY_NATIVE_PARITY_CAPABILITY, AGY_REWIND_CAPABILITY, AGY_STEER_CAPABILITY, ATTACHMENT_REUSE_CAPABILITY, DSH_STEER_CAPABILITY, DSH_CONTEXT_CAPABILITY, ISSUE_SESSION_CAPABILITY, PI_RPC_CAPABILITY, PI_STEER_CAPABILITY, PROMPT_QUEUE_CAPABILITY, PROJECT_SESSION_CAPABILITY, WORKTREE_DYNAMIC_CAPABILITY, accountModelNameOk, type AgyPermissionMode, type SessionEnvelope } from '@slopus/happy-wire';
import { PiRpcBackend } from '@/pi/PiRpcBackend';
import { issueSessionMetadata } from '@/issues/sessionMetadata';
import { createProjectInjector } from '@/projects/injector';
import { sharedProjectsClient } from '@/projects/client';
import { logger } from '@/ui/logger';
import { MessageQueue2 } from '@/utils/MessageQueue2';
import { HeldInput } from '@/utils/heldInput';
import { acpExitIntent, type AcpExit } from './acpExit';
import { hashObject } from '@/utils/deterministicJson';
import { Credentials, readSettings } from '@/persistence';
import { getInitialMachineMetadata } from '@/daemon/machineMetadata';
import { createSessionMetadata } from '@/utils/createSessionMetadata';
import { setupOfflineReconnection } from '@/utils/setupOfflineReconnection';
import { createSessionForStartup } from '@/utils/startupSessionCreate';
import { notifyDaemonSessionStarted } from '@/daemon/controlClient';
import { encodeBase64, decodeBase64 } from '@/api/encryption';
import type { Session as ApiSession } from '@/api/types';
import { claimSessionOrExit } from '@/utils/sessionLock';
import { applyReconnectReplay, applyServerSnapshot, exitCursorStamp, mergeReconnectMetadata, withoutServerSnapshot, type ReconnectReplay, type ExitCursor } from '@/utils/reconnectSession';
import { OFFLINE_EXIT_STAMP_TIMEOUT_MS } from '@/claude/sessionExitLifecycle';
import { piRestartNotice, readAcpReconnectEnv } from './acpSessionResume';
import { takeReconnectEnv } from '@/utils/reconnectEnv';
import { OUT_OF_TURN_QUIET_MS, outOfTurnAction, shouldEndOutOfTurnAfterQuiet } from './acpOutOfTurn';
import { createPiSteerChannel } from './piSteerChannel';
import { registerKillSessionHandler } from '@/claude/registerKillSessionHandler';
import { StreamRelay } from '@/claude/streamRelay';
import { startHappyServer } from '@/claude/utils/startHappyServer';
import { projectPath } from '@/projectPath';
import { BasePermissionHandler, type PermissionResult } from '@/utils/BasePermissionHandler';
import { isSafeHappyMcpTool } from '@/utils/safeHappyMcpTools';
import { connectionState } from '@/utils/serverConnectionErrors';
import { TitleGenerator } from '@/claude/utils/titleGenerator';
import { sanitizeImportTitle } from '@/daemon/importTitle';
import { FORK_BACKFILL_CAPABILITY, publishForkBackfillWhenCommitted } from '@/utils/forkBackfill';
import {
  normalizeAcpPermissionMode,
  removeSessionModeFile,
  writeSessionModeFile,
  type AcpPermissionMode,
} from './sessionModeFile';
import {
  extractConfigOptionsFromPayload,
  extractCurrentModeIdFromPayload,
  extractModeStateFromPayload,
  extractModelStateFromPayload,
  mergeAcpSessionConfigIntoMetadata,
} from './sessionConfigMetadata';
import type { SessionConfigOption, SessionModeState, SessionModelState } from '@agentclientprotocol/sdk';
import { EditReportThrottle, extractAcpEditPaths } from '@/sessions/editPaths';
import { reportSessionEditToDaemon } from '@/daemon/controlClient';
import { readGeminiConfiguredModel } from './geminiConfiguredModel';
import { acpHasResumeId, acpSupportsAutoRestart, AUTO_RESTART_CAPABILITY, takeAutoRestartedEvent } from '@/update/autoRestartPolicy';
import packageJson from '../../../package.json';
import { HibernationProbe } from '@/hibernation/hibernationProbe';
import { latchNoAutoUpdateOrArchive, resolveCheckMs, type WrapperIdleSnapshot } from '@/hibernation/hibernationPolicy';
import { checkDaemonHibernation } from '@/daemon/controlClient';

const ACP_EVENT_PREVIEW_CHARS = 240;
const ACP_RAW_PREVIEW_CHARS = 2000;
const ACP_COLOR_RESET = '\u001b[0m';
const ACP_LOG_COLORS = {
  muted: '\u001b[90m',
  error: '\u001b[31m',
  incoming: '\u001b[32m',
  outgoing: '\u001b[34m',
  tool: '\u001b[38;5;208m',
} as const;

type AcpLogKind = keyof typeof ACP_LOG_COLORS;
type AcpFormattedLog = {
  kind: AcpLogKind;
  text: string;
};

function shouldUseColoredAcpLogs(): boolean {
  if (process.env.FORCE_COLOR === '0') {
    return false;
  }
  if (process.env.FORCE_COLOR !== undefined) {
    return true;
  }
  return process.stdout.isTTY === true || process.stderr.isTTY === true;
}

function formatAcpTime(date: Date = new Date()): string {
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
}

function colorizeAcpLine(kind: AcpLogKind, line: string): string {
  if (!shouldUseColoredAcpLogs()) {
    return line;
  }
  return `${ACP_LOG_COLORS[kind]}${line}${ACP_COLOR_RESET}`;
}

function logAcp(kind: AcpLogKind, message: string): void {
  const line = `[${formatAcpTime()}] ${message}`;
  console.log(colorizeAcpLine(kind, line));
}

function toSingleLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function truncateForConsole(text: string, limit: number): string {
  if (text.length <= limit) {
    return text;
  }
  return `${text.slice(0, limit)}...`;
}

function formatUnknownForConsole(value: unknown, limit: number): string {
  let serialized = '';
  if (typeof value === 'string') {
    serialized = value;
  } else {
    try {
      serialized = JSON.stringify(value);
    } catch {
      serialized = String(value);
    }
  }
  return truncateForConsole(toSingleLine(serialized), limit);
}

function formatTextForConsole(text: string): string {
  return JSON.stringify(truncateForConsole(toSingleLine(text), ACP_EVENT_PREVIEW_CHARS));
}

function formatOptionalDetail(text: string | null | undefined, limit = ACP_EVENT_PREVIEW_CHARS): string {
  if (!text) {
    return '';
  }
  return ` - ${truncateForConsole(toSingleLine(text), limit)}`;
}

function extractThinkingText(payload: unknown): string {
  if (typeof payload === 'string') {
    return payload;
  }
  if (payload && typeof payload === 'object' && typeof (payload as { text?: unknown }).text === 'string') {
    return (payload as { text: string }).text;
  }
  return '';
}

function formatAcpMessageForFrontend(agentName: string, msg: AgentMessage, detailed: boolean): AcpFormattedLog | null {
  switch (msg.type) {
    case 'status':
      return null;
    case 'model-output': {
      const text = msg.textDelta ?? msg.fullText ?? '';
      return {
        kind: 'outgoing',
        text: `Outgoing message: ${formatTextForConsole(text)}`,
      };
    }
    case 'tool-call':
      return {
        kind: 'tool',
        text: `Tool: ${msg.toolName} started (callId=${msg.callId})`,
      };
    case 'tool-result':
      return {
        kind: 'tool',
        text: `Tool: ${msg.toolName} completed (callId=${msg.callId})`,
      };
    case 'permission-request':
      if (!detailed) {
        return null;
      }
      return {
        kind: 'muted',
        text: `Outgoing permission request from ${agentName}: id=${msg.id} reason=${msg.reason}`,
      };
    case 'permission-response':
      if (!detailed) {
        return null;
      }
      return {
        kind: 'muted',
        text: `Outgoing permission response from ${agentName}: id=${msg.id} approved=${msg.approved}`,
      };
    case 'fs-edit':
      if (!detailed) {
        return null;
      }
      return {
        kind: 'muted',
        text: `Outgoing fs edit from ${agentName}: description=${formatTextForConsole(msg.description)}`,
      };
    case 'terminal-output':
      if (!detailed) {
        return null;
      }
      return {
        kind: 'muted',
        text: `Outgoing terminal output from ${agentName}: text=${formatTextForConsole(msg.data)}`,
      };
    case 'event': {
      if (msg.name === 'thinking') {
        const thinkingText = extractThinkingText(msg.payload);
        return {
          kind: 'muted',
          text: `Thinking: ${formatTextForConsole(thinkingText)}`,
        };
      }
      if (!detailed) {
        return null;
      }
      return {
        kind: 'muted',
        text: `Outgoing event from ${agentName}: name=${msg.name} payload=${formatUnknownForConsole(msg.payload, ACP_EVENT_PREVIEW_CHARS)}`,
      };
    }
    case 'token-count':
      if (!detailed) {
        return null;
      }
      return {
        kind: 'muted',
        text: `Outgoing token count from ${agentName}: data=${formatUnknownForConsole(msg, ACP_EVENT_PREVIEW_CHARS)}`,
      };
    case 'exec-approval-request':
      if (!detailed) {
        return null;
      }
      return {
        kind: 'muted',
        text: `Outgoing exec approval request from ${agentName}: callId=${msg.call_id}`,
      };
    case 'patch-apply-begin':
      if (!detailed) {
        return null;
      }
      return {
        kind: 'muted',
        text: `Outgoing patch apply begin from ${agentName}: callId=${msg.call_id} autoApproved=${msg.auto_approved === true}`,
      };
    case 'patch-apply-end':
      if (!detailed) {
        return null;
      }
      return {
        kind: 'muted',
        text: `Outgoing patch apply end from ${agentName}: callId=${msg.call_id} success=${msg.success}`,
      };
    default:
      return null;
  }
}

function formatEnvelopeForServerLog(agentName: string, envelope: SessionEnvelope): AcpFormattedLog {
  if (envelope.ev.t === 'text') {
    const thinkingPrefix = envelope.ev.thinking ? 'thinking' : 'text';
    return {
      kind: 'incoming',
      text: `Incoming ${thinkingPrefix} prompt for ${agentName}: ${formatUnknownForConsole(envelope.ev.text, ACP_EVENT_PREVIEW_CHARS)}`,
    };
  }
  if (envelope.ev.t === 'tool-call-start') {
    return {
      kind: 'tool',
      text: `Tool start sent to server from ${agentName}: tool=${envelope.ev.name} callId=${envelope.ev.call} args=${formatUnknownForConsole(envelope.ev.args, ACP_EVENT_PREVIEW_CHARS)}`,
    };
  }
  if (envelope.ev.t === 'tool-call-end') {
    return {
      kind: 'tool',
      text: `Tool end sent to server from ${agentName}: callId=${envelope.ev.call}`,
    };
  }
  if (envelope.ev.t === 'turn-start') {
    return {
      kind: 'incoming',
      text: `Incoming turn start for ${agentName}`,
    };
  }
  if (envelope.ev.t === 'turn-end') {
    return {
      kind: 'incoming',
      text: `Incoming turn end for ${agentName}: status=${envelope.ev.status}`,
    };
  }
  return {
    kind: 'incoming',
    text: `Incoming ${envelope.ev.t} for ${agentName}: ${formatUnknownForConsole(envelope.ev, ACP_EVENT_PREVIEW_CHARS)}`,
  };
}

type AcpSwitchMode = {
  acpMode?: string;
  modelIntent?: string;
  permissionMode?: string;
  model?: string | null;
  effort?: string | null;
};

type AcpSelectableOption = {
  code: string;
  value: string;
};

type AcpConfigSelector = {
  configId: string;
  currentCode: string;
  options: AcpSelectableOption[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object';
}

function isSelectValue(value: unknown): value is { value: string; name: string } {
  return isRecord(value) && typeof value.value === 'string' && typeof value.name === 'string';
}

function isSelectGroup(value: unknown): value is { options: unknown[] } {
  return isRecord(value) && Array.isArray(value.options);
}

function flattenSelectOptions(options: unknown): AcpSelectableOption[] {
  if (!Array.isArray(options)) {
    return [];
  }

  const flattened: AcpSelectableOption[] = [];

  for (const entry of options) {
    if (isSelectValue(entry)) {
      flattened.push({ code: entry.value, value: entry.name });
      continue;
    }
    if (isSelectGroup(entry)) {
      for (const grouped of entry.options) {
        if (!isSelectValue(grouped)) {
          continue;
        }
        flattened.push({ code: grouped.value, value: grouped.name });
      }
    }
  }

  return flattened;
}

export function extractConfigSelector(
  configOptions: SessionConfigOption[],
  category: 'mode' | 'model' | 'thought_level',
): AcpConfigSelector | null {
  const optionMatchesCategory = (option: SessionConfigOption): boolean => {
    if (option.category === category) {
      return true;
    }
    // An option that declares a different category is never a fallback
    // candidate: pi-acp's `model` option (category 'model') used to be taken
    // for the *mode* selector because 'model'.includes('mode'), which routed
    // every permission-mode switch of a pi session into the model picker and
    // kept the session-modes file (the gate's live-switch channel) from ever
    // being written (B-351).
    if (option.category) {
      return false;
    }
    // Some ACP providers omit category; fallback to id/name heuristics.
    const id = normalizeComparable(option.id);
    const name = normalizeComparable(option.name);
    if (category === 'thought_level') return id.includes('thinking') || id.includes('thought') || name.includes('thinking');
    if (category === 'model') {
      return id.includes('model') || name.includes('model');
    }
    const mentionsMode = (value: string): boolean => value.includes('permission') || (value.includes('mode') && !value.includes('model'));
    return mentionsMode(id) || mentionsMode(name);
  };

  for (const option of configOptions) {
    if (option.type !== 'select' || !optionMatchesCategory(option)) {
      continue;
    }
    return {
      configId: option.id,
      currentCode: option.currentValue,
      options: flattenSelectOptions(option.options),
    };
  }
  return null;
}

function normalizeComparable(value: string): string {
  return value.trim().toLowerCase();
}

function resolveRequestedCode(options: AcpSelectableOption[], requested: string): string | null {
  for (const option of options) {
    if (option.code === requested || option.value === requested) {
      return option.code;
    }
  }

  const normalizedRequested = normalizeComparable(requested);
  for (const option of options) {
    if (normalizeComparable(option.code) === normalizedRequested || normalizeComparable(option.value) === normalizedRequested) {
      return option.code;
    }
  }

  return null;
}

function resolveRequestedLegacyModeCode(modes: SessionModeState, requested: string): string | null {
  for (const mode of modes.availableModes) {
    if (mode.id === requested || mode.name === requested) {
      return mode.id;
    }
  }

  const normalizedRequested = normalizeComparable(requested);
  for (const mode of modes.availableModes) {
    if (normalizeComparable(mode.id) === normalizedRequested || normalizeComparable(mode.name) === normalizedRequested) {
      return mode.id;
    }
  }

  return null;
}

function resolveRequestedLegacyModelCode(models: SessionModelState, requested: string): string | null {
  for (const model of models.availableModels) {
    if (model.modelId === requested || model.name === requested) {
      return model.modelId;
    }
  }

  const normalizedRequested = normalizeComparable(requested);
  for (const model of models.availableModels) {
    if (normalizeComparable(model.modelId) === normalizedRequested || normalizeComparable(model.name) === normalizedRequested) {
      return model.modelId;
    }
  }

  return null;
}

class GenericAcpPermissionHandler extends BasePermissionHandler implements AcpPermissionHandler {
  private readonly logPrefix: string;
  private readonly agentName: string;

  /**
   * B-952: `autoApprove` answers an agent's permission ask without the user when
   * it returns true. dsh has no ACP mode selector and no agent-side gate (unlike
   * pi), so the session's permission mode — `bypassPermissions` / `yolo` — is
   * enforced here; every other mode still asks the user.
   */
  constructor(session: ApiSessionClient, agentName: string, private readonly autoApprove: () => boolean = () => false) {
    super(session);
    this.logPrefix = `[${agentName}]`;
    this.agentName = agentName;
  }

  guard?: (name: string, input: unknown) => Promise<string | undefined>;

  protected getLogPrefix(): string {
    return this.logPrefix;
  }

  async handleToolCall(toolCallId: string, toolName: string, input: unknown): Promise<PermissionResult> {
    if (this.guard && !isSafeHappyMcpTool(toolName, { toolCallId })) {
      const decision = await this.guard(toolName, input);
      if (decision === 'deny') return { decision: 'denied' };
      if (decision === 'allow') return { decision: 'approved' };
    }
    if (this.autoApprove() || isSafeHappyMcpTool(toolName, { toolCallId })) {
      logger.debug(`${this.logPrefix} Permission auto-approved for tool: ${toolName} (${toolCallId})`);
      return { decision: 'approved' };
    }
    return new Promise<PermissionResult>((resolve, reject) => {
      this.pendingRequests.set(toolCallId, {
        resolve,
        reject,
        toolName,
        input,
      });
      this.addPendingRequestToState(toolCallId, toolName, input, acpPendingRequestExtras(this.agentName));
      logger.debug(`${this.logPrefix} Permission request sent for tool: ${toolName} (${toolCallId})`);
    });
  }
}

/** B-632: how long a steer waits for the pi extension's long poll to take it. */
const PI_STEER_OFFER_TIMEOUT_MS = 5_000;

function resolveSessionFlavor(agentName: string): 'gemini' | 'opencode' | 'dsh' | 'agy' | 'acp' {
  if (agentName === 'gemini') {
    return 'gemini';
  }
  // B-952: DeepSeek Harness has its own flavor (picker entry, defaults, resume id).
  if (agentName === 'dsh') {
    return 'dsh';
  }
  // Antigravity CLI has its own flavor (picker entry, defaults, resume id, Google + custom API accounts).
  if (agentName === 'agy') {
    return 'agy';
  }
  if (agentName === 'opencode') {
    return 'opencode';
  }
  return 'acp';
}

export async function runAcp(opts: {
  model?: string;
  credentials: Credentials;
  agentName: string;
  command: string;
  args: string[];
  startedBy?: 'daemon' | 'terminal';
  verbose?: boolean;
  /**
   * Initial permission mode (`--permission-mode`, already sanitized). Exported
   * to the agent child as HAPPY_PERMISSION_MODE and, for agents without a mode
   * selector, published through the session mode file + metadata.
   */
  permissionMode?: AcpPermissionMode | AgyPermissionMode;
  /**
   * Called when the backend reports `status: 'error'` (e.g. the adapter
   * executable is missing). That path stops the runner without throwing, so a
   * caller that wants to print guidance cannot rely on its outer catch.
   */
  onBackendError?: (detail: string | undefined) => void;
  /**
   * B-633: the agent session to reopen (`session/load`) — the daemon's resume
   * of a pi session passes its `piSessionId` with HAPPY_RECONNECT_* so the
   * same Happy session row continues.
   */
  /** B-1017: Connect directly to native `pi --mode rpc` instead of `pi-acp`. */
  piNativeRpc?: boolean;
  resumeAgentSessionId?: string;
  /** Internal test hook for `agy` transient 404 retry backoff delays (ms). */
  agyRetryBackoffMs?: readonly number[];
}): Promise<void> {
  const verbose = opts.verbose === true;
  const useNativePiRpc = opts.agentName === 'pi' && opts.piNativeRpc === true;
  const sessionTag = randomUUID();
  connectionState.setBackend(opts.agentName);

  const paired = opts.agentName === 'agy' || opts.agentName === 'dsh';
  const managed = isManagedEngine(opts.agentName);
  const api = await ApiClient.create(opts.credentials);
  const settings = await readSettings();
  if (!settings?.machineId) {
    throw new Error('No machine ID found in settings');
  }

  await api.getOrCreateMachine({
    machineId: settings.machineId,
    metadata: getInitialMachineMetadata(),
  });

  const importTitle = sanitizeImportTitle(process.env.HAPPY_IMPORT_TITLE);
  delete process.env.HAPPY_IMPORT_TITLE;
  const forkedFromSessionId = process.env.HAPPY_FORKED_FROM_SESSION_ID?.trim() || undefined;
  delete process.env.HAPPY_FORKED_FROM_SESSION_ID;
  const forkedFromMessageId = process.env.HAPPY_FORKED_FROM_MESSAGE_ID?.trim();
  delete process.env.HAPPY_FORKED_FROM_MESSAGE_ID;
  const forkAgySessionId = process.env.HAPPY_FORK_AGY_SESSION_ID?.trim() || undefined;
  delete process.env.HAPPY_FORK_AGY_SESSION_ID;

  const { state, metadata } = createSessionMetadata({
    flavor: resolveSessionFlavor(opts.agentName),
    ...(process.env.VH_TEAM_OPERATION_ID ? { teamOperationId: process.env.VH_TEAM_OPERATION_ID } : {}),
    ...issueSessionMetadata(),
    ...(importTitle ? { summary: { text: importTitle, updatedAt: Date.now() } } : {}),
    ...(forkedFromSessionId ? { parentSessionId: forkedFromSessionId } : {}),
    ...(forkedFromSessionId && forkedFromMessageId ? { forkedFromMessageId } : {}),
    machineId: settings.machineId,
    startedBy: opts.startedBy,
    sandbox: settings.sandboxConfig,
    // B-852 / B-1079: daemon-spawned resumable ACP sessions (pi, agy, dsh, gemini)
    // report when they are quiescent, so the daemon can restart them onto new code after an upgrade.
    capabilities: [PROMPT_QUEUE_CAPABILITY, PROJECT_SESSION_CAPABILITY, ...(opts.agentName === 'dsh' ? [DSH_LIVE_PERMISSION_CAPABILITY] : []), ...(acpSupportsAutoRestart(opts.agentName, opts.startedBy) ? [AUTO_RESTART_CAPABILITY] : [])],
  });
  if (managed && (opts.agentName === 'agy' || opts.agentName === 'dsh')) {
    metadata.variant = 'assistant';
    metadata.mainAgentEngine = opts.agentName;
  }
  if (useNativePiRpc) {
    metadata.capabilities = [...(metadata.capabilities ?? []), PI_RPC_CAPABILITY, PI_STEER_CAPABILITY, WORKTREE_DYNAMIC_CAPABILITY];
  }
  // B-874: issue_* tools (via HAPPY_MCP_URL) + issue digest (spec §5).
  metadata.capabilities = [...(metadata.capabilities ?? []), ISSUE_SESSION_CAPABILITY];
  // B-970: dsh's usage_update is mirrored into agentState.dshContextUsage (composer meter).
  if (opts.agentName === 'dsh') metadata.capabilities = [...metadata.capabilities, DSH_CONTEXT_CAPABILITY, DSH_STEER_CAPABILITY, AGENT_PROFILE_SESSION_CAPABILITY];
  // Antigravity CLI: live 5-mode permission toggle, steer support, 1M usage meter, image/file attachments, auto title sync, native cards, fork backfill, in-place rewind + attachment reuse, and per-session custom API accounts.
  if (opts.agentName === 'agy') metadata.capabilities = [...metadata.capabilities, AGY_LIVE_PERMISSION_CAPABILITY, AGY_NATIVE_PARITY_CAPABILITY, AGY_STEER_CAPABILITY, FORK_BACKFILL_CAPABILITY, AGENT_PROFILE_SESSION_CAPABILITY, AGY_REWIND_CAPABILITY, ATTACHMENT_REUSE_CAPABILITY];
  const supportsAcpMode = !['pi', 'dsh', 'agy'].includes(opts.agentName);
  if (supportsAcpMode) metadata.capabilities = [...metadata.capabilities, ACP_SESSION_MODE_CAPABILITY];
  if (opts.agentName === 'pi') metadata.capabilities = [...metadata.capabilities, PI_SESSION_CAPABILITY];
  if (opts.agentName === 'gemini') metadata.capabilities = [...metadata.capabilities, AGENT_PROFILE_SESSION_CAPABILITY, GEMINI_SESSION_MODEL_CAPABILITY, RUN_INTENT_CAPABILITY];
  // Antigravity supports image + file attachments natively from session start; advertising them up front
  // avoids blocking initial uploads while `session/new` is still booting (afterSessionStarted refreshes the exact list).
  metadata.attachmentKinds = opts.agentName === 'agy' ? [...CLAUDE_ATTACHMENT_KINDS] : [];
  // B-844: report the model the machine's Gemini config pins (null = none),
  // so the web's "follow latest" leaves it alone.
  if (opts.agentName === 'gemini') metadata.configuredModel = readGeminiConfiguredModel();
  // B-633: the daemon's resume reattaches to the SAME session row (same as
  // runCodex / runClaude): no new session, the server snapshot seeds the cursor.
  const reconnect = readAcpReconnectEnv(takeReconnectEnv()); // B-858: kept off process.env
  let response: ApiSession | null;
  if (reconnect) {
    logger.debug(`[acp] Reconnecting to existing session ${reconnect.sessionId}`);
    response = {
      id: reconnect.sessionId,
      seq: reconnect.seq,
      encryptionKey: decodeBase64(reconnect.encryptionKey),
      encryptionVariant: reconnect.encryptionVariant,
      metadata,
      metadataVersion: reconnect.metadataVersion,
      agentState: state,
      agentStateVersion: reconnect.agentStateVersion,
    };
  } else {
    // B-689: daemon spawns never run on an offline stub (see startupSessionCreate).
    response = await createSessionForStartup(() => api.getOrCreateSession({ tag: sessionTag, metadata, state }), { startedBy: opts.startedBy, waitForConnection: true, log: (m) => logger.debug(m) });
  }
  if (response) {
    logAcp('muted', `Happy Session ID: ${response.id}`);
    // AGENTS rule 20: one live wrapper per session; a resume takes over.
    await claimSessionOrExit(response.id, { takeover: !!reconnect, flavor: resolveSessionFlavor(opts.agentName) });
  }
  if (reconnect && response && !await api.reactivateSession(response.id)) {
    throw new Error(`Failed to reactivate archived session ${response.id}`);
  }
  let reconnectSeeded = false;
  // B-633: a resumed session keeps the permission mode it published (a resume
  // without --permission-mode used to fall back to `default`, stopping the first
  // turn at an approval the session had never asked for).
  let resumedPermissionMode: AcpPermissionMode | AgyPermissionMode | null = null;
  // B-970b: B-679 for ACP (pi, gemini, dsh) — what was typed while the session was offline.
  let reconnectReplay: ReconnectReplay | null = null;
  if (reconnect && response) {
    const snapshot = await api.getSession(response.id, response.encryptionKey, response.encryptionVariant);
    if (snapshot.ok) {
      response = applyServerSnapshot(response, snapshot.session);
      reconnectSeeded = true;
      resumedPermissionMode = opts.agentName === 'agy'
        ? (normalizeAgyPermissionMode(snapshot.session.metadata?.permissionMode) ?? null)
        : (normalizeAcpPermissionMode(snapshot.session.metadata?.permissionMode) ?? null);
      // B-970b / B-679: start the cursor at the previous wrapper's offline-exit
      // stamp so messages sent while the session was offline are routed now.
      const wake = applyReconnectReplay(response);
      response = wake.response;
      reconnectReplay = wake.replay;
      if (wake.replay) logger.debug(`[acp] Resuming (${wake.replay.source}): replaying records after seq=${response.seq}`);
    } else {
      response = withoutServerSnapshot(response);
      logger.debug(`[acp] Reconnect without server snapshot (${snapshot.reason}); skipping existing messages`);
    }
  }

  let session: ApiSessionClient;
  let permissionHandler: GenericAcpPermissionHandler;
  const { session: initialSession, reconnectionHandle } = setupOfflineReconnection({
    api,
    sessionTag,
    metadata,
    state,
    response,
    sessionClientOptions: reconnectSeeded && response ? { initialSeq: response.seq } : undefined,
    onSessionSwap: (newSession) => {
      session = newSession;
      if (permissionHandler) {
        permissionHandler.updateSession(newSession);
      }
      attachPromptQueueDrain(newSession);
    },
  });
  session = initialSession;
  if (reconnect) {
    session.suppressNextArchiveSignal();
    if (!reconnectSeeded) session.skipExistingMessages();
    // B-970b: never tombstone the records being replayed (only those at/below the replay cursor).
    if (reconnectReplay?.source !== 'hibernation') void session.cancelUndeliveredQueuedInputs(reconnectReplay ? { maxSeq: reconnectReplay.seq } : undefined);
    session.updateMetadata((meta) => mergeReconnectMetadata(meta, metadata, Date.now()));
  }

  const registerOrdinarySession = async () => {
    if (!response || managed) return;
    try {
      await notifyDaemonSessionStarted(response.id, metadata, {
        encryptionKey: encodeBase64(response.encryptionKey),
        encryptionVariant: response.encryptionVariant,
        seq: response.seq,
        metadataVersion: response.metadataVersion,
        agentStateVersion: response.agentStateVersion,
      });
    } catch (error) {
      if (forkAgySessionId) throw error;
      logger.debug('[acp] Failed to report session to daemon:', error);
    }
  };
  if (!forkAgySessionId) await registerOrdinarySession();

  // B-1030: agy exposes 4 native ACP modes (default/plan/accept-edits/auto) plus
  // VH's bypassPermissions (unrestricted auto-approve in GenericAcpPermissionHandler).
  const requestedAgyMode: AgyPermissionMode = managed ? 'default' : normalizeAgyPermissionMode(opts.permissionMode) ?? normalizeAgyPermissionMode(resumedPermissionMode) ?? 'default';

  let agyPermissionMode: AgyPermissionMode = 'default';
  let agyModeConfirmed = false;
  // B-952 / B-1030: dsh/agy permission asks are answered here in bypass mode (see GenericAcpPermissionHandler).
  permissionHandler = new GenericAcpPermissionHandler(session, opts.agentName, () =>
    (opts.agentName === 'dsh' && dshAutoApproves(fileBackedPermissionMode ?? initialPermissionMode))
    || (opts.agentName === 'agy' && agyModeConfirmed && agyAutoApproves(agyPermissionMode)));
  // Drop any permission requests left in agent state from a previous CLI
  // process that died while a tool prompt was open — see the matching
  // call in claudeRemoteLauncher for the full rationale.
  permissionHandler.reset('Previous CLI process exited before responding');
  // B-309 for ACP (B-371): the mapper holds streamed text back until a type
  // switch / tool call / turn end, so without this bypass a pi answer with no
  // tool calls is invisible on the web until the turn is over. Same relay,
  // same off switch and same frames as the Claude SDK path; the turn id
  // stands in for the API message id. `session` is a `let` (reconnection may
  // swap it), hence the closure rather than a bound method.
  const streamingEnabled = process.env.HAPPY_SESSION_STREAM_DISABLED !== '1';
  const streamRelay = new StreamRelay({
    send: (frame) => session.sendStreamFrame(frame),
  });
  const sessionManager = new AcpSessionManager(streamingEnabled ? { stream: streamRelay } : {});
  const messageQueue = new MessageQueue2<AcpSwitchMode>((mode) => hashObject(mode));
  let promptQueueDrain: { onIdle: () => void } | null = null;
  // B-509: server-side prompt queue — one item per turn, only while idle.
  // Re-attached on every session-client swap (offline reconnection).
  function attachPromptQueueDrain(client: ApiSessionClient) {
    const drain = client.attachPromptQueueDrain({
      isIdle: () => messageQueue.size() === 0 && messageQueue.isWaiting()
        && (!(backend instanceof PiRpcBackend) || !backend.isProcessing()),
    });
    promptQueueDrain = drain;
    messageQueue.setOnWait(() => drain.onIdle());
  }
  // B-854: every queued message the runner drops is tombstoned (B-332), like
  // Codex and Claude — ACP never wired this, so its losses were silent.
  messageQueue.setOnDiscard((entries) => {
    const keys = entries.map((entry) => entry.sourceId).filter((key): key is string => typeof key === 'string');
    if (keys.length > 0) session.sendQueueCancelReason(keys, entries[0].reason);
  });
  // B-854: the batch between dequeue and `session/prompt` (agent restart, mode
  // / model / effort switches, prompt building) — not in the queue, not in the agent.
  const heldInput = new HeldInput((keys, reason) => session.sendQueueCancelReason(keys, reason));
  let currentPermissionMode: string | undefined;
  let currentModel: string | null | undefined;
  let currentModelIntent: string | undefined;
  let geminiInitialModel: string | null = null;
  let modeSelector: AcpConfigSelector | null = null;
  let modelSelector: AcpConfigSelector | null = null;
  let thoughtSelector: AcpConfigSelector | null = null;
  let currentEffort: string | null | undefined;
  let legacyModes: SessionModeState | null = null;
  let legacyModels: SessionModelState | null = null;
  let sawSlashCommands = false;
  /** The agent's own commands (`available_commands_update`); null until it lists them. */
  let agentCommands: string[] | null = null;
  let sawModes = false;
  let sawModels = false;

  // Mode for agents without an ACP mode selector (pi). The gate on the agent
  // side reads it from the session mode file; the web reads it from metadata
  // (rule 14: publish what is in effect, not the intent).
  const initialPermissionMode: AcpPermissionMode = managed ? 'default' : normalizeAcpPermissionMode(opts.permissionMode) ?? normalizeAcpPermissionMode(resumedPermissionMode) ?? 'default';
  // Set once startSession has shown there is no ACP mode selector.
  let fileBackedModeActive = false;
  // pi never has an ACP permission-mode selector: pi-acp advertises the *thinking
  // level* through the legacy `modes` field ("Thinking: off/low/…") and `model` /
  // `thought_level` config options, so the generic "does the agent expose a mode
  // selector?" test is wrong for it and used to route every permission switch of
  // a pi session into the thinking-level picker (B-351). The permission layer
  // for pi is the pi-side gate, fed through the session-modes file.
  const permissionModeIsFileBacked = (): boolean =>
    opts.agentName === 'pi' || (!modeSelector && !legacyModes);
  let fileBackedPermissionMode: AcpPermissionMode | null = null;
  // Returns false when the file could not be written: nothing is published
  // then, so the web keeps showing the mode that is really in effect.
  const publishFileBackedPermissionMode = (mode: AcpPermissionMode): boolean => {
    if (managed && mode !== 'default') return false;
    if (fileBackedPermissionMode === mode) {
      return true;
    }
    try {
      writeSessionModeFile(session.sessionId, mode);
    } catch (error) {
      logger.debug(`[${opts.agentName}] Failed to write session mode file:`, error);
      return false;
    }
    fileBackedPermissionMode = mode;
    session.updateMetadata((currentMetadata) => ({ ...currentMetadata, permissionMode: mode }));
    logger.debug(`[${opts.agentName}] Published file-backed permission mode: ${mode}`);
    // B-969 / B-1060: dsh/agy/pi asks waiting on approval go through immediately when switching to bypassPermissions.
    if (opts.agentName === 'dsh' && dshAutoApproves(mode)) {
      const notice = dshAutoApprovedNotice(permissionHandler?.approveAllPending(DSH_AUTO_APPROVED_REASON) ?? []);
      if (notice) session.sendSessionEvent({ type: 'message', message: notice });
    } else if (opts.agentName === 'agy' && agyAutoApproves(mode)) {
      const notice = dshAutoApprovedNotice(permissionHandler?.approveAllPending(AGY_AUTO_APPROVED_REASON) ?? []);
      if (notice) session.sendSessionEvent({ type: 'message', message: notice });
    } else if (opts.agentName === 'pi' && mode === 'bypassPermissions') {
      const notice = dshAutoApprovedNotice(permissionHandler?.approveAllPending('Auto-approved in bypassPermissions mode') ?? []);
      if (notice) session.sendSessionEvent({ type: 'message', message: notice });
    }
    return true;
  };

  // Mirrors runClaude: the daemon injects HAPPY_SESSION_VARIANT=assistant for the
  // meta-agent spawn (env-only, no .mcp.json); only the in-process MCP server
  // reached via HAPPY_MCP_URL can expose the sessions_* tools to a pi session.
  const isAssistantVariant = process.env.HAPPY_SESSION_VARIANT === 'assistant';
  // B-632 ①: steer into a running pi turn through the Very Happy pi extension.
  const piSteer = opts.agentName === 'pi' ? createPiSteerChannel() : null;
  piSteer?.onReady(() => {
    logger.debug(`[${opts.agentName}] pi extension connected to the steer channel`);
    session.updateMetadata((current) => ({ ...current, capabilities: [...new Set([...(current.capabilities ?? []), PI_STEER_CAPABILITY])] }));
  });
  const mainAgent = managed ? await prepareManagedEngine(session, opts.credentials, opts.agentName) : undefined;
  if (mainAgent) permissionHandler.guard = mainAgent.protectedTools;
  const happyServer = await startHappyServer(session, {
    ...(mainAgent ? { mainAgent } : {}),
    assistant: isAssistantVariant,
    ...(piSteer ? { piSteer } : {}),
    push: { sendAttention: (input) => api.push().sendAttention(input) },
    // B-727: pi's report is resolved against models.json (pi's 128k default ≠ a configured window).
    ...(opts.agentName === 'pi' ? { onContextUsage: (report: PiContextReport) => {
      const modelsJson = readPiModelsJson();
      session.updateAgentState(state => ({ ...state, contextUsage: resolvePiContextUsage(report, modelsJson, state.contextUsage, Date.now()) }));
    } } : {}),
  });
  if (opts.agentName === 'pi') session.updateAgentState(state => ({ ...state, contextUsage: null }));
  const bridgeEntrypoint = join(projectPath(), 'bin', 'very-happy-mcp.mjs');
  const mcpServers = {
    happy: process.platform === 'win32'
      ? {
          command: process.execPath,
          args: ['--no-warnings', '--no-deprecation', bridgeEntrypoint, '--url', happyServer.url],
        }
      : {
          command: bridgeEntrypoint,
          args: ['--url', happyServer.url],
        },
  };

  // pi-acp ignores `mcpServers`, so the agent child also gets the in-process
  // happy MCP server by env: a pi extension (or any agent that reads env) can
  // connect to HAPPY_MCP_URL directly. `mcpServers` stays for agents that do
  // honour the ACP handoff.
  const teamsPiEnv = opts.agentName === 'pi' ? await preparePiTeamsRuntime() : {};
  // B-952: the session's DeepSeek account (agentProfiles/dshAccount.ts). Its key
  // reaches the dsh child only; a binding that cannot be honoured refuses every
  // turn instead of running on the machine's own key (Owner Q3).
  const spawnAccountId = process.env[SPAWN_ACCOUNT_ENV] || undefined;
  delete process.env[SPAWN_ACCOUNT_ENV];
  const previousProfile = response?.metadata?.agentProfile;
  let dshAccount: DshWrapperAccount = MACHINE_DSH_ACCOUNT;
  if (opts.agentName === 'dsh') {
    try {
      dshAccount = loadDshWrapperAccount(configuration.happyHomeDir, session.sessionId, spawnAccountId);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      if (!spawnAccountId) throw new Error('Cannot read DeepSeek account bindings. Check the machine account files before retrying.');
      dshAccount = { profile: { id: spawnAccountId, label: spawnAccountId, kind: 'dsh-api', status: 'unavailable', reason: 'error' }, childEnv: {}, unavailable: true, notices: [`Account "${spawnAccountId}" could not be loaded: ${reason}`] };
    }
    logger.debug(`[dsh] account: ${dshAccount.profile ? `${dshAccount.profile.id} ${dshAccount.profile.status}` : 'machine setup'}`);
    const profile = dshAccount.profile;
    session.updateMetadata((current) => ({ ...current, agentProfile: profile, configuredModel: dshAccount.boundModel ?? dshAccount.models?.[0] ?? null }));
    for (const notice of dshAccount.notices) {
      session.sendSessionEvent({ type: 'message', message: notice, kind: dshAccount.unavailable ? 'agent-profile-unavailable' : 'agent-profile-warning' });
    }
  }
  // Per-session custom API account for `agy` (and ACP `gemini`). Unbound = machine login (Google account for agy).
  let geminiAccount: GeminiWrapperAccount = MACHINE_GEMINI_ACCOUNT;
  if (opts.agentName === 'agy' || opts.agentName === 'gemini') {
    const familyAgent = opts.agentName;
    try {
      geminiAccount = loadGeminiWrapperAccount(configuration.happyHomeDir, session.sessionId, spawnAccountId, familyAgent);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const kind = familyAgent === 'agy' ? 'agy-api' : 'gemini-api';
      geminiAccount = spawnAccountId
        ? { profile: { id: spawnAccountId, label: spawnAccountId, kind, status: 'unavailable', reason: 'error' }, childEnv: {}, unavailable: true, notices: [`Account "${spawnAccountId}" could not be loaded: ${reason}`] }
        : MACHINE_GEMINI_ACCOUNT;
    }
    logger.debug(`[${familyAgent}] account: ${geminiAccount.profile ? `${geminiAccount.profile.id} ${geminiAccount.profile.status}` : 'machine login'}`);
    const profile = geminiAccount.profile;
    session.updateMetadata((current) => ({ ...current, agentProfile: profile, configuredModel: geminiAccount.defaultModel ?? (familyAgent === 'gemini' ? metadata.configuredModel : null) }));
    for (const notice of geminiAccount.notices) {
      session.sendSessionEvent({ type: 'message', message: notice, kind: geminiAccount.unavailable ? 'agent-profile-unavailable' : 'agent-profile-warning' });
    }
  }
  // B-985: tag this session's model requests (dsh now); any problem = untagged, never a failed start.
  const agentTagging = await startAcpRequestTagging({
    agentName: opts.agentName,
    childEnv: dshAccount.childEnv,
    processEnv: dshAccount.profile ? { ...process.env, DEEPSEEK_BASE_URL: undefined } : process.env,
    sessionId: session.sessionId,
    serverUrl: configuration.serverUrl,
    token: opts.credentials.token,
    happyHome: configuration.happyHomeDir,
    accountUsable: !dshAccount.unavailable,
    log: (message) => logger.debug(`[B-985] ${message}`),
  });
  sessionManager.setModelRequestIdSource(agentTagging.takeRequestIds);
  const sameDshAccount = !!dshAccount.profile && previousProfile?.id === dshAccount.profile.id;
  const savedDshModel = opts.resumeAgentSessionId && sameDshAccount ? previousProfile?.model : undefined;
  const dshOverlay = await dshLaunch(dshAccount, agentTagging.env.DEEPSEEK_BASE_URL, fetch, opts.model ?? dshAccount.boundModel ?? savedDshModel).catch(async error => {
    await agentTagging.close().catch(() => undefined);
    throw error;
  });
  const createBackend = () => useNativePiRpc
    ? new PiRpcBackend({
      cwd: process.cwd(),
      command: opts.command,
      args: opts.args,
      env: {
        ...teamsPiEnv,
        ...agentTagging.env,
        HAPPY_MCP_URL: happyServer.url,
        ...(happyServer.contextUsageUrl ? { HAPPY_CONTEXT_USAGE_URL: happyServer.contextUsageUrl } : {}),
        HAPPY_SESSION_ID: session.sessionId,
        VH_PEER_SESSION_ID: session.sessionId,
        HAPPY_PERMISSION_MODE: initialPermissionMode,
      },
      permissionHandler,
      verbose,
    })
    : new AcpBackend({
    agentName: opts.agentName,
    cwd: process.cwd(),
    command: opts.command,
    args: dshOverlay ? [...(opts.args ?? []), ...dshOverlay.args] : opts.args,
    env: {
      ...teamsPiEnv,
      ...dshAccount.childEnv,
      ...dshOverlay?.env,
      ...geminiAccount.childEnv,
      ...((opts.agentName === 'gemini' || opts.agentName === 'agy') && opts.model && opts.model !== 'default' && opts.model !== 'latest' && !geminiAccount.childEnv.GEMINI_MODEL ? { GEMINI_MODEL: opts.model } : {}),
      ...agentTagging.env,
      HAPPY_MCP_URL: happyServer.url,
      ...(happyServer.contextUsageUrl ? { HAPPY_CONTEXT_USAGE_URL: happyServer.contextUsageUrl } : {}),
      ...(happyServer.steerUrl ? { HAPPY_PI_STEER_URL: happyServer.steerUrl } : {}),
      HAPPY_SESSION_ID: session.sessionId,
      // B-497: sender identity for `very-happy sessions message|peers` in this shell.
      VH_PEER_SESSION_ID: session.sessionId,
      HAPPY_PERMISSION_MODE: initialPermissionMode,
    },
    mcpServers,
    permissionHandler,
    transportHandler: new DefaultTransport(opts.agentName),
    ...(geminiAccount.authMethodId ? { authMethodId: geminiAccount.authMethodId }
      : opts.agentName === 'agy' && !geminiAccount.profile && process.env[GEMINI_API_KEY_ENV]?.trim()
        ? { authMethodId: AGY_AUTH_METHOD_API_KEY } : {}),
    verbose,
  });
  // B-629: `let` — the agent process can die mid-session, and the next message starts a new one.
  let backend: AcpBackend | PiRpcBackend = createBackend();
  attachPromptQueueDrain(session);

  // B-1017: Native pi RPC session tree & fork RPCs.
  if (useNativePiRpc) {
    session.rpcHandlerManager.registerHandler('pi-tree', async () => {
      if (!(backend instanceof PiRpcBackend)) return { error: 'Native pi RPC not active' };
      try { return await backend.getTree(); }
      catch (err) { return { error: err instanceof Error ? err.message : 'Failed to get session tree' }; }
    });
    session.rpcHandlerManager.registerHandler('pi-fork-messages', async () => {
      if (!(backend instanceof PiRpcBackend)) return { error: 'Native pi RPC not active' };
      try { return { messages: await backend.getForkMessages() }; }
      catch (err) { return { error: err instanceof Error ? err.message : 'Failed to list fork messages' }; }
    });
    session.rpcHandlerManager.registerHandler('pi-fork', async (args: { entryId?: unknown }) => {
      if (!(backend instanceof PiRpcBackend)) return { error: 'Native pi RPC not active' };
      if (typeof args?.entryId !== 'string' || !args.entryId) return { error: 'entryId is required' };
      try { return await backend.fork(args.entryId); }
      catch (err) { return { error: err instanceof Error ? err.message : 'Fork failed' }; }
    });
  }

  // The keepAlive `thinking` lease is TURN-scoped, not backend-status-scoped
  // (B-376). The web has exactly one liveness signal — this 2s heartbeat
  // (`sync/agentLiveness.ts`, rule 13) — and it folds the turn's activity view
  // and removes the running status bar the moment it reads `false`. AcpBackend's
  // `status` is a text-gap heuristic, not a turn boundary: it emits `idle` 500ms
  // after the last text chunk and again whenever the last active tool call
  // completes (sessionUpdateHandlers.ts). A real pi turn probed on 2026-09-07
  // went running→idle→running→idle→(4.1s of model output)→prompt resolved, so
  // driving the lease off `status` made the web show "done" twice per turn while
  // pi was still working. The real turn boundary is `backend.sendPrompt()`
  // resolving (ACP `prompt` returns its stopReason only when the turn is over),
  // so the lease is held from `startTurn` to that point — same shape as
  // claudeRemote's `updateThinking` and runGemini's "set false ONCE in finally".
  let thinking = false;
  /** B-632 ③: armed while a synthetic (out-of-turn) turn is open; its expiry ends it. */
  let outOfTurnTimer: NodeJS.Timeout | null = null;
  const endOutOfTurn = (reason: string) => {
    if (!outOfTurnTimer) return;
    clearTimeout(outOfTurnTimer);
    outOfTurnTimer = null;
    logger.debug(`[${opts.agentName}] Out-of-turn output ended (${reason})`);
    sendEnvelopes(sessionManager.endTurn('completed'));
    setThinking(false);
  };
  const armOutOfTurnQuietTimer = () => {
    if (outOfTurnTimer) clearTimeout(outOfTurnTimer);
    outOfTurnTimer = setTimeout(() => {
      // A native Pi extension may be inside a silent tool for much longer than
      // the generic lease fallback. Only Pi's real idle event proves success.
      if (!shouldEndOutOfTurnAfterQuiet(backend instanceof PiRpcBackend && backend.isProcessing())) {
        armOutOfTurnQuietTimer();
        return;
      }
      endOutOfTurn('quiet');
    }, OUT_OF_TURN_QUIET_MS);
    outOfTurnTimer.unref?.();
  };
  const setThinking = (next: boolean) => {
    if (thinking === next) {
      return;
    }
    thinking = next;
    session.keepAlive(thinking, 'remote');
  };
  let acpSessionId: string | null = null;
  let piProbe: HibernationProbe | null = null;
  let shouldExit = false;
  // B-854 / AGENTS 7: why the runner is leaving. Only the user's kill/archive
  // archives the session; a signal (daemon stop/upgrade) or a backend that
  // never came up goes offline. The reason is what queued and held messages
  // are tombstoned with; null = the runner ended unexpectedly.
  // (`as`: assigned only in callbacks — keep TS from narrowing it to null.)
  let exit = null as AcpExit | null;
  // B-970b / B-679: an offline exit pins the message cursor and routes nothing
  // more; the stamp tells the next wrapper where to resume routing.
  let exitCursor: ExitCursor | undefined;
  let retrySleepAbort: AbortController | null = null;
  let agySessionHasAnswered = Boolean(opts.resumeAgentSessionId);
  let promptSawActivity = false;
  const beginExit = (intent: AcpExit['intent'], reason: AcpExit['reason']) => {
    if (!exit) {
      exit = { intent, reason };
      if (intent === 'offline' && session) {
        exitCursor = exitCursorStamp(session.messageCursor, Date.now());
        session.freezeInbound();
      }
    }
    shouldExit = true;
    retrySleepAbort?.abort();
    heldInput.drop(exit.reason);
    messageQueue.discardAll(exit.reason);
    messageQueue.close();
  };
  let abortController = new AbortController();
  let turnCancelled = false;
  // B-629: before the agent's first session is up, a terminal status ends the runner (the
  // agent could not be started at all); after that the session outlives the agent process
  // (Orca, src/main/acp/acp-structured-session-adapter.ts): a death ends the turn in
  // flight with its reason and the next message starts a fresh agent process.
  let backendStarted = false;
  let backendGone: Error | null = null;
  let todoDiscoverySent = false;
  // B-645: project prefix / digest on the prompt; reset with todoDiscoverySent when a fresh agent forgets the conversation.
  const projectInjector = createProjectInjector({ client: sharedProjectsClient(), sessionId: () => session?.sessionId, metadata: () => (session?.getMetadata?.() ?? null) as Record<string, any> | null, agent: opts.agentName, dispatchToSelf: (text, localKey) => { if (!session) throw new Error('no session'); session.routeLocalSessionPeer(text, localKey); } });

  const stopRunnerFromBackendStatus = (status: 'error' | 'stopped', detail?: string) => {
    const reason = detail
      ? `${opts.agentName} backend ${status}: ${detail}`
      : `${opts.agentName} backend ${status}`;
    logger.debug(`[${opts.agentName}] ${reason}; stopping ACP runner`);
    const hint = status === 'error'
      ? (opts.agentName === 'agy'
          ? agyFailureHint(detail, !!geminiAccount.profile)
          : opts.agentName === 'dsh'
            ? dshFailureHint(detail, dshHintContext(configuration.happyHomeDir, dshAccount))
            : null)
      : null;
    // B-854: say why, then mark what was waiting for it as not run.
    session.sendSessionEvent({ type: 'message', message: hint ?? reason });
    beginExit('offline', 'failed');
  };

  const sendEnvelopes = (envelopes: SessionEnvelope[]) => {
    for (const envelope of envelopes) {
      if (verbose) {
        const formatted = formatEnvelopeForServerLog(opts.agentName, envelope);
        logAcp('muted', formatted.text);
      }
      session.sendSessionProtocolMessage(envelope);
      if (verbose) {
        logAcp('muted', `Incoming raw envelope for ${opts.agentName}: ${formatUnknownForConsole(envelope, ACP_RAW_PREVIEW_CHARS)}`);
      }
    }
  };

  let switchingAgyMode = false;
  const applyAgyPermissionMode = async (mode: AgyPermissionMode): Promise<void> => {
    if (managed && mode !== 'default' && mode !== 'plan') throw new Error('Main agent requires approval for native tools');
    if (!acpSessionId || switchingAgyMode) throw new Error('Antigravity is not ready to change permissions');
    const targetAcpMode = agyAcpModeFor(mode);
    const rejected = () => new Error(`Antigravity did not confirm permission mode "${mode}"`);
    switchingAgyMode = true;
    try {
      if (modeSelector) {
        const selector = modeSelector;
        const resolved = resolveRequestedCode(selector.options, targetAcpMode);
        if (!resolved) throw rejected();
        if (resolved !== selector.currentCode) {
          if (!await backend.setSessionConfigOption(selector.configId, resolved)) throw rejected();
          if (selector !== modeSelector && modeSelector.currentCode !== resolved) throw rejected();
          selector.currentCode = resolved;
        }
      } else if (legacyModes) {
        const resolved = resolveRequestedLegacyModeCode(legacyModes, targetAcpMode);
        if (!resolved) throw rejected();
        if (resolved !== legacyModes.currentModeId) {
          if (!await backend.setSessionMode(resolved)) throw rejected();
          legacyModes = { ...legacyModes, currentModeId: resolved };
        }
      } else {
        throw rejected();
      }
    } finally {
      switchingAgyMode = false;
    }
    agyPermissionMode = mode;
    agyModeConfirmed = true;
    currentPermissionMode = mode;
    session.updateMetadata((currentMetadata) => ({ ...currentMetadata, permissionMode: mode }));
    logger.debug(`[agy] Applied permission mode: ${mode} (acp=${targetAcpMode})`);
    if (agyAutoApproves(mode)) {
      const notice = dshAutoApprovedNotice(permissionHandler?.approveAllPending(AGY_AUTO_APPROVED_REASON) ?? []);
      if (notice) session.sendSessionEvent({ type: 'message', message: notice });
    }
  };

  const advertisesAcpMode = (code: string) => modeSelector
    ? modeSelector.options.some(option => option.code === code)
    : legacyModes?.availableModes.some(mode => mode.id === code);

  const switchPermissionModeIfRequested = async (requestedMode: string): Promise<void> => {
    if (!requestedMode) {
      return;
    }

    if (opts.agentName === 'agy') {
      const mode = normalizeAgyPermissionMode(requestedMode);
      if (!mode) {
        logger.debug(`[agy] Ignoring unknown permission mode request: ${requestedMode}`);
        return;
      }
      await applyAgyPermissionMode(mode);
      return;
    }

    if (permissionModeIsFileBacked()) {
      // No ACP mode selector (pi-acp): the mode is enforced by a gate on the
      // agent side that re-reads the session mode file, so publish it there.
      const mode = normalizeAcpPermissionMode(requestedMode);
      if (!mode) {
        logger.debug(`[${opts.agentName}] Ignoring unknown file-backed permission mode request: ${requestedMode}`);
        return;
      }
      publishFileBackedPermissionMode(mode);
      return;
    }

    if (modeSelector) {
      const resolved = resolveRequestedCode(modeSelector.options, requestedMode);
      if (!resolved) {
        logger.debug(`[${opts.agentName}] Ignoring unknown ACP permission mode request: ${requestedMode}`);
        return;
      }
      if (resolved === modeSelector.currentCode) {
        return;
      }
      const selector = modeSelector;
      if (!await backend.setSessionConfigOption(selector.configId, resolved)
        || (modeSelector !== selector && modeSelector?.currentCode !== resolved)) {
        throw new Error('The agent did not confirm the requested permission mode');
      }
      selector.currentCode = resolved;
      return;
    }

    if (!legacyModes) {
      return;
    }

    const resolvedLegacyMode = resolveRequestedLegacyModeCode(legacyModes, requestedMode);
    if (!resolvedLegacyMode) {
      logger.debug(`[${opts.agentName}] Ignoring unknown ACP legacy mode request: ${requestedMode}`);
      return;
    }
    if (resolvedLegacyMode === legacyModes.currentModeId) {
      return;
    }

    const switched = await backend.setSessionMode(resolvedLegacyMode);
    if (!switched) throw new Error('The agent did not confirm the requested permission mode');
    legacyModes = { ...legacyModes, currentModeId: resolvedLegacyMode };
  };

  const switchEffortIfRequested = async (requested: string, modelChanged: boolean): Promise<void> => {
    const discardStaleEffort = (): void => {
      if (currentEffort === requested) currentEffort = null;
      session.sendSessionEvent({ type: 'message', message: `The new model does not support thinking level "${requested}"; using its current thinking level.` });
    };
    if (thoughtSelector) {
      // An empty string can be an advertised provider-default choice.
      const resolved = thoughtSelector.options.find((option) => option.code === requested)?.code;
      if (resolved === undefined) {
        if (modelChanged) { discardStaleEffort(); return; }
        throw new Error(`Unsupported thinking level: ${requested}`);
      }
      if (resolved === thoughtSelector.currentCode) return;
      const selectorBefore = thoughtSelector;
      if (!await backend.setSessionConfigOption(thoughtSelector.configId, resolved)) {
        throw new Error(`Failed to switch thinking level to ${resolved}`);
      }
      // B-1060: if the backend already pushed a fresh config_options_update (for example Pi
      // clamping an unsupported thinking level back to `off`), trust the backend's actual value.
      if (thoughtSelector === selectorBefore) {
        thoughtSelector.currentCode = resolved;
        session.updateMetadata((metadata) => ({ ...metadata, currentThoughtLevelCode: resolved }));
      }
      return;
    }
    // pi-acp's legacy modes are thinking levels. Permissions still go solely
    // through the file-backed gate above, never through this selector.
    if (permissionModeIsFileBacked() && legacyModes) {
      const resolved = legacyModes.availableModes.find((mode) => mode.id === requested)?.id;
      if (!resolved) {
        if (modelChanged) { discardStaleEffort(); return; }
        throw new Error(`Unsupported thinking level: ${requested}`);
      }
      if (resolved === legacyModes.currentModeId) return;
      if (!await backend.setSessionMode(resolved)) throw new Error(`Failed to switch thinking level to ${resolved}`);
      legacyModes = { ...legacyModes, currentModeId: resolved };
      session.updateMetadata((metadata) => ({ ...metadata, currentOperatingModeCode: resolved, currentThoughtLevelCode: resolved }));
      return;
    }
    if (modelChanged) { discardStaleEffort(); return; }
    throw new Error(`This agent does not advertise thinking levels`);
  };

  const resolveAgyModelSplit = (requested: string) => (
    opts.agentName === 'agy' && modelSelector && thoughtSelector
      ? splitAgyModelEffortAlias(requested, modelSelector.options, thoughtSelector.options)
      : null
  );

  const dshCode = (id: string) => opts.agentName === 'dsh'
    ? modelSelector?.options.find(option => dshApiModelId(option.code) === id)?.code : undefined;
  const switchModelIfRequested = async (requestedModel: string): Promise<boolean> => {
    if (!requestedModel) {
      return false;
    }

    const allowCustomGatewayModel = (opts.agentName === 'gemini' || opts.agentName === 'agy')
      && requestedModel !== 'default'
      && requestedModel !== 'latest'
      && accountModelNameOk(requestedModel);

    if (modelSelector) {
      const agySplit = resolveAgyModelSplit(requestedModel);
      const resolved = dshCode(requestedModel) ?? resolveRequestedCode(modelSelector.options, requestedModel)
        ?? agySplit?.model
        ?? (allowCustomGatewayModel ? requestedModel : null);
      if (!resolved || (dshOverlay && !dshApiModelId(resolved))) {
        logger.debug(`[${opts.agentName}] Ignoring unknown ACP model request: ${requestedModel}`);
        return false;
      }
      if (resolved === modelSelector.currentCode) {
        return false;
      }
      const selector = modelSelector;
      const switched = await backend.setSessionConfigOption(selector.configId, resolved);
      if (switched) {
        if (modelSelector !== selector) {
          if (modelSelector?.currentCode === resolved || isCurrentRequestedModel(requestedModel)) return true;
          return false;
        }
        selector.currentCode = resolved;
        return true;
      }
    }

    if (!legacyModels) {
      return false;
    }

    const resolvedLegacyModel = resolveRequestedLegacyModelCode(legacyModels, requestedModel) ?? (allowCustomGatewayModel ? requestedModel : null);
    if (!resolvedLegacyModel || (dshOverlay && !dshApiModelId(resolvedLegacyModel))) {
      logger.debug(`[${opts.agentName}] Ignoring unknown ACP legacy model request: ${requestedModel}`);
      return false;
    }
    if (resolvedLegacyModel === legacyModels.currentModelId) {
      return false;
    }

    const switched = await backend.setSessionModel(resolvedLegacyModel);
    if (switched) {
      legacyModels = {
        ...legacyModels,
        currentModelId: resolvedLegacyModel,
      };
      session.updateMetadata((currentMetadata) => ({
        ...currentMetadata,
        currentModelCode: resolvedLegacyModel,
      }));
      return true;
    }
    return false;
  };

  const isCurrentRequestedModel = (requested: string): boolean => {
    if (modelSelector) {
      if (dshOverlay) return !!modelSelector.currentCode && !!dshApiModelId(requested)
        && dshApiModelId(modelSelector.currentCode) === dshApiModelId(requested);
      if (modelSelector.currentCode === requested || (modelSelector.currentCode && dshCode(requested) === modelSelector.currentCode)) return true;
      if (resolveRequestedCode(modelSelector.options, requested) === modelSelector.currentCode) return true;
      const agySplit = resolveAgyModelSplit(requested);
      return agySplit !== null && agySplit.model === modelSelector.currentCode;
    }
    if (!legacyModels) return false;
    if (legacyModels.currentModelId === requested) return true;
    return resolveRequestedLegacyModelCode(legacyModels, requested) === legacyModels.currentModelId;
  };

  const isAgyCurrentModelAdvertised = (): boolean => {
    if (modelSelector) {
      return modelSelector.options.some((option) => option.code === modelSelector!.currentCode);
    }
    if (legacyModels) {
      return legacyModels.availableModels.some((model) => model.modelId === legacyModels!.currentModelId);
    }
    return false;
  };

  const editThrottle = new EditReportThrottle();
  const onBackendMessage = (msg: AgentMessage) => {
    if (verbose) {
      logAcp('muted', `Outgoing raw backend message from ${opts.agentName}: ${formatUnknownForConsole(msg, ACP_RAW_PREVIEW_CHARS)}`);
    }

    if (msg.type === 'event' && msg.name === 'available_commands') {
      const commands = msg.payload as { name: string; description?: string }[];
      const commandNames = commands.map((c) => c.name);
      sawSlashCommands = commands.length > 0;
      agentCommands = commandNames;
      if (verbose) {
        logAcp('muted', `Outgoing slash commands from ${opts.agentName} (${commands.length}):`);
        for (const command of commands) {
          logAcp('muted', `  /${command.name}${formatOptionalDetail(command.description, 160)}`);
        }
      }
      session.updateMetadata((currentMetadata) => ({
        ...currentMetadata,
        slashCommands: commandNames,
      }));
    }

    if (msg.type === 'event' && msg.name === 'usage_update' && opts.agentName === 'dsh') {
      const usage = dshContextUsageOf(msg.payload, agentSessionId, Date.now());
      if (usage) session.updateAgentState(state => ({ ...state, dshContextUsage: usage }));
    }

    if (msg.type === 'event' && msg.name === 'usage_update' && opts.agentName === 'agy') {
      const usage = dshContextUsageOf(msg.payload, agentSessionId, Date.now());
      if (usage) session.updateAgentState(state => ({ ...state, dshContextUsage: usage }));
    }

    if (msg.type === 'event' && msg.name === 'session_info_update') {
      const title = typeof (msg.payload as { title?: unknown } | null)?.title === 'string'
        ? (msg.payload as { title: string }).title.trim()
        : '';
      // B-1031: session_info_update is an automatic title — never overwrite a title
      // already set by `spawn --title` (HAPPY_IMPORT_TITLE), `change_title`, or Web rename.
      const existingTitle = session.getMetadata()?.summary?.text?.trim();
      if (title && !existingTitle) session.applyAgentTitle(title);
    }

    if (msg.type === 'event' && msg.name === 'config_options_update') {
      const configOptions = extractConfigOptionsFromPayload(msg.payload);
      if (configOptions) {
        if (verbose) {
          logAcp('muted', `Outgoing config options from ${opts.agentName} (${configOptions.length}):`);
          for (const option of configOptions) {
            if (option.type === 'select') {
              const optionValues = flattenSelectOptions(option.options);
              logAcp('muted', `  config=${option.id} category=${option.category ?? 'unknown'} current=${option.currentValue} options=${optionValues.length}`);
            } else {
              logAcp('muted', `  config=${option.id} type=${option.type} category=${option.category ?? 'unknown'}`);
            }
          }
        }

        modeSelector = extractConfigSelector(configOptions, 'mode');
        modelSelector = extractConfigSelector(configOptions, 'model');
        thoughtSelector = extractConfigSelector(configOptions, 'thought_level');
        if (verbose) {
          if (modeSelector) {
            sawModes = true;
            logAcp('muted', `Outgoing mode options from ${opts.agentName} (${modeSelector.options.length}), current=${modeSelector.currentCode}:`);
            for (const option of modeSelector.options) {
              logAcp('muted', `  mode=${option.code} label=${option.value}`);
            }
          } else {
            logAcp('muted', `Outgoing mode options from ${opts.agentName}: not reported in config options`);
          }
          if (modelSelector) {
            sawModels = true;
            logAcp('muted', `Outgoing model options from ${opts.agentName} (${modelSelector.options.length}), current=${modelSelector.currentCode}:`);
            for (const option of modelSelector.options) {
              logAcp('muted', `  model=${option.code} label=${option.value}`);
            }
          } else {
            logAcp('muted', `Outgoing model options from ${opts.agentName}: not reported in config options`);
          }
        }
        session.updateMetadata((currentMetadata) =>
          mergeAcpSessionConfigIntoMetadata(currentMetadata, { configOptions }),
        );
      }
    }

    if (msg.type === 'event' && msg.name === 'modes_update') {
      const modes = extractModeStateFromPayload(msg.payload);
      if (modes) {
        legacyModes = modes;
        sawModes = true;
        if (verbose) {
          logAcp('muted', `Outgoing modes from ${opts.agentName} (${modes.availableModes.length}), current=${modes.currentModeId}:`);
          for (const mode of modes.availableModes) {
            logAcp('muted', `  mode=${mode.id} name=${mode.name}${formatOptionalDetail(mode.description, 160)}`);
          }
        }
        session.updateMetadata((currentMetadata) =>
          mergeAcpSessionConfigIntoMetadata(currentMetadata, { modes }),
        );
      }
    }

    if (msg.type === 'event' && msg.name === 'models_update') {
      const models = extractModelStateFromPayload(msg.payload);
      if (models) {
        legacyModels = models;
        sawModels = true;
        if (verbose) {
          logAcp('muted', `Outgoing models from ${opts.agentName} (${models.availableModels.length}), current=${models.currentModelId}:`);
          for (const model of models.availableModels) {
            logAcp('muted', `  model=${model.modelId} name=${model.name}`);
          }
        }
        session.updateMetadata((currentMetadata) =>
          mergeAcpSessionConfigIntoMetadata(currentMetadata, { models }),
        );
      }
    }

    if (msg.type === 'event' && msg.name === 'current_mode_update') {
      const currentModeId = extractCurrentModeIdFromPayload(msg.payload);
      if (currentModeId) {
        if (modeSelector) {
          modeSelector = {
            ...modeSelector,
            currentCode: currentModeId,
          };
        }
        if (legacyModes) {
          legacyModes = {
            ...legacyModes,
            currentModeId,
          };
        }
        session.updateMetadata((currentMetadata) =>
          mergeAcpSessionConfigIntoMetadata(currentMetadata, { currentModeId }),
        );
      }
    }

    if (msg.type === 'status') {
      const suffix = msg.detail ? `: ${msg.detail}` : '';
      const statusLine = `Status: ${msg.status}${suffix}`;
      logAcp('muted', statusLine);
      // Deliberately NOT touching `thinking` here — see setThinking above.
      if (msg.status === 'error' || msg.status === 'stopped') {
        if (msg.status === 'error') opts.onBackendError?.(msg.detail);
        if (!backendStarted) {
          stopRunnerFromBackendStatus(msg.status, msg.detail);
        } else if (msg.status === 'stopped') {
          // B-629: the agent process died. A turn in flight ends through its own
          // rejection (AcpBackend races the prompt against the exit); the next
          // message restarts the agent. A mid-session `error` is that prompt's own
          // failure and is reported once, by the loop's catch.
          backendGone = new Error(msg.detail ?? `${opts.agentName} process exited`);
        }
      }
      if (msg.status === 'idle' && backend instanceof PiRpcBackend && messageQueue.isWaiting()) {
        promptQueueDrain?.onIdle();
      }
    }

    if (msg.type === 'event' && msg.name === 'notice') {
      // B-629: pi's own retry / compaction / notify lines (acpNotices.ts) are service
      // lines, never part of the answer.
      const message = acpNoticeMessage(opts.agentName, msg.payload as AcpNotice);
      logAcp('muted', message);
      session.sendSessionEvent({ type: 'message', message });
      return;
    }

    if (msg.type === 'event' && (msg.name === 'pi_notice' || msg.name === 'pi_ui_notify')) {
      // B-1060: surface native pi RPC retry, compaction, extension errors, and ui.notify.
      const classified = msg.name === 'pi_notice'
        ? classifyPiRpcNotice(msg.payload)
        : classifyPiUiNotify(msg.payload);
      if (classified) {
        const message = acpNoticeMessage(opts.agentName, classified);
        logAcp('muted', message);
        session.sendSessionEvent({ type: 'message', message });
      }
      return;
    }

    if (msg.type === 'event' && msg.name === 'pi_ui_setTitle') {
      const title = typeof (msg.payload as { title?: unknown } | null)?.title === 'string'
        ? (msg.payload as { title: string }).title.trim()
        : '';
      const existingTitle = session.getMetadata()?.summary?.text?.trim();
      if (title && !existingTitle) session.applyAgentTitle(title);
      return;
    }

    const frontendMessage = formatAcpMessageForFrontend(opts.agentName, msg, verbose);
    if (frontendMessage) {
      logAcp(frontendMessage.kind, frontendMessage.text);
    }

    if (msg.type === 'token-count') {
      // B-1084: report Pi under `usage:pi:session` rather than generic `acp`
      // while keeping session.metadata.flavor unchanged for Pi capability checks.
      const usageAgent = opts.agentName === 'pi' ? 'pi' : resolveSessionFlavor(opts.agentName);
      session.sendAgentUsageSnapshot(usageAgent, msg);
    }

    if (msg.type === 'tool-call') {
      // B-497: pi write/edit (and any ACP edit-kind call) feeds the daemon's conflict table.
      for (const edit of editThrottle.take(extractAcpEditPaths(msg.toolName, msg.args))) {
        reportSessionEditToDaemon({ sessionId: session.sessionId, path: edit.path, tool: edit.tool, cwd: process.cwd() });
      }
    }
    if (promptInFlight && (msg.type === 'tool-call' || msg.type === 'model-output' || (msg.type === 'event' && msg.name === 'thinking'))) {
      promptSawActivity = true;
    }

    // B-632 ③: agent output with no prompt of ours running gets a turn of its own.
    // B-1033: synthetic turns have no reliable prompt start and may close on a
    // quiet fallback, so omit durationMs instead of reporting that delay as work.
    const action = outOfTurnAction(msg, { open: outOfTurnTimer !== null, inPromptTurn: thinking && outOfTurnTimer === null, backendStarted });
    if (action === 'start') {
      sendEnvelopes(sessionManager.startTurn({ trackDuration: false }));
      setThinking(true);
    }
    if (action === 'start' || action === 'touch') {
      armOutOfTurnQuietTimer();
    }

    sendEnvelopes(sessionManager.mapMessage(msg));

    if (action === 'end') endOutOfTurn('idle');
  };

  backend.onMessage(onBackendMessage);

  // Same auto-title trigger as runClaude: the first user prompt of a
  // title-less session. The generator never overwrites a title the agent
  // already set through `change_title` (it re-checks `metadata.summary` before
  // writing), and it never sees assistant output — so pi-acp's startup banner
  // cannot become a title.
  const titleGenerator = new TitleGenerator(session, opts.agentName === 'agy' || opts.agentName === 'dsh');
  registerAgentAttachmentDownloads(session, { happyHomeDir: configuration.happyHomeDir });
  let userMessageDelivery = Promise.resolve();
  session.onUserMessage((message) => {
    // B-952: bound to a DeepSeek account that cannot run — not run, and said why.
    if (dshAccount.unavailable && dshAccount.profile) {
      if (message.localKey) session.sendQueueCancelReason([message.localKey], 'failed');
      session.sendSessionEvent({ type: 'message', message: dshAccount.notices[0] ?? `Account "${dshAccount.profile.label}" is unavailable.`, kind: 'agent-profile-unavailable' });
      return;
    }
    // Bound to a Gemini / Antigravity API account that cannot run — refuse turns, never fall back (Q3).
    if (geminiAccount.unavailable && geminiAccount.profile) {
      if (message.localKey) session.sendQueueCancelReason([message.localKey], 'failed');
      session.sendSessionEvent({ type: 'message', message: geminiAccount.notices[0] ?? `Account "${geminiAccount.profile.label}" is unavailable.`, kind: 'agent-profile-unavailable' });
      return;
    }
    // Claim synchronously, then preserve message order while downloads finish.
    const downloads = session.drainAttachmentsForUserMessage();
    userMessageDelivery = userMessageDelivery.then(async () => {
      const attachments = await downloads;
      if (!message.content.text && !attachments?.length) {
        return;
      }
      titleGenerator.maybeGenerate(message.content.text);

      const acpMode = supportsAcpMode && typeof message.meta?.acpMode === 'string' ? message.meta.acpMode : undefined;
      if (acpMode) currentPermissionMode = undefined;
      if (!managed && typeof message.meta?.permissionMode === 'string') {
        currentPermissionMode = message.meta.permissionMode;
        logger.debug(`[${opts.agentName}] Requested ACP permission mode: ${currentPermissionMode}`);
      }

      if (message.meta && Object.prototype.hasOwnProperty.call(message.meta, 'model')) {
        currentModel = message.meta.model ?? null;
        currentModelIntent = readModelIntent(message.meta.modelIntent) ?? undefined;
        logger.debug(`[${opts.agentName}] Requested ACP model: ${currentModel ?? 'null'}`);
      }

      if (message.meta && Object.prototype.hasOwnProperty.call(message.meta, 'effort')) {
        currentEffort = message.meta.effort ?? null;
      }

      // Owner 10-30: a standalone `/compact` runs as a turn of its own — never steered
      // into a running turn or joined with queued messages, where the agent reads it
      // as chat — and an agent without compaction gets Very Happy's answer, not the model's.
      const route = routeAcpUserText(message.content.text, agentCommands, opts.agentName === 'dsh' ? { compactNotice: DSH_COMPACT_NOTICE } : {});
      if (route.kind === 'unsupported') {
        session.sendSessionEvent({ type: 'message', message: route.notice });
        return;
      }
      if (route.kind === 'command') {
        messageQueue.pushIsolate(route.text, {
          permissionMode: currentPermissionMode, acpMode,
          model: currentModel, modelIntent: currentModelIntent,
          effort: currentEffort,
        }, attachments, message.localKey);
        return;
      }

      const fromPeer = isSessionPeerPrompt(message.meta);
      if (message.meta?.delivery === 'steer' && !fromPeer && piSteer?.ready && thinking && !attachments?.length) {
        if (await piSteer.offer(message.content.text, PI_STEER_OFFER_TIMEOUT_MS)) {
          logger.debug(`[${opts.agentName}] User message steered into the running turn`);
          return;
        }
        logger.debug(`[${opts.agentName}] Steer not taken; queued for the next turn`);
      } else if (message.meta?.delivery === 'steer' && !fromPeer && backend instanceof PiRpcBackend && thinking) {
        // B-1017: Native `pi --mode rpc` steer supports mid-turn steering INCLUDING images!
        try {
          await backend.steer(message.content.text, attachments);
          logger.debug(`[${opts.agentName}] User message steered natively via pi RPC`);
          return;
        } catch (err) {
          logger.debug(`[${opts.agentName}] Native pi RPC steer failed; queuing:`, err);
        }
      } else if (shouldSteerAgyTurn({ agentName: opts.agentName, delivery: message.meta?.delivery, fromPeer, thinking })) {
        // B-1035: prioritise the steered prompt ahead of queued turns and cancel
        // the in-flight ACP prompt so agy immediately runs the steered message next.
        messageQueue.pushSteer(mainAgent ? await mainAgent.prompt(message.content.text, message.localKey, message.meta) : message.content.text, {
          permissionMode: currentPermissionMode, acpMode,
          model: currentModel, modelIntent: currentModelIntent,
          effort: currentEffort,
        }, attachments, message.localKey);
        if (!promptInFlight && thinking) turnCancelled = true;
        if (retrySleepAbort) {
          turnCancelled = true;
          retrySleepAbort.abort();
        } else if (promptInFlight && acpSessionId && !steerCancelInFlight) {
          steerCancelInFlight = true;
          const active = promptGeneration;
          try {
            // Release a pending tool ask first. The old turn owns the queue until
            // its response arrives, even if cancellation is slow or unsupported.
            permissionHandler.reset();
            await backend.cancel(acpSessionId);
            if (promptInFlight && promptGeneration === active) turnCancelled = true;
          } catch (err) {
            if (promptGeneration === active) steerCancelInFlight = false;
            logger.debug(`[${opts.agentName}] Cancel for mid-turn steer failed:`, err);
            session.sendSessionEvent({ type: 'message', message: 'Could not interrupt this turn. Your message is first in the queue.' });
          }
        }
        logger.debug(`[${opts.agentName}] User message queued as steer`);
        return;
      }

      const queued = {
        permissionMode: currentPermissionMode, acpMode,
        model: currentModel, modelIntent: currentModelIntent,
        effort: currentEffort,
      };
      const text = mainAgent ? await mainAgent.prompt(message.content.text, message.localKey, message.meta) : message.content.text;
      if (fromPeer) messageQueue.pushNonUser(text, queued, attachments, message.localKey);
      else messageQueue.push(text, queued, attachments, message.localKey);
    }).catch(() => {
      logger.warn('[ACP] Failed to prepare user attachments');
      session.sendSessionEvent({ type: 'message', message: 'Could not prepare this message. Please send it again.' });
      // B-854: it never reached the queue (or the queue had closed) — mark it so it can be put back.
      if (message.localKey) session.sendQueueCancelReason([message.localKey], exit?.reason ?? 'failed');
    });
  });
  session.keepAlive(thinking, 'remote');

  const keepAliveInterval = setInterval(() => {
    session.keepAlive(thinking, 'remote');
  }, 2000);

  // B-629: set around `sendPrompt` only, so a Stop pressed while the agent is being
  // restarted does not mark the turn that then runs in full as cancelled.
  let promptInFlight = false;
  let steerCancelInFlight = false;
  let promptGeneration = 0;
  async function handleAbort() {
    const generation = promptGeneration;
    const sending = promptInFlight;
    if (paired && thinking && !sending) turnCancelled = true;
    const cancelledRetrySleep = Boolean(retrySleepAbort);
    if (retrySleepAbort) {
      turnCancelled = true;
      retrySleepAbort.abort();
    }
    try {
      // B-1060: release pending permission/UI dialogs BEFORE cancelling the backend.
      // Pi's `abort` RPC waits for the active `tool_call` extension hook (`ctx.ui.confirm`)
      // to unwind, so cancelling before resetting permissionHandler deadlocks until timeout.
      permissionHandler.reset();
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (!cancelledRetrySleep && acpSessionId && (!paired || (sending && promptInFlight && promptGeneration === generation))) {
        await backend.cancel(acpSessionId);
        if (promptInFlight && promptGeneration === generation) turnCancelled = true;
      }
      if (promptGeneration === generation) abortController.abort();
    } catch (error) {
      logger.debug(`[${opts.agentName}] Abort failed:`, error);
      if (paired && !shouldExit) throw new Error('The agent did not confirm cancellation. Check the current turn before retrying.');
    } finally {
      abortController = new AbortController();
    }
  }

  // Use only the per-session ACP selector. Never use the legacy Gemini
  // settings writer or switch the model underneath a running prompt.
  let geminiSwitch: Promise<boolean> | null = null;
  const applyGeminiModel = async (model: string | null, intent?: string): Promise<boolean> => {
    const requested = model ?? metadata.configuredModel ?? geminiInitialModel;
    if (!requested || !acpSessionId || geminiAccount.profile) throw new Error('Gemini session model unavailable');
    const changed = await switchModelIfRequested(requested);
    if (!isCurrentRequestedModel(requested)) throw new Error('Gemini did not confirm the selected model');
    currentModel = model;
    currentModelIntent = intent ?? model ?? 'default';
    const modelIntent = currentModelIntent;
    session.updateMetadata(meta => ({ ...meta, currentModelCode: requested, modelIntent }));
    return changed;
  };
  if (opts.agentName === 'gemini') {
    session.rpcHandlerManager.registerHandler(RUN_INTENT_RPC, async (request: unknown) => {
      const { model, modelIntent } = RunIntentRequestSchema.parse(request);
      if (thinking || geminiSwitch || model === undefined || !readModelIntent(modelIntent)) throw new Error('Gemini model switch unavailable');
      geminiSwitch = applyGeminiModel(model, modelIntent);
      try {
        await geminiSwitch;
        return { ok: true, modelIntent, effortIntent: null };
      } finally { geminiSwitch = null; }
    });
  }

  session.rpcHandlerManager.registerHandler('abort', handleAbort);
  // The web picker calls this (instead of message meta) while the session is
  // working, because pi is presented with the Claude flavor. Only the
  // file-backed path can honour it; agents with an ACP selector switch via
  // message meta and never receive this RPC. Rejecting surfaces as an `{error}`
  // ack the web shows (rule 17) rather than a silently unapplied mode.
  session.rpcHandlerManager.registerHandler<{ mode?: unknown }, { mode: AcpPermissionMode | AgyPermissionMode }>(
    'set-permission-mode',
    async (request) => {
      if (opts.agentName === 'agy') {
        const mode = typeof request?.mode === 'string' ? normalizeAgyPermissionMode(request.mode) : null;
        if (!mode) {
          throw new Error('Invalid permission mode');
        }
        await applyAgyPermissionMode(mode);
        return { mode };
      }
      if (!fileBackedModeActive) {
        throw new Error(`${opts.agentName} does not support live permission mode changes`);
      }
      const mode = typeof request?.mode === 'string' ? normalizeAcpPermissionMode(request.mode) : null;
      if (!mode) {
        throw new Error('Invalid permission mode');
      }
      if (!publishFileBackedPermissionMode(mode)) {
        throw new Error('Failed to write session mode file');
      }
      return { mode };
    },
  );
  const disposeTermination = registerKillSessionHandler(session.rpcHandlerManager, async () => {
    beginExit('archive', 'aborted');
    await handleAbort();
  }, session, {
    processSignals: true,
    onSignal: async () => {
      beginExit('offline', 'restarted');
      await handleAbort();
    },
  });
  // B-864: the server handed the session to a newer wrapper process.
  session.on('superseded', () => {
    beginExit('superseded', 'restarted');
    void handleAbort();
  });

  // B-629: a fresh agent process after the previous one died. The session (and its
  // transcript on the server) is kept; the agent itself starts without memory, and the
  // session says so — pi-acp has no resume for us yet (follow-up).
  // What a freshly started agent session needs before its first prompt: the saved or
  // web-chosen model, the attachment kinds it accepts, the file-backed permission mode.
  // Snapshot native config before Very Happy applies a default. Explicit
  // "follow machine" / "auto" resets are different from omitted message fields.
  let nativeModel: string | undefined;
  const nativeEfforts = new Map<string, string>();
  const currentModelCode = () => modelSelector?.currentCode ?? legacyModels?.currentModelId;
  const rememberNativeEffort = () => {
    const key = currentModelCode();
    const code = thoughtSelector?.currentCode;
    if (key && code !== undefined && !nativeEfforts.has(key)) nativeEfforts.set(key, code);
  };
  const afterSessionStarted = async (requestedModel: string | null | undefined, startupOpts?: { preserveLoadedConfig?: boolean }) => {
    const preserveLoadedConfig = startupOpts?.preserveLoadedConfig === true;
    if (paired) {
      nativeModel ??= currentModelCode() ?? undefined;
      rememberNativeEffort();
    }
    if (opts.agentName === 'gemini') geminiInitialModel ??= modelSelector?.currentCode ?? legacyModels?.currentModelId ?? null;
    if (opts.agentName === 'dsh') {
      const target = dshStartupModel({
        requested: requestedModel, bound: dshAccount.boundModel, account: dshOverlay?.model,
        restored: preserveLoadedConfig && (!dshOverlay || sameDshAccount), current: currentModelCode(),
        available: (modelSelector?.options ?? []).map(option => option.code),
      });
      if (target && (currentModelCode() || dshOverlay)) {
        await switchModelIfRequested(target);
        if (!isCurrentRequestedModel(target)) throw new Error('DeepSeek Harness did not confirm the requested model. Check the account model list.');
      }
      const id = currentModelCode();
      const model = id && dshApiModelId(id);
      if (dshOverlay && !model) throw new Error('DeepSeek Harness did not confirm the selected API account. Update dsh and restart the session.');
      if (dshAccount.profile && model && !dshAccount.unavailable) {
        const profile = { ...dshAccount.profile, model };
        session.updateMetadata(current => ({ ...current, agentProfile: profile, configuredModel: model }));
      }
      if (!preserveLoadedConfig && target) nativeModel = currentModelCode();
    } else if (opts.agentName === 'agy') {
      const targetModel = resolveAgyStartupModel({
        requestedModel,
        accountDefaultModel: geminiAccount.defaultModel,
        availableModelCodes: (modelSelector?.options ?? []).map((option) => option.code),
        preserveLoadedConfig,
      });
      if (targetModel) {
        await switchModelIfRequested(targetModel);
        if (requestedModel && requestedModel !== 'default' && requestedModel !== 'latest' && !isCurrentRequestedModel(requestedModel)) {
          session.sendSessionEvent({ type: 'message', message: 'The saved model is unavailable for this agent; using its current model.' });
        }
      }
      rememberNativeEffort();
      const startupSplitEffort = targetModel ? resolveAgyModelSplit(targetModel)?.thought : undefined;
      const targetEffort = resolveAgyStartupEffort({
        currentEffort: requestedModel === 'default' ? null : (currentEffort ?? startupSplitEffort),
        availableThoughtCodes: (thoughtSelector?.options ?? []).map((option) => option.code),
        preserveLoadedConfig,
      });
      if (targetEffort) {
        await switchEffortIfRequested(targetEffort, true).catch((err) => {
          logger.debug(`[agy] Startup thought level switch skipped:`, err);
        });
      }
    } else if (opts.agentName === 'pi' && (!requestedModel || requestedModel === 'latest' || requestedModel === 'default')) {
      const confirmed = backend instanceof PiRpcBackend && backend.confirmedModel;
      if (confirmed && !preserveLoadedConfig && !opts.resumeAgentSessionId && requestedModel !== 'default' && !piHasModelPin(process.cwd())) {
        const target = newerPiModel(confirmed, (modelSelector?.options ?? []).map(option => option.code));
        if (target) await switchModelIfRequested(target);
      }
    } else if (requestedModel && !(paired && requestedModel === 'default')) {
      await switchModelIfRequested(requestedModel);
      const applied = isCurrentRequestedModel(requestedModel);
      if (!applied) session.sendSessionEvent({ type: 'message', message: 'The saved model is unavailable for this agent; using its current model.' });
    }
    session.updateMetadata((current) => ({
      ...current,
      attachmentKinds: acpAttachmentKinds(opts.agentName, backend.supportsImageAttachments),
      ...(paired && 'runtime' in backend && backend.runtime ? { agentRuntime: {
        ...backend.runtime, baselineModel: nativeModel, baselineEffort: nativeEfforts.get(nativeModel ?? ''),
      } } : {}),
    }));
    if (opts.agentName === 'agy') {
      const requested = agyModeConfirmed ? agyPermissionMode : requestedAgyMode;
      agyModeConfirmed = false;
      try {
        await applyAgyPermissionMode(requested);
      } catch (error) {
        session.sendSessionEvent({ type: 'message', message: String(error) });
        // Never silently execute a prompt under a different policy.
        currentPermissionMode = requested;
      }
    } else if (permissionModeIsFileBacked()) {
      fileBackedModeActive = true;
      publishFileBackedPermissionMode(fileBackedPermissionMode ?? initialPermissionMode);
    }
  };

  // B-633: the agent's own session id, kept in metadata (`piSessionId`) so the
  // next wrapper (daemon resume) or the next agent process can reopen it.
  let agentSessionId: string | null = opts.resumeAgentSessionId ?? null;
  sessionManager.resetUsage(!agentSessionId);
  const rememberAgentSession = (id: string | undefined) => {
    if (!id) return;
    if (opts.agentName === 'pi') {
      agentSessionId = id;
      session.updateMetadata((current) => current.piSessionId === id ? current : { ...current, piSessionId: id });
    } else if (opts.agentName === 'dsh') {
      // B-952: dsh reopens it with `session/resume` (no history replay; the transcript here is kept).
      agentSessionId = id;
      session.updateMetadata((current) => current.dshSessionId === id ? current : { ...current, dshSessionId: id });
    } else if (opts.agentName === 'agy') {
      // Antigravity CLI reopens sessions via ACP `session/load` or `session/resume`.
      agentSessionId = id;
      session.updateMetadata((current) => current.agySessionId === id ? current : { ...current, agySessionId: id });
    } else if (opts.agentName === 'gemini') {
      // Gemini CLI (`gemini --acp`) reopens sessions via ACP `session/load`.
      agentSessionId = id;
      session.updateMetadata((current) => current.geminiSessionId === id ? current : { ...current, geminiSessionId: id });
    }
  };

  const restartBackend = async () => {
    sessionManager.resetUsage(false);
    const gone = backendGone;
    backend.offMessage?.(onBackendMessage);
    // No session until the new agent has one: a failed restart must not leave the old id
    // behind to be prompted (every later turn would fail with "Session not started").
    acpSessionId = null;
    try { await backend.dispose(); } catch (error) { logger.debug(`[${opts.agentName}] dispose of the dead backend failed:`, error); }
    backend = createBackend();
    backend.onMessage(onBackendMessage);
    // B-633: reopen the conversation the dead agent had (pi-acp `session/load`).
    const started = await backend.startSession(undefined, agentSessionId ? { loadSessionId: agentSessionId } : {});
    if (paired && agentSessionId && (started.resumed !== 'loaded' || started.agentSessionId !== agentSessionId)) {
      throw new Error(`${opts.agentName} did not restore the requested session. Start a new conversation explicitly or retry.`);
    }
    acpSessionId = started.sessionId;
    rememberAgentSession(started.agentSessionId);
    // Only now is the death dealt with; a restart that threw above keeps `backendGone`,
    // so the next message tries again instead of prompting nothing.
    backendGone = null;
    todoDiscoverySent = false;
    projectInjector.reset();
    await afterSessionStarted(currentModel ?? opts.model, { preserveLoadedConfig: started.resumed === 'loaded' });
    logger.debug(`[${opts.agentName}] Restarted the agent after it exited: ${gone?.message ?? 'unknown'} (conversation: ${started.resumed ?? 'new'}${started.loadFailure ? `, ${started.loadFailure}` : ''})`);
    session.sendSessionEvent({ type: 'message', message: piRestartNotice(opts.agentName, 'agent-exit', started) });
  };

  let rewindHold: Promise<void> | null = null;
  if (opts.agentName === 'agy') {
    const switchAgyConversation = async (nextId: string | null): Promise<string> => {
      const nextBackend = createBackend();
      const buffered: AgentMessage[] = [];
      const capture = (msg: AgentMessage) => { buffered.push(msg); };
      nextBackend.onMessage(capture);
      let started: Awaited<ReturnType<typeof nextBackend.startSession>>;
      try {
        started = await nextBackend.startSession(undefined, nextId ? { loadSessionId: nextId } : {});
        if (nextId && (started.resumed !== 'loaded' || started.agentSessionId !== nextId)) {
          throw new Error('Antigravity did not load the rewound conversation.');
        }
        if (!started.agentSessionId) {
          throw new Error('Antigravity did not return a conversation id.');
        }
      } catch (error) {
        nextBackend.offMessage?.(capture);
        try { await nextBackend.dispose(); } catch { /* ignore */ }
        throw error;
      }

      const prevBackend = backend;
      prevBackend.offMessage?.(onBackendMessage);
      nextBackend.offMessage?.(capture);
      backend = nextBackend;
      backend.onMessage(onBackendMessage);
      for (const msg of buffered) onBackendMessage(msg);
      acpSessionId = started.sessionId;
      backendGone = null;
      rememberAgentSession(started.agentSessionId);
      if (!nextId) {
        todoDiscoverySent = false;
        projectInjector.reset();
        agySessionHasAnswered = false;
        sessionManager.resetUsage(true);
      }
      await afterSessionStarted(currentModel ?? opts.model, { preserveLoadedConfig: Boolean(nextId && started.resumed === 'loaded') });
      try { await prevBackend.dispose(); } catch (error) {
        logger.debug('[agy] dispose of previous backend after rewind failed:', error);
      }
      return started.agentSessionId;
    };

    session.rpcHandlerManager.registerHandler('conversation-rewind', createAgyConversationRewind({
      agentSessionId: () => agentSessionId,
      isInherited: () => Boolean(session.getMetadata()?.parentSessionId),
      isBusy: () => thinking || promptInFlight,
      stopTurn: () => handleAbort(),
      waitIdle: async (ms) => {
        const deadline = Date.now() + ms;
        while (thinking || promptInFlight) {
          if (Date.now() >= deadline) return false;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        return true;
      },
      readLog: () => session.readLogTail(500),
      prepareRewind: (prompts) => {
        const currentId = agentSessionId;
        if (!currentId) throw new Error('Antigravity conversation is not ready yet.');
        return rewindAgyBefore(currentId, process.cwd(), prompts, {
          command: opts.command,
          args: opts.args,
          env: { ...process.env, ...geminiAccount.childEnv },
        });
      },
      switchConversation: switchAgyConversation,
      record: (record) => persistAgyRewindRecord(session, record),
      ensureAttachments: (refs) => ensureRewindAttachments({
        happyHomeDir: configuration.happyHomeDir,
        sessionId: session.sessionId,
        download: (ref) => session.downloadAndDecryptAttachment(ref),
        stage: (items) => stageClaudeAttachments(items, {
          happyHomeDir: configuration.happyHomeDir,
          sessionId: session.sessionId,
        }),
      }, refs),
      holdPrompts: () => {
        let release!: () => void;
        const held = new Promise<void>((resolve) => { release = resolve; });
        rewindHold = held;
        return () => {
          if (rewindHold === held) rewindHold = null;
          release();
        };
      },
    }));
  }

  try {
    const resumeId = opts.resumeAgentSessionId;
    const started = await backend.startSession(undefined, resumeId ? { loadSessionId: resumeId } : {});
    if (paired && agentSessionId && (started.resumed !== 'loaded' || started.agentSessionId !== agentSessionId)) {
      throw new Error(`${opts.agentName} did not restore the requested session. Start a new conversation explicitly or retry.`);
    }
    acpSessionId = started.sessionId;
    rememberAgentSession(started.agentSessionId);
    backendStarted = true;
    await afterSessionStarted(opts.model ?? geminiAccount.defaultModel, { preserveLoadedConfig: Boolean(resumeId && started.resumed === 'loaded') });
    if (managed) {
      const account = opts.agentName === 'dsh' ? dshAccount : geminiAccount;
      if (!mainAgent || account.unavailable || (opts.agentName === 'agy' && !agyModeConfirmed)) throw new Error('ACP main agent not ready');
      const { reportMainReady } = await import('@/assistant/ready');
      await reportMainReady(response, metadata, account.profile);
    }
    if (forkAgySessionId && !reconnect && resumeId === forkAgySessionId && started.resumed === 'loaded') {
      if (started.agentSessionId !== forkAgySessionId) throw new Error('Unexpected Antigravity fork id');
      await registerOrdinarySession();
      await publishForkBackfillWhenCommitted(session, { count: 0 });
    }
    // B-952: say once, in the session, what dsh does differently (never on a reconnect or resume).
    if (opts.agentName === 'dsh' && !reconnect && !resumeId) {
      session.sendSessionEvent({ type: 'message', message: DSH_SESSION_NOTICE });
    }
    if (resumeId) {
      logger.debug(`[${opts.agentName}] Resume of agent session ${resumeId}: ${started.resumed ?? 'new'}${started.loadFailure ? ` (${started.loadFailure})` : ''}`);
      if (started.resumed !== 'loaded') session.sendSessionEvent({ type: 'message', message: piRestartNotice(opts.agentName, 'resume', started) });
    }
    // B-852 / B-1079: auto-restart check-ins (spec 2026-10-auto-restart-stale-wrappers).
    // ACP runners never hibernate (non-claude/codex flavors are refused by hibernation rules),
    // so the probe only reports quiescence and never commits.
    if (acpSupportsAutoRestart(opts.agentName, opts.startedBy)) {
      const acpFlavor = resolveSessionFlavor(opts.agentName);
      let noAutoUpdateOrArchiveLatch = false;
      const acpIdleSnapshot = (): WrapperIdleSnapshot => {
        const meta = session.getMetadata();
        return {
          flavor: acpFlavor,
          resumable: acpHasResumeId(opts.agentName, meta),
          uiSession: true,
          ...(isAssistantVariant ? { variant: 'assistant' } : {}),
          ...(process.env.HAPPY_SPAWNED_BY ? { spawnedBy: process.env.HAPPY_SPAWNED_BY } : {}),
          ...(meta?.tags ? { tags: meta.tags } : {}),
          keepAwake: false,
          noAutoUpdateOrArchive: (noAutoUpdateOrArchiveLatch = latchNoAutoUpdateOrArchive(meta?.noAutoUpdateOrArchive, noAutoUpdateOrArchiveLatch)),
          ...(typeof meta?.noAutoUpdateOrArchive === 'boolean' ? { noAutoUpdateOrArchiveSetting: meta.noAutoUpdateOrArchive } : {}),
          thinking,
          queuedInputs: messageQueue.size() + (session.promptQueueHasPending() ? 1 : 0),
          waitingForInput: messageQueue.isWaiting(),
          pendingRequests: Object.keys(session.getAgentState()?.requests ?? {}).length,
          backgroundTasks: 0,
          lastActivityAt: session.lastActivityAt,
          ...(shouldExit ? { exiting: true } : {}),
        };
      };
      piProbe = new HibernationProbe({
        checkMs: resolveCheckMs(),
        snapshot: acpIdleSnapshot,
        ask: (report) => checkDaemonHibernation({ sessionId: session.sessionId, pid: process.pid, report }),
        commit: async () => false,
        onNoAutoUpdateOrArchiveLatched: () => {
          if (session.getMetadata()?.noAutoUpdateOrArchive === undefined) session.updateMetadata((m) => (m.noAutoUpdateOrArchive === undefined ? { ...m, noAutoUpdateOrArchive: true } : m));
        },
      });
      piProbe.start();
    }
    const autoUpdated = takeAutoRestartedEvent(process.env, { cliVersion: packageJson.version });
    if (autoUpdated) session.sendSessionEvent(autoUpdated);
    if (verbose) {
      if (!sawSlashCommands) {
        logAcp('muted', `Outgoing slash commands from ${opts.agentName}: not reported yet`);
      }
      if (!sawModes) {
        logAcp('muted', `Outgoing modes from ${opts.agentName}: not reported yet`);
      }
      if (!sawModels) {
        logAcp('muted', `Outgoing models from ${opts.agentName}: not reported yet`);
      }
    }

    while (!shouldExit) {
      if (rewindHold) await rewindHold;
      const waitSignal = abortController.signal;
      const batch = await messageQueue.waitForMessagesAndGetAsString(waitSignal);
      if (!batch) {
        if (shouldExit) {
          break;
        }
        if (waitSignal.aborted) {
          continue;
        }
        break;
      }
      if (rewindHold) await rewindHold;
      heldInput.hold(batch.sourceIds);

      // Pi extensions can enqueue their own follow-up while the wrapper is
      // waiting for input. Keep an ordinary queued prompt local until Pi has
      // really gone idle instead of racing its RPC `prompt` command.
      while (!shouldExit && backend instanceof PiRpcBackend && backend.isProcessing()) {
        await backend.waitUntilIdle(abortController.signal);
      }
      if (shouldExit) break;

      logAcp('incoming', `Incoming prompt: ${formatUnknownForConsole(batch.message, ACP_EVENT_PREVIEW_CHARS)}`);
      // A synthetic turn still open (agent output that came by itself) ends before ours.
      endOutOfTurn('prompt');
      sendEnvelopes(sessionManager.startTurn());
      promptGeneration++;
      turnCancelled = false;
      setThinking(true);
      try {
        if (backendGone) {
          await restartBackend();
        }
        if (!acpSessionId) {
          throw new Error('ACP session is not started');
        }
        if (batch.mode.acpMode !== undefined) {
          const code = batch.mode.acpMode;
          if (!advertisesAcpMode(code)) throw new Error('This session no longer offers the selected ACP mode');
          await switchPermissionModeIfRequested(code);
          currentPermissionMode = code;
        } else if (typeof batch.mode.permissionMode === 'string' && batch.mode.permissionMode.length > 0) {
          await switchPermissionModeIfRequested(batch.mode.permissionMode);
        }
        if (opts.agentName === 'agy' && !agyModeConfirmed) throw new Error('Antigravity permissions have not been confirmed');
        if (geminiSwitch) await geminiSwitch;
        const modelChanged = opts.agentName === 'gemini' && !geminiAccount.profile && batch.mode.model !== undefined
          ? await applyGeminiModel(batch.mode.model, batch.mode.modelIntent)
          : typeof batch.mode.model === 'string' && batch.mode.model.length > 0 && !(opts.agentName === 'gemini' && geminiAccount.profile)
            ? await switchModelIfRequested(batch.mode.model) : false;
        let resetModel = false;
        if (paired && batch.mode.model === null && batch.mode.modelIntent !== 'latest') {
          const initial = geminiAccount.defaultModel ?? nativeModel;
          if (initial) {
            resetModel = await switchModelIfRequested(initial);
            if (!isCurrentRequestedModel(initial)) throw new Error('The agent did not restore its initial model');
          }
        }
        if (batch.mode.model && (paired || (batch.mode.modelIntent && supportsAcpMode && opts.agentName !== 'gemini'))
            && !isCurrentRequestedModel(batch.mode.model)) throw new Error('The agent did not confirm the selected model');
        if (paired) rememberNativeEffort();
        const impliedAgyEffort = typeof batch.mode.model === 'string' && batch.mode.model.length > 0
          ? resolveAgyModelSplit(batch.mode.model)?.thought
          : undefined;
        const effort = typeof batch.mode.effort === 'string'
          ? batch.mode.effort
          : impliedAgyEffort
            ?? (paired && batch.mode.effort === null ? nativeEfforts.get(currentModelCode() ?? '') : batch.mode.effort);
        if (typeof effort === 'string') {
          await switchEffortIfRequested(effort, modelChanged || resetModel);
        }
        // B-727: a slash command (`/compact`, `/name x`…) is executed by the ACP agent only when the
        // prompt still starts with it — a project prefix or the todo note turned pi's /compact into
        // a chat message the model answered with a summary, and nothing was compacted.
        const { prompt, slashCommand } = await buildAcpPrompt(batch.message, {
          todoNoteSent: todoDiscoverySent || isOrgPersonalPromptSuppressed(), todoNote: VERY_HAPPY_DISCOVERY, decorate: (m) => projectInjector.decorate(m),
        });
        const attachments = uniqueAttachmentsByRef(batch.attachments ?? []);
        const staged = attachments.length ? await stageClaudeAttachments(attachments, {
          happyHomeDir: configuration.happyHomeDir, sessionId: session.sessionId,
        }) : [];
        const hydratedAttachments = attachments.length ? await hydrateReusedImageAttachments(attachments, staged) : [];
        if (shouldExit) {
          // B-854: killed during pre-flight; beginExit tombstoned the prompt — never send it now.
          sendEnvelopes(sessionManager.endTurn('cancelled'));
          streamRelay.endTurn();
          setThinking(false);
          break;
        }
        if (paired && turnCancelled) {
          heldInput.drop('aborted');
          sendEnvelopes(sessionManager.endTurn('cancelled'));
          streamRelay.endTurn();
          setThinking(false);
          session.sendSessionEvent({ type: 'ready' });
          continue;
        }
        heldInput.delivered();
        // B-629: the turn is over when the prompt is answered (ACP sends every update
        // before its response); no idle heuristic, no deadline (Orca: none either).
        promptInFlight = true;
        promptSawActivity = false;
        let outcome: Awaited<ReturnType<typeof backend.sendPrompt>>;
        try {
          const fullPrompt = appendStagedAttachmentsToPrompt(prompt, staged);
          const retryBackoffs = opts.agyRetryBackoffMs ?? AGY_TRANSIENT_404_BACKOFF_MS;
          let agyRetryAttempt = 0;
          let turnHadActivity = false;
          let nextPrompt = fullPrompt;
          let nextAttachments = hydratedAttachments;
          while (true) {
            const compactMatch = backend instanceof PiRpcBackend && slashCommand
              ? /^\/compact(?:\s+([\s\S]+))?$/.exec(prompt.trim())
              : null;
            if (compactMatch && backend instanceof PiRpcBackend) {
              await backend.compact(compactMatch[1]?.trim() || undefined);
              outcome = { stopReason: 'end_turn' };
            } else {
              outcome = await backend.sendPrompt(acpSessionId, nextPrompt, nextAttachments);
            }
            const outcomeHadActivity = Boolean(
              promptSawActivity
              || (outcome && typeof outcome === 'object' && 'hadActivity' in outcome && outcome.hadActivity === true),
            );
            if (outcomeHadActivity) {
              turnHadActivity = true;
              if (opts.agentName === 'agy') agySessionHasAnswered = true;
            }
            const isTransientAgy404 = opts.agentName === 'agy'
              && outcome && typeof outcome === 'object'
              && outcome.stopReason === 'error'
              && 'transientNotFound' in outcome && outcome.transientNotFound === true;
            if (!isTransientAgy404) break;
            const canRetry = shouldRetryAgyTransientNotFound({
              attempt: agyRetryAttempt,
              maxRetries: AGY_TRANSIENT_404_MAX_RETRIES,
              cancelled: turnCancelled,
              exiting: shouldExit,
              backendGone: backendGone !== null,
              hasCustomApiAccount: Boolean(geminiAccount.profile),
              sessionHasAnswered: agySessionHasAnswered,
              turnHadActivity,
              modelAdvertised: isAgyCurrentModelAdvertised(),
            });
            if (!canRetry) break;
            const backoffMs = retryBackoffs[agyRetryAttempt] ?? retryBackoffs[retryBackoffs.length - 1] ?? 0;
            agyRetryAttempt += 1;
            const retryNotice = `agy hit a transient upstream 404 (attempt ${agyRetryAttempt}/${AGY_TRANSIENT_404_MAX_RETRIES}); resuming automatically...`;
            logger.debug(`[agy] ${retryNotice}`);
            session.sendSessionEvent({ type: 'message', message: retryNotice });
            const sleepAbort = new AbortController();
            retrySleepAbort = sleepAbort;
            let waited = false;
            try {
              waited = await waitForRetryBackoff(backoffMs, sleepAbort.signal);
            } finally {
              if (retrySleepAbort === sleepAbort) retrySleepAbort = null;
            }
            if (!waited || turnCancelled || shouldExit || backendGone) {
              outcome = { stopReason: 'cancelled' };
              break;
            }
            nextPrompt = agyTransientNotFoundRetryPrompt({
              originalPrompt: fullPrompt,
              slashCommand,
              turnHadActivity,
            });
            nextAttachments = slashCommand && !turnHadActivity ? hydratedAttachments : [];
          }
        } finally {
          promptInFlight = false;
          steerCancelInFlight = false;
        }
        if (!slashCommand) todoDiscoverySent = true;
        const stopReason = outcome && typeof outcome === 'object' ? outcome.stopReason : undefined;
        if (stopReason === 'error') {
          // B-629 / B-1060 / B-1066: surface the provider/agent error message when reported, falling back to a clear generic reason.
          const rawError = outcome && typeof outcome === 'object' && 'error' in outcome ? outcome.error : undefined;
          const detail = typeof rawError === 'string' && rawError.trim()
            ? rawError.trim()
            : 'the turn ended with an error reported by the agent';
          throw new Error(detail);
        }
        const cancelled = stopReason === 'cancelled' || (turnCancelled && (!paired || !stopReason));
        if (!cancelled && opts.agentName === 'agy') agySessionHasAnswered = true;
        sendEnvelopes(sessionManager.endTurn(cancelled ? 'cancelled' : 'completed'));
        if (!cancelled && stopReason && stopReason !== 'end_turn') {
          // `max_tokens` / `refusal`: the agent stopped short and said why.
          session.sendSessionEvent({ type: 'message', message: `${opts.agentName} stopped the turn: ${stopReason}` });
        }
        // Sweep AFTER the turn's envelopes are queued: `turn-end` starts the
        // web's 1.5s countdown for unclaimed drafts.
        streamRelay.endTurn();
        // Release the lease only after the turn's last envelopes are queued, so
        // the web folds a turn that already holds its final answer.
        setThinking(false);
        session.sendSessionEvent({ type: 'ready' });
        if (verbose) {
          logAcp('muted', `Outgoing prompt completion from ${opts.agentName}`);
        }
      } catch (error) {
        // B-629: a failed turn is this turn's failure, not the session's (Orca: a rejected
        // send). Say what the agent said; keep the session; the next message runs anew.
        const failure = describeAcpTurnFailure(opts.agentName, error);
        // B-952: a missing / rejected DeepSeek key gets the fix, not only dsh's words.
        // B-960: and only the fix — one line (the failed turn-end's reason), not
        // dsh's words + the fix + dsh's words again; the raw error goes to the log.
        const hint = opts.agentName === 'dsh'
          ? dshFailureHint(failure.message, dshHintContext(configuration.happyHomeDir, dshAccount))
          : opts.agentName === 'agy'
            ? agyFailureHint(failure.message, !!geminiAccount.profile)
            : null;
        if (!hint) session.sendSessionEvent({ type: 'message', message: failure.message });
        // B-854: failed before the prompt reached the agent (restart, mode / model
        // switch, prompt building): 「未执行」 with put-back under the error line.
        heldInput.drop('failed');
        sendEnvelopes(sessionManager.endTurn('failed', hint ?? failure.error));
        streamRelay.endTurn();
        setThinking(false);
        session.sendSessionEvent({ type: 'ready' });
        logAcp('error', `Prompt error from ${opts.agentName}: ${error instanceof Error ? error.message : String(error)}`);
        if (failure.exited && error instanceof Error) {
          backendGone = error;
        }
      }
    }
  } finally {
    disposeTermination?.();
    piProbe?.stop();
    // A turn cut short by kill/backend death never reached setThinking(false)
    // above; release the lease before the interval stops re-sending it.
    setThinking(false);
    clearInterval(keepAliveInterval);
    // A turn cut short (kill, backend death) never reached endTurn above;
    // sweep so the web does not keep a half-answer on screen for 5 minutes.
    // Idempotent: a normally ended turn makes this a no-op.
    streamRelay.endTurn();
    streamRelay.dispose();
    reconnectionHandle?.cancel();

    try {
      permissionHandler.reset();
    } catch (error) {
      logger.debug(`[${opts.agentName}] Failed to reset permission handler:`, error);
    }

    backend.offMessage?.(onBackendMessage);
    try {
      await backend.dispose();
    } finally {
      dshOverlay?.close();
      await agentTagging.close().catch(() => undefined);
    }

    if (fileBackedPermissionMode) {
      try {
        removeSessionModeFile(session.sessionId);
      } catch (error) {
        logger.debug(`[${opts.agentName}] Failed to remove session mode file:`, error);
      }
    }

    try {
      happyServer.stop();
    } catch (error) {
      logger.debug(`[${opts.agentName}] Failed to stop Happy MCP server:`, error);
    }

    try {
      session.closePromptQueueDrain(); // B-509: no more pops into a process that is leaving
      // B-854: whatever is left (an unexpected end of the runner) is reported, not dropped.
      heldInput.drop(exit?.reason ?? 'failed');
      messageQueue.discardAll(exit?.reason ?? 'failed');
      const intent = acpExitIntent(exit);
      // An unexpected end of the runner (no beginExit) goes offline too: stamp it the same way.
      if (intent === 'offline' && !exit && !exitCursor) {
        session.freezeInbound();
        exitCursor = exitCursorStamp(session.messageCursor, Date.now());
      }
      if (intent === 'archive') {
        session.updateMetadata((currentMetadata) => ({
          ...currentMetadata,
          lifecycleState: 'archived',
          lifecycleStateSince: Date.now(),
          archivedBy: 'cli',
          archiveReason: 'Session ended',
        }));
      }
      // B-970b / B-679: the offline-exit stamp lands before the session goes offline.
      if (intent === 'offline' && exitCursor) {
        const stamp = exitCursor;
        const landed = await session.updateMetadataAndWait((current) => ({ ...current, exitCursor: stamp }), OFFLINE_EXIT_STAMP_TIMEOUT_MS);
        if (!landed) logger.debug(`[${opts.agentName}] offline exit cursor not confirmed before going offline`);
      }
      // B-864: a superseded runner writes nothing — the session is the successor's.
      if (intent !== 'superseded') {
        session.sendSessionDeath();
        await session.flush();
      }
      if (intent === 'offline') {
        // AGENTS 7: an infrastructure exit only goes offline, it never archives.
        try { await api.deactivateSession(session.sessionId); } catch (error) { logger.debug(`[${opts.agentName}] deactivate on exit failed:`, error); }
      }
      await session.close();
    } catch (error) {
      logger.debug(`[${opts.agentName}] Session close failed:`, error);
    }
  }
}
