/**
 * Message Reducer for Real-time Sync System
 * 
 * This reducer is the core message processing engine that transforms raw messages from
 * the sync system into a structured, deduplicated message history. It handles complex
 * scenarios including tool permissions, sidechains, and message deduplication.
 * 
 * ## Core Responsibilities:
 * 
 * 1. **Message Deduplication**: Prevents duplicate messages using multiple tracking mechanisms:
 *    - localId tracking for user messages
 *    - messageId tracking for all messages
 *    - Permission ID tracking for tool permissions
 * 
 * 2. **Tool Permission Management**: Integrates with AgentState to handle tool permissions:
 *    - Creates placeholder messages for pending permission requests
 *    - Updates permission status (pending → approved/denied/canceled)
 *    - Matches incoming tool calls to approved permissions
 *    - Prioritizes tool calls over permissions when both exist
 * 
 * 3. **Tool Call Lifecycle**: Manages the complete lifecycle of tool calls:
 *    - Creation from permission requests or direct tool calls
 *    - Matching tool calls to existing permission messages
 *    - Processing tool results and updating states
 *    - Handling errors and completion states
 * 
 * 4. **Sidechain Processing**: Handles nested conversation branches (sidechains):
 *    - Identifies sidechain messages using the tracer
 *    - Stores sidechain messages separately
 *    - Links sidechains to their parent tool calls
 * 
 * ## Processing Phases:
 * 
 * The reducer processes messages in a specific order to ensure correct behavior:
 * 
 * **Phase 0: AgentState Permissions**
 *   - Processes pending and completed permission requests
 *   - Creates tool messages for permissions
 *   - Skips completed permissions if matching tool call (same name AND arguments) exists in incoming messages
 *   - Phase 2 will handle matching tool calls to existing permission messages
 * 
 * **Phase 0.5: Message-to-Event Conversion**
 *   - Parses messages to check if they should be converted to events
 *   - Converts matching messages to events immediately
 *   - Converted messages skip all subsequent processing phases
 *   - Supports user commands, tool results, and metadata-driven conversions
 * 
 * **Phase 1: User and Text Messages**
 *   - Processes user messages with deduplication
 *   - Processes agent text messages
 *   - Skips tool calls for later phases
 * 
 * **Phase 2: Tool Calls**
 *   - Processes incoming tool calls from agents
 *   - Matches to existing permission messages when possible
 *   - Creates new tool messages when no match exists
 *   - Prioritizes newest permission when multiple matches
 * 
 * **Phase 3: Tool Results**
 *   - Updates tool messages with results
 *   - Sets completion or error states
 *   - Updates completion timestamps
 * 
 * **Phase 4: Sidechains**
 *   - Processes sidechain messages separately
 *   - Stores in sidechain map linked to parent tool
 *   - Handles nested tool calls within sidechains
 * 
 * **Phase 5: Mode Switch Events**
 *   - Processes agent event messages
 *   - Handles mode changes and other events
 * 
 * ## Key Behaviors:
 * 
 * - **Idempotency**: Calling the reducer multiple times with the same data produces no duplicates
 * - **Priority Rules**: When both tool calls and permissions exist, tool calls take priority
 * - **Argument Matching**: Tool calls match to permissions based on both name AND arguments
 * - **Timestamp Preservation**: Original timestamps are preserved when matching tools to permissions
 * - **State Persistence**: The ReducerState maintains all mappings across calls
 * - **Message Immutability**: NEVER modify message timestamps or core properties after creation
 *   Messages can only have their tool state/result updated, never their creation metadata
 * - **Timestamp Preservation**: NEVER change a message's createdAt timestamp. The timestamp
 *   represents when the message was originally created and must be preserved throughout all
 *   processing phases. This is critical for maintaining correct message ordering.
 * 
 * ## Permission Matching Algorithm:
 * 
 * When a tool call arrives, the matching algorithm:
 * 1. Checks if the tool has already been processed (via toolIdToMessageId)
 * 2. Searches for approved permission messages with:
 *    - Same tool name
 *    - Matching arguments (deep equality)
 *    - Not already linked to another tool
 * 3. Prioritizes the newest matching permission
 * 4. Updates the permission message with tool execution details
 * 5. Falls back to creating a new tool message if no match
 * 
 * ## Data Flow:
 * 
 * Raw Messages → Normalizer → Reducer → Structured Messages
 *                              ↑
 *                         AgentState
 * 
 * The reducer receives:
 * - Normalized messages from the sync system
 * - Current AgentState with permission information
 * 
 * And produces:
 * - Structured Message objects for UI rendering
 * - Updated internal state for future processing
 */

import { Message, SendState, ToolCall } from "../typesMessage";
import { AgentEvent, NormalizedMessage, UsageData } from "../typesRaw";
import { createTracer, traceMessages, TracerState } from "./reducerTracer";
import { AgentState, TodoItem, TodoItemsSchema } from "../storageTypes";
import { MessageMeta } from "../typesMessageMeta";
import { parseMessageAsEvent } from "./messageToEvent";
import { compareMessagesNewestFirst, sortIncomingBySeq } from "../messageOrder";
import { firstTurnEndForQueuedInput, TurnEndBoundary } from "../queuedInput";

type TurnUsage = {
    inputTokens: number;
    outputTokens: number;
    cacheCreation?: number;
    cacheRead?: number;
};

type TurnMeta = NonNullable<Extract<AgentEvent, { type: 'ready' }>['turnMeta']>;

type ReducerMessage = {
    id: string;
    realID: string | null;
    createdAt: number;
    /**
     * Server-assigned sequence number of the source message (conversation
     * order). Undefined for messages synthesized locally (agent-state
     * permission requests, optimistic sends). Primary ordering key for
     * rendering — createdAt ties are common because the server stamps a
     * whole POSTed batch with one transaction timestamp.
     */
    seq?: number | null;
    /**
     * Monotonic creation counter within this reducer state. Last-resort
     * ordering tiebreaker when both seq and createdAt tie (e.g. several
     * blocks of one source message, which share seq and createdAt).
     */
    sortOrder: number;
    role: 'user' | 'agent';
    localId?: string | null;
    inputState?: 'queued' | 'canceled';
    /** B-332: reason from a CLI-originated queue-cancel tombstone (typesMessage.ts). */
    cancelReason?: string;
    displaySeq?: number | null;
    displayAt?: number;
    /**
     * B-521: verdict of `landedOnIdleAgent`, cached once decidable — true means
     * the input was stamped queued but the agent was idle when it landed.
     */
    landedIdle?: boolean;
    /**
     * B-519: a sub-agent status row's NEWEST event (seq/time). The row itself
     * stays anchored at its earliest event; only these advance.
     */
    lifecycleSeq?: number | null;
    lifecycleAt?: number;
    text: string | null;
    isThinking?: boolean;
    event: AgentEvent | null;
    tool: ToolCall | null;
    meta?: MessageMeta;
    claudeUuid?: string;
    codexItemId?: string;
    // Per-turn metadata. `usage` is the per-message usage from the assistant
    // message itself; cost/duration/numTurns are stamped from the SDK result
    // (turn-end) onto the turn's final agent-text message.
    usage?: TurnUsage;
    costUsd?: number;
    totalDurationMs?: number;
    numTurns?: number;
    /** B-980: stamped from turn-end with the per-turn metadata. */
    turnId?: string;
    isTurnAnswer?: boolean;
    modelRequestIds?: string[];
}

type StoredPermission = {
    tool: string;
    arguments: any;
    createdAt: number;
    completedAt?: number;
    status: 'pending' | 'approved' | 'denied' | 'canceled';
    reason?: string;
    mode?: string;
    allowedTools?: string[];
    decision?: 'approved' | 'approved_for_session' | 'denied' | 'abort';
};

/** Content of a `tool-result` message part (mirrors typesRaw NormalizedMessage). */
type ToolResultContent = {
    type: 'tool-result';
    tool_use_id: string;
    content: any;
    is_error: boolean;
    truncated?: boolean;
    uuid: string;
    parentUUID: string | null;
    permissions?: {
        date: number;
        result: 'approved' | 'denied';
        mode?: string;
        allowedTools?: string[];
        decision?: 'approved' | 'approved_for_session' | 'denied' | 'abort';
    };
};

export type ReducerState = {
    toolIdToMessageId: Map<string, string>; // toolId/permissionId -> messageId (since they're the same now)
    codexCollaborationUpdatedAt: Map<string, number>;
    sidechainToolIdToMessageId: Map<string, string>; // toolId -> sidechain messageId (for dual tracking)
    // tool-result whose tool-call message hasn't been seen yet. Backward backfill
    // paginates newest→oldest, so a result page can arrive before its (older)
    // tool-call page. Instead of dropping the orphan result (→ tool stuck
    // "running" forever), stash it here keyed by tool_use_id and apply it when
    // the tool-call finally arrives in Phase 2 — decoupled from page arrival order.
    pendingToolResults: Map<string, { result: ToolResultContent; createdAt: number }>;
    /** Root answer and turn-end may be on different history pages, in either order. */
    feedbackTurns: Map<string, {
        startSeq?: number;
        activity?: ReducerMessage;
        answer?: ReducerMessage;
        ends?: Array<TurnEndBoundary & { ids: string[]; completed: boolean; cancelled: boolean; meta: TurnMeta }>;
        requestIds?: string[];
    }>;
    permissions: Map<string, StoredPermission>; // Store permission details by ID for quick lookup
    localIds: Map<string, string>;
    messageIds: Map<string, string>; // originalId -> internalId
    subagentIdToMessageId: Map<string, string>; // lifecycle id -> single visible status row
    messages: Map<string, ReducerMessage>;
    sidechains: Map<string, ReducerMessage[]>;
    tracerState: TracerState; // Tracer state for sidechain processing
    nextSortOrder: number; // Monotonic counter feeding ReducerMessage.sortOrder
    /** Durable turn boundaries used to place queued input at first consumption. */
    turnEnds: TurnEndBoundary[];
    /** Durable queue-cancel tombstones; independent of history page order. */
    canceledQueuedLocalKeys: Set<string>;
    /**
     * B-528: conversation ranges hidden by `transcript-drop` tombstones, by
     * tombstone id. `toSeq: null` = open-ended until the tombstone's own echo
     * brings its seq (the optimistic local copy has none) — or, B-808, the
     * send ack for its `localId` does (`closeDropRanges`).
     */
    dropRanges: Map<string, { fromSeq: number; toSeq: number | null; localId: string | null }>;
    /** B-332: tombstone reasons by localKey. Only CLI-originated tombstones carry one. */
    canceledQueuedReasons: Map<string, string>;
    /**
     * B-513: delivery state of this client's own outbox items (user text and
     * `file` inputs) by localId. Absent = confirmed (or never ours). Lives here,
     * not in storage, because storage rebuilds every Message from the reducer.
     */
    sendStates: Map<string, SendState>;
    /** B-513: failed localIds whose attempts provably never stored the message. */
    sendRestorable: Set<string>;
    /**
     * B-814: failed localIds restored from an earlier page load, too old to
     * re-send on their own (「未发送 · 重发 / 丢弃」). Read only while failed.
     */
    sendStale: Set<string>;
    /** B-513: acks that arrived before their optimistic message reached the reducer. */
    acked: Map<string, { seq: number; realID: string | null }>;
    /** B-513: failed items the user took back into the composer; a late echo re-surfaces them. */
    withdrawn: Set<string>;
    latestTodos?: {
        todos: TodoItem[];
        timestamp: number;
    };
    latestUsage?: {
        inputTokens: number;
        outputTokens: number;
        cacheCreation: number;
        cacheRead: number;
        contextSize: number;
        /** 真实生效的模型 id（B-135）——上下文窗口分母按它选，不是按我们请求的那个 */
        model?: string;
        timestamp: number;
        /** B-937: server seq of the message this snapshot came from — breaks createdAt ties. */
        seq?: number;
    };
    /**
     * B-937: the newest context reset / compaction seen so far. Usage from
     * before it is stale even when no snapshot exists yet (history arrives
     * newest page first, so a pre-compaction reply can be reduced later).
     */
    usageResetAt?: UsagePoint;
};

