import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AGENT_ARTIFACT_TEST_VECTORS as V, agentArtifactTestPattern as pattern, type AgentArtifactSummary } from '@slopus/happy-wire';

const request = vi.hoisted(() => vi.fn());
vi.mock('./apiSocket', () => ({ apiSocket: { request } }));
vi.mock('@/auth/ownerLoginRequired', () => ({ notifyOwnerLoginRequired: () => false }));

import {
    ensureAgentArtifactsSupport,
    filterAgentArtifacts,
    handleAgentArtifactUpdate,
    isAgentArtifactLinkActive,
    isAgentArtifactShared,
    isNewerAgentArtifactSummary,
    loadAgentArtifactBody,
    refreshAgentArtifacts,
    renameAgentArtifact,
    resetAgentArtifactsStore,
    setAgentArtifactKeyOpener,
    sortAgentArtifacts,
    useAgentArtifactsStore,
} from './agentArtifacts';
import { decryptAgentArtifactHeader, openAgentArtifactDek } from './agentArtifactsCrypto';
import { decodeBase64 } from '@/encryption/base64';

const ID = '11111111-2222-4333-8444-555555555555';
const summary = (over: Partial<AgentArtifactSummary> = {}): AgentArtifactSummary => ({
    id: ID, sessionId: 's1', kind: 'html', sizeBytes: 42, latestVersion: 1, header: V.headerBundle, headerVersion: 1,
    dataEncryptionKey: V.wrapped, activeShareLinks: 0, seq: 1, createdAt: 1, updatedAt: 10, ...over,
});
const link = (over: Record<string, unknown> = {}) => ({ id: 'l1', artifactId: ID, pinnedVersion: null, expiresAt: null, revokedAt: null, accessCount: 0, lastAccessedAt: null, createdAt: 1, ...over });
const res = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
    resetAgentArtifactsStore();
    request.mockReset();
    const recipient = pattern(V.recipient.length, V.recipient.start);
    setAgentArtifactKeyOpener(async (b64) => openAgentArtifactDek(decodeBase64(b64), recipient));
});

describe('handleAgentArtifactUpdate (socket, before ApiUpdateSchema)', () => {
    it('ignores bodies that are not v2 artifact updates (v1 new-artifact stays with sync)', () => {
        expect(handleAgentArtifactUpdate({ t: 'new-artifact', artifactId: 'x' })).toBe(false);
        expect(handleAgentArtifactUpdate(null)).toBe(false);
        expect(useAgentArtifactsStore.getState().support).toBe('unknown');
    });

    it('claims a malformed agent-artifact body without touching state', () => {
        expect(handleAgentArtifactUpdate({ t: 'agent-artifact', artifact: { id: 1 } })).toBe(false);
    });

    it('upserts a summary, decrypts its title and marks the server supported', async () => {
        expect(handleAgentArtifactUpdate({ t: 'agent-artifact', artifact: summary() })).toBe(true);
        expect(useAgentArtifactsStore.getState().support).toBe('supported');
        await vi.waitFor(() => expect(useAgentArtifactsStore.getState().items[ID].header?.title).toBe('Weekly board'));
    });

    it('a stale (lower seq) update does not overwrite a newer summary', async () => {
        handleAgentArtifactUpdate({ t: 'agent-artifact', artifact: summary({ seq: 5, latestVersion: 3 }) });
        handleAgentArtifactUpdate({ t: 'agent-artifact', artifact: summary({ seq: 4, latestVersion: 2 }) });
        await flush();
        expect(useAgentArtifactsStore.getState().items[ID].summary.latestVersion).toBe(3);
    });

    it('delete drops the item and a late update cannot resurrect it', async () => {
        handleAgentArtifactUpdate({ t: 'agent-artifact', artifact: summary() });
        handleAgentArtifactUpdate({ t: 'agent-artifact-share-link', link: link() });
        expect(handleAgentArtifactUpdate({ t: 'agent-artifact-delete', artifactId: ID })).toBe(true);
        handleAgentArtifactUpdate({ t: 'agent-artifact', artifact: summary({ seq: 9 }) });
        await flush();
        const s = useAgentArtifactsStore.getState();
        expect(s.items[ID]).toBeUndefined();
        expect(Object.keys(s.links)).toEqual([]);
    });

    it('share-link updates feed the shared state', () => {
        handleAgentArtifactUpdate({ t: 'agent-artifact-share-link', link: link() });
        expect(isAgentArtifactShared(useAgentArtifactsStore.getState().links, summary())).toBe(true);
        handleAgentArtifactUpdate({ t: 'agent-artifact-share-link', link: link({ revokedAt: 5 }) });
        // a known revoked link wins over a stale summary count
        expect(isAgentArtifactShared(useAgentArtifactsStore.getState().links, summary({ activeShareLinks: 1 }))).toBe(false);
    });
});

