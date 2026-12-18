import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isCuid } from '@paralleldrive/cuid2';
import type { AgentMessage } from '@/agent/core';
import { AcpSessionManager } from './AcpSessionManager';

function mapMany(mapper: AcpSessionManager, messages: AgentMessage[]) {
  return messages.flatMap((message) => mapper.mapMessage(message));
}

describe('AcpSessionManager turn lifecycle', () => {
  it('emits turn-start from startTurn()', () => {
    const mapper = new AcpSessionManager();
    const envelopes = mapper.startTurn();

    expect(envelopes).toHaveLength(1);
    expect(envelopes[0].ev.t).toBe('turn-start');
    expect(typeof envelopes[0].turn).toBe('string');
    expect(isCuid(envelopes[0].turn!)).toBe(true);
  });

  it('emits completed turn-end from endTurn()', () => {
    const mapper = new AcpSessionManager({ monotonicNow: () => 100 });
    const started = mapper.startTurn();
    const ended = mapper.endTurn('completed');

    expect(started).toHaveLength(1);
    expect(ended).toHaveLength(1);
    expect(ended[0].ev).toEqual({ t: 'turn-end', status: 'completed', durationMs: 0 });
    expect(ended[0].turn).toBe(started[0].turn);
  });

  it('emits failed turn-end from endTurn()', () => {
    const mapper = new AcpSessionManager({ monotonicNow: () => 100 });
    const started = mapper.startTurn();
    const ended = mapper.endTurn('failed');

    expect(ended).toHaveLength(1);
    expect(ended[0].ev).toEqual({ t: 'turn-end', status: 'failed', durationMs: 0 });
    expect(ended[0].turn).toBe(started[0].turn);
  });

  it('B-845b: a failed turn-end carries the agent\'s reason; other statuses never do', () => {
    const failed = new AcpSessionManager({ monotonicNow: () => 100 });
    failed.startTurn();
    expect(failed.endTurn('failed', 'pi compact failed: Nothing to compact')[0].ev)
      .toEqual({ t: 'turn-end', status: 'failed', error: 'pi compact failed: Nothing to compact', durationMs: 0 });
    const completed = new AcpSessionManager({ monotonicNow: () => 100 });
    completed.startTurn();
    expect(completed.endTurn('completed', 'stray')[0].ev).toEqual({ t: 'turn-end', status: 'completed', durationMs: 0 });
  });

  it('B-845b wiring: runAcp ends a failed prompt with its reason', () => {
    const source = readFileSync(join(__dirname, 'runAcp.ts'), 'utf8');
    // B-960: a dsh missing-key failure carries the hint as its one reason.
    expect(source).toContain("sendEnvelopes(sessionManager.endTurn('failed', hint ?? failure.error));");
  });

  it('emits cancelled turn-end from endTurn()', () => {
    const mapper = new AcpSessionManager({ monotonicNow: () => 100 });
    const started = mapper.startTurn();
    const ended = mapper.endTurn('cancelled');

    expect(ended).toHaveLength(1);
    expect(ended[0].ev).toEqual({ t: 'turn-end', status: 'cancelled', durationMs: 0 });
    expect(ended[0].turn).toBe(started[0].turn);
  });

  it('is idempotent for repeated startTurn()', () => {
    const mapper = new AcpSessionManager();
    const first = mapper.startTurn();
    const second = mapper.startTurn();

    expect(first).toHaveLength(1);
    expect(second).toHaveLength(0);
  });

  it('does not emit turn-end without active turn', () => {
    const mapper = new AcpSessionManager();
    const envelopes = mapper.endTurn('completed');
    expect(envelopes).toHaveLength(0);
  });

  it('is idempotent for repeated endTurn()', () => {
    const mapper = new AcpSessionManager();
    mapper.startTurn();
    const first = mapper.endTurn('completed');
    const second = mapper.endTurn('completed');

    expect(first).toHaveLength(1);
    expect(first[0].ev.t).toBe('turn-end');
    expect(second).toHaveLength(0);
  });

  it('supports multiple complete turn cycles with distinct turn ids', () => {
    const mapper = new AcpSessionManager();
    const start1 = mapper.startTurn();
    mapper.endTurn('completed');
    const start2 = mapper.startTurn();
    mapper.endTurn('completed');

    expect(start1[0].turn).not.toBe(start2[0].turn);
    expect(isCuid(start1[0].turn!)).toBe(true);
    expect(isCuid(start2[0].turn!)).toBe(true);
  });

  it('ignores status messages in mapMessage', () => {
    const mapper = new AcpSessionManager();
    expect(mapper.mapMessage({ type: 'status', status: 'running' })).toHaveLength(0);
    expect(mapper.mapMessage({ type: 'status', status: 'idle' })).toHaveLength(0);
    expect(mapper.mapMessage({ type: 'status', status: 'error' })).toHaveLength(0);
    expect(mapper.mapMessage({ type: 'status', status: 'stopped' })).toHaveLength(0);
    expect(mapper.mapMessage({ type: 'status', status: 'starting' })).toHaveLength(0);
  });

  it('flushes pending text on endTurn()', () => {
    const mapper = new AcpSessionManager();
    mapper.startTurn();
    mapper.mapMessage({ type: 'model-output', textDelta: 'What command would you like me' });

    const ended = mapper.endTurn('completed');
    expect(ended).toHaveLength(2);
    expect(ended[0].ev).toEqual({ t: 'text', text: 'What command would you like me' });
    expect(ended[1].ev.t).toBe('turn-end');
  });

  it('flushes pending text on endTurn() even without active turn', () => {
    const mapper = new AcpSessionManager();
    mapper.startTurn();
    mapper.endTurn('completed');

    // Late output arrives after turn ended
    mapper.mapMessage({ type: 'model-output', textDelta: 'late text' });

    // endTurn flushes it even though no active turn
    const ended = mapper.endTurn('completed');
    expect(ended).toHaveLength(1);
    expect(ended[0].ev).toEqual({ t: 'text', text: 'late text' });
  });
});