/** B-937: where a usage snapshot or a reset sits in the session's history. */
type UsagePoint = { timestamp: number; seq?: number };

/**
 * B-937: is `a` strictly later than `b`? createdAt first; the server seq
 * breaks a tie when both carry one (a POSTed batch shares one createdAt).
 */
function isLaterPoint(a: UsagePoint, b: UsagePoint): boolean {
    if (a.timestamp !== b.timestamp) return a.timestamp > b.timestamp;
    return typeof a.seq === 'number' && typeof b.seq === 'number' && a.seq > b.seq;
}

/**
 * B-937: a context reset or compaction at `point`. History is backfilled
 * newest page first, so the event may be reduced after usage that is newer
 * than it: only usage from before it is cleared. An older event changes
 * nothing; with no snapshot yet nothing is invented (agents whose messages
 * carry no usage, e.g. Codex, would read "0%" forever) — it only fences off
 * older usage that arrives later.
 */
function resetUsageAt(state: ReducerState, point: UsagePoint) {
    if (!state.usageResetAt || isLaterPoint(point, state.usageResetAt)) {
        state.usageResetAt = { timestamp: point.timestamp, ...(typeof point.seq === 'number' ? { seq: point.seq } : {}) };
    }
    const current = state.latestUsage;
    if (!current || isLaterPoint(current, point)) return;
    state.latestUsage = {
        inputTokens: 0,
        outputTokens: 0,
        cacheCreation: 0,
        cacheRead: 0,
        contextSize: 0,
        // clear/compact 只清用量，不清模型——模型没变，清了分母会退回默认值（B-135）
        model: current.model,
        timestamp: point.timestamp,
        ...(typeof point.seq === 'number' ? { seq: point.seq } : {}),
    };
}

export function createReducer(): ReducerState {
    return {
        toolIdToMessageId: new Map(),
        codexCollaborationUpdatedAt: new Map(),
        sidechainToolIdToMessageId: new Map(),
        pendingToolResults: new Map(),
        feedbackTurns: new Map(),
        permissions: new Map(),
        messages: new Map(),
        localIds: new Map(),
        messageIds: new Map(),
        subagentIdToMessageId: new Map(),
        sidechains: new Map(),
        tracerState: createTracer(),
        nextSortOrder: 0,
        turnEnds: [],
        canceledQueuedLocalKeys: new Set(),
        dropRanges: new Map(),
        canceledQueuedReasons: new Map(),
        sendStates: new Map(),
        sendRestorable: new Set(),
        sendStale: new Set(),
        acked: new Map(),
        withdrawn: new Set(),
    }
};

const ENABLE_LOGGING = false;

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function mergeToolInputs(existingInput: unknown, nextInput: unknown): unknown {
    if (isRecord(existingInput) && isRecord(nextInput)) {
        return { ...nextInput, ...existingInput };
    }
    return nextInput ?? existingInput;
}

// Codex reports receivers after a spawn starts. Unlike permission-edited
// arguments, these are provider snapshots: an initial empty array must not
// override the later receiver list. Backfilled older frames may add identity,
// but must not replace newer status snapshots.
function mergeCodexCollaborationInput(existing: unknown, next: unknown, newer: boolean): unknown {
    if (!isRecord(existing) || !isRecord(next)) return newer ? next ?? existing : existing ?? next;
    const receivers = [...new Set([
        ...(Array.isArray(existing.receiverThreadIds) ? existing.receiverThreadIds : []),
        ...(Array.isArray(next.receiverThreadIds) ? next.receiverThreadIds : []),
    ])];
    const oldStates = isRecord(existing.agentsStates) ? existing.agentsStates : {};
    const nextStates = isRecord(next.agentsStates) ? next.agentsStates : {};
    return {
        ...(newer ? { ...existing, ...next } : { ...next, ...existing }),
        receiverThreadIds: receivers,
        agentsStates: newer ? { ...oldStates, ...nextStates } : { ...nextStates, ...oldStates },
    };
}

function getSidechainOwner(state: ReducerState, sidechainId: string): ReducerMessage | null {
    const ownerMessageId = state.messageIds.get(sidechainId);
    if (ownerMessageId) {
        const owner = state.messages.get(ownerMessageId);
        if (owner?.tool) {
            return owner;
        }
    }

    for (const message of state.messages.values()) {
        if (message.realID === sidechainId && message.tool) {
            return message;
        }
    }

    return null;
}

function getVisibleSidechainPrompt(owner: ReducerMessage | null): string | null {
    const prompt = owner?.tool?.input?.prompt;
    if (typeof prompt !== 'string') {
        return null;
    }
    const normalized = prompt.trim();
    return normalized.length > 0 ? normalized : null;
}

function isDuplicateSidechainPrompt(
    existingSidechain: ReducerMessage[],
    ownerPrompt: string | null,
    text: string,
): boolean {
    if (existingSidechain.length > 0 || !ownerPrompt) {
        return false;
    }

    return text.trim() === ownerPrompt;
}

export type ReducerResult = {
    messages: Message[];
    todos?: TodoItem[];
    usage?: {
        inputTokens: number;
        outputTokens: number;
        cacheCreation: number;
        cacheRead: number;
        contextSize: number;
        model?: string;
    };
    hasReadyEvent?: boolean;
};

function updateLatestTodos(state: ReducerState, value: unknown, timestamp: number) {
    const parsed = TodoItemsSchema.safeParse(value);
    if (!parsed.success) {
        return;
    }

    if (!state.latestTodos || timestamp > state.latestTodos.timestamp) {
        state.latestTodos = {
            todos: parsed.data,
            timestamp,
        };
    }
}

/**
 * Apply a tool-result onto its (running) tool message. Shared by Phase 3 (normal
 * result path) and Phase 2's orphan-result flush, so pairing is identical
 * regardless of whether the result or the tool-call was seen first.
 */
function applyToolResult(
    state: ReducerState,
    message: ReducerMessage,
    messageId: string,
    result: ToolResultContent,
    resultCreatedAt: number,
    changed: Set<string>,
): void {
    if (!message.tool) return;
    // Only a running tool accepts a result — a permission-denied/errored tool was
    // already finalized (in Phase 2) and must not be overwritten.
    if (message.tool.state !== 'running') return;

    message.tool.state = result.is_error ? 'error' : 'completed';
    message.tool.result = result.content;
    if (result.truncated) message.tool.resultTruncated = true;
    message.tool.completedAt = resultCreatedAt;

    if (result.permissions) {
        if (message.tool.permission) {
            const existingDecision = message.tool.permission.decision;
            message.tool.permission = {
                ...message.tool.permission,
                id: result.tool_use_id,
                status: result.permissions.result === 'approved' ? 'approved' : 'denied',
                date: result.permissions.date,
                mode: result.permissions.mode,
                allowedTools: result.permissions.allowedTools,
                decision: result.permissions.decision || existingDecision,
            };
        } else {
            message.tool.permission = {
                id: result.tool_use_id,
                status: result.permissions.result === 'approved' ? 'approved' : 'denied',
                date: result.permissions.date,
                mode: result.permissions.mode,
                allowedTools: result.permissions.allowedTools,
                decision: result.permissions.decision,
            };
        }
    }

    if (message.tool.name === 'TodoWrite' && !result.is_error) {
        updateLatestTodos(state, message.tool.result?.newTodos, resultCreatedAt);
    }

    changed.add(messageId);
}

/**
 * Input contract (B-261): a batch is processed in chronological order. The
 * entry sort below enforces it for fully seq-carrying batches (history
 * backfill pages arrive newest-first); mixed batches with locally synthesized
 * messages have no seq and their arrival order IS the chronological order.
 * The tracer depends on this: a child sidechain message traced before its
 * parent `Agent` tool call is emitted as a top-level row and never re-nested.
 */
/** B-260-P2: the Agent card whose `args.sessionSubagent` equals this lifecycle id must re-render. */
function markSubagentCardChanged(state: ReducerState, sessionSubagent: string, changed: Set<string>): void {
    for (const [internalId, message] of state.messages) {
        if (message.tool && (message.tool.input as Record<string, unknown> | null | undefined)?.sessionSubagent === sessionSubagent) {
            changed.add(internalId);
            return;
        }
    }
}

