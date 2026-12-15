/**
 * B-580 — collapsible sidebar groups: device-local persisted collapse state,
 * the collapsed-header status summary, and "reveal the current row" planning.
 * Pure helpers + one tiny external store (useSyncExternalStore), so every
 * Sidebar instance agrees and the rules are unit-tested in
 * sidebarCollapsedGroups.test.ts.
 *
 * Idea after Orca `worktree-list/listing/use-collapsed-groups.ts` and
 * `navigation/worktree-reveal-group-keys.ts` (MIT); rewritten for our rows.
 * Spec: specs/2026-10-settings-search-and-sidebar-groups.md.
 */
import { useSyncExternalStore } from 'react';
import { agentStatusSignal, type AgentExecution } from '@/sync/agentStatus';

// A board item can still require a response after the agent stops working.
export function groupRowStatus(execution: AgentExecution, attention: boolean, unread: boolean) {
  return attention ? 'input' as const : agentStatusSignal(execution, unread);
}

export const COLLAPSED_GROUPS_STORAGE_KEY = 'vh:sidebar-collapsed-groups:v1';
/** Workspace keys churn over months; keep only the most recent choices. */
export const COLLAPSED_GROUPS_LIMIT = 200;

/** Explicit user choices only: id → collapsed. Absent = the group's default. */
export type CollapsedGroups = Record<string, boolean>;

/** 已完成（今日） starts collapsed (pre-B-580 behaviour), and so do org Bot
 *  execution sessions (`org-bot-sessions`), a team's 「已归档 N 个」 fold
 *  (B-674, `team-archived:<id>`), and its Teams-page 「已结束」 lane
 *  (B-753, `team-finished:<id>`); everything else open. */
export function defaultCollapsed(groupId: string): boolean {
  return groupId === 'completed' || groupId === 'org-bot-sessions' || groupId.startsWith('team-archived:') || groupId.startsWith('team-finished:');
}

/** `fallback` overrides `defaultCollapsed` for groups whose default depends on live data (B-762: tree projects / teams). */
export function isGroupCollapsed(state: CollapsedGroups, groupId: string, fallback?: boolean): boolean {
  return Object.prototype.hasOwnProperty.call(state, groupId) ? state[groupId] === true : fallback ?? defaultCollapsed(groupId);
}

/** Set one group's state; re-inserted last so trimming drops the oldest choices. */
export function withGroupCollapsed(state: CollapsedGroups, groupId: string, collapsed: boolean): CollapsedGroups {
  if (isGroupCollapsed(state, groupId) === collapsed && Object.prototype.hasOwnProperty.call(state, groupId)) return state;
  const next: CollapsedGroups = {};
  for (const [k, v] of Object.entries(state)) if (k !== groupId) next[k] = v;
  next[groupId] = collapsed;
  const keys = Object.keys(next);
  if (keys.length <= COLLAPSED_GROUPS_LIMIT) return next;
  const trimmed: CollapsedGroups = {};
  for (const k of keys.slice(keys.length - COLLAPSED_GROUPS_LIMIT)) trimmed[k] = next[k];
  return trimmed;
}

export function parseCollapsedGroups(raw: string | null): CollapsedGroups {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: CollapsedGroups = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) if (typeof v === 'boolean') out[k] = v;
    return out;
  } catch {
    return {};
  }
}

// ── store (localStorage best-effort; private mode / quota → in-memory) ──

let memory: CollapsedGroups | null = null;
const listeners = new Set<() => void>();

function load(): CollapsedGroups {
  if (memory) return memory;
  let raw: string | null = null;
  try {
    raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(COLLAPSED_GROUPS_STORAGE_KEY);
  } catch {
    raw = null;
  }
  memory = parseCollapsedGroups(raw);
  return memory;
}

export function getCollapsedGroups(): CollapsedGroups {
  return load();
}

