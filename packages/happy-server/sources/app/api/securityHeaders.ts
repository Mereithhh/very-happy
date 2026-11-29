import { createHash } from 'node:crypto';
import { pluginHostConfig } from '@/app/plugins/pluginConfig';

/**
 * B-825: Content-Security-Policy and the other browser security headers of the
 * bundled Web app (HTML documents served by api.ts / spaFallback.ts).
 *
 * Inline scripts are allowed by hash, never by 'unsafe-inline': the hashes are
 * taken from the exact HTML being sent — after the runtime config and brand
 * were injected — so the startup theme script (web-v2 build/startupSplash.ts)
 * and `window.__HAPPY_CONFIG__` run, and nothing else inline does.
 *
 * Rollout (CSP_MODE, PR #B-825):
 *  - The enforced policy blocks what CSP is for — script injection (scripts
 *    only from this origin, the hashed inline ones and Google sign-in; no
 *    plugins, no <base> hijack, no framing by other sites) — and keeps the
 *    resource directives as wide as the product needs today: the user picks
 *    servers, relays, machine panels, sound packs and Markdown images at run
 *    time, so connect/img/frame/media stay open to any https origin.
 *  - A Report-Only policy narrows connect-src to the origins the app itself
 *    knows (API, this origin, the HAPPY_RELAYS_JSON relays). Its reports (/v1/csp-report) show which other origins real users
 *    reach before that is enforced.
 *  `CSP_MODE=report-only` sends the enforced policy as Report-Only too (no
 *  blocking at all); `off` sends none. Default: enforce.
 */

export type CspMode = 'enforce' | 'report-only' | 'off';

export const CSP_REPORT_PATH = '/v1/csp-report';

/** Self-hosted CJK terminal font (web-v2 terminalCjkFont.ts). */
const FONT_CDN = 'https://veryhappy-fonts.pages.dev';
/** Google Identity Services button (web-v2 GoogleLoginButton.tsx), only loaded when configured. */
const GOOGLE_GSI = 'https://accounts.google.com';
/**
 * B-832: images/media an agent serves on this device (`http://localhost:5173/shot.png`
 * in Markdown). Loopback is not mixed content, so these loaded before the CSP did.
 * Only loopback, never all of `http:`. `http://[::1]:*` is not listed: CSP host
 * sources have no IPv6 literal syntax, so Chromium ignores it with a console error
 * on every load ("contains an invalid source") and the image is still blocked.
 */
const LOOPBACK_HTTP = ['http://localhost:*', 'http://127.0.0.1:*'];
/** Voice (web-v2 assistant/asrStream.ts, ttsStream.ts). */
const ELEVENLABS = ['https://api.elevenlabs.io', 'wss://api.elevenlabs.io'];

/** B-974 `frame-src` entry for the per-install plugin origins, when `VH_PLUGIN_HOST` is set. */
export function pluginFrameSources(env: NodeJS.ProcessEnv = process.env): string[] {
    const config = pluginHostConfig(env);
    return config ? [`${config.scheme}://*.${config.host}`] : [];
}

export function parseCspMode(value: string | undefined): CspMode {
    const mode = value?.trim().toLowerCase();
    return mode === 'report-only' || mode === 'off' ? mode : 'enforce';
}

/** `<script>` elements without `src` — their text is what the browser hashes. */
export function inlineScriptHashes(html: string): string[] {
    const hashes = new Set<string>();
    for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
        if (/\ssrc\s*=/i.test(` ${match[1]}`)) continue;
        hashes.add(`'sha256-${createHash('sha256').update(match[2], 'utf8').digest('base64')}'`);
    }
    return [...hashes].sort();
}

/** `https://a.b:1/x` → `https://a.b:1`; anything else (same-origin, garbage) → null. */
function originOf(url: unknown): string | null {
    if (typeof url !== 'string') return null;
    try {
        const parsed = new URL(url);
        return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.origin : null;
    } catch {
        return null;
    }
}

function socketOrigin(origin: string): string {
    return origin.replace(/^http/, 'ws');
}

