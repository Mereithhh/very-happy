import { isOrgPersonalPromptSuppressed } from '@/skill/discovery';
import type { RuntimeQuery } from './runtimeControls';
import { promptIdentity, shouldHoldNonUser } from './nonUserPrompt';
import type { SideQuestionLiveAsk, SideQuestionLiveResponse } from './sideQuestion';
import { EnhancedMode } from "./loop";
import { query, type QueryOptions, type SDKMessage, type SDKResultMessage, type SDKSystemMessage, AbortError, SDKUserMessage } from '@/claude/sdk'
import type { MessageParam } from '@anthropic-ai/sdk/resources'
import { mapToClaudeMode } from "./utils/permissionMode";
import { claudeCheckSession, resolveClaudeTranscriptFile } from "./utils/claudeCheckSession";
import { parseClaudeRemoteArgs, resolveClaudeExecutable } from './remoteArgs';
import { join, relative, resolve, isAbsolute, sep } from 'node:path';
import { realpath } from 'node:fs/promises';
import { parseSpecialCommand } from "@/parsers/specialCommands";
import { promptText } from './messageRelaunch';
import { logger } from "@/lib";
import { QUERY_RECYCLE_NOTICE, queryRecycleReason } from './utils/remoteQueryRecycle';
import { PushableAsyncIterable } from "@/utils/PushableAsyncIterable";
import { getProjectPath } from "./utils/path";
import { awaitFileExist } from "@/modules/watcher/awaitFileExist";
import { resolveClaudeSystemPrompt } from "./utils/systemPrompt";
import type { CanUseTool, OnElicitation, OnUserDialog, PermissionResult } from "./sdk/types";
import { compactOutcomeEvent, readCompactStatus, type ClaudeCompactStatus } from './compactOutcome';
import type { JsRuntime } from "./runClaude";
import { contentLogMetadata } from '@/utils/contentLogMetadata';
import type { ClaudeSdkMetadata } from './claudeSdkMetadata';
import { modelSwitchFailureNotice, modelTarget, needsModelSwitch } from './claudeLiveModel';
import { liveModelTarget, readClaudeRunFacts, type ClaudeRunFacts } from './claudeRunFacts';
import { formatClaudeTimingLine, type ClaudeTurnMarks } from './claudeTiming';
import { decideWarmAdoption, formatPrewarmLine, type ClaudePrewarmLease, type WarmAdoptionDecision } from './claudePrewarm';
import { TimeoutError, withTimeout } from './utils/withTimeout';
import { createClaudeTurnTracker, readClaudeSessionState } from './claudeTurnEnd';
import { retiredModelFrom, retiredModelNotice, type RetiredModels } from './claudeRetiredModel';
import { LONG_CONTEXT_FALLBACK_EVENT_KIND, LONG_CONTEXT_INTERRUPTED_EVENT_KIND, LONG_CONTEXT_MARKER, LONG_CONTEXT_REFUSED_EVENT_KIND } from '@slopus/happy-wire';
import { longContextExplicitNotice, longContextFallbackNotice, longContextInterruptedNotice, longContextRejectionFrom, type LongContextPolicy, type LongContextRejection } from './claudeLongContext';
import {
    createClaudeCommandTracker,
    INTERRUPT_CANCEL_QUEUED_CAPABILITY,
    MSG_LIFECYCLE_CAPABILITY,
    readClaudeCommandLifecycle,
    type ClaudeInterruptReceipt,
    type ClaudeUnconfirmedCommand,
} from './claudeCommandLifecycle';
import { conversationEnvOverride } from '@/modelTagging/conversationBaseUrl';

type Query = ReturnType<typeof query>;

/** B-634 ②: what a tracked user message carried, so an unconfirmed one can be sent again. */
export type ClaudeSentCommand = { message: MessageParam['content']; mode: EnhancedMode };

/** B-631: budget for the in-place model switch before the next prompt (Orca's default control deadline). */
const SET_MODEL_TIMEOUT_MS = 30_000;

const PROMPT_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Only a real UUID may become a transcript uuid; anything else keeps Claude's own. */
function promptUuid(uuid: string | undefined): { uuid?: SDKUserMessage['uuid'] } {
    return uuid && PROMPT_UUID_RE.test(uuid) ? { uuid: uuid as SDKUserMessage['uuid'] } : {};
}