function subagentLifecycleFor(state: ReducerState, tool: ToolCall): ToolCallMessageLifecycle | undefined {
    const sessionSubagent = (tool.input as Record<string, unknown> | null | undefined)?.sessionSubagent;
    if (typeof sessionSubagent !== 'string') return undefined;
    const eventId = state.subagentIdToMessageId.get(sessionSubagent);
    const eventMessage = eventId ? state.messages.get(eventId) : undefined;
    const event = eventMessage?.event;
    if (!eventMessage || !event || event.type !== 'subagent') return undefined;
    // Old CLIs only ever send running/completed with no payload; a bare
    // "completed" from them is the async stub, not a real completion — the
    // pointer row must stay honest, so require some lifecycle payload.
    const hasLifecyclePayload = event.status === 'failed' || event.status === 'stopped'
        || event.progress !== undefined || event.result !== undefined || event.usage !== undefined
        || event.subagentType !== undefined || event.description !== undefined;
    if (!hasLifecyclePayload) return undefined;
    return {
        status: event.status,
        ...(event.title ? { title: event.title } : {}),
        ...(event.description ? { description: event.description } : {}),
        ...(event.subagentType ? { subagentType: event.subagentType } : {}),
        ...(event.progress ? { progress: event.progress } : {}),
        ...(event.result ? { result: event.result } : {}),
        ...(event.usage ? { usage: event.usage } : {}),
        updatedAt: eventMessage.lifecycleAt ?? eventMessage.createdAt,
    };
}
type ToolCallMessageLifecycle = NonNullable<Extract<Message, { kind: 'tool-call' }>['subagent']>;

// The latest thought or tool can be the only visible trace of an
// interrupted run. Re-project the old owner too on out-of-order delivery.
function trackActivity(state: ReducerState, message: ReducerMessage, turnId: string, changed: Set<string>) {
    const turn = state.feedbackTurns.get(turnId) ?? {};
    if (turn.activity && compareMessagesNewestFirst(message, turn.activity) >= 0) return;
    if (turn.activity) changed.add(turn.activity.id);
    message.turnId = turnId;
    turn.activity = message;
    state.feedbackTurns.set(turnId, turn);
}

function activityResult(state: ReducerState, message: ReducerMessage) {
    const turn = message.turnId ? state.feedbackTurns.get(message.turnId) : undefined;
    if (turn?.activity !== message) return {};
    const end = turn.ends?.at(-1);
    return {
        ...(end?.cancelled && { turnCancelled: true }),
        ...(!turn.answer && end?.meta.totalDurationMs != null && { totalDurationMs: end.meta.totalDurationMs }),
    };
}