describe('AcpSessionManager text mapping', () => {
  it('accumulates model-output and flushes on endTurn()', () => {
    const mapper = new AcpSessionManager();
    const start = mapper.startTurn()[0];

    // Accumulates - not flushed yet
    expect(mapper.mapMessage({ type: 'model-output', textDelta: 'hel' })).toHaveLength(0);
    expect(mapper.mapMessage({ type: 'model-output', textDelta: 'lo' })).toHaveLength(0);

    // Flushed combined output on turn-end
    const envelopes = mapper.endTurn('completed');
    expect(envelopes).toHaveLength(2);
    expect(envelopes[0].ev).toEqual({ t: 'text', text: 'hello' });
    expect(envelopes[0].turn).toBe(start.turn);
    expect(envelopes[1].ev).toEqual({ t: 'turn-end', status: 'completed', durationMs: expect.any(Number) });
  });

  it('flushes accumulated output when thinking starts', () => {
    const mapper = new AcpSessionManager();
    mapper.startTurn();

    mapper.mapMessage({ type: 'model-output', textDelta: 'hello' });
    // Thinking flushes the pending output
    const envelopes = mapper.mapMessage({ type: 'event', name: 'thinking', payload: { text: 'hmm', streaming: true } });
    expect(envelopes).toHaveLength(1);
    expect(envelopes[0].ev).toEqual({ t: 'text', text: 'hello' });
  });

  it('skips empty model-output text', () => {
    const mapper = new AcpSessionManager();
    expect(mapper.mapMessage({ type: 'model-output', textDelta: '' })).toHaveLength(0);
    expect(mapper.mapMessage({ type: 'model-output' })).toHaveLength(0);
  });
});

