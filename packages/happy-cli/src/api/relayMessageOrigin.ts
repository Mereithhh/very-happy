/**
 * B-1009: header that carries the relay's message-origin proof to the server.
 * The wrapper never reads or checks it (it has no key); it only passes a
 * bounded string through unchanged. Anything else is dropped, and the server
 * then records the messages as `machine`.
 */
export const RELAY_MESSAGE_ORIGIN_HEADER = 'X-Happy-Message-Attestation';
const MAX_BYTES = 32 * 1024;

export function relayMessageOriginHeader(origin: unknown): Record<string, string> | null {
    if (typeof origin !== 'string' || origin.length === 0 || Buffer.byteLength(origin, 'utf8') > MAX_BYTES) return null;
    // JWT compact form only: a header value with CR/LF or spaces would be refused by the HTTP client anyway.
    if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(origin)) return null;
    return { [RELAY_MESSAGE_ORIGIN_HEADER]: origin };
}