export function reducer(state: ReducerState, rawMessages: NormalizedMessage[], agentState?: AgentState | null): ReducerResult {
    const messages = sortIncomingBySeq(rawMessages);
    if (ENABLE_LOGGING) {
        console.log(`[REDUCER] Called with ${messages.length} messages, agentState: ${agentState ? 'YES' : 'NO'}`);
        if (agentState?.requests) {
            console.log(`[REDUCER] AgentState has ${Object.keys(agentState.requests).length} pending requests`);
        }
        if (agentState?.completedRequests) {
            console.log(`[REDUCER] AgentState has ${Object.keys(agentState.completedRequests).length} completed requests`);
        }
    }

    let newMessages: Message[] = [];
    let changed: Set<string> = new Set();
    let hasReadyEvent = false;
    // Turn-end metadata (cost/duration/turns/usage) from ready events, applied
    // after Phase 1 so it lands on the turn's final agent-text message.
    const pendingTurnMeta: { createdAt: number; turnMeta: TurnMeta }[] = [];

    // B-513: the server echo of one of our optimistic inputs confirms it. Done
    // before tracing: the tracer drops a `file` echo outright (it reuses the
    // optimistic copy's envelope id), and Phase 0.5 skips a user echo by localId.
    for (const msg of messages) {
        if (msg.localId && typeof msg.seq === 'number' && msg.role !== 'event' && state.localIds.has(msg.localId)) {
            confirmLocalId(state, msg.localId, msg.seq, msg.role === 'user' ? msg.id : null, changed);
        }
    }

    // B-528: transcript-drop ranges, before tracing and every dedupe — the
    // echo of our own optimistic tombstone (same envelope id) is what closes
    // its open-ended range with the server seq.
    for (const msg of messages) {
        if (msg.role !== 'event' || msg.content.type !== 'transcript-drop') continue;
        const toSeq = msg.content.toSeq ?? (typeof msg.seq === 'number' ? msg.seq : null);
        const previous = state.dropRanges.get(msg.id);
        if (previous && previous.toSeq !== null && toSeq === null) continue;
        state.dropRanges.set(msg.id, { fromSeq: msg.content.fromSeq, toSeq, localId: msg.localId ?? null });
    }

    // First, trace all messages to identify sidechains
    const tracedMessages = traceMessages(state.tracerState, messages);

    // Separate sidechain and non-sidechain messages
    let nonSidechainMessages = tracedMessages.filter(msg => !msg.sidechainId);
    const sidechainMessages = tracedMessages.filter(msg => msg.sidechainId);

    //
    // Phase 0.5: Message-to-Event Conversion
    // Convert certain messages to events before normal processing
    //

    if (ENABLE_LOGGING) {
        console.log(`[REDUCER] Phase 0.5: Message-to-Event Conversion`);
    }

    const messagesToProcess: NormalizedMessage[] = [];
    const convertedEvents: { message: NormalizedMessage, event: AgentEvent }[] = [];

    for (const msg of nonSidechainMessages) {
        // B-528: applied before tracing (above); never a visible row.
        if (msg.role === 'event' && msg.content.type === 'transcript-drop') {
            state.messageIds.set(msg.id, msg.id);
            continue;
        }

        // Check if we've already processed this message
        if (msg.role === 'user' && msg.localId && state.localIds.has(msg.localId)) {
            continue;
        }
        if (state.messageIds.has(msg.id)) {
            continue;
        }

        if (msg.role === 'event' && msg.content.type === 'queue-cancel') {
            state.messageIds.set(msg.id, msg.id);
            const reason = msg.content.reason;
            for (const localKey of msg.content.targetLocalKeys) {
                state.canceledQueuedLocalKeys.add(localKey);
                // B-332: a web cancel (no reason) hides the message; a CLI
                // discard (with reason) must stay VISIBLE with the reason, or
                // the user's text vanishes without a word. Never downgrade a
                // known reason to undefined if both kinds of tombstone exist.
                if (reason) state.canceledQueuedReasons.set(localKey, reason);
                const targetId = state.localIds.get(localKey);
                const target = targetId ? state.messages.get(targetId) : undefined;
                if (target && (target.inputState !== 'canceled' || (reason && target.cancelReason !== reason))) {
                    target.inputState = 'canceled';
                    if (reason) target.cancelReason = reason;
                    changed.add(target.id);
                }
            }
            continue;
        }

        // Filter out ready events completely - they should not create any message
        if (msg.role === 'event' && msg.content.type === 'ready') {
            // Mark as processed to prevent duplication but don't add to messages
            state.messageIds.set(msg.id, msg.id);
            hasReadyEvent = true;
            if (msg.content.status === 'failed') {
                convertedEvents.push({
                    message: msg,
                    event: {
                        type: 'message',
                        // Agent-neutral: Codex turn-ends carry no error text (its reason
                        // arrives as a separate `Codex error:` event).
                        message: msg.content.error?.trim() || 'Turn failed',
                    },
                });
            }
            state.turnEnds.push({ createdAt: msg.createdAt, seq: msg.seq });
            // Keep metrics with their root turn across incremental and paged
            // loads. Only untagged legacy results need the Phase 6 fallback.
            if (msg.content.turnMeta) {
                const { turnId, modelRequestIds } = msg.content.turnMeta;
                if (turnId && !msg.isSidechain) {
                    const turn = state.feedbackTurns.get(turnId) ?? {};
                    const ends = turn.ends ??= [];
                    ends.push({ seq: msg.seq, createdAt: msg.createdAt, ids: modelRequestIds ?? [],
                        completed: msg.content.status === 'completed', cancelled: msg.content.status === 'cancelled', meta: msg.content.turnMeta });
                    if (turn.activity) changed.add(turn.activity.id);
                    ends.sort((a, b) => compareMessagesNewestFirst(b, a));
                    turn.requestIds = [...new Set(ends.flatMap(end => end.ids).filter(Boolean))].slice(0, 200);
                    if (turn.answer) {
                        turn.answer.isTurnAnswer = ends.at(-1)?.completed;
                        turn.answer.modelRequestIds = turn.requestIds;
                        changed.add(turn.answer.id);
                    }
                    state.feedbackTurns.set(turnId, turn);
                }
                const { costUsd, totalDurationMs, numTurns, usage } = msg.content.turnMeta;
                // Only legacy, untagged results use the timestamp fallback. A
                // cancelled turn must not stamp a different turn's answer.
                if (!turnId && msg.content.status !== 'cancelled' && (costUsd !== undefined || totalDurationMs !== undefined || numTurns !== undefined || usage)) {
                    pendingTurnMeta.push({ createdAt: msg.createdAt, turnMeta: msg.content.turnMeta });
                }
            }
            continue;
        }

        // Session protocol turn-start markers are lifecycle-only and should stay invisible.
        if (msg.role === 'event' && msg.content.type === 'message' && msg.content.message === 'Turn started') {
            if (msg.turn && typeof msg.seq === 'number' && !msg.isSidechain) {
                const turn = state.feedbackTurns.get(msg.turn) ?? {};
                turn.startSeq = msg.seq;
                state.feedbackTurns.set(msg.turn, turn);
            }
            state.messageIds.set(msg.id, msg.id);
            continue;
        }

        // Handle context reset events - reset state and let the message be shown
        if (msg.role === 'event' && msg.content.type === 'message' && msg.content.message === 'Context was reset') {
            // Reset todos and usage — unless newer ones were already reduced
            // (B-937: an older history page can arrive after the newest one).
            if (!state.latestTodos || state.latestTodos.timestamp <= msg.createdAt) {
                state.latestTodos = {
                    todos: [],
                    timestamp: msg.createdAt  // Use message timestamp, not current time
                };
            }
            resetUsageAt(state, { timestamp: msg.createdAt, seq: msg.seq ?? undefined });
            // Don't continue - let the event be processed normally to create a message
        }

        // Handle compaction completed events - reset context but keep todos
        if (msg.role === 'event' && msg.content.type === 'message' && msg.content.message === 'Compaction completed') {
            // Reset usage/context to zero but keep todos unchanged (B-937: only usage older than it)
            resetUsageAt(state, { timestamp: msg.createdAt, seq: msg.seq ?? undefined });
            // Don't continue - let the event be processed normally to create a message
        }

        // Try to parse message as event
        const event = parseMessageAsEvent(msg);
        if (event) {
            if (ENABLE_LOGGING) {
                console.log(`[REDUCER] Converting message ${msg.id} to event:`, event);
            }
            convertedEvents.push({ message: msg, event });
            // Mark as processed to prevent duplication
            state.messageIds.set(msg.id, msg.id);
            if (msg.role === 'user' && msg.localId) {
                state.localIds.set(msg.localId, msg.id);
            }
        } else {
            messagesToProcess.push(msg);
        }
    }

    // Process converted events immediately
    for (const { message, event } of convertedEvents) {
        const mid = allocateId();
        state.messages.set(mid, {
            id: mid,
            realID: message.id,
            role: 'agent',
            createdAt: message.createdAt,
            seq: message.seq,
            sortOrder: state.nextSortOrder++,
            event: event,
            tool: null,
            text: null,
            meta: message.meta,
        });
        changed.add(mid);
    }

    // Update nonSidechainMessages to only include messages that weren't converted
    nonSidechainMessages = messagesToProcess;

    // Build a set of incoming tool IDs for quick lookup
    const incomingToolIds = new Set<string>();
    for (let msg of nonSidechainMessages) {
        if (msg.role === 'agent') {
            for (let c of msg.content) {
                if (c.type === 'tool-call') {
                    incomingToolIds.add(c.id);
                }
            }
        }
    }

    //
    // Phase 0: Process AgentState permissions
    //

    if (ENABLE_LOGGING) {
        console.log(`[REDUCER] Phase 0: Processing AgentState`);
    }
    if (agentState) {
        // Process pending permission requests
        if (agentState.requests) {
            for (const [permId, request] of Object.entries(agentState.requests)) {
                // Skip if this permission is also in completedRequests (completed takes precedence)
                if (agentState.completedRequests && agentState.completedRequests[permId]) {
                    continue;
                }

                // Check if we already have a message for this permission ID
                const existingMessageId = state.toolIdToMessageId.get(permId);
                if (existingMessageId) {
                    // Update existing tool message with permission info
                    const message = state.messages.get(existingMessageId);
                    if (message?.tool && !message.tool.permission) {
                        if (ENABLE_LOGGING) {
                            console.log(`[REDUCER] Updating existing tool ${permId} with permission`);
                        }
                        message.tool.permission = {
                            id: permId,
                            status: 'pending'
                        };
                        changed.add(existingMessageId);
                    }
                } else {
                    if (ENABLE_LOGGING) {
                        console.log(`[REDUCER] Creating new message for permission ${permId}`);
                    }

                    // Create a new tool message for the permission request
                    let mid = allocateId();
                    let toolCall: ToolCall = {
                        name: request.tool,
                        state: 'running' as const,
                        input: request.arguments,
                        createdAt: request.createdAt || Date.now(),
                        startedAt: null,
                        completedAt: null,
                        description: null,
                        result: undefined,
                        permission: {
                            id: permId,
                            status: 'pending'
                        }
                    };

                    state.messages.set(mid, {
                        id: mid,
                        realID: null,
                        role: 'agent',
                        createdAt: request.createdAt || Date.now(),
                        sortOrder: state.nextSortOrder++,
                        text: null,
                        tool: toolCall,
                        event: null,
                    });

                    // Store by permission ID (which will match tool ID)
                    state.toolIdToMessageId.set(permId, mid);

                    changed.add(mid);
                }

                // Store permission details for quick lookup
                state.permissions.set(permId, {
                    tool: request.tool,
                    arguments: request.arguments,
                    createdAt: request.createdAt || Date.now(),
                    status: 'pending'
                });
            }
        }

        // Process completed permission requests
        if (agentState.completedRequests) {
            for (const [permId, completed] of Object.entries(agentState.completedRequests)) {
                // Check if we have a message for this permission ID
                const messageId = state.toolIdToMessageId.get(permId);
                if (messageId) {
                    const message = state.messages.get(messageId);
                    if (message?.tool) {
                        // Skip if tool has already started actual execution with approval
                        if (message.tool.startedAt && message.tool.permission?.status === 'approved') {
                            continue;
                        }

                        // Skip if permission already has date (came from tool result - preferred over agentState)
                        if (message.tool.permission?.date) {
                            continue;
                        }

                        // Check if we need to update ANY field
                        const needsUpdate = 
                            message.tool.permission?.status !== completed.status ||
                            message.tool.permission?.reason !== completed.reason ||
                            message.tool.permission?.mode !== completed.mode ||
                            message.tool.permission?.allowedTools !== completed.allowedTools ||
                            message.tool.permission?.decision !== completed.decision;

                        if (!needsUpdate) {
                            continue;
                        }

                        let hasChanged = false;

                        // Update permission status
                        if (!message.tool.permission) {
                            message.tool.permission = {
                                id: permId,
                                status: completed.status,
                                mode: completed.mode || undefined,
                                allowedTools: completed.allowedTools || undefined,
                                decision: completed.decision || undefined,
                                reason: completed.reason || undefined
                            };
                            hasChanged = true;
                        } else {
                            // Update all fields
                            message.tool.permission.status = completed.status;
                            message.tool.permission.mode = completed.mode || undefined;
                            message.tool.permission.allowedTools = completed.allowedTools || undefined;
                            message.tool.permission.decision = completed.decision || undefined;
                            if (completed.reason) {
                                message.tool.permission.reason = completed.reason;
                            }
                            hasChanged = true;
                        }

                        // Update tool state based on permission status
                        if (completed.status === 'approved') {
                            if (message.tool.state !== 'completed' && message.tool.state !== 'error' && message.tool.state !== 'running') {
                                message.tool.state = 'running';
                                hasChanged = true;
                            }
                        } else {
                            // denied or canceled
                            if (message.tool.state !== 'error' && message.tool.state !== 'completed') {
                                message.tool.state = 'error';
                                message.tool.completedAt = completed.completedAt || Date.now();
                                if (!message.tool.result && completed.reason) {
                                    message.tool.result = { error: completed.reason };
                                }
                                hasChanged = true;
                            }
                        }

                        // Update stored permission
                        state.permissions.set(permId, {
                            tool: completed.tool,
                            arguments: completed.arguments,
                            createdAt: completed.createdAt || Date.now(),
                            completedAt: completed.completedAt || undefined,
                            status: completed.status,
                            reason: completed.reason || undefined,
                            mode: completed.mode || undefined,
                            allowedTools: completed.allowedTools || undefined,
                            decision: completed.decision || undefined
                        });

                        if (hasChanged) {
                            changed.add(messageId);
                        }
                    }
                } else {
                    // No existing message - check if tool ID is in incoming messages
                    if (incomingToolIds.has(permId)) {
                        if (ENABLE_LOGGING) {
                            console.log(`[REDUCER] Storing permission ${permId} for incoming tool`);
                        }
                        // Store permission for when tool arrives in Phase 2
                        state.permissions.set(permId, {
                            tool: completed.tool,
                            arguments: completed.arguments,
                            createdAt: completed.createdAt || Date.now(),
                            completedAt: completed.completedAt || undefined,
                            status: completed.status,
                            reason: completed.reason || undefined
                        });
                        continue;
                    }

                    // Skip if already processed as pending
                    if (agentState.requests && agentState.requests[permId]) {
                        continue;
                    }

                    // Create a new message for completed permission without tool
                    let mid = allocateId();
                    let toolCall: ToolCall = {
                        name: completed.tool,
                        state: completed.status === 'approved' ? 'completed' : 'error',
                        input: completed.arguments,
                        createdAt: completed.createdAt || Date.now(),
                        startedAt: null,
                        completedAt: completed.completedAt || Date.now(),
                        description: null,
                        result: completed.status === 'approved'
                            ? 'Approved'
                            : (completed.reason ? { error: completed.reason } : undefined),
                        permission: {
                            id: permId,
                            status: completed.status,
                            reason: completed.reason || undefined,
                            mode: completed.mode || undefined,
                            allowedTools: completed.allowedTools || undefined,
                            decision: completed.decision || undefined
                        }
                    };

                    state.messages.set(mid, {
                        id: mid,
                        realID: null,
                        role: 'agent',
                        createdAt: completed.createdAt || Date.now(),
                        sortOrder: state.nextSortOrder++,
                        text: null,
                        tool: toolCall,
                        event: null,
                    });

                    state.toolIdToMessageId.set(permId, mid);

                    // Store permission details
                    state.permissions.set(permId, {
                        tool: completed.tool,
                        arguments: completed.arguments,
                        createdAt: completed.createdAt || Date.now(),
                        completedAt: completed.completedAt || undefined,
                        status: completed.status,
                        reason: completed.reason || undefined,
                        mode: completed.mode || undefined,
                        allowedTools: completed.allowedTools || undefined,
                        decision: completed.decision || undefined
                    });

                    changed.add(mid);
                }
            }
        }
    }

    //
    // Phase 1: Process non-sidechain user messages and text messages
    // 

    for (let msg of nonSidechainMessages) {
        if (msg.role === 'user') {
            // Check if we've seen this localId before
            if (msg.localId && state.localIds.has(msg.localId)) {
                continue;
            }
            // Check if we've seen this message ID before
            if (state.messageIds.has(msg.id)) {
                continue;
            }

            // Create a new message
            let mid = allocateId();
            state.messages.set(mid, {
                id: mid,
                realID: msg.id,
                role: 'user',
                localId: msg.localId,
                createdAt: msg.createdAt,
                seq: msg.seq,
                sortOrder: state.nextSortOrder++,
                text: msg.content.text,
                tool: null,
                event: null,
                meta: msg.meta,
                claudeUuid: msg.claudeUuid,
                codexItemId: msg.codexItemId,
            });

            // Track both localId and messageId
            if (msg.localId) {
                state.localIds.set(msg.localId, mid);
                adoptEarlyAck(state, msg.localId, state.messages.get(mid)!);
            }
            state.messageIds.set(msg.id, mid);

            changed.add(mid);
        } else if (msg.role === 'agent') {
            // Check if we've seen this agent message before
            if (state.messageIds.has(msg.id)) {
                continue;
            }

            // Mark this message as seen
            state.messageIds.set(msg.id, msg.id);

            // Process usage data if present. B-937: a sub-agent's usage is
            // its own context, not the session's — and a sidechain message
            // whose parent tool call is outside the loaded window reaches
            // this main-chain path untraced.
            if (msg.usage && !msg.isSidechain) {
                processUsageData(state, msg.usage, { timestamp: msg.createdAt, seq: msg.seq ?? undefined }, msg.model);
            }

            // Per-message usage snapshot (camelCase) for per-turn display.
            const msgUsage: TurnUsage | undefined = msg.usage ? {
                inputTokens: msg.usage.input_tokens,
                outputTokens: msg.usage.output_tokens,
                ...(typeof msg.usage.cache_creation_input_tokens === 'number' ? { cacheCreation: msg.usage.cache_creation_input_tokens } : {}),
                ...(typeof msg.usage.cache_read_input_tokens === 'number' ? { cacheRead: msg.usage.cache_read_input_tokens } : {}),
            } : undefined;

            // Process text and thinking content (tool calls handled in Phase 2)
            for (let c of msg.content) {
                if (c.type === 'text' || c.type === 'thinking') {
                    const content = c.type === 'thinking' ? c.thinking : c.text;
                    // Claude SDK can emit an empty thinking block for a turn
                    // that has no exposed reasoning. Persisted history contains
                    // these records, so the Web must ignore them even after the
                    // CLI producer stops writing new ones; otherwise the turn
                    // projection creates an expandable activity row whose body
                    // renders to null.
                    if (content.trim().length === 0) {
                        continue;
                    }
                    let mid = allocateId();
                    const isThinking = c.type === 'thinking';
                    const answer: ReducerMessage = {
                        id: mid,
                        realID: msg.id,
                        role: 'agent',
                        createdAt: msg.createdAt,
                        seq: msg.seq,
                        sortOrder: state.nextSortOrder++,
                        text: isThinking ? `*${content}*` : content,
                        isThinking,
                        tool: null,
                        event: null,
                        meta: msg.meta,
                        usage: msgUsage,
                        ...(msg.turn && !msg.isSidechain ? { turnId: msg.turn } : {}),
                    };
                    state.messages.set(mid, answer);
                    if (answer.turnId && isThinking) {
                        trackActivity(state, answer, answer.turnId, changed);
                    } else if (answer.turnId) {
                        const turn = state.feedbackTurns.get(answer.turnId) ?? {};
                        const previous = turn.answer;
                        if (!previous || compareMessagesNewestFirst(answer, previous) < 0) {
                            if (turn.activity) changed.add(turn.activity.id);
                            if (previous && (turn.ends?.length || previous.isTurnAnswer || previous.modelRequestIds?.length)) {
                                delete previous.isTurnAnswer;
                                delete previous.modelRequestIds;
                                changed.add(previous.id);
                            }
                            turn.answer = answer;
                            answer.isTurnAnswer = turn.ends?.at(-1)?.completed;
                            answer.modelRequestIds = turn.requestIds;
                            state.feedbackTurns.set(answer.turnId, turn);
                        }
                    }
                    changed.add(mid);
                }
            }
        }
    }

    //
    // Phase 2: Process non-sidechain tool calls
    //

    if (ENABLE_LOGGING) {
        console.log(`[REDUCER] Phase 2: Processing tool calls`);
    }
    for (let msg of nonSidechainMessages) {
        if (msg.role === 'agent') {
            for (let c of msg.content) {
                if (c.type === 'tool-call') {
                    // Direct lookup by tool ID (since permission ID = tool ID now)
                    const existingMessageId = state.toolIdToMessageId.get(c.id);

                    if (existingMessageId) {
                        if (ENABLE_LOGGING) {
                            console.log(`[REDUCER] Found existing message for tool ${c.id}`);
                        }
                        // Update existing message with tool execution details
                        const message = state.messages.get(existingMessageId);
                        if (message?.tool) {
                            message.realID = msg.id;
                            // Permission-synthesized messages have no seq; adopt
                            // the real tool-call's server seq so the message
                            // sorts at the point the tool actually ran.
                            if (message.seq === undefined || message.seq === null) {
                                message.seq = msg.seq;
                            }
                            // B-513: an echo reaching this path confirms the input.
                            if (msg.localId && typeof msg.seq === 'number') {
                                state.sendStates.delete(msg.localId);
                                state.sendRestorable.delete(msg.localId);
                                state.withdrawn.delete(msg.localId);
                            }
                            if (c.name === 'CodexCollaboration') {
                                const updatedAt = state.codexCollaborationUpdatedAt.get(c.id) ?? message.tool.startedAt ?? 0;
                                message.tool.input = mergeCodexCollaborationInput(message.tool.input, c.input, msg.createdAt >= updatedAt);
                                state.codexCollaborationUpdatedAt.set(c.id, Math.max(updatedAt, msg.createdAt));
                            } else {
                                message.tool.input = mergeToolInputs(message.tool.input, c.input);
                                message.tool.startedAt = msg.createdAt;
                            }
                            message.tool.description = c.description;
                            // If permission was approved and shown as completed (no tool), now it's running
                            if (message.tool.permission?.status === 'approved' && message.tool.state === 'completed') {
                                message.tool.state = 'running';
                                message.tool.completedAt = null;
                                message.tool.result = undefined;
                            }
                            changed.add(existingMessageId);

                        }
                    } else {
                        if (ENABLE_LOGGING) {
                            console.log(`[REDUCER] Creating new message for tool ${c.id}`);
                        }
                        // Check if there's a stored permission for this tool
                        const permission = state.permissions.get(c.id);

                        let toolCall: ToolCall = {
                            name: c.name,
                            state: 'running' as const,
                            input: permission ? mergeToolInputs(permission.arguments, c.input) : c.input,
                            createdAt: permission ? permission.createdAt : msg.createdAt,  // Use permission timestamp if available
                            startedAt: msg.createdAt,
                            completedAt: null,
                            description: c.description,
                            result: undefined,
                        };

                        // Add permission info if found
                        if (permission) {
                            if (ENABLE_LOGGING) {
                                console.log(`[REDUCER] Found stored permission for tool ${c.id}`);
                            }
                            toolCall.permission = {
                                id: c.id,
                                status: permission.status,
                                reason: permission.reason,
                                mode: permission.mode,
                                allowedTools: permission.allowedTools,
                                decision: permission.decision
                            };

                            // Update state based on permission status
                            if (permission.status !== 'approved') {
                                toolCall.state = 'error';
                                toolCall.completedAt = permission.completedAt || msg.createdAt;
                                if (permission.reason) {
                                    toolCall.result = { error: permission.reason };
                                }
                            }
                        }

                        let mid = allocateId();
                        state.messages.set(mid, {
                            id: mid,
                            realID: msg.id,
                            role: 'agent',
                            localId: msg.localId,
                            createdAt: msg.createdAt,
                            seq: msg.seq,
                            sortOrder: state.nextSortOrder++,
                            text: null,
                            tool: toolCall,
                            event: null,
                            meta: msg.meta,
                        });

                        state.toolIdToMessageId.set(c.id, mid);
                        if (msg.localId) {
                            state.localIds.set(msg.localId, mid);
                            adoptEarlyAck(state, msg.localId, state.messages.get(mid)!);
                        }
                        changed.add(mid);

                    }

                    if (msg.turn && !msg.isSidechain) {
                        const toolId = state.toolIdToMessageId.get(c.id);
                        const tool = toolId ? state.messages.get(toolId) : undefined;
                        if (tool) trackActivity(state, tool, msg.turn, changed);
                    }

                    // Flush a tool-result that arrived before this tool-call
                    // (backward backfill delivers result pages before older call
                    // pages). The tool message now exists, so apply the stashed
                    // result — otherwise the tool would stay "running" forever.
                    const pendingResult = state.pendingToolResults.get(c.id);
                    if (pendingResult) {
                        const mid2 = state.toolIdToMessageId.get(c.id);
                        const m2 = mid2 ? state.messages.get(mid2) : undefined;
                        if (m2 && mid2) {
                            applyToolResult(state, m2, mid2, pendingResult.result, pendingResult.createdAt, changed);
                        }
                        state.pendingToolResults.delete(c.id);
                    }
                }
            }
        }
    }

    //
    // Phase 3: Process non-sidechain tool results
    //

    for (let msg of nonSidechainMessages) {
        if (msg.role === 'agent') {
            for (let c of msg.content) {
                if (c.type === 'tool-result') {
                    // Find the message containing this tool.
                    const messageId = state.toolIdToMessageId.get(c.tool_use_id);
                    if (!messageId) {
                        // Orphan result: the tool-call message hasn't been seen
                        // yet (backward backfill delivers the result page before
                        // the older tool-call page). Stash it — Phase 2 applies it
                        // when the tool-call arrives (this or a later reducer run).
                        state.pendingToolResults.set(c.tool_use_id, { result: c, createdAt: msg.createdAt });
                        continue;
                    }

                    const message = state.messages.get(messageId);
                    if (!message || !message.tool) {
                        continue;
                    }

                    applyToolResult(state, message, messageId, c, msg.createdAt, changed);
                }
            }
        }
    }

    //
    // Phase 4: Process sidechains and store them in state
    //

    // For each sidechain message, store it in the state and mark the Task as changed
    for (const msg of sidechainMessages) {
        if (!msg.sidechainId) continue;

        // Skip if we already processed this message
        if (state.messageIds.has(msg.id)) continue;

        // Mark as processed
        state.messageIds.set(msg.id, msg.id);

        // Get or create the sidechain array for this Task
        const existingSidechain = state.sidechains.get(msg.sidechainId) || [];
        const owner = getSidechainOwner(state, msg.sidechainId);
        const ownerPrompt = getVisibleSidechainPrompt(owner);

        // Process and add new sidechain messages
        if (msg.role === 'agent' && msg.content[0]?.type === 'sidechain') {
            // This is the sidechain root - create a user message
            if (isDuplicateSidechainPrompt(existingSidechain, ownerPrompt, msg.content[0].prompt)) {
                state.sidechains.set(msg.sidechainId, existingSidechain);
                continue;
            }
            let mid = allocateId();
            let userMsg: ReducerMessage = {
                id: mid,
                realID: msg.id,
                role: 'user',
                createdAt: msg.createdAt,
                seq: msg.seq,
                sortOrder: state.nextSortOrder++,
                text: msg.content[0].prompt,
                tool: null,
                event: null,
                meta: msg.meta,
            };
            state.messages.set(mid, userMsg);
            existingSidechain.push(userMsg);
        } else if (msg.role === 'agent') {
            // Process agent content in sidechain
            for (let c of msg.content) {
                if (c.type === 'text' || c.type === 'thinking') {
                    const text = c.type === 'thinking' ? c.thinking : c.text;
                    if (text.trim().length === 0) {
                        continue;
                    }
                    if (c.type === 'text' && isDuplicateSidechainPrompt(existingSidechain, ownerPrompt, text)) {
                        continue;
                    }
                    let mid = allocateId();
                    const isThinking = c.type === 'thinking';
                    let textMsg: ReducerMessage = {
                        id: mid,
                        realID: msg.id,
                        role: 'agent',
                        createdAt: msg.createdAt,
                        seq: msg.seq,
                        sortOrder: state.nextSortOrder++,
                        text: isThinking ? `*${c.thinking}*` : c.text,
                        isThinking,
                        tool: null,
                        event: null,
                        meta: msg.meta,
                    };
                    state.messages.set(mid, textMsg);
                    existingSidechain.push(textMsg);
                } else if (c.type === 'tool-call') {
                    // Check if there's already a permission message for this tool
                    const existingPermissionMessageId = state.toolIdToMessageId.get(c.id);

                    let mid = allocateId();
                    let toolCall: ToolCall = {
                        name: c.name,
                        state: 'running' as const,
                        input: c.input,
                        createdAt: msg.createdAt,
                        startedAt: null,
                        completedAt: null,
                        description: c.description,
                        result: undefined
                    };

                    // If there's a permission message, copy its permission info
                    if (existingPermissionMessageId) {
                        const permissionMessage = state.messages.get(existingPermissionMessageId);
                        if (permissionMessage?.tool?.permission) {
                            toolCall.permission = { ...permissionMessage.tool.permission };
                            // Update the permission message to show it's running
                            if (permissionMessage.tool.state !== 'completed' && permissionMessage.tool.state !== 'error') {
                                permissionMessage.tool.state = 'running';
                                permissionMessage.tool.startedAt = msg.createdAt;
                                permissionMessage.tool.description = c.description;
                                changed.add(existingPermissionMessageId);
                            }
                        }
                    }

                    let toolMsg: ReducerMessage = {
                        id: mid,
                        realID: msg.id,
                        role: 'agent',
                        createdAt: msg.createdAt,
                        seq: msg.seq,
                        sortOrder: state.nextSortOrder++,
                        text: null,
                        tool: toolCall,
                        event: null,
                        meta: msg.meta,
                    };
                    state.messages.set(mid, toolMsg);
                    existingSidechain.push(toolMsg);

                    // Map sidechain tool separately to avoid overwriting permission mapping
                    state.sidechainToolIdToMessageId.set(c.id, mid);
                } else if (c.type === 'tool-result') {
                    // Process tool result in sidechain - update BOTH messages

                    // Update the sidechain tool message
                    let sidechainMessageId = state.sidechainToolIdToMessageId.get(c.tool_use_id);
                    if (sidechainMessageId) {
                        let sidechainMessage = state.messages.get(sidechainMessageId);
                        if (sidechainMessage && sidechainMessage.tool && sidechainMessage.tool.state === 'running') {
                            sidechainMessage.tool.state = c.is_error ? 'error' : 'completed';
                            sidechainMessage.tool.result = c.content;
                            if (c.truncated) sidechainMessage.tool.resultTruncated = true;
                            sidechainMessage.tool.completedAt = msg.createdAt;
                            
                            // Update permission data if provided by backend
                            if (c.permissions) {
                                // Merge with existing permission to preserve decision field from agentState
                                if (sidechainMessage.tool.permission) {
                                    const existingDecision = sidechainMessage.tool.permission.decision;
                                    sidechainMessage.tool.permission = {
                                        ...sidechainMessage.tool.permission,
                                        id: c.tool_use_id,
                                        status: c.permissions.result === 'approved' ? 'approved' : 'denied',
                                        date: c.permissions.date,
                                        mode: c.permissions.mode,
                                        allowedTools: c.permissions.allowedTools,
                                        decision: c.permissions.decision || existingDecision
                                    };
                                } else {
                                    sidechainMessage.tool.permission = {
                                        id: c.tool_use_id,
                                        status: c.permissions.result === 'approved' ? 'approved' : 'denied',
                                        date: c.permissions.date,
                                        mode: c.permissions.mode,
                                        allowedTools: c.permissions.allowedTools,
                                        decision: c.permissions.decision
                                    };
                                }
                            }
                        }
                    }

                    // Also update the main permission message if it exists
                    let permissionMessageId = state.toolIdToMessageId.get(c.tool_use_id);
                    if (permissionMessageId) {
                        let permissionMessage = state.messages.get(permissionMessageId);
                        if (permissionMessage && permissionMessage.tool && permissionMessage.tool.state === 'running') {
                            permissionMessage.tool.state = c.is_error ? 'error' : 'completed';
                            permissionMessage.tool.result = c.content;
                            if (c.truncated) permissionMessage.tool.resultTruncated = true;
                            permissionMessage.tool.completedAt = msg.createdAt;
                            
                            // Update permission data if provided by backend
                            if (c.permissions) {
                                // Merge with existing permission to preserve decision field from agentState
                                if (permissionMessage.tool.permission) {
                                    const existingDecision = permissionMessage.tool.permission.decision;
                                    permissionMessage.tool.permission = {
                                        ...permissionMessage.tool.permission,
                                        id: c.tool_use_id,
                                        status: c.permissions.result === 'approved' ? 'approved' : 'denied',
                                        date: c.permissions.date,
                                        mode: c.permissions.mode,
                                        allowedTools: c.permissions.allowedTools,
                                        decision: c.permissions.decision || existingDecision
                                    };
                                } else {
                                    permissionMessage.tool.permission = {
                                        id: c.tool_use_id,
                                        status: c.permissions.result === 'approved' ? 'approved' : 'denied',
                                        date: c.permissions.date,
                                        mode: c.permissions.mode,
                                        allowedTools: c.permissions.allowedTools,
                                        decision: c.permissions.decision
                                    };
                                }
                            }
                            
                            changed.add(permissionMessageId);
                        }
                    }
                }
            }
        }

        // Update the sidechain in state
        state.sidechains.set(msg.sidechainId, existingSidechain);

        // Find the Task tool message that owns this sidechain and mark it as changed
        // msg.sidechainId is the realID of the Task message
        for (const [internalId, message] of state.messages) {
            if (message.realID === msg.sidechainId && message.tool) {
                changed.add(internalId);
                break;
            }
        }
    }

    //
    // Phase 5: Process mode-switch messages
    //

    for (let msg of nonSidechainMessages) {
        if (msg.role === 'event') {
            if (msg.content.type === 'subagent') {
                const existingId = state.subagentIdToMessageId.get(msg.content.id);
                const existing = existingId ? state.messages.get(existingId) : undefined;
                if (existing?.event?.type === 'subagent') {
                    const existingEvent = existing.event;
                    const latestSeq = existing.lifecycleSeq ?? existing.seq;
                    const latestAt = existing.lifecycleAt ?? existing.createdAt;
                    const isNewer = msg.seq != null && latestSeq != null
                        ? msg.seq >= latestSeq
                        : msg.createdAt >= latestAt;
                    const incoming = msg.content;
                    // B-260-P2: the NEWER event decides status (a resumed
                    // sub-agent legitimately goes completed → running again);
                    // backfill (newest-first) therefore never regresses it.
                    // Identity/progress/result/usage merge: newer wins when
                    // present, otherwise keep what we had.
                    const pick = <T,>(mine: T | undefined, theirs: T | undefined): T | undefined =>
                        isNewer ? (theirs ?? mine) : (mine ?? theirs);
                    existing.event = {
                        ...existingEvent,
                        title: pick(existingEvent.title, incoming.title),
                        description: pick(existingEvent.description, incoming.description),
                        subagentType: pick(existingEvent.subagentType, incoming.subagentType),
                        progress: pick(existingEvent.progress, incoming.progress),
                        result: pick(existingEvent.result, incoming.result),
                        usage: pick(existingEvent.usage, incoming.usage),
                        status: isNewer ? incoming.status : existingEvent.status,
                    };
                    // B-519: the row is a status, not an event stream — it
                    // stays where the sub-agent started (an earlier event from
                    // a backfill page may move it EARLIER, never later). It
                    // used to jump to every newer event's seq, so a background
                    // sub-agent's progress dragged its row into whatever
                    // conversation was happening now, re-sorting every few
                    // seconds.
                    if (isNewer) {
                        existing.lifecycleSeq = msg.seq;
                        existing.lifecycleAt = msg.createdAt;
                        existing.meta = msg.meta;
                    } else {
                        existing.lifecycleSeq = latestSeq;
                        existing.lifecycleAt = latestAt;
                        const earlier = msg.seq != null && existing.seq != null
                            ? msg.seq < existing.seq
                            : msg.createdAt < existing.createdAt;
                        if (earlier) {
                            existing.createdAt = msg.createdAt;
                            existing.seq = msg.seq;
                        }
                    }
                    changed.add(existing.id);
                    markSubagentCardChanged(state, incoming.id, changed);
                    continue;
                }
            }
            let mid = allocateId();
            state.messages.set(mid, {
                id: mid,
                realID: msg.id,
                role: 'agent',
                createdAt: msg.createdAt,
                seq: msg.seq,
                sortOrder: state.nextSortOrder++,
                event: msg.content,
                tool: null,
                text: null,
                meta: msg.meta,
            });
            if (msg.content.type === 'subagent') {
                state.subagentIdToMessageId.set(msg.content.id, mid);
                markSubagentCardChanged(state, msg.content.id, changed);
            }
            changed.add(mid);
        }
    }

    //
    // Phase 6: Apply per-turn result metadata (cost / duration / turns / usage)
    //
    // A ready event marks turn completion. Associate its metadata with the
    // turn's final agent-text message: the non-thinking agent text with the
    // greatest createdAt at or before the turn-end time. Resolving by
    // createdAt (rather than processing order) is robust to bulk history
    // loads where all ready events are seen before any text is created.
    //
    for (const entry of pendingTurnMeta) {
        let target: ReducerMessage | null = null;
        for (const message of state.messages.values()) {
            if (message.role !== 'agent' || message.isThinking || message.text === null || message.tool !== null || message.event !== null) {
                continue;
            }
            if (message.text.trim().length === 0) {
                continue;
            }
            if (message.createdAt > entry.createdAt) {
                continue;
            }
            if (!target || message.createdAt > target.createdAt) {
                target = message;
            }
        }
        if (target) {
            const { turnMeta } = entry;
            if (typeof turnMeta.costUsd === 'number') target.costUsd = turnMeta.costUsd;
            if (typeof turnMeta.totalDurationMs === 'number') target.totalDurationMs = turnMeta.totalDurationMs;
            if (typeof turnMeta.numTurns === 'number') target.numTurns = turnMeta.numTurns;
            if (turnMeta.usage) target.usage = turnMeta.usage;
            changed.add(target.id);
        }
    }

    // Reconcile every marked user/file input against the earliest known
    // turn-end. History pages arrive newest-first, so a later backfill may
    // reveal an earlier boundary and must be allowed to reposition the item.
    for (const message of state.messages.values()) {
        reconcileQueuedInput(state, message, changed);
    }

    //
    // Collect changed messages (only root-level messages)
    //

    for (let id of changed) {
        let existing = state.messages.get(id);
        if (!existing) continue;

        let message = convertReducerMessageToMessage(existing, state);
        if (message) {
            newMessages.push(message);
        }
    }

    //
    // Debug changes
    //

    if (ENABLE_LOGGING) {
        console.log(JSON.stringify(messages, null, 2));
        console.log(`[REDUCER] Changed messages: ${changed.size}`);
    }

    return {
        messages: newMessages,
        todos: state.latestTodos?.todos,
        usage: state.latestUsage ? {
            inputTokens: state.latestUsage.inputTokens,
            outputTokens: state.latestUsage.outputTokens,
            cacheCreation: state.latestUsage.cacheCreation,
            cacheRead: state.latestUsage.cacheRead,
            contextSize: state.latestUsage.contextSize,
            model: state.latestUsage.model
        } : undefined,
        hasReadyEvent: hasReadyEvent || undefined
    };
}