function relayOrigins(ctx: { relayOrigins?: readonly string[] }): string[] {
    return (ctx.relayOrigins ?? []).map(originOf).filter((origin): origin is string => origin !== null);
}

export interface CspContext {
    /** The final HTML (hashes come from it). */
    html: string;
    /** Runtime config `serverUrl` — "same-origin" or an absolute API origin. */
    serverUrl?: unknown;
    /** Public origin of this request (`https://veryhappy.dev`), when known. */
    requestOrigin?: string | null;
    /** B-832: regional relay origins (HAPPY_RELAYS_JSON); the app opens `/v1/relay` sockets to them. */
    relayOrigins?: readonly string[];
}

function directives(entries: Array<[string, string[]]>): string {
    return entries.map(([name, values]) => [name, ...values].join(' ')).join('; ');
}

/** The enforced policy (see the module comment for what it does and does not restrict). */
export function contentSecurityPolicy(ctx: CspContext): string {
    // An http API or relay (local self-host) needs its own scheme; https/wss are open anyway.
    const plainServer = [originOf(ctx.serverUrl), ...relayOrigins(ctx)]
        .filter((origin): origin is string => origin?.startsWith('http:') === true)
        .flatMap((origin) => [origin, socketOrigin(origin)]);
    return directives([
        ['default-src', ["'self'"]],
        ['script-src', ["'self'", ...inlineScriptHashes(ctx.html), "'wasm-unsafe-eval'", `${GOOGLE_GSI}/gsi/client`]],
        ['style-src', ["'self'", "'unsafe-inline'", FONT_CDN, `${GOOGLE_GSI}/gsi/style`]],
        ['font-src', ["'self'", 'data:', FONT_CDN]],
        ['img-src', ["'self'", 'data:', 'blob:', 'https:', ...LOOPBACK_HTTP]],
        ['media-src', ["'self'", 'data:', 'blob:', 'https:', ...LOOPBACK_HTTP]],
        ['connect-src', ["'self'", 'https:', 'wss:', 'blob:', 'data:', ...new Set(plainServer)]],
        // Machine panels and the browser preview frame user URLs, some on http://localhost. B-974: plugin panels come
        // from `*.<VH_PLUGIN_HOST>`, named explicitly so the policy keeps them when the generic sources narrow.
        ['frame-src', ["'self'", 'https:', 'http:', 'blob:', ...pluginFrameSources()]],
        ['worker-src', ["'self'", 'blob:']],
        ['manifest-src', ["'self'"]],
        // The PDF preview (an iframe on a blob: URL, which inherits this policy) still
        // renders: Chromium's viewer is not an <object>/<embed> load of the page's own.
        ['object-src', ["'none'"]],
        ['base-uri', ["'self'"]],
        ['form-action', ["'self'"]],
        ['frame-ancestors', ["'self'"]],
        ['report-uri', [CSP_REPORT_PATH]],
    ]);
}

/** Stage two, observed only: connect-src limited to the origins the app itself names. */
export function reportOnlyContentSecurityPolicy(ctx: CspContext): string {
    const server = originOf(ctx.serverUrl);
    const self = ctx.requestOrigin ? originOf(ctx.requestOrigin) : null;
    const known = [server, self, ...relayOrigins(ctx)].filter((origin): origin is string => origin !== null);
    const connect = ["'self'", ...new Set(known.flatMap((origin) => [origin, socketOrigin(origin)])), GOOGLE_GSI, ...ELEVENLABS, 'blob:', 'data:'];
    return contentSecurityPolicy(ctx)
        .replace(/connect-src [^;]*/, `connect-src ${connect.join(' ')}`)
        // Ignored (with a console warning) in a Report-Only policy; enforced above.
        .replace(/; frame-ancestors [^;]*/, '');
}

/**
 * The HTML file preview frame (web-v2 public/html-preview.html). A `srcdoc`
 * frame inherits the app's policy, so an agent-written page's inline scripts
 * and CDN assets would be blocked; this document gets its own policy instead.
 * `sandbox` (without allow-same-origin) makes it an opaque origin even when
 * opened directly, so whatever it renders can never reach this origin's
 * storage or DOM; only this app may frame it.
 */
