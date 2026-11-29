/**
 * B-993: hold-to-talk in the main agent composer — the pure parts.
 *
 * Voice never sends: the transcript lands in the composer draft and the owner
 * edits / sends it. `mergeTranscript` decides how it joins what is already
 * typed; `micErrorKind` tells a refused permission from a missing device.
 */

const CJK_EDGE = /[⺀-鿿豈-﫿＀-￯　-〿]/;

/** Append a transcript to the draft: one space between Latin words, none around CJK or after existing whitespace. */
export function mergeTranscript(draft: string, transcript: string): string {
    const text = transcript.trim();
    if (!text) return draft;
    if (!draft.trim()) return text;
    const last = draft[draft.length - 1];
    const sep = /\s/.test(last) || CJK_EDGE.test(last) || CJK_EDGE.test(text[0]) ? '' : ' ';
    return draft + sep + text;
}

/** getUserMedia rejection → 'denied' (the owner or the browser said no) or 'unavailable' (no device, busy, insecure page…). */
export function micErrorKind(error: unknown): 'denied' | 'unavailable' {
    const name = (error as { name?: unknown } | null)?.name;
    return name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError' ? 'denied' : 'unavailable';
}
