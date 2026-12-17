import { runtimeExecutable } from '@/utils/runtimeExecutable';
import { acpImageBlocks } from './promptAttachments';
import type { PendingAttachment } from '@/utils/MessageQueue2';
/**
 * AcpBackend - Agent Client Protocol backend using official SDK
 *
 * This module provides a universal backend implementation using the official
 * @agentclientprotocol/sdk. Agent-specific behavior (timeouts, filtering,
 * error handling) is delegated to TransportHandler implementations.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { Readable, Writable } from 'node:stream';
import {
  ClientSideConnection,
  ndJsonStream,
  type Client,
  type Agent,
  type SessionNotification,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type InitializeRequest,
  type NewSessionRequest,
  type NewSessionResponse,
  type LoadSessionRequest,
  type PromptRequest,
  type ContentBlock,
} from '@agentclientprotocol/sdk';
import { randomUUID } from 'node:crypto';
import type {
  AgentBackend,
  AgentMessage,
  AgentMessageHandler,
  SessionId,
  StartSessionResult,
  StartSessionOptions,
  McpServerConfig,
} from '../core';
import { logger } from '@/ui/logger';
import { delay } from '@/utils/time';
import { contentLogMetadata, errorLogMetadata } from '@/utils/contentLogMetadata';
import { appendStderrRing, killProcessTree, readableStderrTail, stopProcessGracefully } from '@/utils/processTree';
import { agentExitError, isAgentExitError, type AgentExitError } from './acpAgentExit';
import {
  AGY_AUTH_METHOD_API_KEY,
  GEMINI_API_KEY_ENV,
  classifyAgyStreamedError,
  clearStaleAgyApiKeyAuthCache,
  resolveAgyAuthStateCachePath,
  snapshotAgyAuthStateCacheForApiKey,
  type AgyStreamedError,
} from './agyRunner';
import packageJson from '../../../package.json';

export { isAgentExitError, type AgentExitError };

/** B-629: what `sendPrompt` resolves with once the agent ended the turn (ACP `PromptResponse`). */
export type AcpPromptOutcome = {
  stopReason?: string;
  /** B-1066: surfaced when `agy acp` streams a terminal `⚠ ...` error chunk instead of a JSON-RPC error. */
  error?: string;
  /** B-1066: true only for bare transient `NOT_FOUND (code 404): Requested entity was not found.` */
  transientNotFound?: boolean;
  /** B-1066: true when this prompt attempt produced model output, thinking, or tool activity. */
  hadActivity?: boolean;
};

/**
 * Retry configuration for ACP operations
 */
/** B-633: `session/load` replays the whole conversation before it answers — longer than a new session. */
const LOAD_SESSION_TIMEOUT_MS = 60_000;

/**
 * B-952: how an agent can reopen an earlier session. `load` (`session/load`,
 * pi-acp) replays the conversation as updates; `resume` (`session/resume`,
 * ACP unstable — DeepSeek Harness) restores the agent's context without
 * replaying anything. `load` wins when both are advertised.
 */
export function pickSessionReopenMethod(agentCapabilities: unknown): 'load' | 'resume' | null {
  if (!agentCapabilities || typeof agentCapabilities !== 'object') return null;
  const caps = agentCapabilities as { loadSession?: unknown; sessionCapabilities?: { resume?: unknown } | null };
  if (caps.loadSession === true) return 'load';
  const resume = caps.sessionCapabilities?.resume;
  if (resume !== undefined && resume !== null && resume !== false) return 'resume';
  return null;
}

/** B-633: session updates that carry conversation content (what a `session/load` replays). */
export function isReplayedConversationUpdate(updateType: string | undefined): boolean {
  return updateType === 'user_message_chunk'
    || updateType === 'agent_message_chunk'
    || updateType === 'agent_thought_chunk'
    || updateType === 'tool_call'
    || updateType === 'tool_call_update'
    || updateType === 'plan';
}

const RETRY_CONFIG = {
  /** Maximum number of retry attempts for init/newSession */
  maxAttempts: 3,
  /** Base delay between retries in ms */
  baseDelayMs: 1000,
  /** Maximum delay between retries in ms */
  maxDelayMs: 5000,
} as const;
const ACP_MUTED_COLOR = '\u001b[90m';
const ACP_COLOR_RESET = '\u001b[0m';

function formatAcpTime(date: Date = new Date()): string {
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
}

function logAcpBackendMuted(message: string): void {
  const line = `[${formatAcpTime()}] ${message}`;
  const forceColor = process.env.FORCE_COLOR;
  if (forceColor === '0') {
    console.log(line);
    return;
  }
  const useColor = forceColor !== undefined || process.stdout.isTTY === true || process.stderr.isTTY === true;
  if (useColor) {
    console.log(`${ACP_MUTED_COLOR}${line}${ACP_COLOR_RESET}`);
    return;
  }
  console.log(line);
}

function summarizeSessionMetadataPayload(payload: unknown): string {
  if (!payload || typeof payload !== 'object') {
    return 'invalid payload';
  }
  const asRecord = payload as Record<string, unknown>;
  const configOptions = Array.isArray(asRecord.configOptions) ? asRecord.configOptions.length : 0;
  const modes = asRecord.modes && typeof asRecord.modes === 'object'
    ? (Array.isArray((asRecord.modes as { availableModes?: unknown }).availableModes)
        ? ((asRecord.modes as { availableModes: unknown[] }).availableModes.length)
        : 0)
    : 0;
  const models = asRecord.models && typeof asRecord.models === 'object'
    ? (Array.isArray((asRecord.models as { availableModels?: unknown }).availableModels)
        ? ((asRecord.models as { availableModels: unknown[] }).availableModels.length)
        : 0)
    : 0;
  return `configOptions=${configOptions} modes=${modes} models=${models}`;
}
import {
  type TransportHandler,
  type StderrContext,
  type ToolNameContext,
  DefaultTransport,
} from '../transport';
import {
  type SessionUpdate,
  type HandlerContext,
  DEFAULT_IDLE_TIMEOUT_MS,
  DEFAULT_TOOL_CALL_TIMEOUT_MS,
  handleAgentMessageChunk,
  handleAgentThoughtChunk,
  handleToolCallUpdate,
  handleToolCall,
  handleLegacyMessageChunk,
  handlePlanUpdate,
  handleThinkingUpdate,
} from './sessionUpdateHandlers';
import { recordAcpToolCallFact, resolveAcpPermissionRequest, type AcpToolCallFact } from './acpToolArgs';
import { agentChildEnv } from '@/utils/agentBinResolver';
import { piDialogOutcome, piSelectQuestionInput, readPiExtensionDialog } from './piExtensionDialogs';

/**
 * Extended RequestPermissionRequest with additional fields that may be present
 */
type ExtendedRequestPermissionRequest = RequestPermissionRequest & {
  toolCall?: {
    id?: string;
    toolCallId?: string;
    title?: string;
    kind?: string;
    toolName?: string;
    input?: Record<string, unknown>;
    arguments?: Record<string, unknown>;
    rawInput?: Record<string, unknown>;
    content?: Record<string, unknown>;
  };
  kind?: string;
  input?: Record<string, unknown>;
  arguments?: Record<string, unknown>;
  content?: Record<string, unknown>;
  options?: Array<{
    optionId?: string;
    name?: string;
    kind?: string;
  }>;
};

/**
 * Extended SessionNotification with additional fields
 */
type ExtendedSessionNotification = SessionNotification & {
  update?: {
    sessionUpdate?: string;
    toolCallId?: string;
    status?: string;
    kind?: string | unknown;
    content?: {
      text?: string;
      error?: string | { message?: string };
      [key: string]: unknown;
    } | string | unknown;
    locations?: unknown[];
    messageChunk?: {
      textDelta?: string;
    };
    plan?: unknown;
    thinking?: unknown;
    [key: string]: unknown;
  };
}

