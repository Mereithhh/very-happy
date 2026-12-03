import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerOwnerBoardTools } from '@/attention/tools';
import { createProjectToolExecutor, registerProjectTools } from '@/projects/tools';
import { executeSessionPeerTool, registerSessionPeerTools } from '@/sessions/peerTools';
import { registerTeamsTools } from '@/teams/tools';

describe('B-1026 MCP tool arguments', () => {
    const send = vi.fn().mockResolvedValue({ delivered: true, status: 'live' });
    const note = vi.fn().mockResolvedValue({ entry: { seq: 7 } });
    const revoke = vi.fn().mockResolvedValue({ entry: { seq: 8 } });
    const post = vi.fn().mockResolvedValue({ id: 'item-1', created: true });
    const resolve = vi.fn();
    const action = vi.fn();
    let client: Client;
    beforeEach(async () => {
        vi.clearAllMocks();
        const server = new McpServer({ name: 'test', version: '1' });
        registerSessionPeerTools(server, (name, args) => executeSessionPeerTool(name, args, {
            self: () => ({ cwd: '/repo', sessionId: 'source' }),
            readPersisted: () => ({}),
            remoteMessage: send,
        }));
        registerProjectTools(server, createProjectToolExecutor(() => 'source', {
            membership: async () => ({ projectId: 'p1' }), note, revoke,
        } as never));
        registerOwnerBoardTools(server, { post, resolve, list: async () => ({ items: [] }) } as never);
        registerTeamsTools(server, 'source', { action } as never);
        const [local, remote] = InMemoryTransport.createLinkedPair();
        client = new Client({ name: 'test-client', version: '1' });
        await Promise.all([server.connect(local), client.connect(remote)]);
    });
    afterEach(async () => { await client.close(); });
    const call = async (name: string, args: Record<string, unknown>) => {
        const result = await client.callTool({ name, arguments: args });
        return { isError: result.isError, text: (result.content as Array<{ text: string }>)[0]?.text };
    };

    it.each([
        { sessionId: 'target', message: 'hello' },
        { session_id: 'target', text: 'hello' },
        { to: 'target', sessionId: 'target', session_id: 'target', body: 'hello', message: 'hello', text: 'hello' },
    ])('delivers session_message through the SDK with %j', async (args) => {
        expect((await call('session_message', { ...args, machineId: 'machine-1', replyTo: 'message-1' })).isError).toBe(false);
        expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ to: 'target', body: 'hello', machineId: 'machine-1', replyTo: 'message-1' }));
    });

    it('uses an explicit project title, or the trimmed first line capped at 200 characters', async () => {
        const body = '  First line  \r\nSecond line';
        expect((await call('project_note', { kind: 'finding', body })).isError).toBe(false);
        expect(note).toHaveBeenLastCalledWith('p1', { kind: 'finding', title: 'First line', body, authorSessionId: 'source' });
        expect((await call('project_note', { kind: 'finding', title: 'Explicit', body })).isError).toBe(false);
        expect(note).toHaveBeenLastCalledWith('p1', { kind: 'finding', title: 'Explicit', body, authorSessionId: 'source' });
        const longBody = 'x'.repeat(198) + '😀 extra\nmore';
        expect((await call('project_note', { kind: 'finding', body: longBody })).isError).toBe(false);
        expect(note).toHaveBeenLastCalledWith('p1', expect.objectContaining({ title: 'x'.repeat(198) + '…', body: longBody }));
        expect((await call('project_note', { kind: 'finding', revoke: true, supersedes: '#7' })).isError).toBe(false);
        expect(revoke).toHaveBeenCalledExactlyOnceWith('p1', '#7', 'source');
    });

    it.each([{ requestId: 'operation-1' }, { request_id: 'operation-1' }, { requestId: 'operation-1', request_id: 'operation-1' }])(
        'uses the same request_id for idempotency with %j',
        async (args) => {
            expect((await call('owner_board_post', { ...args, kind: 'report', title: 'Tests passed' })).isError).toBe(false);
            expect(post).toHaveBeenCalledExactlyOnceWith({ kind: 'report', title: 'Tests passed', request_id: 'operation-1' });
        },
    );

    it.each([
        ['session_message', 'missing target', { text: 'hello' }],
        ['session_message', 'missing body', { session_id: 'target' }],
        ['session_message', 'bad target', { to: 'invalid id', body: 'hello' }],
        ['session_message', 'bad body type', { to: 'target', text: 42 }],
        ['session_message', 'target conflict', { to: 'target', sessionId: 'another', body: 'hello' }],
        ['session_message', 'target alias conflict', { sessionId: 'target', session_id: 'another', body: 'hello' }],
        ['session_message', 'body conflict', { to: 'target', body: 'hello', text: 'goodbye' }],
        ['session_message', 'body alias conflict', { to: 'target', message: 'hello', text: 'goodbye' }],
        ['project_note', 'missing title and body', { kind: 'finding' }],
        ['project_note', 'invalid kind', { kind: 'progress', body: 'hello' }],
        ['project_note', 'revocation missing entry', { kind: 'finding', revoke: true }],
        ['team_message', 'missing body', { requestId: 'r1', taskId: 't1' }],
        ['team_message', 'missing task id', { requestId: 'r1', message: 'hello' }],
        ['owner_board_post', 'missing operation id', { kind: 'report', title: 'Tests passed' }],
        ['owner_board_post', 'invalid alias', { kind: 'report', title: 'Tests passed', requestId: 42 }],
        ['owner_board_post', 'conflicting operation ids', { kind: 'report', title: 'Tests passed', request_id: 'r1', requestId: 'r2' }],
        ['owner_board_post', 'decision without options', { kind: 'decision', title: 'Pick one', requestId: 'r1' }],
        ['owner_board_resolve', 'missing item id', { outcome: 'done', request_id: 'r1' }],
        ['owner_board_resolve', 'invalid outcome', { id: 'item-1', outcome: 'closed', request_id: 'r1' }],
        ['team_accept', 'missing version and attempt id', { requestId: 'r1', taskId: 't1' }],
        ['team_schedule_cancel', 'missing schedule version', { requestId: 'r1', scheduleId: 's1' }],
    ] as const)('%s explains %s', async (name, _case, args) => {
        const result = await call(name, args);
        expect(result.isError).toBe(true);
        expect(result.text).toMatchSnapshot();
        for (const backend of [send, note, revoke, post, resolve, action]) expect(backend).not.toHaveBeenCalled();
    });
});
