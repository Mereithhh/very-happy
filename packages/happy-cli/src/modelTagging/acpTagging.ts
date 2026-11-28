/**
 * B-985: request tagging for the ACP runners (dsh now, pi next). Returns the
 * env the agent child must run with and the id source for turn-end. Never
 * throws: any problem means the session runs untagged, as before.
 */
import { DSH_BASE_URL_ENV } from '@/agent/acp/dshRunner';
import { ensureLocalProxyBypass } from '@/claude/utils/proxyBypass';
import { loadTaggingConfig, startTaggerFor } from './agentTagging';
import { startPiRequestTagging } from './piTagging';
import { dshLoopbackRoot, dshUpstreamOf, splitDshRoot } from './dshTagging';

export type AcpTagging = {
    /** Merged over the agent child's env. */
    env: Record<string, string>;
    takeRequestIds?: () => string[];
    close: () => Promise<void>;
};

export const NO_ACP_TAGGING: AcpTagging = { env: {}, close: async () => {} };

export async function startAcpRequestTagging(opts: {
    agentName: string;
    /** The env the account adds to the agent child (a dsh account's Base URL lives here). */
    childEnv: Record<string, string>;
    processEnv: NodeJS.ProcessEnv;
    sessionId: string;
    serverUrl: string;
    token: string;
    happyHome: string;
    /** A bound-but-unavailable account keeps failing closed: never tag, never reach its gateway. */
    accountUsable: boolean;
    log?: (message: string) => void;
    fetch?: typeof fetch;
}): Promise<AcpTagging> {
    try {
        if (!opts.accountUsable) return NO_ACP_TAGGING;
        if (opts.agentName === 'pi') {
            return (await startPiRequestTagging({ processEnv: opts.processEnv, sessionId: opts.sessionId, serverUrl: opts.serverUrl, token: opts.token, happyHome: opts.happyHome, log: opts.log, fetch: opts.fetch })) ?? NO_ACP_TAGGING;
        }
        if (opts.agentName !== 'dsh') return NO_ACP_TAGGING;
        const root = dshUpstreamOf(opts.childEnv, opts.processEnv);
        const split = root ? splitDshRoot(root) : null;
        if (!split) return NO_ACP_TAGGING;
        const config = await loadTaggingConfig({ serverUrl: opts.serverUrl, token: opts.token, happyHome: opts.happyHome, fetch: opts.fetch });
        if (!config) return NO_ACP_TAGGING;
        const tagger = await startTaggerFor({ sessionId: opts.sessionId, config, log: opts.log }, split.upstream);
        if (!tagger) return NO_ACP_TAGGING;
        opts.log?.('tagging dsh model requests');
        // An HTTP(S)_PROXY in the environment must not swallow loopback traffic.
        const bypass: Record<string, string | undefined> = { NO_PROXY: opts.processEnv.NO_PROXY, no_proxy: opts.processEnv.no_proxy };
        ensureLocalProxyBypass(bypass);
        return {
            env: {
                [DSH_BASE_URL_ENV]: dshLoopbackRoot(tagger.conversationBaseUrl, split.v1),
                ...(bypass.NO_PROXY ? { NO_PROXY: bypass.NO_PROXY, no_proxy: bypass.no_proxy ?? bypass.NO_PROXY } : {}),
            },
            takeRequestIds: tagger.takeRequestIds,
            close: tagger.close,
        };
    } catch (error) {
        opts.log?.(`acp tagging not started: ${error instanceof Error ? error.message : String(error)}`);
        return NO_ACP_TAGGING;
    }
}
