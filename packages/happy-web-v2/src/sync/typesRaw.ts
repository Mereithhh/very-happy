import * as z from 'zod';
import { isCuid } from '@paralleldrive/cuid2';
import { MessageMetaSchema, MessageMeta } from './typesMessageMeta';

//
// Raw types
//

// Usage data type from Claude API
const usageDataSchema = z.object({
    input_tokens: z.number(),
    cache_creation_input_tokens: z.number().optional(),
    cache_read_input_tokens: z.number().optional(),
    output_tokens: z.number(),
    service_tier: z.string().optional(),
});

export type UsageData = z.infer<typeof usageDataSchema>;

const agentEventSchema = z.discriminatedUnion('type', [z.object({
    type: z.literal('switch'),
    mode: z.enum(['local', 'remote'])
}), z.object({
    type: z.literal('message'),
    message: z.string(),
    /** B-276: structured marker (e.g. 'claude-auth-failed'); old CLIs omit it. */
    kind: z.string().optional(),
}), z.object({
    type: z.literal('limit-reached'),
    endsAt: z.number(),
}), z.object({
    type: z.literal('ready'),
    status: z.enum(['completed', 'failed', 'cancelled']).optional(),
    error: z.string().optional(),
    // Optional per-turn metadata carried from the SDK result message (via the
    // session-protocol turn-end envelope). Lets the app render cost / duration
    // / turn count / cumulative usage at the end of the completed turn.
    turnMeta: z.object({
        costUsd: z.number().optional(),
        totalDurationMs: z.number().optional(),
        numTurns: z.number().optional(),
        usage: z.object({
            inputTokens: z.number(),
            outputTokens: z.number(),
            cacheCreation: z.number().optional(),
            cacheRead: z.number().optional(),
        }).optional(),
        // B-980: the session-protocol turn id and the request ids the CLI tagged this turn's model requests with.
        turnId: z.string().optional(),
        modelRequestIds: z.array(z.string()).optional(),
    }).optional(),
}), z.object({
    type: z.literal('subagent'),
    id: z.string(),
    title: z.string().optional(),
    // B-260-P2: lifecycle from the CLI (task_started/progress/notification).
    // `failed`/`stopped` only come from new CLIs; old ones send running/completed.
    status: z.enum(['running', 'completed', 'failed', 'stopped']),
    description: z.string().optional(),
    subagentType: z.string().optional(),
    progress: z.object({
        toolUses: z.number(),
        lastTool: z.string().optional(),
        totalTokens: z.number().optional(),
        contextTokens: z.number().optional(),
        durationMs: z.number().optional(),
        summary: z.string().optional(),
    }).optional(),
    result: z.object({ text: z.string(), truncated: z.boolean().optional() }).optional(),
    usage: z.object({ toolUses: z.number().optional(), totalTokens: z.number().optional(), contextTokens: z.number().optional(), durationMs: z.number().optional() }).optional(),
}), z.object({
    type: z.literal('queue-cancel'),
    targetLocalKeys: z.array(z.string().min(1)).min(1),
    // B-332: who destroyed it — absent on web-originated tombstones (the user
    // pressed cancel). Plain string, never an enum (铁律 14).
    reason: z.string().min(1).optional(),
}), z.object({
    // B-528: hide the conversation range [fromSeq, toSeq) — toSeq absent means
    // "up to this tombstone's own seq". Written after the agent rewound.
    type: z.literal('transcript-drop'),
    fromSeq: z.number().int().nonnegative(),
    toSeq: z.number().int().nonnegative().optional(),
    reason: z.string().min(1).optional(),
    // B-544: the edit/delete request this tombstone confirms (wrapper side).
    requestId: z.string().min(1).optional(),
})]);
export type AgentEvent = z.infer<typeof agentEventSchema>;

const sessionTextEventSchema = z.object({
    t: z.literal('text'),
    text: z.string(),
    thinking: z.boolean().optional(),
    actualModel: z.string().optional(),
});

const sessionServiceMessageEventSchema = z.object({
    t: z.literal('service'),
    text: z.string(),
});

const sessionToolCallStartEventSchema = z.object({
    t: z.literal('tool-call-start'),
    call: z.string(),
    name: z.string(),
    title: z.string(),
    description: z.string(),
    args: z.record(z.string(), z.unknown()),
});

const subagentResultSchema = z.object({ text: z.string(), truncated: z.boolean().optional() });
const subagentUsageSchema = z.object({ toolUses: z.number().optional(), totalTokens: z.number().optional(), contextTokens: z.number().optional(), durationMs: z.number().optional() });

const sessionToolCallEndEventSchema = z.object({
    t: z.literal('tool-call-end'),
    call: z.string(),
    // B-260-P2: foreground Agent/Task final report (+ run totals).
    result: subagentResultSchema.extend({
        isError: z.boolean().optional(),
        diffs: z.array(z.object({
            type: z.literal('diff'), path: z.string(), oldText: z.string().nullable().optional(), newText: z.string(),
        })).optional(),
        stats: subagentUsageSchema.extend({ toolStats: z.record(z.string(), z.unknown()).optional() }).optional(),
    }).optional(),
});

const sessionFileEventSchema = z.object({
    t: z.literal('file'),
    ref: z.string(),
    name: z.string(),
    size: z.number(),
    mimeType: z.string().optional(),
    image: z.object({
        width: z.number(),
        height: z.number(),
        // Optional — native iOS image-picker has no Canvas to compute it.
        // FileView falls back to no blurry placeholder; the real picture
        // is decrypted on render anyway.
        thumbhash: z.string().optional(),
    }).optional(),
});

const sessionTurnStartEventSchema = z.object({
    t: z.literal('turn-start'),
});

const sessionStartEventSchema = z.object({
    t: z.literal('start'),
    title: z.string().optional(),
    description: z.string().optional(),
    subagentType: z.string().optional(),
});

const sessionTurnUsageSchema = z.object({
    input_tokens: z.number(),
    output_tokens: z.number(),
    cache_creation_input_tokens: z.number().optional(),
    cache_read_input_tokens: z.number().optional(),
});

