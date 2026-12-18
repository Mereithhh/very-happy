import { createId } from '@paralleldrive/cuid2';
import { createEnvelope, streamKeyOf, type CreateEnvelopeOptions, type SessionEnvelope } from '@slopus/happy-wire';
import type { AgentMessage } from '@/agent/core';
import { TOOL_RESULT_MAX_BYTES, textResultPayload, toolResultPayload } from '@/sessionProtocol/toolResultPayload';
import { agySubagentLabel, agyToolPresentation } from './agyRunner';

/**
 * Where the mapper reports the text it is still holding back (B-309 for ACP).
 *
 * `mapMessage` accumulates streamed model output and only emits the persisted
 * `text` envelope when the stream switches type, a tool starts, or the turn
 * ends — a whole answer with no tool calls is therefore invisible to the web
 * until the turn is over, which is exactly the "terminal shows it, session
 * doesn't" report. This sink is the bypass: every delta is handed over the
 * instant it arrives, keyed by the same `streamKey` the eventual envelope
 * carries, so the web paints a draft and swaps it for the real message with
 * no flicker. `StreamRelay` (claude/streamRelay.ts) satisfies it structurally.
 *
 * Only text and thinking flow through here. Tool calls already leave the
 * mapper immediately as real `tool-call-start` envelopes.
 */
export interface AcpStreamSink {
  openBlock(mid: string, idx: number, kind: 'text' | 'thinking'): void;
  appendDelta(mid: string, idx: number, text: string): void;
  closeBlock(mid: string, idx: number): void;
}

export interface AcpSessionManagerOptions {
  /** Optional: without it the mapper behaves exactly as before (no drafts). */
  stream?: AcpStreamSink;
  /** B-985: request ids this session's tagging forwarder sent since the last turn-end (absent = untagged). */
  takeModelRequestIds?: () => string[];
  /** B-1033: monotonic clock (ms) for turn-end.durationMs; defaults to performance.now(). */
  monotonicNow?: () => number;
}

export interface AcpStartTurnOptions {
  /**
   * B-1033: measure elapsed monotonic time for `turn-end.durationMs`.
   * Defaults to true for real prompt turns; pass false for synthetic
   * out-of-turn output or any turn without a reliable start point.
   */
  trackDuration?: boolean;
}

function turnOptions(turnId: string | null, time: number): CreateEnvelopeOptions {
  return turnId ? { turn: turnId, time } : { time };
}

function buildToolTitle(toolName: string): string {
  return toolName;
}

function buildToolDescription(toolName: string): string {
  return `Running ${toolName}`;
}

/**
 * Carry a tool result onto `tool-call-end` (B-260-P2 `result.{text,isError,truncated}`):
 * pi-acp bash output (acpToolArgs.buildAcpBashResult), and since B-771 every
 * other ACP result too — content blocks become capped text, a failed/cancelled
 * call (`{ error, status }` from failToolCall) its error, marked isError.
 */
function toolResultText(result: unknown): { text: string; isError?: boolean; truncated?: boolean } | undefined {
  if (typeof result === 'string') return textResultPayload(result, false);
  if (Array.isArray(result)) return toolResultPayload({ content: result });
  if (!result || typeof result !== 'object') return undefined;
  const record = result as { isError?: unknown; text?: unknown; exitCode?: unknown; truncated?: unknown; error?: unknown; content?: unknown };
  if (typeof record.text !== 'string') {
    if (record.error !== undefined) return textResultPayload(typeof record.error === 'string' ? record.error : JSON.stringify(record.error) ?? '', true);
    if (Array.isArray(record.content)) return toolResultPayload({ content: record.content });
    return undefined;
  }
  const exitCode = typeof record.exitCode === 'number' ? record.exitCode : undefined;
  const text = exitCode !== undefined && exitCode !== 0 ? `${record.text}${record.text.endsWith('\n') || record.text === '' ? '' : '\n'}[exit code ${exitCode}]` : record.text;
  const payload = textResultPayload(text, record.isError === true || (exitCode !== undefined && exitCode !== 0));
  if (record.truncated === true) return { ...(payload ?? { text }), truncated: true };
  return payload;
}

