/** The team tool already accepts these aliases. Keep its canonical-first behavior in the dispatch gate too. */
export function canonicalTeamMessageArgs(args: Record<string, unknown>): Record<string, unknown> {
    const { body, message, recipientBotId, to, ...rest } = args;
    const text = body ?? message;
    const recipient = recipientBotId ?? to;
    return {
        ...rest,
        ...(text !== undefined ? { body: text } : {}),
        ...(recipient !== undefined ? { recipientBotId: recipient } : {}),
    };
}