const sessionTurnEndEventSchema = z.object({
    t: z.literal('turn-end'),
    status: z.enum(['completed', 'failed', 'cancelled']),
    error: z.string().optional(),
    // Optional per-turn metadata sourced from the Claude Code SDK result
    // message. Present only on turns ended by a result event.
    costUsd: z.number().optional(),
    durationMs: z.number().optional(),
    numTurns: z.number().optional(),
    usage: sessionTurnUsageSchema.optional(),
    // B-980: ids the CLI tagged this turn's model requests with.
    modelRequestIds: z.array(z.string().max(128)).max(200).optional().catch(undefined),
});

const sessionStopEventSchema = z.object({
    t: z.literal('stop'),
    status: z.enum(['completed', 'failed', 'stopped']).optional(),
    result: subagentResultSchema.optional(),
    usage: subagentUsageSchema.optional(),
});

// B-260-P2: throttled live progress of a running sub-agent.
const sessionProgressEventSchema = z.object({
    t: z.literal('progress'),
    toolUses: z.number(),
    lastTool: z.string().optional(),
    totalTokens: z.number().optional(),
    contextTokens: z.number().optional(),
    durationMs: z.number().optional(),
    summary: z.string().optional(),
});

const sessionQueueCancelEventSchema = z.object({
    t: z.literal('queue-cancel'),
    targetLocalKeys: z.array(z.string().min(1)).min(1),
    reason: z.string().min(1).optional(),
});

const sessionTranscriptDropEventSchema = z.object({
    t: z.literal('transcript-drop'),
    fromSeq: z.number().int().nonnegative(),
    toSeq: z.number().int().nonnegative().optional(),
    reason: z.string().min(1).optional(),
    // B-544: echoes the conversation-rewind requestId; the wrapper confirms
    // its provisional rewind when it sees it. Old clients ignore it.
    requestId: z.string().min(1).optional(),
});

const sessionEventSchema = z.discriminatedUnion('t', [
    sessionTextEventSchema,
    sessionServiceMessageEventSchema,
    sessionToolCallStartEventSchema,
    sessionToolCallEndEventSchema,
    sessionFileEventSchema,
    sessionTurnStartEventSchema,
    sessionStartEventSchema,
    sessionTurnEndEventSchema,
    sessionStopEventSchema,
    sessionQueueCancelEventSchema,
    sessionTranscriptDropEventSchema,
    sessionProgressEventSchema,
]);

const sessionEnvelopeSchema = z.object({
    id: z.string(),
    time: z.number(),
    role: z.enum(['user', 'agent']),
    turn: z.string().optional(),
    subagent: z.string().refine((value) => isCuid(value), {
        message: 'subagent must be a cuid2 value',
    }).optional(),
    // Underlying agent-protocol message id (Claude's `uuid` in the JSONL)
    // — used as the rewind point for fork / duplicate. Optional for back-
    // compat with envelopes emitted before this field was wired through.
    claudeUuid: z.string().min(1).optional(),
    // Codex app-server item id for precise thread rollback points.
    codexItemId: z.string().min(1).optional(),
    // B-309: identity of the live draft this envelope supersedes,
    // `"<api message id>:<content block index>"`. Present only on Claude
    // text/thinking envelopes from a CLI that streams; a missing key just
    // means there is no draft to claim.
    streamKey: z.string().min(1).optional(),
    // B-108: per-API-call token usage of the assistant line this envelope was
    // mapped from. Envelope-level so every ev type carries it uniformly —
    // this is what feeds the context meter under the session protocol.
    usage: sessionTurnUsageSchema.optional(),
    ev: sessionEventSchema,
}).superRefine((envelope, ctx) => {
    if (envelope.ev.t === 'service' && envelope.role !== 'agent') {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: 'service events must use role "agent"',
            path: ['role'],
        });
    }
    if ((envelope.ev.t === 'start' || envelope.ev.t === 'stop') && envelope.role !== 'agent') {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `${envelope.ev.t} events must use role "agent"`,
            path: ['role'],
        });
    }
});
type SessionEnvelope = z.infer<typeof sessionEnvelopeSchema>;
export type SessionEventPayload = SessionEnvelope['ev'];

const rawTextContentSchema = z.object({
    type: z.literal('text'),
    text: z.string(),
}).passthrough();  // ROBUST: Accept unknown fields for future API compatibility
export type RawTextContent = z.infer<typeof rawTextContentSchema>;

const rawToolUseContentSchema = z.object({
    type: z.literal('tool_use'),
    id: z.string(),
    name: z.string(),
    input: z.any(),
}).passthrough();  // ROBUST: Accept unknown fields preserved by transform
export type RawToolUseContent = z.infer<typeof rawToolUseContentSchema>;

const rawToolResultContentSchema = z.object({
    type: z.literal('tool_result'),
    tool_use_id: z.string(),
    content: z.union([z.array(z.object({ type: z.literal('text'), text: z.string() })), z.string()]),
    is_error: z.boolean().optional(),
    permissions: z.object({
        date: z.number(),
        result: z.enum(['approved', 'denied']),
        mode: z.enum(['default', 'acceptEdits', 'bypassPermissions', 'plan', 'read-only', 'safe-yolo', 'yolo']).optional(),
        allowedTools: z.array(z.string()).optional(),
        decision: z.enum(['approved', 'approved_for_session', 'denied', 'abort']).optional(),
    }).optional(),
}).passthrough();  // ROBUST: Accept unknown fields for future API compatibility
export type RawToolResultContent = z.infer<typeof rawToolResultContentSchema>;

/**
 * Extended thinking content from Claude API
 * Contains model's reasoning process before generating the final response
 * Uses .passthrough() to preserve signature and other unknown fields
 */
const rawThinkingContentSchema = z.object({
    type: z.literal('thinking'),
    thinking: z.string(),
}).passthrough();  // ROBUST: Accept signature and future fields
export type RawThinkingContent = z.infer<typeof rawThinkingContentSchema>;