/**
 * Permission handler interface for ACP backends
 */
export interface AcpPermissionHandler {
  /**
   * Handle a tool permission request
   * @param toolCallId - The unique ID of the tool call
   * @param toolName - The name of the tool being called
   * @param input - The input parameters for the tool
   * @returns Promise resolving to permission result with decision
   */
  handleToolCall(
    toolCallId: string,
    toolName: string,
    input: unknown
  ): Promise<{ decision: 'approved' | 'approved_for_session' | 'denied' | 'abort' }>;
}

/**
 * Configuration for AcpBackend
 */
export interface AcpBackendOptions {
  /** Agent name for identification */
  agentName: string;

  /** Working directory for the agent */
  cwd: string;

  /** Command to spawn the ACP agent */
  command: string;

  /** Arguments for the agent command */
  args?: string[];

  /** Environment variables to pass to the agent */
  env?: Record<string, string>;

  /** MCP servers to make available to the agent */
  mcpServers?: Record<string, McpServerConfig>;

  /** Optional permission handler for tool approval */
  permissionHandler?: AcpPermissionHandler;

  /** Transport handler for agent-specific behavior (timeouts, filtering, etc.) */
  transportHandler?: TransportHandler;

  /** Optional callback to check if prompt has change_title instruction */
  hasChangeTitleInstruction?: (prompt: string) => boolean;

  /** Optional ACP authenticate methodId (e.g. 'gemini-api-key' for agy custom API accounts) */
  authMethodId?: string;

  /** Log raw session updates to console */
  verbose?: boolean;
}

/**
 * Convert Node.js streams to Web Streams for ACP SDK
 * 
 * NOTE: This function registers event handlers on stdout. If you also register
 * handlers directly on stdout (e.g., for logging), both will fire.
 */
function nodeToWebStreams(
  stdin: Writable, 
  stdout: Readable
): { writable: WritableStream<Uint8Array>; readable: ReadableStream<Uint8Array> } {
  // Convert Node writable to Web WritableStream
  const writable = new WritableStream<Uint8Array>({
    write(chunk) {
      return new Promise((resolve, reject) => {
        const ok = stdin.write(chunk, (err) => {
          if (err) {
            logger.debug('[AcpBackend] Error writing to stdin:', errorLogMetadata(err));
            reject(err);
          }
        });
        if (ok) {
          resolve();
        } else {
          stdin.once('drain', resolve);
        }
      });
    },
    close() {
      return new Promise((resolve) => {
        stdin.end(resolve);
      });
    },
    abort(reason) {
      stdin.destroy(reason instanceof Error ? reason : new Error(String(reason)));
    }
  });

  // Convert Node readable to Web ReadableStream
  // Filter out non-JSON debug output from gemini CLI (experiments, flags, etc.)
  const readable = new ReadableStream<Uint8Array>({
    start(controller) {
      stdout.on('data', (chunk: Buffer) => {
        controller.enqueue(new Uint8Array(chunk));
      });
      stdout.on('end', () => {
        controller.close();
      });
      stdout.on('error', (err) => {
        logger.debug('[AcpBackend] Stdout error:', errorLogMetadata(err));
        controller.error(err);
      });
    },
    cancel() {
      stdout.destroy();
    }
  });

  return { writable, readable };
}

/**
 * Determine whether an ACP startup rejection is deterministic (binary missing,
 * broken pipe, authentication required `-32000`, or invalid JSON-RPC request)
 * and must fail immediately rather than burning retry attempts.
 */
export function isNonRetryableAcpStartupError(error: unknown, startupFailure?: Error | null): boolean {
  if (startupFailure && error === startupFailure) {
    return true;
  }
  const code = (error as { code?: unknown } | null)?.code;
  return (
    code === 'ENOENT'
    || code === 'EACCES'
    || code === 'EPIPE'
    || code === -32000
    || code === -32600
    || code === -32601
    || code === -32602
  );
}

/**
 * Helper to run an async operation with retry logic.
 * B-1062: Preserves plain JSON-RPC rejection objects (`{ code, message }`) from
 * `@agentclientprotocol/sdk` instead of wrapping them in `new Error(String(error))`
 * (`Error("[object Object]")`), so `error.code` reaches `shouldRetry` and `startupMessage`.
 */
export async function withRetry<T>(
  operation: () => Promise<T>,
  options: {
    operationName: string;
    maxAttempts: number;
    baseDelayMs: number;
    maxDelayMs: number;
    shouldRetry?: (error: unknown) => boolean;
    onRetry?: (attempt: number, error: unknown) => void;
  }
): Promise<T> {
  let lastError: unknown = null;

  for (let attempt = 1; attempt <= options.maxAttempts; attempt++) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;

      const shouldRetry = options.shouldRetry ? options.shouldRetry(lastError) : true;
      if (attempt < options.maxAttempts && shouldRetry) {
        // Calculate delay with exponential backoff
        const delayMs = Math.min(
          options.baseDelayMs * Math.pow(2, attempt - 1),
          options.maxDelayMs
        );

        logger.debug(`[AcpBackend] ${options.operationName} failed (attempt ${attempt}/${options.maxAttempts}). Retrying in ${delayMs}ms...`, errorLogMetadata(lastError));
        options.onRetry?.(attempt, lastError);

        await delay(delayMs);
      } else {
        break;
      }
    }
  }

  throw lastError;
}

/**
 * ACP backend using the official @agentclientprotocol/sdk
 */
export class AcpBackend implements AgentBackend {
  runtime?: { transport: string; executable?: string; version?: string };
  private listeners: AgentMessageHandler[] = [];
  private process: ChildProcess | null = null;
  private connection: ClientSideConnection | null = null;
  private acpSessionId: string | null = null;
  /**
   * B-633: true while `session/load` runs. pi-acp replays the whole earlier
   * conversation as user/agent/tool updates before it answers; the web already
   * holds that transcript, so those updates are dropped (config, mode, model
   * and command updates still apply).
   */
  private replayingHistory = false;
  private disposed = false;
  /** Track active tool calls to prevent duplicate events */
  private activeToolCalls = new Set<string>();
  private toolCallTimeouts = new Map<string, NodeJS.Timeout>();
  /** Track tool call start times for performance monitoring */
  private toolCallStartTimes = new Map<string, number>();
  /** Pending permission requests that need response */
  private pendingPermissions = new Map<string, (response: RequestPermissionResponse) => void>();

  /** Map from permission request ID to real tool call ID for tracking */
  private permissionToToolCallMap = new Map<string, string>();

  /** Map from real tool call ID to tool name for auto-approval */
  private toolCallIdToNameMap = new Map<string, string>();

  /** Streamed bash output per tool call (pi-acp `_meta.terminal_output`) */
  private toolCallOutputs = new Map<string, string>();

  /** B-969: dsh tool_call title/kind/rawInput by toolCallId, for its id-only permission asks. */
  private dshToolCallFacts = new Map<string, AcpToolCallFact>();

  /** Track if we just sent a prompt with change_title instruction */
  private recentPromptHadChangeTitle = false;

  /** Track tool calls count since last prompt (to identify first tool call) */
  private toolCallCountSincePrompt = 0;
  /** Timeout for emitting 'idle' status after last message chunk */
  private idleTimeout: NodeJS.Timeout | null = null;

