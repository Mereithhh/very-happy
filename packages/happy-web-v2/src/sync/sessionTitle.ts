import type { Metadata } from './storageTypes';

export type TitleTagsChanges = {
    title?: string;
    tags?: string[];
    /** B-1022: false = a title set on the user's behalf but not typed by them
     *  (history import) — written without the `source: 'user'` lock. */
    lockTitle?: boolean;
};

/**
 * Pure metadata transform behind sessionUpdateTitleTags.
 * B-1022: a non-empty manual title is stamped `source: 'user'`, which the CLI
 * reads as "never overwrite with an agent / auto title"; an empty title
 * deletes the summary, which also lifts that lock. A tags-only edit keeps the
 * summary (and its lock) as-is.
 */
export function applyTitleTagsChanges(base: Metadata, changes: TitleTagsChanges, now: number = Date.now()): Metadata {
    const next: Metadata = { ...base };
    if (changes.title !== undefined) {
        const trimmed = changes.title.trim();
        if (trimmed.length === 0) {
            delete next.summary;
        } else {
            next.summary = changes.lockTitle === false
                ? { text: trimmed, updatedAt: now }
                : { text: trimmed, updatedAt: now, source: 'user' };
        }
    }
    if (changes.tags !== undefined) {
        if (changes.tags.length === 0) {
            delete next.tags;
        } else {
            next.tags = changes.tags;
        }
    }
    return next;
}
