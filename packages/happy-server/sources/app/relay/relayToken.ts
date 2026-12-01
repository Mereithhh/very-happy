import jwt from 'jsonwebtoken';
import { RELAY_TOKEN_TTL_SECONDS } from './relayConfig';

export type RelayClientType = 'machine' | 'web' | 'session';

export type RelayTokenClaims = {
    sub: string;
    relayId: string;
    machineId: string;
    clientType: RelayClientType;
    sessionId?: string;
    /** B-1009: on a `web` token only, when it was issued to a login-session token; lets the relay sign message-origin proofs. */
    lsid?: string;
    iat: number;
    exp: number;
};

const ISSUER = 'very-happy-control';
const AUDIENCE = 'very-happy-relay';

export function signRelayToken(input: {
    secret: string;
    accountId: string;
    relayId: string;
    machineId: string;
    clientType: RelayClientType;
    sessionId?: string;
    loginSessionId?: string;
    nowSeconds?: number;
}): { token: string; expiresAt: number } {
    const nowSeconds = input.nowSeconds ?? Math.floor(Date.now() / 1000);
    const expiresAtSeconds = nowSeconds + RELAY_TOKEN_TTL_SECONDS;
    const token = jwt.sign({
        relayId: input.relayId,
        machineId: input.machineId,
        clientType: input.clientType,
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
        ...(input.loginSessionId && input.clientType === 'web' ? { lsid: input.loginSessionId } : {}),
        iat: nowSeconds,
        exp: expiresAtSeconds,
    }, input.secret, {
        algorithm: 'HS256',
        audience: AUDIENCE,
        issuer: ISSUER,
        subject: input.accountId,
    });
    return { token, expiresAt: expiresAtSeconds * 1000 };
}

export function verifyRelayToken(input: {
    token: string;
    secret: string;
    relayId: string;
}): RelayTokenClaims | null {
    try {
        const decoded = jwt.verify(input.token, input.secret, {
            algorithms: ['HS256'],
            audience: AUDIENCE,
            issuer: ISSUER,
        });
        if (!decoded || typeof decoded === 'string') return null;
        if (decoded.relayId !== input.relayId || typeof decoded.sub !== 'string' ||
            typeof decoded.machineId !== 'string' || decoded.machineId.length === 0 ||
            (decoded.clientType !== 'machine' && decoded.clientType !== 'web' && decoded.clientType !== 'session') ||
            (decoded.clientType === 'session' && (typeof decoded.sessionId !== 'string' || decoded.sessionId.length === 0)) ||
            (decoded.lsid !== undefined && (decoded.clientType !== 'web' || typeof decoded.lsid !== 'string' || decoded.lsid.length === 0)) ||
            typeof decoded.iat !== 'number' || typeof decoded.exp !== 'number') return null;
        return decoded as RelayTokenClaims;
    } catch {
        return null;
    }
}