// ACP tools may report a patch for the first time on completion. Keep only
// complete blocks within the existing payload budget. Never trim a patch into
// something that would look like a smaller but valid edit.
function toolCallEndResult(result: unknown) {
  const text = toolResultText(result);
  const content = Array.isArray(result) ? result : (result as { content?: unknown } | null)?.content;
  if (!Array.isArray(content) || text?.isError) return text;
  const diffs = [];
  let remaining = TOOL_RESULT_MAX_BYTES - Buffer.byteLength(text?.text ?? '');
  let truncated = false;
  for (const item of content) {
    if (item?.type !== 'diff' || typeof item.path !== 'string' || !item.path.trim()
      || typeof item.newText !== 'string' || (item.oldText != null && typeof item.oldText !== 'string')) continue;
    const diff = { type: 'diff' as const, path: item.path, oldText: item.oldText ?? null, newText: item.newText };
    remaining -= Buffer.byteLength(JSON.stringify(diff)) + 1;
    if (remaining < 0) { truncated = true; break; }
    diffs.push(diff);
  }
  if (!diffs.length && !truncated) return text;
  return { ...(text ?? { text: '' }), ...(diffs.length ? { diffs } : {}), ...(truncated ? { truncated: true } : {}) };
}

type AcpTotals = { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
const tokenCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

/** ACP PromptResponse.usage reports session totals, including on resume. */
function usageDelta(now: AcpTotals, before: AcpTotals): AcpTotals | undefined {
  if (now.input_tokens < before.input_tokens || now.output_tokens < before.output_tokens) return undefined;
  const delta: AcpTotals = {
    input_tokens: now.input_tokens - before.input_tokens,
    output_tokens: now.output_tokens - before.output_tokens,
  };
  for (const key of ['cache_read_input_tokens', 'cache_creation_input_tokens'] as const) {
    const a = now[key], b = before[key];
    if (a !== undefined && b !== undefined && a >= b) delta[key] = a - b;
  }
  return delta;
}

/**
 * B-632 ③: pi's `subagent` tool (pi example extension: single `{agent, task}`,
 * parallel `{tasks:[…]}`, chain `{chain:[…]}`) runs another pi agent. Its call
 * gets a sub-agent card like Claude's Agent / Codex's child threads: a `start`
 * envelope with the delegated task as the title, a `stop` when the call ends.
 */
export function piSubagentLabel(args: Record<string, unknown>): { description: string; subagentType?: string } | null {
  if (args.piTool !== 'subagent') return null;
  const raw = (args.rawInput && typeof args.rawInput === 'object' ? args.rawInput : {}) as Record<string, unknown>;
  const clip = (text: string) => { const flat = text.replace(/\s+/g, ' ').trim(); return flat.length > 120 ? `${flat.slice(0, 119)}…` : flat; };
  const agent = typeof raw.agent === 'string' ? raw.agent : undefined;
  if (typeof raw.task === 'string' && raw.task.trim()) return { description: clip(raw.task), ...(agent ? { subagentType: agent } : {}) };
  if (Array.isArray(raw.tasks)) return { description: `${raw.tasks.length} parallel task${raw.tasks.length === 1 ? '' : 's'}`, ...(agent ? { subagentType: agent } : {}) };
  if (Array.isArray(raw.chain)) return { description: `chain of ${raw.chain.length} step${raw.chain.length === 1 ? '' : 's'}` };
  return { description: agent ? `${agent} sub-agent` : 'sub-agent', ...(agent ? { subagentType: agent } : {}) };
}

function subagentStopStatus(result: unknown): 'completed' | 'failed' | 'stopped' {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return 'completed';
  const record = result as { isError?: unknown; error?: unknown; status?: unknown; exitCode?: unknown };
  if (record.status === 'cancelled' || record.status === 'canceled') return 'stopped';
  if (record.isError === true || record.error !== undefined || record.status === 'failed' || (typeof record.exitCode === 'number' && record.exitCode !== 0)) return 'failed';
  return 'completed';
}

function parseThinkingPayload(payload: unknown): { text: string; streaming: boolean } {
  if (typeof payload === 'string') {
    return { text: payload, streaming: false };
  }
  if (!payload || typeof payload !== 'object') {
    return { text: '', streaming: false };
  }
  const text = typeof (payload as { text?: unknown }).text === 'string'
    ? (payload as { text: string }).text
    : '';
  const streaming = (payload as { streaming?: unknown }).streaming === true;
  return { text, streaming };
}

export class AcpSessionManager {
  private currentTurnId: string | null = null;
  /** B-1033: monotonic start timestamp (ms) of the current turn; null for untracked/synthetic turns. */
  private turnStartedAt: number | null = null;
  private totals?: AcpTotals;
  private reported?: AcpTotals;
  private reportedScope: 'turn' | 'session' = 'session';

  resetUsage(fresh: boolean) {
    this.totals = fresh ? { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } : undefined;
    this.reported = undefined;
    this.reportedScope = 'session';
  }
  /** B-632 ③: ACP call id → sub-agent id of a running pi `subagent` call. */
  private readonly subagentByCall = new Map<string, string>();
  private readonly acpCallToSessionCall = new Map<string, string>();
  private readonly stream: AcpStreamSink | null;
  private readonly monotonicNow: () => number;

  /** Monotonic clock: max(lastTime + 1, Date.now()) */
  private lastTime = 0;

  /** Pending text waiting to be flushed when the stream type changes */
  private pendingText = '';
  private pendingType: 'thinking' | 'output' | null = null;
  /**
   * Draft identity of the pending block: `<turn id>:<block index>`. There is
   * no API message id on this path, so the turn id plays that role and the
   * index counts blocks within the turn. Null while no turn is open — text
   * outside a turn (pi's startup banner) is persisted as before but never
   * drafted, since the web only paints drafts for a live turn anyway.
   */
  private pendingKey: { mid: string; idx: number } | null = null;
  private blockCursor = 0;

  private takeModelRequestIds: (() => string[]) | undefined;

  constructor(options: AcpSessionManagerOptions = {}) {
    this.stream = options.stream ?? null;
    this.takeModelRequestIds = options.takeModelRequestIds;
    this.monotonicNow = options.monotonicNow ?? (() => performance.now());
  }

  /** B-985: set once tagging is up (the forwarder starts after the manager exists). */
  setModelRequestIdSource(take: (() => string[]) | undefined): void {
    this.takeModelRequestIds = take;
  }

  private nextTime(): number {
    this.lastTime = Math.max(this.lastTime + 1, Date.now());
    return this.lastTime;
  }

  private computeDurationMs(startedAt: number | null): number | undefined {
    if (startedAt === null) {
      return undefined;
    }
    const elapsed = this.monotonicNow() - startedAt;
    if (!Number.isFinite(elapsed)) {
      return undefined;
    }
    return Math.max(0, Math.round(elapsed));
  }

  private ensureSessionCallId(acpCallId: string): string {
    const existing = this.acpCallToSessionCall.get(acpCallId);
    if (existing) {
      return existing;
    }

    const created = createId();
    this.acpCallToSessionCall.set(acpCallId, created);
    return created;
  }

  /**
   * Route one streamed delta into the pending block, opening a new block (and
   * flushing the previous one) when the kind changes. Returns the envelopes
   * the switch flushed.
   */
  private accumulate(type: 'thinking' | 'output', text: string): SessionEnvelope[] {
    const flushed = this.pendingType !== type ? this.flush() : [];
    if (this.pendingType === null) {
      this.pendingType = type;
      if (this.currentTurnId && this.stream) {
        this.pendingKey = { mid: this.currentTurnId, idx: this.blockCursor++ };
        this.stream.openBlock(this.pendingKey.mid, this.pendingKey.idx, type === 'thinking' ? 'thinking' : 'text');
      }
    }
    this.pendingText += text;
    if (this.pendingKey && this.stream) {
      this.stream.appendDelta(this.pendingKey.mid, this.pendingKey.idx, text);
    }
    return flushed;
  }

  private flush(): SessionEnvelope[] {
    // Close the draft even when the persisted text ends up empty after
    // trimming: an open block would keep the web's caret blinking until the
    // orphan timeout, while a closed unclaimed one is swept with the turn.
    const key = this.pendingKey;
    this.pendingKey = null;
    if (key && this.stream) {
      this.stream.closeBlock(key.mid, key.idx);
    }
    if (!this.pendingText || !this.pendingType) {
      this.pendingType = null;
      return [];
    }
    const text = this.pendingText.replace(/^\n+|\n+$/g, '');
    const type = this.pendingType;
    this.pendingText = '';
    this.pendingType = null;

    if (!text) {
      return [];
    }
    // The `streamKey` is what lets the web replace the draft with this exact
    // message instead of showing both until the sweep.
    const options: CreateEnvelopeOptions = {
      ...turnOptions(this.currentTurnId, this.nextTime()),
      ...(key ? { streamKey: streamKeyOf(key.mid, key.idx) } : {}),
    };
    if (type === 'thinking') {
      return [createEnvelope('agent', { t: 'text', text, thinking: true }, options)];
    }
    return [createEnvelope('agent', { t: 'text', text }, options)];
  }

  startTurn(options?: AcpStartTurnOptions): SessionEnvelope[] {
    if (this.currentTurnId) {
      return [];
    }

    // Text that arrived before the turn (pi's startup banner) is persisted on
    // its own, outside the turn. Left pending, it would be glued onto the
    // first answer AND keep that answer off the draft channel, because the
    // pending block was opened before a turn id existed.
    const flushed = this.flush();
    this.currentTurnId = createId();
    if (options?.trackDuration !== false) {
      const startedAt = this.monotonicNow();
      this.turnStartedAt = Number.isFinite(startedAt) ? startedAt : null;
    } else {
      this.turnStartedAt = null;
    }
    this.acpCallToSessionCall.clear();
    this.blockCursor = 0;
    return [
      ...flushed,
      createEnvelope('agent', { t: 'turn-start' }, { turn: this.currentTurnId, time: this.nextTime() }),
    ];
  }

  endTurn(status: 'completed' | 'failed' | 'cancelled', error?: string): SessionEnvelope[] {
    const flushed = this.flush();
    if (!this.currentTurnId) {
      this.turnStartedAt = null;
      return flushed;
    }

    const turnId = this.currentTurnId;
    const startedAt = this.turnStartedAt;
    const requestIds = this.takeModelRequestIds?.() ?? [];
    // A sub-agent call the turn ended without (Stop, agent death) is over too.
    const stops = [...this.subagentByCall.values()].map((subagent) =>
      createEnvelope('agent', { t: 'stop', status: status === 'completed' ? 'completed' : 'stopped' }, { turn: turnId, time: this.nextTime(), subagent }));
    this.subagentByCall.clear();
    this.currentTurnId = null;
    this.turnStartedAt = null;
    this.acpCallToSessionCall.clear();
    // B-1084: ACP PromptResponse.usage is already per-turn (`usageScope: 'turn'`),
    // while Pi `get_session_stats` is session-cumulative (`usageScope: 'session'`).
    // Never subtract the previous turn from an already per-turn measurement.
    let usage: AcpTotals | undefined;
    if (this.reported && this.reportedScope === 'turn') {
      usage = this.reported;
    } else {
      // A missed snapshot invalidates the baseline. Do not charge a later turn
      // for unknown work (including a cancelled prompt or a resumed session).
      usage = this.reported && this.totals ? usageDelta(this.reported, this.totals) : undefined;
      this.totals = this.reported;
    }
    this.reported = undefined;
    this.reportedScope = 'session';
    const durationMs = this.computeDurationMs(startedAt);
    return [
      ...flushed,
      ...stops,
      createEnvelope('agent', {
        t: 'turn-end',
        ...(usage ? { usage } : {}),
        status,
        ...(status === 'failed' && error ? { error } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
        ...(requestIds.length > 0 ? { modelRequestIds: requestIds } : {}),
      }, { turn: turnId, time: this.nextTime() }),
    ];
  }

  mapMessage(msg: AgentMessage): SessionEnvelope[] {
    if (msg.type === 'token-count') {
      if (this.currentTurnId && tokenCount(msg.inputTokens) && tokenCount(msg.outputTokens)) {
        const cacheRead = tokenCount(msg.cachedReadTokens)
          ? msg.cachedReadTokens
          : tokenCount(msg.cacheReadTokens)
            ? msg.cacheReadTokens
            : undefined;
        const cacheWrite = tokenCount(msg.cachedWriteTokens)
          ? msg.cachedWriteTokens
          : tokenCount(msg.cacheWriteTokens)
            ? msg.cacheWriteTokens
            : undefined;
        this.reported = {
          input_tokens: msg.inputTokens, output_tokens: msg.outputTokens,
          ...(cacheRead !== undefined ? { cache_read_input_tokens: cacheRead } : {}),
          ...(cacheWrite !== undefined ? { cache_creation_input_tokens: cacheWrite } : {}),
        };
        this.reportedScope = msg.usageScope === 'turn' ? 'turn' : 'session';
      }
      return [];
    }
    if (msg.type === 'event' && msg.name === 'thinking') {
      const { text, streaming } = parseThinkingPayload(msg.payload);
      if (!text) {
        return [];
      }

      if (streaming) {
        // Streaming thinking: accumulate, flush if switching from a different type
        return this.accumulate('thinking', text);
      }

      // Non-streaming thinking: flush pending, emit immediately
      const trimmed = text.replace(/^\n+|\n+$/g, '');
      if (!trimmed) {
        return this.flush();
      }
      return [
        ...this.flush(),
        createEnvelope('agent', { t: 'text', text: trimmed, thinking: true }, turnOptions(this.currentTurnId, this.nextTime())),
      ];
    }

    if (msg.type === 'event' && msg.name === 'usage_update') {
      // B-1091: `agy` and `dsh` emit `usage_update` at the end of each committed
      // model generation step. Flush any buffered text/thinking now so replies
      // persist immediately instead of staying trapped in memory while a
      // background command keeps `session/prompt` open for minutes.
      return this.flush();
    }

    if (msg.type === 'status') {
      return [];
    }

    if (msg.type === 'model-output') {
      const text = msg.textDelta ?? '';
      if (!text) {
        return [];
      }
      // Accumulate output, flush if switching from a different type
      return this.accumulate('output', text);
    }

    if (msg.type === 'tool-call') {
      const flushed = this.flush();
      const call = this.ensureSessionCallId(msg.callId);
      const rawArgs = msg.args ?? {};
      const label = piSubagentLabel(rawArgs) ?? agySubagentLabel(rawArgs);
      const agyPres = agyToolPresentation(rawArgs);
      const subagent = label ? (this.subagentByCall.get(msg.callId) ?? createId()) : undefined;
      const started = subagent !== undefined && !this.subagentByCall.has(msg.callId);
      if (subagent) this.subagentByCall.set(msg.callId, subagent);
      const baseArgs = agyPres ? agyPres.args : rawArgs;
      return [
        ...flushed,
        createEnvelope('agent', {
          t: 'tool-call-start',
          call,
          name: agyPres ? agyPres.name : msg.toolName,
          title: agyPres ? agyPres.title : buildToolTitle(msg.toolName),
          description: agyPres ? agyPres.description : buildToolDescription(msg.toolName),
          // The web links the call row to the sub-agent card by this id (as for Claude's Agent).
          args: subagent ? { ...baseArgs, sessionSubagent: subagent } : baseArgs,
        }, turnOptions(this.currentTurnId, this.nextTime())),
        ...(started && label ? [createEnvelope('agent', { t: 'start', ...label }, { ...turnOptions(this.currentTurnId, this.nextTime()), subagent })] : []),
      ];
    }

    if (msg.type === 'tool-result') {
      const flushed = this.flush();
      const call = this.ensureSessionCallId(msg.callId);
      const result = toolCallEndResult(msg.result);
      const subagent = this.subagentByCall.get(msg.callId);
      if (subagent) this.subagentByCall.delete(msg.callId);
      return [
        ...flushed,
        createEnvelope('agent', { t: 'tool-call-end', call, ...(result ? { result } : {}) }, turnOptions(this.currentTurnId, this.nextTime())),
        ...(subagent ? [createEnvelope('agent', { t: 'stop', status: subagentStopStatus(msg.result) }, { ...turnOptions(this.currentTurnId, this.nextTime()), subagent })] : []),
      ];
    }

    return [];
  }
}
