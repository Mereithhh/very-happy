/**
 * B-980: wire the request tagger into a Claude wrapper. The upstream is the
 * `ANTHROPIC_BASE_URL` Claude Code would actually use (C-143: resolved in
 * Claude Code's own order — the wrapper's `--settings` (account), then the
 * project/user settings.json `env`, then the process env); when the instance
 * config tags that host, the wrapper env AND every `--settings` file the
 * wrapper writes point at the loopback forwarder, so every Claude child of
 * this session (SDK, prewarm, /btw, title one-shots) goes through it.
 */
import { ensureLocalProxyBypass } from '@/claude/utils/proxyBypass';
import { loadInstanceClientConfig } from './instanceClientConfig';
import { shouldTagUpstream, startRequestTagger, type RequestTagger } from './requestTagger';
import { setConversationBaseUrl, setOtherBaseUrl } from './conversationBaseUrl';

export type ClaudeUpstreamSource = 'account-settings' | 'settings-env' | 'process-env';
export type ClaudeUntaggedReason = 'no-upstream' | 'host-not-listed' | 'account-unavailable' | 'config-unavailable' | 'start-failed';

export type ClaudeTaggingResult =
    | { tagged: true; tagger: RequestTagger; upstream: string; source: ClaudeUpstreamSource }
    | { tagged: false; reason: ClaudeUntaggedReason };

function baseUrlOf(env: unknown): string | undefined {
    if (!env || typeof env !== 'object' || Array.isArray(env)) return undefined;
    const value = (env as Record<string, unknown>).ANTHROPIC_BASE_URL;
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/** Pure: the base URL Claude Code will send to, in its own precedence order. */
export function resolveClaudeUpstream(input: {
    /** Settings the wrapper passes as `--settings` (the bound account's). */
    flagSettings: Record<string, unknown>;
    /** The merged `env` of the user / project / local settings.json files. */
    settingsEnv: Record<string, unknown>;
    env: Record<string, string | undefined>;
}): { url: string; source: ClaudeUpstreamSource } | null {
    const flag = baseUrlOf(input.flagSettings.env);
    if (flag) return { url: flag, source: 'account-settings' };
    const settings = baseUrlOf(input.settingsEnv);
    if (settings) return { url: settings, source: 'settings-env' };
    const env = input.env.ANTHROPIC_BASE_URL?.trim();
    return env ? { url: env, source: 'process-env' } : null;
}

/** Pure: the `metadata.modelTagging` value for a result. */
export function modelTaggingStatus(result: { tagged: true } | { tagged: false; reason: ClaudeUntaggedReason }): string {
    return result.tagged ? 'tagged' : `untagged:${result.reason}`;
}

export async function startClaudeRequestTagging(opts: {
    env: NodeJS.ProcessEnv;
    flagSettings: Record<string, unknown>;
    settingsEnv: Record<string, unknown>;
    sessionId: string;
    serverUrl: string;
    token: string;
    happyHome: string;
    /** A bound-but-unavailable account must keep failing closed; never tag (or reach) its gateway. */
    accountUsable: boolean;
    /** Global model channels are tagged regardless of `hosts`. */
    alwaysTag?: boolean;
    log?: (message: string) => void;
    fetch?: typeof fetch;
}): Promise<ClaudeTaggingResult> {
    if (!opts.accountUsable) return { tagged: false, reason: 'account-unavailable' };
    const upstream = resolveClaudeUpstream({ flagSettings: opts.flagSettings, settingsEnv: opts.settingsEnv, env: opts.env });
    if (!upstream) return { tagged: false, reason: 'no-upstream' };
    const config = await loadInstanceClientConfig({ serverUrl: opts.serverUrl, token: opts.token, happyHome: opts.happyHome, fetch: opts.fetch });
    const tagging = config.modelRequestTagging ?? null;
    if (!tagging) return { tagged: false, reason: 'config-unavailable' };
    if (!shouldTagUpstream(upstream.url, tagging, opts.alwaysTag)) return { tagged: false, reason: 'host-not-listed' };
    let tagger: RequestTagger;
    try {
        tagger = await startRequestTagger({ upstream: upstream.url, sessionId: opts.sessionId, config: tagging, onError: opts.log });
    } catch (error) {
        opts.log?.(`forwarder not started: ${error instanceof Error ? error.message : String(error)}`);
        return { tagged: false, reason: 'start-failed' };
    }
    opts.env.ANTHROPIC_BASE_URL = tagger.baseUrl;
    // An HTTP(S)_PROXY in the environment must not swallow loopback traffic.
    ensureLocalProxyBypass(opts.env);
    setConversationBaseUrl(tagger.conversationBaseUrl);
    setOtherBaseUrl(tagger.baseUrl);
    opts.log?.(`tagging model requests via ${tagger.conversationBaseUrl} (upstream from ${upstream.source})`);
    return {
        tagged: true,
        upstream: upstream.url,
        source: upstream.source,
        tagger: {
            ...tagger,
            close: async () => {
                setConversationBaseUrl(null);
                setOtherBaseUrl(null);
                await tagger.close();
            },
        },
    };
}