//
// Helpers
//

function allocateId() {
    return Math.random().toString(36).substring(2, 15);
}

function processUsageData(state: ReducerState, usage: UsageData, point: UsagePoint, model?: string) {
    // B-963: a line the model never answered (a local command such as
    // `/context`) carries an all-zero usage: not a measurement. Clear and
    // compaction empty the meter through their events (resetUsageAt).
    if (!usage.input_tokens && !usage.output_tokens && !usage.cache_creation_input_tokens && !usage.cache_read_input_tokens) return;
    // Only update if this is newer than the current latest usage and than the
    // latest reset/compaction (B-937: history pages arrive newest first).
    if (state.usageResetAt && !isLaterPoint(point, state.usageResetAt)) {
        // Stale — but it proves this agent reports usage, so the context
        // since that reset is known to be empty. (Events are reduced before
        // the replies of their batch, so this is the in-order case too.)
        if (!state.latestUsage) {
            state.latestUsage = { inputTokens: 0, outputTokens: 0, cacheCreation: 0, cacheRead: 0, contextSize: 0, model, ...state.usageResetAt };
        }
        return;
    }
    if (!state.latestUsage || isLaterPoint(point, state.latestUsage)) {
        state.latestUsage = {
            inputTokens: usage.input_tokens,
            outputTokens: usage.output_tokens,
            cacheCreation: usage.cache_creation_input_tokens || 0,
            cacheRead: usage.cache_read_input_tokens || 0,
            contextSize: (usage.cache_creation_input_tokens || 0) + (usage.cache_read_input_tokens || 0) + usage.input_tokens,
            // Only THIS message's model: carrying an earlier one forward sized a
            // later context by a model that was no longer running (294.6k /
            // 200k on Opus 5.5). No model → the composer falls back to the
            // running model (metadata.currentModelCode).
            model,
            timestamp: point.timestamp,
            ...(typeof point.seq === 'number' ? { seq: point.seq } : {}),
        };
    }
}


