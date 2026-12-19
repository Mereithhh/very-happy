import { silentMainAgentTurn } from '@/assistant/turnOrigin';
import { createRuntimeControls, isRuntimeCheckpointReplay } from './runtimeControls';
import { leadBoardFor } from '@/attention/leadBoard';
import { finalizeRemotePrompt } from './finalizeRemotePrompt';
import { backgroundRelaunchNotice, isolateRequiresRelaunch, shouldRelaunchForMessage } from './messageRelaunch';
import { createBackgroundTaskTracker } from './backgroundTasks';
import { createClaudeTurnFailureDetector } from './turnFailure';
import { notifyDaemonClaudeAuthFailed } from '@/daemon/controlClient';
import { Session } from "./session";
import { MessageBuffer } from "@/ui/ink/messageBuffer";
import { planUndeliveredMessage, planUnconfirmedCommands } from './claudeCommandLifecycle';
import { claudeRemote } from "./claudeRemote";
import { PermissionHandler } from "./utils/permissionHandler";
import { rewriteQueuedPermissionMode } from "./utils/queuedPermissionMode";
import { Future } from "@/utils/future";
import { SDKAssistantMessage, SDKMessage, SDKUserMessage } from "./sdk";
import { formatClaudeMessageForInk } from "@/ui/messageFormatterInk";
import { logger } from "@/ui/logger";
import { SDKToLogConverter } from "./utils/sdkToLogConverter";
import { EnhancedMode } from "./loop";
import { RawJSONLines } from "@/claude/types";
import { OutgoingMessageQueue } from "./utils/OutgoingMessageQueue";
import { StreamRelay } from './streamRelay';
import { getToolName } from "./utils/getToolName";
import { getAskUserQuestionToolCallIds } from "./utils/questionNotification";
import { cleanupStdinAfterInk } from "@/utils/terminalStdinCleanup";
import type { MessageParam } from '@anthropic-ai/sdk/resources';
import { contentLogMetadata } from '@/utils/contentLogMetadata';
import { applyClaudeResultLifecycle } from './utils/remoteResultLifecycle';
import { applyClaudeRunFacts, applyClaudeSdkMetadata } from './claudeSdkMetadata';
import { createTurnSteeringController } from './turnSteering';
import { appendStagedAttachmentsToPrompt, chatAttachmentDirectory, stageClaudeAttachments } from './utils/attachmentContent';
import { ensureRewindAttachments } from '@/utils/attachmentReuse';
import { configuration } from '@/configuration';
import { ensurePrivateDirectory } from '@/utils/secureFiles';
import { isClaudeEdeOnlySdkError, isClaudeInterruptSentinelContent } from './utils/interruptNoise';
import { parseClaudePermissionMode, type ClaudeSdkPermissionMode } from './utils/permissionMode';
import { LaunchModeGate } from './launchModeGate';
import type { ClaudePrewarmLease } from './claudePrewarm';
import { createConversationRewind } from './conversationRewind';
import { getProjectPath } from './utils/path';
import { persistRewindRecord, RewindReconciler } from './rewindReconciler';
import { pendingResumeId } from './rewindReconcile';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { wrapperRateLimitReporter } from '@/rateLimits/rateLimitReporter';
import { extractNativeWorktreeTransition, resolveSessionWorktree } from '@/worktree/sessionWorktree';
import { describeClaudeProcessExit } from './claudeProcessExit';
import { createClaudeApiRetryGate, describeClaudeApiRetry, describeClaudeInformational } from './claudeSystemNotices';
import { noteAccountAuthFailure } from '@/agentProfiles/wrapperAccount';

interface PermissionsField {
    date: number;
    result: 'approved' | 'denied';
    mode?: 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan';
    allowedTools?: string[];
}

/** How long the stop button waits for a graceful `interrupt()` to actually
 *  stop the turn before escalating to the hard AbortController abort. */
const ABORT_INTERRUPT_GRACE_MS = 4000;
/** B-544: records read when reconciling a rewind against the server log. */
const REWIND_LOG_WINDOW = 500;
/** B-544: how long the first launch waits for the startup reconcile. */
const REWIND_STARTUP_BUDGET_MS = 15_000;