export const HTML_PREVIEW_PATH = '/html-preview.html';
export const HTML_PREVIEW_CSP = "sandbox allow-scripts allow-popups allow-forms allow-modals; default-src * data: blob: 'unsafe-inline' 'unsafe-eval'; frame-ancestors 'self'";

/**
 * B-994 Artifacts v2 frame (web-v2 public/artifact-frame.html, spec
 * specs/2026-11-artifacts-v2.md §6). Narrower than the HTML preview: an
 * artifact can reach strangers through a public link. Opaque origin
 * (`sandbox` without allow-same-origin / allow-top-navigation /
 * allow-popups-to-escape-sandbox); scripts and styles only inline or from the
 * CDN allowlist; `connect-src 'none'` and `form-action 'none'` so a page
 * cannot send anything anywhere (an https image beacon stays possible and is
 * disclosed on the public page).
 */
export const ARTIFACT_FRAME_PATH = '/artifact-frame.html';
export const ARTIFACT_FRAME_CDN_DEFAULT = ['cdnjs.cloudflare.com', 'cdn.jsdelivr.net', 'unpkg.com', 'esm.sh'] as const;
/** Operator override: `-host` drops a default, `host` / `+host` adds one (comma or space separated). */
export const ARTIFACT_FRAME_CDN_ENV = 'AGENT_ARTIFACT_FRAME_CDN';
const CDN_HOST_RE = /^(?:https:\/\/)?(?:\*\.)?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+(?::\d{1,5})?$/i;

export function artifactFrameCdnHosts(raw: string | undefined = process.env[ARTIFACT_FRAME_CDN_ENV]): string[] {
    const hosts: string[] = [...ARTIFACT_FRAME_CDN_DEFAULT];
    for (const token of (raw ?? '').split(/[\s,]+/).filter(Boolean)) {
        const remove = token.startsWith('-');
        const host = token.replace(/^[+-]/, '').toLowerCase();
        // A source token that is not a plain host could inject a directive (`;`) or a keyword; skip it.
        if (!CDN_HOST_RE.test(host)) continue;
        const at = hosts.indexOf(host);
        if (remove && at >= 0) hosts.splice(at, 1);
        if (!remove && at < 0) hosts.push(host);
    }
    return hosts;
}

export function artifactFrameCsp(cdnHosts: readonly string[] = artifactFrameCdnHosts()): string {
    const cdn = cdnHosts.map((host) => ` ${host}`).join('');
    return `sandbox allow-scripts allow-popups allow-forms allow-modals allow-downloads; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'${cdn}; style-src 'unsafe-inline'${cdn} fonts.googleapis.com; font-src data: fonts.gstatic.com${cdn}; img-src data: blob: https:; media-src data: blob:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'`;
}

/**
 * Header map for an HTML document. `existing` holds headers a route already
 * chose (a share page keeps its `Referrer-Policy: no-referrer`).
 */
export function htmlSecurityHeaders(ctx: CspContext, mode: CspMode, existing: (name: string) => unknown = () => undefined): Record<string, string> {
    const headers: Record<string, string> = {
        'x-content-type-options': 'nosniff',
        'x-frame-options': 'SAMEORIGIN',
        // Microphone: voice input. Everything else this app never asks for.
        'permissions-policy': 'camera=(), geolocation=(), payment=(), usb=(), serial=(), hid=(), midi=(), microphone=(self)',
    };
    if (!existing('referrer-policy')) headers['referrer-policy'] = 'strict-origin-when-cross-origin';
    if (mode === 'enforce') {
        headers['content-security-policy'] = contentSecurityPolicy(ctx);
        headers['content-security-policy-report-only'] = reportOnlyContentSecurityPolicy(ctx);
    } else if (mode === 'report-only') {
        headers['content-security-policy-report-only'] = contentSecurityPolicy(ctx);
    }
    return headers;
}
