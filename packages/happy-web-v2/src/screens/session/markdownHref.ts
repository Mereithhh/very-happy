/**
 * B-639 / B-1068: which Markdown link hrefs point at a file on the agent's machine.
 *
 * Agents write file links as `[a.jsonnet](a.jsonnet)`, `[a.py](a.py:42)`,
 * `[x](/Users/me/x.ts#L12)`, `[x](file:///…)`, `[x](sandbox:/…)` or
 * `[x](vscode://file/…)`. In the browser those either resolve as same-origin
 * URLs (landing on a dead route) or get blanked to `href=""` by
 * `safeUrlTransform` (where `<a href="" target="_blank">` opens a new tab of
 * the current Very Happy page). A local file path is never a page on this
 * site, so these open the file preview instead.
 *
 * Runs on the href AFTER `safeUrlTransform`, so anything with an unknown
 * scheme is already ''.
 */
const FILE_SCHEME_RE = /^file:/i;
const WINDOWS_DRIVE_RE = /^[a-z]:[\\/]/i;
const SANDBOX_SCHEME_RE = /^sandbox:/i;
const EDITOR_FILE_SCHEME_RE = /^(?:vscode|vscode-insiders|cursor|windsurf|antigravity|zed):\/\/file\//i;
/**
 * Bare filename with an editor line/column/range suffix (`review.md:42`,
 * `app.py:42:7`, `eval.py:10-20`, `.env:3`). Requires a dot before `:` so
 * RFC 3986 schemes like `tel:15551234` or `javascript:1` are never matched.
 */
const BARE_FILE_WITH_LINE_RE = /^(?:\.[^:/?#\s]+|[^:/?#\s]+\.[^:/?#\s]+):\d+(?::\d+)?(?:-\d+(?::\d+)?)?(?:[?#].*)?$/;
/** Trailing editor position: `:42`, `:42:7`, `:42-50`, `:42:1-50:10`. */
const LINE_POSITION_SUFFIX_RE = /:\d+(?::\d+)?(?:-\d+(?::\d+)?)?$/;

/**
 * Shared with `safeUrlTransform`: hrefs whose leading colon is NOT an external
 * web scheme, kept solely so `<Markdown>` can render them as local file-preview
 * buttons (never as navigating `<a href>` links).
 */
export function isLocalFileHrefCandidate(trimmed: string): boolean {
    return FILE_SCHEME_RE.test(trimmed)
        || WINDOWS_DRIVE_RE.test(trimmed)
        || SANDBOX_SCHEME_RE.test(trimmed)
        || EDITOR_FILE_SCHEME_RE.test(trimmed)
        || BARE_FILE_WITH_LINE_RE.test(trimmed);
}

function safeDecode(value: string): string {
    try { return decodeURIComponent(value); } catch { return value; }
}

function stripWindowsLeadingSlash(path: string): string {
    return /^\/[a-z]:\//i.test(path) ? path.slice(1) : path;
}

export function localPathFromHref(href: string | undefined): string | null {
    if (!href) return null;
    const raw = href.trim();
    if (!raw || raw.startsWith('#') || raw.startsWith('?') || raw.startsWith('//')) return null;
    let path: string;
    if (FILE_SCHEME_RE.test(raw)) {
        try {
            const parsed = new URL(raw);
            const rawPath = parsed.hostname && !/^(?:localhost|127\.0\.0\.1)$/i.test(parsed.hostname)
                ? `/${parsed.hostname}${parsed.pathname}`
                : parsed.pathname;
            path = stripWindowsLeadingSlash(safeDecode(rawPath));
        } catch {
            return null;
        }
    } else if (SANDBOX_SCHEME_RE.test(raw)) {
        const rest = raw.replace(SANDBOX_SCHEME_RE, '').replace(/[?#].*$/, '');
        path = stripWindowsLeadingSlash(safeDecode(rest.replace(/^\/{2,}/, '/')));
    } else if (EDITOR_FILE_SCHEME_RE.test(raw)) {
        const rest = raw.replace(EDITOR_FILE_SCHEME_RE, '/').replace(/[?#].*$/, '');
        path = stripWindowsLeadingSlash(safeDecode(rest.replace(/^\/{2,}/, '/')));
    } else if (WINDOWS_DRIVE_RE.test(raw)) {
        path = safeDecode(raw.replace(/[?#].*$/, ''));
    } else if (BARE_FILE_WITH_LINE_RE.test(raw)) {
        path = safeDecode(raw.replace(/[?#].*$/, ''));
    } else if (hasScheme(raw)) {
        return null;                      // http:, mailto:, … — a real link
    } else {
        path = safeDecode(raw.replace(/[?#].*$/, ''));
    }
    // `a.ts:42` / `a.ts:42:7` / `a.ts:42-50` — an editor position, not part of the name.
    path = path.replace(LINE_POSITION_SUFFIX_RE, '');
    return path.trim() || null;
}

/** Same rule as `safeUrlTransform`: a scheme's colon comes before any / ? #. */
function hasScheme(url: string): boolean {
    const colon = url.indexOf(':');
    if (colon === -1) return false;
    const delimiter = url.search(/[/?#]/);
    return delimiter === -1 || colon < delimiter;
}
