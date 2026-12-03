import type { ProjectMemberView } from '@slopus/happy-wire';

/**
 * B-649: what 「移到项目…」 has to do. Joining a project is a server-side move
 * (a session belongs to at most one project), so only 无项目 needs explicit
 * removals — and only for explicit memberships (a team-derived member leaves
 * when its team is detached, not here).
 */
export function planMove(sessionIds: string[], target: string | null, members: ProjectMemberView[]): {
  add: { projectId: string; sessionIds: string[] } | null;
  remove: { projectId: string; sessionId: string }[];
} {
  const unique = [...new Set(sessionIds)];
  if (target) {
    const moving = unique.filter((id) => members.find((m) => m.sessionId === id)?.projectId !== target);
    return { add: moving.length ? { projectId: target, sessionIds: moving } : null, remove: [] };
  }
  const remove = unique.flatMap((id) => {
    const m = members.find((x) => x.sessionId === id);
    return m && m.via !== 'team' ? [{ projectId: m.projectId, sessionId: id }] : [];
  });
  return { add: null, remove };
}

/**
 * B-1021 (C-224): quick picks for a long 「移到项目…」 list — sub-agents a session
 * dispatched carry its origin tag (`very-happy spawn --spawned-by ale-batch02`),
 * so 「选中 #tag」 picks the whole batch in one click. Only tags at least two
 * candidates share; the most common first; at most `max`.
 */
export function tagQuickPicks(candidates: readonly { sessionId: string; tags?: readonly string[] }[], max = 4): { tag: string; sessionIds: string[] }[] {
  const byTag = new Map<string, string[]>();
  for (const c of candidates) {
    for (const tag of new Set(c.tags ?? [])) {
      const ids = byTag.get(tag) ?? [];
      ids.push(c.sessionId);
      byTag.set(tag, ids);
    }
  }
  return [...byTag.entries()]
    .filter(([, ids]) => ids.length >= 2)
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
    .slice(0, max)
    .map(([tag, sessionIds]) => ({ tag, sessionIds }));
}

/**
 * B-1027 (C-224 「全选能否像桌面一样按 Shift」): the ids from `anchorId` to `targetId`, both included, in
 * list order — Shift+click in the 「移到项目…」 list applies the clicked box's new state to the whole run.
 * Without a usable anchor it is just the target.
 */
export function shiftRange(ids: readonly string[], anchorId: string | null, targetId: string): string[] {
  const to = ids.indexOf(targetId);
  if (to < 0) return [targetId];
  const from = anchorId ? ids.indexOf(anchorId) : -1;
  if (from < 0) return [targetId];
  return ids.slice(Math.min(from, to), Math.max(from, to) + 1);
}
