/**
 * B-1017: Direct `pi --mode rpc` backend (replaces lossy `pi-acp` bridge).
 *
 * Protocol: JSON lines over stdin/stdout delimited strictly by `\n` (never Node
 * `readline`, which splits on U+2028/U+2029 and corrupts RPC JSONL per pi docs).
 *
 * Exposes the same backend contract `runAcp.ts` expects, plus native pi RPC
 * capabilities:
 * - Native `steer` & `follow_up` (with image attachments)
 * - Dynamic `get_available_models` & `get_available_thinking_levels` (incl. `max`)
 * - Full `get_commands` (extension, prompt, skill)
 * - Full `extension_ui_request` (`select`, `confirm`, `input`, `editor`, `notify`,
 *   `setStatus`, `setWidget`, `setTitle`)
 * - Real per-turn `get_session_stats` token/cost & context usage telemetry
 * - Native `compact`, `fork`, `get_fork_messages`, `get_tree`, `switch_session`
 * - Native CLI flag passthrough (`--tools`, `-e`, `--models`, `--thinking`, `--approve`, ...)
 */

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import type {
    AgentBackend,
    AgentMessage,
    AgentMessageHandler,
    PromptOutcome,
    SessionId,
    StartSessionOptions,
    StartSessionResult,
} from '@/agent/core';
import type { AcpPermissionHandler } from '@/agent/acp/AcpBackend';
import { agentExitError } from '@/agent/acp/acpAgentExit';
import type { PendingAttachment } from '@/utils/MessageQueue2';
import { appendStderrRing, killProcessTree, readableStderrTail, stopProcessGracefully } from '@/utils/processTree';
import { logger } from '@/ui/logger';
import { PI_AGENT_SETTLED_MIN_VERSION, parsePiSemver, splitPiModelSpec, supportsPiAgentSettled } from './piNativeArgs';

export interface PiRpcBackendOptions {
    cwd: string;
    command?: string;
    args?: string[];
    env?: Record<string, string>;
    permissionHandler?: AcpPermissionHandler;
    verbose?: boolean;
    /** Injectable spawn for unit tests. */
    spawnProcess?: (command: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv }) => ChildProcess;
    /** Injectable version probe for unit tests. `null` means the version could not be read. */
    resolveVersion?: (command: string, opts: { cwd: string; env: NodeJS.ProcessEnv }) => string | null;
    /** Injectable file existence check for `--session` pre-check in unit tests. */
    fileExists?: (path: string) => boolean;
}

type PendingRpc = {
    resolve: (data: any) => void;
    reject: (err: Error) => void;
    command: string;
    timer: ReturnType<typeof setTimeout>;
};

type PiImageContent = { type: 'image'; data: string; mimeType: string };

const IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);
const RPC_TIMEOUT_MS = 30_000;
const LEGACY_SETTLE_DELAY_MS = 50;

function isAbsoluteSessionPath(id: string): boolean {
    return /^(?:\/|[A-Za-z]:[\\/])/.test(id);
}

/** Fallback thinking levels for older Pi (< 0.80) that lack `get_available_thinking_levels`. */
function fallbackThinkingLevels(model: { reasoning?: unknown } | null | undefined): string[] {
    return model?.reasoning === true ? ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'] : ['off'];
}

function attachmentsToPiImages(attachments?: PendingAttachment[]): PiImageContent[] {
    if (!attachments?.length) return [];
    const out: PiImageContent[] = [];
    for (const att of attachments) {
        if (!att.mimeType || !IMAGE_MIMES.has(att.mimeType) || !att.data) continue;
        out.push({ type: 'image', data: Buffer.from(att.data).toString('base64'), mimeType: att.mimeType });
    }
    return out;
}

function extractToolText(result: unknown): unknown {
    if (!result || typeof result !== 'object') return result;
    const content = (result as { content?: unknown }).content;
    if (Array.isArray(content)) {
        const texts = content
            .filter((b): b is { type: 'text'; text: string } => b && typeof b === 'object' && (b as any).type === 'text' && typeof (b as any).text === 'string')
            .map((b) => b.text);
        if (texts.length > 0) return texts.join('\n');
    }
    return result;
}

export class PiRpcBackend implements AgentBackend {
    private readonly options: PiRpcBackendOptions;
    private child: ChildProcess | null = null;
    private disposed = false;
    private stdoutBuf = '';
    private stderrRing = '';
    private nextReqId = 1;
    private pending = new Map<string, PendingRpc>();
    private listeners: AgentMessageHandler[] = [];
    private sessionId: string | null = null;
    private sessionFile: string | null = null;
    private currentModelKey: string | null = null;
    private currentThinkingLevel: string | null = null;
    private availableModels: Array<{ provider: string; id: string; name?: string; contextWindow?: number; reasoning?: boolean }> = [];
    private availableThinkingLevels: string[] = [];
    private availableCommands: Array<{ name: string; description?: string; source?: string }> = [];
    private activePrompt: {
        resolve: (outcome: PromptOutcome) => void;
        reject: (err: Error) => void;
        aborted: boolean;
        sawAgentStart: boolean;
        lastError?: string;
        pendingOutcome?: PromptOutcome;
    } | null = null;
    private processing = false;
    private supportsAgentSettled = true;
    private exitError: Error | null = null;
    private suppressingLoadExit = false;
    private promptIdleProbeTimer: ReturnType<typeof setTimeout> | null = null;
    private legacySettleTimer: ReturnType<typeof setTimeout> | null = null;
    private settledProbeGeneration = 0;
    private settledAborted = false;
    private idleWaiters = new Set<{
        resolve: (idle: boolean) => void;
        signal?: AbortSignal;
        onAbort?: () => void;
    }>();