describe('AcpSessionManager tool mapping', () => {
  it('maps tool-call to tool-call-start with generated call id', () => {
    const mapper = new AcpSessionManager();
    const start = mapper.startTurn()[0];

    const envelopes = mapper.mapMessage({
      type: 'tool-call',
      callId: 'acp-call-1',
      toolName: 'ReadFile',
      args: { path: 'README.md' },
    });

    expect(envelopes).toHaveLength(1);
    expect(envelopes[0].ev.t).toBe('tool-call-start');
    if (envelopes[0].ev.t === 'tool-call-start') {
      expect(isCuid(envelopes[0].ev.call)).toBe(true);
      expect(envelopes[0].ev.name).toBe('ReadFile');
      expect(envelopes[0].ev.title).toBe('ReadFile');
      expect(envelopes[0].ev.description).toContain('ReadFile');
      expect(envelopes[0].ev.args).toEqual({ path: 'README.md' });
    }
    expect(envelopes[0].turn).toBe(start.turn);
  });

  it('maps tool-result to paired tool-call-end', () => {
    const mapper = new AcpSessionManager();
    mapper.startTurn();
    const start = mapper.mapMessage({
      type: 'tool-call',
      callId: 'acp-call-1',
      toolName: 'ReadFile',
      args: { path: 'README.md' },
    })[0];
    const end = mapper.mapMessage({
      type: 'tool-result',
      callId: 'acp-call-1',
      toolName: 'ReadFile',
      result: { ok: true },
    })[0];

    expect(start.ev.t).toBe('tool-call-start');
    expect(end.ev.t).toBe('tool-call-end');
    if (start.ev.t === 'tool-call-start' && end.ev.t === 'tool-call-end') {
      expect(end.ev.call).toBe(start.ev.call);
    }
  });

  it('B-771: ACP content blocks, string results and failures reach tool-call-end.result', () => {
    const endFor = (result: unknown) => {
      const mapper = new AcpSessionManager();
      mapper.startTurn();
      mapper.mapMessage({ type: 'tool-call', callId: 'c', toolName: 'read', args: {} });
      return mapper.mapMessage({ type: 'tool-result', callId: 'c', toolName: 'read', result }).find((e) => e.ev.t === 'tool-call-end')!.ev;
    };
    expect(endFor([{ type: 'content', content: { type: 'text', text: 'file body' } }, { type: 'diff', path: 'a', oldText: '', newText: 'x' }]))
      .toMatchObject({ result: { text: 'file body' } });
    expect(endFor('plain')).toMatchObject({ result: { text: 'plain' } });
    expect(endFor({ error: 'Tool call failed', status: 'failed' })).toMatchObject({ result: { text: 'Tool call failed', isError: true } });
    expect(endFor({ content: [{ type: 'image', mimeType: 'image/png', data: 'QUJD' }] })).toMatchObject({ result: { text: '[image image/png, 1 KB]' } });
    expect((endFor({ ok: true }) as { result?: unknown }).result).toBeUndefined();
    const patch = { type: 'diff', path: 'a', oldText: '', newText: 'x' };
    expect(endFor([patch])).toMatchObject({ result: { text: '', diffs: [patch] } });
    expect(endFor({ content: [patch, { type: 'text', text: 'ok' }] })).toMatchObject({ result: { text: 'ok', diffs: [patch] } });
    const huge = { ...patch, newText: '新'.repeat(20_000) };
    expect(endFor([huge])).toMatchObject({ result: { text: '', truncated: true } });
    expect(JSON.stringify(endFor([huge]))).not.toContain('新');
  });

  it('reports only observed per-turn usage and drops unknown baselines on gaps or resume', () => {
    const mapper = new AcpSessionManager();
    const turn = (n?: number) => {
      mapper.startTurn();
      if (n !== undefined) mapper.mapMessage({ type: 'token-count', inputTokens: n, outputTokens: n * 2, cachedReadTokens: n, totalTokens: n * 4 });
      const end = mapper.endTurn('completed').find(e => e.ev.t === 'turn-end')!.ev;
      return end.t === 'turn-end' ? end.usage : undefined;
    };
    mapper.resetUsage(true);
    expect(turn(5)).toEqual({ input_tokens: 5, output_tokens: 10, cache_read_input_tokens: 5 });
    expect(turn(8)).toEqual({ input_tokens: 3, output_tokens: 6, cache_read_input_tokens: 3 });
    expect(turn()).toBeUndefined();
    expect(turn(12)).toBeUndefined();
    expect(turn(1)).toBeUndefined();
    mapper.resetUsage(false);
    expect(turn(100)).toBeUndefined();
    expect(turn(104)?.input_tokens).toBe(4);
    expect(turn(NaN)).toBeUndefined();
  });

  it('B-1084: preserves per-turn ACP PromptResponse usage without subtracting prior turns and reads Pi cacheReadTokens', () => {
    const mapper = new AcpSessionManager();
    mapper.resetUsage(true);

    // Turn 1 (agy per-turn): 500 input, 100 output
    mapper.startTurn();
    mapper.mapMessage({ type: 'token-count', usageScope: 'turn', inputTokens: 500, outputTokens: 100, cachedReadTokens: 400 });
    const end1 = mapper.endTurn('completed').find((e) => e.ev.t === 'turn-end')!.ev;
    expect(end1.t === 'turn-end' ? end1.usage : undefined).toEqual({
      input_tokens: 500, output_tokens: 100, cache_read_input_tokens: 400,
    });

    // Turn 2 (agy per-turn, smaller than turn 1): must still emit exact turn 2 usage!
    mapper.startTurn();
    mapper.mapMessage({ type: 'token-count', usageScope: 'turn', inputTokens: 80, outputTokens: 30, cachedReadTokens: 60 });
    const end2 = mapper.endTurn('completed').find((e) => e.ev.t === 'turn-end')!.ev;
    expect(end2.t === 'turn-end' ? end2.usage : undefined).toEqual({
      input_tokens: 80, output_tokens: 30, cache_read_input_tokens: 60,
    });

    // Pi cumulative session stats with cacheReadTokens / cacheWriteTokens
    const piMapper = new AcpSessionManager();
    piMapper.resetUsage(true);
    piMapper.startTurn();
    piMapper.mapMessage({ type: 'token-count', usageScope: 'session', inputTokens: 100, outputTokens: 50, cacheReadTokens: 200, cacheWriteTokens: 40 });
    const piEnd = piMapper.endTurn('completed').find((e) => e.ev.t === 'turn-end')!.ev;
    expect(piEnd.t === 'turn-end' ? piEnd.usage : undefined).toEqual({
      input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 200, cache_creation_input_tokens: 40,
    });
  });

  it('creates distinct call ids for multiple tool calls', () => {
    const mapper = new AcpSessionManager();
    mapper.startTurn();

    const first = mapper.mapMessage({
      type: 'tool-call',
      callId: 'acp-call-1',
      toolName: 'ReadFile',
      args: {},
    })[0];
    const second = mapper.mapMessage({
      type: 'tool-call',
      callId: 'acp-call-2',
      toolName: 'WriteFile',
      args: {},
    })[0];

    expect(first.ev.t).toBe('tool-call-start');
    expect(second.ev.t).toBe('tool-call-start');
    if (first.ev.t === 'tool-call-start' && second.ev.t === 'tool-call-start') {
      expect(first.ev.call).not.toBe(second.ev.call);
    }
  });

  it('emits tool-call-end with generated call id for unknown tool result', () => {
    const mapper = new AcpSessionManager();
    mapper.startTurn();
    const envelope = mapper.mapMessage({
      type: 'tool-result',
      callId: 'missing-call',
      toolName: 'ReadFile',
      result: { ok: true },
    })[0];

    expect(envelope.ev.t).toBe('tool-call-end');
    if (envelope.ev.t === 'tool-call-end') {
      expect(isCuid(envelope.ev.call)).toBe(true);
    }
  });
});