// ============================================================================
// WOLOG: Type-Safe Content Normalization via Zod Transform
// ============================================================================
// Accepts both hyphenated (Codex/Gemini) and underscore (Claude) formats
// Transforms all to canonical underscore format during validation
// Full type safety - no `unknown` types
// Source: Part D of the Expo Mobile Testing & Package Manager Agnostic System plan
// ============================================================================

/**
 * Hyphenated tool-call format from Codex/Gemini agents
 * Transforms to canonical tool_use format during validation
 * Uses .passthrough() to preserve unknown fields for future API compatibility
 */
const rawHyphenatedToolCallSchema = z.object({
    type: z.literal('tool-call'),
    callId: z.string(),
    id: z.string().optional(), // Some messages have both
    name: z.string(),
    input: z.any(),
}).passthrough();  // ROBUST: Accept and preserve unknown fields
type RawHyphenatedToolCall = z.infer<typeof rawHyphenatedToolCallSchema>;

/**
 * Hyphenated tool-call-result format from Codex/Gemini agents
 * Transforms to canonical tool_result format during validation
 * Uses .passthrough() to preserve unknown fields for future API compatibility
 */
const rawHyphenatedToolResultSchema = z.object({
    type: z.literal('tool-call-result'),
    callId: z.string(),
    tool_use_id: z.string().optional(), // Some messages have both
    output: z.any(),
    content: z.any().optional(), // Some messages have both
    is_error: z.boolean().optional(),
}).passthrough();  // ROBUST: Accept and preserve unknown fields
type RawHyphenatedToolResult = z.infer<typeof rawHyphenatedToolResultSchema>;

/**
 * Type-safe transform: Hyphenated tool-call → Canonical tool_use
 * ROBUST: Unknown fields preserved via object spread and .passthrough()
 */
function normalizeToToolUse(input: RawHyphenatedToolCall) {
    // Spread preserves all fields from input (passthrough fields included)
    return {
        ...input,
        type: 'tool_use' as const,
        id: input.callId,  // Codex uses callId, canonical uses id
    };
}

/**
 * Type-safe transform: Hyphenated tool-call-result → Canonical tool_result
 * ROBUST: Unknown fields preserved via object spread and .passthrough()
 */
function normalizeToToolResult(input: RawHyphenatedToolResult) {
    // Spread preserves all fields from input (passthrough fields included)
    return {
        ...input,
        type: 'tool_result' as const,
        tool_use_id: input.callId,  // Codex uses callId, canonical uses tool_use_id
        content: input.output ?? input.content ?? '',  // Codex uses output, canonical uses content
        is_error: input.is_error ?? false,
    };
}

/**
 * Schema that accepts both hyphenated and canonical formats.
 * Normalization happens via .preprocess() at root level to avoid Zod v4 "unmergable intersection" issue.
 * See: https://github.com/colinhacks/zod/discussions/2100
 *
 * Accepts: 'text' | 'tool_use' | 'tool_result' | 'thinking' | 'tool-call' | 'tool-call-result'
 * All types validated by their respective schemas with .passthrough() for unknown fields
 */
const rawAgentContentSchema = z.union([
    rawTextContentSchema,
    rawToolUseContentSchema,
    rawToolResultContentSchema,
    rawThinkingContentSchema,
    rawHyphenatedToolCallSchema,
    rawHyphenatedToolResultSchema,
]);
export type RawAgentContent = z.infer<typeof rawAgentContentSchema>;

const rawAgentRecordSchema = z.discriminatedUnion('type', [z.object({
    type: z.literal('output'),
    data: z.intersection(z.discriminatedUnion('type', [
        z.object({ type: z.literal('system') }),
        z.object({ type: z.literal('result'), result: z.string().nullish(), subtype: z.string().nullish(), is_error: z.boolean().nullish(), total_cost_usd: z.number().nullish(), duration_ms: z.number().nullish(), num_turns: z.number().nullish(), usage: usageDataSchema.nullish() }),
        z.object({ type: z.literal('summary'), summary: z.string() }),
        z.object({ type: z.literal('assistant'), message: z.object({ role: z.literal('assistant'), model: z.string(), content: z.array(rawAgentContentSchema), usage: usageDataSchema.optional() }), parent_tool_use_id: z.string().nullable().optional() }),
        z.object({ type: z.literal('user'), message: z.object({ role: z.literal('user'), content: z.union([z.string(), z.array(rawAgentContentSchema)]) }), parent_tool_use_id: z.string().nullable().optional(), toolUseResult: z.any().nullable().optional() }),
    ]), z.object({
        isSidechain: z.boolean().nullish(),
        isCompactSummary: z.boolean().nullish(),
        isMeta: z.boolean().nullish(),
        uuid: z.string().nullish(),
        parentUuid: z.string().nullish(),
    }).passthrough()),  // ROBUST: Accept CLI metadata fields (userType, cwd, sessionId, version, gitBranch, slug, requestId, timestamp)
}), z.object({
    type: z.literal('event'),
    id: z.string(),
    data: agentEventSchema
}), z.object({
    type: z.literal('codex'),
    data: z.discriminatedUnion('type', [
        z.object({ type: z.literal('reasoning'), message: z.string() }),
        z.object({ type: z.literal('message'), message: z.string() }),
        z.object({
            type: z.literal('tool-call'),
            callId: z.string(),
            input: z.any(),
            name: z.string(),
            id: z.string()
        }),
        z.object({
            type: z.literal('tool-call-result'),
            callId: z.string(),
            output: z.any(),
            id: z.string()
        })
    ])
}), z.object({
    type: z.literal('session'),
    data: sessionEnvelopeSchema
}), z.object({
    // Legacy Agent Communication Protocol message shape. This is distinct from
    // the Agent Client Protocol used by the CLI's current ACP stdio backend.
    type: z.literal('acp'),
    provider: z.enum(['gemini', 'codex', 'claude', 'opencode']),
    data: z.discriminatedUnion('type', [
        // Core message types
        z.object({ type: z.literal('reasoning'), message: z.string() }),
        z.object({ type: z.literal('message'), message: z.string() }),
        z.object({ type: z.literal('thinking'), text: z.string() }),
        // Tool interactions
        z.object({
            type: z.literal('tool-call'),
            callId: z.string(),
            input: z.any(),
            name: z.string(),
            id: z.string()
        }),
        z.object({
            type: z.literal('tool-result'),
            callId: z.string(),
            output: z.any(),
            id: z.string(),
            isError: z.boolean().optional()
        }),
        // Hyphenated tool-call-result (for backwards compatibility with CLI)
        z.object({
            type: z.literal('tool-call-result'),
            callId: z.string(),
            output: z.any(),
            id: z.string()
        }),
        // File operations
        z.object({
            type: z.literal('file-edit'),
            description: z.string(),
            filePath: z.string(),
            diff: z.string().optional(),
            oldContent: z.string().optional(),
            newContent: z.string().optional(),
            id: z.string()
        }),
        // Terminal/command output
        z.object({
            type: z.literal('terminal-output'),
            data: z.string(),
            callId: z.string()
        }),
        // Task lifecycle events
        z.object({ type: z.literal('task_started'), id: z.string() }),
        z.object({ type: z.literal('task_complete'), id: z.string() }),
        z.object({ type: z.literal('turn_aborted'), id: z.string() }),
        // Permissions
        z.object({
            type: z.literal('permission-request'),
            permissionId: z.string(),
            toolName: z.string(),
            description: z.string(),
            options: z.any().optional()
        }),
        // Usage/metrics
        z.object({ type: z.literal('token_count') }).passthrough()
    ])
})]);

