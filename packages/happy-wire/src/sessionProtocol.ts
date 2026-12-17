/**
 * Production structured-session envelope shared by runner adapters and Web.
 * Claude maps native JSONL into this format in sessionProtocolMapper; other
 * providers may still use their legacy ACP/Codex envelopes while migration is
 * incremental. Changes here are wire changes: preserve old-client tolerance,
 * update the compatibility matrix, and add mapper + reducer coverage.
 */

import { createId, isCuid } from '@paralleldrive/cuid2';
import * as z from 'zod';

/**
 * B-628: the Codex wrapper takes a user message sent with `meta.delivery === 'steer'`
 * into the turn that is running (`turn/steer`) instead of queuing it for the next one —
 * the Codex twin of `claude-steer-v1`. The web shows「Steer」on a queued message only
 * when the session advertises this (AGENTS #14: capabilities, never CLI versions).
 */
export const CODEX_STEER_CAPABILITY = 'codex-steer-v1';

/**
 * B-961: the Codex wrapper answers `conversation-rewind` (edit / delete / retry
 * a prompt in place, app-server `thread/revert`). Older Codex wrappers do not,
 * so the web shows those actions only on sessions that advertise this (AGENTS #14).
 */
export const CODEX_REWIND_CAPABILITY = 'codex-rewind-v1';

/**
 * The Antigravity CLI (`agy`) wrapper answers `conversation-rewind` (edit /
 * delete / retry a prompt in place via ACP `session/fork` + reload, or fresh
 * restart before the first prompt). Older agy wrappers do not, so the web
 * shows those actions only on sessions that advertise this (AGENTS #14).
 */
export const AGY_REWIND_CAPABILITY = 'agy-rewind-v1';

/**
 * B-961b: the wrapper can re-send a prompt with attachments that were uploaded
 * earlier (edit keeps them, retry reuses them) — it resolves each `ref` from
 * the machine's staged copy or re-fetches the blob, and refuses with a reason
 * when the file is truly gone. Older wrappers ignore the field, so the web
 * hides retry/edit on a prompt with attachments unless this is advertised
 * (AGENTS #14: capabilities, never CLI versions).
 */
export const ATTACHMENT_REUSE_CAPABILITY = 'attachment-reuse-v1';

/**
 * The Codex wrapper runs a standalone `/compact` itself (app-server
 * `thread/compact/start`) instead of sending the text to the model. Older Codex
 * wrappers do not, so the web marks /compact unavailable on them (AGENTS #14).
 */
export const CODEX_COMPACT_CAPABILITY = 'codex-compact-v1';

/**
 * B-861: the Codex wrapper answers `/btw` side questions (`btw-ask/poll/cancel`)
 * on an ephemeral fork in a second app-server. Older Codex wrappers have no
 * such RPC, so the web hides the side-chat entry on them (AGENTS #14).
 */
export const CODEX_BTW_CAPABILITY = 'codex-btw-v1';

/**
 * B-867c: the Codex wrapper answers `set-permission-mode` (the mode the next turn
 * runs with, published as `metadata.permissionMode`). Older Codex wrappers take a
 * mode only from a message's meta; the operator broker refuses a live mode change
 * on them at once (`cli_upgrade_required`) instead of waiting out the RPC (AGENTS #14).
 */
export const CODEX_LIVE_PERMISSION_CAPABILITY = 'codex-live-permission-v1';

/**
 * B-632: the pi wrapper hands a `meta.delivery === 'steer'` message to the running
 * pi turn (pi `sendUserMessage(…, { deliverAs: 'steer' })` through the Very Happy pi
 * extension). Advertised only once that extension has connected.
 */
export const PI_STEER_CAPABILITY = 'pi-steer-v1';

/**
 * B-1035: the Antigravity CLI (`agy`) wrapper handles `meta.delivery === 'steer'`
 * during an active turn by prioritising the steered prompt and cancelling the
 * in-flight ACP turn so the steered prompt starts immediately in the same session.
 */
export const DSH_STEER_CAPABILITY = 'dsh-steer-v1';
export const AGY_STEER_CAPABILITY = 'agy-steer-v1';

export const sessionRoleSchema = z.enum(['user', 'agent']);
export type SessionRole = z.infer<typeof sessionRoleSchema>;

export const sessionTextEventSchema = z.object({
  t: z.literal('text'),
  text: z.string(),
  thinking: z.boolean().optional(),
  actualModel: z.string().optional(),
});

export const sessionServiceMessageEventSchema = z.object({
  t: z.literal('service'),
  text: z.string(),
});

export const sessionToolCallStartEventSchema = z.object({
  t: z.literal('tool-call-start'),
  call: z.string(),
  name: z.string(),
  title: z.string(),
  description: z.string(),
  args: z.record(z.string(), z.unknown()),
});

// B-260-P2: sub-agent lifecycle payloads. All optional / additive — old
// clients strip unknown keys (zod default) and keep today's behaviour.
export const sessionSubagentResultSchema = z.object({
  text: z.string(),
  truncated: z.boolean().optional(),
});
export const sessionSubagentUsageSchema = z.object({
  toolUses: z.number().optional(),
  totalTokens: z.number().optional(),
  durationMs: z.number().optional(),
  // B-963: the sub-agent's own context — input side of its newest call.
  contextTokens: z.number().optional(),
});