describe('AcpSessionManager thinking mapping', () => {
  it('accumulates streaming thinking and flushes on type change', () => {
    const mapper = new AcpSessionManager();
    mapper.startTurn();

    // Streaming thinking accumulates
    expect(mapper.mapMessage({ type: 'event', name: 'thinking', payload: { text: 'The user', streaming: true } })).toHaveLength(0);
    expect(mapper.mapMessage({ type: 'event', name: 'thinking', payload: { text: ' wants X', streaming: true } })).toHaveLength(0);

    // Model output flushes accumulated thinking, then accumulates output
    const envelopes = mapper.mapMessage({ type: 'model-output', textDelta: 'answer' });
    expect(envelopes).toHaveLength(1);
    expect(envelopes[0].ev).toEqual({ t: 'text', text: 'The user wants X', thinking: true });
  });

  it('emits non-streaming thinking immediately', () => {
    const mapper = new AcpSessionManager();
    mapper.startTurn();

    const envelopes = mapper.mapMessage({ type: 'event', name: 'thinking', payload: { text: 'full thought' } });
    expect(envelopes).toHaveLength(1);
    expect(envelopes[0].ev).toEqual({ t: 'text', text: 'full thought', thinking: true });
  });

  it('flushes streaming thinking on endTurn()', () => {
    const mapper = new AcpSessionManager();
    const start = mapper.startTurn()[0];

    mapper.mapMessage({ type: 'event', name: 'thinking', payload: { text: 'A', streaming: true } });
    mapper.mapMessage({ type: 'event', name: 'thinking', payload: { text: 'B', streaming: true } });

    const envelopes = mapper.endTurn('completed');
    expect(envelopes).toHaveLength(2);
    expect(envelopes[0].ev).toEqual({ t: 'text', text: 'AB', thinking: true });
    expect(envelopes[1].ev).toEqual({ t: 'turn-end', status: 'completed', durationMs: expect.any(Number) });
    expect(envelopes[0].turn).toBe(start.turn);
  });

  it('alternates between thinking and output correctly', () => {
    const mapper = new AcpSessionManager();
    mapper.startTurn();

    // Streaming thinking
    mapper.mapMessage({ type: 'event', name: 'thinking', payload: { text: 'think1', streaming: true } });
    mapper.mapMessage({ type: 'event', name: 'thinking', payload: { text: 'think2', streaming: true } });
    // Output flushes thinking, then accumulates
    const e1 = mapper.mapMessage({ type: 'model-output', textDelta: 'out1' });
    expect(e1).toHaveLength(1);
    expect(e1[0].ev).toEqual({ t: 'text', text: 'think1think2', thinking: true });

    mapper.mapMessage({ type: 'model-output', textDelta: 'out2' });
    // More thinking flushes accumulated output
    const e2 = mapper.mapMessage({ type: 'event', name: 'thinking', payload: { text: 'think3', streaming: true } });
    expect(e2).toHaveLength(1);
    expect(e2[0].ev).toEqual({ t: 'text', text: 'out1out2' });

    // Turn end flushes remaining thinking
    const end = mapper.endTurn('completed');
    expect(end).toHaveLength(2);
    expect(end[0].ev).toEqual({ t: 'text', text: 'think3', thinking: true });
    expect(end[1].ev.t).toBe('turn-end');
  });

  it('skips thinking messages with empty text', () => {
    const mapper = new AcpSessionManager();
    expect(mapper.mapMessage({ type: 'event', name: 'thinking', payload: { text: '' } })).toHaveLength(0);
    expect(mapper.mapMessage({ type: 'event', name: 'thinking', payload: {} })).toHaveLength(0);
  });
});

describe('AcpSessionManager ignored messages', () => {
  it('ignores non-session-protocol ACP messages', () => {
    const mapper = new AcpSessionManager();
    const messages: AgentMessage[] = [
      { type: 'permission-request', id: 'p1', reason: 'ReadFile', payload: {} },
      { type: 'permission-response', id: 'p1', approved: true },
      { type: 'token-count', total: 1 },
      { type: 'fs-edit', description: 'edit' },
      { type: 'terminal-output', data: 'stdout' },
    ];

    const envelopes = mapMany(mapper, messages);
    expect(envelopes).toHaveLength(0);
  });
});

describe('AcpSessionManager id consistency', () => {
  it('keeps ids consistent across a full turn sequence', () => {
    const mapper = new AcpSessionManager();
    // startTurn, then output "hello" accumulates, tool-call flushes it,
    // tool-result, then output "done" accumulates, endTurn flushes it + turn-end
    const envelopes = [
      ...mapper.startTurn(),
      ...mapper.mapMessage({ type: 'model-output', textDelta: 'hello' }),
      ...mapper.mapMessage({ type: 'tool-call', callId: 'tool-1', toolName: 'ReadFile', args: { path: 'a.txt' } }),
      ...mapper.mapMessage({ type: 'tool-result', callId: 'tool-1', toolName: 'ReadFile', result: { ok: true } }),
      ...mapper.mapMessage({ type: 'model-output', textDelta: 'done' }),
      ...mapper.endTurn('completed'),
    ];

    expect(envelopes).toHaveLength(6);
    const turnId = envelopes[0].turn!;
    for (const envelope of envelopes) {
      expect(envelope.turn).toBe(turnId);
      expect(isCuid(envelope.id)).toBe(true);
    }

    const toolStart = envelopes.find((envelope) => envelope.ev.t === 'tool-call-start');
    const toolEnd = envelopes.find((envelope) => envelope.ev.t === 'tool-call-end');
    expect(toolStart).toBeDefined();
    expect(toolEnd).toBeDefined();
    if (toolStart?.ev.t === 'tool-call-start' && toolEnd?.ev.t === 'tool-call-end') {
      expect(toolStart.ev.call).toBe(toolEnd.ev.call);
      expect(isCuid(toolStart.ev.call)).toBe(true);
    }

    const allIds = envelopes.map((envelope) => envelope.id);
    expect(new Set(allIds).size).toBe(allIds.length);
  });

  it('assigns strictly increasing timestamps to all envelopes', () => {
    const mapper = new AcpSessionManager();
    const envelopes = [
      ...mapper.startTurn(),
      ...mapper.mapMessage({ type: 'event', name: 'thinking', payload: { text: 'hmm', streaming: true } }),
      ...mapper.mapMessage({ type: 'model-output', textDelta: 'hello' }),
      ...mapper.mapMessage({ type: 'tool-call', callId: 'c1', toolName: 'Bash', args: {} }),
      ...mapper.mapMessage({ type: 'tool-result', callId: 'c1', toolName: 'Bash', result: {} }),
      ...mapper.endTurn('completed'),
    ];

    // Every envelope should have a unique, strictly increasing time
    for (let i = 1; i < envelopes.length; i++) {
      expect(envelopes[i].time).toBeGreaterThan(envelopes[i - 1].time);
    }
  });

  it('uses different turn ids between separate turns', () => {
    const mapper = new AcpSessionManager();
    const firstStart = mapper.startTurn()[0];
    mapper.endTurn('completed');
    const secondStart = mapper.startTurn()[0];

    expect(firstStart.turn).not.toBe(secondStart.turn);
    expect(isCuid(firstStart.turn!)).toBe(true);
    expect(isCuid(secondStart.turn!)).toBe(true);
  });
});

