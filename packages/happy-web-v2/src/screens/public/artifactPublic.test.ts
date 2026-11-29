import { describe, expect, it } from 'vitest';
import { ARTIFACT_PUBLIC_POLL_MS, artifactPhaseForStatus, artifactPollFailureClears, artifactPollPhase, artifactSecretFromHash, artifactShouldPoll, artifactShouldReload } from './artifactPublic';

describe('B-994 public artifact page', () => {
    it('reads the secret from the fragment only when it looks like one', () => {
        const secret = 'A'.repeat(43);
        expect(artifactSecretFromHash(`#${secret}`)).toBe(secret);
        expect(artifactSecretFromHash(`#s=${secret}`)).toBe(secret);
        expect(artifactSecretFromHash('#abc_-DEF0123456789xyz')).toBe('abc_-DEF0123456789xyz');
        expect(artifactSecretFromHash('#ab+/cd'.padEnd(30, 'x') + '==')).not.toBeNull();
        expect(artifactSecretFromHash('')).toBeNull();
        expect(artifactSecretFromHash('#short')).toBeNull();
        expect(artifactSecretFromHash('#<script>alert(1)</script>xxxxxxxx')).toBeNull();
        expect(artifactSecretFromHash('#%E0%A4%A')).toBeNull();
    });

    it('maps statuses to phases (404 invalid, 410 gone, 429 throttled, rest error)', () => {
        expect(artifactPhaseForStatus(404)).toBe('invalid');
        expect(artifactPhaseForStatus(410)).toBe('gone');
        expect(artifactPhaseForStatus(429)).toBe('rateLimited');
        expect(artifactPhaseForStatus(500)).toBe('error');
        // B-994b: a deleted artifact's link answers /status with 404 — after load that is「链接已失效」, not「链接无效」.
        expect(artifactPollPhase(404)).toBe('gone');
        expect(artifactPollPhase(410)).toBe('gone');
        expect(artifactPollPhase(429)).toBe('rateLimited');
    });

    it('only 404 / 410 on a poll clear the shown page', () => {
        expect(artifactPollFailureClears(410)).toBe(true);
        expect(artifactPollFailureClears(404)).toBe(true);
        expect(artifactPollFailureClears(429)).toBe(false);
        expect(artifactPollFailureClears(503)).toBe(false);
        expect(artifactPollFailureClears(null)).toBe(false);
    });

    it('reloads only an always-latest link whose version moved', () => {
        expect(artifactShouldReload(2, 3, false)).toBe(true);
        expect(artifactShouldReload(3, 3, false)).toBe(false);
        expect(artifactShouldReload(2, 3, true)).toBe(false);
    });

    it('polls every 10 s, never while hidden or busy', () => {
        expect(ARTIFACT_PUBLIC_POLL_MS).toBe(10_000);
        expect(artifactShouldPoll(false, false)).toBe(true);
        expect(artifactShouldPoll(true, false)).toBe(false);
        expect(artifactShouldPoll(false, true)).toBe(false);
    });
});
