/**
 * B-994c: the artifact_* tools reach all four harnesses with the same schema
 * (spec §3 各 harness), snapshotted from each surface's real `tools/list`:
 *  - Claude: in-process http MCP (startHappyServer), auto-allowed via toolNames;
 *  - Codex: the stdio bridge spawned against that http MCP (fields declared, or
 *    the SDK strips them), result passed through with `structuredContent`;
 *  - ACP (dsh / gemini / managed pi): the same bridge binary via newSession;
 *  - terminal agents: `very-happy mcp` in a session shell (HAPPY_SESSION_ID).
 * pi registers whatever `tools/list` returns, so the bridge snapshot covers it.
 */
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import tweetnacl from 'tweetnacl';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { AGENT_ARTIFACT_SESSION_CAPABILITY, AGENT_ARTIFACT_TOOL_NAMES, AgentArtifactPublishReceiptSchema, parseAgentArtifactCliReceipt } from '@slopus/happy-wire';
import type { ApiSessionClient } from '@/api/apiSession';
import { createFakeArtifactServer } from './__fixtures__/fakeArtifactServer';
import { createArtifactsClient } from './client';

const pkg = resolve(__dirname, '../..');
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'vh-b994c-surface-')));
const fake = createFakeArtifactServer();
const account = tweetnacl.box.keyPair();

vi.mock('./core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./core')>();
    return {
        ...actual,
        // The session process's own context, against the wire-contract double instead of a real login.
        createArtifactContext: async (opts: { sessionId: string | null; cwd: string; agent?: string }) => ({
            client: createArtifactsClient({ token: 't', serverUrl: 'http://fake.invalid', fetch: fake.fetch }),
            keys: { contentPublicKey: account.publicKey, contentSecretKey: null },
            sessionId: opts.sessionId, cwd: opts.cwd, agent: opts.agent, keyCachePath: join(dir, 'keys.json'), home: join(dir, 'home'),
        }),
    };
});

const { startHappyServer } = await import('@/claude/utils/startHappyServer');

type ListedTool = { name: string; inputSchema: unknown; annotations?: unknown; description?: string };
const artifactTools = (tools: ListedTool[]) => tools.filter(t => (AGENT_ARTIFACT_TOOL_NAMES as readonly string[]).includes(t.name))
    .map(({ name, inputSchema, annotations }) => ({ name, inputSchema, annotations }));

let server: Awaited<ReturnType<typeof startHappyServer>>;
let http: Client;
const updateMetadata = vi.fn();

beforeAll(async () => {
    writeFileSync(join(dir, 'report.html'), '<!doctype html><h1>hi</h1>');
    writeFileSync(join(dir, '.env'), 'TOKEN=x');
    const session = {
        sessionId: 'b994c-session',
        rpcHandlerManager: { registerHandler: vi.fn(), unregisterHandler: vi.fn() },
        updateMetadata,
        getMetadata: () => ({ path: dir, flavor: 'codex' }),
    } as unknown as ApiSessionClient;
    server = await startHappyServer(session);
    http = new Client({ name: 'b994c', version: '1.0.0' });
    await http.connect(new StreamableHTTPClientTransport(new URL(server.url)));
});
afterAll(async () => { await http.close(); server.stop(); });

let httpSnapshot: unknown;