/**
 * B-371: the live-draft bypass for ACP runners. Before this the mapper held
 * every streamed delta back until a type switch / tool call / turn end, so a
 * pi answer with no tool calls reached the web only when the turn was over —
 * the "terminal shows it, session doesn't" report. These pin the contract
 * between the mapper and the relay (`AcpStreamSink`): every delta is handed
 * over immediately, and the persisted envelope carries the same `streamKey`
 * so the web can swap the draft for the real message without a flicker.
 */
describe('AcpSessionManager live draft sink (B-371)', () => {
  type Call =
    | { op: 'open'; mid: string; idx: number; kind: 'text' | 'thinking' }
    | { op: 'delta'; mid: string; idx: number; text: string }
    | { op: 'close'; mid: string; idx: number };

  function sinkHarness() {
    const calls: Call[] = [];
    const mapper = new AcpSessionManager({
      stream: {
        openBlock: (mid, idx, kind) => calls.push({ op: 'open', mid, idx, kind }),
        appendDelta: (mid, idx, text) => calls.push({ op: 'delta', mid, idx, text }),
        closeBlock: (mid, idx) => calls.push({ op: 'close', mid, idx }),
      },
    });
    return { mapper, calls };
  }

  it('hands every model-output delta to the sink the moment it arrives, keyed by the turn id', () => {
    const { mapper, calls } = sinkHarness();
    const turnId = mapper.startTurn()[0].turn!;

    const envelopes = mapMany(mapper, [
      { type: 'model-output', textDelta: 'Hel' },
      { type: 'model-output', textDelta: 'lo' },
    ]);

    // The persisted path is unchanged: nothing is emitted until a flush...
    expect(envelopes).toEqual([]);
    // ...but the draft path saw both deltas immediately, in order.
    expect(calls).toEqual([
      { op: 'open', mid: turnId, idx: 0, kind: 'text' },
      { op: 'delta', mid: turnId, idx: 0, text: 'Hel' },
      { op: 'delta', mid: turnId, idx: 0, text: 'lo' },
    ]);
  });

  it('streams thinking deltas as a thinking block (pi-acp relays thinking_delta with real text)', () => {
    const { mapper, calls } = sinkHarness();
    const turnId = mapper.startTurn()[0].turn!;

    mapper.mapMessage({ type: 'event', name: 'thinking', payload: { text: 'Let me ', streaming: true } });
    mapper.mapMessage({ type: 'event', name: 'thinking', payload: { text: 'check.', streaming: true } });

    expect(calls).toEqual([
      { op: 'open', mid: turnId, idx: 0, kind: 'thinking' },
      { op: 'delta', mid: turnId, idx: 0, text: 'Let me ' },
      { op: 'delta', mid: turnId, idx: 0, text: 'check.' },
    ]);
  });

  it('closes the draft block when the pending text flushes, and the envelope carries the matching streamKey', () => {
    const { mapper, calls } = sinkHarness();
    const turnId = mapper.startTurn()[0].turn!;

    mapper.mapMessage({ type: 'event', name: 'thinking', payload: { text: 'hmm', streaming: true } });
    // Switching to output flushes the thinking block.
    const flushed = mapper.mapMessage({ type: 'model-output', textDelta: 'answer' });

    expect(flushed).toHaveLength(1);
    expect(flushed[0].ev).toEqual({ t: 'text', text: 'hmm', thinking: true });
    expect(flushed[0].streamKey).toBe(`${turnId}:0`);
    expect(flushed[0].turn).toBe(turnId);

    // Close of block 0 precedes the open of block 1: the second block gets
    // the next index within the same turn.
    expect(calls.map((c) => `${c.op}:${c.idx}`)).toEqual(['open:0', 'delta:0', 'close:0', 'open:1', 'delta:1']);
    expect(calls[3]).toEqual({ op: 'open', mid: turnId, idx: 1, kind: 'text' });
  });

  it('a tool call flushes (and closes) the draft before the tool-call-start envelope', () => {
    const { mapper, calls } = sinkHarness();
    const turnId = mapper.startTurn()[0].turn!;

    mapper.mapMessage({ type: 'model-output', textDelta: 'Looking at the file.' });
    const envelopes = mapper.mapMessage({ type: 'tool-call', callId: 'c1', toolName: 'read', args: {} });

    expect(envelopes.map((e) => e.ev.t)).toEqual(['text', 'tool-call-start']);
    expect(envelopes[0].streamKey).toBe(`${turnId}:0`);
    expect(calls.at(-1)).toEqual({ op: 'close', mid: turnId, idx: 0 });
  });

  it('endTurn flushes the pending block with its streamKey, then emits turn-end', () => {
    const { mapper, calls } = sinkHarness();
    const turnId = mapper.startTurn()[0].turn!;

    mapper.mapMessage({ type: 'model-output', textDelta: 'final words' });
    const ended = mapper.endTurn('completed');

    expect(ended.map((e) => e.ev.t)).toEqual(['text', 'turn-end']);
    expect(ended[0].streamKey).toBe(`${turnId}:0`);
    expect(calls.at(-1)).toEqual({ op: 'close', mid: turnId, idx: 0 });
  });

  it('block indexes restart at 0 for each turn while the mid (turn id) changes', () => {
    const { mapper, calls } = sinkHarness();
    const first = mapper.startTurn()[0].turn!;
    mapper.mapMessage({ type: 'model-output', textDelta: 'one' });
    mapper.endTurn('completed');
    const second = mapper.startTurn()[0].turn!;
    mapper.mapMessage({ type: 'model-output', textDelta: 'two' });
    mapper.endTurn('completed');

    expect(first).not.toBe(second);
    expect(calls.filter((c) => c.op === 'open')).toEqual([
      { op: 'open', mid: first, idx: 0, kind: 'text' },
      { op: 'open', mid: second, idx: 0, kind: 'text' },
    ]);
  });

  it('does not draft text outside a turn (pi startup banner), and persists it separately at startTurn', () => {
    const { mapper, calls } = sinkHarness();

    // Banner arrives before any prompt.
    expect(mapper.mapMessage({ type: 'model-output', textDelta: 'pi v0.84 — type /help' })).toEqual([]);
    expect(calls).toEqual([]);

    const started = mapper.startTurn();
    // The banner is flushed as its own turn-less text BEFORE turn-start, so it
    // is neither glued onto the first answer nor attributed to the turn.
    expect(started.map((e) => e.ev.t)).toEqual(['text', 'turn-start']);
    expect(started[0].turn).toBeUndefined();
    expect(started[0].streamKey).toBeUndefined();
    if (started[0].ev.t === 'text') expect(started[0].ev.text).toBe('pi v0.84 — type /help');

    // And the first in-turn answer is drafted from its first delta.
    const turnId = started[1].turn!;
    mapper.mapMessage({ type: 'model-output', textDelta: 'answer' });
    expect(calls).toEqual([
      { op: 'open', mid: turnId, idx: 0, kind: 'text' },
      { op: 'delta', mid: turnId, idx: 0, text: 'answer' },
    ]);
  });

  it('closes the draft even when the persisted text trims to nothing (no envelope, no dangling caret)', () => {
    const { mapper, calls } = sinkHarness();
    const turnId = mapper.startTurn()[0].turn!;

    mapper.mapMessage({ type: 'model-output', textDelta: '\n\n' });
    const ended = mapper.endTurn('completed');

    expect(ended.map((e) => e.ev.t)).toEqual(['turn-end']);
    expect(calls).toEqual([
      { op: 'open', mid: turnId, idx: 0, kind: 'text' },
      { op: 'delta', mid: turnId, idx: 0, text: '\n\n' },
      { op: 'close', mid: turnId, idx: 0 },
    ]);
  });

  it('without a sink the envelopes carry no streamKey (old behaviour, byte for byte)', () => {
    const mapper = new AcpSessionManager();
    mapper.startTurn();
    mapper.mapMessage({ type: 'model-output', textDelta: 'hello' });
    const ended = mapper.endTurn('completed');

    expect(ended[0].ev).toEqual({ t: 'text', text: 'hello' });
    expect(ended[0].streamKey).toBeUndefined();
  });
});

