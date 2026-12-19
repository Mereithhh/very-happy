import { parseSpecialCommand } from '@/parsers/specialCommands';

/** Plain text of a queued prompt: the string itself, or its first text block. */
export function promptText(prompt: string | readonly { type?: string; text?: unknown }[]): string {
    if (typeof prompt === 'string') return prompt;
    const block = prompt.find((b) => b.type === 'text');
    return typeof block?.text === 'string' ? block.text : '';
}

/**
 * C-692 — whether a message queued as isolated (never batched with its
 * neighbours) has to run on a fresh SDK Query.
 *
 * `/compact` must NOT relaunch: Claude Code runs the slash command inside the
 * live Query (sets `compacting`, compacts, emits `compact_boundary`, keeps
 * background tasks alive — verified on Claude Code 2.1.335 / SDK 0.3.346).
 * Relaunching it parks the command and closes stdin, then waits for the child
 * to exit; a child with a running background task (`run_in_background` Bash,
 * Monitor, async subagent) never exits, so `/compact` never runs and every
 * later message stays queued behind it.
 *
 * `/clear` still starts a new conversation and keeps the relaunch path.
 */
export function isolateRequiresRelaunch(prompt: string | readonly { type?: string; text?: unknown }[]): boolean {
    return parseSpecialCommand(promptText(prompt)).type !== 'compact';
}
