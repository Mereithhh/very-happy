/**
 * B-985: request tagging for pi sessions. pi reads each provider's endpoint from
 * `models.json` (`providers.<id>.baseUrl`). The wrapper starts one loopback
 * forwarder per tagged upstream and hands pi the replacement addresses in
 * `HAPPY_PI_TAGGED_PROVIDERS`; the Very Happy pi extension (teams/resources.ts)
 * applies them with `pi.registerProvider(id, { baseUrl })`, which keeps the
 * provider's models and credentials. Never throws: any problem means pi runs
 * untagged, as before.
 */
import { readPiModelsJson } from '@/agent/acp/piContextUsage';
import { ensureLocalProxyBypass } from '@/claude/utils/proxyBypass';
import { combineTaggers, loadTaggingConfig, startTaggerFor } from './agentTagging';
import type { RequestTagger } from './requestTagger';

export const PI_TAGGED_PROVIDERS_ENV = 'HAPPY_PI_TAGGED_PROVIDERS';

/** Pure: the providers of a models.json that carry their own endpoint (a provider whose models set their own baseUrl cannot be redirected and is left out). */
export function piProviderUpstreams(models: unknown): Array<{ provider: string; baseUrl: string }> {
    const providers = (models as { providers?: unknown } | null)?.providers;
    if (!providers || typeof providers !== 'object' || Array.isArray(providers)) return [];
    const out: Array<{ provider: string; baseUrl: string }> = [];
    for (const [provider, raw] of Object.entries(providers as Record<string, unknown>)) {
        if (!/^[A-Za-z0-9._-]{1,64}$/.test(provider) || !raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
        const entry = raw as { baseUrl?: unknown; models?: unknown };
        if (typeof entry.baseUrl !== 'string' || !entry.baseUrl.trim()) continue;
        const modelOwnsUrl = Array.isArray(entry.models) && entry.models.some((m) => !!m && typeof m === 'object' && typeof (m as { baseUrl?: unknown }).baseUrl === 'string');
        if (modelOwnsUrl) continue;
        out.push({ provider, baseUrl: entry.baseUrl.trim() });
    }
    return out;
}

export type PiTagging = { env: Record<string, string>; takeRequestIds: () => string[]; close: () => Promise<void> };

export async function startPiRequestTagging(opts: {
    processEnv: NodeJS.ProcessEnv;
    sessionId: string;
    serverUrl: string;
    token: string;
    happyHome: string;
    log?: (message: string) => void;
    fetch?: typeof fetch;
    readModels?: (env: NodeJS.ProcessEnv) => unknown;
}): Promise<PiTagging | null> {
    try {
        const upstreams = piProviderUpstreams((opts.readModels ?? ((env) => readPiModelsJson(env)))(opts.processEnv));
        if (upstreams.length === 0) return null;
        const config = await loadTaggingConfig({ serverUrl: opts.serverUrl, token: opts.token, happyHome: opts.happyHome, fetch: opts.fetch });
        if (!config) return null;
        const byUpstream = new Map<string, RequestTagger | null>();
        const redirects: Record<string, string> = {};
        for (const { provider, baseUrl } of upstreams) {
            if (!byUpstream.has(baseUrl)) byUpstream.set(baseUrl, await startTaggerFor({ sessionId: opts.sessionId, config, log: opts.log }, baseUrl));
            const tagger = byUpstream.get(baseUrl);
            if (tagger) redirects[provider] = tagger.conversationBaseUrl;
        }
        const taggers = [...byUpstream.values()].filter((t): t is RequestTagger => !!t);
        if (taggers.length === 0) return null;
        const bypass: Record<string, string | undefined> = { NO_PROXY: opts.processEnv.NO_PROXY, no_proxy: opts.processEnv.no_proxy };
        ensureLocalProxyBypass(bypass);
        const combined = combineTaggers(taggers);
        opts.log?.(`tagging pi model requests (providers ${Object.keys(redirects).join(', ')})`);
        return {
            env: {
                [PI_TAGGED_PROVIDERS_ENV]: JSON.stringify(redirects),
                ...(bypass.NO_PROXY ? { NO_PROXY: bypass.NO_PROXY, no_proxy: bypass.no_proxy ?? bypass.NO_PROXY } : {}),
            },
            takeRequestIds: combined.takeRequestIds,
            close: combined.close,
        };
    } catch (error) {
        opts.log?.(`pi tagging not started: ${error instanceof Error ? error.message : String(error)}`);
        return null;
    }
}