/**
 * Preprocessor: Normalizes hyphenated content types to canonical before validation
 * This avoids Zod v4's "unmergable intersection" issue with transforms inside complex schemas
 * See: https://github.com/colinhacks/zod/discussions/2100
 */
function preprocessMessageContent(data: any): any {
    if (!data || typeof data !== 'object') return data;

    // Helper: normalize a single content item
    const normalizeContent = (item: any): any => {
        if (!item || typeof item !== 'object') return item;

        if (item.type === 'tool-call') {
            return normalizeToToolUse(item);
        }
        if (item.type === 'tool-call-result') {
            return normalizeToToolResult(item);
        }
        return item;
    };

    // Normalize assistant message content
    if (data.role === 'agent' && data.content?.type === 'output' && data.content?.data?.message?.content) {
        if (Array.isArray(data.content.data.message.content)) {
            data.content.data.message.content = data.content.data.message.content.map(normalizeContent);
        }
    }

    // Normalize user message content
    if (data.role === 'agent' && data.content?.type === 'output' && data.content?.data?.type === 'user' && Array.isArray(data.content.data.message?.content)) {
        data.content.data.message.content = data.content.data.message.content.map(normalizeContent);
    }

    // Accept new session wrapper shape and normalize to canonical wrapped shape.
    // New shape:
    // { role: 'session', content: { id, role, turn?, subagent?, ev }, meta? }
    if (data.role === 'session' && data.content && typeof data.content === 'object') {
        const content = data.content as Record<string, unknown>;
        const looksLikeEnvelope = content.type !== 'session'
            && typeof content.id === 'string'
            && typeof content.role === 'string'
            && content.ev !== undefined;
        if (looksLikeEnvelope) {
            data.content = {
                type: 'session',
                data: content,
            };
        }
    }

    return data;
}

const rawRecordSchema = z.preprocess(
    preprocessMessageContent,
    z.discriminatedUnion('role', [
        z.object({
            role: z.literal('agent'),
            content: rawAgentRecordSchema,
            meta: MessageMetaSchema.optional()
        }),
        z.object({
            role: z.literal('user'),
            content: z.object({
                type: z.literal('text'),
                text: z.string()
            }),
            meta: MessageMetaSchema.optional()
        }),
        z.object({
            role: z.literal('session'),
            content: z.object({
                type: z.literal('session'),
                data: sessionEnvelopeSchema
            }),
            meta: MessageMetaSchema.optional()
        })
    ])
);

export type RawRecord = z.infer<typeof rawRecordSchema>;

// Export schemas for validation
export const RawRecordSchema = rawRecordSchema;


//
// Normalized types
//

type NormalizedAgentContent =
    {
        type: 'text';
        text: string;
        uuid: string;
        parentUUID: string | null;
    } | {
        type: 'thinking';
        thinking: string;
        uuid: string;
        parentUUID: string | null;
    } | {
        type: 'tool-call';
        id: string;
        name: string;
        input: any;
        description: string | null;
        uuid: string;
        parentUUID: string | null;
    } | {
        type: 'tool-result'
        tool_use_id: string;
        content: any;
        is_error: boolean;
        /** B-771: the CLI capped `content`; the card says so. */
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
    } | {
        type: 'summary',
        summary: string;
    } | {
        type: 'sidechain'
        uuid: string;
        prompt: string
    };

export type NormalizedMessage = ({
    role: 'user'
    content: {
        type: 'text';
        text: string;
    }
} | {
    role: 'agent'
    content: NormalizedAgentContent[]
} | {
    role: 'event'
    content: AgentEvent
}) & {
    id: string,
    localId: string | null,
    createdAt: number,
    /**
     * Server-assigned per-session sequence number. Present on every message
     * fetched from (or pushed by) the server; null/undefined for messages
     * created locally before the server has acknowledged them. Used as the
     * primary ordering key for chat rendering — `createdAt` alone is not
     * enough because the server stamps a whole POSTed batch with the same
     * transaction timestamp, so batched messages tie on `createdAt`.
     */
    seq?: number | null,
    isSidechain: boolean,
    meta?: MessageMeta,
    usage?: UsageData,
    /**
     * 真实生效的模型 id（Anthropic 在 assistant 消息里回传的，如 `claude-opus-4-5-…`）。
     * ⚠️ 与 `meta.model` 不是一回事：那个是**我们请求的**，`modelMode='default'` 时为 null。
     * 上下文窗口分母要按这个选，否则 1M 模型会被当成 190k（B-135）。
     */
    model?: string,
    /**
     * Underlying Claude `uuid` for this message — used as the rewind point
     * for the session fork / duplicate flow. Optional because some message
     * sources (legacy events, server-emitted control messages) have none.
     */
    claudeUuid?: string,
    codexItemId?: string,
    /** B-309: the live draft this message replaces (see envelope schema). */
    streamKey?: string,
    /** B-980: session-protocol turn of an agent text (what model feedback rates). */
    turn?: string,
};

