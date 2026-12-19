import { parseSpecialCommand } from '@/parsers/specialCommands';

/** Plain text of a queued prompt: the string itself, or its first text block. */
export function promptText(prompt: string | readonly { type?: string; text?: unknown }[]): string {
    if (typeof prompt === 'string') return prompt;
    const block = prompt.find((b) => b.type === 'text');
    return typeof block?.text === 'string' ? block.text : '';
}

/**
 * Whether an isolated prompt (`/compact`, `/clear`, …) requires relaunching
 * into a fresh SDK Query.
 *
 * `/compact` must run IN PLACE on the live Query: closing stdin to relaunch
 * waits for the Claude Code child process to exit, and a child with a running
 * background task (`run_in_background` Bash, Monitor, async subagent) does not
 * exit on stdin EOF — deadlocking `/compact` and every later queued message.
 *
 * `/clear` resets the conversation and still requires a fresh launch.
 */
export function isolateRequiresRelaunch(prompt: string | readonly { type?: string; text?: unknown }[]): boolean {
    return parseSpecialCommand(promptText(prompt)).type !== 'compact';
}

/**
 * Combine `LaunchModeGate.requiresRelaunch` with the `/compact` in-place rule:
 * a live Query can always run `/compact` without relaunching (even if a setting
 * like effort changed since the previous turn), avoiding a background-task
 * relaunch deadlock.
 */
export function shouldRelaunchForMessage(
    gateRequiresRelaunch: boolean,
    prompt: string | readonly { type?: string; text?: unknown }[],
): boolean {
    if (!isolateRequiresRelaunch(prompt)) return false;
    return gateRequiresRelaunch;
}

/**
 * Notice emitted when a genuine relaunch (`/clear` or a non-hot-swappable mode
 * change) has to wait on running background tasks before the old child exits.
 */
export function backgroundRelaunchNotice(runningBackgroundTasks: number): string | null {
    if (runningBackgroundTasks <= 0) return null;
    return runningBackgroundTasks === 1
        ? 'Waiting for 1 running background task to finish before restarting the session.'
        : `Waiting for ${runningBackgroundTasks} running background tasks to finish before restarting the session.`;
}