describe('/v2 support detection', () => {
    it('a 404 on /v2/artifacts hides artifacts (unsupported)', async () => {
        request.mockResolvedValueOnce(res(404, { message: 'Route GET:/v2/artifacts not found', error: 'Not Found' }));
        await ensureAgentArtifactsSupport();
        expect(useAgentArtifactsStore.getState().support).toBe('unsupported');
        expect(request).toHaveBeenCalledWith('/v2/artifacts?limit=200', undefined);
    });

    it('a list answer marks it supported and pages through nextCursor', async () => {
        request
            .mockResolvedValueOnce(res(200, { items: [summary()], nextCursor: 'c2' }))
            .mockResolvedValueOnce(res(200, { items: [summary({ id: '21111111-2222-4333-8444-555555555555', updatedAt: 20 })], nextCursor: null }));
        await refreshAgentArtifacts();
        const s = useAgentArtifactsStore.getState();
        expect(s.support).toBe('supported');
        expect(s.listLoaded).toBe(true);
        expect(Object.keys(s.items)).toHaveLength(2);
        expect(request.mock.calls[1][0]).toBe('/v2/artifacts?limit=200&cursor=c2');
    });

    it('a 500 does not flip support and surfaces the error', async () => {
        request.mockResolvedValueOnce(res(500, { error: 'boom' }));
        await expect(refreshAgentArtifacts()).rejects.toThrow('boom');
        expect(useAgentArtifactsStore.getState().support).toBe('unknown');
    });
});

describe('body and rename', () => {
    it('loads and decrypts a version body', async () => {
        handleAgentArtifactUpdate({ t: 'agent-artifact', artifact: summary() });
        request.mockResolvedValueOnce(res(200, { version: 1, kind: 'html', sizeBytes: 42, sessionId: 's1', createdAt: 1, body: V.bodyBundle }));
        const out = await loadAgentArtifactBody(ID, 1);
        expect(out.body).toEqual(V.body);
        expect(request).toHaveBeenCalledWith('/v2/artifacts/11111111-2222-4333-8444-555555555555/versions/1', undefined);
    });

    it('rename merges the title into the header (unknown fields survive) and retries once on header_version_mismatch', async () => {
        handleAgentArtifactUpdate({ t: 'agent-artifact', artifact: summary() });
        await vi.waitFor(() => expect(useAgentArtifactsStore.getState().items[ID].header).not.toBeNull());
        request
            .mockResolvedValueOnce(res(409, { error: 'agent_artifact_header_version_mismatch', currentHeaderVersion: 2 }))
            .mockResolvedValueOnce(res(200, summary({ headerVersion: 2, seq: 2 })))
            .mockImplementationOnce(async (_p: string, init: RequestInit) => {
                const body = JSON.parse(String(init.body));
                expect(body.expectedHeaderVersion).toBe(2);
                const header = await decryptAgentArtifactHeader(body.header, pattern(32, 1));
                expect(header).toEqual({ ...V.header, title: 'Renamed' });
                return res(200, summary({ headerVersion: 3, seq: 3, header: body.header }));
            });
        await renameAgentArtifact(ID, '  Renamed  ');
        await vi.waitFor(() => expect(useAgentArtifactsStore.getState().items[ID].header?.title).toBe('Renamed'));
    });
});

describe('pure helpers', () => {
    it('sorts newest first and filters by decrypted title', () => {
        const a = { summary: summary({ id: 'a', updatedAt: 1 }), header: { v: 1 as const, title: 'Alpha report' } };
        const b = { summary: summary({ id: 'b', updatedAt: 2 }), header: { v: 1 as const, title: 'Beta board' } };
        expect(sortAgentArtifacts([a, b]).map((i) => i.summary.id)).toEqual(['b', 'a']);
        expect(filterAgentArtifacts([a, b], 'BOARD').map((i) => i.summary.id)).toEqual(['b']);
        expect(filterAgentArtifacts([a, b], ' ')).toHaveLength(2);
    });

    it('link activity and summary freshness', () => {
        expect(isAgentArtifactLinkActive(link({ expiresAt: 100 }) as never, 50)).toBe(true);
        expect(isAgentArtifactLinkActive(link({ expiresAt: 100 }) as never, 100)).toBe(false);
        expect(isNewerAgentArtifactSummary(summary({ seq: 2 }), summary({ seq: 1 }))).toBe(true);
        expect(isNewerAgentArtifactSummary(summary({ seq: 1, updatedAt: 5 }), summary({ seq: 1, updatedAt: 6 }))).toBe(false);
    });
});