function normalizeSessionEnvelope(
    envelope: SessionEnvelope,
    localId: string | null,
    _createdAt: number,
    meta: MessageMeta | undefined,
): NormalizedMessage | null {
    // Session protocol requires turn id on all agent-originated envelopes.
    // Drop malformed agent events without turn to avoid attaching stray messages.
    if (envelope.role === 'agent' && !envelope.turn) {
        return null;
    }

    const messageId = envelope.id;
    const messageCreatedAt = envelope.time;
    const parentUUID = envelope.subagent ?? null;
    const isSidechain = parentUUID !== null;
    const contentUUID = envelope.id;

    if (envelope.ev.t === 'turn-start') {
        if (isSidechain || envelope.role !== 'agent' || !envelope.turn) return null;
        // Keep the root boundary for input placement, never as a chat row.
        return {
            id: messageId, localId, createdAt: messageCreatedAt, role: 'event',
            isSidechain: false, turn: envelope.turn, content: { type: 'message', message: 'Turn started' },
        } satisfies NormalizedMessage;
    }

    if (envelope.ev.t === 'queue-cancel') {
        return {
            id: messageId,
            localId,
            createdAt: messageCreatedAt,
            role: 'event',
            isSidechain: false,
            content: {
                type: 'queue-cancel',
                targetLocalKeys: envelope.ev.targetLocalKeys,
                ...(envelope.ev.reason ? { reason: envelope.ev.reason } : {}),
            },
            meta,
        } satisfies NormalizedMessage;
    }

    if (envelope.ev.t === 'transcript-drop') {
        return {
            id: messageId,
            localId,
            createdAt: messageCreatedAt,
            role: 'event',
            isSidechain: false,
            content: {
                type: 'transcript-drop',
                fromSeq: envelope.ev.fromSeq,
                ...(typeof envelope.ev.toSeq === 'number' ? { toSeq: envelope.ev.toSeq } : {}),
                ...(envelope.ev.reason ? { reason: envelope.ev.reason } : {}),
                ...(envelope.ev.requestId ? { requestId: envelope.ev.requestId } : {}),
            },
            meta,
        } satisfies NormalizedMessage;
    }

    if (envelope.ev.t === 'start' || envelope.ev.t === 'stop' || envelope.ev.t === 'progress') {
        if (!envelope.subagent) return null;
        const ev = envelope.ev;
        return {
            id: messageId,
            localId,
            createdAt: messageCreatedAt,
            role: 'event',
            isSidechain: false,
            content: {
                type: 'subagent',
                id: envelope.subagent,
                ...(ev.t === 'start' && ev.title ? { title: ev.title } : {}),
                ...(ev.t === 'start' && ev.description ? { description: ev.description } : {}),
                ...(ev.t === 'start' && ev.subagentType ? { subagentType: ev.subagentType } : {}),
                ...(ev.t === 'progress' ? {
                    progress: {
                        toolUses: ev.toolUses,
                        ...(ev.lastTool ? { lastTool: ev.lastTool } : {}),
                        ...(typeof ev.totalTokens === 'number' ? { totalTokens: ev.totalTokens } : {}),
                        ...(typeof ev.contextTokens === 'number' ? { contextTokens: ev.contextTokens } : {}),
                        ...(typeof ev.durationMs === 'number' ? { durationMs: ev.durationMs } : {}),
                        ...(ev.summary ? { summary: ev.summary } : {}),
                    },
                } : {}),
                ...(ev.t === 'stop' && ev.result ? { result: ev.result } : {}),
                ...(ev.t === 'stop' && ev.usage ? { usage: ev.usage } : {}),
                status: ev.t === 'stop' ? (ev.status ?? 'completed') : 'running',
            },
            meta,
        } satisfies NormalizedMessage;
    }

    if (envelope.ev.t === 'turn-end') {
        const ev = envelope.ev;
        const rootTurn = envelope.role === 'agent' && !envelope.subagent ? envelope.turn : undefined;
        const hasMeta = !!rootTurn || typeof ev.costUsd === 'number'
            || typeof ev.durationMs === 'number'
            || typeof ev.numTurns === 'number'
            || ev.usage !== undefined
            || (ev.modelRequestIds?.length ?? 0) > 0;
        const turnMeta = hasMeta ? {
            ...(rootTurn ? { turnId: rootTurn } : {}),
            ...(ev.modelRequestIds?.length ? { modelRequestIds: ev.modelRequestIds } : {}),
            ...(typeof ev.costUsd === 'number' ? { costUsd: ev.costUsd } : {}),
            ...(typeof ev.durationMs === 'number' ? { totalDurationMs: ev.durationMs } : {}),
            ...(typeof ev.numTurns === 'number' ? { numTurns: ev.numTurns } : {}),
            ...(ev.usage ? {
                usage: {
                    inputTokens: ev.usage.input_tokens,
                    outputTokens: ev.usage.output_tokens,
                    ...(typeof ev.usage.cache_creation_input_tokens === 'number' ? { cacheCreation: ev.usage.cache_creation_input_tokens } : {}),
                    ...(typeof ev.usage.cache_read_input_tokens === 'number' ? { cacheRead: ev.usage.cache_read_input_tokens } : {}),
                }
            } : {}),
        } : undefined;
        return {
            id: messageId,
            localId,
            createdAt: messageCreatedAt,
            role: 'event',
            isSidechain: false,
            content: {
                type: 'ready',
                status: ev.status,
                ...(ev.error ? { error: ev.error } : {}),
                ...(turnMeta ? { turnMeta } : {}),
            },
            meta
        } satisfies NormalizedMessage;
    }

    if (envelope.ev.t === 'service') {
        if (envelope.role !== 'agent') {
            return null;
        }

        return {
            id: messageId,
            localId,
            createdAt: messageCreatedAt,
            role: 'agent',
            isSidechain,
            content: [{
                type: 'text',
                text: envelope.ev.text,
                uuid: contentUUID,
                parentUUID
            }],
            meta
        } satisfies NormalizedMessage;
    }

    if (envelope.ev.t === 'text') {
        if (envelope.role === 'user') {
            return {
                id: messageId,
                localId,
                createdAt: messageCreatedAt,
                role: 'user',
                isSidechain: false,
                content: {
                    type: 'text',
                    text: envelope.ev.text
                },
                meta,
                claudeUuid: envelope.claudeUuid,
                codexItemId: envelope.codexItemId,
                streamKey: envelope.streamKey,
            } satisfies NormalizedMessage;
        }

        return {
            id: messageId,
            localId,
            createdAt: messageCreatedAt,
            role: 'agent',
            isSidechain,
            content: [
                envelope.ev.thinking ? {
                    type: 'thinking',
                    thinking: envelope.ev.text,
                    uuid: contentUUID,
                    parentUUID
                } : {
                    type: 'text',
                    text: envelope.ev.text,
                    uuid: contentUUID,
                    parentUUID
                }
            ],
            meta: envelope.ev.actualModel ? { ...meta, reportedModel: envelope.ev.actualModel } : meta,
            usage: envelope.usage,
            claudeUuid: envelope.claudeUuid,
            codexItemId: envelope.codexItemId,
            streamKey: envelope.streamKey,
            ...(envelope.turn ? { turn: envelope.turn } : {}),
        } satisfies NormalizedMessage;
    }

    if (envelope.ev.t === 'tool-call-start') {
        // agy retains the original tool name. Its linked child has a full
        // start/stop lifecycle, so render the same card as a Claude Agent.
        const args = envelope.ev.args;
        const child = typeof args.sessionSubagent === 'string' && !!args.sessionSubagent
            && ['invoke_subagent', 'run_workflow', 'swarm'].includes(String(args.agyTool));
        return {
            id: messageId,
            localId,
            createdAt: messageCreatedAt,
            role: 'agent',
            isSidechain,
            content: [{
                type: 'tool-call',
                id: envelope.ev.call,
                name: child ? 'Agent' : envelope.ev.name || 'unknown',
                input: envelope.ev.args,
                description: envelope.ev.description,
                uuid: contentUUID,
                parentUUID
            }],
            meta,
            usage: envelope.usage,
            ...(!isSidechain && envelope.turn ? { turn: envelope.turn } : {}),
        } satisfies NormalizedMessage;
    }

    if (envelope.ev.t === 'tool-call-end') {
        return {
            id: messageId,
            localId,
            createdAt: messageCreatedAt,
            role: 'agent',
            isSidechain,
            content: [{
                type: 'tool-result',
                tool_use_id: envelope.ev.call,
                // B-260-P2 / B-771: the tool's (capped) output — a sub-agent's
                // report, or any tool's text from a CLI that reports it; null
                // from an older CLI that does not.
                content: envelope.ev.result?.diffs?.length
                    ? [...(envelope.ev.result.text ? [{ type: 'text', text: envelope.ev.result.text }] : []), ...envelope.ev.result.diffs]
                    : envelope.ev.result?.text ?? null,
                is_error: envelope.ev.result?.isError === true,
                ...(envelope.ev.result?.truncated === true ? { truncated: true } : {}),
                uuid: contentUUID,
                parentUUID
            }],
            meta
        } satisfies NormalizedMessage;
    }

    if (envelope.ev.t === 'file') {
        const maybeImageMetadata = envelope.ev.image
            ? {
                image: {
                    width: envelope.ev.image.width,
                    height: envelope.ev.image.height,
                    thumbhash: envelope.ev.image.thumbhash
                }
            }
            : {};

        // File events carry no separate "completed" wire signal — the upload
        // is already finished by the time the event is sent. Emit the
        // tool-call AND a paired tool-result in the same message so the
        // reducer's Phase 2 + Phase 3 see both halves and the tool flips
        // straight to "completed". Without this the chat bubble shows a
        // forever-spinning indicator next to the attachment.
        return {
            id: messageId,
            localId,
            createdAt: messageCreatedAt,
            role: 'agent',
            isSidechain,
            content: [
                {
                    type: 'tool-call',
                    id: messageId,
                    name: 'file',
                    input: {
                        ref: envelope.ev.ref,
                        name: envelope.ev.name,
                        size: envelope.ev.size,
                        mimeType: envelope.ev.mimeType,
                        ...maybeImageMetadata
                    },
                    description: envelope.ev.image
                        ? `Attached image: ${envelope.ev.name} (${envelope.ev.image.width}x${envelope.ev.image.height})`
                        : `Attached file: ${envelope.ev.name}`,
                    uuid: contentUUID,
                    parentUUID
                },
                {
                    type: 'tool-result',
                    tool_use_id: messageId,
                    content: null,
                    is_error: false,
                    uuid: `${contentUUID}:result`,
                    parentUUID: contentUUID
                }
            ],
            meta
        } satisfies NormalizedMessage;
    }

    return null;
}

