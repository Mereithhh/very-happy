import { createHash, hkdfSync } from 'node:crypto';
import jwt from 'jsonwebtoken';

/**
 * B-1009: proof that a relay-delivered message came from a signed-in Web/App.
 *
 * On the relay path the Web never talks to the central server: the relay hands
 * the batch to the session's wrapper, and the wrapper persists it with its own
 * (machine) token. Without a proof every such message would read `machine`.
 *
 * The relay holds the shared relay secret, sees the Web socket's verified relay
 * token (which carries the login session id when the Web asked for it with a
 * login-session token) and the exact message bytes. It signs a short-lived
 * proof over (account, session, login session, every localId + content
 * SHA-256). The wrapper forwards it unchanged in a header; the central server
 * accepts it only if every check below passes, otherwise the write is
 * `machine`. A wrapper cannot mint one: it never sees the secret.
 *
 * Key separation: the proof key is HKDF-derived from the relay token secret
 * with its own `info`, and the claims carry `typ: "msg-origin"` with an
 * audience no relay token uses, so neither token type verifies as the other.
 */

export const MESSAGE_ORIGIN_HEADER = 'x-happy-message-attestation';
export const MESSAGE_ORIGIN_TYP = 'msg-origin';
const HKDF_INFO = 'vh-message-origin-v1';
const ISSUER = 'very-happy-relay';
const AUDIENCE = 'very-happy-control:message-origin';
/**
 * Lifetime: the relay waits at most 30 s for the wrapper's ack and the wrapper
 * POSTs right away (60 s axios timeout), so 2 minutes covers a slow but honest
 * write. Replays are already stopped by the (sessionId, localId) unique key and
 * the content hashes; the expiry is only a backstop.
 */
export const MESSAGE_ORIGIN_TTL_SECONDS = 120;
/** Relay and central clocks are separate hosts. */
export const MESSAGE_ORIGIN_CLOCK_TOLERANCE_SECONDS = 30;
/** Header bound: 50 messages × (≤256-byte localId + 43-byte hash) plus claims fits well inside. */
export const MESSAGE_ORIGIN_MAX_BYTES = 32 * 1024;

export type MessageOriginClaims = {
    typ: typeof MESSAGE_ORIGIN_TYP;
    sub: string;
    sid: string;
    lsid: string;
    msgs: Array<{ l: string; h: string }>;
    iat: number;
    exp: number;
};

export function messageOriginKey(relayTokenSecret: string): Buffer {
    return Buffer.from(hkdfSync('sha256', Buffer.from(relayTokenSecret, 'utf8'), Buffer.alloc(0), HKDF_INFO, 32));
}

export function contentHash(content: string): string {
    return createHash('sha256').update(content, 'utf8').digest('base64url');
}

export function signMessageOrigin(input: {
    relayTokenSecret: string;
    accountId: string;
    sessionId: string;
    loginSessionId: string;
    messages: Array<{ localId: string; content: string }>;
    nowSeconds?: number;
}): string {
    const iat = input.nowSeconds ?? Math.floor(Date.now() / 1000);
    return jwt.sign({
        typ: MESSAGE_ORIGIN_TYP,
        sid: input.sessionId,
        lsid: input.loginSessionId,
        msgs: input.messages.map((message) => ({ l: message.localId, h: contentHash(message.content) })),
        iat,
        exp: iat + MESSAGE_ORIGIN_TTL_SECONDS,
    }, messageOriginKey(input.relayTokenSecret), {
        algorithm: 'HS256',
        issuer: ISSUER,
        audience: AUDIENCE,
        subject: input.accountId,
    });
}

/** Signature, typ, issuer/audience and expiry (±30 s) only; the caller checks the content. */
export function verifyMessageOrigin(token: string, relayTokenSecret: string, nowSeconds?: number): MessageOriginClaims | null {
    if (typeof token !== 'string' || token.length === 0 || Buffer.byteLength(token, 'utf8') > MESSAGE_ORIGIN_MAX_BYTES) return null;
    try {
        const decoded = jwt.verify(token, messageOriginKey(relayTokenSecret), {
            algorithms: ['HS256'],
            issuer: ISSUER,
            audience: AUDIENCE,
            clockTolerance: MESSAGE_ORIGIN_CLOCK_TOLERANCE_SECONDS,
            ...(nowSeconds !== undefined ? { clockTimestamp: nowSeconds } : {}),
        });
        if (!decoded || typeof decoded === 'string') return null;
        const claims = decoded as Record<string, unknown>;
        if (claims.typ !== MESSAGE_ORIGIN_TYP || typeof claims.sub !== 'string' || claims.sub.length === 0 ||
            typeof claims.sid !== 'string' || typeof claims.lsid !== 'string' || claims.lsid.length === 0 ||
            typeof claims.exp !== 'number' || typeof claims.iat !== 'number' ||
            !Array.isArray(claims.msgs) || claims.msgs.length === 0 ||
            !claims.msgs.every((m) => m && typeof m === 'object' && typeof (m as any).l === 'string' && typeof (m as any).h === 'string')) return null;
        // An expiry later than the TTL allows is not one the relay issued.
        if ((claims.exp as number) - (claims.iat as number) > MESSAGE_ORIGIN_TTL_SECONDS) return null;
        return claims as unknown as MessageOriginClaims;
    } catch {
        return null;
    }
}

/**
 * Pure part of the central check: does the proof cover exactly this write?
 * Every stored message must appear in the proof with the same localId and the
 * hash of the very bytes being stored.
 */
export function proofCoversWrite(claims: MessageOriginClaims, sessionId: string, messages: Array<{ localId: string; content: string }>): boolean {
    if (claims.sid !== sessionId || messages.length === 0) return false;
    const hashes = new Map(claims.msgs.map((m) => [m.l, m.h]));
    return messages.every((message) => hashes.get(message.localId) === contentHash(message.content));
}