export function setGroupCollapsed(groupId: string, collapsed: boolean): void {
  const cur = load();
  const next = withGroupCollapsed(cur, groupId, collapsed);
  if (next === cur) return;
  memory = next;
  try {
    localStorage.setItem(COLLAPSED_GROUPS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* keep the in-memory state */
  }
  for (const l of listeners) l();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useCollapsedGroups(): CollapsedGroups {
  return useSyncExternalStore(subscribe, getCollapsedGroups, getCollapsedGroups);
}

/** test-only: forget the cached state */
export function resetCollapsedGroupsForTest(): void {
  memory = null;
}

/**
 * The flat VISIBLE sequence of a grouped list: folded groups contribute no
 * rows, so they take no ⌘1-9 number and no move-up/down slot — the sidebar's
 * displayRows must equal what is rendered.
 */
export function flattenOpenGroups<G extends { rows: readonly R[] }, R>(
  groups: readonly G[],
  idOf: (group: G) => string,
  state: CollapsedGroups,
): R[] {
  return groups.flatMap((g) => (isGroupCollapsed(state, idOf(g)) ? [] : [...g.rows]));
}

// ── collapsed-header summary ("折叠不隐藏关键状态") ──

export interface GroupStatusSummary {
  /** 等待操作 (permission / question / needs input) */
  input: number;
  /** 运行中 (incl. background tasks) */
  running: number;
  /** 未读 */
  unread: number;
}

/** `status` per row is the sidebar slot's signal (agentStatusSignal). */
export function summarizeGroup(statuses: Iterable<AgentExecution | 'unread' | null>): GroupStatusSummary {
  const out: GroupStatusSummary = { input: 0, running: 0, unread: 0 };
  for (const s of statuses) {
    if (s === 'input') out.input++;
    else if (s === 'running' || s === 'background') out.running++;
    else if (s === 'unread') out.unread++;
  }
  return out;
}

// ── reveal the current row ──

export interface RevealSection<K = string> {
  id: string;
  collapsible: boolean;
  /** every row of the group, including the ones hidden by collapse */
  keys: readonly K[];
}

/** The group holding the current row, and whether it must be expanded first. */
export function findRevealTarget<K>(
  sections: readonly RevealSection<K>[],
  isCurrent: (key: K) => boolean,
  collapsed: (groupId: string) => boolean,
): { sectionId: string; key: K; expand: boolean } | null {
  for (const sec of sections) {
    const key = sec.keys.find(isCurrent);
    if (key !== undefined) return { sectionId: sec.id, key, expand: sec.collapsible && collapsed(sec.id) };
  }
  return null;
}

/**
 * B-887: the route moved — temporary (reveal) opens end with it, EXCEPT a group
 * that holds the new current row. Clicking a sibling inside a group that only a
 * reveal holds open used to fold it for one commit (every row of the group left
 * the DOM) and the reveal pass re-opened it right after: the clicked row
 * vanished and came back, remounted. Returns `expanded` itself when nothing changes.
 */
export function revealExpandedAfterRoute<K>(
  expanded: ReadonlySet<string>,
  sections: readonly RevealSection<K>[],
  isCurrent: (key: K) => boolean,
): ReadonlySet<string> {
  if (expanded.size === 0) return expanded;
  const keep = sections.filter((sec) => expanded.has(sec.id) && sec.keys.some(isCurrent)).map((sec) => sec.id);
  return keep.length === expanded.size ? expanded : new Set(keep);
}

/**
 * Nearest-edge scroll for the sidebar's OWN list (never scrollIntoView, which
 * also scrolls ancestors). Returns the new scrollTop, or null when the row is
 * already fully visible. Rects are viewport coordinates.
 */
export function nearestScrollTop(input: {
  containerTop: number;
  containerHeight: number;
  scrollTop: number;
  rowTop: number;
  rowHeight: number;
  margin?: number;
}): number | null {
  const margin = input.margin ?? 8;
  const top = input.rowTop - input.containerTop;
  const bottom = top + input.rowHeight;
  if (top >= 0 && bottom <= input.containerHeight) return null;
  if (top < 0 || input.rowHeight + margin * 2 > input.containerHeight) return Math.max(0, Math.round(input.scrollTop + top - margin));
  return Math.max(0, Math.round(input.scrollTop + bottom - input.containerHeight + margin));
}

/**
 * B-935: the band of the sidebar scroller where list rows are actually seen.
 * The nav rows and the list share one scroller and the view bar
 * (列表/状态/归档) sticks to its top, so a row tucked under the stuck bar is
 * NOT visible. List rows always sit below the bar, so the band starts at the
 * bar's bottom (stuck or not) and never above the scroller top. Feed the
 * result to nearestScrollTop as the container.
 */
export function listScrollBand(input: { scrollerTop: number; scrollerHeight: number; stickyBottom: number | null }): { top: number; height: number } {
  const bottom = input.scrollerTop + input.scrollerHeight;
  const top = Math.min(bottom, Math.max(input.scrollerTop, input.stickyBottom ?? input.scrollerTop));
  return { top, height: bottom - top };
}

// ── temporary reveal expansion + reveal decision (review fixes) ──

/**
 * Groups opened by "reveal the current row" are a TEMPORARY in-memory
 * override layered over the persisted choices — never written to
 * localStorage, cleared on the next route change. Only a click on the group
 * head persists (setGroupCollapsed). Otherwise one deep link would silently
 * and permanently undo 已完成's default fold or the user's own fold.
 */
export function withTemporaryExpanded(state: CollapsedGroups, expanded: ReadonlySet<string>): CollapsedGroups {
  if (expanded.size === 0) return state;
  const next: CollapsedGroups = { ...state };
  for (const id of expanded) next[id] = false;
  return next;
}

export type RevealStep = 'idle' | 'wait' | 'switch-to-list' | 'expand' | 'scroll' | 'done';

/**
 * One armed reveal pass. Not found → wait ONLY while session data is still
 * loading; once loaded, a missing row ends the pass ('done') so a later
 * status change (no route change) can never pop open a group the user folded.
 * A manual "locate" retries once in the list view ('switch-to-list'); the
 * caller clears the manual flag at the switch, so a second miss is 'done'.
 */
export function planReveal(input: {
  armed: boolean;
  dataReady: boolean;
  found: boolean;
  expand: boolean;
  manual: boolean;
  inListView: boolean;
}): RevealStep {
  if (!input.armed) return 'idle';
  if (!input.found) {
    if (!input.dataReady) return 'wait';
    return input.manual && !input.inListView ? 'switch-to-list' : 'done';
  }
  return input.expand ? 'expand' : 'scroll';
}
