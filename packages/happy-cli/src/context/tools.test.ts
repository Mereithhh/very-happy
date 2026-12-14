import { describe, expect, it, vi } from 'vitest';
import { createContextToolExecutor } from './tools';
import type { ContextClient } from './client';

function fakeClient() {
    return {
        isDisabled: () => false,
        effective: vi.fn(),
        list: vi.fn(async () => ({
            docs: [{
                scope: 'personal' as const,
                scopeId: 'acc1',
                slug: 'index',
                title: 'My Rules',
                version: 2,
                sizeBytes: 42,
                updatedAt: 100,
            }],
        })),
        read: vi.fn(async () => ({
            doc: {
                id: 'd1',
                scope: 'personal' as const,
                scopeId: 'acc1',
                slug: 'index',
                title: 'My Rules',
                content: 'Always keep diffs small.',
                version: 2,
                updatedByAccountId: 'acc1',
                updatedAt: 100,
            },
        })),
        write: vi.fn(async () => ({
            doc: {
                id: 'd1',
                scope: 'personal' as const,
                scopeId: 'acc1',
                slug: 'index',
                title: 'My Rules',
                content: 'Updated.',
                version: 3,
                updatedByAccountId: 'acc1',
                updatedAt: 200,
            },
        })),
        postOrgRoomMessage: vi.fn(async () => ({
            message: {
                id: 'm1',
                roomId: 'r1',
                seq: 7,
                senderKind: 'agent' as const,
                senderAccountId: 'acc1',
                senderAgentId: 'ag1',
                senderName: 'Infra Bot',
                senderHandle: 'infra-bot',
                body: 'All green',
                mentions: [],
                replyToMessageId: null,
                linkedSessionId: 's1',
                chainDepth: 1,
                createdAt: 300,
            },
        })),
        postOrgRoomStatus: vi.fn(async () => ({ ok: true as const, dispatch: null })),
    } as unknown as ContextClient & {
        write: ReturnType<typeof vi.fn>;
        postOrgRoomMessage: ReturnType<typeof vi.fn>;
        postOrgRoomStatus: ReturnType<typeof vi.fn>;
    };
}

describe('B-1034 context & org_room MCP tools', () => {
    it('limits delegated reads and peer calls to the current organization and team', async () => {
        const client = fakeClient();
        const run = createContextToolExecutor(() => 'private-b', client, () => false);
        const capture = vi.fn(async () => ({ handoff: { id: 'h', status: 'queued' } }));
        Object.assign(client, { createAgentHandoff: capture });
        vi.stubEnv('VH_ORG_DELEGATED', '1');
        vi.stubEnv('VH_ORG_ID', 'acme');
        vi.stubEnv('VH_ORG_TEAM_ID', 'csv');
        try {
            expect((await run('context_list', {})).text).not.toContain('My Rules');
            for (const [scope, scopeId] of [['personal', 'me'], ['org', 'outside'], ['team', 'other']]) {
                expect((await run('context_read', { scope, scopeId, slug: 'index' })).isError).toBe(true);
            }
            expect(client.read).not.toHaveBeenCalled();
            const input = { orgId: 'acme', toHandle: '@exporter', intent: 'CSV date', mode: 'delegate' };
            expect((await run('agent_handoff', { ...input, orgId: 'other' })).isError).toBe(true);
            expect(capture).not.toHaveBeenCalled();
            await run('agent_handoff', input);
            expect(capture).toHaveBeenCalledWith('acme', expect.objectContaining({
                mode: 'ask', teamId: 'csv', fromSessionId: 'private-b', toHandle: 'exporter',
            }));
        } finally { vi.unstubAllEnvs(); }
    });

    it('lists, reads, writes personal context and posts to org room', async () => {
        const client = fakeClient();
        const run = createContextToolExecutor(() => 's1', client, () => false);

        const listRes = await run('context_list', {});
        expect(listRes.isError).toBeFalsy();
        expect(listRes.text).toContain('My Rules');

        const readRes = await run('context_read', { scope: 'personal', scopeId: 'me', slug: 'index' });
        expect(readRes.text).toContain('Always keep diffs small.');

        const writeRes = await run('context_write', { scope: 'personal', scopeId: 'me', slug: 'index', content: 'Updated.' });
        expect(writeRes.isError).toBeFalsy();
        expect(writeRes.text).toContain('v3');

        const roomRes = await run('org_room_post', { body: 'All green' });
        expect(roomRes.isError).toBeFalsy();
        expect(roomRes.text).toContain('seq #7');
        expect(client.postOrgRoomMessage).toHaveBeenCalledWith('s1', { roomId: undefined, body: 'All green' });
    });

    it('refuses context_write inside an OrgRoom session turn', async () => {
        const client = fakeClient();
        const run = createContextToolExecutor(() => 's1', client, () => true);

        const res = await run('context_write', { scope: 'personal', scopeId: 'me', slug: 'index', content: 'hijack' });
        expect(res.isError).toBe(true);
        expect(res.text).toContain('context_write_refused');
        expect(client.write).not.toHaveBeenCalled();
    });

    it('B-1040: updates live room status and posts structured agent handoffs', async () => {
        const client = fakeClient();
        const run = createContextToolExecutor(() => 's1', client, () => true);

        const st = await run('org_room_status', { statusText: 'Reading roomStore.ts', phase: 'tool' });
        expect(st.isError).toBeFalsy();
        expect(client.postOrgRoomStatus).toHaveBeenCalledWith('s1', {
            roomId: undefined,
            statusText: 'Reading roomStore.ts',
            phase: 'tool',
        });

        const ho = await run('org_room_handoff', {
            toHandle: '@review-bot',
            task: 'Verify migration safety',
            context: 'Added nullable columns',
            expectedOutput: 'Approve or list blockers',
            mode: 'supervised',
            replyToMessageId: 'msg-1',
        });
        expect(ho.isError).toBeFalsy();
        expect(ho.text).toContain('@review-bot');
        expect(client.postOrgRoomMessage).toHaveBeenCalledWith('s1', {
            roomId: undefined,
            replyToMessageId: 'msg-1',
            body: expect.stringContaining('@review-bot **Supervised delegation**: Verify migration safety'),
        });
    });
});
