/**
 * B-994 `/a/:linkId#secret` — pure pieces of the anonymous artifact page
 * (spec 2026-11-artifacts-v2 §5). The server decrypts and serves plaintext;
 * the page re-checks `/status` every 10 s and clears the frame on 410.
 */

/** What the page shows. `gone` = revoked, expired, or the artifact / pinned version was deleted. */
export type ArtifactPublicPhase = 'loading' | 'ready' | 'invalid' | 'gone' | 'rateLimited' | 'error';

/** Status poll period (spec §5: an open page notices a revoke within 10 s). */
export const ARTIFACT_PUBLIC_POLL_MS = 10_000;

/** Secret from the fragment. Accepts base64url / base64 / hex alphabets; tolerates a `s=` prefix. */
export function artifactSecretFromHash(hash: string): string | null {
    let raw = hash.replace(/^#/, '').replace(/^s=/, '').trim();
    try { raw = decodeURIComponent(raw); } catch { return null; }
    return /^[A-Za-z0-9_\-+/]{16,256}={0,2}$/.test(raw) ? raw : null;
}

export function artifactPhaseForStatus(status: number): ArtifactPublicPhase {
    if (status === 404) return 'invalid';
    if (status === 410) return 'gone';
    if (status === 429) return 'rateLimited';
    return 'error';
}

/**
 * B-994b: once the page has shown content, a 404 from `/status` (or the reload)
 * means the artifact was deleted — the link is gone, not mistyped. Only the
 * first load's 404 reads as an invalid link.
 */
export function artifactPollPhase(status: number): ArtifactPublicPhase {
    return status === 404 || status === 410 ? 'gone' : artifactPhaseForStatus(status);
}

/**
 * A failed status poll clears what is shown only when the server says the link
 * is gone or unknown. A network blip, 429 or 5xx keeps the page; the next poll retries.
 */
export function artifactPollFailureClears(status: number | null): boolean {
    return status === 404 || status === 410;
}

/**
 * Re-fetch the content after a successful poll? Only an "always latest" link
 * moves; a pinned link keeps serving its version, whatever the status says.
 */
export function artifactShouldReload(shownVersion: number, polledVersion: number, pinned: boolean): boolean {
    return !pinned && polledVersion !== shownVersion;
}

/** Skip a tick while the tab is hidden or a request is in flight; on becoming visible, check at once. */
export function artifactShouldPoll(hidden: boolean, busy: boolean): boolean {
    return !hidden && !busy;
}
