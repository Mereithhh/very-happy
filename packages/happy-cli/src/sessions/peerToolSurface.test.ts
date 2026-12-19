/**
 * B-497 regression: session_message / session_peers reach all three managed
 * runners the same way the automation tools do (B-496 pattern):
 *  - Claude: registered in-process by startHappyServer with the session's own
 *    identity, and advertised in toolNames (→ SDK allowedTools).
 *  - Codex: the stdio bridge forwards them by name, no new literal registerTool(.
 *  - pi: dynamic tools/list registration over HAPPY_MCP_URL.
 * Source assertions verified with scripts/dev/mutation-check.mjs.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { PI_TEAMS_EXTENSION } from '@/teams/resources';
import { SESSION_PEER_TOOL_NAMES } from './peerTools';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8').replace(/^\s*\/\/.*$/gm, '');

describe('session peer tool surface across runners', () => {
    it('is registered in-process for managed Claude with the session identity and advertised in toolNames', () => {
        const source = read('../claude/utils/startHappyServer.ts');
        expect(source).toContain('if (client) registerSessionPeerTools(dispatchRegistrar, createSessionPeerToolExecutor(client));');
        expect(source).toContain('...SESSION_PEER_TOOL_NAMES,');
        expect(source).toContain('createMcpServer(handlers, options, client.sessionId, client, wrapupTools, teamRefusals, browser)');
        expect(source.indexOf('registerSessionPeerTools(dispatchRegistrar')).toBeLessThan(source.indexOf("mcp.registerTool('change_title'"));
    });
    it('is forwarded dynamically by the Codex stdio bridge without literal registrations', () => {
        const source = read('../codex/happyMcpStdioBridge.ts');
        expect(source).toContain('ListToolsRequestSchema');
        expect(source).toContain('CallToolRequestSchema');
        expect(source.match(/registerTool\(/g)).toBeNull();
    });
    it('reaches managed pi through dynamic tools/list registration over HAPPY_MCP_URL', () => {
        expect(PI_TEAMS_EXTENSION).toContain("await rpc('tools/list', {})");
        expect(PI_TEAMS_EXTENSION).toContain('pi.registerTool({name:tool.name');
    });
    it('every runner reports its edit calls to the daemon', () => {
        expect(read('../claude/runClaude.ts')).toContain("reportSessionEditToDaemon({ sessionId: response.id, path: edit.path, tool: edit.tool, cwd: workingDirectory, ...(edit.at !== undefined ? { at: edit.at } : {}) });");
        expect(read('../codex/runCodex.ts')).toContain('editThrottle.take(extractCodexPatchPaths(changes))');
        expect(read('../agent/acp/runAcp.ts')).toContain('editThrottle.take(extractAcpEditPaths(msg.toolName, msg.args))');
        expect(read('../mirror/mirrorManager.ts')).toContain("if (deps.onEdit && binding.status === 'active' && !context.replay) {");
    });
    it('every runner exposes the sender identity through the dedicated variable, never HAPPY_SESSION_ID', () => {
        expect(read('../claude/runClaude.ts')).toContain('VH_PEER_SESSION_ID: response.id');
        expect(read('../claude/runClaude.ts')).not.toContain('HAPPY_SESSION_ID: response.id');
        expect(read('../codex/runCodex.ts')).toContain('process.env.VH_PEER_SESSION_ID = session.sessionId;');
        expect(read('../agent/acp/runAcp.ts')).toContain('VH_PEER_SESSION_ID: session.sessionId,');
        expect(read('./peerTools.ts')).toContain('const sessionId = env.VH_PEER_SESSION_ID');
        expect(read('./peerTools.ts')).not.toContain('env.HAPPY_SESSION_ID');
    });
    it('keeps the documented matrix in sync', () => {
        const channels = readFileSync(new URL('../../../../docs/channels.md', import.meta.url), 'utf8');
        for (const name of SESSION_PEER_TOOL_NAMES) expect(channels).toContain(name);
        expect(channels).toContain('very-happy sessions peers');
        expect(channels).toContain('very-happy sessions message');
    });
});