/**
 * B-521: was this "queued" input actually consumed right away?
 *
 * `queuedAt` is stamped by the sender from ITS view of liveness, which lags:
 * a suggestion tapped the moment an answer finishes (mobile, the thinking
 * lease still fresh) is stamped queued although the turn had already ended.
 * The agent then answers it at once, and the first turn-end after it — the
 * one releasing it — is its OWN reply's: the message sat in the queue dock
 * while being answered (cancel said "already sent") and was finally placed
 * after its own replies.
 *
 * Idle on landing, by server order, needs all of:
 *  - the record right after the last turn-end before it is this send (only
 *    this send's own attachments may sit between) — seq-contiguous, so a
 *    record not yet received (live delivery can run ahead of a gap) can never
 *    hide in there;
 *  - that turn-end did not itself release a queued input — the agent starts
 *    on that one at once, before producing anything.
 * Undecidable (no earlier turn-end loaded, no seq yet, a gap) → keep the
 * queued semantics and decide again on the next reduce. A decided verdict is
 * cached: nothing can be inserted into a contiguous range.
 */
function landedOnIdleAgent(state: ReducerState, message: ReducerMessage, queuedAt: number): boolean {
    if (message.landedIdle !== undefined) return message.landedIdle;
    const seq = message.seq;
    if (typeof seq !== 'number') return false;
    let previousEnd = -Infinity;
    for (const end of state.turnEnds) {
        if (typeof end.seq === 'number' && end.seq < seq && end.seq > previousEnd) previousEnd = end.seq;
    }
    if (previousEnd === -Infinity) return false;
    let between = 0;
    for (const other of state.messages.values()) {
        if (other === message || typeof other.seq !== 'number' || other.seq <= previousEnd || other.seq >= seq) continue;
        if (other.tool?.name === 'file' && other.meta?.queuedAt === queuedAt) { between += 1; continue; }
        message.landedIdle = false;
        return false;
    }
    if (between !== seq - previousEnd - 1) {
        // A gap: undecided while live delivery may still fill it. Once a later
        // turn-end exists the range is history — settle on the old semantics
        // instead of rescanning every reduce (some records never become
        // messages, so such a gap can be permanent).
        if (state.turnEnds.some((end) => typeof end.seq === 'number' && end.seq > seq)) message.landedIdle = false;
        return false;
    }
    for (const other of state.messages.values()) {
        const otherQueuedAt = other.meta?.queuedAt;
        if (other === message || typeof other.seq !== 'number' || other.seq >= previousEnd || typeof otherQueuedAt !== 'number') continue;
        if (other.role !== 'user' && other.tool?.name !== 'file') continue;
        if (landedOnIdleAgent(state, other, otherQueuedAt)) continue;
        if (firstTurnEndForQueuedInput({ queuedAt: otherQueuedAt, seq: other.seq }, state.turnEnds)?.seq === previousEnd) {
            message.landedIdle = false;
            return false;
        }
    }
    message.landedIdle = true;
    return true;
}