    readonly supportsImageAttachments = true;

    constructor(options: PiRpcBackendOptions) {
        this.options = options;
    }

    onMessage(handler: AgentMessageHandler): void {
        if (!this.listeners.includes(handler)) this.listeners.push(handler);
    }

    offMessage(handler: AgentMessageHandler): void {
        const idx = this.listeners.indexOf(handler);
        if (idx >= 0) this.listeners.splice(idx, 1);
    }

    /** Pi extensions can enqueue another turn without a Very Happy prompt. */
    isProcessing(): boolean {
        return this.processing;
    }

    /** Wait for Pi's protocol-level `agent_settled`, or stop waiting when the wrapper exits. */
    async waitUntilIdle(signal?: AbortSignal): Promise<boolean> {
        if (!this.isProcessing()) return true;
        if (signal?.aborted) return false;
        return new Promise<boolean>((resolve) => {
            const waiter: { resolve: (idle: boolean) => void; signal?: AbortSignal; onAbort?: () => void } = { resolve, ...(signal ? { signal } : {}) };
            if (signal) {
                waiter.onAbort = () => {
                    this.idleWaiters.delete(waiter);
                    resolve(false);
                };
                signal.addEventListener('abort', waiter.onAbort, { once: true });
                if (signal.aborted) {
                    signal.removeEventListener('abort', waiter.onAbort);
                    waiter.onAbort();
                    return;
                }
            }
            this.idleWaiters.add(waiter);
        });
    }

    private markRunning(): void {
        const continuing = this.processing;
        this.processing = true;
        // A new agent_start before stable idle is Pi continuing the same logical
        // turn (for example an extension follow-up), not completion.
        if (this.activePrompt?.pendingOutcome) {
            this.activePrompt.pendingOutcome = undefined;
        }
        if (continuing && this.activePrompt) this.activePrompt.lastError = undefined;
    }

    private clearPromptIdleProbe(): void {
        if (this.promptIdleProbeTimer) {
            clearTimeout(this.promptIdleProbeTimer);
            this.promptIdleProbeTimer = null;
        }
    }

    private clearSettleTimers(): void {
        this.clearPromptIdleProbe();
        if (this.legacySettleTimer) {
            clearTimeout(this.legacySettleTimer);
            this.legacySettleTimer = null;
        }
    }

    private recordAssistantMessageStatus(message: unknown): void {
        if (!message || typeof message !== 'object') return;
        const msg = message as { role?: unknown; stopReason?: unknown; errorMessage?: unknown };
        if (msg.role !== 'assistant' || !this.activePrompt) return;
        if (msg.stopReason === 'error') {
            const detail = typeof msg.errorMessage === 'string' && msg.errorMessage.trim()
                ? msg.errorMessage.trim()
                : 'Provider returned an error';
            this.activePrompt.lastError = detail;
        } else if (typeof msg.stopReason === 'string' && msg.stopReason !== 'aborted') {
            this.activePrompt.lastError = undefined;
        }
    }

    private finalizeSettled(): void {
        this.clearSettleTimers();
        this.processing = false;
        const aborted = this.settledAborted;
        this.settledAborted = false;
        if (this.activePrompt) {
            const prompt = this.activePrompt;
            this.activePrompt = null;
            if (aborted || prompt.aborted) {
                prompt.resolve({ stopReason: 'cancelled' });
            } else if (prompt.lastError) {
                prompt.resolve({ stopReason: 'error', error: prompt.lastError });
            } else {
                prompt.resolve(prompt.pendingOutcome ?? { stopReason: 'end_turn' });
            }
        }
        this.emit({ type: 'status', status: 'idle' });
        this.releaseIdleWaiters(true);
    }

    private async confirmSettled(aborted: boolean): Promise<void> {
        this.settledAborted ||= aborted;
        const generation = ++this.settledProbeGeneration;
        try {
            // Pi runs actions deferred by agent_settled handlers only after it writes
            // the event. A state round-trip runs after those actions have started.
            const state = await this.sendCommand<{
                isStreaming?: boolean;
                isCompacting?: boolean;
                pendingMessageCount?: number;
            }>({ type: 'get_state' }, 5_000);
            if (generation !== this.settledProbeGeneration) return;
            const busy = state?.isStreaming === true
                || state?.isCompacting === true
                || (typeof state?.pendingMessageCount === 'number' && state.pendingMessageCount > 0);
            if (!busy) this.finalizeSettled();
        } catch (error) {
            if (generation !== this.settledProbeGeneration) return;
            const failure = error instanceof Error ? error : new Error(String(error));
            this.failAllPending(failure);
            this.emit({ type: 'status', status: 'error', detail: failure.message });
        }
    }

