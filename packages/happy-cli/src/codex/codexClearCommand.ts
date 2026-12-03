import type { PendingAttachment } from '@/utils/MessageQueue2';
import { compactCommandText, parseSpecialCommand } from '@/parsers/specialCommands';
import { codexGoalCommandText, parseCodexGoalCommand } from '@slopus/happy-wire';

type CodexUserTextQueue<T> = {
    push: (message: string, mode: T, attachments?: PendingAttachment[], sourceId?: string) => void;
    pushNonUser: (message: string, mode: T, attachments?: PendingAttachment[], sourceId?: string) => void;
    pushIsolate: (message: string, mode: T, attachments?: PendingAttachment[], sourceId?: string) => void;
    pushIsolateAndClear: (message: string, mode: T, attachments?: PendingAttachment[], sourceId?: string) => void;
};

export function isCodexClearText(text: string): boolean {
    return parseSpecialCommand(text).type === 'clear';
}

/** `/compact [instructions]` → the canonical command, else null. */
export function codexCompactCommand(text: string): string | null {
    return compactCommandText(text);
}

/** B-953: `/goal …` → its canonical text, else null. */
export function codexGoalText(text: string): string | null {
    const command = parseCodexGoalCommand(text);
    return command ? codexGoalCommandText(command) : null;
}

/** B-1016: `/review [target]` → target string (empty string = default uncommitted review), else null. */
export function codexReviewCommand(text: string): { target: string } | null {
    const trimmed = text.trim();
    if (trimmed === '/review') return { target: '' };
    if (trimmed.startsWith('/review ')) return { target: trimmed.slice('/review '.length).trim() };
    return null;
}

/** A command the wrapper runs itself: never steered into a turn or sent to the model. */
export function isCodexControlText(text: string): boolean {
    return isCodexClearText(text) || codexCompactCommand(text) !== null || codexGoalText(text) !== null || codexReviewCommand(text) !== null;
}

export function enqueueCodexUserText<T>(opts: {
    text: string;
    mode: T;
    queue: CodexUserTextQueue<T>;
    /** B-332: the web's localId, so a destroyed item can be tombstoned. */
    sourceId?: string;
    attachments?: PendingAttachment[];
    /** B-940: another session's message — a turn of its own, never joined with the owner's text. */
    nonUser?: boolean;
}): 'clear' | 'compact' | 'goal' | 'review' | 'queued' {
    if (isCodexClearText(opts.text)) {
        opts.queue.pushIsolateAndClear(opts.text, opts.mode, opts.attachments, opts.sourceId);
        return 'clear';
    }

    // `/compact` is a turn of its own: joined with its neighbours it is chat.
    const compact = codexCompactCommand(opts.text);
    if (compact !== null) {
        opts.queue.pushIsolate(compact, opts.mode, opts.attachments, opts.sourceId);
        return 'compact';
    }

    // B-953: `/goal` likewise — the wrapper runs it, so it must not join chat text.
    const goal = codexGoalText(opts.text);
    if (goal !== null) {
        opts.queue.pushIsolate(goal, opts.mode, opts.attachments, opts.sourceId);
        return 'goal';
    }

    // B-1016: `/review` invokes native `review/start` as its own isolated turn.
    const review = codexReviewCommand(opts.text);
    if (review !== null) {
        opts.queue.pushIsolate(opts.text.trim(), opts.mode, opts.attachments, opts.sourceId);
        return 'review';
    }

    if (opts.nonUser) opts.queue.pushNonUser(opts.text, opts.mode, opts.attachments, opts.sourceId);
    else opts.queue.push(opts.text, opts.mode, opts.attachments, opts.sourceId);
    return 'queued';
}
