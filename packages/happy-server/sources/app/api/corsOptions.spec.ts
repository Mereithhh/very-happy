import Fastify from 'fastify';
import cors from '@fastify/cors';
import { describe, expect, it } from 'vitest';
import { CORS_OPTIONS } from './corsOptions';

describe('CORS preflight (B-994)', () => {
    it('allows PATCH cross-origin (artifact rename) next to GET/POST/PUT/DELETE', async () => {
        const app = Fastify();
        await app.register(cors, CORS_OPTIONS);
        app.patch('/v2/artifacts/:id', async () => ({ ok: true }));
        await app.ready();
        try {
            const res = await app.inject({
                method: 'OPTIONS',
                url: '/v2/artifacts/00000000-0000-4000-8000-000000000000',
                headers: { origin: 'https://web.example.test', 'access-control-request-method': 'PATCH', 'access-control-request-headers': 'authorization,content-type' },
            });
            expect(res.statusCode).toBe(204);
            const allowed = String(res.headers['access-control-allow-methods']).split(',').map((m) => m.trim());
            expect(allowed).toEqual(expect.arrayContaining(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']));
            expect(res.headers['access-control-allow-origin']).toBe('*');
        } finally {
            await app.close();
        }
    });

    it('startApi registers these options', async () => {
        const { readFileSync } = await import('node:fs');
        const { join } = await import('node:path');
        expect(readFileSync(join(__dirname, 'api.ts'), 'utf8')).toContain("app.register(import('@fastify/cors'), CORS_OPTIONS);");
    });
});