export function normalizeRawMessage(id: string, localId: string | null, createdAt: number, raw: RawRecord): NormalizedMessage | null {
    // Zod transform handles normalization during validation
    let parsed = rawRecordSchema.safeParse(raw);
    if (!parsed.success) {
        const rawObj = raw as any;
        const msgType = rawObj?.content?.data?.type ?? rawObj?.content?.type ?? 'unknown';
        console.warn(`Unrecognized message type: ${msgType} (id: ${id})`);
        return null;
    }
    raw = parsed.data;
    if (raw.role === 'user') {
        return {
            id,
            localId,
            createdAt,
            role: 'user',
            content: raw.content,
            isSidechain: false,
            meta: raw.meta,
        };
    }
    if (raw.role === 'session') {
        return normalizeSessionEnvelope(
            raw.content.data,
            localId,
            createdAt,
            raw.meta,
        );
    }
    if (raw.role === 'agent') {
        if (raw.content.type === 'output') {

            // Skip Meta messages
            if (raw.content.data.isMeta) {
                return null;
            }

            // Skip compact summary messages
            if (raw.content.data.isCompactSummary) {
                return null;
            }

            // Handle Result messages (e.g. slash command errors like "Unknown skill: mcp")
            if (raw.content.data.type === 'result') {
                const resultText = raw.content.data.result;
                if (resultText) {
                    return {
                        id,
                        localId,
                        createdAt,
                        role: 'agent',
                        content: [{
                            type: 'text' as const,
                            text: resultText,
                            uuid: raw.content.data.uuid ?? id,
                            parentUUID: raw.content.data.parentUuid ?? null,
                        }],
                        isSidechain: false,
                        meta: raw.meta,
                    } satisfies NormalizedMessage;
                }
                return null;
            }

            // Handle Assistant messages (including sidechains)
            if (raw.content.data.type === 'assistant') {
                if (!raw.content.data.uuid) {
                    return null;
                }
                let content: NormalizedAgentContent[] = [];
                for (let c of raw.content.data.message.content) {
                    if (c.type === 'text') {
                        content.push({
                            ...c,  // WOLOG: Preserve all fields including unknown ones
                            uuid: raw.content.data.uuid,
                            parentUUID: raw.content.data.parentUuid ?? null
                        } as NormalizedAgentContent);
                    } else if (c.type === 'thinking') {
                        content.push({
                            ...c,  // WOLOG: Preserve all fields including unknown ones (signature, etc.)
                            uuid: raw.content.data.uuid,
                            parentUUID: raw.content.data.parentUuid ?? null
                        } as NormalizedAgentContent);
                    } else if (c.type === 'tool_use') {
                        let description: string | null = null;
                        if (typeof c.input === 'object' && c.input !== null && 'description' in c.input && typeof c.input.description === 'string') {
                            description = c.input.description;
                        }
                        content.push({
                            ...c,  // WOLOG: Preserve all fields including unknown ones
                            type: 'tool-call',
                            description,
                            uuid: raw.content.data.uuid,
                            parentUUID: raw.content.data.parentUuid ?? null
                        } as NormalizedAgentContent);
                    }
                }
                return {
                    id,
                    localId,
                    createdAt,
                    role: 'agent',
                    isSidechain: raw.content.data.isSidechain ?? false,
                    content,
                    meta: raw.meta,
                    usage: raw.content.data.message.usage,
                    model: raw.content.data.message.model
                };
            } else if (raw.content.data.type === 'user') {
                if (!raw.content.data.uuid) {
                    return null;
                }

                // Handle sidechain user messages
                if (raw.content.data.isSidechain && raw.content.data.message && typeof raw.content.data.message.content === 'string') {
                    // Return as a special agent message with sidechain content
                    return {
                        id,
                        localId,
                        createdAt,
                        role: 'agent',
                        isSidechain: true,
                        content: [{
                            type: 'sidechain',
                            uuid: raw.content.data.uuid,
                            prompt: raw.content.data.message.content
                        }]
                    };
                }

                // Handle regular user messages
                if (raw.content.data.message && typeof raw.content.data.message.content === 'string') {
                    return {
                        id,
                        localId,
                        createdAt,
                        role: 'user',
                        isSidechain: false,
                        content: {
                            type: 'text',
                            text: raw.content.data.message.content
                        },
                        claudeUuid: raw.content.data.uuid,
                    };
                }

                // Handle tool results
                let content: NormalizedAgentContent[] = [];
                if (typeof raw.content.data.message.content === 'string') {
                    content.push({
                        type: 'text',
                        text: raw.content.data.message.content,
                        uuid: raw.content.data.uuid,
                        parentUUID: raw.content.data.parentUuid ?? null
                    });
                } else {
                    for (let c of raw.content.data.message.content) {
                        if (c.type === 'tool_result') {
                            content.push({
                                ...c,  // WOLOG: Preserve all fields including unknown ones
                                type: 'tool-result',
                                content: raw.content.data.toolUseResult ? raw.content.data.toolUseResult : (typeof c.content === 'string' ? c.content : c.content?.[0]?.text ?? ''),
                                is_error: c.is_error || false,
                                uuid: raw.content.data.uuid,
                                parentUUID: raw.content.data.parentUuid ?? null,
                                permissions: c.permissions ? {
                                    date: c.permissions.date,
                                    result: c.permissions.result,
                                    mode: c.permissions.mode,
                                    allowedTools: c.permissions.allowedTools,
                                    decision: c.permissions.decision
                                } : undefined
                            } as NormalizedAgentContent);
                        }
                    }
                }
                return {
                    id,
                    localId,
                    createdAt,
                    role: 'agent',
                    isSidechain: raw.content.data.isSidechain ?? false,
                    content,
                    meta: raw.meta
                };
            }
        }
        if (raw.content.type === 'event') {
            return {
                id,
                localId,
                createdAt,
                role: 'event',
                content: raw.content.data,
                isSidechain: false,
            };
        }
        if (raw.content.type === 'codex') {
            if (raw.content.data.type === 'message') {
                // Cast codex messages to agent text messages
                return {
                    id,
                    localId,
                    createdAt,
                    role: 'agent',
                    isSidechain: false,
                    content: [{
                        type: 'text',
                        text: raw.content.data.message,
                        uuid: id,
                        parentUUID: null
                    }],
                    meta: raw.meta
                };
            }
            if (raw.content.data.type === 'reasoning') {
                // Cast codex messages to agent text messages
                return {
                    id,
                    localId,
                    createdAt,
                    role: 'agent',
                    isSidechain: false,
                    content: [{
                        type: 'text',
                        text: raw.content.data.message,
                        uuid: id,
                        parentUUID: null
                    }],
                    meta: raw.meta
                } satisfies NormalizedMessage;
            }
            if (raw.content.data.type === 'tool-call') {
                // Cast tool calls to agent tool-call messages
                return {
                    id,
                    localId,
                    createdAt,
                    role: 'agent',
                    isSidechain: false,
                    content: [{
                        type: 'tool-call',
                        id: raw.content.data.callId,
                        name: raw.content.data.name || 'unknown',
                        input: raw.content.data.input,
                        description: null,
                        uuid: raw.content.data.id,
                        parentUUID: null
                    }],
                    meta: raw.meta
                } satisfies NormalizedMessage;
            }
            if (raw.content.data.type === 'tool-call-result') {
                // Cast tool call results to agent tool-result messages
                return {
                    id,
                    localId,
                    createdAt,
                    role: 'agent',
                    isSidechain: false,
                    content: [{
                        type: 'tool-result',
                        tool_use_id: raw.content.data.callId,
                        content: raw.content.data.output,
                        is_error: false,
                        uuid: raw.content.data.id,
                        parentUUID: null
                    }],
                    meta: raw.meta
                } satisfies NormalizedMessage;
            }
        }
        if (raw.content.type === 'session') {
            return normalizeSessionEnvelope(raw.content.data, localId, createdAt, raw.meta);
        }
        // Legacy Agent Communication Protocol message shape. This is distinct
        // from the CLI's Agent Client Protocol transport.
        if (raw.content.type === 'acp') {
            if (raw.content.data.type === 'message') {
                return {
                    id,
                    localId,
                    createdAt,
                    role: 'agent',
                    isSidechain: false,
                    content: [{
                        type: 'text',
                        text: raw.content.data.message,
                        uuid: id,
                        parentUUID: null
                    }],
                    meta: raw.meta
                } satisfies NormalizedMessage;
            }
            if (raw.content.data.type === 'reasoning') {
                return {
                    id,
                    localId,
                    createdAt,
                    role: 'agent',
                    isSidechain: false,
                    content: [{
                        type: 'text',
                        text: raw.content.data.message,
                        uuid: id,
                        parentUUID: null
                    }],
                    meta: raw.meta
                } satisfies NormalizedMessage;
            }
            if (raw.content.data.type === 'tool-call') {
                return {
                    id,
                    localId,
                    createdAt,
                    role: 'agent',
                    isSidechain: false,
                    content: [{
                        type: 'tool-call',
                        id: raw.content.data.callId,
                        name: raw.content.data.name || 'unknown',
                        input: raw.content.data.input,
                        description: null,
                        uuid: raw.content.data.id,
                        parentUUID: null
                    }],
                    meta: raw.meta
                } satisfies NormalizedMessage;
            }
            if (raw.content.data.type === 'tool-result') {
                return {
                    id,
                    localId,
                    createdAt,
                    role: 'agent',
                    isSidechain: false,
                    content: [{
                        type: 'tool-result',
                        tool_use_id: raw.content.data.callId,
                        content: raw.content.data.output,
                        is_error: raw.content.data.isError ?? false,
                        uuid: raw.content.data.id,
                        parentUUID: null
                    }],
                    meta: raw.meta
                } satisfies NormalizedMessage;
            }
            // Handle hyphenated tool-call-result (backwards compatibility)
            if (raw.content.data.type === 'tool-call-result') {
                return {
                    id,
                    localId,
                    createdAt,
                    role: 'agent',
                    isSidechain: false,
                    content: [{
                        type: 'tool-result',
                        tool_use_id: raw.content.data.callId,
                        content: raw.content.data.output,
                        is_error: false,
                        uuid: raw.content.data.id,
                        parentUUID: null
                    }],
                    meta: raw.meta
                } satisfies NormalizedMessage;
            }
            if (raw.content.data.type === 'thinking') {
                return {
                    id,
                    localId,
                    createdAt,
                    role: 'agent',
                    isSidechain: false,
                    content: [{
                        type: 'thinking',
                        thinking: raw.content.data.text,
                        uuid: id,
                        parentUUID: null
                    }],
                    meta: raw.meta
                } satisfies NormalizedMessage;
            }
            if (raw.content.data.type === 'file-edit') {
                // Map file-edit to tool-call for UI rendering
                return {
                    id,
                    localId,
                    createdAt,
                    role: 'agent',
                    isSidechain: false,
                    content: [{
                        type: 'tool-call',
                        id: raw.content.data.id,
                        name: 'file-edit',
                        input: {
                            filePath: raw.content.data.filePath,
                            description: raw.content.data.description,
                            diff: raw.content.data.diff,
                            oldContent: raw.content.data.oldContent,
                            newContent: raw.content.data.newContent
                        },
                        description: raw.content.data.description,
                        uuid: raw.content.data.id,
                        parentUUID: null
                    }],
                    meta: raw.meta
                } satisfies NormalizedMessage;
            }
            if (raw.content.data.type === 'terminal-output') {
                // Map terminal-output to tool-result
                return {
                    id,
                    localId,
                    createdAt,
                    role: 'agent',
                    isSidechain: false,
                    content: [{
                        type: 'tool-result',
                        tool_use_id: raw.content.data.callId,
                        content: raw.content.data.data,
                        is_error: false,
                        uuid: id,
                        parentUUID: null
                    }],
                    meta: raw.meta
                } satisfies NormalizedMessage;
            }
            if (raw.content.data.type === 'permission-request') {
                // Map permission-request to tool-call for UI to show permission dialog
                return {
                    id,
                    localId,
                    createdAt,
                    role: 'agent',
                    isSidechain: false,
                    content: [{
                        type: 'tool-call',
                        id: raw.content.data.permissionId,
                        name: raw.content.data.toolName,
                        input: raw.content.data.options ?? {},
                        description: raw.content.data.description,
                        uuid: id,
                        parentUUID: null
                    }],
                    meta: raw.meta
                } satisfies NormalizedMessage;
            }
            // Task lifecycle events (task_started, task_complete, turn_aborted) and token_count
            // are status/metrics - skip normalization, they don't need UI rendering
        }
    }
    return null;
}
