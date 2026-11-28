/**
 * B-985: start request tagging for a Codex wrapper. The session's model
 * endpoint is the `base_url` of the provider its threads run on (codexTagging.ts);
 * when the instance config tags that host (or the account is a global channel),
 * the provider table is pointed at the loopback forwarder. The main
 * conversation uses the counted entry, side questions (/btw) the tagged-only
 * one. Never throws: any problem means the session runs untagged, as before.
 */
import { readCodexDefaultProvider, readCodexProviders } from '@/agentProfiles/codexConfig';
import { loadTaggingConfig, startTaggerFor } from './agentTagging';
import { codexUpstreamOf, retargetCodexOverrides, type CodexOverridesLike } from './codexTagging';

export type CodexRequestTagging = {
    /** Overrides for the main app-server: its requests count toward the turn. */
    overrides: CodexOverridesLike;
    /** Overrides for side questions: tagged, not counted. */
    sideOverrides: CodexOverridesLike;
    takeRequestIds: () => string[];
    close: () => Promise<void>;
};

export async function startCodexRequestTagging(opts: {
    overrides: CodexOverridesLike;
    sessionId: string;
    serverUrl: string;
    token: string;
    happyHome: string;
    /** A bound-but-unavailable account keeps failing closed: never tag, never reach its gateway. */
    accountUsable: boolean;
    /** A global model channel is tagged regardless of `hosts`. */
    alwaysTag?: boolean;
    log?: (message: string) => void;
    fetch?: typeof fetch;
}): Promise<CodexRequestTagging | null> {
    try {
        if (!opts.accountUsable) return null;
        const upstream = codexUpstreamOf(opts.overrides, readCodexProviders(), readCodexDefaultProvider());
        if (!upstream) return null;
        const config = await loadTaggingConfig({ serverUrl: opts.serverUrl, token: opts.token, happyHome: opts.happyHome, fetch: opts.fetch });
        if (!config) return null;
        const tagger = await startTaggerFor({ sessionId: opts.sessionId, config, log: opts.log }, upstream.baseUrl, opts.alwaysTag);
        if (!tagger) return null;
        const providers = readCodexProviders();
        const defaultProvider = readCodexDefaultProvider();
        opts.log?.(`tagging codex model requests (provider ${upstream.providerId})`);
        return {
            overrides: retargetCodexOverrides(opts.overrides, providers, defaultProvider, tagger.conversationBaseUrl),
            sideOverrides: retargetCodexOverrides(opts.overrides, providers, defaultProvider, tagger.baseUrl),
            takeRequestIds: tagger.takeRequestIds,
            close: tagger.close,
        };
    } catch (error) {
        opts.log?.(`codex tagging not started: ${error instanceof Error ? error.message : String(error)}`);
        return null;
    }
}
