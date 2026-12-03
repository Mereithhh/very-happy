import { Fastify } from "../types";
import { debug, log, logger } from "@/utils/log";
import { auth } from "@/app/auth/auth";

export function enableAuthentication(app: Fastify) {
    app.decorate('authenticate', async function (request: any, reply: any) {
        try {
            const authHeader = request.headers.authorization;
            if (logger.isLevelEnabled('debug')) {
                debug({ module: 'auth-decorator' }, authCheckLog(safeRequestPath(request.url), !!authHeader));
            }
            if (!authHeader || !authHeader.startsWith('Bearer ')) {
                log({ module: 'auth-decorator' }, `Auth failed - missing or invalid header`);
                return reply.code(401).send({ error: 'Missing authorization header' });
            }

            const token = authHeader.substring(7);
            const verified = await auth.verifyToken(token);
            if (!verified) {
                log({ module: 'auth-decorator' }, `Auth failed - invalid token`);
                return reply.code(401).send({ error: 'Invalid token' });
            }

            if (logger.isLevelEnabled('debug')) {
                debug({ module: 'auth-decorator', userId: verified.userId }, 'Authentication succeeded');
            }
            request.userId = verified.userId;
            request.authLoginSessionId = typeof verified.extras?.loginSessionId === 'string'
                ? verified.extras.loginSessionId
                : undefined;
        } catch (error) {
            // B-825: the token could not be checked (login-session store down) —
            // a 401 here would make Web wipe a valid login. Retryable instead.
            log({ module: 'auth-decorator', level: 'error', error }, 'Auth check unavailable');
            return reply.code(503).header('retry-after', '5').send({ error: 'auth_unavailable' });
        }
    });
}

export function authCheckLog(path: string, hasAuthorization: boolean): string {
    return `Auth check - path: ${path}, has authorization: ${hasAuthorization}`;
}

export function safeRequestPath(url: string): string {
    try {
        return new URL(url, 'http://localhost').pathname;
    } catch {
        return '/invalid-url';
    }
}
