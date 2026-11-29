// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AGENT_ARTIFACT_TEST_VECTORS as V } from '@slopus/happy-wire';

vi.mock('@/sync/agentArtifactsApi', async (orig) => ({
    ...(await orig<typeof import('@/sync/agentArtifactsApi')>()),
    getAgentArtifact: vi.fn(() => new Promise(() => {})),
    listAgentArtifacts: vi.fn(() => new Promise(() => {})),
}));

import { handleAgentArtifactUpdate, resetAgentArtifactsStore, setAgentArtifactKeyOpener } from '@/sync/agentArtifacts';
import { ArtifactToolRow } from './ArtifactToolRow';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
beforeEach(() => { resetAgentArtifactsStore(); setAgentArtifactKeyOpener(async () => null); host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });

const ID = '11111111-2222-4333-8444-555555555555';
const summary = { id: ID, sessionId: 's1', kind: 'html', sizeBytes: 48_128, latestVersion: 3, header: V.headerBundle, headerVersion: 1, dataEncryptionKey: V.wrapped, activeShareLinks: 1, seq: 1, createdAt: 1, updatedAt: 2 };
const link = { id: 'l1', artifactId: ID, pinnedVersion: null, expiresAt: null, revokedAt: null, accessCount: 2, lastAccessedAt: null, createdAt: 1 };

describe('B-994 ArtifactToolRow', () => {
    it('renders the card with share links in the store without a render loop (stable selectors)', () => {
        const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
        handleAgentArtifactUpdate({ t: 'agent-artifact', artifact: summary });
        handleAgentArtifactUpdate({ t: 'agent-artifact-share-link', link });
        act(() => root.render(<MemoryRouter><ArtifactToolRow receipt={{ artifactId: ID, version: 3, title: 'Weekly board', kind: 'html', sizeBytes: 48_128, source: 'mcp' }} /></MemoryRouter>));
        expect(host.querySelector('.art-card-title')?.textContent).toBe('Weekly board');
        expect(host.querySelector('.art-card-meta')?.textContent).toBe('v3 · HTML · 47 KB');
        expect([...host.querySelectorAll('.art-card-btn')].map((b) => b.textContent)).toHaveLength(2);
        expect(errors.mock.calls.flat().join(' ')).not.toMatch(/Maximum update depth|getSnapshot should be cached/);
        errors.mockRestore();
    });

    it('a deleted artifact keeps a quiet card without actions', () => {
        handleAgentArtifactUpdate({ t: 'agent-artifact-delete', artifactId: ID });
        act(() => root.render(<MemoryRouter><ArtifactToolRow receipt={{ artifactId: ID, version: 1, source: 'cli' }} /></MemoryRouter>));
        expect(host.querySelectorAll('.art-card-btn')).toHaveLength(0);
    });
});