export async function claudeRemote(opts: {

    // Fixed parameters
    sessionId: string | null,
    path: string,
    mcpServers?: Record<string, any>,
    claudeEnvVars?: Record<string, string>,
    claudeArgs?: string[],
    allowedTools: string[],
    additionalDirectories?: string[],
    /** B-916c: main agent gate 1 — runs before every tool call, in every permission mode. */
    preToolUseHook?: (input: any) => Promise<any>,
    /** B-924d: main agent only — appended after Very Happy's system prompt (who said what). */
    extraSystemPrompt?: string,
    signal?: AbortSignal,
    canCallTool: (toolName: string, input: unknown, mode: EnhancedMode, options: Parameters<CanUseTool>[2]) => Promise<PermissionResult>,
    onElicitation?: OnElicitation,
    onUserDialog?: OnUserDialog,
    /** Called when the Query object is ready — exposes live query controls. */
    onQueryReady?: (query: RuntimeQuery & {
        setPermissionMode: (mode: string) => Promise<void>;
        /** Live model switch; rejects on an alias Claude Code does not know. */
        setModel: (model?: string) => Promise<void>;
        interrupt: () => Promise<void>;
        /** `localKey` (B-631) becomes the steer's transcript uuid when it is a real UUID. */
        /** B-940: `synthetic` — another session's message, pushed as non-user (nonUserPrompt.ts). */
        steer: (message: MessageParam['content'], mode: EnhancedMode, localKey?: string, synthetic?: boolean) => void;
        /**
         * B-940b: localIds of the messages this Query took from the launcher
         * but has not pushed to Claude Code (a session message held behind
         * Claude Code's own turn, a pull still in hand) — an exiting process
         * hands them to the next wrapper.
         */
        undeliveredSourceIds: () => string[];
        /** B-482: Claude Code's own `/btw` — a `side_question` control request answered in-process from live messages. */
        sideQuestion: SideQuestionLiveAsk;
    }) => void,
    /** Path to temporary settings file with SessionStart hook (required for session tracking) */
    hookSettingsPath: string,
    /** JavaScript runtime to use for spawning Claude Code (default: 'node') */
    jsRuntime?: JsRuntime,

    // Dynamic parameters
    /**
     * `enqueuedAt` (optional) only feeds the B-515 timing log. `uuid` (B-528)
     * becomes the prompt's transcript uuid so a web edit/delete can find it.
     */
    nextMessage: () => Promise<{ message: MessageParam['content'], mode: EnhancedMode, enqueuedAt?: number, uuid?: string, /** B-940: another session's message (nonUserPrompt.ts). */ synthetic?: boolean, /** B-940b: the server localIds behind this prompt (opaque here). */ sourceIds?: string[] } | null>,
    /**
     * B-940b (QA-T P3): the owner has a message waiting that this Query can
     * take now — it runs before a held session message, which waits for the
     * next turn end instead.
     */
    ownerWaiting?: () => boolean,
    onReady: (result?: SDKResultMessage) => void,
    isAborted: (toolCallId: string) => boolean,

    // Callbacks
    onSessionFound: (id: string) => void,
    onThinkingChange?: (thinking: boolean) => void,
    onMessage: (message: SDKMessage) => void,
    /** B-1015: Whether sandbox isolation is enabled (passed to SDK `sandbox` in Remote mode). */
    sandboxEnabled?: boolean,
    /** B-1018: Hinted transcript paths for sessions that entered a native worktree. */
    transcriptPathHints?: { get(id: string): string | undefined },
    /** B-1015: Sub-agent token-level partials, kept separate from the main draft channel. */
    onSubagentStreamFrame?: (frame: { type: 'stream_event'; parentToolUseId: string; event: unknown }) => void,
    /** B-309: token-level partials and progress frames, split off BEFORE
     *  onMessage. They are relayed live on a bypass channel and must never
     *  reach the persisted transcript — see streamRelay.ts. */
    onStreamFrame?: (message: import('./streamRelay').StreamRelayInput) => void,
    /** `kind` tags a structured event the web renders itself (B-883b). */
    onCompletionEvent?: (message: string, kind?: string) => void,
    /** B-276: the turn ended with an auth failure that poisons this Query. */
    onAuthFailure?: (reason: string) => void,
    onSessionReset?: () => void,
    onSDKMetadata?: (metadata: ClaudeSdkMetadata) => void,
    /** B-849b: effort really sent + the settings.json model, read after every system/init. */
    onRunFacts?: (facts: ClaudeRunFacts) => void,
    /** B-631: uuid-stamped user messages (prompts, steers) Claude Code confirmed it never read — a Stop swept them; the launcher tombstones them (B-332). */
    onCommandsDropped?: (uuids: string[]) => void,
    /**
     * B-634 ②: uuid-stamped messages this Query handed to Claude Code that it
     * never confirmed (`command_lifecycle started`) before the Query ended —
     * only reported when the CLI emits lifecycle frames at all. `aborted`: the
     * launcher's abort (Stop / exit / switch) ended it, not a fault.
     */
    onCommandsUnconfirmed?: (commands: ClaudeUnconfirmedCommand<ClaudeSentCommand>[], context: { aborted: boolean }) => void,
    /**
     * B-853: a message `nextMessage` handed over after this Query's input had
     * already closed (it ended for a relaunch, or the Query itself ended while
     * the pull or the model switch was in flight). It never reached Claude
     * Code; the launcher owns it again and must run it in the next launch or
     * tombstone it — never drop it.
     */
    onUndeliveredMessage?: (message: { message: MessageParam['content'], mode: EnhancedMode, enqueuedAt?: number, uuid?: string, synthetic?: boolean, sourceIds?: string[] }) => void,
    /** B-939c: these prompts' localIds were just pushed to Claude Code (initial, next, steer) — the point B-940b counts as handed. */
    onPromptPushed?: (sourceIds: string[]) => void,
    /** B-634 ③: session-scoped retired model ids; a message asking for one runs on the default. */
    retiredModels?: RetiredModels,
    /** B-883b: the provider refused a `[1m]` request — remember it, and retry once on the plain id when following latest. */
    longContext?: LongContextPolicy,
    /**
     * B-515: start a warm Query with this lease's predicted mode BEFORE the
     * first message; adopted when the first message matches, closed otherwise.
     * Only passed for a fresh session's first launch (claudePrewarm.ts).
     */
    prewarm?: ClaudePrewarmLease,
    /**
     * The start-up args (`--resume <id>` / `--continue`) were acted on: a
     * Claude process now runs on them, or `/clear` deliberately dropped them.
     * Never called when the launch ends before that (no message, or the first
     * message was parked for a relaunch) — the launcher must keep them for the
     * launch that does start Claude, or that one opens an empty conversation.
     */
    onStartArgsUsed?: () => void,
}) {

    // Check if session is valid
    let startFrom = opts.sessionId;
    if (opts.sessionId && !claudeCheckSession(opts.sessionId, opts.path, opts.transcriptPathHints)) {
        startFrom = null;
    }

    // B-1015: Extract native CLI flags that Remote mode previously dropped.
    const parsedRemoteArgs = parseClaudeRemoteArgs(opts.claudeArgs, { env: { ...process.env, ...opts.claudeEnvVars } });
    const resolvedClaudeExecutable = resolveClaudeExecutable(parsedRemoteArgs.claudeExecutable);
    
    // Extract --resume from claudeArgs if present (for first spawn)
    if (!startFrom && opts.claudeArgs) {
        for (let i = 0; i < opts.claudeArgs.length; i++) {
            if (opts.claudeArgs[i] === '--resume') {
                // Check if next arg exists and looks like a session ID
                if (i + 1 < opts.claudeArgs.length) {
                    const nextArg = opts.claudeArgs[i + 1];
                    // If next arg doesn't start with dash and contains dashes, it's likely a UUID
                    if (!nextArg.startsWith('-') && nextArg.includes('-')) {
                        startFrom = nextArg;
                        logger.debug(`[claudeRemote] Found --resume with session ID: ${startFrom}`);
                        break;
                    } else {
                        // Just --resume without UUID - SDK doesn't support this
                        logger.debug('[claudeRemote] Found --resume without session ID - not supported in remote mode');
                        break;
                    }
                } else {
                    // --resume at end of args - SDK doesn't support this
                    logger.debug('[claudeRemote] Found --resume without session ID - not supported in remote mode');
                    break;
                }
            }
        }
    }

    // Set environment variables for Claude Code SDK
    if (opts.claudeEnvVars) {
        Object.entries(opts.claudeEnvVars).forEach(([key, value]) => {
            process.env[key] = value;
        });
    }

    // Track thinking state
    let thinking = false;
    const updateThinking = (newThinking: boolean) => {
        if (thinking !== newThinking) {
            thinking = newThinking;
            logger.debug(`[claudeRemote] Thinking state changed to: ${thinking}`);
            if (opts.onThinkingChange) {
                opts.onThinkingChange(thinking);
            }
        }
    };

    // B-631: when a turn is over (claudeTurnEnd.ts) and which user messages a
    // Stop swept before the model read them (claudeCommandLifecycle.ts).
    // Declared before the Query controls below close over them.
    const turn = createClaudeTurnTracker();
    const commandTracker = createClaudeCommandTracker<ClaudeSentCommand>();
    /** Protocol capabilities from the latest system/init — an open set; feature-detect, never version-sniff. */
    let cliCapabilities = new Set<string>();
    const reportDroppedCommands = (uuids: string[]) => {
        if (uuids.length === 0) return;
        logger.debug(`[claudeRemote] ${uuids.length} user message(s) were never read by Claude Code: ${uuids.join(', ')}`);
        opts.onCommandsDropped?.(uuids);
    };

    let callbackDepth = 0;
    const guardCallback = <T extends (...args:any[])=>Promise<any>>(callback:T):T => (async (...args:Parameters<T>) => {
        callbackDepth++;
        try { return await callback(...args); } finally { setImmediate(()=>{callbackDepth--;}); }
    }) as T;

    // The mode canCallTool enforces. A warm Query is created with the
    // predicted mode and moves to the first message's mode on adoption.
    let mode: EnhancedMode = opts.prewarm?.mode ?? { permissionMode: 'default' };

    // Everything query() fixes at creation, from ONE mode. The cold path and
    // the warm Query both come through here — see claudePrewarm.ts.
    const buildSdkOptions = (creationMode: EnhancedMode, io: { settingsPath: string; abort?: AbortSignal }): QueryOptions => {
        const baseHappySystemPrompt = resolveClaudeSystemPrompt();
        const happySystemPrompt = [baseHappySystemPrompt, opts.extraSystemPrompt].filter(Boolean).join('\n\n');
        const effectiveMcpProfile = creationMode.mcpProfile ?? parsedRemoteArgs.mcpProfile ?? 'full';
        const nativeClean = effectiveMcpProfile === 'none';
        const mergedAdditionalDirs = [...new Set([
            ...(opts.additionalDirectories ?? []),
            ...parsedRemoteArgs.additionalDirectories,
            ...(creationMode.additionalDirectories ?? []),
        ])];
        const sdkOptions: QueryOptions = {
            cwd: opts.path,
            resume: startFrom ?? undefined,
            mcpServers: nativeClean ? undefined : opts.mcpServers,
            permissionMode: mapToClaudeMode(creationMode.permissionMode),
            // This is only the SDK safety opt-in; permissionMode/canUseTool still
            // enforce the selected policy. It must be enabled at Query creation so
            // a later explicit live switch to bypassPermissions can succeed.
            allowDangerouslySkipPermissions: true,
            model: creationMode.model,
            fallbackModel: creationMode.fallbackModel ?? parsedRemoteArgs.fallbackModel,
            customSystemPrompt: creationMode.customSystemPrompt
                ? (nativeClean || !happySystemPrompt ? creationMode.customSystemPrompt : creationMode.customSystemPrompt + '\n\n' + happySystemPrompt)
                : undefined,
            // An undefined SDK systemPrompt means empty, not the Claude Code preset.
            useClaudeCodePreset: !nativeClean && isOrgPersonalPromptSuppressed(),
            appendSystemPrompt: nativeClean || !happySystemPrompt
                ? creationMode.appendSystemPrompt
                : (creationMode.appendSystemPrompt ? creationMode.appendSystemPrompt + '\n\n' + happySystemPrompt : happySystemPrompt),
            allowedTools: nativeClean
                ? creationMode.allowedTools
                : (creationMode.allowedTools ? creationMode.allowedTools.concat(opts.allowedTools) : opts.allowedTools),
            additionalDirectories: mergedAdditionalDirs.length > 0 ? mergedAdditionalDirs : undefined,
            disallowedTools: creationMode.disallowedTools,
            // 'block': a failed gate callback blocks the call instead of letting it through.
            hooks: opts.preToolUseHook ? { PreToolUse: [{ hooks: [opts.preToolUseHook], onFailure: 'block' }] } : undefined,
            effort: creationMode.effort ?? parsedRemoteArgs.effort,
            pathToClaudeCodeExecutable: resolvedClaudeExecutable,
            agent: parsedRemoteArgs.agent,
            agents: parsedRemoteArgs.agents,
            plugins: parsedRemoteArgs.plugins.length > 0 ? parsedRemoteArgs.plugins : undefined,
            betas: parsedRemoteArgs.betas.length > 0 ? parsedRemoteArgs.betas : undefined,
            maxBudgetUsd: parsedRemoteArgs.maxBudgetUsd,
            sandbox: opts.sandboxEnabled ? { enabled: true } : undefined,
            extraArgs: Object.keys(parsedRemoteArgs.extraArgs).length > 0 ? parsedRemoteArgs.extraArgs : undefined,
            includeHookEvents: true,
            canCallTool: (toolName, input, options) => opts.canCallTool(toolName, input, mode, options),
            onElicitation: opts.onElicitation,
            onUserDialog: opts.onUserDialog,
            supportedDialogKinds: opts.onUserDialog ? ['refusal_fallback_prompt'] : undefined,
            abort: io.abort,
            settingsPath: io.settingsPath,
            // B-309: token-level partials. Without this the SDK emits nothing
            // between "turn started" and "entire assistant message", which is
            // exactly why the web used to show a spinner where the terminal shows
            // the model thinking out loud. The partials do NOT enter the
            // transcript; they are split off below and relayed on a side channel.
            // Only pay for them when someone is listening.
            includePartialMessages: opts.onStreamFrame ? true : undefined,
            // B-980: the conversation's own requests go through the tracked forwarder path.
            env: conversationEnvOverride(),
        };
        if (process.env.VH_ORG_READONLY === '1') {
            // Permission prompts can change plan mode. The SDK tool set and hook stay locked.
            const reads = ['Read', 'Glob', 'Grep'];
            sdkOptions.permissionMode = 'plan';
            sdkOptions.allowDangerouslySkipPermissions = false;
            sdkOptions.tools = reads;
            sdkOptions.allowedTools = reads;
            sdkOptions.additionalDirectories = [];
            sdkOptions.mcpServers = {};
            sdkOptions.strictMcpConfig = true;
            sdkOptions.plugins = [];
            sdkOptions.agents = {};
            sdkOptions.hooks = { PreToolUse: [{ onFailure: 'block', hooks: [async (input: any) => {
                const requested = input.tool_input?.file_path ?? input.tool_input?.path ?? '.';
                const allowed = async () => {
                    if (!reads.includes(input.tool_name) || typeof requested !== 'string') return false;
                    const root = await realpath(opts.path);
                    const child = relative(root, await realpath(resolve(root, requested)));
                    if (child === '..' || child.startsWith('..' + sep) || isAbsolute(child)) return false;
                    const pattern = input.tool_name === 'Glob' ? input.tool_input?.pattern : null;
                    return !pattern || (!isAbsolute(pattern) && !pattern.includes('..'));
                };
                if (!await allowed().catch(() => false)) return { hookSpecificOutput: {
                    hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'Read-only Bot question',
                } };
                return opts.preToolUseHook ? opts.preToolUseHook(input) : {};
            }] }] };
        }
        if(sdkOptions.canCallTool) sdkOptions.canCallTool=guardCallback(sdkOptions.canCallTool);
        if(sdkOptions.onElicitation) sdkOptions.onElicitation=guardCallback(sdkOptions.onElicitation);
        if(sdkOptions.onUserDialog) sdkOptions.onUserDialog=guardCallback(sdkOptions.onUserDialog);
        return sdkOptions;
    };

    // Discover once before handing the Query to approval callbacks. Never issue
    // nested control requests from inside a permission callback. Rejects when
    // the initialize handshake fails.
    const discoverModels = async (q: Query): Promise<ClaudeSdkMetadata['models']> => {
        if (typeof q.supportedModels !== 'function') return undefined;
        return (await q.supportedModels()).map((model) => ({
            code: model.value, value: model.displayName, description: model.description,
            resolvedModel: model.resolvedModel,
            ...(model.supportsEffort === false ? { reasoningEfforts: [] }
                : model.supportedEffortLevels ? { reasoningEfforts: model.supportedEffortLevels } : {}),
        }));
    };

    // B-515 phase 1: the warm Query. Started with an EMPTY input iterable, so
    // Claude Code spawns and answers the initialize handshake while the user
    // is still typing; nothing is iterated (and nothing reaches onMessage,
    // onQueryReady or onSessionFound) until the first message adopts it.
    type WarmQuery = {
        response: Query;
        messages: PushableAsyncIterable<SDKUserMessage>;
        lease: ClaudePrewarmLease;
        startedAt: number;
        /** Never rejects — `.then` both ways at creation (an unhandled rejection archives the session). */
        handshake: Promise<{ ok: true; models: ClaudeSdkMetadata['models']; at: number } | { ok: false; at: number }>;
        idleTimer?: ReturnType<typeof setTimeout>;
        /** Unsubscribe from the child's exit (while warm only). */
        offExit?: () => void;
    };
    let warm: WarmQuery | null = null;
    if (opts.prewarm && startFrom) {
        opts.prewarm.discard('resume');
    } else if (opts.prewarm && opts.signal?.aborted) {
        opts.prewarm.discard('aborted');
    } else if (opts.prewarm) {
        const lease = opts.prewarm;
        const abort = new AbortController();
        const onOuterAbort = () => abort.abort();
        // The launcher's abort (stop/switch/exit) reaches the warm process too —
        // before AND after adoption.
        opts.signal?.addEventListener('abort', onOuterAbort, { once: true });
        const messages = new PushableAsyncIterable<SDKUserMessage>();
        const startedAt = Date.now();
        try {
            const response = query({
                prompt: messages,
                options: buildSdkOptions(lease.mode, { settingsPath: lease.hookSettingsPath, abort: abort.signal }),
            });
            const handshake = discoverModels(response).then(
                (models) => ({ ok: true as const, models, at: Date.now() }),
                () => ({ ok: false as const, at: Date.now() }),
            );
            const w: WarmQuery = { response, messages, lease, startedAt, handshake };
            lease.setTeardown(() => {
                if (w.idleTimer) clearTimeout(w.idleTimer);
                try { w.offExit?.(); } catch { /* ignore */ }
                opts.signal?.removeEventListener('abort', onOuterAbort);
                if (warm === w) warm = null;
                messages.end();
                abort.abort();
            });
            w.idleTimer = setTimeout(() => lease.discard('idle'), lease.idleMs);
            w.idleTimer.unref?.();
            // A warm child that dies while idle frees its slot now, not at the
            // idle limit. `transport.onExit` is ProcessTransport's (SDK
            // 0.3.x, not in the public types); only present once spawned, so
            // it is attached after the handshake. Absent → the adoption-time
            // liveness probe still catches it.
            void handshake.then((result) => {
                if (!result.ok) {
                    lease.discard('handshake-failed');
                    return;
                }
                if (warm !== w) return;
                try {
                    const transport = (response as unknown as { transport?: { onExit?: (cb: (error?: unknown) => void) => unknown } }).transport;
                    const off = transport?.onExit?.(() => { if (warm === w) lease.discard('exited'); });
                    if (typeof off === 'function') w.offExit = off as () => void;
                } catch { /* diagnostics only */ }
            });
            warm = w;
            logger.debug(formatPrewarmLine('started', { tag: lease.tag }));
        } catch (error) {
            opts.signal?.removeEventListener('abort', onOuterAbort);
            logger.debug(`[claudeRemote] prewarm query() threw: ${error instanceof Error ? error.message : String(error)}`);
            lease.discard('spawn-failed');
        }
    }
    const discardWarm = (reason: string) => { warm?.lease.discard(reason); };

    // B-634 ③: a retired model id still on a message (the web resends its
    // pick every time) runs on the default instead of failing the turn again.
    // Applied inside the callers, not as a wrapping promise: one more tick
    // before the hand-off would reorder it against the next result.
    const withoutRetiredModel = <T extends { mode: EnhancedMode } | null>(next: T): T => {
        if (!next || !opts.retiredModels) return next;
        const model = opts.retiredModels.effective(next.mode.model);
        return model === next.mode.model ? next : { ...next, mode: { ...next.mode, model } };
    };

    // Get initial message
    let initial: Awaited<ReturnType<typeof opts.nextMessage>>;
    try {
        initial = withoutRetiredModel(await opts.nextMessage());
    } catch (error) {
        discardWarm('error');
        throw error;
    }
    if (!initial) { // No initial message - exit
        discardWarm('exit');
        return;
    }
    // B-515 phase 0: per-turn latency marks, logged once per result.
    let timingTurn = 1;
    let timingMarks: ClaudeTurnMarks = { pushedAt: initial.enqueuedAt ?? Date.now() };

    // Handle special commands (extract text for parsing when content is a block array)
    const initialText = promptText(initial.message);
    const specialCommand = parseSpecialCommand(initialText);

    // Handle /clear command
    if (specialCommand.type === 'clear') {
        discardWarm('clear');
        if (opts.onCompletionEvent) {
            opts.onCompletionEvent('Context was reset');
        }
        if (opts.onSessionReset) {
            opts.onSessionReset();
        }
        opts.onStartArgsUsed?.();
        opts.onReady();
        return;
    }

    // Handle /compact command. A `/compact` can arrive as this launch's
    // initial message or on the live Query (C-692: mid-session /compact runs
    // in place when background tasks are running); both mark the turn here.
    let isCompactCommand = false;
    let compactStatus: ClaudeCompactStatus | null = null;
    const beginCompactTurn = (prompt: MessageParam['content']) => {
        if (parseSpecialCommand(promptText(prompt)).type !== 'compact') return;
        logger.debug('[claudeRemote] /compact command detected - will process as normal but with compaction behavior');
        isCompactCommand = true;
        compactStatus = null;
        opts.onCompletionEvent?.('Compaction started');
    };
    beginCompactTurn(initial.message);

    // B-515: adopt the warm Query when it was built for exactly this message,
    // otherwise close it and take the cold path below — never both.
    let adopted: { response: Query; messages: PushableAsyncIterable<SDKUserMessage>; models: ClaudeSdkMetadata['models'] } | null = null;
    if (warm) {
        const w: WarmQuery = warm;
        const adoptStart = Date.now();
        // Decide first (pure): a predicted miss is closed at once and goes
        // cold without waiting for a handshake it will never use.
        const decision: WarmAdoptionDecision = decideWarmAdoption({ predicted: w.lease.mode, actual: initial.mode, specialCommand: specialCommand.type });
        let reason: string | null = decision.adopt ? null : decision.reason;
        // Predicted hit with the handshake still in flight: WAIT for it — a
        // second (cold) process would only start the same work from scratch.
        const hs = reason ? null : await w.handshake;
        if (!reason) {
            if (warm !== w) {
                reason = 'closed';
            } else if (!hs?.ok) {
                reason = 'handshake-failed';
            } else if (decision.adopt) {
                // Exact permission mode before the prompt; this control round
                // trip doubles as the liveness probe (a warm child that died
                // while idle rejects here). Otherwise a ~1 ms mcpServerStatus.
                try {
                    if (decision.setPermissionMode) {
                        await withTimeout(w.response.setPermissionMode(process.env.VH_ORG_READONLY === '1' ? 'plan' : decision.setPermissionMode), w.lease.adoptTimeoutMs);
                    } else {
                        await withTimeout(w.response.mcpServerStatus(), w.lease.adoptTimeoutMs);
                    }
                } catch {
                    reason = decision.setPermissionMode ? 'set-permission-failed' : 'not-alive';
                }
                if (!reason && decision.switchModel) {
                    try {
                        // B-849b: "machine default" = the settings model, as a fresh Query starts.
                        await withTimeout(w.response.setModel(await liveModelTarget(w.response, modelTarget(initial.mode.model), w.lease.adoptTimeoutMs)), w.lease.adoptTimeoutMs);
                    } catch {
                        reason = 'set-model-failed';
                    }
                }
                if (!reason && warm !== w) reason = 'closed';
            }
        }
        if (reason || !hs?.ok) {
            w.lease.discard(reason ?? 'handshake-failed');
            warm = null;
        } else {
            if (w.idleTimer) clearTimeout(w.idleTimer);
            try { w.offExit?.(); } catch { /* ignore */ }
            warm = null;
            w.lease.adopt();
            opts.onStartArgsUsed?.();
            adopted = { response: w.response, messages: w.messages, models: hs.models };
            logger.debug(formatPrewarmLine('adopted', {
                warmForMs: adoptStart - w.startedAt,
                handshakeWaitMs: Math.max(0, hs.at - adoptStart),
                adoptMs: Date.now() - adoptStart,
                setPermissionMode: decision.adopt ? decision.setPermissionMode : undefined,
                setModel: decision.adopt && decision.switchModel ? true : undefined,
            }));
        }
    }

    mode = initial.mode;
    const initialUserMessage: SDKUserMessage = {
        type: 'user',
        parent_tool_use_id: null,
        ...promptIdentity(initial.synthetic),
        ...promptUuid(initial.uuid),
        message: {
            role: 'user',
            content: initial.message,
        },
    };

    const pushedInitial = () => opts.onPromptPushed?.(initial.sourceIds ?? (initial.uuid ? [initial.uuid] : []));
    let messages: PushableAsyncIterable<SDKUserMessage>;
    let response: Query;
    let models: ClaudeSdkMetadata['models'];
    if (adopted) {
        messages = adopted.messages;
        response = adopted.response;
        models = adopted.models;
        // The process is already past its handshake: measure from the push.
        timingMarks.handshakeAt = Date.now();
        messages.push(initialUserMessage);
        pushedInitial();
    } else {
        // Push initial message
        messages = new PushableAsyncIterable<SDKUserMessage>();
        // B-849b: a resumed Query on 「本机配置」 restarts on the transcript's
        // last model, not settings.json's (verified 2026-10-31: settings
        // Sonnet, previous turn Haiku → the relaunched turn ran Haiku). Put it
        // on the settings model BEFORE the first prompt can start a turn.
        const resumeOnConfigModel = !!startFrom && modelTarget(initial.mode.model) === undefined;
        if (!resumeOnConfigModel) {
            messages.push(initialUserMessage);
            pushedInitial();
        }
        timingMarks.spawnAt = Date.now();
        opts.onStartArgsUsed?.();
        response = query({
            prompt: messages,
            options: buildSdkOptions(initial.mode, { settingsPath: opts.hookSettingsPath, abort: opts.signal }),
        });
        try {
            models = await discoverModels(response);
        } catch (error) {
            logger.debug('[claudeRemote] Model capability discovery unavailable');
        }
        if (resumeOnConfigModel) {
            const target = await liveModelTarget(response, undefined);
            if (target) {
                await withTimeout(response.setModel(target), SET_MODEL_TIMEOUT_MS, 'set_model')
                    .then(() => logger.debug(`[claudeRemote] Resumed on the settings model ${target}`))
                    .catch((e) => logger.debug(`[claudeRemote] setModel(settings model) on resume failed: ${e instanceof Error ? e.message : String(e)}`));
            }
            messages.push(initialUserMessage);
            pushedInitial();
        }
        timingMarks.handshakeAt = Date.now();
    }
    const prewarmTiming = adopted ? 'adopted' as const : undefined;

    // Expose query control methods to permission handler. B-515: a warm Query
    // only gets here once adopted — /btw and runtime controls never bind to a
    // process that has no transcript.
    // B-940 / B-940b: see pullNextMessage. Declared before onQueryReady hands out `undeliveredSourceIds`.
    type Pulled = NonNullable<Awaited<ReturnType<typeof opts.nextMessage>>>;
    const heldNonUser: Pulled[] = [];
    // B-940b: a pulled message not yet pushed (setModel in flight) — still undelivered.
    let pulledInHand: Pulled | null = null;
    const sourceIdsOf = (pulled: Pulled): string[] => pulled.sourceIds ?? (pulled.uuid ? [pulled.uuid] : []);
    if (opts.onQueryReady) {
        opts.onQueryReady({
            canControl: () => callbackDepth === 0,
            reloadSkills: () => response.reloadSkills(),
            reloadPlugins: () => response.reloadPlugins(),
            mcpServerStatus: () => response.mcpServerStatus(),
            reconnectMcpServer: (name) => response.reconnectMcpServer(name),
            toggleMcpServer: (name, enabled) => response.toggleMcpServer(name, enabled),
            stopTask: (id) => response.stopTask(id),
            backgroundTasks: (id) => response.backgroundTasks(id),
            rewindFiles: (id, options) => response.rewindFiles(id, options),
            setPermissionMode: async (mode: string) => {
                if (process.env.VH_ORG_READONLY === '1' && mode !== 'plan') throw new Error('Read-only Bot question');
                await response.setPermissionMode(mode as any);
            },
            setModel: (model?: string) => response.setModel(modelTarget(model)),
            interrupt: async () => {
                // B-631: a Stop also withdraws the steers still queued behind the
                // turn (Orca, claude-structured-control-actions.ts). The SDK's
                // interrupt() takes `{ cancelQueued }` at runtime (sdk.mjs) but
                // the 0.3.296 declaration omits it — hence the narrow assertion.
                // Older CLIs ignore the field and answer without a receipt.
                const cancelQueued = cliCapabilities.has(INTERRUPT_CANCEL_QUEUED_CAPABILITY);
                const receipt = await (response as unknown as {
                    interrupt: (options?: { cancelQueued?: boolean }) => Promise<ClaudeInterruptReceipt>;
                }).interrupt(cancelQueued ? { cancelQueued: true } : undefined);
                const { dropped, stillQueued } = commandTracker.onInterruptReceipt(receipt);
                if (!cancelQueued && stillQueued.length > 0) {
                    // interrupt_receipt_v1 without cancel_queued: withdraw each
                    // survivor by uuid. `false` = the drain loop already took it;
                    // it runs, and its own lifecycle frames settle it.
                    const cancelAsyncMessage = (response as unknown as {
                        cancelAsyncMessage?: (uuid: string) => Promise<unknown>;
                    }).cancelAsyncMessage;
                    if (typeof cancelAsyncMessage === 'function') {
                        for (const uuid of stillQueued) {
                            const cancelled = await cancelAsyncMessage.call(response, uuid).then((value) => value === true, () => false);
                            dropped.push(...commandTracker.onCancelResponse(uuid, cancelled));
                        }
                    }
                }
                reportDroppedCommands(dropped);
            },
            // `request` is the SDK's generic control-request sender (every typed
            // method wraps it); the public types omit `side_question`, the CLI
            // handles it. An abort on `signal` becomes control_cancel_request.
            sideQuestion: async (request, signal) => {
                const raw = await (response as unknown as {
                    request: (req: Record<string, unknown>, opts?: { signal?: AbortSignal }) => Promise<{ response?: unknown }>;
                }).request({ subtype: 'side_question', ...request }, { signal });
                const body = raw?.response;
                return (body && typeof body === 'object' ? body : { response: null }) as SideQuestionLiveResponse;
            },
            undeliveredSourceIds: () => [
                ...(pulledInHand ? sourceIdsOf(pulledInHand) : []),
                ...heldNonUser.flatMap(sourceIdsOf),
            ],
            steer: (message, nextMode, localKey, synthetic) => {
                // Steer injects into the CURRENT turn, and a model cannot change
                // mid-turn — keep the one that is actually running so the next
                // turn boundary still sees (and applies) the difference.
                mode = { ...nextMode, model: mode.model };
                // B-631: stamped with the web's localKey so command_lifecycle /
                // the interrupt receipt can name it; a non-UUID key keeps the
                // steer untracked, as before.
                const uuid = promptUuid(localKey);
                if (uuid.uuid) commandTracker.track(uuid.uuid, { message, mode: nextMode });
                messages.push({
                    type: 'user',
                    parent_tool_use_id: null,
                    priority: 'now',
                    ...promptIdentity(synthetic),
                    ...uuid,
                    message: { role: 'user', content: message },
                });
                if (localKey) opts.onPromptPushed?.([localKey]);
            },
        });
    }

    // `error` of the latest flagged assistant frame in the current turn — the
    // typed signal for deciding whether this Query is still usable (see
    // utils/remoteQueryRecycle.ts). Reset when the turn's result is handled.
    let lastAssistantError: string | undefined;

    // B-883b: the prompt of the current turn (what a long-context refusal
    // retries) and a retry owed once that turn's result arrives.
    let currentPrompt: MessageParam['content'] = initial.message;
    /** B-940: the current turn's prompt is another session's (a long-context retry resends it as such). */
    let currentSynthetic = initial.synthetic === true;
    let longContextRetry: LongContextRejection | null = null;
    /** The current turn failed on a 1M refusal: its auth-looking error is not a login failure. */
    let longContextRefusedTurn = false;
    /** The model answered in the current turn: its prompt may have had effects, so it is never resent. */
    let turnAnswered = false;

    // The first prompt is in the Query's input (pushed; the CLI announces its
    // turn with running/init). Uuid-stamped when the web gave it one, and
    // tracked like every other command, so a Stop that sweeps it before it
    // starts is reported (B-631).
    turn.pushed();
    if (initialUserMessage.uuid) commandTracker.track(initialUserMessage.uuid, { message: initial.message, mode: initial.mode });

    // B-631: a `set_model` the CLI never answered may still land late. Until
    // the next boundary re-sends (whatever model that turn wants), `mode.model`
    // does not reliably describe the loaded model, so the usual "unchanged,
    // skip the request" short-cut is suspended for that one boundary.
    let modelUnconfirmed = false;

    // Hand the next queued message to the Query once the current turn is over.
    // Runs without blocking the message loop: background task frames
    // (task_started, task_progress, task_notification) keep flowing while we
    // wait for user input. B-631: one puller at a time — two results in a row
    // (a pre-empted turn and the one that pre-empted it) used to park two
    // waiters on the queue, which then pushed two queued messages back to back;
    // B-509 is one message per turn end.
    // B-662: the flag drops in the same synchronous step that hands the
    // message to the Query (or ends it), not in a trailing `.finally` a few
    // microtasks later: a result landing in that window (a prompt answered at
    // once, or one more `await` on the pull path) found the flag still up,
    // returned as "already waiting", and nothing pulled again — the queued
    // message sat there until the session was restarted.
    let pullingNext = false;
    // B-853: once the input is closed this Query takes no more prompts. A Query
    // whose input ended for a relaunch still runs its background tasks, and
    // each task notification ends a turn of its own — pulling there handed the
    // message parked for the relaunch to a dead input (`push` throws, `.catch`
    // swallowed it): the first queued message after a mode change vanished.
    // `queryClosed` covers the Query ending while a pull was in flight.
    let queryClosed = false;
    const inputClosed = () => queryClosed || messages.done;
    // B-940: another session's message pulled while Claude Code runs a turn
    // of its own (a background task's notification turn, a steer that became
    // a turn) — the wrapper's pull was parked, so pushing it now would join
    // that turn as a queued command. It waits for that turn's end, where the
    // next pull hands it over first — unless the owner has a message waiting
    // (B-940b, QA-T P3): the owner's runs first, the held one at the next end.
    // (heldNonUser / pulledInHand are declared above onQueryReady.)
    const pullNextMessage = () => {
        if (pullingNext) {
            logger.debug('[claudeRemote] Already waiting for the next message');
            return;
        }
        if (inputClosed()) {
            logger.debug('[claudeRemote] Input closed; the next message belongs to the next launch');
            return;
        }
        pullingNext = true;
        const ownerFirst = heldNonUser.length > 0 && opts.ownerWaiting?.() === true;
        if (ownerFirst) logger.debug(`[claudeRemote] Owner message runs before ${heldNonUser.length} held session-peer message(s)`);
        const held = ownerFirst ? undefined : heldNonUser.shift();
        (held ? Promise.resolve(held) : opts.nextMessage()).then(async (pulled) => {
            let next = withoutRetiredModel(pulled);
            if (!next) {
                pullingNext = false;
                messages.end();
                return;
            }
            pulledInHand = next;
            const handBack = (message: NonNullable<typeof next>) => {
                pullingNext = false;
                pulledInHand = null;
                logger.debug('[claudeRemote] Query input closed before the pulled message was sent; handing it back to the launcher');
                if (opts.onUndeliveredMessage) opts.onUndeliveredMessage(message);
                else logger.warn('[claudeRemote] Pulled message could not be delivered and no owner took it back');
            };
            if (inputClosed()) {
                handBack(next);
                return;
            }
            if (shouldHoldNonUser({ synthetic: next.synthetic, turnOpen: turn.isOpen })) {
                logger.debug('[claudeRemote] Session-peer message held until the running turn ends');
                // A re-held message keeps its place at the front.
                if (held) heldNonUser.unshift(next);
                else heldNonUser.push(next);
                pulledInHand = null;
                pullingNext = false;
                return;
            }
            // A model change is applied IN PLACE (see claudeLiveModel.ts)
            // — this is the only mode field the SDK can move on a live
            // Query, which is why `model` is deliberately NOT part of the
            // launcher's relaunch hash. A rejected switch (a dead alias
            // from a stale client) must not take the turn down: report it
            // and keep running the model that is already loaded. B-631: a
            // switch the CLI never answers is given up after a budget the
            // same way, and the next boundary re-sends even when that turn
            // keeps the model, because the late answer may have landed.
            if (modelUnconfirmed || needsModelSwitch(mode.model, next.mode.model)) {
                try {
                    // B-849b: setModel(undefined) would land on Claude Code's
                    // built-in default; 「本机配置」 means the settings.json model.
                    const target = await liveModelTarget(response, modelTarget(next.mode.model));
                    await withTimeout(response.setModel(target), SET_MODEL_TIMEOUT_MS, 'set_model');
                    modelUnconfirmed = false;
                    logger.debug(`[claudeRemote] Model switched to ${target ?? 'default'}`);
                } catch (e) {
                    logger.debug(`[claudeRemote] setModel failed: ${e instanceof Error ? e.message : String(e)}`);
                    // B-853: the Query is gone, not the model ("Query closed
                    // before response received") — the message runs in the next
                    // launch on the model it asked for.
                    if (inputClosed()) {
                        handBack(next);
                        return;
                    }
                    opts.onCompletionEvent?.(modelSwitchFailureNotice(next.mode.model, e));
                    if (e instanceof TimeoutError) modelUnconfirmed = true;
                    next = { ...next, mode: { ...next.mode, model: mode.model } };
                }
            }
            if (inputClosed()) {
                handBack(next);
                return;
            }
            mode = next.mode;
            currentPrompt = next.message;
            currentSynthetic = next.synthetic === true;
            turnAnswered = false;
            beginCompactTurn(next.message);
            updateThinking(true);
            turn.pushed();
            const uuid = promptUuid(next.uuid);
            if (uuid.uuid) commandTracker.track(uuid.uuid, { message: next.message, mode: next.mode });
            timingMarks = { pushedAt: next.enqueuedAt ?? Date.now() };
            pullingNext = false;
            pulledInHand = null;
            messages.push({
                type: 'user',
                parent_tool_use_id: null,
                ...promptIdentity(next.synthetic),
                ...uuid,
                message: { role: 'user', content: next.message },
            });
            opts.onPromptPushed?.(sourceIdsOf(next));
        }).catch(() => {
            pullingNext = false;
            messages.end();
        });
    };

    // A turn that ended in a failed OAuth refresh poisons this process for
    // good (Claude Code caches the verdict): end the Query so the launcher's
    // next iteration spawns a fresh one for the next queued message, instead
    // of replaying the error. True = the Query was ended. `result` is absent
    // for a turn that ended by idle (B-631): the flagged assistant frame is
    // the signal either way.
    const recycleIfPoisoned = (result?: SDKResultMessage): boolean => {
        const refusedTurn = longContextRefusedTurn;
        longContextRefusedTurn = false;
        const recycleReason = refusedTurn ? null : queryRecycleReason(result ?? { subtype: 'success' }, lastAssistantError);
        lastAssistantError = undefined;
        if (!recycleReason) return false;
        logger.warn(`[claudeRemote] Ending SDK query after ${recycleReason}; the next message starts a fresh Claude Code process`);
        opts.onCompletionEvent?.(QUERY_RECYCLE_NOTICE[recycleReason]);
        opts.onAuthFailure?.(recycleReason);
        messages.end();
        return true;
    };

    // B-631: Claude Code said the turn is over (session_state_changed idle) and
    // no result did — the end a turn stopped by a fault otherwise never gets.
    // No verdict: the CLI said it is over, not how (Orca, claude-structured-
    // journal-translation.ts). The launcher closes it as completed and pulls
    // the next message exactly as after a result.
    const endTurnWithoutResult = () => {
        updateThinking(false);
        logger.debug(`[claudeRemote] Turn ${timingTurn} ended by session_state_changed idle without a result frame`);
        timingTurn++;
        timingMarks = {};
        if (isCompactCommand) {
            logger.debug('[claudeRemote] /compact ended without a result; outcome unknown');
            isCompactCommand = false;
        }
        opts.onReady(undefined);
        if (!recycleIfPoisoned()) pullNextMessage();
    };

    updateThinking(true);
    try {
        logger.debug(`[claudeRemote] Starting to iterate over response`);

        for await (const message of response) {
            // B-309: partials leave here and never come back. This sits ABOVE
            // the debug log on purpose — `stream_event` arrives ~100 times a
            // second, and `contentLogMetadata` stringifies the whole message
            // while `logToFile` writes synchronously, so logging them would
            // put a full serialize + blocking disk write on the token path.
            // They must not continue into onMessage either: they would
            // traverse the converter only to be dropped, hammering the
            // ordering queue the real messages depend on.
            if (message.type === 'stream_event') {
                // A sub-agent's partials must never join the main draft — they
                // would interleave another agent's sentences into the answer
                // being written. Forward parent-less frames to the main stream
                // relay, and tagged child frames to the dedicated sub-agent
                // stream callback (B-1015).
                const parentToolUseId = (message as { parent_tool_use_id?: string | null }).parent_tool_use_id;
                if (!parentToolUseId) {
                    if (opts.onStreamFrame) {
                        opts.onStreamFrame({ type: 'stream_event', event: (message as { event: unknown }).event });
                    }
                } else if (opts.onSubagentStreamFrame) {
                    opts.onSubagentStreamFrame({
                        type: 'stream_event',
                        parentToolUseId,
                        event: (message as { event: unknown }).event,
                    });
                }
                continue;
            }

            logger.debug(`[claudeRemote] Message ${message.type}`, contentLogMetadata(message));

            // B-883b: the provider refused 1M context for this turn. Following
            // latest: the refusal is not shown, the turn runs again on the plain
            // id once its result is in. An explicit `[1m]` pick fails as is,
            // with a notice saying why.
            const refused: LongContextRejection | null = opts.longContext && !longContextRetry ? longContextRejectionFrom(message, mode.model) : null;
            if (refused) {
                logger.debug(`[claudeRemote] ${refused.model} refused for long context: ${refused.reason}`);
                const decision = opts.longContext!.onRejected(refused);
                if (decision === 'retry' && !turnAnswered) {
                    longContextRetry = refused;
                    mode = { ...mode, model: refused.plain };
                    opts.onCompletionEvent?.(longContextFallbackNotice(refused), LONG_CONTEXT_FALLBACK_EVENT_KIND);
                    continue;
                }
                if (decision === 'retry') {
                    // Tools may have run: the error stands, later turns use the plain id.
                    mode = { ...mode, model: refused.plain };
                    opts.onCompletionEvent?.(longContextInterruptedNotice(refused), LONG_CONTEXT_INTERRUPTED_EVENT_KIND);
                    void withTimeout(response.setModel(refused.plain), SET_MODEL_TIMEOUT_MS, 'set_model').catch(() => { modelUnconfirmed = true; });
                } else {
                    opts.onCompletionEvent?.(longContextExplicitNotice(refused), LONG_CONTEXT_REFUSED_EVENT_KIND);
                }
            }
            // A 403 refusal arrives as `authentication_failed` ("Failed to
            // authenticate. API Error: 403 … 1M context window", measured): the
            // login is fine — not a poisoned Query, no auth-failure card.
            const loginFine = refused !== null;
            if (message.type === 'assistant' && !message.error && !(message as { parent_tool_use_id?: string | null }).parent_tool_use_id) {
                turnAnswered = true;
                if (mode.model?.endsWith(LONG_CONTEXT_MARKER)) opts.longContext?.onServed();
            }
            if (refused) longContextRefusedTurn = true;
            if (longContextRetry && message.type === 'result') {
                const retry = longContextRetry;
                longContextRetry = null;
                turn.onResult();
                lastAssistantError = undefined;
                longContextRefusedTurn = false;
                turnAnswered = false;
                timingTurn++;
                timingMarks = { pushedAt: Date.now() };
                if (inputClosed()) {
                    logger.debug('[claudeRemote] Query input closed before the long-context retry; nothing resent');
                    updateThinking(false);
                    opts.onReady(message);
                    continue;
                }
                logger.debug(`[claudeRemote] Retrying the turn on ${retry.plain}`);
                // Pushed after the switch is answered (bounded): the resend must
                // not start on the refused model.
                void withTimeout(response.setModel(retry.plain), SET_MODEL_TIMEOUT_MS, 'set_model')
                    .catch((e) => {
                        logger.debug(`[claudeRemote] setModel(${retry.plain}) for the long-context retry failed: ${e instanceof Error ? e.message : String(e)}`);
                        modelUnconfirmed = true;
                    })
                    .then(() => {
                        if (inputClosed()) return;
                        turn.pushed();
                        messages.push({
                            type: 'user',
                            parent_tool_use_id: null,
                            ...promptIdentity(currentSynthetic),
                            message: { role: 'user', content: currentPrompt },
                        });
                    });
                continue;
            }
            if (message.type === 'assistant' && message.error && !loginFine) {
                lastAssistantError = message.error;
            }
            // B-634 ③: Claude Code says the model this session runs does not
            // exist. Put the live Query back on the default (bounded; a late
            // answer is covered by the next boundary's re-send) and stop
            // holding the id for the rest of the session.
            const retired = opts.retiredModels ? retiredModelFrom(message, mode.model) : null;
            if (retired) {
                opts.retiredModels!.retire(retired);
                mode = { ...mode, model: undefined };
                logger.debug(`[claudeRemote] Model ${retired} reported model_not_found; moving the session to the default model`);
                opts.onCompletionEvent?.(retiredModelNotice(retired));
                void withTimeout(response.setModel(undefined), SET_MODEL_TIMEOUT_MS, 'set_model').catch((e) => {
                    logger.debug(`[claudeRemote] setModel(default) after model_not_found failed: ${e instanceof Error ? e.message : String(e)}`);
                    modelUnconfirmed = true;
                });
            }
            if (message.type === 'assistant' && timingMarks.firstAssistantAt === undefined) {
                timingMarks.firstAssistantAt = Date.now();
            } else if (message.type === 'system' && message.subtype === 'init' && timingMarks.initAt === undefined) {
                timingMarks.initAt = Date.now();
            }

            // Progress-bearing system frames. Unlike stream_event these are
            // low-rate, so they keep flowing to onMessage as before (where
            // OutgoingMessageQueue drops them) and are merely copied out.
            if (opts.onStreamFrame && message.type === 'system') {
                const subtype = (message as { subtype?: string }).subtype;
                if (subtype === 'thinking_tokens') {
                    const tokens = message as { estimated_tokens?: number };
                    opts.onStreamFrame({ type: 'system', subtype: 'thinking_tokens', estimated_tokens: tokens.estimated_tokens });
                } else if (subtype === 'status') {
                    const status = message as { status?: string | null };
                    opts.onStreamFrame({ type: 'system', subtype: 'status', status: status.status });
                }
            }

            // Handle messages. During /compact, Claude emits the generated
            // summary as a normal assistant text message before the result.
            // Mark it so downstream UI/protocol mapping can treat it as
            // housekeeping instead of a real assistant response.
            if (isCompactCommand) compactStatus = readCompactStatus(message) ?? compactStatus;
            const outboundMessage = isCompactCommand && message.type === 'assistant'
                ? { ...message, isCompactSummary: true } as SDKMessage
                : message;
            opts.onMessage(outboundMessage);

            // B-631: queue bookkeeping for the user messages we stamped — a
            // terminal state for one that never started means the model never
            // read it.
            const lifecycle = readClaudeCommandLifecycle(message);
            if (lifecycle) reportDroppedCommands(commandTracker.observe(lifecycle));

            // B-631: the CLI's own turn-over signal (see claudeTurnEnd.ts).
            const sessionState = readClaudeSessionState(message);
            if (sessionState) {
                const verdict = turn.onSessionState(sessionState);
                if (verdict === 'end') {
                    endTurnWithoutResult();
                } else {
                    logger.debug(`[claudeRemote] session_state_changed ${sessionState}: ${verdict}`);
                }
            }

            // Handle special system messages
            if (message.type === 'system' && message.subtype === 'init') {
                // Start thinking when session initializes
                updateThinking(true);
                // B-631: the CLI announced the turn; only an announced turn can
                // be ended by an idle (claudeTurnEnd.ts).
                turn.announced();

                const systemInit = message as SDKSystemMessage;
                // B-631: feature-detect what this Claude Code can do (interrupt
                // receipts, cancel_queued, command lifecycle frames).
                cliCapabilities = new Set(Array.isArray(systemInit.capabilities) ? systemInit.capabilities : []);

                // Session id is still in memory, wait until session file is written to disk
                // Start a watcher for to detect the session id
                // Emit SDK metadata (tools, slash commands) from init message
                if (opts.onSDKMetadata) {
                    opts.onSDKMetadata({
                        models,
                        agentRuntime: {
                            transport: 'Claude Code SDK',
                            executable: resolvedClaudeExecutable ?? 'bundled',
                            version: (systemInit as { claude_code_version?: string }).claude_code_version,
                            bridge: systemInit.mcp_servers?.some(server => server.name === 'happy') ? 'happy' : undefined,
                        },
                        tools: systemInit.tools,
                        slashCommands: systemInit.slash_commands,
                        mcpServers: systemInit.mcp_servers?.map(s => ({ name: s.name, status: s.status })),
                        skills: systemInit.skills,
                        model: systemInit.model,
                        // `mode`, not `initial.mode`: the model can move mid-Query
                        // via setModel, and init is re-emitted every turn with the
                        // model actually in force.
                        modelIsDefault: modelTarget(mode.model) === undefined,
                        // The SDK's own verdict on the mode it will enforce —
                        // settings (permissions.deny/ask/defaultMode/
                        // disableBypassPermissionsMode) can override what we
                        // asked for. runClaude publishes THIS, not our intent.
                        permissionMode: systemInit.permissionMode,
                    });
                }

                // B-849b: init carries no effort on this transport; ask Claude
                // Code what the turn really sends and what settings.json pins.
                // Off the message path; a turn has no pending approval yet here.
                if (opts.onRunFacts) {
                    const onRunFacts = opts.onRunFacts;
                    void readClaudeRunFacts(response).then((facts) => { if (facts) onRunFacts(facts); });
                }

                // Session id is still in memory, wait until session file is written to disk
                // Start a watcher for to detect the session id
                if (systemInit.session_id) {
                    logger.debug(`[claudeRemote] Waiting for session file to be written to disk: ${systemInit.session_id}`);
                    const transcriptFile = resolveClaudeTranscriptFile(systemInit.session_id, opts.path, opts.transcriptPathHints);
                    const found = await awaitFileExist(transcriptFile, 30000);
                    logger.debug(`[claudeRemote] Session file found: ${systemInit.session_id} ${found}`);
                    if (!found) {
                        // The transcript never landed on disk within the grace
                        // window. We still register the id so the (now
                        // bounded) scanner watcher can pick it up if it shows
                        // up late and otherwise drops it cleanly instead of
                        // wedging — but surface the anomaly so a stuck remote
                        // launch is visible in the app rather than a silent
                        // "dead instance".
                        logger.debug(`[claudeRemote] WARNING: session transcript ${systemInit.session_id} never appeared after 30s`);
                        opts.onCompletionEvent?.('⚠️ Claude session did not produce a transcript — the agent may be unresponsive. Try sending your message again.');
                    }
                    opts.onSessionFound(systemInit.session_id);
                }
            }

            // Handle result messages
            if (message.type === 'result') {
                // B-631: false when an idle already ended this turn — the web has
                // its turn-end and the next message is being pulled; the
                // lifecycle below is not repeated for it.
                const endsTurn = turn.onResult();
                updateThinking(false);
                logger.debug(endsTurn ? '[claudeRemote] Result received' : '[claudeRemote] Result received for a turn already ended by idle');
                logger.debug(formatClaudeTimingLine({
                    turn: timingTurn,
                    firstTurnOfProcess: timingTurn === 1,
                    marks: timingMarks,
                    result: message,
                    prewarm: timingTurn === 1 ? prewarmTiming : undefined,
                }));
                timingTurn++;
                timingMarks = {};
                // Authoritative record of tools Claude Code denied without a
                // prompt (deny rules, dontAsk/auto, hook denies). Invisible
                // otherwise — surface it so "yolo still refused X" is diagnosable.
                const denials = (message as { permission_denials?: Array<{ tool_name?: string }> }).permission_denials;
                if (denials && denials.length > 0) {
                    logger.warn(`[claudeRemote] ${denials.length} tool call(s) auto-denied by Claude Code policy: ${denials.map((d) => d.tool_name ?? '?').join(', ')}`);
                }

                // Send completion messages
                if (isCompactCommand) {
                    const outcome = compactOutcomeEvent(message, compactStatus);
                    logger.debug(`[claudeRemote] ${outcome}`);
                    opts.onCompletionEvent?.(outcome);
                    isCompactCommand = false;
                    compactStatus = null;
                }

                // Send ready event
                if (endsTurn) opts.onReady(message);
                if (recycleIfPoisoned(message)) continue;
                if (endsTurn) pullNextMessage();
            }

            // Handle tool result
            if (message.type === 'user') {
                const msg = message as SDKUserMessage;
                if (msg.message.role === 'user' && Array.isArray(msg.message.content)) {
                    for (let c of msg.message.content) {
                        if (c.type === 'tool_result' && c.tool_use_id && opts.isAborted(c.tool_use_id)) {
                            logger.debug('[claudeRemote] Tool aborted, exiting claudeRemote');
                            return;
                        }
                    }
                }
            }
        }
    } catch (e) {
        if (e instanceof AbortError) {
            logger.debug(`[claudeRemote] Aborted`);
            // Ignore
        } else {
            throw e;
        }
    } finally {
        updateThinking(false);
        queryClosed = true;
        // B-940: a held session-peer message never reached this Query: the launcher runs it next.
        for (const held of heldNonUser.splice(0)) {
            if (opts.onUndeliveredMessage) opts.onUndeliveredMessage(held);
            else logger.warn('[claudeRemote] Held session-peer message could not be delivered and no owner took it back');
        }
        // B-634 ②: whatever the Query ended on (a crash, a teardown), a
        // message Claude Code never started is not answered — say so. Only a
        // CLI that emits lifecycle frames can confirm at all; without them
        // every message would look unconfirmed.
        if (cliCapabilities.has(MSG_LIFECYCLE_CAPABILITY)) {
            const unconfirmed = commandTracker.takeUnconfirmed();
            if (unconfirmed.length > 0) {
                logger.debug(`[claudeRemote] Query ended with ${unconfirmed.length} user message(s) never started: ${unconfirmed.map((c) => c.uuid).join(', ')}`);
                opts.onCommandsUnconfirmed?.(unconfirmed, { aborted: opts.signal?.aborted === true });
            }
        }
    }
}