describe('pi subagent cards (B-632 ③)', () => {
  const subagentCall = (callId: string, rawInput: Record<string, unknown>) => ({ type: 'tool-call' as const, toolName: 'other', callId, args: { piTool: 'subagent', acpTitle: 'subagent', rawInput } });

  it('a subagent call opens a card titled by its task, linked from the call row, and closes it when the call ends', () => {
    const manager = new AcpSessionManager();
    manager.startTurn();
    const started = manager.mapMessage(subagentCall('call-1', { agent: 'scout', task: 'Find every caller of foo()' }));
    expect(started.map((e) => e.ev.t)).toEqual(['tool-call-start', 'start']);
    const subagent = started[1].subagent!;
    expect(subagent).toBeTruthy();
    expect((started[0].ev as any).args.sessionSubagent).toBe(subagent);
    expect(started[1].ev).toEqual({ t: 'start', description: 'Find every caller of foo()', subagentType: 'scout' });
    expect(started[1].turn).toBe(started[0].turn);

    const ended = manager.mapMessage({ type: 'tool-result', toolName: 'other', callId: 'call-1', result: { text: 'done' } } as any);
    expect(ended.map((e) => e.ev.t)).toEqual(['tool-call-end', 'stop']);
    expect(ended[1]).toMatchObject({ subagent, ev: { t: 'stop', status: 'completed' } });
  });

  it('a failed call stops the card as failed; parallel / chain calls get a count title', () => {
    const manager = new AcpSessionManager();
    manager.startTurn();
    const parallel = manager.mapMessage(subagentCall('call-2', { tasks: [{ agent: 'a', task: 'x' }, { agent: 'b', task: 'y' }] }));
    expect(parallel[1].ev).toEqual({ t: 'start', description: '2 parallel tasks' });
    const ended = manager.mapMessage({ type: 'tool-result', toolName: 'other', callId: 'call-2', result: { error: 'boom', status: 'failed' } } as any);
    expect(ended[1].ev).toEqual({ t: 'stop', status: 'failed' });
    const chain = manager.mapMessage(subagentCall('call-3', { chain: [{ agent: 'a', task: 'x' }] }));
    expect(chain[1].ev).toEqual({ t: 'start', description: 'chain of 1 step' });
  });

  it('a card still open when the turn ends is stopped before turn-end; other tools get no card', () => {
    const manager = new AcpSessionManager();
    manager.startTurn();
    const plain = manager.mapMessage({ type: 'tool-call', toolName: 'execute', callId: 'call-9', args: { piTool: 'bash' } } as any);
    expect(plain.map((e) => e.ev.t)).toEqual(['tool-call-start']);
    const open = manager.mapMessage(subagentCall('call-4', { agent: 'scout', task: 'long job' }));
    const end = manager.endTurn('cancelled');
    expect(end.map((e) => e.ev.t)).toEqual(['stop', 'turn-end']);
    expect(end[0]).toMatchObject({ subagent: open[1].subagent, ev: { t: 'stop', status: 'stopped' } });
  });
});