    private releaseIdleWaiters(idle: boolean): void {
        this.processing = false;
        for (const waiter of this.idleWaiters) {
            if (waiter.signal && waiter.onAbort) waiter.signal.removeEventListener('abort', waiter.onAbort);
            waiter.resolve(idle);
        }
        this.idleWaiters.clear();
    }

    private emit(msg: AgentMessage): void {
        for (const listener of [...this.listeners]) {
            try {
                listener(msg);
            } catch (err) {
                logger.debug('[PiRpcBackend] listener error:', err);
            }
        }
    }

    private commandAndEnv(): { command: string; env: NodeJS.ProcessEnv } {
        const env: NodeJS.ProcessEnv = { ...process.env, ...(this.options.env ?? {}) };
        return { command: env.PI_ACP_PI_COMMAND || this.options.command || 'pi', env };
    }

    private detectProtocolCapabilities(command: string, env: NodeJS.ProcessEnv): void {
        // Injected child processes are test doubles unless they explicitly opt into probing.
        if (this.options.spawnProcess && !this.options.resolveVersion) {
            this.supportsAgentSettled = true;
            return;
        }
        const output = this.options.resolveVersion
            ? this.options.resolveVersion(command, { cwd: this.options.cwd, env })
            : (() => {
                const probe = spawnSync(command, ['--version'], {
                    cwd: this.options.cwd,
                    env,
                    encoding: 'utf8',
                    timeout: 5_000,
                    windowsHide: true,
                });
                return probe.status === 0 ? `${probe.stdout ?? ''}\n${probe.stderr ?? ''}`.trim() : null;
            })();
        if (!output || !parsePiSemver(output)) {
            throw new Error(`Could not determine pi version from "${command} --version". Upgrade pi or set HAPPY_PI_BACKEND=acp.`);
        }
        this.supportsAgentSettled = supportsPiAgentSettled(output);
        if (!this.supportsAgentSettled) {
            logger.debug(`[PiRpcBackend] pi ${output} < ${PI_AGENT_SETTLED_MIN_VERSION}; using legacy agent_end + get_state settle compatibility mode`);
        }
    }

