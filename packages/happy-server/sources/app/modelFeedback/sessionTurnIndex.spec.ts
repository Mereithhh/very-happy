import { describe, expect, it } from 'vitest';
import { extractSessionTurns, type TurnLogEntry } from './sessionTurnIndex';

const T0 = Date.UTC(2026, 10, 30, 2, 0, 0);
const env = (turn: string | undefined, ev: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    ({ role: 'session', content: { id: `e-${Math.random()}`, time: T0 + 1000, role: 'agent', ...(turn ? { turn } : {}), ev, ...extra }, meta: { sentFrom: 'cli' } });

function log(...bodies: unknown[]): TurnLogEntry[] {
    return bodies.map((body, i) => ({ seq: i + 1, createdAt: T0 + i * 1000, body }));
}

describe('extractSessionTurns (C-143 R4)', () => {
    it('maps every turn to its request ids in turn-end order, with start/end seqs and times', () => {
        const turns = extractSessionTurns(log(
            { role: 'user', content: { type: 'text', text: 'secret prompt' } },
            { ...env('t1', { t: 'turn-start' }), content: { ...env('t1', { t: 'turn-start' }).content, time: T0 } },
            env('t1', { t: 'text', text: 'secret answer' }),
            env('t1', { t: 'turn-end', status: 'completed', modelRequestIds: ['r1', 'r2', 'r1'], durationMs: 900, costUsd: 0.01, numTurns: 2, usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 3, junk: 'x' } }),
            { role: 'user', content: { type: 'text', text: 'second' } },
            env('t2', { t: 'turn-start' }),
            env('t2', { t: 'turn-end', status: 'cancelled', error: 'stack trace with secrets' }),
        ));
        expect(turns).toEqual([
            {
                turnId: 't1', startSeq: 2, endSeq: 4, status: 'completed', requestIds: ['r1', 'r2'],
                startedAt: new Date(T0).toISOString(), endedAt: new Date(T0 + 1000).toISOString(),
                durationMs: 900, costUsd: 0.01, numTurns: 2, usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 3 },
            },
            { turnId: 't2', startSeq: 6, endSeq: 7, status: 'cancelled', requestIds: [], startedAt: new Date(T0 + 1000).toISOString(), endedAt: new Date(T0 + 1000).toISOString() },
        ]);
        // No message text or error detail ever leaves the extractor.
        const json = JSON.stringify(turns);
        expect(json).not.toContain('secret');
    });

    it('accepts the wrapped envelope shape and falls back to the server time when the envelope has none', () => {
        const turns = extractSessionTurns(log(
            { role: 'session', content: { type: 'session', data: { id: 'a', role: 'agent', turn: 't1', ev: { t: 'turn-end', status: 'completed', modelRequestIds: ['r9'] } } } },
        ));
        expect(turns).toEqual([{ turnId: 't1', startSeq: null, endSeq: 1, status: 'completed', requestIds: ['r9'], startedAt: null, endedAt: new Date(T0).toISOString() }]);
    });

    it('ignores sub-agent envelopes, user-role envelopes, undecryptable rows and turns that never ended', () => {
        const turns = extractSessionTurns(log(
            null,
            env('t1', { t: 'turn-start' }),
            env('t1', { t: 'turn-end', status: 'completed', modelRequestIds: ['sub'] }, { subagent: 'ckabcdefghijklmnopqrstuv' }),
            { role: 'session', content: { id: 'u', time: T0, role: 'user', turn: 't1', ev: { t: 'turn-end', status: 'completed' } } },
            env(undefined, { t: 'turn-end', status: 'completed' }),
            env('t2', { t: 'turn-start' }),
            'garbage',
        ));
        expect(turns).toEqual([]);
    });

    it('a turn closed twice keeps one entry: the later end wins, request ids are merged', () => {
        const turns = extractSessionTurns(log(
            env('t1', { t: 'turn-end', status: 'cancelled', modelRequestIds: ['r1'], durationMs: 5 }),
            env('t1', { t: 'turn-end', status: 'completed', modelRequestIds: ['r1', 'r2'] }),
        ));
        expect(turns).toHaveLength(1);
        expect(turns[0]).toMatchObject({ status: 'completed', endSeq: 2, requestIds: ['r1', 'r2'], durationMs: 5 });
    });

    it('stops at maxTurns', () => {
        const bodies = ['a', 'b', 'c'].map(t => env(t, { t: 'turn-end', status: 'completed' }));
        expect(extractSessionTurns(log(...bodies), 2).map(t => t.turnId)).toEqual(['a', 'b']);
    });
});