describe('AcpSessionManager turn-end.durationMs (B-1033)', () => {
  it('reports non-negative integer monotonic durationMs for completed, failed, and cancelled turns', () => {
    let now = 1000.2;
    const mapper = new AcpSessionManager({ monotonicNow: () => now });

    // Completed turn (includes tool execution / permission waits)
    mapper.startTurn();
    now = 1450.6;
    mapper.mapMessage({ type: 'tool-call', callId: 'c1', toolName: 'bash', args: {} });
    now = 2350.8;
    mapper.mapMessage({ type: 'tool-result', callId: 'c1', toolName: 'bash', result: 'ok' });
    now = 2480.8;
    const completed = mapper.endTurn('completed');
    expect(completed[0].ev).toEqual({ t: 'turn-end', status: 'completed', durationMs: 1481 });

    // Inter-turn idle is NOT counted in the next turn
    now = 100_000.0;

    // Failed turn reports elapsed time with its error
    mapper.startTurn();
    now = 100_320.4;
    const failed = mapper.endTurn('failed', 'upstream timeout');
    expect(failed[0].ev).toEqual({ t: 'turn-end', status: 'failed', error: 'upstream timeout', durationMs: 320 });

    // Cancelled turn reports elapsed time
    now = 200_000.0;
    mapper.startTurn();
    now = 201_234.5;
    const cancelled = mapper.endTurn('cancelled');
    expect(cancelled[0].ev).toEqual({ t: 'turn-end', status: 'cancelled', durationMs: 1235 });
  });

  it('does not reset the timer on duplicate startTurn() and does not duplicate turn-end on repeated endTurn()', () => {
    let now = 500;
    const mapper = new AcpSessionManager({ monotonicNow: () => now });

    expect(mapper.startTurn()).toHaveLength(1);
    now = 1200;
    expect(mapper.startTurn()).toEqual([]); // duplicate startTurn must NOT reset start time
    now = 1800;

    const firstEnd = mapper.endTurn('completed');
    expect(firstEnd).toHaveLength(1);
    expect(firstEnd[0].ev).toEqual({ t: 'turn-end', status: 'completed', durationMs: 1300 });

    // Repeated endTurn emits nothing and clears timing state cleanly
    now = 5000;
    expect(mapper.endTurn('completed')).toEqual([]);
  });

  it('isolates consecutive turns so idle gaps between turns are excluded', () => {
    let now = 10_000;
    const mapper = new AcpSessionManager({ monotonicNow: () => now });

    mapper.startTurn();
    now = 10_750;
    const first = mapper.endTurn('completed');
    expect(first[0].ev).toEqual({ t: 'turn-end', status: 'completed', durationMs: 750 });

    // 60 seconds idle between turns
    now = 70_750;
    mapper.startTurn();
    now = 71_000;
    const second = mapper.endTurn('completed');
    expect(second[0].ev).toEqual({ t: 'turn-end', status: 'completed', durationMs: 250 });
  });

  it('omits durationMs for synthetic / untracked turns and still tracks subsequent normal turns', () => {
    let now = 1000;
    const mapper = new AcpSessionManager({ monotonicNow: () => now });

    mapper.startTurn({ trackDuration: false });
    now = 30_000;
    // Duplicate startTurn while synthetic turn is active must not start tracking
    expect(mapper.startTurn()).toEqual([]);
    now = 61_000;
    const syntheticEnd = mapper.endTurn('completed');
    expect(syntheticEnd).toHaveLength(1);
    expect(syntheticEnd[0].ev).toEqual({ t: 'turn-end', status: 'completed' });
    expect(syntheticEnd[0].ev).not.toHaveProperty('durationMs');

    // Subsequent normal prompt turn still measures accurately
    now = 70_000;
    mapper.startTurn();
    now = 70_420;
    const normalEnd = mapper.endTurn('completed');
    expect(normalEnd[0].ev).toEqual({ t: 'turn-end', status: 'completed', durationMs: 420 });
  });

  it('clamps negative clock deltas to 0 and omits durationMs for non-finite clock readings', () => {
    let now = 5000;
    const backward = new AcpSessionManager({ monotonicNow: () => now });
    backward.startTurn();
    now = 4900;
    expect(backward.endTurn('completed')[0].ev).toEqual({ t: 'turn-end', status: 'completed', durationMs: 0 });

    let nonFiniteNow = Number.NaN;
    const broken = new AcpSessionManager({ monotonicNow: () => nonFiniteNow });
    broken.startTurn();
    nonFiniteNow = 100;
    const end = broken.endTurn('completed');
    expect(end[0].ev).toEqual({ t: 'turn-end', status: 'completed' });
    expect(end[0].ev).not.toHaveProperty('durationMs');
  });

  it('B-1033 wiring: runAcp starts synthetic out-of-turn output with trackDuration: false', () => {
    const source = readFileSync(join(__dirname, 'runAcp.ts'), 'utf8');
    expect(source).toContain('sendEnvelopes(sessionManager.startTurn({ trackDuration: false }));');
  });
});