  // B-629 (approach from Orca, src/main/acp/acp-agent-connection.ts): the agent process is
  // part of the turn. Its last stderr lines are kept so its death can be explained, any exit
  // (code or signal) is announced as `stopped`, and a request in flight when it dies rejects
  // at once instead of waiting forever on a stream that will never answer.
  /** Last stderr output of the agent process, bounded. */
  private stderrRing = '';
  private static readonly STDERR_TAIL_CHARS = 2_000;
  /** Set when the current agent process exited; the backend takes no further prompt. */
  private exited: { code: number | null; signal: NodeJS.Signals | null; error: AgentExitError } | null = null;
  /** Rejects with the exit error when the current agent process exits (one per spawn). */
  private processGone: Promise<never> | null = null;
  /** Fails the request in flight (an oversized frame that was its answer, see MAX_FRAME_CHARS). */
  private inflightReject: ((error: Error) => void) | null = null;
  /** A single JSON-RPC line longer than this is dropped rather than buffered (Orca: 16 MiB). */
  private static readonly MAX_FRAME_CHARS = 16 * 1024 * 1024;
  /** How long the graceful stop gets on dispose before the process tree is killed. */
  private static readonly DISPOSE_GRACE_MS = 4_000;

  /** Transport handler for agent-specific behavior */
  private readonly transport: TransportHandler;

  constructor(private options: AcpBackendOptions) {
    this.transport = options.transportHandler ?? new DefaultTransport(options.agentName);
  }

  onMessage(handler: AgentMessageHandler): void {
    this.listeners.push(handler);
  } 

  offMessage(handler: AgentMessageHandler): void {
    const index = this.listeners.indexOf(handler);
    if (index !== -1) {
      this.listeners.splice(index, 1);
    }
  }

  /** B-629: the agent's last stderr lines, one line, for a message a person reads. */
  stderrTail(): string {
    return readableStderrTail(this.stderrRing);
  }

  /** B-629: the agent process exited; this backend cannot take another prompt. */
  get hasExited(): boolean {
    return this.exited !== null;
  }

  /** B-629: a frame that cannot be read in full. One that answers a request fails that request. */
  private onOversizedFrame(head: string, chars: number): void {
    const looksLikeResponse = /"id"\s*:\s*\d+/.test(head) && /"(result|error)"\s*:/.test(head);
    logger.debug(`[AcpBackend] Dropped an oversized ${this.transport.agentName} frame (${Math.round(chars / 1024 / 1024)} MiB${looksLikeResponse ? ', a response' : ''})`);
    if (!looksLikeResponse) return;
    const error = new Error(`${this.transport.agentName} sent a ${Math.round(chars / 1024 / 1024)} MiB response frame that cannot be read; the turn was given up`);
    this.inflightReject?.(error);
    this.emit({ type: 'status', status: 'error', detail: error.message });
  }

  private emit(msg: AgentMessage): void {
    if (this.disposed) return;
    for (const listener of this.listeners) {
      try {
        listener(msg);
      } catch (error) {
        logger.warn('[AcpBackend] Error in message handler:', errorLogMetadata(error));
      }
    }
  }