function reconcileQueuedInput(state: ReducerState, message: ReducerMessage, changed: Set<string>): void {
    const queuedAt = message.meta?.queuedAt;
    const isInputItem = message.role === 'user' || message.tool?.name === 'file';
    if (!isInputItem) return;
    if (typeof queuedAt !== 'number') {
        // B-854: a message sent to an idle agent carries no queue stamp, yet the
        // CLI can still drop it before the agent took it (a pre-flight failure,
        // a kill). Its CLI tombstone (with a reason) marks it whichever of the
        // two a history page delivers first. A web cancel (no reason) only ever
        // targets queued input, handled below.
        const reason = message.localId ? state.canceledQueuedReasons.get(message.localId) : undefined;
        if (reason && (message.inputState !== 'canceled' || message.cancelReason !== reason)) {
            message.inputState = 'canceled';
            message.cancelReason = reason;
            changed.add(message.id);
        }
        return;
    }
    // B-513: an unconfirmed input stays in the queue dock. Releasing it by
    // timestamp would move it into the transcript before the server has it.
    const unconfirmed = !!message.localId && state.sendStates.has(message.localId);
    // B-521: consumed on landing — in the transcript at its own seq, no boundary.
    const landedIdle = !unconfirmed && landedOnIdleAgent(state, message, queuedAt);
    const boundary = unconfirmed || landedIdle ? undefined : firstTurnEndForQueuedInput(
        { queuedAt, seq: message.seq },
        state.turnEnds,
    );
    const nextInputState = message.localId && state.canceledQueuedLocalKeys.has(message.localId)
        ? 'canceled'
        : boundary || landedIdle ? undefined : 'queued';
    const nextCancelReason = nextInputState === 'canceled' && message.localId
        ? state.canceledQueuedReasons.get(message.localId)
        : undefined;
    const nextDisplaySeq = boundary?.seq;
    const nextDisplayAt = boundary?.createdAt;
    if (
        message.inputState !== nextInputState
        || message.cancelReason !== nextCancelReason
        || message.displaySeq !== nextDisplaySeq
        || message.displayAt !== nextDisplayAt
    ) {
        message.inputState = nextInputState;
        message.cancelReason = nextCancelReason;
        message.displaySeq = nextDisplaySeq;
        message.displayAt = nextDisplayAt;
        changed.add(message.id);
    }
}

/**
 * B-513: write back what the server assigned. Only `seq` (and a user
 * message's `realID`) — never `id`/`createdAt`, so the row keeps its React key
 * and its displayed time.
 */
function writeBackAck(message: ReducerMessage, seq: number, realID: string | null): boolean {
    let touched = false;
    if (message.seq === undefined || message.seq === null) {
        message.seq = seq;
        touched = true;
    }
    if (message.role === 'user' && realID && message.realID !== realID) {
        message.realID = realID;
        touched = true;
    }
    return touched;
}

function confirmLocalId(state: ReducerState, localId: string, seq: number, realID: string | null, changed: Set<string>): void {
    const hadState = state.sendStates.delete(localId);
    state.sendRestorable.delete(localId);
    const mid = state.localIds.get(localId);
    const message = mid ? state.messages.get(mid) : undefined;
    if (!message) {
        // Not in the reducer yet: remember it, so the message is created confirmed.
        if (!mid) state.acked.set(localId, { seq, realID });
        return;
    }
    const wasWithdrawn = state.withdrawn.delete(localId);
    const wroteBack = writeBackAck(message, seq, realID);
    if (realID && message.role === 'user') state.messageIds.set(realID, message.id);
    if (hadState || wasWithdrawn || wroteBack) {
        changed.add(message.id);
        reconcileQueuedInput(state, message, changed);
    }
}

