/**
 * B-1046: Unified allowlist of read-only / non-destructive Happy MCP tools that
 * should be auto-approved across ALL harnesses (Claude, Codex, Gemini, Agy, Pi, DSH)
 * even in `plan` / `default` / `owner_gated` modes.
 *
 * All tools in this list either mutate only Very Happy's own session/room
 * metadata or perform read-only context/agent lookups; destructive filesystem
 * or shell tools are NEVER included here.
 */
export const SAFE_HAPPY_MCP_BARE_NAMES = [
    'change_title',
    'report_progress',
    'context_list',
    'context_read',
    'org_room_post',
    'org_room_status',
    'org_room_handoff',
    'team_agents_discover',
    'agent_handoff',
    'team_inspect',
] as const;

export const SAFE_HAPPY_MCP_BARE_SET: ReadonlySet<string> = new Set(SAFE_HAPPY_MCP_BARE_NAMES);

export const SAFE_HAPPY_MCP_QUALIFIED_SET: ReadonlySet<string> = new Set([
    ...SAFE_HAPPY_MCP_BARE_NAMES,
    ...SAFE_HAPPY_MCP_BARE_NAMES.map((n) => `happy__${n}`),
    ...SAFE_HAPPY_MCP_BARE_NAMES.map((n) => `mcp__happy__${n}`),
]);

/**
 * Returns true if `toolName` (or its ACP `toolCallId` prefix) is a safe Happy MCP tool.
 * When `requireServerMatch` is true (e.g. Codex elicitation where serverName is provided),
 * bare names only match if `serverName === 'happy'`.
 */
export function isSafeHappyMcpTool(
    toolName: string,
    opts?: { toolCallId?: string; serverName?: string; requireServerMatch?: boolean },
): boolean {
    if (toolName.startsWith('mcp__happy__') || toolName.startsWith('happy__')) {
        return SAFE_HAPPY_MCP_QUALIFIED_SET.has(toolName);
    }
    if (opts?.requireServerMatch && opts.serverName !== 'happy') {
        return false;
    }
    if (SAFE_HAPPY_MCP_BARE_SET.has(toolName)) {
        return true;
    }
    const callId = opts?.toolCallId;
    if (callId) {
        for (const name of SAFE_HAPPY_MCP_BARE_NAMES) {
            if (callId === name || callId.startsWith(`${name}-`)) {
                return true;
            }
        }
    }
    return false;
}
