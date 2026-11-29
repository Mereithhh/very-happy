import { describe, expect, it } from 'vitest';
import { placeMainAgentAsk } from './mainAgentPalette';

describe('placeMainAgentAsk (B-991 P3-2: the phone search page)', () => {
    it('keyboard: the ask row trails the matches', () => {
        expect(placeMainAgentAsk(['a', 'b', 'c'], ['ask'], false)).toEqual(['a', 'b', 'c', 'ask']);
    });
    it('touch: second row — the best match keeps the first row', () => {
        expect(placeMainAgentAsk(['a', 'b', 'c'], ['ask'], true)).toEqual(['a', 'ask', 'b', 'c']);
    });
    it('touch with no matches: the ask row is first; no query: nothing added', () => {
        expect(placeMainAgentAsk([], ['ask'], true)).toEqual(['ask']);
        expect(placeMainAgentAsk(['a'], [], true)).toEqual(['a']);
    });
});