function adoptEarlyAck(state: ReducerState, localId: string, message: ReducerMessage): void {
    const ack = state.acked.get(localId);
    if (ack) {
        state.acked.delete(localId);
        writeBackAck(message, ack.seq, ack.realID);
        if (ack.realID && message.role === 'user') state.messageIds.set(ack.realID, message.id);
    }
    if (ack || typeof message.seq === 'number') {
        state.sendStates.delete(localId);
        state.sendRestorable.delete(localId);
    }
}

export type SendStateUpdate = {
    /** Newly enqueued (not yet in the reducer) or retried localIds. */
    sending?: readonly string[];
    acks?: readonly { localId: string; seq: number; id: string | null }[];
    failures?: readonly { localId: string; restorable: boolean; stale?: boolean }[];
    /** Failed items taken back into the composer. */
    withdraw?: readonly string[];
    /**
     * B-808: server seqs of acked batch items that carry no send state
     * (tombstones). An open-ended `transcript-drop` range closes here: the ack
     * moves lastSeq past the tombstone, so its live echo is skipped as
     * already reduced and would never close it.
     */
    stored?: readonly { localId: string; seq: number }[];
};

/**
 * B-513: mark localIds as sending. A brand-new optimistic item is not in the
 * reducer yet; a retried one is currently `failed`. Anything else (already
 * confirmed, or its echo came first) is left alone.
 */
function markSending(state: ReducerState, localIds: readonly string[], changed: Set<string>): void {
    for (const localId of localIds) {
        if (state.acked.has(localId)) continue;
        const mid = state.localIds.get(localId);
        if (mid && state.sendStates.get(localId) !== 'failed') continue;
        state.sendStates.set(localId, 'sending');
        state.sendRestorable.delete(localId);
        state.sendStale.delete(localId);
        const message = mid ? state.messages.get(mid) : undefined;
        if (message) {
            changed.add(message.id);
            reconcileQueuedInput(state, message, changed);
        }
    }
}

/** B-808: close open-ended drop ranges whose tombstone the server stored; true when one closed. */
function closeDropRanges(state: ReducerState, stored: readonly { localId: string; seq: number }[]): boolean {
    let closed = false;
    for (const { localId, seq } of stored) {
        for (const range of state.dropRanges.values()) {
            if (range.toSeq !== null || range.localId !== localId) continue;
            range.toSeq = seq;
            closed = true;
        }
    }
    return closed;
}

/**
 * B-513: apply outbox outcomes; returns the re-converted rows plus ids to drop
 * from the view. `rangesChanged`: a drop range narrowed, so rows it hid must
 * come back (B-808).
 */
export function applySendStateUpdate(state: ReducerState, update: SendStateUpdate): { messages: Message[]; removed: string[]; rangesChanged: boolean } {
    const changed = new Set<string>();
    const removed: string[] = [];
    const rangesChanged = closeDropRanges(state, update.stored ?? []);
    if (update.sending) markSending(state, update.sending, changed);
    for (const ack of update.acks ?? []) {
        confirmLocalId(state, ack.localId, ack.seq, ack.id, changed);
    }
    for (const failure of update.failures ?? []) {
        // Only an in-flight item can fail: an echo or ack may already have won.
        if (state.sendStates.get(failure.localId) !== 'sending') continue;
        state.sendStates.set(failure.localId, 'failed');
        if (failure.restorable) state.sendRestorable.add(failure.localId);
        if (failure.stale) state.sendStale.add(failure.localId);
        else state.sendStale.delete(failure.localId);
        const mid = state.localIds.get(failure.localId);
        if (mid && state.messages.has(mid)) changed.add(mid);
    }
    for (const localId of update.withdraw ?? []) {
        if (state.sendStates.get(localId) !== 'failed') continue;
        state.sendStates.delete(localId);
        state.sendRestorable.delete(localId);
        state.sendStale.delete(localId);
        state.withdrawn.add(localId);
        const mid = state.localIds.get(localId);
        if (mid && state.messages.has(mid)) {
            changed.delete(mid);
            removed.push(mid);
        }
    }
    const messages: Message[] = [];
    for (const id of changed) {
        const existing = state.messages.get(id);
        if (!existing) continue;
        const message = convertReducerMessageToMessage(existing, state);
        if (message) messages.push(message);
    }
    return { messages, removed, rangesChanged };
}

function sendStateFields(reducerMsg: ReducerMessage, state: ReducerState): { sendState?: SendState; sendRestorable?: true; sendStale?: true } {
    const localId = reducerMsg.localId;
    if (!localId) return {};
    const sendState = state.sendStates.get(localId);
    if (!sendState) return {};
    if (sendState !== 'failed') return { sendState };
    return {
        sendState,
        ...(state.sendRestorable.has(localId) ? { sendRestorable: true as const } : {}),
        ...(state.sendStale.has(localId) ? { sendStale: true as const } : {}),
    };
}

function convertReducerMessageToMessage(reducerMsg: ReducerMessage, state: ReducerState): Message | null {
    // B-513: taken back into the composer — hidden until a late echo proves it landed.
    if (reducerMsg.localId && state.withdrawn.has(reducerMsg.localId)) return null;
    if (reducerMsg.role === 'user' && reducerMsg.text !== null) {
        return {
            id: reducerMsg.id,
            localId: reducerMsg.localId ?? null,
            createdAt: reducerMsg.createdAt,
            seq: reducerMsg.seq,
            sortOrder: reducerMsg.sortOrder,
            displaySeq: reducerMsg.displaySeq,
            displayAt: reducerMsg.displayAt,
            kind: 'user-text',
            text: reducerMsg.text,
            ...(reducerMsg.meta?.displayText && { displayText: reducerMsg.meta.displayText }),
            ...(reducerMsg.inputState ? { inputState: reducerMsg.inputState } : {}),
            ...(reducerMsg.cancelReason ? { cancelReason: reducerMsg.cancelReason } : {}),
            ...(reducerMsg.claudeUuid && { claudeUuid: reducerMsg.claudeUuid }),
            ...(reducerMsg.codexItemId && { codexItemId: reducerMsg.codexItemId }),
            ...sendStateFields(reducerMsg, state),
            meta: reducerMsg.meta
        };
    } else if (reducerMsg.role === 'agent' && reducerMsg.text !== null) {
        // Resolve by turn at projection time, even when history loads the end
        // before the answer. A thought-only turn still owns its elapsed time.
        const turn = reducerMsg.turnId ? state.feedbackTurns.get(reducerMsg.turnId) : undefined;
        const end = turn?.answer === reducerMsg ? turn?.ends?.at(-1) : undefined;
        const result = end?.meta;
        const usage = result?.usage ?? reducerMsg.usage;
        const costUsd = result?.costUsd ?? reducerMsg.costUsd;
        const totalDurationMs = result?.totalDurationMs ?? reducerMsg.totalDurationMs;
        const numTurns = result?.numTurns ?? reducerMsg.numTurns;
        return {
            id: reducerMsg.id,
            localId: null,
            createdAt: reducerMsg.createdAt,
            seq: reducerMsg.seq,
            sortOrder: reducerMsg.sortOrder,
            kind: 'agent-text',
            text: reducerMsg.text,
            ...(reducerMsg.isThinking && { isThinking: true }),
            ...(usage && { usage }),
            ...(typeof costUsd === 'number' && { costUsd }),
            ...(typeof totalDurationMs === 'number' && { totalDurationMs }),
            ...(typeof numTurns === 'number' && { numTurns }),
            ...(reducerMsg.isThinking ? activityResult(state, reducerMsg) : {}),
            ...(reducerMsg.turnId && { turnId: reducerMsg.turnId }),
            ...(reducerMsg.isTurnAnswer && { isTurnAnswer: true }),
            ...(reducerMsg.modelRequestIds?.length && { modelRequestIds: reducerMsg.modelRequestIds }),
            meta: reducerMsg.meta
        };
    } else if (reducerMsg.role === 'agent' && reducerMsg.tool !== null) {
        // Convert children recursively
        let childMessages: Message[] = [];
        let children = reducerMsg.realID ? state.sidechains.get(reducerMsg.realID) || [] : [];
        for (let child of children) {
            let childMessage = convertReducerMessageToMessage(child, state);
            if (childMessage) {
                childMessages.push(childMessage);
            }
        }

        return {
            id: reducerMsg.id,
            localId: reducerMsg.localId ?? null,
            createdAt: reducerMsg.createdAt,
            seq: reducerMsg.seq,
            sortOrder: reducerMsg.sortOrder,
            displaySeq: reducerMsg.displaySeq,
            displayAt: reducerMsg.displayAt,
            kind: 'tool-call',
            tool: { ...reducerMsg.tool },
            ...activityResult(state, reducerMsg),
            children: childMessages,
            ...(subagentLifecycleFor(state, reducerMsg.tool) ? { subagent: subagentLifecycleFor(state, reducerMsg.tool) } : {}),
            meta: reducerMsg.meta,
            ...(reducerMsg.inputState ? { inputState: reducerMsg.inputState } : {}),
            ...(reducerMsg.cancelReason ? { cancelReason: reducerMsg.cancelReason } : {}),
            ...sendStateFields(reducerMsg, state),
        };
    } else if (reducerMsg.role === 'agent' && reducerMsg.event !== null) {
        return {
            id: reducerMsg.id,
            createdAt: reducerMsg.createdAt,
            seq: reducerMsg.seq,
            sortOrder: reducerMsg.sortOrder,
            kind: 'agent-event',
            event: reducerMsg.event,
            meta: reducerMsg.meta
        };
    }

    return null;
}

/**
 * B-528: true when a `transcript-drop` tombstone hides this message. Only
 * server-ordered messages can be hidden — an optimistic message (no seq) is
 * always newer than any tombstone the user could have written.
 */
export function isDroppedBySeq(state: Pick<ReducerState, 'dropRanges'>, seq: number | null | undefined): boolean {
    if (typeof seq !== 'number' || state.dropRanges.size === 0) return false;
    for (const range of state.dropRanges.values()) {
        if (seq >= range.fromSeq && (range.toSeq === null || seq < range.toSeq)) return true;
    }
    return false;
}