export const sessionToolCallEndEventSchema = z.object({
  t: z.literal('tool-call-end'),
  call: z.string(),
  // Foreground Agent/Task completion: the sub-agent's final report + run
  // totals (SDK `tool_use_result`). Absent for ordinary tools and for the
  // background stub ("Async agent launched").
  result: sessionSubagentResultSchema.extend({
    isError: z.boolean().optional(),
    diffs: z.array(z.object({
        type: z.literal('diff'), path: z.string(), oldText: z.string().nullable().optional(), newText: z.string(),
    })).optional(),
    stats: sessionSubagentUsageSchema.extend({
      toolStats: z.record(z.string(), z.unknown()).optional(),
    }).optional(),
  }).optional(),
});

export const sessionFileEventSchema = z.object({
  t: z.literal('file'),
  ref: z.string(),
  name: z.string(),
  size: z.number(),
  mimeType: z.string().optional(),
  image: z
    .object({
      width: z.number(),
      height: z.number(),
      thumbhash: z.string(),
    })
    .optional(),
});

export const sessionTurnStartEventSchema = z.object({
  t: z.literal('turn-start'),
});

export const sessionStartEventSchema = z.object({
  t: z.literal('start'),
  title: z.string().optional(),
  // B-260-P2: identity from SDK task_started / Agent tool input.
  description: z.string().optional(),
  subagentType: z.string().optional(),
});

export const sessionTurnEndStatusSchema = z.enum(['completed', 'failed', 'cancelled']);
export type SessionTurnEndStatus = z.infer<typeof sessionTurnEndStatusSchema>;

// Per-turn usage snapshot, mirrors the Claude Code SDK result `usage` shape
// (snake_case, cumulative for the turn).
export const sessionTurnUsageSchema = z.object({
  input_tokens: z.number(),
  output_tokens: z.number(),
  cache_creation_input_tokens: z.number().optional(),
  cache_read_input_tokens: z.number().optional(),
});
export type SessionTurnUsage = z.infer<typeof sessionTurnUsageSchema>;

export const sessionTurnEndEventSchema = z.object({
  t: z.literal('turn-end'),
  status: sessionTurnEndStatusSchema,
  // Human-readable SDK failure detail. Optional for backward compatibility;
  // successful and cancelled turns normally omit it.
  error: z.string().optional(),
  // Optional per-turn metadata. `costUsd`, `numTurns`, and `usage` come from
  // the SDK result message when available; `durationMs` (non-negative integer
  // ms from turn start to turn end, including tool execution and permission
  // waits, excluding inter-turn idle) comes either from the SDK result or from
  // CLI wrapper monotonic timing on prompt turns. Absent on lazily-closed
  // turns, synthetic out-of-turn output, and turns without a reliable start.
  costUsd: z.number().optional(),
  durationMs: z.number().optional(),
  numTurns: z.number().optional(),
  usage: sessionTurnUsageSchema.optional(),
  // B-980: ids the CLI put in the request-id header of this turn's model
  // requests (only when the instance tags this account's gateway). Old readers
  // strip it; feedback on the turn carries them so it joins gateway logs.
  modelRequestIds: z.array(z.string()).optional(),
});

export const sessionStopEventSchema = z.object({
  t: z.literal('stop'),
  // B-260-P2: from SDK task_notification. A second `stop` for the same
  // subagent may follow carrying `result` once the notification user message
  // (which holds the <result> block) arrives; consumers fold by subagent id.
  status: z.enum(['completed', 'failed', 'stopped']).optional(),
  result: sessionSubagentResultSchema.optional(),
  usage: sessionSubagentUsageSchema.optional(),
});

// B-260-P2: live progress of a running sub-agent (SDK task_progress,
// throttled by the CLI). New discriminator: an old client drops only this
// envelope.
export const sessionProgressEventSchema = z.object({
  t: z.literal('progress'),
  toolUses: z.number(),
  lastTool: z.string().optional(),
  totalTokens: z.number().optional(),
  contextTokens: z.number().optional(),
  durationMs: z.number().optional(),
  summary: z.string().optional(),
});

/**
 * B-332: tombstone for queued user input that will never run. The web has
 * emitted (and rendered) this since the queue-cancel button shipped; the CLI
 * emits it too now, for the three ways it destroys its own queue without any
 * other signal reaching the web — `/clear`/`/compact` (pushIsolateAndClear),
 * local-mode abort (reset), and a restarted/taken-over wrapper skipping the
 * undelivered tail. Without it the message sits at 「排队中」 until the next
 * unrelated turn-end and is then painted as delivered.
 *
 * `reason` is a plain string, not an enum (AGENTS 铁律 14): a reader must never
 * drop the whole tombstone over a word it does not know. Absent on web-
 * originated tombstones (the user pressed cancel themselves). Known values:
 * `cleared` | `aborted` | `restarted` | `failed` (B-854: taken off the queue but
 * never handed to the agent — a pre-flight or agent start failed).
 *
 * Envelope role must be `user`: the web drops `agent` envelopes without a turn
 * id (typesRaw normalizeSessionEnvelope), and a tombstone has no turn.
 */
