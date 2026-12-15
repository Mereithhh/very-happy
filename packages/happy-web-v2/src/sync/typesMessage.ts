import { AgentEvent } from "./typesRaw";
import { MessageMeta } from "./typesMessageMeta";

export type ToolCall = {
    name: string;
    state: 'running' | 'completed' | 'error';
    input: any;
    createdAt: number;
    startedAt: number | null;
    completedAt: number | null;
    description: string | null;
    result?: any;
    /** B-771: `result` is a prefix of the real output (the CLI caps it). */
    resultTruncated?: boolean;
    permission?: {
        id: string;
        status: 'pending' | 'approved' | 'denied' | 'canceled';
        reason?: string;
        mode?: string;
        allowedTools?: string[];
        decision?: 'approved' | 'approved_for_session' | 'denied' | 'abort';
        date?: number;
    };
}

/**
 * Ordering keys shared by all message kinds. The chat list sorts by `seq`
 * (server-assigned conversation order) first, then `createdAt`, then
 * `sortOrder` (reducer creation counter). `createdAt` alone is not a total
 * order: the server stamps a whole POSTed batch with a single transaction
 * timestamp, so batched messages tie on it.
 */
export type MessageOrdering = {
    /** Server-assigned per-session sequence number; null/undefined for locally synthesized messages. */
    seq?: number | null;
    /** Monotonic reducer creation counter; last-resort ordering tiebreaker. */
    sortOrder?: number;
    /** Visual consumption boundary for queued input; source seq remains immutable. */
    displaySeq?: number | null;
    /** Timestamp fallback for an optimistic queued input without a server seq. */
    displayAt?: number;
    /** Persisted input/file item waiting for the preceding turn to finish. */
    inputState?: 'queued' | 'canceled';
    /**
     * B-332: why a `canceled` input never ran, as reported by whoever destroyed
     * it. Undefined when the user cancelled it from this UI. Known values:
     * `cleared` (/clear, /compact) · `aborted` (stop in local mode / Gemini) ·
     * `restarted` (wrapper restart or takeover skipped it). Free-form string on
     * the wire; render unknown values generically.
     */
    cancelReason?: string;
    /**
     * B-513: this client's own input the server has not confirmed yet
     * (`sending`) or gave up on (`failed`). Absent once confirmed by an ack
     * or the server echo, and on every message from history or other devices.
     */
    sendState?: SendState;
    /** B-513: failed, and no attempt could have stored it — safe to take back into the composer. */
    sendRestorable?: true;
    /** B-814: failed, restored from an earlier page load past the 10-minute auto re-send window. */
    sendStale?: true;
}

export type SendState = 'sending' | 'failed';

// Flattened message types - each message represents a single block
export type UserTextMessage = MessageOrdering & {
    kind: 'user-text';
    id: string;
    localId: string | null;
    createdAt: number;
    text: string;
    displayText?: string; // Optional text to display in UI instead of actual text
    meta?: MessageMeta;
    /**
     * Claude conversation-file `uuid` corresponding to this message. Used as
     * the rewind point when forking / duplicating a session. Optional —
     * older messages and non-Claude agents may not have one.
     */
    claudeUuid?: string;
    /**
     * Codex app-server item id corresponding to this user message. Used as
     * the rewind point when duplicating/forking Codex threads.
     */
    codexItemId?: string;
}

export type ModeSwitchMessage = MessageOrdering & {
    kind: 'agent-event';
    id: string;
    createdAt: number;
    event: AgentEvent;
    meta?: MessageMeta;
}

/**
 * Per-turn token usage carried on an agent text message. Mirrors
 * `MessageMetaUsage` (camelCase) so it can be passed straight to MessageMetaRow.
 */
export type MessageUsage = {
    inputTokens: number;
    outputTokens: number;
    cacheCreation?: number;
    cacheRead?: number;
}

export type AgentTextMessage = MessageOrdering & {
    kind: 'agent-text';
    id: string;
    localId: string | null;
    createdAt: number;
    text: string;
    isThinking?: boolean;
    meta?: MessageMeta;
    /**
     * Per-turn metadata, populated on the final agent-text message of a
     * completed turn from the Claude Code SDK result message:
     * - `usage`: per-message token usage from the assistant message itself.
     * - `costUsd` / `totalDurationMs` / `numTurns`: from the turn's result.
     */
    usage?: MessageUsage;
    costUsd?: number;
    totalDurationMs?: number;
    turnCancelled?: boolean;
    numTurns?: number;
    /** B-980: session-protocol turn id of the turn this answer ended. */
    turnId?: string;
    /** This root text is the final answer of a turn with a completed turn-end. */
    isTurnAnswer?: boolean;
    /** B-980: ids the CLI put on this turn's model requests (only for tagged gateways). */
    modelRequestIds?: string[];
}

/** B-260-P2: lifecycle of the sub-agent an Agent/Task call launched (from CLI task_* events). */
export type SubagentLifecycle = {
    status: 'running' | 'completed' | 'failed' | 'stopped';
    title?: string;
    description?: string;
    subagentType?: string;
    progress?: { toolUses: number; lastTool?: string; totalTokens?: number; contextTokens?: number; durationMs?: number; summary?: string };
    result?: { text: string; truncated?: boolean };
    usage?: { toolUses?: number; totalTokens?: number; contextTokens?: number; durationMs?: number };
    /** createdAt of the latest lifecycle event folded in. */
    updatedAt: number;
};

export type ToolCallMessage = MessageOrdering & {
    totalDurationMs?: number;
    turnCancelled?: boolean;
    kind: 'tool-call';
    id: string;
    localId: string | null;
    createdAt: number;
    tool: ToolCall;
    children: Message[];
    meta?: MessageMeta;
    /** Present only when the CLI published lifecycle events for this call's sub-agent. */
    subagent?: SubagentLifecycle;
}

export type Message = UserTextMessage | AgentTextMessage | ToolCallMessage | ModeSwitchMessage;