describe('AcpSessionManager usage_update flush (B-1091)', () => {
  it('persists buffered model output on usage_update while a background tool stays open', () => {
    const events: string[] = [];
    const mapper = new AcpSessionManager({
      stream: {
        openBlock: (mid, idx, kind) => events.push(`open:${mid}:${idx}:${kind}`),
        appendDelta: (mid, idx, text) => events.push(`delta:${mid}:${idx}:${text}`),
        closeBlock: (mid, idx) => events.push(`close:${mid}:${idx}`),
      },
      monotonicNow: () => 1000,
    });

    const [turnStart] = mapper.startTurn();
    const turnId = turnStart.turn!;

    // Background tool starts and remains open across the reply.
    mapper.mapMessage({ type: 'tool-call', callId: 'bg-1', toolName: 'execute', args: { acpTitle: 'rollwatch' } });
    expect(mapper.mapMessage({ type: 'model-output', textDelta: 'Rolling out, ' })).toEqual([]);
    expect(mapper.mapMessage({ type: 'model-output', textDelta: 'watching in background.' })).toEqual([]);

    // `agy`/`dsh` emit `usage_update` at the end of the LLM response step.
    const flushed = mapper.mapMessage({ type: 'event', name: 'usage_update', payload: { used: 1000, size: 1048576 } });
    expect(flushed).toHaveLength(1);
    expect(flushed[0].turn).toBe(turnId);
    expect(flushed[0].streamKey).toBe(`${turnId}:0`);
    expect(flushed[0].ev).toEqual({ t: 'text', text: 'Rolling out, watching in background.' });
    expect(events).toEqual([
      `open:${turnId}:0:text`,
      `delta:${turnId}:0:Rolling out, `,
      `delta:${turnId}:0:watching in background.`,
      `close:${turnId}:0`,
    ]);

    // No-op when another usage_update arrives with no buffered text.
    expect(mapper.mapMessage({ type: 'event', name: 'usage_update', payload: { used: 1000, size: 1048576 } })).toEqual([]);

    // Later cancelling the background tool ends the turn without duplicating the reply.
    const ended = mapper.endTurn('cancelled');
    expect(ended).toHaveLength(1);
    expect(ended[0].ev).toEqual({ t: 'turn-end', status: 'cancelled', durationMs: 0 });
  });

  it('allocates a fresh streamKey for a second reply after background wakeup in the same turn', () => {
    const mapper = new AcpSessionManager({
      stream: { openBlock: () => {}, appendDelta: () => {}, closeBlock: () => {} },
    });
    const [turnStart] = mapper.startTurn();
    const turnId = turnStart.turn!;

    mapper.mapMessage({ type: 'model-output', textDelta: 'First reply' });
    const first = mapper.mapMessage({ type: 'event', name: 'usage_update', payload: { used: 100, size: 1000 } });
    expect(first[0].streamKey).toBe(`${turnId}:0`);

    mapper.mapMessage({ type: 'model-output', textDelta: 'Follow-up after wakeup' });
    const second = mapper.mapMessage({ type: 'event', name: 'usage_update', payload: { used: 200, size: 1000 } });
    expect(second[0].streamKey).toBe(`${turnId}:1`);
    expect(second[0].ev).toEqual({ t: 'text', text: 'Follow-up after wakeup' });
  });

  it('flushes buffered streaming thinking on usage_update', () => {
    const mapper = new AcpSessionManager();
    mapper.startTurn();
    expect(mapper.mapMessage({ type: 'event', name: 'thinking', payload: { text: 'Planning next step', streaming: true } })).toEqual([]);
    const flushed = mapper.mapMessage({ type: 'event', name: 'usage_update', payload: { used: 50, size: 1000 } });
    expect(flushed).toHaveLength(1);
    expect(flushed[0].ev).toEqual({ t: 'text', text: 'Planning next step', thinking: true });
  });

  it('wiring: runAcp forwards usage_update to sessionManager.mapMessage without early return', () => {
    const source = readFileSync(join(__dirname, 'runAcp.ts'), 'utf8');
    const agyUsageIdx = source.indexOf("if (msg.type === 'event' && msg.name === 'usage_update' && opts.agentName === 'agy')");
    const mapIdx = source.indexOf('sendEnvelopes(sessionManager.mapMessage(msg));');
    expect(agyUsageIdx).toBeGreaterThan(-1);
    expect(mapIdx).toBeGreaterThan(agyUsageIdx);
    const agyUsageBlock = source.slice(agyUsageIdx, source.indexOf('\n    }', agyUsageIdx) + 6);
    expect(agyUsageBlock).not.toContain('return');
  });
});
