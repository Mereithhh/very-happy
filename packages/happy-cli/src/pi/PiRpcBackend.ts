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
import { PI_AGENT_SETTLED_MIN_VERSION, splitPiModelSpec, supportsPiAgentSettled } from './piNativeArgs';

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
    private availableModels: Array<{ provider: string; id: string; name?: string; contextWindow?: number }> = [];
    private availableThinkingLevels: string[] = [];
    private availableCommands: Array<{ name: string; description?: string; source?: string }> = [];
    private activePrompt: {
        resolve: (outcome: PromptOutcome) => void;
        reject: (err: Error) => void;
        aborted: boolean;
        lastError?: string;
        pendingOutcome?: PromptOutcome;
    } | null = null;
    private processing = false;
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

    private finalizeSettled(): void {
        this.processing = false;
        const aborted = this.settledAborted;
        this.settledAborted = false;
        if (this.activePrompt) {
            const prompt = this.activePrompt;
            this.activePrompt = null;
            prompt.resolve(aborted || prompt.aborted
                ? { stopReason: 'cancelled' }
                : (prompt.pendingOutcome ?? { stopReason: prompt.lastError ? 'error' : 'end_turn' }));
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

    private ensureAgentSettledProtocol(command: string, env: NodeJS.ProcessEnv): void {
        // Injected child processes are test doubles unless they explicitly opt into probing.
        if (this.options.spawnProcess && !this.options.resolveVersion) return;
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
        if (!output || !supportsPiAgentSettled(output)) {
            throw new Error(`Native pi RPC requires pi >= ${PI_AGENT_SETTLED_MIN_VERSION} (agent_settled). Upgrade pi or set HAPPY_PI_BACKEND=acp.`);
        }
    }

    private spawnChild(loadSessionId?: string): ChildProcess {
        const { command, env } = this.commandAndEnv();
        this.ensureAgentSettledProtocol(command, env);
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
            this.handleStdoutChunk(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
        });
        proc.stderr?.on('data', (chunk: Buffer | string) => {
            const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
            this.stderrRing = appendStderrRing(this.stderrRing, text, 4000);
            if (this.options.verbose) logger.debug(`[pi-rpc stderr] ${text.trim()}`);
        });
        proc.on('error', (err) => {
            const detail = err.message;
            this.emit({ type: 'status', status: 'error', detail });
            this.failAllPending(new Error(detail));
        });
        proc.on('exit', (code, signal) => {
            if (this.disposed) return;
            const tail = readableStderrTail(this.stderrRing);
            const exitErr = agentExitError('pi', code, signal, tail);
            this.failAllPending(exitErr);
            this.emit({ type: 'status', status: 'error', detail: exitErr.message });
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
            throw new Error('pi RPC process stdin is not writable');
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
                this.settledProbeGeneration += 1;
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
                } else if (ev.type === 'error' && typeof ev.error?.errorMessage === 'string' && this.activePrompt) {
                    this.activePrompt.lastError = ev.error.errorMessage;
                }
                break;
            }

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
                this.emit({ type: 'event', name: 'pi_notice', payload: { kind: 'auto_retry_end', success: msg.success, finalError: msg.finalError } });
                break;

            case 'agent_end': {
                void this.refreshSessionStats();
                if (this.activePrompt && msg.willRetry !== true) {
                    const p = this.activePrompt;
                    const stopReason = p.aborted ? 'cancelled' : (p.lastError ? 'error' : 'end_turn');
                    p.pendingOutcome = { stopReason };
                }
                break;
            }

            // Pi's AgentSession may emit several agent_end events while retries,
            // compaction, queued messages, or extension agent_end handlers continue
            // the same logical run. `agent_settled` is its real idle boundary.
            case 'agent_settled': {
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
        if (this.availableCommands.length > 0) {
            this.emit({
                type: 'event',
                name: 'available_commands_update',
                payload: {
                    availableCommands: this.availableCommands.map((c) => ({
                        name: c.name,
                        description: c.description,
                    })),
                },
            });
        }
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

        if (state.status === 'fulfilled' && state.value) {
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
                .map((m) => ({ provider: m.provider, id: m.id, name: m.name, contextWindow: m.contextWindow }));
        }
        if (levelsRes.status === 'fulfilled' && Array.isArray(levelsRes.value?.levels)) {
            this.availableThinkingLevels = levelsRes.value.levels.filter((l): l is string => typeof l === 'string');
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

    async startSession(_initialPrompt?: string, options?: StartSessionOptions): Promise<StartSessionResult> {
        this.disposed = false;
        this.spawnChild(options?.loadSessionId);
        await this.refreshMetadata();
        const id = this.sessionId ?? randomUUID();
        this.sessionId = id;
        return {
            sessionId: id,
            agentSessionId: this.sessionFile ?? id,
            ...(options?.loadSessionId ? { resumed: 'loaded' as const } : {}),
        };
    }

    async sendPrompt(_sessionId: SessionId, prompt: string, attachments?: PendingAttachment[]): Promise<PromptOutcome> {
        const images = attachmentsToPiImages(attachments);
        return new Promise<PromptOutcome>((resolve, reject) => {
            this.activePrompt = { resolve, reject, aborted: false };
            this.sendCommand({
                type: 'prompt',
                message: prompt,
                ...(images.length > 0 ? { images } : {}),
            }).catch((err) => {
                if (this.activePrompt) {
                    const p = this.activePrompt;
                    this.activePrompt = null;
                    p.reject(err instanceof Error ? err : new Error(String(err)));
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
        // Refresh available thinking levels for the newly selected model!
        try {
            const levelsRes = await this.sendCommand<{ levels?: string[] }>({ type: 'get_available_thinking_levels' }, 5_000);
            if (Array.isArray(levelsRes?.levels)) {
                this.availableThinkingLevels = levelsRes.levels.filter((l): l is string => typeof l === 'string');
            }
        } catch { /* ignore */ }
        if (thinking) {
            await this.setThinkingLevel(thinking).catch(() => undefined);
        }
        this.emitSessionConfigUpdate();
        return true;
    }

    async setThinkingLevel(level: string): Promise<boolean> {
        await this.sendCommand({ type: 'set_thinking_level', level });
        this.currentThinkingLevel = level;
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