export const sessionQueueCancelEventSchema = z.object({
  t: z.literal('queue-cancel'),
  targetLocalKeys: z.array(z.string().min(1)).min(1),
  reason: z.string().min(1).optional(),
});

/**
 * B-528: hide the conversation range [fromSeq, toSeq) after the agent rewound
 * (in-place edit / delete of a user prompt). `toSeq` absent = up to this
 * tombstone's own seq. Role `user`, like queue-cancel. Old clients fail to
 * parse it and keep showing the range — display-only, never data loss.
 */
export const sessionTranscriptDropEventSchema = z.object({
  t: z.literal('transcript-drop'),
  fromSeq: z.number().int().nonnegative(),
  toSeq: z.number().int().nonnegative().optional(),
  reason: z.string().min(1).optional(),
  /**
   * B-544: the `conversation-rewind` requestId this tombstone answers. The
   * wrapper keeps a rewind provisional until it sees it; absent from old web.
   */
  requestId: z.string().min(1).optional(),
});

export const sessionEventSchema = z.discriminatedUnion('t', [
  sessionTextEventSchema,
  sessionServiceMessageEventSchema,
  sessionToolCallStartEventSchema,
  sessionToolCallEndEventSchema,
  sessionFileEventSchema,
  sessionTurnStartEventSchema,
  sessionStartEventSchema,
  sessionTurnEndEventSchema,
  sessionStopEventSchema,
  sessionProgressEventSchema,
  sessionQueueCancelEventSchema,
  sessionTranscriptDropEventSchema,
]);

export type SessionEvent = z.infer<typeof sessionEventSchema>;

export const sessionEnvelopeSchema = z
  .object({
    id: z.string(),
    time: z.number(),
    role: sessionRoleSchema,
    turn: z.string().optional(),
    subagent: z
      .string()
      .refine((value) => isCuid(value), {
        message: 'subagent must be a cuid2 value',
      })
      .optional(),
    // Underlying agent-protocol message id (e.g. Claude's `uuid` in the
    // session JSONL). Set on text-bearing envelopes so the app can let
    // users pick a precise rewind point for session fork / duplicate.
    claudeUuid: z.string().min(1).optional(),
    // Codex app-server item id for this envelope. Used as the precise
    // rollback point for Codex thread duplicate/fork-from-message.
    codexItemId: z.string().min(1).optional(),
    // B-309: identity of the live draft this envelope supersedes,
    // `"<api message id>:<content block index>"`. Set on text/thinking
    // envelopes mapped from a Claude assistant message so the web can replace
    // the streamed draft with the persisted message in a single frame instead
    // of letting it flicker out and back in. Absent from every other producer
    // (and from CLIs older than the streaming relay) — consumers must treat a
    // missing key as "no draft to claim", never as an error.
    streamKey: z.string().min(1).optional(),
    // Per-API-call token usage of the assistant message this envelope was
    // mapped from (B-108). Envelope-level (not inside `ev`) so every envelope
    // type carries it uniformly — the web feeds it into its context meter.
    // Old clients strip unknown keys (zod default) and ignore it.
    usage: sessionTurnUsageSchema.optional(),
    ev: sessionEventSchema,
  })
  .superRefine((envelope, ctx) => {
    if (envelope.ev.t === 'service' && envelope.role !== 'agent') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'service events must use role "agent"',
        path: ['role'],
      });
    }
    if (envelope.ev.t === 'progress' && !envelope.subagent) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'progress events must carry a subagent',
        path: ['subagent'],
      });
    }
    if ((envelope.ev.t === 'start' || envelope.ev.t === 'stop' || envelope.ev.t === 'progress') && envelope.role !== 'agent') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `${envelope.ev.t} events must use role "agent"`,
        path: ['role'],
      });
    }
  });

export type SessionEnvelope = z.infer<typeof sessionEnvelopeSchema>;

export type CreateEnvelopeOptions = {
  id?: string;
  time?: number;
  turn?: string;
  subagent?: string;
  claudeUuid?: string;
  codexItemId?: string;
  streamKey?: string;
  usage?: SessionTurnUsage;
};

export function createEnvelope(role: SessionRole, ev: SessionEvent, opts: CreateEnvelopeOptions = {}): SessionEnvelope {
  return sessionEnvelopeSchema.parse({
    id: opts.id ?? createId(),
    time: opts.time ?? Date.now(),
    role,
    ...(opts.turn ? { turn: opts.turn } : {}),
    ...(opts.subagent ? { subagent: opts.subagent } : {}),
    ...(opts.claudeUuid ? { claudeUuid: opts.claudeUuid } : {}),
    ...(opts.codexItemId ? { codexItemId: opts.codexItemId } : {}),
    ...(opts.streamKey ? { streamKey: opts.streamKey } : {}),
    ...(opts.usage ? { usage: opts.usage } : {}),
    ev,
  });
}
