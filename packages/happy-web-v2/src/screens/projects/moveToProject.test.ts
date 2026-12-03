import { describe, expect, it } from 'vitest';
import { planMove, shiftRange, tagQuickPicks } from './moveToProject';

const m = (projectId: string, sessionId: string, via = 'explicit') => ({ projectId, sessionId, via, machineId: null, createdAt: 1 });

describe('planMove', () => {
  it('moves only sessions not already in the target (one batch call)', () => {
    expect(planMove(['a', 'b', 'c', 'a'], 'p', [m('p', 'a'), m('q', 'b')])).toEqual({ add: { projectId: 'p', sessionIds: ['b', 'c'] }, remove: [] });
    expect(planMove(['a'], 'p', [m('p', 'a')])).toEqual({ add: null, remove: [] });
  });
  it('无项目 removes explicit memberships only (team members leave by detaching the team)', () => {
    expect(planMove(['a', 'b', 'c'], null, [m('p', 'a'), m('q', 'b', 'team')])).toEqual({ add: null, remove: [{ projectId: 'p', sessionId: 'a' }] });
  });
});

describe('tagQuickPicks (B-1021)', () => {
  it('offers tags two or more candidates share, most common first', () => {
    const picks = tagQuickPicks([
      { sessionId: 'a', tags: ['ale-batch02', 'p0'] },
      { sessionId: 'b', tags: ['ale-batch02'] },
      { sessionId: 'c', tags: ['ale-batch02', 'ale-review'] },
      { sessionId: 'd', tags: ['ale-review'] },
      { sessionId: 'e' },
      { sessionId: 'f', tags: ['p0', 'p0'] },
    ]);
    expect(picks).toEqual([
      { tag: 'ale-batch02', sessionIds: ['a', 'b', 'c'] },
      { tag: 'ale-review', sessionIds: ['c', 'd'] },
      { tag: 'p0', sessionIds: ['a', 'f'] },
    ]);
  });
  it('caps the number of picks', () => {
    const many = ['t1', 't2', 't3'].flatMap((tag) => [{ sessionId: `${tag}a`, tags: [tag] }, { sessionId: `${tag}b`, tags: [tag] }]);
    expect(tagQuickPicks(many, 2).map((p) => p.tag)).toEqual(['t1', 't2']);
  });
});

describe('B-1027 shiftRange', () => {
  it('the run between anchor and target, either direction; no anchor → just the target', () => {
    const ids = ['a', 'b', 'c', 'd'];
    expect(shiftRange(ids, 'b', 'd')).toEqual(['b', 'c', 'd']);
    expect(shiftRange(ids, 'd', 'a')).toEqual(['a', 'b', 'c', 'd']);
    expect(shiftRange(ids, null, 'c')).toEqual(['c']);
    expect(shiftRange(ids, 'x', 'c')).toEqual(['c']);
  });
});
