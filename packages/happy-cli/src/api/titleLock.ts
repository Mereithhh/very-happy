/**
 * B-1022: a title the user set by hand (Web rename stamps
 * `metadata.summary.source === 'user'`) is never overwritten by an agent /
 * LLM auto-title. Clearing the title on Web deletes the summary, which lifts
 * the lock. See specs/2026-12-manual-title-lock.md.
 *
 * Session metadata is encrypted client-side, so the server cannot enforce
 * this; the CLI's single title funnel (ApiSessionClient.applyAgentTitle) does.
 */
import type { Metadata } from './types';

/** The hand-set title that blocks agent titles, or null when agent titles may apply. */
export function userLockedTitle(metadata: Pick<Metadata, 'summary'> | null | undefined): string | null {
    const summary = metadata?.summary;
    if (!summary || summary.source !== 'user' || typeof summary.text !== 'string') return null;
    return summary.text;
}

/** Whether an agent / auto-title may replace the current title. */
export function shouldApplyAgentTitle(metadata: Pick<Metadata, 'summary'> | null | undefined): boolean {
    return userLockedTitle(metadata) === null;
}

/** What the `change_title` tool tells the model when the title is locked, so it stops retrying. */
export function titleLockedToolText(lockedTitle: string): string {
    return `Title not changed: the user set this title by hand ("${lockedTitle}"); keep it and do not call change_title again in this session unless the user asks.`;
}
