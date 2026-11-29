/**
 * B-994c test double of the `/v2/artifacts` routes, written from the wire
 * contract (spec「接口契约」): idempotent create, optimistic versions with
 * `currentVersion`, header version, pruning to `keep`, 404 / 409 / 413 codes.
 * Used as a `fetch` by the unit tests and served over http by the e2e mock.
 * Not the server implementation (B-994b); no share links (human-only).
 */
import {
    AGENT_ARTIFACT_ERRORS, AgentArtifactCreateRequestSchema, AgentArtifactPublishRequestSchema, agentArtifactVersionsToPrune,
    type AgentArtifactSummary, type AgentArtifactVersion,
} from '@slopus/happy-wire';

type Stored = { summary: AgentArtifactSummary; versions: AgentArtifactVersion[] };

export type FakeArtifactServer = {
    fetch: typeof fetch;
    artifacts: Map<string, Stored>;
    calls: string[];
    /** Next write answers with this error once (e.g. a concurrent publish). */
    failNext: (status: number, body: Record<string, unknown>) => void;
    /** Simulate another device publishing a version in between. */
    bumpVersion: (id: string) => void;
};

export function createFakeArtifactServer(opts: { keep?: number; supported?: boolean; token?: string } = {}): FakeArtifactServer {
    const artifacts = new Map<string, Stored>();
    const calls: string[] = [];
    const keep = opts.keep ?? 20;
    let seq = 0;
    let injected: { status: number; body: Record<string, unknown> } | null = null;
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    const error = (code: string, status: number, extra: Record<string, unknown> = {}) => json(status, { error: code, ...extra });

    const handle = async (url: URL, method: string, raw: string | null, auth: string | null): Promise<Response> => {
        if (opts.supported === false) return json(404, { message: `Route ${method}:${url.pathname} not found`, error: 'Not Found', statusCode: 404 });
        if (opts.token && auth !== `Bearer ${opts.token}`) return json(401, { error: 'Invalid token' });
        const path = url.pathname;
        const body = raw ? JSON.parse(raw) : undefined;
        const m = /^\/v2\/artifacts(?:\/([^/]+))?(?:\/(versions)(?:\/(\d+))?)?$/.exec(path);
        if (!m) return json(404, { message: 'not found', error: 'Not Found', statusCode: 404 });
        const [, id, versionsPart, versionNumber] = m;
        if (method !== 'GET' && injected) { const next = injected; injected = null; return json(next.status, next.body); }
        if (!id) {
            if (method === 'GET') {
                const sessionId = url.searchParams.get('sessionId');
                const limit = Number(url.searchParams.get('limit') ?? 50);
                const items = [...artifacts.values()].map(a => a.summary)
                    .filter(a => !sessionId || a.sessionId === sessionId)
                    .sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit);
                return json(200, { items, nextCursor: null });
            }
            if (method !== 'POST') return error(AGENT_ARTIFACT_ERRORS.invalid, 400);
            const parsed = AgentArtifactCreateRequestSchema.safeParse(body);
            if (!parsed.success) return error(AGENT_ARTIFACT_ERRORS.invalid, 400);
            const existing = artifacts.get(parsed.data.id);
            if (existing) return json(200, { artifact: existing.summary, version: meta(existing.versions[existing.versions.length - 1]), created: false, prunedVersions: [] });
            if (Buffer.from(parsed.data.body, 'base64').length > 8 * 1024 * 1024) return error(AGENT_ARTIFACT_ERRORS.tooLarge, 413);
            const now = Date.now() + seq;
            const summary: AgentArtifactSummary = {
                id: parsed.data.id, sessionId: parsed.data.sessionId ?? null, kind: parsed.data.kind, sizeBytes: parsed.data.sizeBytes,
                latestVersion: 1, header: parsed.data.header, headerVersion: 1, dataEncryptionKey: parsed.data.dataEncryptionKey,
                activeShareLinks: 0, seq: ++seq, createdAt: now, updatedAt: now,
            };
            const version: AgentArtifactVersion = { version: 1, kind: parsed.data.kind, sizeBytes: parsed.data.sizeBytes, sessionId: parsed.data.sessionId ?? null, createdAt: now, body: parsed.data.body };
            artifacts.set(summary.id, { summary, versions: [version] });
            return json(200, { artifact: summary, version: meta(version), created: true, prunedVersions: [] });
        }
        const stored = artifacts.get(decodeURIComponent(id));
        if (!stored) return error(AGENT_ARTIFACT_ERRORS.notFound, 404);
        if (!versionsPart) {
            if (method === 'GET') return json(200, stored.summary);
            if (method === 'DELETE') { artifacts.delete(stored.summary.id); return json(200, { ok: true }); }
            return error(AGENT_ARTIFACT_ERRORS.invalid, 400);
        }
        if (versionNumber) {
            const found = stored.versions.find(v => v.version === Number(versionNumber));
            return found ? json(200, found) : error(AGENT_ARTIFACT_ERRORS.versionNotFound, 404);
        }
        if (method === 'GET') return json(200, { items: [...stored.versions].reverse().map(meta) });
        const parsed = AgentArtifactPublishRequestSchema.safeParse(body);
        if (!parsed.success) return error(AGENT_ARTIFACT_ERRORS.invalid, 400);
        if (parsed.data.expectedVersion !== stored.summary.latestVersion) return error(AGENT_ARTIFACT_ERRORS.versionMismatch, 409, { currentVersion: stored.summary.latestVersion });
        if (parsed.data.header && parsed.data.expectedHeaderVersion !== stored.summary.headerVersion) return error(AGENT_ARTIFACT_ERRORS.headerVersionMismatch, 409, { currentHeaderVersion: stored.summary.headerVersion });
        const now = Date.now() + ++seq;
        const next = stored.summary.latestVersion + 1;
        const version: AgentArtifactVersion = { version: next, kind: parsed.data.kind, sizeBytes: parsed.data.sizeBytes, sessionId: parsed.data.sessionId ?? null, createdAt: now, body: parsed.data.body };
        stored.versions.push(version);
        const pruned = agentArtifactVersionsToPrune(stored.versions.map(v => v.version), keep);
        stored.versions = stored.versions.filter(v => !pruned.includes(v.version));
        stored.summary = {
            ...stored.summary, kind: parsed.data.kind, sizeBytes: parsed.data.sizeBytes, latestVersion: next, seq,
            updatedAt: now, ...(parsed.data.header ? { header: parsed.data.header, headerVersion: stored.summary.headerVersion + 1 } : {}),
        };
        return json(200, { artifact: stored.summary, version: meta(version), created: false, prunedVersions: pruned });
    };

    const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
        const method = init?.method ?? 'GET';
        calls.push(`${method} ${url.pathname}${url.search}`);
        const headers = new Headers(init?.headers);
        return handle(url, method, typeof init?.body === 'string' ? init.body : null, headers.get('authorization'));
    }) as typeof fetch;

    return {
        fetch: fakeFetch,
        artifacts,
        calls,
        failNext: (status, body) => { injected = { status, body }; },
        bumpVersion: (id) => {
            const stored = artifacts.get(id)!;
            const last = stored.versions[stored.versions.length - 1];
            const next = { ...last, version: stored.summary.latestVersion + 1 };
            stored.versions.push(next);
            stored.summary = { ...stored.summary, latestVersion: next.version };
        },
    };
}

function meta(version: AgentArtifactVersion) {
    const { body: _body, ...rest } = version;
    return rest;
}
