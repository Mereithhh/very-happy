import { strict as assert } from 'node:assert';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { PI_TEAMS_EXTENSION } from '../happy-cli/src/teams/resources';

type Args = Record<string, unknown>;
type Block = { type: string; text?: string; data?: string; mimeType?: string };
type PiTool = { name: string; parameters: unknown; execute(id: string, args: Args): Promise<{content: Block[]}> };

// Load the same generated extension used by native Pi and pi-acp. Only the
// registration surface is a stand-in. All traffic goes to the live session MCP.
async function loadPi(url: string, dir: string) {
    await mkdir(dir, { recursive: true });
    const file = join(dir, 'pi-bridge.mjs');
    await writeFile(file, PI_TEAMS_EXTENSION, { flag: 'wx' });
    const { default: install } = await import(pathToFileURL(file).href);
    const affected = ['HAPPY_MCP_URL', 'HAPPY_CONTEXT_USAGE_URL', 'HAPPY_PI_STEER_URL', 'HAPPY_PI_TAGGED_PROVIDERS'];
    const previous = affected.map(name => [name, process.env[name]] as const);
    let browser: PiTool | undefined;
    try {
        for (const name of affected) delete process.env[name];
        process.env.HAPPY_MCP_URL = url;
        await install({ on() {}, registerTool(tool: PiTool) { if (tool.name === 'browser') browser = tool; } });
    } finally {
        for (const [name, value] of previous) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
    }
    assert.ok(browser, 'Pi must register the browser tool');
    return browser;
}

// A terminal session ID alone must never give an independent MCP process
// access to the managed session's in-memory browser connection.
async function checkTerminal(cwd: string, dir: string) {
    const terminal = new Client({ name: 'browser-terminal-smoke', version: '1' });
    try {
        await terminal.connect(new StdioClientTransport({
            command: process.execPath, cwd, stderr: 'ignore',
            args: ['--import', 'tsx', join(cwd, 'src/index.ts'), 'mcp'],
            env: { HAPPY_SESSION_ID: 'chat', HAPPY_HOME_DIR: join(dir, 'terminal-home') },
        }));
        const { tools } = await terminal.listTools();
        assert.ok(tools.length > 0, 'standalone MCP must be running');
        assert.ok(!tools.some(t => t.name === 'browser'));
    } finally {
        await terminal.close();
    }
}

export async function harnessSmoke(http: Client, url: string, dir: string) {
    const pi = await loadPi(url, dir);
    const stdio = new Client({ name: 'browser-stdio-smoke', version: '1' });
    const cwd = fileURLToPath(new URL('../happy-cli/', import.meta.url));
    await stdio.connect(new StdioClientTransport({
        command: process.execPath, cwd, stderr: 'ignore',
        args: ['--import', 'tsx', join(cwd, 'src/codex/happyMcpStdioBridge.ts'), '--url', url],
    }));
    const clients = [http, stdio];
    const call = (client: Client, args: Args) => client.callTool({ name: 'browser', arguments: args });
    return {
        async denied() {
            for (const client of clients) {
                const tool = (await client.listTools()).tools.find(t => t.name === 'browser');
                assert.ok(tool);
                assert.deepEqual(tool.inputSchema, pi.parameters);
                const result = await call(client, { action: 'tabs' });
                assert.equal(result.isError, true);
                assert.match((result.content as Block[])[0].text!, /No connected/);
                assert.equal(result.structuredContent, undefined);
            }
            await assert.rejects(pi.execute('denied', { action: 'tabs' }), /No connected/);
        },
        async connected(tab: number) {
            await checkTerminal(cwd, dir);
            for (const action of ['tabs', 'console', 'network']) {
                const args = action === 'tabs' ? { action } : { action, tab };
                for (const client of clients) {
                    const result = await call(client, args);
                    const items = JSON.parse((result.content as Block[])[0].text!);
                    assert.ok(Array.isArray(items));
                    // Gemini CLI would otherwise infer a top-level array and fail MCP validation.
                    assert.deepEqual(result.structuredContent, { [action]: items });
                    if (action === 'tabs') assert.deepEqual(items.map(item => item.tab), [tab]);
                }
                const result = await pi.execute(action, args);
                assert.ok(Array.isArray(JSON.parse(result.content[0].text!)));
            }
            const capture = { action: 'screenshot', tab };
            const responses: Block[][] = [];
            for (const client of clients) responses.push((await call(client, capture)).content as Block[]);
            responses.push((await pi.execute('image', capture)).content);
            for (const [image] of responses) {
                assert.equal(image.type, 'image');
                assert.equal(image.mimeType, 'image/jpeg');
                assert.equal(Buffer.from(image.data!, 'base64').readUInt16BE(0), 0xffd8);
            }
        },
        close: () => stdio.close(),
    };
}
