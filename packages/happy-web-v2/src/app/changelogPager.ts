/**
 * B-715 — stacked release notes are read page by page (specs/2026-10-whats-new.md
 * §B-715). Pure: storage, React and the router live in changelogReadStore.ts
 * and ChangelogNotice.tsx.
 *
 * Read state = the B-315 receipt (`vh.changelog.seen`, a watermark: that
 * release and everything older is read) + a small set of ids read one by one
 * above the watermark (`vh.changelog.read`). Finishing a page adds its ids to
 * the set; the watermark then advances over every contiguous read release, so
 * the set stays tiny and old clients that only know the receipt keep working.
 */
import { CHANGELOG_RELEASES, changelogCliTarget, isChangelogReleaseVisible, normalizeChangelogSeen, unseenChangelogReleases, visibleChangelogReleases, type ChangelogRelease } from './changelogRelease';

export const CHANGELOG_READ_KEY = 'vh.changelog.read';

export interface ChangelogReadState {
  seen: string | null;
  read: readonly string[];
}

/** One page of the notice: a major release alone, or every minor release folded together. */
export type ChangelogPage =
  | { kind: 'major'; key: string; release: ChangelogRelease }
  | { kind: 'minor'; key: string; releases: readonly ChangelogRelease[] };

/** Tolerant parse of the read-set value; anything malformed reads as empty. */
export function parseChangelogRead(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * Unread releases, newest first: the receipt diff (B-320) minus the ones read
 * one by one, minus those whose feature this account does not have (B-974g).
 */
export function pendingChangelogReleases(
  state: ChangelogReadState,
  releases: readonly ChangelogRelease[] = CHANGELOG_RELEASES,
  features: readonly string[] = [],
): ChangelogRelease[] {
  const read = new Set(state.read);
  const seenId = normalizeChangelogSeen(state.seen);
  // The receipt may name a hidden release, so it is looked up in the full list.
  const unseen = releases.some((release) => release.id === seenId)
    ? visibleChangelogReleases(features, unseenChangelogReleases(state.seen, releases))
    : visibleChangelogReleases(features, releases).slice(0, 1);
  // A visible replacement covers the earlier note even before the reader acknowledges it.
  for (const release of unseen) {
    if (release.supersedes) read.add(release.supersedes);
  }
  return unseen.filter((release) => !read.has(release.id));
}

/**
 * B-974g: the CLI the notice recommends. A hidden entry's CLI shipped all the
 * same, so it counts here; only its text stays out.
 */
export function pendingChangelogCliTarget(
  state: ChangelogReadState,
  releases: readonly ChangelogRelease[] = CHANGELOG_RELEASES,
): ChangelogRelease | null {
  const read = new Set(state.read);
  return changelogCliTarget(unseenChangelogReleases(state.seen, releases).filter((release) => !read.has(release.id)));
}

/**
 * Pages oldest → newest: each major release gets its own page; minor ones are
 * folded into one 「其他改进」 page at the end, so a small fix never costs a
 * click of its own but still is not skipped.
 */
export function changelogPages(pending: readonly ChangelogRelease[]): ChangelogPage[] {
  const oldestFirst = [...pending].reverse();
  const pages: ChangelogPage[] = oldestFirst
    .filter((release) => release.major)
    .map((release) => ({ kind: 'major', key: release.id, release }));
  const minor = pending.filter((release) => !release.major);
  if (minor.length > 0) pages.push({ kind: 'minor', key: `minor:${minor.map((r) => r.id).join(',')}`, releases: minor });
  return pages;
}

export function pageReleaseIds(page: ChangelogPage): string[] {
  return page.kind === 'major' ? [page.release.id] : page.releases.map((release) => release.id);
}

/** Major releases still unread. */
export function unreadMajorCount(pending: readonly ChangelogRelease[]): number {
  return pending.filter((release) => release.major).length;
}

/**
 * What the sidebar entry shows (B-842): every unread release has a way in, not
 * only the major ones — a minor release whose pager was held back (deep link,
 * the person already typing) used to be visible nowhere until the next
 * ordinary load. A major release keeps the filled 「大更新」 row and counts the
 * majors; minor-only shows a quiet 「更新说明」 row counting all of them.
 */
export type ChangelogEntry = { kind: 'major'; count: number } | { kind: 'minor'; count: number };

export function changelogEntry(pending: readonly ChangelogRelease[]): ChangelogEntry | null {
  const major = unreadMajorCount(pending);
  if (major > 0) return { kind: 'major', count: major };
  return pending.length > 0 ? { kind: 'minor', count: pending.length } : null;
}

/**
 * B-842: on load the pager opens by itself only on an ordinary entry (B-697:
 * not a deep link) where the person has not started typing / tapping yet
 * (B-823). Held back, it leaves a non-blocking hint for this visit instead
 * (a toast 「有 N 条更新说明 · 查看」) — the sidebar entry stays after it.
 */
export type ChangelogAutoAction = 'open' | 'hint' | 'none';

export function changelogAutoAction(opts: { pending: number; deepLink: boolean; interacted: boolean }): ChangelogAutoAction {
  if (opts.pending === 0) return 'none';
  return opts.deepLink || opts.interacted ? 'hint' : 'open';
}

/**
 * Record `ids` as read. The watermark advances over every release directly
 * above it that is now read; ids it passes leave the set. With no receipt (a
 * fresh browser only ever sees the head, B-320) the watermark starts just
 * below the head. A release hidden from this account (B-974g) is never passed
 * over: the watermark stays below it and what was read above it stays in the set.
 */
export function markChangelogRead(
  state: ChangelogReadState,
  ids: readonly string[],
  releases: readonly ChangelogRelease[] = CHANGELOG_RELEASES,
  features: readonly string[] = [],
): ChangelogReadState {
  if (releases.length === 0) return state;
  const read = new Set([...state.read, ...ids]);
  const seenId = normalizeChangelogSeen(state.seen);
  // Advance past the covered note too, without swallowing unrelated unread releases.
  for (const release of releases) {
    if (release.supersedes && read.has(release.id)) read.add(release.supersedes);
  }
  const seenIndex = seenId === null ? -1 : releases.findIndex((release) => release.id === seenId);
  // Index of the newest release counted as read; `releases.length` = nothing read.
  let floor = seenIndex;
  if (seenIndex === -1) {
    const hidden = releases.map((release) => !isChangelogReleaseVisible(release, features));
    const head = hidden.indexOf(false);
    // Nothing the person could see was read yet: no receipt to write.
    if (head === -1 || !read.has(releases[head].id)) return { seen: state.seen, read: [] };
    floor = Math.max(head, hidden.lastIndexOf(true)) + 1;
    // History below the head is never shown to a fresh browser; hidden entries stay unread.
    releases.slice(head, floor).forEach((release, i) => { if (!hidden[head + i]) read.add(release.id); });
  }
  while (floor > 0 && read.has(releases[floor - 1].id)) floor -= 1;
  const valid = new Set(releases.slice(0, floor).map((release) => release.id));
  const nextRead = [...read].filter((id) => valid.has(id));
  const advanced = seenIndex === -1 ? floor < releases.length : floor < seenIndex;
  return {
    seen: advanced ? releases[floor].id : state.seen,
    read: nextRead,
  };
}