    private spawnChild(loadSessionId?: string): ChildProcess {
        const { command, env } = this.commandAndEnv();
        this.detectProtocolCapabilities(command, env);
        this.exitError = null;
        this.stdoutBuf = '';
        this.stderrRing = '';
        this.processing = false;
        this.settledAborted = false;
        this.clearSettleTimers();
        const args = [
            '--mode', 'rpc',
            '--no-themes',
            ...(loadSessionId ? ['--session', loadSessionId] : []),
            ...(this.options.args ?? []),
        ];
        const spawner = this.options.spawnProcess ?? ((cmd, argv, opts) => spawn(cmd, argv, {
            cwd: opts.cwd,
            env: opts.env,
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true,
        }));
        const proc = spawner(command, args, { cwd: this.options.cwd, env });
        this.child = proc;

        proc.stdout?.on('data', (chunk: Buffer | string) => {
            if (this.child !== proc) return;
            this.handleStdoutChunk(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
        });
        proc.stderr?.on('data', (chunk: Buffer | string) => {
            if (this.child !== proc) return;
            const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
            this.stderrRing = appendStderrRing(this.stderrRing, text, 4000);
            if (this.options.verbose) logger.debug(`[pi-rpc stderr] ${text.trim()}`);
        });
        proc.on('error', (err) => {
            if (this.child !== proc || this.disposed) return;
            const detail = err.message;
            this.exitError = err;
            this.emit({ type: 'status', status: 'error', detail });
            this.failAllPending(new Error(detail));
        });
        proc.on('exit', (code, signal) => {
            if (this.child !== proc || this.disposed) return;
            const tail = readableStderrTail(this.stderrRing);
            const exitErr = agentExitError('pi', code, signal, tail);
            this.exitError = exitErr;
            this.failAllPending(exitErr);
            if (this.suppressingLoadExit) return;
            // Emit `stopped` (aligned with AcpBackend) so runAcp marks backendGone
            // and auto-restarts Pi on the next user prompt instead of writing to a dead stdin.
            this.emit({ type: 'status', status: 'stopped', detail: exitErr.message });
        });
        return proc;
    }

    /** Strict `\n`-only line splitter (never splits on U+2028/U+2029). */
    private handleStdoutChunk(chunk: string): void {
        this.stdoutBuf += chunk;
        let idx: number;
        while ((idx = this.stdoutBuf.indexOf('\n')) !== -1) {
            let line = this.stdoutBuf.slice(0, idx);
            this.stdoutBuf = this.stdoutBuf.slice(idx + 1);
            if (line.endsWith('\r')) line = line.slice(0, -1);
            if (!line.trim()) continue;
            try {
                const parsed = JSON.parse(line);
                this.handleLine(parsed);
            } catch (err) {
                logger.debug('[PiRpcBackend] Non-JSON stdout line ignored:', line.slice(0, 200), err);
            }
        }
    }

    private failAllPending(err: Error): void {
        this.clearSettleTimers();
        this.releaseIdleWaiters(false);
        for (const [id, req] of this.pending.entries()) {
            clearTimeout(req.timer);
            req.reject(err);
            this.pending.delete(id);
        }
        if (this.activePrompt) {
            const p = this.activePrompt;
            this.activePrompt = null;
            p.reject(err);
        }
    }

    private writeJson(payload: Record<string, unknown>): void {
        if (!this.child?.stdin?.writable) {
            throw this.exitError ?? new Error('pi RPC process stdin is not writable');
        }
        this.child.stdin.write(JSON.stringify(payload) + '\n');
    }

    private sendCommand<T = any>(command: Record<string, unknown>, timeoutMs: number = RPC_TIMEOUT_MS): Promise<T> {
        const id = `rpc-${this.nextReqId++}`;
        const cmdName = String(command.type ?? 'unknown');
        return new Promise<T>((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(id);
                reject(new Error(`pi RPC command "${cmdName}" timed out after ${timeoutMs}ms`));
            }, timeoutMs);
            this.pending.set(id, { resolve, reject, command: cmdName, timer });
            try {
                this.writeJson({ id, ...command });
            } catch (err) {
                clearTimeout(timer);
                this.pending.delete(id);
                reject(err instanceof Error ? err : new Error(String(err)));
            }
        });
    }

    private handleLine(msg: any): void {
        if (!msg || typeof msg !== 'object') return;

        if (msg.type === 'response') {
            const id = typeof msg.id === 'string' ? msg.id : '';
            const pending = this.pending.get(id);
            if (!pending) return;
            clearTimeout(pending.timer);
            this.pending.delete(id);
            if (msg.success === false) {
                pending.reject(new Error(typeof msg.error === 'string' ? msg.error : `pi RPC "${pending.command}" failed`));
            } else {
                pending.resolve(msg.data);
            }
            return;
        }

        if (msg.type === 'extension_ui_request') {
            void this.handleExtensionUiRequest(msg);
            return;
        }

        if (msg.type === 'extension_error') {
            const detail = typeof msg.error === 'string' ? msg.error : 'Extension error';
            this.emit({ type: 'event', name: 'pi_notice', payload: { kind: 'extension_error', message: `Extension error (${msg.extensionPath ?? 'unknown'}): ${detail}` } });
            return;
        }

        switch (msg.type) {
            case 'agent_start':
                this.clearSettleTimers();
                this.settledProbeGeneration += 1;
                if (this.activePrompt) this.activePrompt.sawAgentStart = true;
                this.markRunning();
                this.emit({ type: 'status', status: 'running' });
                break;

            case 'message_update': {
                const ev = msg.assistantMessageEvent;
                if (!ev || typeof ev !== 'object') break;
                if (ev.type === 'text_delta' && typeof ev.delta === 'string') {
                    this.emit({ type: 'model-output', textDelta: ev.delta });
                } else if (ev.type === 'thinking_delta' && typeof ev.delta === 'string') {
                    this.emit({ type: 'event', name: 'thinking', payload: { text: ev.delta } });
                } else if (ev.type === 'error' && this.activePrompt) {
                    const detail = typeof ev.error?.errorMessage === 'string' && ev.error.errorMessage.trim()
                        ? ev.error.errorMessage.trim()
                        : (typeof ev.reason === 'string' && ev.reason.trim() ? ev.reason.trim() : 'Provider returned an error');
                    this.activePrompt.lastError = detail;
                }
                break;
            }

            case 'message_end':
            case 'turn_end':
                this.recordAssistantMessageStatus(msg.message);
                break;

            case 'tool_execution_start': {
                const callId = typeof msg.toolCallId === 'string' ? msg.toolCallId : randomUUID();
                const toolName = typeof msg.toolName === 'string' ? msg.toolName : 'tool';
                const args = msg.args && typeof msg.args === 'object' ? (msg.args as Record<string, unknown>) : {};
                // Match pi-acp's tool marker without changing the native name.
                this.emit({ type: 'tool-call', callId, toolName, args: { piTool: toolName, rawInput: args } });
                break;
            }

            case 'tool_execution_update': {
                const callId = typeof msg.toolCallId === 'string' ? msg.toolCallId : '';
                const toolName = typeof msg.toolName === 'string' ? msg.toolName : 'tool';
                this.emit({
                    type: 'event',
                    name: 'tool-update',
                    payload: { callId, toolName, args: msg.args, partialResult: extractToolText(msg.partialResult) },
                });
                break;
            }

            case 'tool_execution_end': {
                const callId = typeof msg.toolCallId === 'string' ? msg.toolCallId : '';
                const toolName = typeof msg.toolName === 'string' ? msg.toolName : 'tool';
                const raw = msg.result as { isError?: boolean; truncated?: boolean; details?: { truncation?: { truncated?: boolean } } } | null;
                const output = extractToolText(msg.result);
                const cancelled = msg.cancelled === true || msg.status === 'cancelled' || msg.status === 'canceled';
                const isError = msg.isError === true || raw?.isError === true || cancelled;
                const truncated = msg.truncated === true || raw?.truncated === true || raw?.details?.truncation?.truncated === true;
                this.emit({
                    type: 'tool-result',
                    callId,
                    toolName,
                    result: isError || truncated ? {
                        text: typeof output === 'string' ? output : JSON.stringify(output) ?? (cancelled ? 'Cancelled' : ''),
                        isError, truncated, ...(cancelled ? { status: 'cancelled' } : {}),
                    } : output,
                });
                break;
            }

            case 'thinking_level_changed': {
                if (typeof msg.level === 'string') {
                    this.currentThinkingLevel = msg.level;
                    this.emitSessionConfigUpdate();
                }
                break;
            }

            case 'compaction_start':
                this.emit({ type: 'event', name: 'pi_notice', payload: { kind: 'compaction_start', reason: msg.reason } });
                break;

            case 'compaction_end':
                this.emit({ type: 'event', name: 'pi_notice', payload: { kind: 'compaction_end', aborted: msg.aborted, errorMessage: msg.errorMessage } });
                void this.refreshSessionStats();
                break;

            case 'auto_retry_start':
                this.emit({ type: 'event', name: 'pi_notice', payload: { kind: 'auto_retry_start', attempt: msg.attempt, maxAttempts: msg.maxAttempts, errorMessage: msg.errorMessage } });
                break;

            case 'auto_retry_end':
                if (msg.success === true && this.activePrompt) {
                    this.activePrompt.lastError = undefined;
                } else if (msg.success === false && typeof msg.finalError === 'string' && msg.finalError.trim() && this.activePrompt) {
                    this.activePrompt.lastError = msg.finalError.trim();
                }
                this.emit({ type: 'event', name: 'pi_notice', payload: { kind: 'auto_retry_end', success: msg.success, finalError: msg.finalError } });
                break;

            case 'agent_end': {
                void this.refreshSessionStats();
                if (Array.isArray(msg.messages)) {
                    for (let i = msg.messages.length - 1; i >= 0; i -= 1) {
                        const entry = msg.messages[i];
                        if (entry && typeof entry === 'object' && (entry as { role?: unknown }).role === 'assistant') {
                            this.recordAssistantMessageStatus(entry);
                            break;
                        }
                    }
                }
                if (this.activePrompt && msg.willRetry !== true) {
                    const p = this.activePrompt;
                    p.pendingOutcome = p.aborted
                        ? { stopReason: 'cancelled' }
                        : (p.lastError ? { stopReason: 'error', error: p.lastError } : { stopReason: 'end_turn' });
                }
                if (!this.supportsAgentSettled && msg.willRetry !== true) {
                    this.clearSettleTimers();
                    this.legacySettleTimer = setTimeout(() => {
                        this.legacySettleTimer = null;
                        void this.confirmSettled(false);
                    }, LEGACY_SETTLE_DELAY_MS);
                    this.legacySettleTimer.unref?.();
                }
                break;
            }

            // Pi's AgentSession may emit several agent_end events while retries,
            // compaction, queued messages, or extension agent_end handlers continue
            // the same logical run. `agent_settled` is its real idle boundary.
            case 'agent_settled': {
                this.clearSettleTimers();
                void this.confirmSettled(msg.aborted === true);
                break;
            }
        }
    }

    private async handleExtensionUiRequest(req: any): Promise<void> {
        const id = typeof req.id === 'string' ? req.id : '';
        const method = typeof req.method === 'string' ? req.method : '';

        // Fire-and-forget UI status/notification methods (no response expected by pi RPC, or safe no-op)
        if (method === 'notify' || method === 'setStatus' || method === 'setWidget' || method === 'setTitle' || method === 'set_editor_text') {
            this.emit({ type: 'event', name: `pi_ui_${method}`, payload: req });
            return;
        }

        const handler = this.options.permissionHandler;
        if (!handler || !id) {
            if (id) this.safeWriteUiResponse({ type: 'extension_ui_response', id, cancelled: true });
            return;
        }

        try {
            if (method === 'confirm') {
                const res = await handler.handleToolCall(id, 'PiConfirm', {
                    title: req.title,
                    message: req.message,
                });
                const confirmed = res.decision === 'approved' || res.decision === 'approved_for_session';
                this.safeWriteUiResponse({ type: 'extension_ui_response', id, confirmed });
                return;
            }
            if (method === 'select') {
                const options = Array.isArray(req.options) ? req.options.map(String) : [];
                const res = await handler.handleToolCall(id, 'AskUserQuestion', {
                    questions: [{
                        question: String(req.title ?? 'Select an option'),
                        header: 'Pi Extension',
                        options: options.map((label: string) => ({ label, description: '' })),
                        multiSelect: false,
                    }],
                });
                const answerVal = this.firstAnswerString(res);
                if ((res.decision === 'approved' || res.decision === 'approved_for_session') && answerVal !== null) {
                    this.safeWriteUiResponse({ type: 'extension_ui_response', id, value: answerVal });
                } else {
                    this.safeWriteUiResponse({ type: 'extension_ui_response', id, cancelled: true });
                }
                return;
            }
            if (method === 'input' || method === 'editor') {
                const res = await handler.handleToolCall(id, 'AskUserQuestion', {
                    questions: [{
                        question: String(req.title ?? (method === 'editor' ? 'Edit text' : 'Enter value')),
                        header: method === 'editor' ? 'Pi Editor' : 'Pi Input',
                        placeholder: req.placeholder ?? req.prefill ?? '',
                        options: [],
                        multiSelect: false,
                    }],
                });
                const answerVal = this.firstAnswerString(res);
                if ((res.decision === 'approved' || res.decision === 'approved_for_session') && answerVal !== null) {
                    this.safeWriteUiResponse({ type: 'extension_ui_response', id, value: answerVal });
                } else {
                    this.safeWriteUiResponse({ type: 'extension_ui_response', id, cancelled: true });
                }
                return;
            }
            this.safeWriteUiResponse({ type: 'extension_ui_response', id, cancelled: true });
        } catch (err) {
            logger.debug('[PiRpcBackend] extension UI handler failed:', err);
            this.safeWriteUiResponse({ type: 'extension_ui_response', id, cancelled: true });
        }
    }

    private firstAnswerString(res: unknown): string | null {
        const answers = (res as { answers?: Record<string, unknown> } | null)?.answers;
        if (answers && typeof answers === 'object') {
            for (const val of Object.values(answers)) {
                if (typeof val === 'string') return val;
            }
        }
        return null;
    }

    private safeWriteUiResponse(payload: Record<string, unknown>): void {
        try {
            this.writeJson(payload);
        } catch {
            // Process already exited.
        }
    }

    /** Unlike the selector's placeholder, this only comes from get_state / set_model. */
    get confirmedModel(): string | null { return this.currentModelKey; }

    private emitSessionConfigUpdate(): void {
        const configOptions: Array<Record<string, unknown>> = [];
        if (this.availableModels.length > 0) {
            configOptions.push({
                id: 'model',
                type: 'select',
                category: 'model',
                name: 'Model',
                currentValue: this.currentModelKey ?? `${this.availableModels[0].provider}/${this.availableModels[0].id}`,
                options: this.availableModels.map((m) => ({
                    value: `${m.provider}/${m.id}`,
                    name: m.name || m.id,
                    description: m.provider,
                })),
            });
        }
        if (this.availableThinkingLevels.length > 0) {
            configOptions.push({
                id: 'thought_level',
                type: 'select',
                category: 'thought_level',
                name: 'Thinking Level',
                currentValue: this.currentThinkingLevel ?? 'medium',
                options: this.availableThinkingLevels.map((lvl) => ({
                    value: lvl,
                    name: lvl,
                })),
            });
        }
        if (configOptions.length > 0) {
            this.emit({
                type: 'event',
                name: 'config_options_update',
                payload: { configOptions },
            });
        }
        // B-1060: publish commands in the bare array shape runAcp expects (`available_commands`),
        // and include built-in `compact` (which Pi's `get_commands` omits even though native RPC
        // supports the `compact` command) so routeAcpUserText never rejects `/compact`.
        const advertisedCommands = this.availableCommands.map((c) => ({
            name: c.name,
            description: c.description,
        }));
        if (!advertisedCommands.some((c) => c.name === 'compact')) {
            advertisedCommands.push({ name: 'compact', description: 'Compact conversation context' });
        }
        this.emit({
            type: 'event',
            name: 'available_commands',
            payload: advertisedCommands,
        });
        this.emit({
            type: 'event',
            name: 'session_config_update',
            payload: {
                configOptions,
                slashCommands: this.availableCommands.map((c) => c.name),
            },
        });
    }

    private async refreshMetadata(): Promise<void> {
        const [state, modelsRes, levelsRes, commandsRes] = await Promise.allSettled([
            this.sendCommand<any>({ type: 'get_state' }),
            this.sendCommand<{ models?: any[] }>({ type: 'get_available_models' }),
            this.sendCommand<{ levels?: string[] }>({ type: 'get_available_thinking_levels' }),
            this.sendCommand<{ commands?: any[] }>({ type: 'get_commands' }),
        ]);

        // B-1060: get_state is mandatory — never swallow a dead child process during startup.
        if (state.status === 'rejected') {
            throw state.reason instanceof Error ? state.reason : new Error(String(state.reason));
        }
        if (state.value) {
            if (typeof state.value.sessionId === 'string') this.sessionId = state.value.sessionId;
            if (typeof state.value.sessionFile === 'string') this.sessionFile = state.value.sessionFile;
            if (state.value.model?.provider && state.value.model?.id) {
                this.currentModelKey = `${state.value.model.provider}/${state.value.model.id}`;
            }
            if (typeof state.value.thinkingLevel === 'string') {
                this.currentThinkingLevel = state.value.thinkingLevel;
            }
        }
        if (modelsRes.status === 'fulfilled' && Array.isArray(modelsRes.value?.models)) {
            this.availableModels = modelsRes.value.models
                .filter((m) => m && typeof m.provider === 'string' && typeof m.id === 'string')
                .map((m) => ({ provider: m.provider, id: m.id, name: m.name, contextWindow: m.contextWindow, reasoning: m.reasoning === true }));
        }
        if (levelsRes.status === 'fulfilled' && Array.isArray(levelsRes.value?.levels)) {
            this.availableThinkingLevels = levelsRes.value.levels.filter((l): l is string => typeof l === 'string');
        } else if (levelsRes.status === 'rejected') {
            this.availableThinkingLevels = fallbackThinkingLevels(state.value?.model);
        }
        if (commandsRes.status === 'fulfilled' && Array.isArray(commandsRes.value?.commands)) {
            this.availableCommands = commandsRes.value.commands
                .filter((c) => c && typeof c.name === 'string')
                .map((c) => ({ name: c.name, description: c.description, source: c.source }));
        }
        this.emitSessionConfigUpdate();
    }

    async refreshSessionStats(): Promise<any | null> {
        try {
            const stats = await this.sendCommand<any>({ type: 'get_session_stats' }, 5_000);
            if (stats && typeof stats === 'object') {
                const tokens = stats.tokens ?? {};
                this.emit({
                    type: 'token-count',
                    usageScope: 'session',
                    inputTokens: tokens.input ?? 0,
                    outputTokens: tokens.output ?? 0,
                    cacheReadTokens: tokens.cacheRead ?? 0,
                    cacheWriteTokens: tokens.cacheWrite ?? 0,
                    totalTokens: tokens.total ?? 0,
                    costUsd: stats.cost ?? 0,
                });
            }
            return stats ?? null;
        } catch {
            return null;
        }
    }

    private teardownCurrentChild(): void {
        this.clearSettleTimers();
        for (const [id, req] of this.pending.entries()) {
            clearTimeout(req.timer);
            this.pending.delete(id);
        }
        const proc = this.child;
        this.child = null;
        if (proc && !proc.killed) {
            try {
                stopProcessGracefully(proc);
            } catch {
                killProcessTree(proc);
            }
        }
    }

    async startSession(_initialPrompt?: string, options?: StartSessionOptions): Promise<StartSessionResult> {
        this.disposed = false;
        this.sessionId = null;
        this.sessionFile = null;
        this.currentModelKey = null;
        this.currentThinkingLevel = null;

        const requestedLoad = options?.loadSessionId;
        if (requestedLoad) {
            const checkExists = this.options.fileExists ?? (this.options.spawnProcess ? (() => true) : existsSync);
            if (isAbsoluteSessionPath(requestedLoad) && !checkExists(requestedLoad)) {
                this.spawnChild(undefined);
                await this.refreshMetadata();
                const id = this.sessionId ?? randomUUID();
                this.sessionId = id;
                return {
                    sessionId: id,
                    agentSessionId: this.sessionFile ?? id,
                    resumed: 'fresh',
                    loadFailure: `Session file not found: ${requestedLoad}`,
                };
            }
            this.suppressingLoadExit = true;
            try {
                this.spawnChild(requestedLoad);
                await this.refreshMetadata();
                this.suppressingLoadExit = false;
                const id = this.sessionId ?? randomUUID();
                this.sessionId = id;
                return {
                    sessionId: id,
                    agentSessionId: this.sessionFile ?? id,
                    resumed: 'loaded',
                };
            } catch (loadErr) {
                this.suppressingLoadExit = false;
                const loadFailure = loadErr instanceof Error ? loadErr.message : String(loadErr);
                logger.debug('[PiRpcBackend] Failed to reopen session; starting fresh:', loadFailure);
                this.teardownCurrentChild();
                this.spawnChild(undefined);
                await this.refreshMetadata();
                const id = this.sessionId ?? randomUUID();
                this.sessionId = id;
                return {
                    sessionId: id,
                    agentSessionId: this.sessionFile ?? id,
                    resumed: 'fresh',
                    loadFailure,
                };
            }
        }

        this.spawnChild(undefined);
        await this.refreshMetadata();
        const id = this.sessionId ?? randomUUID();
        this.sessionId = id;
        return {
            sessionId: id,
            agentSessionId: this.sessionFile ?? id,
        };
    }

    async sendPrompt(_sessionId: SessionId, prompt: string, attachments?: PendingAttachment[]): Promise<PromptOutcome> {
        const images = attachmentsToPiImages(attachments);
        return new Promise<PromptOutcome>((resolve, reject) => {
            const active = { resolve, reject, aborted: false, sawAgentStart: false };
            this.activePrompt = active;
            this.sendCommand<{ disposition?: string }>({
                type: 'prompt',
                message: prompt,
                ...(images.length > 0 ? { images } : {}),
            }).then((data) => {
                if (this.activePrompt !== active) return;
                // Pi >= 1.10.0 reports { disposition: 'handled' } when an extension command
                // or input hook handled the prompt without launching an agent run.
                if (data?.disposition === 'handled') {
                    if (!this.processing && !active.sawAgentStart) {
                        this.finalizeSettled();
                    }
                    return;
                }
                // Pi < 1.10.0 returns no disposition. If no agent_start arrives shortly,
                // probe get_state once so handled extension commands never hang forever.
                if (data?.disposition === undefined && !this.processing && !active.sawAgentStart) {
                    this.clearPromptIdleProbe();
                    this.promptIdleProbeTimer = setTimeout(() => {
                        this.promptIdleProbeTimer = null;
                        if (this.activePrompt === active && !this.processing && !active.sawAgentStart) {
                            void this.confirmSettled(false);
                        }
                    }, LEGACY_SETTLE_DELAY_MS);
                    this.promptIdleProbeTimer.unref?.();
                }
            }).catch((err) => {
                if (this.activePrompt === active) {
                    this.clearPromptIdleProbe();
                    this.activePrompt = null;
                    active.reject(err instanceof Error ? err : new Error(String(err)));
                }
            });
        });
    }

    /** B-1017: Native pi RPC `steer` — works mid-turn AND supports image attachments. */
    async steer(message: string, attachments?: PendingAttachment[]): Promise<void> {
        const images = attachmentsToPiImages(attachments);
        await this.sendCommand({
            type: 'steer',
            message,
            ...(images.length > 0 ? { images } : {}),
        });
    }

    /** B-1017: Native pi RPC `follow_up` — queues after current turn completes, supports images. */
    async followUp(message: string, attachments?: PendingAttachment[]): Promise<void> {
        const images = attachmentsToPiImages(attachments);
        await this.sendCommand({
            type: 'follow_up',
            message,
            ...(images.length > 0 ? { images } : {}),
        });
    }

    async cancel(_sessionId: SessionId): Promise<void> {
        if (this.activePrompt) this.activePrompt.aborted = true;
        await this.sendCommand({ type: 'abort' }, 10_000).catch(() => undefined);
    }

    async setSessionModel(modelSpec: string): Promise<boolean> {
        const { provider, modelId, thinking } = splitPiModelSpec(modelSpec);
        const targetProvider = provider ?? this.availableModels.find((m) => m.id === modelId)?.provider;
        if (!targetProvider) return false;
        await this.sendCommand({ type: 'set_model', provider: targetProvider, modelId });
        this.currentModelKey = `${targetProvider}/${modelId}`;
        // Refresh available thinking levels AND actual effective thinkingLevel after model switch.
        const [levelsRes, stateRes] = await Promise.allSettled([
            this.sendCommand<{ levels?: string[] }>({ type: 'get_available_thinking_levels' }, 5_000),
            this.sendCommand<{ thinkingLevel?: string; model?: { reasoning?: unknown } }>({ type: 'get_state' }, 5_000),
        ]);
        if (levelsRes.status === 'fulfilled' && Array.isArray(levelsRes.value?.levels)) {
            this.availableThinkingLevels = levelsRes.value.levels.filter((l): l is string => typeof l === 'string');
        } else if (levelsRes.status === 'rejected') {
            const matched = this.availableModels.find((m) => m.provider === targetProvider && m.id === modelId);
            this.availableThinkingLevels = fallbackThinkingLevels(
                stateRes.status === 'fulfilled' && stateRes.value?.model ? stateRes.value.model : matched,
            );
        }
        if (stateRes.status === 'fulfilled' && typeof stateRes.value?.thinkingLevel === 'string') {
            this.currentThinkingLevel = stateRes.value.thinkingLevel;
        }
        if (thinking) {
            await this.setThinkingLevel(thinking).catch(() => undefined);
        }
        this.emitSessionConfigUpdate();
        return true;
    }

    async setThinkingLevel(level: string): Promise<boolean> {
        await this.sendCommand({ type: 'set_thinking_level', level });
        // B-1060: Pi silently clamps unsupported thinking levels (e.g. non-reasoning models → 'off')
        // without emitting thinking_level_changed when the effective value did not change. Read back
        // the real effective level so Web metadata never advertises a clamped-away level.
        let effective = level;
        try {
            const state = await this.sendCommand<{ thinkingLevel?: string }>({ type: 'get_state' }, 5_000);
            if (typeof state?.thinkingLevel === 'string') effective = state.thinkingLevel;
        } catch { /* fallback to requested level when probe unavailable */ }
        this.currentThinkingLevel = effective;
        this.emitSessionConfigUpdate();
        return true;
    }

    async setSessionConfigOption(configId: string, value: string): Promise<boolean> {
        if (configId === 'model') return this.setSessionModel(value);
        if (configId === 'thought_level') return this.setThinkingLevel(value);
        return false;
    }

    async setSessionMode(modeId: string): Promise<boolean> {
        return this.setThinkingLevel(modeId);
    }

    async compact(customInstructions?: string): Promise<unknown> {
        return this.sendCommand({
            type: 'compact',
            ...(customInstructions ? { customInstructions } : {}),
        }, 120_000);
    }

    async fork(entryId: string): Promise<{ text: string; cancelled: boolean }> {
        const res = await this.sendCommand<{ text: string; cancelled: boolean }>({ type: 'fork', entryId });
        await this.refreshMetadata();
        return res;
    }

    async getForkMessages(): Promise<Array<{ entryId: string; text: string }>> {
        const res = await this.sendCommand<{ messages?: Array<{ entryId: string; text: string }> }>({ type: 'get_fork_messages' });
        return Array.isArray(res?.messages) ? res.messages : [];
    }

    async getTree(): Promise<{ tree: unknown[]; leafId: string | null }> {
        const res = await this.sendCommand<{ tree?: unknown[]; leafId?: string | null }>({ type: 'get_tree' });
        return { tree: Array.isArray(res?.tree) ? res.tree : [], leafId: res?.leafId ?? null };
    }

    async dispose(): Promise<void> {
        this.disposed = true;
        this.failAllPending(new Error('PiRpcBackend disposed'));
        const proc = this.child;
        this.child = null;
        if (proc && !proc.killed) {
            try {
                stopProcessGracefully(proc);
            } catch {
                killProcessTree(proc);
            }
        }
    }
}
