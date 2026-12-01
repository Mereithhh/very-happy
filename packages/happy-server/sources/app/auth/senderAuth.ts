/**
 * B-1009: which credential wrote a session message, recorded by the server on
 * `SessionMessage.senderAuth`. A client can neither set nor change it: every
 * writer passes the value it derived from the request's own authentication,
 * and request bodies never carry it (zod strips unknown keys).
 *
 * - `user`: the session owner's account, with a login-session token that was
 *   still valid when the message was written (`requestTokenKind === 'human'`).
 * - `machine`: the owner's account with any other token (terminal pairing,
 *   legacy key auth, account-device pairing, a wrapper persisting on behalf of
 *   a client), or a message the server wrote itself.
 * - `shared`: a driver (another account) on a shared session.
 * - `null` (column only): written before this column existed.
 *
 * Residual risk, by design: a program that drives the owner's signed-in
 * browser or app, or reads its stored token, writes `user`; so does anyone who
 * can sign in with the account recovery key (see tokenKind.ts).
 */

import type { FastifyRequest } from 'fastify';
import { requestTokenKind } from './tokenKind';
import { MESSAGE_ORIGIN_HEADER, proofCoversWrite, verifyMessageOrigin } from '@/app/relay/messageOrigin';
import { db } from '@/storage/db';

export const SENDER_AUTH_VALUES = ['user', 'machine', 'shared'] as const;
export type SenderAuth = typeof SENDER_AUTH_VALUES[number];

/** The owner's own request: `user` only for a live login-session token. */
export function senderAuthOfRequest(request: Pick<FastifyRequest, 'authLoginSessionId'>): SenderAuth {
    return requestTokenKind(request) === 'human' ? 'user' : 'machine';
}

/** Reads a stored column value; anything unexpected reads as unknown (null). */
export function parseSenderAuth(value: unknown): SenderAuth | null {
    return typeof value === 'string' && (SENDER_AUTH_VALUES as readonly string[]).includes(value) ? value as SenderAuth : null;
}

/**
 * B-1009: senderAuth of a POST /v3/sessions/:id/messages write.
 *
 * A login-session token is `user` by itself. A machine token is `machine`
 * unless it carries a relay proof (relay/messageOrigin.ts) that passes every
 * check: valid signature and expiry, the same session, each stored message's
 * localId and content hash listed, and the login session still live now. A
 * proof whose account is not the session owner (another account on a shared
 * session) is `shared`. Any failed check is `machine`, never an error: the
 * message itself is still accepted exactly as before.
 */
export async function senderAuthOfMessageWrite(input: {
    request: Pick<FastifyRequest, 'authLoginSessionId' | 'headers'>;
    sessionOwnerId: string;
    sessionId: string;
    messages: Array<{ localId: string; content: string }>;
    /** Read only when a proof header is present. */
    relayTokenSecret: () => string | undefined;
    isLoginSessionLive?: (accountId: string, loginSessionId: string) => Promise<boolean>;
}): Promise<SenderAuth> {
    const direct = senderAuthOfRequest(input.request);
    if (direct === 'user') return 'user';
    const header = input.request.headers[MESSAGE_ORIGIN_HEADER];
    if (typeof header !== 'string') return 'machine';
    const secret = input.relayTokenSecret();
    if (!secret) return 'machine';
    const claims = verifyMessageOrigin(header, secret);
    if (!claims || !proofCoversWrite(claims, input.sessionId, input.messages)) return 'machine';
    const live = await (input.isLoginSessionLive ?? isLoginSessionLive)(claims.sub, claims.lsid);
    if (!live) return 'machine';
    return claims.sub === input.sessionOwnerId ? 'user' : 'shared';
}

/** Same liveness rule verifyToken applies (not revoked, not expired, same account), without the token hash. */
export async function isLoginSessionLive(accountId: string, loginSessionId: string): Promise<boolean> {
    const row = await db.accountLoginSession.findUnique({
        where: { id: loginSessionId },
        select: { accountId: true, expiresAt: true, revokedAt: true },
    });
    return !!row && row.accountId === accountId && row.revokedAt === null && row.expiresAt.getTime() > Date.now();
}