  async startSession(initialPrompt?: string, options: StartSessionOptions = {}): Promise<StartSessionResult> {
    if (this.disposed) {
      throw new Error('Backend has been disposed');
    }

    const sessionId = randomUUID();
    this.emit({ type: 'status', status: 'starting' });
    let startupStatusErrorEmitted = false;
    const args = this.options.args || [];
    const effectiveEnv: NodeJS.ProcessEnv = { ...process.env, ...this.options.env };
    const isAgyApiKeySession = this.options.agentName === 'agy'
      && (this.options.authMethodId === AGY_AUTH_METHOD_API_KEY || Boolean(effectiveEnv[GEMINI_API_KEY_ENV]?.trim()));
    const isAgyMachineLoginSession = this.options.agentName === 'agy'
      && !isAgyApiKeySession
      && !this.options.authMethodId;
    const agyAuthCachePath = this.options.agentName === 'agy'
      ? resolveAgyAuthStateCachePath(effectiveEnv, args)
      : null;
    if (isAgyMachineLoginSession && agyAuthCachePath) {
      if (clearStaleAgyApiKeyAuthCache(agyAuthCachePath)) {
        logger.debug(`[AcpBackend] Cleared stale gemini-api-key pin from ${agyAuthCachePath} before machine-login session`);
      }
    }
    const restoreAgyAuthCache = isAgyApiKeySession && agyAuthCachePath
      ? snapshotAgyAuthStateCacheForApiKey(agyAuthCachePath)
      : null;

    try {
      logger.debug(`[AcpBackend] Starting session: ${sessionId}`);
      // Spawn the ACP agent process
      
      // On Windows, spawn via cmd.exe to handle .cmd files and PATH resolution
      // This ensures proper stdio piping without shell buffering
      if (process.platform === 'win32') {
        const fullCommand = [this.options.command, ...args].join(' ');
        this.process = spawn('cmd.exe', ['/c', fullCommand], {
          cwd: this.options.cwd,
          env: { ...process.env, ...this.options.env },
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        });
      } else {
        this.process = spawn(this.options.command, args, {
          cwd: this.options.cwd,
          // B-956: the daemon may have found the CLI outside its PATH (nvm/fnm/…).
          env: agentChildEnv({ ...process.env, ...this.options.env }),
          // Use 'pipe' for all stdio to capture output without printing to console
          // stdout and stderr will be handled by our event listeners
          stdio: ['pipe', 'pipe', 'pipe'],
        });
      }
      
      // Ensure stderr doesn't leak to console - redirect to logger only
      // This prevents gemini CLI debug output from appearing in user's console
      if (this.process.stderr) {
        // stderr is already handled by the event listener below
        // but we ensure it doesn't go to parent's stderr
      }

      if (!this.process.stdin || !this.process.stdout || !this.process.stderr) {
        throw new Error('Failed to create stdio pipes');
      }

      // B-629: one exit promise per spawn; a later generation never sees an older exit.
      const child = this.process;
      let rejectGone!: (error: Error) => void;
      const processGone = new Promise<never>((_, reject) => { rejectGone = reject; });
      processGone.catch(() => undefined);
      this.processGone = processGone;
      this.exited = null;
      this.stderrRing = '';

      let startupFailure: Error | null = null;
      let startupFailureSettled = false;
      let rejectStartupFailure: ((error: Error) => void) | null = null;
      const startupFailurePromise = new Promise<never>((_, reject) => {
        rejectStartupFailure = (error: Error) => {
          if (startupFailureSettled) {
            return;
          }
          startupFailureSettled = true;
          startupFailure = error;
          reject(error);
        };
      });
      const signalStartupFailure = (error: Error) => {
        rejectStartupFailure?.(error);
      };

      // Handle stderr output via transport handler
      this.process.stderr.on('data', (data: Buffer) => {
        const text = data.toString();
        if (!text.trim()) return;
        if (this.process === child) {
          this.stderrRing = appendStderrRing(this.stderrRing, text, AcpBackend.STDERR_TAIL_CHARS);
        }

        // Build context for transport handler
        const hasActiveInvestigation = this.transport.isInvestigationTool
          ? Array.from(this.activeToolCalls).some(id => this.transport.isInvestigationTool!(id))
          : false;

        const context: StderrContext = {
          activeToolCalls: this.activeToolCalls,
          hasActiveInvestigation,
        };

        // Log to file (not console)
        logger.debug('[AcpBackend] Agent stderr received:', {
          investigationActive: hasActiveInvestigation,
          ...contentLogMetadata(text),
        });

        // Let transport handler process stderr and optionally emit messages
        if (this.transport.handleStderr) {
          const result = this.transport.handleStderr(text, context);
          if (result.message) {
            this.emit(result.message);
          }
        }
      });

      this.process.on('error', (err) => {
        signalStartupFailure(err);
        // Log to file only, not console
        logger.debug('[AcpBackend] Process error:', errorLogMetadata(err));
        startupStatusErrorEmitted = true;
        this.emit({ type: 'status', status: 'error', detail: err.message });
      });

      this.process.on('exit', (code, signal) => {
        // B-629: any exit ends every request in flight and is announced with the agent's
        // last words — before this, exit 0 and a signal were silent and `prompt()` hung.
        const error = agentExitError(this.transport.agentName, code, signal, this.stderrTail());
        // `exit` can precede the last stdout chunk: an agent that answered the prompt and then
        // quit must settle as answered, so the rejection waits a beat (a settled race ignores it).
        setTimeout(() => rejectGone(error), 50);
        if (this.process !== child) return; // a newer generation owns this backend now
        this.exited = { code, signal, error };
        signalStartupFailure(error);
        logger.debug(`[AcpBackend] Process exited with code ${code}, signal ${signal}`);
        if (!this.disposed) {
          this.emit({ type: 'status', status: 'stopped', detail: error.message });
        }
      });

      // Create Web Streams from Node streams
      const streams = nodeToWebStreams(
        this.process.stdin,
        this.process.stdout
      );
      const writable = streams.writable;
      const readable = streams.readable;

      // Filter stdout via transport handler before ACP parsing
      // Some agents output debug info that breaks JSON-RPC parsing
      const transport = this.transport;
      const backend = this;
      const filteredReadable = new ReadableStream<Uint8Array>({
        async start(controller) {
          const reader = readable.getReader();
          const decoder = new TextDecoder();
          const encoder = new TextEncoder();
          let buffer = '';
          let filteredCount = 0;

          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) {
                // Flush any remaining buffer
                if (buffer.trim()) {
                  const filtered = transport.filterStdoutLine?.(buffer);
                  if (filtered === undefined) {
                    controller.enqueue(encoder.encode(buffer));
                  } else if (filtered !== null) {
                    controller.enqueue(encoder.encode(filtered));
                  } else {
                    filteredCount++;
                  }
                }
                if (filteredCount > 0) {
                  logger.debug(`[AcpBackend] Filtered out ${filteredCount} non-JSON lines from ${transport.agentName} stdout`);
                }
                controller.close();
                break;
              }

              // Decode and accumulate data
              buffer += decoder.decode(value, { stream: true });

              // Process line by line (ndJSON is line-delimited)
              const lines = buffer.split('\n');
              buffer = lines.pop() || ''; // Keep last incomplete line in buffer
              // B-629: a line that never ends is not buffered without bound.
              if (buffer.length > AcpBackend.MAX_FRAME_CHARS) {
                backend.onOversizedFrame(buffer.slice(0, 200), buffer.length);
                buffer = '';
                filteredCount++;
              }

              for (const line of lines) {
                if (!line.trim()) continue;
                if (line.length > AcpBackend.MAX_FRAME_CHARS) {
                  backend.onOversizedFrame(line.slice(0, 200), line.length);
                  filteredCount++;
                  continue;
                }

                // Use transport handler to filter lines
                // Note: filterStdoutLine returns null to filter out, string to keep
                // If method not implemented (undefined), pass through original line
                const filtered = transport.filterStdoutLine?.(line);
                if (filtered === undefined) {
                  // Method not implemented, pass through
                  controller.enqueue(encoder.encode(line + '\n'));
                } else if (filtered !== null) {
                  // Method returned transformed line
                  controller.enqueue(encoder.encode(filtered + '\n'));
                } else {
                  // Method returned null, filter out
                  filteredCount++;
                }
              }
            }
          } catch (error) {
            logger.debug('[AcpBackend] Error filtering stdout stream:', errorLogMetadata(error));
            controller.error(error);
          } finally {
            reader.releaseLock();
          }
        }
      });

      // Create ndJSON stream for ACP
      const stream = ndJsonStream(writable, filteredReadable);

      // Create Client implementation
      const client: Client = {
        sessionUpdate: async (params: SessionNotification) => {
          this.handleSessionUpdate(params);
        },
        requestPermission: async (params: RequestPermissionRequest): Promise<RequestPermissionResponse> => {
          
          const extendedParams = params as ExtendedRequestPermissionRequest;
          const toolCall = extendedParams.toolCall;
          const resolved = resolveAcpPermissionRequest(extendedParams, randomUUID, {
            agentName: this.options.agentName,
            priorToolCall: (id) => this.dshToolCallFacts.get(id),
          });
          let toolName = resolved.toolName;
          // Permission id == the id the web echoes back for pendingPermissions. See
          // resolveAcpPermissionRequest for why it is never the ACP toolCallId.
          const toolCallId = resolved.toolCallId;
          const permissionId = toolCallId;
          let input = resolved.input;
          // B-632 ②: a pi extension select is a question, not an approval.
          const piDialog = readPiExtensionDialog(extendedParams as Parameters<typeof readPiExtensionDialog>[0]);
          
          // If toolName is "other" or "Unknown tool", try to determine real tool name
          const context: ToolNameContext = {
            recentPromptHadChangeTitle: this.recentPromptHadChangeTitle,
            toolCallCountSincePrompt: this.toolCallCountSincePrompt,
          };
          toolName = this.transport.determineToolName?.(toolName, toolCallId, input, context) ?? toolName;
          if (piDialog?.kind === 'select') {
            toolName = 'AskUserQuestion';
            input = piSelectQuestionInput(piDialog, resolved.input.message);
          }
          
          if (toolName !== (toolCall?.kind || toolCall?.toolName || extendedParams.kind || 'Unknown tool')) {
            logger.debug(`[AcpBackend] Inferred tool name for toolCallId: ${toolCallId}`);
          }
          
          // Increment tool call counter for context tracking
          this.toolCallCountSincePrompt++;
          
          const options = extendedParams.options || [];
          
          logger.debug('[AcpBackend] Permission request metadata:', {
            hasToolCall: !!toolCall,
            toolCallId,
            optionCount: options.length,
            input: contentLogMetadata(input),
          });
          
          // Emit permission request event for UI/mobile handling
          this.emit({
            type: 'permission-request',
            id: permissionId,
            reason: toolName,
            payload: {
              ...params,
              permissionId,
              toolCallId,
              toolName,
              input,
              options: options.map((opt) => ({
                id: opt.optionId,
                name: opt.name,
                kind: opt.kind,
              })),
            },
          });
          
          // Use permission handler if provided, otherwise auto-approve
          if (this.options.permissionHandler) {
            try {
              const result = await this.options.permissionHandler.handleToolCall(
                toolCallId,
                toolName,
                input
              );

              if (piDialog) {
                const answer = piDialogOutcome(piDialog, result);
                const answered = answer.outcome === 'selected' && answer.optionId !== 'no';
                this.emit({
                  type: 'tool-result',
                  toolName,
                  result: { status: answered ? 'approved' : 'denied', decision: result.decision },
                  callId: permissionId,
                });
                return { outcome: answer };
              }
              
              const outcome = acpPermissionOutcome(options, result.decision);
              const allowed = outcome.outcome === 'selected'
                && (result.decision === 'approved' || result.decision === 'approved_for_session');
              this.emit({
                type: 'tool-result', toolName,
                result: { status: allowed ? 'approved' : 'denied', decision: allowed ? result.decision : 'denied' },
                callId: permissionId,
              });
              return { outcome };
            } catch (error) {
              // Log to file only, not console
              logger.debug('[AcpBackend] Error in permission handler:', errorLogMetadata(error));
              return { outcome: { outcome: 'cancelled' as const } };
            }
          }
          
          return { outcome: acpPermissionOutcome(options, 'approved') };
        },
      };

      // Create ClientSideConnection
      this.connection = new ClientSideConnection(
        (agent: Agent) => client,
        stream
      );

      // Initialize the connection with timeout and retry
      const initRequest: InitializeRequest = {
        protocolVersion: 1,
        clientCapabilities: {
          fs: {
            readTextFile: false,
            writeTextFile: false,
          },
        },
        clientInfo: {
          name: 'happy-cli',
          version: packageJson.version,
        },
      };

      const initTimeout = this.transport.getInitTimeout();
      logger.debug(`[AcpBackend] Initializing connection (timeout: ${initTimeout}ms)...`);
      const isNonRetryableStartupError = (error: unknown): boolean =>
        isNonRetryableAcpStartupError(error, startupFailure);

      const initializeResponse = await withRetry(
        async () => {
          let timeoutHandle: NodeJS.Timeout | null = null;
          try {
            const result = await Promise.race([
              startupFailurePromise,
              this.connection!.initialize(initRequest).then((res) => {
                if (timeoutHandle) {
                  clearTimeout(timeoutHandle);
                  timeoutHandle = null;
                }
                this.supportsImagePrompt = res.agentCapabilities?.promptCapabilities?.image === true;
                return res;
              }),
              new Promise<never>((_, reject) => {
                timeoutHandle = setTimeout(() => {
                  reject(new Error(`Initialize timeout after ${initTimeout}ms - ${this.transport.agentName} did not respond`));
                }, initTimeout);
              }),
            ]);
            return result;
          } finally {
            if (timeoutHandle) {
              clearTimeout(timeoutHandle);
            }
          }
        },
        {
          operationName: 'Initialize',
          maxAttempts: RETRY_CONFIG.maxAttempts,
          baseDelayMs: RETRY_CONFIG.baseDelayMs,
          maxDelayMs: RETRY_CONFIG.maxDelayMs,
          shouldRetry: (error) => !isNonRetryableStartupError(error),
        }
      );
      this.runtime = {
        transport: 'ACP', executable: runtimeExecutable(this.options.command, { ...process.env, ...this.options.env }),
        version: initializeResponse.agentInfo?.version,
      };
      logger.debug(`[AcpBackend] Initialize completed`);
      if (this.options.verbose) {
        logAcpBackendMuted(
          `Incoming initialize response from ${this.options.agentName}: ${summarizeSessionMetadataPayload(initializeResponse)}`,
        );
      }

      // Per-session ACP authentication (e.g. `agy acp` with `gemini-api-key` for custom API accounts).
      if (this.options.authMethodId) {
        const advertised = Array.isArray(initializeResponse.authMethods)
          ? initializeResponse.authMethods.map((m) => m.id)
          : null;
        if (!advertised || advertised.length === 0 || advertised.includes(this.options.authMethodId)) {
          logger.debug(`[AcpBackend] Authenticating with methodId=${this.options.authMethodId}...`);
          await Promise.race([
            startupFailurePromise,
            this.connection!.authenticate({ methodId: this.options.authMethodId }),
          ]);
          logger.debug(`[AcpBackend] Authenticate completed`);
        } else {
          logger.debug(`[AcpBackend] Skipping authenticate(${this.options.authMethodId}); advertised authMethods=[${advertised.join(', ')}]`);
        }
      }

      // Create a new session with retry
      const mcpServers = this.options.mcpServers
        ? Object.entries(this.options.mcpServers).map(([name, config]) => ({
            name,
            command: config.command,
            args: config.args || [],
            env: config.env
              ? Object.entries(config.env).map(([envName, envValue]) => ({ name: envName, value: envValue }))
              : [],
          }))
        : [];

      const newSessionRequest: NewSessionRequest = {
        cwd: this.options.cwd,
        mcpServers: mcpServers as unknown as NewSessionRequest['mcpServers'],
      };

      // B-633: reopen the earlier agent session (pi-acp `session/load`) when
      // asked and advertised. Only legacy adapters allow a fresh fallback.
      let resumed: StartSessionResult['resumed'];
      let loadFailure: string | undefined;
      if (options.loadSessionId) {
        const reopenMethod = pickSessionReopenMethod(initializeResponse.agentCapabilities);
        if (!reopenMethod) {
          resumed = 'fresh';
          loadFailure = `${this.transport.agentName} cannot reopen sessions`;
        } else {
          const loadRequest: LoadSessionRequest = { ...newSessionRequest, sessionId: options.loadSessionId };
          const runLoadOnce = async () => {
            let timeoutHandle: NodeJS.Timeout | null = null;
            this.replayingHistory = reopenMethod === 'load';
            try {
              return await Promise.race([
                startupFailurePromise,
                reopenMethod === 'load'
                  ? this.connection!.loadSession(loadRequest)
                  : this.connection!.unstable_resumeSession(loadRequest),
                new Promise<never>((_, reject) => {
                  timeoutHandle = setTimeout(() => reject(new Error(`Load session timeout after ${LOAD_SESSION_TIMEOUT_MS}ms`)), LOAD_SESSION_TIMEOUT_MS);
                }),
              ]);
            } finally {
              if (timeoutHandle) clearTimeout(timeoutHandle);
              this.replayingHistory = false;
            }
          };
          try {
            let loaded: unknown;
            try {
              loaded = await runLoadOnce();
            } catch (firstLoadErr) {
              if (
                isAgyMachineLoginSession
                && agyAuthCachePath
                && (firstLoadErr as { code?: unknown } | null)?.code === -32000
                && clearStaleAgyApiKeyAuthCache(agyAuthCachePath)
              ) {
                loaded = await runLoadOnce();
              } else {
                throw firstLoadErr;
              }
            }
            this.acpSessionId = options.loadSessionId;
            resumed = 'loaded';
            logger.debug(`[AcpBackend] Session reopened: ${this.acpSessionId}`);
            this.emitInitialSessionMetadata(loaded as NewSessionResponse);
          } catch (error) {
            if (startupFailure && error === startupFailure) throw error;
            if ((error as { code?: unknown } | null)?.code === -32000) throw error;
            resumed = 'fresh';
            // The ACP SDK rejects with the JSON-RPC error object, not an Error.
            const message = (error as { message?: unknown } | null)?.message;
            loadFailure = typeof message === 'string' ? message : String(error);
            logger.debug(`[AcpBackend] Reopening session ${options.loadSessionId} failed; starting a new one: ${loadFailure}`);
          }
        }
      }

      if (resumed === 'fresh' && (this.options.agentName === 'agy' || this.options.agentName === 'dsh')) {
        throw new Error(`${this.options.agentName} could not restore the requested conversation. Retry or start a new one explicitly.`);
      }
      if (resumed === 'loaded') {
        restoreAgyAuthCache?.();
        this.emitIdleStatus();
        if (initialPrompt) {
          this.sendPrompt(sessionId, initialPrompt).catch((error) => {
            logger.debug('[AcpBackend] Error sending initial prompt:', errorLogMetadata(error));
            this.emit({ type: 'status', status: 'error', detail: String(error) });
          });
        }
        return { sessionId, agentSessionId: this.acpSessionId!, resumed };
      }

      logger.debug(`[AcpBackend] Creating new session...`);

      const sessionResponse = await withRetry(
        async () => {
          let timeoutHandle: NodeJS.Timeout | null = null;
          try {
            const result = await Promise.race([
              startupFailurePromise,
              this.connection!.newSession(newSessionRequest).then((res) => {
                if (timeoutHandle) {
                  clearTimeout(timeoutHandle);
                  timeoutHandle = null;
                }
                return res;
              }),
              new Promise<never>((_, reject) => {
                timeoutHandle = setTimeout(() => {
                  reject(new Error(`New session timeout after ${initTimeout}ms - ${this.transport.agentName} did not respond`));
                }, initTimeout);
              }),
            ]);
            return result;
          } finally {
            if (timeoutHandle) {
              clearTimeout(timeoutHandle);
            }
          }
        },
        {
          operationName: 'NewSession',
          maxAttempts: RETRY_CONFIG.maxAttempts,
          baseDelayMs: RETRY_CONFIG.baseDelayMs,
          maxDelayMs: RETRY_CONFIG.maxDelayMs,
          shouldRetry: (error) => {
            if (
              isAgyMachineLoginSession
              && agyAuthCachePath
              && (error as { code?: unknown } | null)?.code === -32000
              && clearStaleAgyApiKeyAuthCache(agyAuthCachePath)
            ) {
              return true;
            }
            return !isNonRetryableStartupError(error);
          },
        }
      );
      restoreAgyAuthCache?.();
      this.acpSessionId = sessionResponse.sessionId;
      logger.debug(`[AcpBackend] Session created: ${this.acpSessionId}`);
      if (this.options.verbose) {
        logAcpBackendMuted(
          `Incoming newSession response from ${this.options.agentName}: ${summarizeSessionMetadataPayload(sessionResponse)}`,
        );
      }
      this.emitInitialSessionMetadata(sessionResponse);

      this.emitIdleStatus();

      // Send initial prompt if provided
      if (initialPrompt) {
        this.sendPrompt(sessionId, initialPrompt).catch((error) => {
          // Log to file only, not console
          logger.debug('[AcpBackend] Error sending initial prompt:', errorLogMetadata(error));
          this.emit({ type: 'status', status: 'error', detail: String(error) });
        });
      }

      return {
        sessionId,
        agentSessionId: this.acpSessionId ?? undefined,
        ...(resumed ? { resumed, ...(loadFailure ? { loadFailure } : {}) } : {}),
      };

    } catch (error) {
      restoreAgyAuthCache?.();
      // Log to file only, not console
      logger.debug('[AcpBackend] Error starting session:', errorLogMetadata(error));
      if (!startupStatusErrorEmitted) {
        this.emit({ 
          type: 'status', 
          status: 'error', 
          detail: startupMessage(error)
        });
      }
      throw error instanceof Error ? error : new Error(startupMessage(error));
    }
  }

  /**
   * Create handler context for session update processing
   */
  private createHandlerContext(): HandlerContext {
    return {
      transport: this.transport,
      activeToolCalls: this.activeToolCalls,
      toolCallStartTimes: this.toolCallStartTimes,
      toolCallTimeouts: this.toolCallTimeouts,
      toolCallIdToNameMap: this.toolCallIdToNameMap,
      toolCallOutputs: this.toolCallOutputs,
      idleTimeout: this.idleTimeout,
      toolCallCountSincePrompt: this.toolCallCountSincePrompt,
      emit: (msg) => this.emit(msg),
      emitIdleStatus: () => this.emitIdleStatus(),
      clearIdleTimeout: () => {
        if (this.idleTimeout) {
          clearTimeout(this.idleTimeout);
          this.idleTimeout = null;
        }
      },
      setIdleTimeout: (callback, ms) => {
        this.idleTimeout = setTimeout(() => {
          callback();
          this.idleTimeout = null;
        }, ms);
      },
    };
  }

  private emitInitialSessionMetadata(sessionResponse: NewSessionResponse): void {
    if (Array.isArray(sessionResponse.configOptions)) {
      this.emit({
        type: 'event',
        name: 'config_options_update',
        payload: { configOptions: sessionResponse.configOptions },
      });
    }

    if (sessionResponse.modes) {
      this.emit({
        type: 'event',
        name: 'modes_update',
        payload: sessionResponse.modes,
      });
      this.emit({
        type: 'event',
        name: 'current_mode_update',
        payload: { currentModeId: sessionResponse.modes.currentModeId },
      });
    }

    if (sessionResponse.models) {
      this.emit({
        type: 'event',
        name: 'models_update',
        payload: sessionResponse.models,
      });
    }
  }

  private handleSessionUpdate(params: SessionNotification): void {
    const notification = params as ExtendedSessionNotification;
    const update = notification.update;

    if (!update) {
      logger.debug('[AcpBackend] Received session update without update field:', contentLogMetadata(params));
      return;
    }

    const sessionUpdateType = update.sessionUpdate;
    const updateType = sessionUpdateType as string | undefined;

    const updateMetadata = contentLogMetadata(update);
    logger.debug(`[AcpBackend] Received session update type: ${sessionUpdateType ?? 'unknown'}`, updateMetadata);
    if (this.options.verbose) {
      logAcpBackendMuted(
        `Incoming session update from ${this.options.agentName}: type=${sessionUpdateType ?? 'unknown'} payloadBytes=${String(updateMetadata.payloadBytes ?? 'unknown')}`,
      );
    }

    // B-633: the history a `session/load` replays is already in the transcript.
    if (this.replayingHistory && isReplayedConversationUpdate(updateType)) {
      return;
    }

    if ((this.options.agentName === 'dsh' || this.options.agentName === 'agy') && (sessionUpdateType === 'tool_call' || sessionUpdateType === 'tool_call_update')) {
      recordAcpToolCallFact(this.dshToolCallFacts, update as { toolCallId?: unknown; title?: unknown; kind?: unknown; rawInput?: unknown });
    }

    const ctx = this.createHandlerContext();

    // Dispatch to appropriate handler based on update type
    if (sessionUpdateType === 'agent_message_chunk') {
      if (this.options.agentName === 'agy' && this.waitingForResponse) {
        const content = (update as SessionUpdate).content;
        const text = content && typeof content === 'object' && 'text' in content && typeof (content as { text?: unknown }).text === 'string'
          ? (content as { text: string }).text
          : null;
        if (text !== null) {
          if (this.pendingAgyStreamedError) {
            this.flushPendingAgyStreamedErrorAsText(ctx);
          } else if (!this.agySegmentHasText) {
            const streamedError = classifyAgyStreamedError(text);
            if (streamedError) {
              this.pendingAgyStreamedError = streamedError;
              logger.debug('[AcpBackend] Held potential agy streamed error chunk:', {
                transientNotFound: streamedError.transientNotFound,
              });
              return;
            }
          }
          if (text.trim().length > 0) {
            this.agySegmentHasText = true;
            this.promptHadActivity = true;
          }
        }
      }
      handleAgentMessageChunk(update as SessionUpdate, ctx);
      return;
    }

    if (sessionUpdateType === 'tool_call_update') {
      if (this.options.agentName === 'agy' && this.waitingForResponse) {
        this.flushPendingAgyStreamedErrorAsText(ctx);
        this.agySegmentHasText = false;
        this.promptHadActivity = true;
      }
      const result = handleToolCallUpdate(update as SessionUpdate, ctx);
      if (result.toolCallCountSincePrompt !== undefined) {
        this.toolCallCountSincePrompt = result.toolCallCountSincePrompt;
      }
      return;
    }

    if (sessionUpdateType === 'agent_thought_chunk') {
      if (this.options.agentName === 'agy' && this.waitingForResponse) {
        this.flushPendingAgyStreamedErrorAsText(ctx);
        this.agySegmentHasText = false;
        this.promptHadActivity = true;
      }
      handleAgentThoughtChunk(update as SessionUpdate, ctx);
      return;
    }

    if (sessionUpdateType === 'tool_call') {
      if (this.options.agentName === 'agy' && this.waitingForResponse) {
        this.flushPendingAgyStreamedErrorAsText(ctx);
        this.agySegmentHasText = false;
        this.promptHadActivity = true;
      }
      handleToolCall(update as SessionUpdate, ctx);
      return;
    }

    if (sessionUpdateType === 'available_commands_update') {
      const commands = (update as { availableCommands?: { name: string; description?: string }[] }).availableCommands;
      if (Array.isArray(commands)) {
        this.emit({
          type: 'event',
          name: 'available_commands',
          payload: commands,
        });
      }
      return;
    }

    if (updateType === 'config_option_update' || updateType === 'config_options_update') {
      const configOptions = (update as { configOptions?: unknown }).configOptions;
      if (Array.isArray(configOptions)) {
        this.emit({
          type: 'event',
          name: 'config_options_update',
          payload: { configOptions },
        });
      }
      return;
    }

    // B-970: dsh reports context occupancy (`used` / `size`) after each committed answer.
    if (updateType === 'usage_update') {
      this.emit({ type: 'event', name: 'usage_update', payload: update });
      return;
    }

    // B-1030: agy emits `session_info_update` with `{ title }` when auto-naming a conversation.
    if (updateType === 'session_info_update') {
      const title = (update as { title?: unknown }).title;
      if (typeof title === 'string' && title.trim().length > 0) {
        this.emit({ type: 'event', name: 'session_info_update', payload: { title: title.trim() } });
      }
      return;
    }

    if (updateType === 'current_mode_update') {
      const currentModeId = (update as { currentModeId?: unknown }).currentModeId;
      if (typeof currentModeId === 'string' && currentModeId.length > 0) {
        this.emit({
          type: 'event',
          name: 'current_mode_update',
          payload: { currentModeId },
        });
      }
      return;
    }

    // Handle legacy and auxiliary update types
    handleLegacyMessageChunk(update as SessionUpdate, ctx);
    handlePlanUpdate(update as SessionUpdate, ctx);
    handleThinkingUpdate(update as SessionUpdate, ctx);

    // Log unhandled session update types for debugging
    // Cast to string to avoid TypeScript errors (SDK types don't include all Gemini-specific update types)
    const handledTypes = [
      'agent_message_chunk',
      'tool_call_update',
      'agent_thought_chunk',
      'tool_call',
      'available_commands_update',
      'config_option_update',
      'config_options_update',
      'current_mode_update',
      'usage_update',
    ];
    if (updateType &&
        !handledTypes.includes(updateType) &&
        !update.messageChunk &&
        !update.plan &&
        !update.thinking) {
      logger.debug(`[AcpBackend] Unhandled session update type: ${updateType}`, contentLogMetadata(update));
    }
  }

  // Promise resolver for waitForIdle - set when waiting for response to complete
  private idleResolver: (() => void) | null = null;
  private waitingForResponse = false;
  // B-1066: hold a candidate terminal `⚠ ...` error chunk from `agy acp` until
  // `connection.prompt()` resolves so transient 404s never leak into drafts or
  // persisted replies, while normal multi-chunk text still flushes verbatim.
  private pendingAgyStreamedError: AgyStreamedError | null = null;
  private agySegmentHasText = false;
  private promptHadActivity = false;

  private supportsImagePrompt = false;

  get supportsImageAttachments(): boolean { return this.supportsImagePrompt; }

  private takePendingAgyStreamedError(): AgyStreamedError | null {
    const held = this.pendingAgyStreamedError;
    this.pendingAgyStreamedError = null;
    return held;
  }

  private flushPendingAgyStreamedErrorAsText(ctx: HandlerContext): void {
    const held = this.takePendingAgyStreamedError();
    if (!held) return;
    this.agySegmentHasText = true;
    this.promptHadActivity = true;
    handleAgentMessageChunk({ sessionUpdate: 'agent_message_chunk', content: { text: held.raw } }, ctx);
  }

  /**
   * B-629: the turn is over when ACP's `prompt` answers (the agent sends every update before
   * its response on the same ordered stream), never when the text goes quiet — the idle
   * heuristic below is only a status hint now. Resolves with the agent's `stopReason`.
   */
  async sendPrompt(sessionId: SessionId, prompt: string, attachments: PendingAttachment[] = []): Promise<AcpPromptOutcome> {
    // Check if prompt contains change_title instruction (via optional callback)
    const promptHasChangeTitle = this.options.hasChangeTitleInstruction?.(prompt) ?? false;

    // Reset tool call counter and set flag
    this.toolCallCountSincePrompt = 0;
    this.recentPromptHadChangeTitle = promptHasChangeTitle;
    this.pendingAgyStreamedError = null;
    this.agySegmentHasText = false;
    this.promptHadActivity = false;

    if (promptHasChangeTitle) {
      logger.debug('[AcpBackend] Prompt contains change_title instruction - will auto-approve first "other" tool call if it matches pattern');
    }
    if (this.disposed) {
      throw new Error('Backend has been disposed');
    }
    if (this.exited) {
      throw this.exited.error;
    }

    if (!this.connection || !this.acpSessionId) {
      throw new Error('Session not started');
    }

    this.emit({ type: 'status', status: 'running' });
    this.waitingForResponse = true;
    const inflight = new Promise<never>((_, reject) => { this.inflightReject = reject; });
    inflight.catch(() => undefined);

    try {
      logger.debug('[AcpBackend] Sending prompt:', {
        sessionId,
        ...contentLogMetadata(prompt),
      });
      
      const contentBlock: ContentBlock = {
        type: 'text',
        text: prompt,
      };

      const promptRequest: PromptRequest = {
        sessionId: this.acpSessionId,
        prompt: [contentBlock, ...acpImageBlocks(attachments, this.supportsImagePrompt)],
      };

      logger.debug('[AcpBackend] Prompt request prepared:', {
        sessionId: this.acpSessionId,
        blockCount: promptRequest.prompt.length,
      });
      const response = await Promise.race([
        this.connection.prompt(promptRequest),
        this.processGone ?? new Promise<never>(() => undefined),
        inflight,
      ]);
      if (response.usage) {
        // ACP's unstable PromptResponse.usage is per-turn token usage for this
        // prompt call (shared by agy, Gemini, OpenCode, and custom ACP agents).
        this.emit({ type: 'token-count', usageScope: 'turn', ...response.usage });
      }
      const stopReason = typeof response.stopReason === 'string' ? response.stopReason : undefined;
      const streamedError = this.takePendingAgyStreamedError();
      const hadActivity = this.promptHadActivity;
      logger.debug(`[AcpBackend] Prompt answered (stopReason=${stopReason ?? 'none'})`);
      this.finishTurn();
      if (streamedError && (!stopReason || stopReason === 'end_turn')) {
        logger.debug(`[AcpBackend] agy ended prompt with streamed error (transientNotFound=${streamedError.transientNotFound}, hadActivity=${hadActivity})`);
        return {
          stopReason: 'error',
          error: streamedError.detail,
          transientNotFound: streamedError.transientNotFound,
          hadActivity,
        };
      }
      return {
        ...(stopReason ? { stopReason } : {}),
        ...(hadActivity ? { hadActivity } : {}),
      };

    } catch (error) {
      logger.debug('[AcpBackend] Error sending prompt:', errorLogMetadata(error));
      this.finishTurn(false);

      // Extract error details for better error handling
      let errorDetail: string;
      if (error instanceof Error) {
        errorDetail = error.message;
      } else if (typeof error === 'object' && error !== null) {
        const errObj = error as Record<string, unknown>;
        // Try to extract structured error information
        const fallbackMessage = (typeof errObj.message === 'string' ? errObj.message : undefined) || String(error);
        if (errObj.code !== undefined) {
          errorDetail = JSON.stringify({ code: errObj.code, message: fallbackMessage });
        } else if (typeof errObj.message === 'string') {
          errorDetail = errObj.message;
        } else {
          errorDetail = String(error);
        }
      } else {
        errorDetail = String(error);
      }
      
      this.emit({
        type: 'status',
        status: 'error',
        detail: errorDetail
      });
      throw error;
    } finally {
      this.inflightReject = null;
    }
  }

  /**
   * B-629: the turn's bookkeeping ends with the prompt answer: no response is awaited any
   * more, the idle timer and per-call timers are dropped, and the calls still marked active
   * belong to a turn that is over. `idle` is emitted once for status listeners.
   */
  private finishTurn(announceIdle = true): void {
    this.waitingForResponse = false;
    this.pendingAgyStreamedError = null;
    this.agySegmentHasText = false;
    this.promptHadActivity = false;
    if (this.idleTimeout) {
      clearTimeout(this.idleTimeout);
      this.idleTimeout = null;
    }
    for (const timeout of this.toolCallTimeouts.values()) {
      clearTimeout(timeout);
    }
    this.toolCallTimeouts.clear();
    this.activeToolCalls.clear();
    this.toolCallStartTimes.clear();
    this.toolCallOutputs.clear();
    this.dshToolCallFacts.clear();
    if (announceIdle) this.emitIdleStatus();
  }

  /**
   * Set a session config option value.
   * Returns false when unsupported or when the update fails.
   */
  async setSessionConfigOption(configId: string, value: string): Promise<boolean> {
    if (this.disposed || !this.connection || !this.acpSessionId) {
      return false;
    }

    try {
      const response = await this.connection.setSessionConfigOption({
        sessionId: this.acpSessionId,
        configId,
        value,
      });

      if (Array.isArray(response.configOptions)) {
        this.emit({
          type: 'event',
          name: 'config_options_update',
          payload: { configOptions: response.configOptions },
        });
      }

      return true;
    } catch (error) {
      logger.debug('[AcpBackend] Failed to set session config option:', {
        configId,
        value: contentLogMetadata(value),
        error: errorLogMetadata(error),
      });
      return false;
    }
  }

  /**
   * Set the current ACP session mode.
   * Returns false when unsupported or when the update fails.
   */
  async setSessionMode(modeId: string): Promise<boolean> {
    if (this.disposed || !this.connection || !this.acpSessionId) {
      return false;
    }

    try {
      await this.connection.setSessionMode({
        sessionId: this.acpSessionId,
        modeId,
      });

      this.emit({
        type: 'event',
        name: 'current_mode_update',
        payload: { currentModeId: modeId },
      });

      return true;
    } catch (error) {
      logger.debug('[AcpBackend] Failed to set session mode:', { modeId, error: errorLogMetadata(error) });
      return false;
    }
  }

  /**
   * Set the current ACP session model (UNSTABLE ACP capability).
   * Returns false when unsupported or when the update fails.
   */
  async setSessionModel(modelId: string): Promise<boolean> {
    if (this.disposed || !this.connection || !this.acpSessionId) {
      return false;
    }

    if (typeof this.connection.unstable_setSessionModel !== 'function') {
      return false;
    }

    try {
      await this.connection.unstable_setSessionModel({
        sessionId: this.acpSessionId,
        modelId,
      });
      return true;
    } catch (error) {
      logger.debug('[AcpBackend] Failed to set session model:', { modelId, error: errorLogMetadata(error) });
      return false;
    }
  }

  /**
   * Wait for the response to complete (idle status after all chunks received)
   * Call this after sendPrompt to wait for Gemini to finish responding
   */
  async waitForResponseComplete(timeoutMs: number = 120000): Promise<void> {
    if (!this.waitingForResponse) {
      return; // Already completed or no prompt sent
    }

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.idleResolver = null;
        this.waitingForResponse = false;
        reject(new Error('Timeout waiting for response to complete'));
      }, timeoutMs);

      this.idleResolver = () => {
        clearTimeout(timeout);
        this.idleResolver = null;
        this.waitingForResponse = false;
        resolve();
      };
    });
  }

  /**
   * Helper to emit idle status and resolve any waiting promises
   */
  private emitIdleStatus(): void {
    this.emit({ type: 'status', status: 'idle' });
    // Resolve any waiting promises
    if (this.idleResolver) {
      logger.debug('[AcpBackend] Resolving idle waiter');
      this.idleResolver();
    }
  }

  async cancel(sessionId: SessionId): Promise<void> {
    if (!this.connection || !this.acpSessionId) {
      return;
    }

    try {
      await this.connection.cancel({ sessionId: this.acpSessionId });
      // Cancelling a turn does not terminate the ACP process/session.
      this.emit({ type: 'status', status: 'idle', detail: 'Cancelled by user' });
    } catch (error) {
      // Log to file only, not console
      logger.debug('[AcpBackend] Error cancelling:', errorLogMetadata(error));
      throw error;
    }
  }

  /**
   * Emit permission response event for UI/logging purposes.
   *
   * **IMPORTANT:** For ACP backends, this method does NOT send the actual permission
   * response to the agent. The ACP protocol requires synchronous permission handling,
   * which is done inside the `requestPermission` RPC handler via `this.options.permissionHandler`.
   *
   * This method only emits a `permission-response` event for:
   * - UI updates (e.g., closing permission dialogs)
   * - Logging and debugging
   * - Other parts of the CLI that need to react to permission decisions
   *
   * @param requestId - The ID of the permission request
   * @param approved - Whether the permission was granted
   */
  async respondToPermission(requestId: string, approved: boolean): Promise<void> {
    logger.debug(`[AcpBackend] Permission response event (UI only): ${requestId} = ${approved}`);
    this.emit({ type: 'permission-response', id: requestId, approved });
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    
    logger.debug('[AcpBackend] Disposing backend');
    this.disposed = true;

    // Try graceful shutdown first (B-629: not on a process that already exited — the SDK
    // would only log a write error against the closed stream)
    if (this.connection && this.acpSessionId && !this.exited) {
      try {
        // Send cancel to stop any ongoing work
        await Promise.race([
          this.connection.cancel({ sessionId: this.acpSessionId }),
          new Promise((resolve) => setTimeout(resolve, 2000)), // 2s timeout for graceful shutdown
        ]);
      } catch (error) {
        logger.debug('[AcpBackend] Error during graceful shutdown:', errorLogMetadata(error));
      }
    }

    // Kill the process — B-629: gracefully first, then the whole tree under the launcher
    // (utils/processTree.ts), so an agent's node launcher never leaves its children behind.
    if (this.process) {
      const proc = this.process;
      stopProcessGracefully(proc);
      await new Promise<void>((resolve) => {
        if (proc.exitCode != null || proc.signalCode != null) {
          resolve();
          return;
        }
        const timeout = setTimeout(() => {
          logger.debug('[AcpBackend] Force killing process tree');
          killProcessTree(proc);
          resolve();
        }, AcpBackend.DISPOSE_GRACE_MS);
        proc.once('exit', () => {
          clearTimeout(timeout);
          resolve();
        });
      });
      this.process = null;
    }

    // Clear timeouts
    if (this.idleTimeout) {
      clearTimeout(this.idleTimeout);
      this.idleTimeout = null;
    }

    // Clear state
    this.listeners = [];
    this.connection = null;
    this.acpSessionId = null;
    this.pendingAgyStreamedError = null;
    this.agySegmentHasText = false;
    this.promptHadActivity = false;
    this.activeToolCalls.clear();
    // Clear all tool call timeouts
    for (const timeout of this.toolCallTimeouts.values()) {
      clearTimeout(timeout);
    }
    this.toolCallTimeouts.clear();
    this.toolCallStartTimes.clear();
    this.toolCallOutputs.clear();
    this.dshToolCallFacts.clear();
    this.pendingPermissions.clear();
  }
}

// ACP rejections can be plain JSON-RPC objects. Never expose their raw data.
export function startupMessage(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === -32000) return 'Authentication required (-32000). Check the login or API account on this machine.';
  if (error instanceof Error && error.message && error.message !== '[object Object]') return error.message;
  return `ACP session failed to start${typeof code === 'number' ? ` (${code})` : ''}. Check the selected account and CLI version.`;
}

// Option order and translated labels carry no authority. A one-shot grant
// must not select an "always" option, even when it is the only one.
export function acpPermissionOutcome(
  options: { optionId?: string; kind?: string }[],
  decision: string,
): { outcome: 'selected'; optionId: string } | { outcome: 'cancelled' } {
  const find = (kind: string, legacy: string) => options.find(o => o.optionId &&
    (o.kind === kind || (!o.kind && o.optionId === legacy)))?.optionId;
  const id = decision === 'approved_for_session'
    ? find('allow_always', 'proceed_always') ?? find('allow_once', 'proceed_once')
    : decision === 'approved' ? find('allow_once', 'proceed_once') : find('reject_once', 'cancel');
  return id ? { outcome: 'selected', optionId: id } : { outcome: 'cancelled' };
}
