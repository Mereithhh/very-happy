/** A preview is browser navigation, never a relay request or a shell command. */
export function browserAddress(raw: string, appOrigin: string): string | null {
  const input = raw.trim();
  if (!input) return null;
  try {
    const url = new URL(/^[a-z][a-z\d+.-]*:/i.test(input) && !/^[\w.-]+:\d+(?:\/|$)/.test(input) ? input : `https://${input}`);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.origin === appOrigin) return null;
    return url.href;
  } catch { return null; }
}

export type PreviewRequest = { sessionId: string; url: string };

/** Only the normal activation of a transcript Markdown link opts into the workspace. */
export function previewChatLink(event: Pick<MouseEvent, 'target' | 'button' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'defaultPrevented'>) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return null;
  if (!(event.target instanceof Element)) return null;
  const link = event.target.closest<HTMLAnchorElement>('a.md-link[href]');
  if (!link || link.hasAttribute('download') || link.hasAttribute('aria-haspopup')) return null;
  const href = link.getAttribute('href')?.trim();
  if (!href || !/^https?:\/\//i.test(href)) return null;
  const url = browserAddress(href, window.location.origin);
  if (!url || new URL(url).hostname === 'chromewebstore.google.com') return null;
  return url;
}
