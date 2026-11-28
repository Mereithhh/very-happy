/**
 * B-985: request tagging for DeepSeek Harness (dsh) sessions. dsh reads its
 * Messages API root from `DEEPSEEK_BASE_URL` (a bound account's Base URL, else
 * the daemon's environment) and appends `/v1` unless the root already ends in
 * it. These pure helpers find that root and build the loopback replacement so
 * the final request path is the same as before.
 */
import { DSH_BASE_URL_ENV } from '@/agent/acp/dshRunner';

/** Pure: the Messages API root dsh will use, or undefined when none is set explicitly (dsh then uses its built-in default, which is not tagged). */
export function dshUpstreamOf(childEnv: Record<string, string>, env: Record<string, string | undefined>): string | undefined {
    return childEnv[DSH_BASE_URL_ENV]?.trim() || env[DSH_BASE_URL_ENV]?.trim() || undefined;
}

/**
 * Pure: split a trailing `/v1` off the root. dsh adds `/v1` itself when the
 * root does not end in it, so a root that ends in `/v1` goes to the forwarder
 * without it and the loopback URL gets it back (`v1: true`).
 */
export function splitDshRoot(upstream: string): { upstream: string; v1: boolean } | null {
    let url: URL;
    try {
        url = new URL(upstream);
    } catch {
        return null;
    }
    const path = url.pathname.replace(/\/+$/, '');
    const v1 = /\/v1$/.test(path);
    url.pathname = v1 ? path.slice(0, -3) : path;
    url.search = '';
    url.hash = '';
    return { upstream: url.toString().replace(/\/+$/, ''), v1 };
}

/** Pure: the DEEPSEEK_BASE_URL dsh gets for a forwarder entry. */
export function dshLoopbackRoot(entry: string, v1: boolean): string {
    return v1 ? `${entry}/v1` : entry;
}
