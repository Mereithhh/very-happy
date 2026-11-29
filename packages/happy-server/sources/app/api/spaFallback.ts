import type { FastifyRequest, FastifyReply } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import { transformIndexHtml, type HtmlBrand } from './htmlConfigInjection';
import { requestOrigin } from './requestOrigin';

export function spaFallback(staticDir: string, injectScript: string | null, brand: HtmlBrand | null = null) {
    return async (request: FastifyRequest, reply: FastifyReply) => {
        const pathname = new URL(request.raw.url || '/', 'http://localhost').pathname;
        // A retired hashed chunk is not an SPA route. A 200 HTML response would
        // also be cached by the asset CacheFirst worker, poisoning future reads.
        const reserved = /^\/(?:v[123](?:\/|$)|socket|files(?:\/|$)|metrics|health|assets(?:\/|$))/;
        const resource = /\.(?:js|mjs|css|map|json|webmanifest|wasm|woff2?|ttf|png|svg|ico|jpe?g|webp)$/i;
        if (request.method !== 'GET' || reserved.test(pathname) || resource.test(pathname)) {
            return reply.header('cache-control', 'no-store').code(404).send({ error: 'Not found' });
        }
        const indexPath = path.join(staticDir, 'index.html');
        if (!fs.existsSync(indexPath)) return reply.code(404).send({ error: 'Not found' });
        const html = fs.readFileSync(indexPath, 'utf8');
        // B-701: a share-link page is never indexed, cached or leaked via Referer. B-994: same for an artifact link (`/a/`).
        if (/^\/[sa](?:\/|$)/.test(pathname)) {
            reply.header('x-robots-tag', 'noindex, nofollow').header('referrer-policy', 'no-referrer');
            // The meta survives where headers do not (a cached navigation response).
            const page = transformIndexHtml(html, injectScript, brand, requestOrigin(request))
                .replace(/<head([^>]*)>/i, '<head$1><meta name="robots" content="noindex, nofollow"><meta name="referrer" content="no-referrer">');
            return reply.header('cache-control', 'no-store').type('text/html').send(page);
        }
        return reply.header('cache-control', 'no-cache').type('text/html').send(
            transformIndexHtml(html, injectScript, brand, requestOrigin(request)),
        );
    };
}
