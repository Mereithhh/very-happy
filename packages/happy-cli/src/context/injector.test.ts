import { describe, expect, it, vi } from 'vitest';
import type { EffectiveContextResponse } from '@slopus/happy-wire';
import { createGlobalContextInjector, formatGlobalContextBlock } from './injector';
import { ContextUnsupportedError, type ContextClient } from './client';

function makeClient(over: Partial<Record<keyof ContextClient, any>> = {}) {
    return {
        isDisabled: vi.fn(() => false),
        effective: vi.fn(async (): Promise<EffectiveContextResponse> => ({
            versionHash: 'hash-v1',
            orgs: [{
                orgId: 'org-1',
                orgSlug: 'acme',
                orgName: 'Acme',
                indexContent: 'Always run CI before merging.',
                indexVersion: 1,
                truncated: false,
                subDocs: [{ slug: 'infra', title: 'Infra Guide', version: 2 }],
            }],
            personal: {
                indexContent: 'Reply in Chinese, UTC+8.',
                indexVersion: 1,
                truncated: false,
                subDocs: [{ slug: 'style', title: 'Style', version: 1 }],
            },
        })),
        list: vi.fn(),
        read: vi.fn(),
        write: vi.fn(),
        postOrgRoomMessage: vi.fn(),
        ...over,
    } as unknown as ContextClient & { effective: ReturnType<typeof vi.fn> };
}

describe('B-1034 global context injector', () => {
    it.each(['VH_ORG_READONLY', 'VH_ORG_DELEGATED'])('requires scoped context and refreshes without personal tool hints for %s', async flag => {
        vi.stubEnv(flag, '1');
        vi.stubEnv('VH_ORG_AGENT_ID', 'bot');
        vi.stubEnv('VH_ORG_ID', 'org-1');
        try {
            const client = makeClient();
            const ctx = await client.effective();
            const inj = createGlobalContextInjector({ client, roomId: () => 'room', refreshIntervalMs: 0 });
            // An older server may ignore the delegation flag. Never use its unscoped result.
            expect(await inj.decorate('unscoped')).toBe('unscoped');
            expect(client.effective).toHaveBeenLastCalledWith(expect.objectContaining({ delegated: true, agentId: 'bot', roomId: 'room' }), 1500);
            for (const versionHash of ['first', 'changed']) {
                client.effective.mockResolvedValueOnce({ ...ctx, versionHash,
                    agent: { agentId: 'bot', handle: 'helper', delegated: true, systemInstructions: 'Use evidence.',
                        mountedDocs: [{ scope: 'personal', slug: 'public', title: 'Guide', content: 'Shared guide' }] },
                    room: { name: 'General', orgSlug: 'acme' },
                });
                const text = await inj.decorate('question');
                expect(text).toContain('Shared guide');
                expect(text).toContain('Always run CI');
                expect(text).toContain('Use evidence.');
                expect(text).not.toMatch(/very-happy skill|mcp__happy__|Reply in Chinese|Personal Global Context/);
            }
        } finally { vi.unstubAllEnvs(); }
    });

    it('formats org + personal index and sub-doc hints, returning null when completely empty', () => {
        const empty: EffectiveContextResponse = {
            versionHash: 'empty',
            orgs: [],
            personal: { indexContent: '  ', indexVersion: 0, truncated: false, subDocs: [] },
        };
        expect(formatGlobalContextBlock(empty)).toBeNull();
    });

    it('injects full block on turn 1, skips within refresh interval, and emits 1-line digest when versionHash changes', async () => {
        let clock = 1000;
        const client = makeClient();
        const inj = createGlobalContextInjector({ client, now: () => clock, refreshIntervalMs: 30_000 });

        const first = await inj.decorate('fix bug');
        expect(first).toContain('<veryhappy-global-context>');
        expect(first).toContain('Always run CI before merging.');
        expect(first).toContain('Reply in Chinese, UTC+8.');
        expect(first).toContain('infra ("Infra Guide")');
        expect(first).toContain('fix bug');
        expect(client.effective).toHaveBeenCalledTimes(1);

        // Within 30s refresh interval -> zero extra HTTP calls
        clock += 5_000;
        expect(await inj.decorate('second')).toBe('second');
        expect(client.effective).toHaveBeenCalledTimes(1);

        // After 30s with unchanged hash -> untouched
        clock += 30_000;
        expect(await inj.decorate('third')).toBe('third');
        expect(client.effective).toHaveBeenCalledTimes(2);

        // After 30s with updated hash -> compact 1-line digest
        clock += 30_000;
        client.effective.mockResolvedValueOnce({
            versionHash: 'hash-v2',
            orgs: [],
            personal: { indexContent: 'Updated rule', indexVersion: 2, truncated: false, subDocs: [] },
        });
        const fourth = await inj.decorate('fourth');
        expect(fourth).toContain('[Global context updated;');
        expect(fourth).toContain('fourth');

        // Reset triggers full block again
        inj.reset();
        const afterReset = await inj.decorate('fresh');
        expect(afterReset).toContain('<veryhappy-global-context>');
    });

    it('B-1047: injects Org Collaboration Capabilities primer even when org indexContent is empty', () => {
        const orgOnly: EffectiveContextResponse = {
            versionHash: 'org-empty-index',
            orgs: [{
                orgId: 'org-1',
                orgSlug: 'acme',
                orgName: 'Acme',
                indexContent: '',
                indexVersion: 0,
                truncated: false,
                subDocs: [],
            }],
            personal: { indexContent: '', indexVersion: 0, truncated: false, subDocs: [] },
        };
        const block = formatGlobalContextBlock(orgOnly);
        expect(block).not.toBeNull();
        expect(block).toContain('Organization Collaboration (Very Happy)');
        expect(block).toContain('very-happy skill orgs');
        expect(block).toContain('team_agents_discover');
    });

    it('degrades silently when server returns 404 ContextUnsupportedError or times out', async () => {
        const client = makeClient({
            effective: vi.fn(async () => { throw new ContextUnsupportedError(); }),
        });
        const inj = createGlobalContextInjector({ client });
        expect(await inj.decorate('unchanged')).toBe('unchanged');
    });
});
