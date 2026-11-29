/**
 * B-994 Artifacts v2 — what the sandbox frame renders (spec §6 渲染).
 *
 * Every kind goes through the same `/artifact-frame.html`: HTML as is (plus a
 * viewport meta when it has none, §4 手机), Markdown pre-rendered by the
 * host (no raw HTML), SVG and images as `<img src="data:…">` — SVG is never
 * inlined, so its scripts cannot run.
 */
import type { AgentArtifactBody } from '@slopus/happy-wire';

export const ARTIFACT_FRAME_URL = `${import.meta.env.BASE_URL}artifact-frame.html`;
/** No allow-same-origin / allow-top-navigation / allow-popups-to-escape-sandbox (spec §6). */
export const ARTIFACT_FRAME_SANDBOX = 'allow-scripts allow-popups allow-forms allow-modals allow-downloads';

const VIEWPORT = '<meta name="viewport" content="width=device-width, initial-scale=1">';

export function hasViewportMeta(html: string): boolean {
    return /<meta\b[^>]*\bname\s*=\s*["']?viewport\b/i.test(html);
}

/** Adds a viewport meta without breaking the doctype (a tag before it would force quirks mode). */
export function withViewportMeta(html: string): string {
    if (hasViewportMeta(html)) return html;
    const head = /<head\b[^>]*>/i.exec(html);
    if (head) return html.slice(0, head.index + head[0].length) + VIEWPORT + html.slice(head.index + head[0].length);
    const doctype = /^\s*<!doctype[^>]*>/i.exec(html);
    if (doctype) return html.slice(0, doctype[0].length) + VIEWPORT + html.slice(doctype[0].length);
    return VIEWPORT + html;
}

export type ArtifactTheme = 'light' | 'dark';

function page(theme: ArtifactTheme, style: string, body: string): string {
    return `<!doctype html><html data-theme="${theme}"><head><meta charset="utf-8">${VIEWPORT}<base target="_blank"><style>${style}</style></head><body>${body}</body></html>`;
}

const PALETTE = `:root{color-scheme:light;--fg:#1d1d1f;--dim:#6e6e73;--bg:#ffffff;--line:#e3e3e6;--code:#f4f4f6}
[data-theme=dark]{color-scheme:dark;--fg:#ececf0;--dim:#a1a1aa;--bg:#17171a;--line:#2e2e33;--code:#222227}
html,body{margin:0;background:var(--bg);color:var(--fg)}`;

const MEDIA_STYLE = `${PALETTE}
body{min-height:100vh;display:flex;align-items:center;justify-content:center;padding:16px;box-sizing:border-box}
img{max-width:100%;height:auto;display:block}`;

const MARKDOWN_STYLE = `${PALETTE}
body{font:16px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","IBM Plex Sans","PingFang SC",sans-serif;padding:20px 16px 48px;box-sizing:border-box;overflow-wrap:anywhere}
main{max-width:760px;margin:0 auto}
h1,h2,h3,h4{line-height:1.3;margin:1.4em 0 .5em}
h1{font-size:1.6em}h2{font-size:1.3em}h3{font-size:1.1em}
a{color:inherit;text-decoration:underline}
code,pre{font:13px/1.5 "IBM Plex Mono",ui-monospace,monospace;background:var(--code);border-radius:4px}
code{padding:.1em .3em}pre{padding:12px;overflow:auto}pre code{padding:0;background:none}
table{border-collapse:collapse;display:block;overflow:auto;max-width:100%}
th,td{border:1px solid var(--line);padding:6px 10px;text-align:left}
blockquote{margin:0;padding-left:12px;border-left:3px solid var(--line);color:var(--dim)}
img{max-width:100%}hr{border:0;border-top:1px solid var(--line)}`;

export function mediaFrameHtml(dataUrl: string, alt: string, theme: ArtifactTheme): string {
    return page(theme, MEDIA_STYLE, `<img alt="${escapeAttr(alt)}" src="${escapeAttr(dataUrl)}">`);
}

export function markdownFrameHtml(renderedHtml: string, theme: ArtifactTheme): string {
    return page(theme, MARKDOWN_STYLE, `<main>${renderedHtml}</main>`);
}

export function escapeAttr(value: string): string {
    return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function utf8Base64(text: string): string {
    const bytes = new TextEncoder().encode(text);
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(binary);
}

/** A body as the public view or a decrypted version carries it. */
export type ArtifactContent =
    | { kind: 'html' | 'markdown' | 'svg'; content: string }
    | { kind: 'image'; mime: string; content: string };

export function contentOfBody(body: AgentArtifactBody): ArtifactContent {
    return body.kind === 'image' ? { kind: 'image', mime: body.mime, content: body.content } : { kind: body.kind, content: body.content };
}

/** Public view → content; null for a kind or mime this Web does not know (rendered as a notice). */
export function contentOfPublicView(view: { kind: string; encoding: string; mime: string | null; content: string }): ArtifactContent | null {
    if (view.kind === 'image') return view.encoding === 'base64' && view.mime && /^image\/(png|jpeg|gif|webp)$/.test(view.mime) ? { kind: 'image', mime: view.mime, content: view.content } : null;
    if (view.kind === 'html' || view.kind === 'markdown' || view.kind === 'svg') return view.encoding === 'utf8' ? { kind: view.kind, content: view.content } : null;
    return null;
}

/**
 * Frame document for one artifact. `renderMarkdown` turns Markdown into HTML
 * with the chat engine (raw HTML escaped); it is injected so this module stays
 * free of React.
 */
export function artifactFrameHtml(content: ArtifactContent, title: string, theme: ArtifactTheme, renderMarkdown: (md: string) => string): string {
    switch (content.kind) {
        case 'html': return withViewportMeta(content.content);
        case 'markdown': return markdownFrameHtml(renderMarkdown(content.content), theme);
        case 'svg': return mediaFrameHtml(`data:image/svg+xml;base64,${utf8Base64(content.content)}`, title, theme);
        case 'image': return mediaFrameHtml(`data:${content.mime};base64,${content.content}`, title, theme);
    }
}

/** Accepted frame → host messages (spec §6); everything else is ignored. */
export type ArtifactFrameMessage = { type: 'vh-artifact-ready' } | { type: 'vh-artifact-resize'; height: number };

export function readArtifactFrameMessage(event: Pick<MessageEvent, 'source' | 'data'>, frame: Window | null | undefined): ArtifactFrameMessage | null {
    if (!frame || event.source !== frame) return null;
    const data = event.data as { type?: unknown; height?: unknown } | null;
    if (data?.type === 'vh-artifact-ready') return { type: 'vh-artifact-ready' };
    if (data?.type === 'vh-artifact-resize' && typeof data.height === 'number' && Number.isFinite(data.height) && data.height >= 0) {
        return { type: 'vh-artifact-resize', height: Math.min(data.height, 100_000) };
    }
    return null;
}

const KIND_LABEL: Record<string, string> = { html: 'HTML', markdown: 'Markdown', svg: 'SVG', image: 'Image' };
export function artifactKindLabel(kind: string): string {
    return KIND_LABEL[kind] ?? kind;
}

export function formatArtifactSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** `v3 · HTML · 47 KB` (spec §4 卡片). */
export function artifactMetaLine(version: number, kind: string, sizeBytes: number): string {
    return `v${version} · ${artifactKindLabel(kind)} · ${formatArtifactSize(sizeBytes)}`;
}
