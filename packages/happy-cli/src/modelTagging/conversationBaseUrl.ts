/**
 * B-980: the tagging forwarder's base URLs for this wrapper. Set once at
 * session start when tagging is on.
 *
 * - conversation (`/t`): the session's own conversation query (main turn, its
 *   sub-agents, the terminal in local mode); only these requests become the
 *   turn's `modelRequestIds`.
 * - other (`/o`): everything else (title one-shots, /btw, a `claude` run from
 *   the Bash tool) — tagged, not counted.
 *
 * C-143: Claude Code's precedence is `--settings` env > project/user
 * settings.json env > process env (probed on 2.1.330). A gateway written in
 * `~/.claude/settings.json` therefore beats a process-env redirect, so the
 * forwarder address also goes into every `--settings` file the wrapper writes
 * (`withTaggedBaseUrl`).
 */
let conversationBaseUrl: string | null = null;
let otherBaseUrl: string | null = null;

export function setConversationBaseUrl(url: string | null): void {
    conversationBaseUrl = url;
}

export function setOtherBaseUrl(url: string | null): void {
    otherBaseUrl = url;
}

export function conversationEnvOverride(): Record<string, string> | undefined {
    return conversationBaseUrl ? { ANTHROPIC_BASE_URL: conversationBaseUrl } : undefined;
}

/** Pure: `settings` with `env.ANTHROPIC_BASE_URL` set to `url` (other env keys kept); unchanged when `url` is null. */
export function settingsWithBaseUrl(settings: Record<string, unknown>, url: string | null): Record<string, unknown> {
    if (!url) return settings;
    const env = settings.env && typeof settings.env === 'object' && !Array.isArray(settings.env) ? settings.env as Record<string, unknown> : {};
    return { ...settings, env: { ...env, ANTHROPIC_BASE_URL: url } };
}

/** `settings` for a `--settings` file of the conversation or of any other Claude child. */
export function withTaggedBaseUrl(settings: Record<string, unknown>, which: 'conversation' | 'other'): Record<string, unknown> {
    return settingsWithBaseUrl(settings, which === 'conversation' ? conversationBaseUrl : otherBaseUrl);
}
