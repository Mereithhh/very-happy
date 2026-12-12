/**
 * Happy MCP STDIO Bridge (B-1046 Dynamic Proxy)
 *
 * Transparent STDIO-to-StreamableHTTP MCP proxy that dynamically forwards
 * `tools/list` and `tools/call` to the owning session's in-process Happy HTTP
 * MCP server (`startHappyServer.ts`).
 *
 * Every non-Claude harness (Codex, Gemini, Agy, DSH, OpenCode) therefore
 * receives 100% tool parity — including Global Context, Org Rooms, Handoffs,
 * `request_human`, `owner_board_*`, Teams, Automations, Projects, Issues,
 * Artifacts, and Wrapup — with zero manual schema duplication or drift.
 *
 * Configure target HTTP MCP URL via `--url <http://127.0.0.1:PORT>` or env var
 * `HAPPY_HTTP_MCP_URL`. Never write to stdout (reserved for MCP JSON-RPC).
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

function parseArgs(argv: string[]): { url: string | null } {
  let url: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--url' && i + 1 < argv.length) {
      url = argv[i + 1];
      i++;
    }
  }
  return { url };
}

async function main() {
  const { url: urlFromArgs } = parseArgs(process.argv.slice(2));
  const baseUrl = urlFromArgs || process.env.HAPPY_HTTP_MCP_URL || '';

  if (!baseUrl) {
    process.stderr.write(
      '[happy-mcp] Missing target URL. Set HAPPY_HTTP_MCP_URL or pass --url <http://127.0.0.1:PORT>\n'
    );
    process.exit(2);
  }

  let httpClient: Client | null = null;
  let connecting: Promise<Client> | null = null;

  async function ensureHttpClient(): Promise<Client> {
    if (httpClient) return httpClient;
    if (connecting) return connecting;
    connecting = (async () => {
      const client = new Client(
        { name: 'happy-stdio-bridge', version: '2.0.0' },
        { capabilities: {} }
      );
      const transport = new StreamableHTTPClientTransport(new URL(baseUrl));
      await client.connect(transport);
      httpClient = client;
      return client;
    })().finally(() => {
      connecting = null;
    });
    return connecting;
  }

  const server = new Server(
    { name: 'Very Happy Tools', version: '2.0.0' },
    { capabilities: { tools: {} } }
  );

  server.setRequestHandler(ListToolsRequestSchema, async (request) => {
    try {
      const client = await ensureHttpClient();
      const result = await client.listTools(request.params);
      return {
        tools: result.tools,
        ...(result.nextCursor ? { nextCursor: result.nextCursor } : {}),
      };
    } catch (error) {
      // Reset cached client on transport error so next request can reconnect
      httpClient = null;
      process.stderr.write(
        `[happy-mcp] tools/list failed: ${error instanceof Error ? error.message : String(error)}\n`
      );
      throw error;
    }
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    try {
      const client = await ensureHttpClient();
      const response = await client.callTool({
        name,
        arguments: (args ?? {}) as Record<string, unknown>,
      });
      return response as any;
    } catch (error) {
      httpClient = null;
      return {
        content: [
          {
            type: 'text',
            text: `Failed to execute tool "${name}": ${error instanceof Error ? error.message : String(error)}`,
          },
        ],
        isError: true,
      };
    }
  });

  const stdio = new StdioServerTransport();
  await server.connect(stdio);
}

main().catch((err) => {
  try {
    process.stderr.write(`[happy-mcp] Fatal: ${err instanceof Error ? err.message : String(err)}\n`);
  } finally {
    process.exit(1);
  }
});
