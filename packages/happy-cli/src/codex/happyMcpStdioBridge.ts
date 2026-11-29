import { registerTeamsTools, withRequiredSchema } from '@/teams/tools';
import { registerAutomationTools } from '@/automations/tools';
import { registerSessionPeerTools } from '@/sessions/peerTools';
import { registerIdleRestartTool, IDLE_RESTART_TOOL_NAME } from '@/sessions/idleRestartTool';
import { registerProjectTools } from '@/projects/tools';
import { registerIssueTools } from '@/issues/tools';
import { registerArtifactTools } from '@/artifacts/tools';
import { registerWrapupTools } from '@/wrapup/tools';
import { registerReportProgressTool } from '@/claude/utils/reportProgressTool';
import { REPORT_PROGRESS_TOOL_NAME } from '@/claude/utils/agentGuidance';
/**
 * Happy MCP STDIO Bridge
 *
 * Minimal STDIO MCP server exposing a single tool `change_title`.
 * On invocation it forwards the tool call to an existing Happy HTTP MCP server
 * using the StreamableHTTPClientTransport.
 *
 * Configure the target HTTP MCP URL via env var `HAPPY_HTTP_MCP_URL` or
 * via CLI flag `--url <http://127.0.0.1:PORT>`.
 *
 * Note: This process must not print to stdout as it would break MCP STDIO.
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { z } from 'zod';
import { CLIPBOARD_TOOL_DESCRIPTION, CLIPBOARD_TOOL_NAME, CLIPBOARD_TOOL_TITLE } from '@/clipboard/limits';
import { PREVIEW_DOWNLOAD_PARAM_DESCRIPTION, PREVIEW_TOOL_DESCRIPTION, PREVIEW_TOOL_NAME, PREVIEW_TOOL_TITLE } from '@/claude/utils/agentGuidance';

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
  // Resolve target HTTP MCP URL
  const { url: urlFromArgs } = parseArgs(process.argv.slice(2));
  const baseUrl = urlFromArgs || process.env.HAPPY_HTTP_MCP_URL || '';

  if (!baseUrl) {
    // Write to stderr; never stdout.
    process.stderr.write(
      '[happy-mcp] Missing target URL. Set HAPPY_HTTP_MCP_URL or pass --url <http://127.0.0.1:PORT>\n'
    );
    process.exit(2);
  }

  let httpClient: Client | null = null;

  async function ensureHttpClient(): Promise<Client> {
    if (httpClient) return httpClient;
    const client = new Client(
      { name: 'happy-stdio-bridge', version: '1.0.0' },
      { capabilities: {} }
    );

    const transport = new StreamableHTTPClientTransport(new URL(baseUrl));
    await client.connect(transport);
    httpClient = client;
    return client;
  }

  // Create STDIO MCP server
  const server = new McpServer({
    name: 'Very Happy Tools',
    version: '1.0.0',
  });

  // Register the single tool and forward to HTTP MCP
  server.registerTool(
    'change_title',
    {
      description: 'Change the title of the current chat session',
      title: 'Change Chat Title',
      inputSchema: {
        title: z.string().describe('The new title for the chat session'),
      },
    },
    async (args) => {
      try {
        const client = await ensureHttpClient();
        const response = await client.callTool({ name: 'change_title', arguments: args });
        // Pass-through response from HTTP server
        return response as any;
      } catch (error) {
        return {
          content: [
            { type: 'text', text: `Failed to change chat title: ${error instanceof Error ? error.message : String(error)}` },
          ],
          isError: true,
        };
      }
    }
  );

  // B-131: forward open_preview too. codex/gemini/acp sessions are happy-managed
  // sessions like any other, so they get the same user-facing tool surface; the
  // path denylist and the actual push both live on the HTTP MCP side.
  server.registerTool(
    PREVIEW_TOOL_NAME,
    {
      description: PREVIEW_TOOL_DESCRIPTION,
      title: PREVIEW_TOOL_TITLE,
      inputSchema: {
        path: z.string().describe('Absolute path (or ~/…) of the file to show the user'),
        mode: z.enum(['file', 'diff']).optional(),
        // B-562: must be declared here too — the SDK strips undeclared arguments
        // before they reach the forwarded callTool.
        download: z.boolean().optional().describe(PREVIEW_DOWNLOAD_PARAM_DESCRIPTION),
      },
    },
    async (args) => {
      try {
        const client = await ensureHttpClient();
        const response = await client.callTool({ name: PREVIEW_TOOL_NAME, arguments: args });
        return response as any;
      } catch (error) {
        return {
          content: [
            { type: 'text', text: `Failed to open preview: ${error instanceof Error ? error.message : String(error)}` },
          ],
          isError: true,
        };
      }
    }
  );

  // Forward copy_to_clipboard to the same per-session HTTP MCP (the session
  // process pushes the text to the user's web clients over its own socket).
  server.registerTool(
    CLIPBOARD_TOOL_NAME,
    {
      description: CLIPBOARD_TOOL_DESCRIPTION,
      title: CLIPBOARD_TOOL_TITLE,
      inputSchema: {
        text: z.string().describe("The text to copy to the user's clipboard"),
      },
    },
    async (args) => {
      try {
        const client = await ensureHttpClient();
        const response = await client.callTool({ name: CLIPBOARD_TOOL_NAME, arguments: args });
        return response as any;
      } catch (error) {
        return {
          content: [
            { type: 'text', text: `Failed to push to clipboard: ${error instanceof Error ? error.message : String(error)}` },
          ],
          isError: true,
        };
      }
    }
  );

  // Share the official schema, but execute in the owning HTTP session process.
  // The bridge must never bootstrap account authority or read a scope of its own.
  const forwardTeam = async (name: string, args: Record<string, unknown>) => {
    const response = await (await ensureHttpClient()).callTool({ name, arguments: args });
    const content = response.content as Array<{ type: string; text?: string }>;
    const text = content.filter(block => block.type === 'text').map(block => block.text ?? '').join('\n');
    if (response.isError) throw new Error(text || 'Teams operation failed');
    return JSON.parse(text);
  };
  registerTeamsTools(withRequiredSchema(server), undefined, {
    initialize: (input) => forwardTeam(input.teamId ? 'team_join' : 'team_create', input),
    // B-822: the raw view; the bridge's own team_inspect applies taskId / full / the compact view.
    inspect: () => forwardTeam('team_inspect', { full: true }),
    action: (action, requestId) => {
      const { type, ...args } = action;
      return forwardTeam(`team_${String(type).replaceAll('-', '_')}`, { ...args, requestId });
    },
  });
  // B-496: automation_* execute in the owning session process too (account
  // authority lives there); the bridge only forwards by name.
  registerAutomationTools(server, (name, args) => forwardTeam(name, args));
  // B-497: session peers execute in the owning session process too (it is the
  // identity the peer sees); the bridge only forwards by name.
  registerSessionPeerTools(server, (name, args) => forwardTeam(name, args));
  // B-645: project_* execute in the owning session process (it stamps the author); forwarded as text.
  registerProjectTools(server, async (name, args) => {
    const response = await (await ensureHttpClient()).callTool({ name, arguments: args });
    const content = response.content as Array<{ type: string; text?: string }>;
    const text = content.filter(block => block.type === 'text').map(block => block.text ?? '').join('\n');
    if (response.isError) throw new Error(text || 'Project request failed');
    return { text };
  });
  // B-911: request_idle_restart executes in the owning session process (the daemon matches its pid).
  registerIdleRestartTool(server, async () => {
    const response = await (await ensureHttpClient()).callTool({ name: IDLE_RESTART_TOOL_NAME, arguments: {} });
    const content = response.content as Array<{ type: string; text?: string }>;
    return { text: content.filter(block => block.type === 'text').map(block => block.text ?? '').join('\n'), isError: response.isError === true };
  });
  // B-874: issue_* execute in the owning session process (it stamps the session); forwarded as text,
  // the owner's `<code>: <sentence>` error text passes through unchanged.
  registerIssueTools(server, async (name, args) => {
    const response = await (await ensureHttpClient()).callTool({ name, arguments: args });
    const content = response.content as Array<{ type: string; text?: string }>;
    const text = content.filter(block => block.type === 'text').map(block => block.text ?? '').join('\n');
    if (response.isError) throw new Error(text || 'Issue request failed');
    return { text };
  });
  // B-994c: artifact_* execute in the owning session process (its session id, cwd and login);
  // the whole result is passed through so `structuredContent` (the Web card's receipt) survives.
  registerArtifactTools(server, async (name, args) => (await ensureHttpClient()).callTool({ name, arguments: args }) as any);
  // B-915: wrapup_report / handoff_send / session_wrapup / session_handoff execute in the
  // owning session process (it owns the running card and the archive); forwarded by name.
  registerWrapupTools(server, (name, args) => forwardTeam(name, args as Record<string, unknown>));
  // B-556: report_progress writes the owning session's metadata.board (throttle
  // included); the bridge only forwards by name, same schema as the HTTP server.
  registerReportProgressTool(server, async (args) => (await ensureHttpClient()).callTool({ name: REPORT_PROGRESS_TOOL_NAME, arguments: args }) as any);

  // Start STDIO transport
  const stdio = new StdioServerTransport();
  await server.connect(stdio);
}

// Start and surface fatal errors to stderr only
main().catch((err) => {
  try {
    process.stderr.write(`[happy-mcp] Fatal: ${err instanceof Error ? err.message : String(err)}\n`);
  } finally {
    process.exit(1);
  }
});