describe('B-994c artifact tools on every harness', () => {
    it('Claude (http MCP): registered, auto-allowed, capability advertised; schema snapshot', async () => {
        const { tools } = await http.listTools();
        httpSnapshot = artifactTools(tools as ListedTool[]);
        expect(httpSnapshot).toMatchSnapshot();
        expect((httpSnapshot as unknown[]).length).toBe(3);
        // Lead: the agent learns before publishing that only this machine's artifacts take new versions.
        expect((tools as ListedTool[]).find(t => t.name === 'artifact_publish')!.description).toContain('only on a machine that holds the account key (legacy login or agent.key); elsewhere only to artifacts published from this machine');
        for (const name of AGENT_ARTIFACT_TOOL_NAMES) expect(server.toolNames).toContain(name);
        const patch = updateMetadata.mock.calls.map(([fn]) => fn({ capabilities: [] })).find((m: { capabilities: string[] }) => m.capabilities.includes(AGENT_ARTIFACT_SESSION_CAPABILITY));
        expect(patch).toBeTruthy();
    });

    it('Claude: publish answers with the wire receipt as structuredContent; .env is refused', async () => {
        const res = await http.callTool({ name: 'artifact_publish', arguments: { path: 'report.html', title: 'Report' } });
        expect(res.isError).toBe(false);
        const receipt = AgentArtifactPublishReceiptSchema.parse(res.structuredContent);
        expect(receipt).toMatchObject({ version: 1, title: 'Report', kind: 'html', created: true });
        expect((res.content as Array<{ text: string }>)[0].text).toMatch(/^Published "Report" v1 \(HTML, 26 B\)\. Artifact id .+\. Only the user can share it\. Later versions: artifact_id .+; this machine can only update artifacts published from it\.$/);
        // Linked to this session; the agent flavor is in the encrypted header only.
        expect(fake.artifacts.get(receipt.artifactId)!.summary.sessionId).toBe('b994c-session');
        const denied = await http.callTool({ name: 'artifact_publish', arguments: { path: '.env' } });
        expect(denied.isError).toBe(true);
        expect((denied.content as Array<{ text: string }>)[0].text).toContain('refusing to publish');
    });

    it('Codex / ACP (stdio bridge, spawned): same schema; the call keeps structuredContent', async () => {
        const bridge = new Client({ name: 'b994c-bridge', version: '1.0.0' });
        await bridge.connect(new StdioClientTransport({
            command: process.execPath,
            args: ['--import', 'tsx', resolve(pkg, 'src/codex/happyMcpStdioBridge.ts'), '--url', server.url],
            cwd: pkg, stderr: 'ignore',
        }));
        try {
            const { tools } = await bridge.listTools();
            expect(artifactTools(tools as ListedTool[])).toEqual(httpSnapshot);
            const res = await bridge.callTool({ name: 'artifact_publish', arguments: { path: 'report.html' } });
            expect(res.isError).toBe(false);
            expect(AgentArtifactPublishReceiptSchema.parse(res.structuredContent).version).toBe(1);
            const list = await bridge.callTool({ name: 'artifact_list', arguments: {} });
            expect((list.structuredContent as { items: unknown[] }).items.length).toBe(2);
        } finally {
            await bridge.close();
        }
    }, 60_000);

    it('ACP and Codex launch that bridge binary, and the bridge dynamically proxies all HTTP MCP tools (no literal registration)', () => {
        const read = (rel: string) => readFileSync(resolve(pkg, rel), 'utf8');
        expect(read('src/agent/acp/runAcp.ts')).toContain("join(projectPath(), 'bin', 'very-happy-mcp.mjs')");
        expect(read('src/codex/runCodex.ts')).toContain("const bridgeEntrypoint = join(projectPath(), 'bin', 'very-happy-mcp.mjs');");
        expect(read('bin/very-happy-mcp.mjs')).toContain("join(projectRoot, 'dist', 'codex', 'happyMcpStdioBridge.mjs')");
        const bridge = read('src/codex/happyMcpStdioBridge.ts');
        expect(bridge).toContain('ListToolsRequestSchema');
        expect(bridge).toContain('CallToolRequestSchema');
        expect(bridge).toContain('client.callTool(');
    });

    it('terminal agents (`very-happy mcp` in a session shell, spawned): same schema; none without HAPPY_SESSION_ID', async () => {
        const home = mkdtempSync(join(tmpdir(), 'vh-b994c-home-'));
        const spawnMcp = async (extra: Record<string, string>) => {
            const env: Record<string, string> = {};
            for (const [key, value] of Object.entries(process.env)) {
                if (value === undefined || /^(HAPPY_|VH_|CLAUDE)/.test(key)) continue;
                env[key] = value;
            }
            const client = new Client({ name: 'b994c-term', version: '1.0.0' });
            await client.connect(new StdioClientTransport({
                command: process.execPath, args: ['--import', 'tsx', resolve(pkg, 'src/index.ts'), 'mcp'],
                cwd: pkg, stderr: 'ignore', env: { ...env, HAPPY_HOME_DIR: home, ...extra },
            }));
            try { return artifactTools((await client.listTools()).tools as ListedTool[]); } finally { await client.close(); }
        };
        expect(await spawnMcp({ HAPPY_SESSION_ID: 'term-session' })).toEqual(httpSnapshot);
        expect(await spawnMcp({})).toEqual([]);
        // A managed agent already has them from the happy server: not registered twice.
        expect(await spawnMcp({ HAPPY_SESSION_ID: 'term-session', HAPPY_MANAGED: '1' })).toEqual([]);
    }, 90_000);

    it('the CLI receipt line round-trips through the wire parser the Web uses', () => {
        expect(parseAgentArtifactCliReceipt('Published "x" v2 (HTML, 1 KB): http://w/artifacts/a\nartifact: 0f8fad5b-d9cb-469f-a165-70867728950e v2\n'))
            .toEqual({ artifactId: '0f8fad5b-d9cb-469f-a165-70867728950e', version: 2 });
    });
});