export async function claudeRemoteLauncher(
    session: Session,
    onPermissionModeChange?: (mode: ClaudeSdkPermissionMode) => void,
    /** SDK-reported effective mode from system/init (B-262 batch 2). */
    onEffectivePermissionMode?: (mode: string) => void,
    /** Exactly what goes to the SDK this turn — see LoopOptions.onPromptFinalized (B-355). */
    onPromptFinalized?: (text: string) => void,
): Promise<'switch' | 'exit'> {
    logger.debug('[claudeRemoteLauncher] Starting remote launcher');

    // Check if we have a TTY for UI rendering
    const hasTTY = process.stdout.isTTY && process.stdin.isTTY;
    logger.debug(`[claudeRemoteLauncher] TTY available: ${hasTTY}`);

    // Configure terminal
    let messageBuffer = new MessageBuffer();
    let inkInstance: any = null;

    if (hasTTY) {
        // B-512: ink/react are imported only with a TTY — daemon-spawned
        // wrappers (no TTY) never load them.
        const [{ render }, { default: React }, { RemoteModeDisplay }] = await Promise.all([
            import("ink"),
            import("react"),
            import("@/ui/ink/RemoteModeDisplay"),
        ]);
        console.clear();
        inkInstance = render(React.createElement(RemoteModeDisplay, {
            messageBuffer,
            logPath: process.env.DEBUG ? session.logPath : undefined,
            onExit: async () => {
                // Exit the entire client
                logger.debug('[remote]: Exiting client via Ctrl-C');
                if (!exitReason) {
                    exitReason = 'exit';
                }
                await abort();
            },
            onSwitchToLocal: () => {
                // Switch to local mode
                logger.debug('[remote]: Switching to local mode via double space');
                doSwitch();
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

    // Handle abort
    let exitReason: 'switch' | 'exit' | null = null;
    let abortController: AbortController | null = null;
    let abortFuture: Future<void> | null = null;
    const turnSteering = createTurnSteeringController();
    const runtimeControls = createRuntimeControls(() => session.thinking);
    session.client.rpcHandlerManager.registerHandler('claude-runtime-control', async input => runtimeControls.request(input));
    // B-507: what is still running in the background, published on the heartbeat.
    const backgroundTasks = createBackgroundTaskTracker();
    // B-913: a turn the model / upstream API ended with an error.
    const turnFailures = createClaudeTurnFailureDetector();
    /** B-913: the prompt as the person wrote it (before project / board context), for the turn label. */
    let lastRawPrompt: string | null = null;
    /** B-913: a pulled prompt starts a turn — the last failure is over, tasks launched now belong to it. */
    const startTurn = <T extends { message: unknown } | null>(next: T): T => {
        if (next) {
            turnFailures.reset();
            session.client.clearTurnFailure();
            backgroundTasks.beginTurn(lastRawPrompt ?? (typeof next.message === 'string' ? next.message : ''));
            lastRawPrompt = null;
        }
        return next;
    };

    async function abort() {
        if (abortController && !abortController.signal.aborted) {
            abortController.abort();
        }
        await abortFuture?.promise;
    }

    async function doAbort() {
        logger.debug('[remote]: doAbort');
        // Open the abort-teardown window BEFORE touching the query so a stray
        // rejection from the escalated hard abort below can never be mistaken
        // for a crash and force-archive the session (see Session.markAborting).
        session.markAborting();
        session.onAbort();
        // B-471: Stop means stop everything the user can see running. The
        // graceful interrupt below ends the foreground turn only — an
        // async-launched sub-agent or a backgrounded command outlives turns by
        // design, so it kept running (and kept spending) after a Stop, with its
        // card spinning forever. Fired here, before the interrupt, so the
        // request reaches a query that is still fully alive; NOT awaited, so
        // the Stop button never waits on it. Each stop lands its own
        // task_notification('stopped').
        void runtimeControls.stopRunningTasks()
            .then((ids) => { if (ids.length > 0) logger.debug(`[remote]: stopped ${ids.length} background task(s) on abort: ${ids.join(', ')}`); })
            .catch((error) => logger.debug('[remote]: stopping background tasks on abort failed', error));
        // Prefer the SDK's graceful interrupt: it stops the current turn but
        // keeps the streaming query — same process, same claudeSessionId — so
        // we neither re-launch a fresh Claude process (a new transcript id that
        // can strand restore on "conversation-missing") nor tear MCP/tools down
        // abruptly. Escalate to the hard abort only if the turn does not
        // actually stop within the grace window (a genuinely wedged turn).
        if (session.thinking) {
            const interrupted = await turnSteering.interruptTurn().catch((e) => {
                logger.debug('[remote]: interruptTurn threw, falling back to hard abort', e);
                return false;
            });
            if (interrupted && await waitForThinkingToStop(ABORT_INTERRUPT_GRACE_MS)) {
                logger.debug('[remote]: interrupt stopped the turn gracefully; query kept alive');
                return;
            }
            logger.debug('[remote]: interrupt did not stop the turn in time; escalating to hard abort');
            // The hard abort ends the query and emits its own "Aborted by
            // user" below; the pending interrupt mark must not be consumed by
            // the NEXT turn's result.
            turnSteering.consumeInterrupted();
        }
        await abort();
    }

    /** Poll until the turn stops thinking or the grace window elapses. */
    async function waitForThinkingToStop(graceMs: number): Promise<boolean> {
        const deadline = Date.now() + graceMs;
        while (Date.now() < deadline) {
            if (!session.thinking) return true;
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
        return !session.thinking;
    }

    async function doSwitch() {
        logger.debug('[remote]: doSwitch');
        if (!exitReason) {
            exitReason = 'switch';
        }
        await abort();
    }

    // When to abort
    session.client.rpcHandlerManager.registerHandler('abort', doAbort); // When abort clicked
    // Steering ends only the foreground turn and keeps the streaming query
    // alive, so the queued follow-up remains in this session without emitting
    // the explicit "Aborted by user" lifecycle event.
    session.client.rpcHandlerManager.registerHandler('steer', async () => {
        await turnSteering.steer();
    });
    session.client.rpcHandlerManager.registerHandler('switch', doSwitch); // When switch clicked

    // B-528: in-place edit/delete of a user prompt. Each prompt is sent with
    // the web message's localId as its transcript uuid (nextMessage below);
    // the later ids of a batched prompt alias to the first.
    const promptAliases = new Map<string, string>();
    const promptUuidFor = (sourceIds: readonly string[] | undefined): string | undefined => {
        const [first, ...rest] = sourceIds ?? [];
        if (first) for (const id of rest) promptAliases.set(id, first);
        if (promptAliases.size > 2000) promptAliases.delete(promptAliases.keys().next().value!);
        return first;
    };
    // Set while a rewind relaunches the query: that abort is not the user's.
    let silentRelaunch = false;
    // B-544: a restarted wrapper has no Session.sessionId until the first
    // spawn; the conversation it will resume is still in `--resume <id>`.
    const agentConversationId = () => session.sessionId ?? pendingResumeId(session.claudeArgs);
    const switchConversation = async (claudeSessionId: string | null) => {
        if (claudeSessionId) session.onSessionFound(claudeSessionId);
        else session.clearSessionId();
        // No live query (startup reconcile runs before the first launch):
        // the next launch simply resumes the new id.
        if (!abortController || abortController.signal.aborted) return;
        silentRelaunch = true;
        await abort();
    };
    // B-544: a rewind is provisional until the durable log confirms it.
    const rewindReconciler = new RewindReconciler({
        now: Date.now,
        readRecord: () => session.client.getMetadata()?.rewind,
        writeRecord: (record) => persistRewindRecord(session.client, record),
        readLog: () => session.client.readLogTail(REWIND_LOG_WINDOW),
        currentClaudeSessionId: () => agentConversationId(),
        readTranscript: async (claudeSessionId) => {
            try {
                return (await readFile(join(getProjectPath(session.path), `${claudeSessionId}.jsonl`), 'utf-8')).split('\n');
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
                throw error;
            }
        },
        switchConversation,
        log: (message, data) => logger.debug(message, data),
    });
    const observeSessionRecord = (body: unknown) => rewindReconciler.observe(body);
    session.client.on('message', observeSessionRecord);
    session.client.rpcHandlerManager.registerHandler('conversation-rewind', createConversationRewind({
        claudeSessionId: () => agentConversationId(),
        projectDir: () => getProjectPath(session.path),
        isThinking: () => session.thinking,
        stopTurn: doAbort,
        waitIdle: waitForThinkingToStop,
        aliases: (sourceId) => {
            const alias = promptAliases.get(sourceId);
            return alias ? [alias] : [];
        },
        switchConversation,
        beginPending: (record) => rewindReconciler.begin(record),
        // B-961b: edit / retry re-sends the prompt's attachments — resolve each
        // (staged copy, else the uploaded blob) before anything is rewound.
        ensureAttachments: (refs) => ensureRewindAttachments({
            happyHomeDir: configuration.happyHomeDir,
            sessionId: session.client.sessionId,
            download: (ref) => session.client.downloadAndDecryptAttachment(ref),
            stage: (attachments) => stageClaudeAttachments(attachments, {
                happyHomeDir: configuration.happyHomeDir,
                sessionId: session.client.sessionId,
            }),
        }, refs),
    }));
    // Removed catch-all stdin handler - now handled by RemoteModeDisplay keyboard handlers

    let livePermissionModeHandler: ((mode: ClaudeSdkPermissionMode) => Promise<ClaudeSdkPermissionMode>) | null = null;
    // Idle (no active query): there is nothing to steer, so just move the
    // process-level mode. The next queued message starts its query with it.
    // Old clients (capability v1) never call this while idle.
    let idlePermissionModeHandler: ((mode: ClaudeSdkPermissionMode) => ClaudeSdkPermissionMode) | null = null;
    session.client.rpcHandlerManager.registerHandler<{ mode?: unknown }, { mode: ClaudeSdkPermissionMode }>(
        'set-permission-mode',
        async (request) => {
            const requestedMode = parseClaudePermissionMode(request?.mode);
            if (!requestedMode) throw new Error('Invalid Claude permission mode');
            if (livePermissionModeHandler) return { mode: await livePermissionModeHandler(requestedMode) };
            if (idlePermissionModeHandler) return { mode: idlePermissionModeHandler(requestedMode) };
            throw new Error('No active Claude query');
        },
    );

    // Create permission handler
    const permissionHandler = new PermissionHandler(session);

    // Before the first launch iteration installs the queue-aware
    // commitPermissionMode, still accept idle mode changes: enforce locally and
    // report upward so runClaude publishes the new effective mode.
    idlePermissionModeHandler = (nextMode) => {
        permissionHandler.handleModeChange(nextMode);
        onPermissionModeChange?.(nextMode);
        return nextMode;
    };

    // Drop any permission requests left over in agent state from a
    // previous CLI process that died while a tool prompt was open. The
    // in-memory pendingRequests map is fresh and empty, but the server
    // still has `requests: { [id]: {...} }` and the app shows a spinner
    // + "Permission required" banner that no click can clear — the
    // previous process is gone and the new one has no record of the id.
    // reset() moves any stale entries to completedRequests with status
    // 'canceled' so the UI reflects what actually happened.
    permissionHandler.reset('Previous CLI process exited before responding');

    // B-309: live draft relay. Deliberately a sibling of the message queue,
    // not a client of it: drafts must not inherit the queue's ordering, its
    // 250ms tool delay, or persistence — they are disposable by design.
    // Off switch mirroring the server's SESSION_STREAM_RELAY_DISABLED, so a
    // machine can stop producing drafts without waiting for a CLI release.
    const streamingEnabled = process.env.HAPPY_SESSION_STREAM_DISABLED !== '1';
    const streamRelay = new StreamRelay({
        send: (frame) => session.client.sendStreamFrame(frame),
    });
    // B-631: which api_retry frames become a persisted row (claudeSystemNotices.ts).
    const apiRetryGate = createClaudeApiRetryGate();

    // Create outgoing message queue
    const messageQueue = new OutgoingMessageQueue(
        (logMessage) => session.client.sendClaudeSessionMessage(logMessage)
    );

    // Set up callback to release delayed messages when permission is requested
    permissionHandler.setOnPermissionRequest((toolCallId: string) => {
        messageQueue.releaseToolCall(toolCallId);
    });

    // Create SDK to Log converter (pass responses from permissions)
    const sdkToLogConverter = new SDKToLogConverter({
        sessionId: session.sessionId || 'unknown',
        cwd: session.path,
        version: process.env.npm_package_version
    }, permissionHandler.getResponses());


    // Handle messages
    let ongoingToolCalls = new Map<string, { parentToolCallId: string | null }>();
    /**
     * B-942 (R67b P3-1): a launch that ended with tool calls still open gives
     * each an "interrupted" result. That result must go out BEFORE the turn is
     * closed: sent after the turn-end (as it was, from `finally`), it opened a
     * turn of its own that nothing ever closed — the next prompt's answer ran
     * inside it, so its turn-end had no turn-start after the prompt and
     * `sessions read --wait` saw `ended: false` forever. Idempotent.
     */
    const settleOngoingToolCalls = () => {
        for (let [toolCallId, { parentToolCallId }] of ongoingToolCalls) {
            const converted = sdkToLogConverter.generateInterruptedToolResult(toolCallId, parentToolCallId);
            if (converted) {
                logger.debug('[remote]: terminating tool call ' + toolCallId + ' parent: ' + parentToolCallId);
                session.client.sendClaudeSessionMessage(converted);
            }
        }
        ongoingToolCalls.clear();
    };
    /** Everything the launch produced goes out, then its open tool calls end — before any turn-end. */
    const settleLaunchOutput = async () => {
        await messageQueue.flush();
        settleOngoingToolCalls();
    };
    let notifiedQuestionToolCalls = new Set<string>();
    const pendingWorktreeToolCalls = new Map<string, { name: string; input: unknown }>();

    function onMessage(message: SDKMessage) {
        // B-555: subscription windows ride the SDK stream; forward, never persist.
        if (message.type === 'rate_limit_event') {
            wrapperRateLimitReporter().observeClaude(message.rate_limit_info);
        }
        runtimeControls.observe(message);
        backgroundTasks.observe(message);
        session.setBackgroundTasks(backgroundTasks.list());
        turnFailures.observe(message);
        session.scheduledWakeups.observe(message);
        // B-631: retries and warnings used to vanish with every other system
        // frame (OutgoingMessageQueue keeps only task_*): a person sitting
        // through a 529 backoff saw a spinner. The first attempt of a retry run
        // is persisted, later ones throttled; every attempt reaches the terminal.
        if (message.type === 'system' && message.subtype === 'api_retry') {
            const notice = describeClaudeApiRetry(message);
            messageBuffer.addMessage(notice, 'status');
            if (apiRetryGate.observe(message, Date.now())) {
                session.client.sendSessionEvent({ type: 'message', message: notice, kind: 'claude-api-retry' });
            }
        } else if (message.type === 'system' && message.subtype === 'informational') {
            const warning = describeClaudeInformational(message);
            if (warning) {
                messageBuffer.addMessage(warning, 'status');
                session.client.sendSessionEvent({ type: 'message', message: warning, kind: 'claude-warning' });
            }
        } else if (message.type === 'result') {
            apiRetryGate.reset();
        }
        // SDK prompt echoes supply checkpoint UUIDs; the app already owns the user bubble.
        if (isRuntimeCheckpointReplay(message)) return;

        // Claude Code emits this synthetic user frame for an interrupted
        // query. It is engine bookkeeping, not conversation content.
        if (message.type === 'user'
            && isClaudeInterruptSentinelContent((message as SDKUserMessage).message.content)) {
            sdkToLogConverter.convert(message);
            return;
        }

        // Write to message log
        formatClaudeMessageForInk(message, messageBuffer);

        // Track active tool calls
        if (message.type === 'assistant') {
            let umessage = message as SDKAssistantMessage;
            if (umessage.message.content && Array.isArray(umessage.message.content)) {
                for (let c of umessage.message.content) {
                    if (c.type === 'tool_use') {
                        logger.debug('[remote]: detected tool use ' + c.id! + ' parent: ' + umessage.parent_tool_use_id);
                        ongoingToolCalls.set(c.id!, { parentToolCallId: umessage.parent_tool_use_id ?? null });
                        if ((umessage.parent_tool_use_id ?? null) === null && c.id && (c.name === 'EnterWorktree' || c.name === 'enter_worktree' || c.name === 'ExitWorktree' || c.name === 'exit_worktree')) {
                            pendingWorktreeToolCalls.set(c.id, { name: c.name, input: c.input });
                        }
                    }
                    // Record top-level assistant text so turn-end can fire a
                    // `reply_done` notification with a meaningful snippet.
                    // Ignore sidechain (sub-agent) output — only the main reply.
                    if (c.type === 'text' && (umessage.parent_tool_use_id ?? null) === null) {
                        session.noteAssistantOutput(typeof c.text === 'string' ? c.text : undefined);
                    }
                }
            }
        }

        // Notify once when Claude asks the user a native clarifying question
        for (const toolCallId of getAskUserQuestionToolCallIds(message)) {
            if (notifiedQuestionToolCalls.has(toolCallId)) {
                continue;
            }
            notifiedQuestionToolCalls.add(toolCallId);
            session.api.push().sendSessionNotification({
                kind: 'question',
                metadata: session.client.getMetadata(),
                data: {
                    sessionId: session.client.sessionId,
                    tool: 'AskUserQuestion',
                    toolCallId,
                    type: 'question_request',
                    provider: 'claude',
                }
            });
        }

        if (message.type === 'user') {
            let umessage = message as SDKUserMessage;
            if (umessage.message.content && Array.isArray(umessage.message.content)) {
                for (let c of umessage.message.content) {
                    if (c.type === 'tool_result' && c.tool_use_id) {
                        ongoingToolCalls.delete(c.tool_use_id);

                        // B-1018: Refresh session metadata.worktree/path when Claude enters or exits a native worktree.
                        const wtCall = pendingWorktreeToolCalls.get(c.tool_use_id);
                        if (wtCall) {
                            pendingWorktreeToolCalls.delete(c.tool_use_id);
                            if (c.is_error !== true) {
                                const transition = extractNativeWorktreeTransition(wtCall.name, wtCall.input, c.content);
                                if (transition?.action === 'enter' && transition.path) {
                                    const wt = resolveSessionWorktree(transition.path);
                                    if (wt) {
                                        session.client.updateMetadata((currentMetadata) => ({
                                            ...currentMetadata,
                                            path: wt.root,
                                            worktree: wt,
                                        }));
                                    }
                                } else if (transition?.action === 'exit') {
                                    const targetPath = transition.path ?? session.path;
                                    const wt = resolveSessionWorktree(targetPath);
                                    session.client.updateMetadata((currentMetadata) => {
                                        const next = { ...currentMetadata, path: targetPath };
                                        if (wt) next.worktree = wt;
                                        else delete next.worktree;
                                        return next;
                                    });
                                }
                            }
                        }

                        // When tool result received, release any delayed messages for this tool call
                        messageQueue.releaseToolCall(c.tool_use_id);
                    }
                }
            }
        }

        // Convert SDK message to log format and send to client
        const logMessage = sdkToLogConverter.convert(message);
        if (logMessage) {
            // Add permissions field to tool result content
            if (logMessage.type === 'user' && logMessage.message?.content) {
                const content = Array.isArray(logMessage.message.content)
                    ? logMessage.message.content
                    : [];

                // Modify the content array to add permissions to each tool_result
                for (let i = 0; i < content.length; i++) {
                    const c = content[i];
                    if (c.type === 'tool_result' && c.tool_use_id) {
                        const responses = permissionHandler.getResponses();
                        const response = responses.get(c.tool_use_id);

                        if (response) {
                            const permissions: PermissionsField = {
                                date: response.receivedAt || Date.now(),
                                result: response.approved ? 'approved' : 'denied'
                            };

                            // Add optional fields if they exist
                            if (response.mode) {
                                permissions.mode = response.mode;
                            }

                            if (response.allowTools && response.allowTools.length > 0) {
                                permissions.allowedTools = response.allowTools;
                            }

                            // Add permissions directly to the tool_result content object
                            content[i] = {
                                ...c,
                                permissions
                            };
                        }
                    }
                }
            }

            // Queue message with optional delay for tool calls
            if (logMessage.type === 'assistant' && message.type === 'assistant') {
                const assistantMsg = message as SDKAssistantMessage;
                const toolCallIds: string[] = [];

                if (assistantMsg.message.content && Array.isArray(assistantMsg.message.content)) {
                    for (const block of assistantMsg.message.content) {
                        if (block.type === 'tool_use' && block.id) {
                            toolCallIds.push(block.id);
                        }
                    }
                }

                if (toolCallIds.length > 0) {
                    // Check if this is a sidechain tool call (has parent_tool_use_id)
                    const isSidechain = assistantMsg.parent_tool_use_id !== undefined;

                    if (!isSidechain) {
                        // Top-level tool call - queue with delay
                        messageQueue.enqueue(logMessage, {
                            delay: 250,
                            toolCallIds
                        });
                        return; // Don't queue again below
                    }
                }
            }

            // Queue all other messages immediately (no delay)
            messageQueue.enqueue(logMessage);
        }

        // Insert a fake message to start the sidechain
        if (message.type === 'assistant') {
            let umessage = message as SDKAssistantMessage;
            if (umessage.message.content && Array.isArray(umessage.message.content)) {
                for (let c of umessage.message.content) {
                    if (c.type === 'tool_use' && c.name === 'Task' && c.input && typeof (c.input as any).prompt === 'string') {
                        const logMessage2 = sdkToLogConverter.convertSidechainUserMessage(c.id!, (c.input as any).prompt);
                        if (logMessage2) {
                            messageQueue.enqueue(logMessage2);
                        }
                    }
                }
            }
        }
    }

    type ParkedMessage = {
        message: MessageParam['content'];
        mode: EnhancedMode;
        uuid?: string;
        /** Already went through `finalize` once (a Query handed it back, B-853, or a redelivery): replayed verbatim. */
        finalized?: boolean;
        /** B-924: the parked batch's prompt localIds, so its replayed turn still knows who sent it (turn origin, board). */
        sourceIds?: string[];
        /** B-940: another session's message — pushed as a synthetic, non-user prompt. */
        synthetic?: boolean;
    };

    try {
        // Process-scoped, NOT per-launch: it carries the parked message across
        // the relaunch that message caused. `reset()` in each launch's finally
        // clears only the adopted mode, which is what makes a fresh launch
        // accept its first message. Parking and adopting live together here on
        // purpose — see launchModeGate.ts.
        const modeGate = new LaunchModeGate<EnhancedMode, ParkedMessage>(session.queue.modeHasher);
        // B-634 ②: uuids already sent a second time after a Query died under them (once only).
        const redeliveredCommands = new Set<string>();
        // B-940b: what this launcher holds without having handed it to Claude
        // Code — the live Query's held / in-hand pulls and the parked message.
        // An exiting process hands these to the next wrapper (runClaude cleanup).
        let liveUndelivered: (() => string[]) | null = null;
        const parkedSourceIds = (): string[] => {
            const parked = modeGate.parkedMessage;
            if (!parked) return [];
            return parked.sourceIds ?? (parked.uuid ? [parked.uuid] : []);
        };
        session.setUndeliveredProbe(() => [...(liveUndelivered?.() ?? []), ...parkedSourceIds()]);

        // Track session ID to detect when it actually changes
        // This prevents context loss when mode changes (permission mode, model, etc.)
        // without starting a new session. Only reset parent chain when session ID
        // actually changes (e.g., new session started or /clear command used).
        // See: https://github.com/anthropics/happy-cli/issues/143
        let previousSessionId: string | null = null;
        // B-544: before the first prompt runs, settle what an earlier process
        // left behind (pending rewind, or a legacy unconfirmed rewound copy).
        // Bounded: a slow server must not hold the session hostage.
        await Promise.race([
            rewindReconciler.startup().catch((error) => logger.debug('[rewind] startup reconcile failed', error)),
            new Promise((resolve) => setTimeout(resolve, REWIND_STARTUP_BUDGET_MS).unref?.()),
        ]);
        // B-939d: once runClaude's exit cleanup began (session.exiting) no new
        // Query starts — Claude Code's 143 exit from that cleanup used to fall
        // into the relaunch below and hand the next queued prompt to a process
        // about to be killed.
        while (!exitReason && !session.exiting) {
            logger.debug('[remote]: launch');
            messageBuffer.addMessage('═'.repeat(40), 'status');

            // Only reset parent chain and show "new session" message when session ID actually changes
            const isNewSession = session.sessionId !== previousSessionId;
            if (isNewSession) {
                messageBuffer.addMessage('Starting new Claude session...', 'status');
                permissionHandler.reset(); // Reset permissions before starting new session
                sdkToLogConverter.resetParentChain(); // Reset parent chain for new conversation
                logger.debug(`[remote]: New session detected (previous: ${previousSessionId}, current: ${session.sessionId})`);
            } else {
                messageBuffer.addMessage('Continuing Claude session...', 'status');
                logger.debug(`[remote]: Continuing existing session: ${session.sessionId}`);
            }

            previousSessionId = session.sessionId;
            const controller = new AbortController();
            abortController = controller;
            abortFuture = new Future<void>();
            // Process-level mode owner: every path that changes the effective mode
            // (idle RPC, plan approval, approve-with-mode) lands here so the queue
            // hash, the local enforcer and runClaude's published metadata agree.
            const commitPermissionMode = (nextMode: ClaudeSdkPermissionMode): ClaudeSdkPermissionMode => {
                permissionHandler.handleModeChange(nextMode);
                modeGate.amend({ permissionMode: nextMode });
                // B-262 batch 2: messages already queued carry the mode snapshot
                // taken when they were enqueued. An explicit switch (idle RPC,
                // plan approval, approve-with-mode) is newer than all of them —
                // rewrite their snapshots so the next queued message cannot
                // pull the process back to a stale plan/default.
                rewriteQueuedPermissionMode(session.queue.queue, session.queue.modeHasher, nextMode);
                modeGate.amendParked({ permissionMode: nextMode });
                onPermissionModeChange?.(nextMode);
                return nextMode;
            };
            idlePermissionModeHandler = commitPermissionMode;
            permissionHandler.setOnModeChanged((nextMode) => { commitPermissionMode(nextMode); });
            let launchPrewarm: ClaudePrewarmLease | null = null;
            try {
                const attachmentDirectory = chatAttachmentDirectory(configuration.happyHomeDir, session.client.sessionId);
                await ensurePrivateDirectory(attachmentDirectory);
                // B-515: only the process's first remote launch may prewarm
                // (take() hands the lease out once).
                launchPrewarm = session.takeClaudePrewarm();
                let startArgsUsed = false;
                const remoteResult = await claudeRemote({
                    prewarm: launchPrewarm ?? undefined,
                    sessionId: session.sessionId,
                    path: session.path,
                    additionalDirectories: [attachmentDirectory, ...(session.mainAgentGuard?.extraDirectories ?? [])],
                    sandboxEnabled: Boolean(session.sandboxConfig?.enabled),
                    transcriptPathHints: session.transcriptPathHints ?? undefined,
                    preToolUseHook: session.mainAgentGuard?.preToolUse,
                    extraSystemPrompt: session.mainAgentGuard?.systemPrompt,
                    allowedTools: session.allowedTools ?? [],
                    mcpServers: session.mcpServers,
                    hookSettingsPath: session.hookSettingsPath,
                    jsRuntime: session.jsRuntime,
                    canCallTool: permissionHandler.handleToolCall,
                    onElicitation: permissionHandler.handleElicitation,
                    onUserDialog: permissionHandler.handleUserDialog,
                    isAborted: (toolCallId: string) => {
                        return permissionHandler.isAborted(toolCallId);
                    },
                    nextMessage: async () => startTurn(await (async () => {
                        // takeParked() adopts as it hands the message over — this
                        // launch exists BECAUSE of that mode. (The two used to be
                        // separate steps and the adopt was missing: B-292.)
                        // B-645: the project prefix / digest is added to exactly what reaches
                        // the SDK, and `onPromptFinalized` records that same string (the JSONL
                        // dedupe compares against what the SDK writes).
                        // B-766: localIds of the batch being finalized (queue path, or a parked replay's stored ones — B-924).
                        let batchSourceIds: string[] | undefined;
                        const finalize = async (prompt: string): Promise<string> => {
                            lastRawPrompt = prompt;
                            // B-766: the turn starts here (owner questions it answers, `this_turn` anchor) and
                            // a lead's prompt carries the open briefing-board items.
                            const out = await finalizeRemotePrompt(prompt, {
                                board: leadBoardFor(session.client),
                                project: session.projectInjector,
                                onTurnStart: (ids) => session.client.emit('turn-started', ids),
                                sourceIds: batchSourceIds,
                            });
                            onPromptFinalized?.(out);
                            return out;
                        };
                        const parked = modeGate.takeParked();
                        if (parked) {
                            // B-924: a message parked for a mode change (e.g. the owner switched model) keeps its localIds.
                            batchSourceIds = parked.sourceIds;
                            permissionHandler.handleModeChange(parked.mode.permissionMode);
                            if (parked.finalized) {
                                if (typeof parked.message === 'string') onPromptFinalized?.(parked.message);
                                return parked;
                            }
                            if (typeof parked.message === 'string') return { ...parked, message: await finalize(parked.message) };
                            return parked;
                        }

                        // B-544: while a rewind is pending, prompts wait for the
                        // verdict (confirm keeps the copy, revert relaunches on
                        // the source) — the edited prompt never runs on the
                        // wrong conversation.
                        await rewindReconciler.settled(controller.signal);
                        let msg = await session.queue.waitForMessagesAndGetAsString(controller.signal);
                        batchSourceIds = msg?.sourceIds;

                        // Check if mode has changed
                        if (msg) {
                            if (shouldRelaunchForMessage(modeGate.requiresRelaunch(msg.hash, msg.isolate && isolateRequiresRelaunch(msg.message)), msg.message)) {
                                logger.debug('[remote]: mode has changed, pending message');
                                const bgNotice = backgroundRelaunchNotice(backgroundTasks.list().length);
                                if (bgNotice) {
                                    session.client.sendSessionEvent({ type: 'message', message: bgNotice });
                                }
                                // Stage NOW, not on replay: the queue item is the
                                // only reference to these bytes
                                // (drainAttachmentsForUserMessage hands the bucket
                                // over destructively), and the replay path returns
                                // the parked value verbatim. Parking the raw
                                // message dropped every attachment that travelled
                                // with a mode change — silently, with the model
                                // answering as if no image had been sent.
                                const parkedAttachments = msg.attachments ?? [];
                                const parkedStaged = parkedAttachments.length > 0
                                    ? await stageClaudeAttachments(parkedAttachments, {
                                        happyHomeDir: configuration.happyHomeDir,
                                        sessionId: session.client.sessionId,
                                    })
                                    : [];
                                modeGate.park({
                                    message: parkedStaged.length > 0
                                        ? appendStagedAttachmentsToPrompt(msg.message, parkedStaged)
                                        : msg.message,
                                    mode: msg.mode,
                                    uuid: promptUuidFor(msg.sourceIds),
                                    sourceIds: msg.sourceIds,
                                    ...(msg.nonUser ? { synthetic: true } : {}),
                                });
                                return null;
                            }
                            modeGate.adopt(msg.mode);
                            permissionHandler.handleModeChange(msg.mode.permissionMode);

                            // Per-message attachments are already claimed by the message
                            // when it was pushed onto the queue, so there is no race window
                            // to wait out here — just consume what travelled with the batch.
                            const attachments = msg.attachments ?? [];
                            if (attachments.length > 0) {
                                const staged = await stageClaudeAttachments(attachments, {
                                    happyHomeDir: configuration.happyHomeDir,
                                    sessionId: session.client.sessionId,
                                });
                                logger.debug(`[remote] Staged ${staged.length} attachment(s) for the coding agent`);
                                const withAttachments = await finalize(appendStagedAttachmentsToPrompt(msg.message, staged));
                                return {
                                    message: withAttachments,
                                    mode: msg.mode,
                                    enqueuedAt: msg.enqueuedAt,
                                    uuid: promptUuidFor(msg.sourceIds),
                                    sourceIds: msg.sourceIds,
                                    ...(msg.nonUser ? { synthetic: true } : {}),
                                };
                            }

                            const finalized = await finalize(msg.message);
                            return {
                                message: finalized,
                                mode: msg.mode,
                                enqueuedAt: msg.enqueuedAt,
                                uuid: promptUuidFor(msg.sourceIds),
                                sourceIds: msg.sourceIds,
                                ...(msg.nonUser ? { synthetic: true } : {}),
                            }
                        }

                        // Exit
                        return null;
                    })()),
                    // B-940b (QA-T P3): an owner message this Query can run now
                    // (no relaunch, nothing parked) goes before a held session message.
                    ownerWaiting: () => {
                        if (modeGate.hasParked) return false;
                        const head = session.queue.ownerHead();
                        return head !== null && !shouldRelaunchForMessage(modeGate.requiresRelaunch(head.modeHash, head.isolate && isolateRequiresRelaunch(head.message)), head.message);
                    },
                    onSessionFound: (sessionId) => {
                        // Update converter's session ID when new session is found
                        sdkToLogConverter.updateSessionId(sessionId);
                        session.onSessionFound(sessionId);
                    },
                    onSDKMetadata: (metadata) => {
                        logger.debug('[remote] SDK metadata received, updating session:', {
                            toolCount: metadata.tools?.length ?? 0,
                            slashCommandCount: metadata.slashCommands?.length ?? 0,
                            mcpServerCount: metadata.mcpServers?.length ?? 0,
                            skillCount: metadata.skills?.length ?? 0,
                        });
                        session.client.updateMetadata((currentMetadata) =>
                            applyClaudeSdkMetadata(currentMetadata, metadata));
                        if (metadata.permissionMode) onEffectivePermissionMode?.(metadata.permissionMode);
                    },
                    onRunFacts: (facts) => {
                        // B-849b: every turn asks; write only what changed.
                        const current = session.client.getMetadata();
                        if (current && applyClaudeRunFacts(current, facts) === current) return;
                        session.client.updateMetadata((currentMetadata) => applyClaudeRunFacts(currentMetadata, facts));
                    },
                    onQueryReady: (q) => {
                        runtimeControls.setQuery(q);
                        // A new Claude Code process starts with no background
                        // tasks (SDK: reset the set whenever the process restarts).
                        backgroundTasks.reset();
                        session.setBackgroundTasks([]);
                        turnSteering.setInterrupt(q.interrupt);
                        liveUndelivered = q.undeliveredSourceIds;
                        // B-482: /btw answers inside this process while it lives.
                        session.setSideQuestionLive({ ask: q.sideQuestion, canControl: q.canControl });
                        session.setSteerHandler(async (input) => {
                            // Steer injects into the RUNNING turn, so it is only
                            // legal when the live Query was built for this mode.
                            // The gate's hash covers exactly what query() fixes at
                            // creation — `model` is deliberately NOT among them
                            // (claudeModeHash): a steer that also moves the model
                            // is accepted and runs on the loaded model, and
                            // claudeRemote.steer keeps that model so the switch
                            // still lands at the next turn boundary.
                            if (!modeGate.matches(input.mode)) return false;

                            let message: MessageParam['content'] = input.message;
                            if (input.attachments?.length) {
                                const staged = await stageClaudeAttachments(input.attachments, {
                                    happyHomeDir: configuration.happyHomeDir,
                                    sessionId: session.client.sessionId,
                                });
                                message = appendStagedAttachmentsToPrompt(input.message, staged);
                            }

                            // Staging can outlive the turn. Recheck before
                            // touching the live input stream; false falls back
                            // to the ordinary durable queue in runClaude.
                            if (!session.thinking || !modeGate.matches(input.mode)) return false;
                            if (typeof message === 'string') onPromptFinalized?.(message);
                            q.steer(message, input.mode, input.localKey, input.synthetic);
                            return true;
                        });
                        permissionHandler.setPermissionModeUpdater(async (mode) => {
                            await q.setPermissionMode(mode);
                        });
                        livePermissionModeHandler = async (nextMode) => {
                            await permissionHandler.setLivePermissionMode(nextMode);
                            modeGate.amend({ permissionMode: nextMode });
                            onPermissionModeChange?.(nextMode);
                            return nextMode;
                        };
                    },
                    onThinkingChange: session.onThinkingChange,
                    onStreamFrame: streamingEnabled ? (frame) => streamRelay.ingest(frame) : undefined,
                    claudeEnvVars: session.claudeEnvVars,
                    claudeArgs: session.claudeArgs,
                    onMessage,
                    onCompletionEvent: (message: string, kind?: string) => {
                        logger.debug('[remote]: Completion event received:', contentLogMetadata(message));
                        session.client.sendSessionEvent(kind ? { type: 'message', message, kind } : { type: 'message', message });
                    },
                    onAuthFailure: (reason: string) => {
                        // B-850a: with an account bound, the account was
                        // rejected — not the machine login. Mark the account
                        // (daemon republishes it as expired/invalid) and skip
                        // the machine-auth card and re-probe.
                        const accountFailure = noteAccountAuthFailure();
                        if (accountFailure) {
                            session.client.sendSessionEvent({ type: 'message', message: `Account "${accountFailure.label}" was rejected (${accountFailure.status}): ${reason}. Sign in again or switch accounts.`, kind: 'agent-profile-auth-failed' });
                            return;
                        }
                        // B-276: structured marker for the web (old web strips
                        // `kind`; the plain-text event above still renders) +
                        // immediate daemon re-probe.
                        session.client.sendSessionEvent({ type: 'message', message: `Claude Code auth: ${reason}`, kind: 'claude-auth-failed' });
                        void notifyDaemonClaudeAuthFailed(session.client.sessionId)
                            .catch((error) => logger.debug('[remote]: auth_failed report to daemon failed:', error));
                    },
                    onSessionReset: () => {
                        logger.debug('[remote]: Session reset');
                        session.clearSessionId();
                    },
                    // B-631: a Stop swept these user messages (steers, or prompts
                    // queued behind a pre-empting steer's turn) before the model
                    // read them — the same tombstone a destroyed queue item gets
                    // (B-332), so the web shows them as not delivered, not answered.
                    retiredModels: session.retiredModels,
                    longContext: session.longContextPolicy ?? undefined,
                    // B-634 ②: messages the Query ended without Claude Code ever
                    // starting them — sent once more, or tombstoned (B-332).
                    onCommandsUnconfirmed: (commands, { aborted }) => {
                        const plan = planUnconfirmedCommands(commands, {
                            aborted: aborted || exitReason !== null || session.exiting,
                            parkFree: !modeGate.hasParked,
                            redelivered: redeliveredCommands,
                        });
                        if (plan.redeliver) {
                            redeliveredCommands.add(plan.redeliver.uuid);
                            logger.debug(`[remote]: re-sending unconfirmed user message ${plan.redeliver.uuid} into the next launch`);
                            modeGate.park({ message: plan.redeliver.payload.message, mode: plan.redeliver.payload.mode, uuid: plan.redeliver.uuid, finalized: true });
                        }
                        if (plan.tombstone.length > 0) {
                            logger.debug(`[remote]: ${plan.tombstone.length} user message(s) never started before the query ended`);
                            session.client.sendQueueCancelReason(plan.tombstone, 'aborted');
                        }
                    },
                    // B-853: the Query's input closed while this message was in
                    // hand — it never reached Claude Code. Run it first in the
                    // next launch (it was pulled before anything still queued);
                    // only when that slot is taken does the web get a tombstone
                    // it can put back and resend, never silence. Leaving remote
                    // mode is the user's stop (`aborted`); otherwise the Query
                    // was replaced before it took the message (`restarted`).
                    // B-939c: a stored project message routed to this session counts as delivered once pushed.
                    // B-939d: not while the process is exiting — Claude Code is about to be terminated.
                    onPromptPushed: (sourceIds) => { if (!session.exiting) session.projectInjector.handed(sourceIds); },
                    onUndeliveredMessage: (message) => {
                        const parked = planUndeliveredMessage(message, { parkFree: !modeGate.hasParked, exiting: exitReason !== null });
                        if (parked) {
                            // B-940b: parked for this process's next launch. If the process is
                            // exiting instead, runClaude's exit stamp lists it for the next wrapper.
                            // B-940c: say which — after the stamp there is no next launch here.
                            logger.debug(session.exitDisposed
                                ? `[remote]: pulled message ${message.uuid ?? '(no uuid)'} missed its Query while the process is exiting; the exit stamp already handed it to the next wrapper or marked it not delivered`
                                : `[remote]: pulled message ${message.uuid ?? '(no uuid)'} missed its Query; parked to run first in the next launch`);
                            modeGate.park(parked);
                        } else if (message.uuid) {
                            logger.debug(`[remote]: pulled message ${message.uuid} missed its Query and cannot be replayed`);
                            session.client.sendQueueCancelReason([message.uuid], exitReason !== null ? 'aborted' : 'restarted');
                        } else {
                            logger.warn('[remote]: pulled message missed its Query and carries no uuid to tombstone');
                        }
                    },
                    onCommandsDropped: (uuids) => {
                        logger.debug(`[remote]: ${uuids.length} user message(s) never read before the turn ended`);
                        session.client.sendQueueCancelReason(uuids, 'aborted');
                    },
                    onReady: (result) => {
                        if (turnSteering.consumeReady()) {
                            session.client.closeClaudeSessionTurn('cancelled');
                            return;
                        }
                        // B-468: the stop button's graceful interrupt. Same
                        // lifecycle as the hard abort (turn cancelled + the
                        // "Aborted by user" event the web renders as 已由你停止),
                        // and no "Session error" push for a stop the user asked for.
                        if (turnSteering.consumeInterrupted()) {
                            session.client.closeClaudeSessionTurn('cancelled');
                            session.client.sendSessionEvent({ type: 'message', message: 'Aborted by user' });
                            return;
                        }
                        // B-913: a model / upstream API error ended this turn — say so
                        // (agentState turnFailure → banner + sidebar marker) and push
                        // once, unless the next prompt is already waiting to run.
                        const apiErrorText = turnFailures.apiErrorText();
                        const failure = turnFailures.conclude(result);
                        if (failure) {
                            session.client.setTurnFailure(failure);
                            // B-924 (QA P2-5): a main agent turn the owner did not start ends without a push.
                            const idle = !modeGate.hasParked && session.queue.size() === 0 && !session.client.promptQueueHasPending()
                                && !silentMainAgentTurn(session.mainAgentGuard != null);
                            if (idle) {
                                session.api.push().sendTurnFailedNotification({
                                    sessionId: session.client.sessionId,
                                    metadata: session.client.getMetadata(),
                                    provider: 'claude',
                                    summary: failure.summary,
                                });
                            }
                        } else {
                            session.client.clearTurnFailure();
                        }
                        applyClaudeResultLifecycle(result, {
                            closeCompleted: () => session.client.closeClaudeSessionTurn('completed'),
                            closeFailed: (error) => session.client.closeClaudeSessionTurn('failed', { error }),
                            onFailed: (error) => session.onSessionError(error),
                            onCompleted: () => {
                                // B-509: prompts still queued on the server are work
                                // this process is about to pull — not "waiting for the user".
                                const idle = !modeGate.hasParked && session.queue.size() === 0 && !session.client.promptQueueHasPending();
                                // Account-encrypted feed notification on turn end:
                                // reply_done if Claude produced output, else input_needed
                                // when the session is idle awaiting the user (best-effort).
                                session.onTurnEnd(idle);
                                // B-924 (QA P2-5): a main agent turn the owner did not start (automation, script, Lead)
                                // ends silently; what it has to say goes on the board (its notify report obeys quiet hours).
                                if (idle && !silentMainAgentTurn(session.mainAgentGuard != null)) {
                                    session.api.push().sendSessionNotification({
                                        kind: 'done',
                                        metadata: session.client.getMetadata(),
                                        data: {
                                            sessionId: session.client.sessionId,
                                            type: 'ready',
                                            provider: 'claude',
                                        }
                                    });
                                }
                            },
                        }, apiErrorText);
                    },
                    signal: abortController.signal,
                    onStartArgsUsed: () => { startArgsUsed = true; },
                });

                // Consume one-time Claude flags only once a Claude process ran
                // on them. A launch that ends first — the first message after a
                // wrapper restart is isolated (/compact) and parked for the next
                // launch — must leave `--resume` for that launch, or it starts
                // an empty conversation and the history is gone (QA21).
                if (startArgsUsed) session.consumeOneTimeFlags();
                
                if (!exitReason && !session.exiting && abortController.signal.aborted && !silentRelaunch) {
                    await settleLaunchOutput();
                    session.client.closeClaudeSessionTurn('cancelled');
                    session.client.sendSessionEvent({ type: 'message', message: 'Aborted by user' });
                }
            } catch (e) {
                logger.debug('[remote]: launch error', e);
                // B-939d: Claude Code killed by the exit cleanup is not a failed turn, and is never relaunched.
                if (!exitReason && !session.exiting) {
                    await settleLaunchOutput();
                    if (isClaudeEdeOnlySdkError(e)) {
                        session.client.closeClaudeSessionTurn('cancelled');
                        continue;
                    }
                    // B-631: the SDK's error already says why (`exited with code N.
                    // stderr: …`). The web renders a failed turn-end's `error` as
                    // its own line, so the session event is the outlet only when
                    // no turn was open to carry it — never both.
                    const exit = describeClaudeProcessExit(e);
                    const closed = session.client.closeClaudeSessionTurn('failed', { error: exit });
                    if (!closed) session.client.sendSessionEvent({ type: 'message', message: exit, kind: 'claude-process-exit' });
                    // Account-encrypted feed notification (best-effort).
                    session.onSessionError(exit);
                    continue;
                }
            } finally {
                // Never leave a warm process behind a launch that ended
                // (no-op once adopted or already discarded).
                launchPrewarm?.discard('launch-ended');

                runtimeControls.setQuery(null);
                backgroundTasks.reset();
                session.setBackgroundTasks([]);
                turnSteering.reset();
                session.setSteerHandler(null);
                session.setSideQuestionLive(null);
                liveUndelivered = null;
                livePermissionModeHandler = null;
                permissionHandler.setPermissionModeUpdater(undefined);
                sdkToLogConverter.resetTransientState();

                logger.debug('[remote]: launch finally');

                // Terminate all ongoing tool calls (already done before a failed / cancelled turn-end).
                settleOngoingToolCalls();

                // Flush any remaining messages in the queue
                logger.debug('[remote]: flushing message queue');
                await messageQueue.flush();
                messageQueue.destroy();
                logger.debug('[remote]: message queue flushed');

                // Sweep AFTER the flush, never before. `turn-end` starts a
                // 1.5s countdown on the web, and the bypass channel already
                // outruns the message queue (which holds tool_use frames for
                // 250ms) — arming it while this turn's messages were still
                // queued could blank the transcript's tail before they land.
                streamRelay.endTurn();
                streamRelay.dispose();

                // Reset abort controller and future
                abortController = null;
                silentRelaunch = false;
                abortFuture?.resolve(undefined);
                abortFuture = null;
                logger.debug('[remote]: launch done');
                permissionHandler.reset();
                modeGate.reset();
            }
        }
        // B-853: a message parked for a launch that will never come (Ctrl-C,
        // switch to local) is reported, not dropped with the launcher.
        // B-939d: not when the process is exiting — the exit stamp already
        // listed what this launcher held (B-940b), so a tombstone would
        // contradict the hand-over.
        const stranded = modeGate.takeParked();
        if (stranded?.uuid && session.exiting) {
            logger.debug(`[remote]: process exiting with parked message ${stranded.uuid}; left to the exit stamp`);
        } else if (stranded?.uuid) {
            logger.debug(`[remote]: leaving remote mode with parked message ${stranded.uuid}; tombstoning it`);
            session.client.sendQueueCancelReason([stranded.uuid], 'aborted');
        }
    } finally {
        session.client.off('message', observeSessionRecord);
        rewindReconciler.dispose();

        // Clean up permission handler
        permissionHandler.reset();

        // Reset Terminal
        const t0 = Date.now();
        logger.debug(`[remote]: cleanup begin exitReason=${exitReason} hasInk=${!!inkInstance} rawMode=${(process.stdin as any).isRaw}`);
        if (inkInstance) {
            inkInstance.unmount();
        }
        logger.debug(`[remote]: ink.unmount() done +${Date.now() - t0}ms rawMode=${(process.stdin as any).isRaw}`);

        // Drain any keystrokes that landed in stdin while Ink owned it (e.g.
        // extra spaces from the double-space switch confirmation, or anything
        // typed before the user perceives that the switch has completed) so
        // they don't leak into the next interactive child process when local
        // mode takes stdin back via stdio: 'inherit'. Raw mode stays on for
        // the whole window so the kernel does not echo any in-flight bytes
        // at whatever screen position Ink last left the cursor.
        await cleanupStdinAfterInk({
            stdin: process.stdin,
            drainMs: 150,
            onDebug: (event) => {
                logger.debug(`[remote]: stdin drain ${event.bytes}B / ${event.chunks} chunk(s) +${Date.now() - t0}ms`);
            },
        });
        logger.debug(`[remote]: cleanup done +${Date.now() - t0}ms rawMode=${(process.stdin as any).isRaw}`);
        messageBuffer.clear();

        // Resolve abort future
        if (abortFuture) { // Just in case of error
            abortFuture.resolve(undefined);
        }
    }

    return exitReason || 'exit';
}
