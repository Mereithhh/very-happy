/**
 * B-985: request tagging for Codex, dsh and pi sessions. Same forwarder and the
 * same instance config as Claude (claudeTagging.ts); only the place where a
 * session's upstream address lives differs per agent, so each runner resolves
 * its own upstream and calls in here. Nothing here may fail a session: any
 * problem means the session runs untagged.
 */
import type { ModelRequestTagging } from '@slopus/happy-wire';
import { loadInstanceClientConfig } from './instanceClientConfig';
import { shouldTagUpstream, startRequestTagger, type RequestTagger } from './requestTagger';

export type TaggingContext = {
    sessionId: string;
    config: ModelRequestTagging;
    log?: (message: string) => void;
};

/** The instance's tagging config, or null when none is configured. Never throws. */
export async function loadTaggingConfig(opts: { serverUrl: string; token: string; happyHome: string; fetch?: typeof fetch }): Promise<ModelRequestTagging | null> {
    try {
        const config = await loadInstanceClientConfig(opts);
        return config.modelRequestTagging ?? null;
    } catch {
        return null;
    }
}

/** Starts a forwarder in front of `upstream` when it is to be tagged; null otherwise and on any failure. */
export async function startTaggerFor(ctx: TaggingContext, upstream: string | undefined, alwaysTag = false): Promise<RequestTagger | null> {
    if (!upstream || !shouldTagUpstream(upstream, ctx.config, alwaysTag)) return null;
    try {
        return await startRequestTagger({ upstream, sessionId: ctx.sessionId, config: ctx.config, onError: ctx.log });
    } catch (error) {
        ctx.log?.(`tagger not started: ${error instanceof Error ? error.message : String(error)}`);
        return null;
    }
}

/** One id source and one closer over several forwarders (pi starts one per provider). */
export function combineTaggers(taggers: readonly RequestTagger[]): { takeRequestIds: () => string[]; close: () => Promise<void> } {
    return {
        takeRequestIds: () => taggers.flatMap((tagger) => tagger.takeRequestIds()),
        close: async () => { await Promise.all(taggers.map((tagger) => tagger.close().catch(() => undefined))); },
    };
}
