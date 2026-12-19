/**
 * Codex Permission Handler
 *
 * Handles tool permission requests and responses for Codex sessions.
 * Extends BasePermissionHandler with Codex-specific configuration.
 */

import { logger } from "@/ui/logger";
import { ApiSessionClient } from "@/api/apiSession";
import type { AgentState } from "@/api/types";
import {
    BasePermissionHandler,
    PermissionResult,
    PendingRequest
} from '@/utils/BasePermissionHandler';
import { BrowserActionSchema } from '@slopus/happy-wire';
import { isSafeHappyMcpTool } from '@/utils/safeHappyMcpTools';

// Re-export types for backwards compatibility
export type { PermissionResult, PendingRequest };

/** The `mcpServers` key runCodex registers the Very Happy bridge under. */
export const HAPPY_MCP_SERVER_NAME = 'happy';

/**
 * Codex-specific permission handler.
 */
export class CodexPermissionHandler extends BasePermissionHandler {
    // Exact tool names that should always be auto-approved. Include the bare
    // form (used by Codex elicitation messages like `tool "change_title"`)
    // and the MCP-qualified form for defense in depth. A BARE name (and an ID
    // prefix) only counts when the request comes from our own server: any
    // other MCP server may expose a tool with the same name.
    // B-556: report_progress only writes this session's own board line (same
    // trust as change_title); an approval prompt per report would park the
    // session in "waiting for you" at every milestone.
    private static readonly ALWAYS_AUTO_APPROVE_NAMES: ReadonlySet<string> = new Set([
        'change_title',
        'mcp__happy__change_title',
        'report_progress',
        'mcp__happy__report_progress',
    ]);

    // Tool-call IDs that should auto-approve when they exactly match one of
    // these values or start with `<name>-` (e.g. `change_title-1765385846663`).
    // Substring matching was a bypass vector — any tool whose ID happened to
    // contain `change_title` as a substring would be silently approved.
    private static readonly ALWAYS_AUTO_APPROVE_ID_PREFIXES: readonly string[] = [
        'change_title',
        'report_progress',
    ];

    private browserScope?: () => symbol | undefined;
    private approvedBrowser?: symbol;

    setBrowserApprovalScope(scope: () => symbol | undefined): void {
        this.browserScope = scope;
        this.approvedBrowser = undefined;
    }

    constructor(session: ApiSessionClient) {
        super(session);
    }

    protected getLogPrefix(): string {
        return '[Codex]';
    }

    private shouldAutoApprove(toolName: string, toolCallId: string, serverName?: string): boolean {
        if (isSafeHappyMcpTool(toolName, { toolCallId, serverName, requireServerMatch: true })) {
            return true;
        }
        if (toolName.startsWith(`mcp__${HAPPY_MCP_SERVER_NAME}__`)) {
            return CodexPermissionHandler.ALWAYS_AUTO_APPROVE_NAMES.has(toolName);
        }
        if (serverName !== HAPPY_MCP_SERVER_NAME) return false;
        if (CodexPermissionHandler.ALWAYS_AUTO_APPROVE_NAMES.has(toolName)) {
            return true;
        }

        for (const prefix of CodexPermissionHandler.ALWAYS_AUTO_APPROVE_ID_PREFIXES) {
            if (toolCallId === prefix || toolCallId.startsWith(`${prefix}-`)) {
                return true;
            }
        }

        return false;
    }

    /**
     * Handle a tool permission request
     * @param toolCallId - The unique ID of the tool call
     * @param toolName - The name of the tool being called
     * @param input - The input parameters for the tool
     * @param serverName - MCP server of an elicitation (`mcpServer/elicitation/request`); undefined for exec/patch
     * @returns Promise resolving to permission result
     */
    async handleToolCall(
        toolCallId: string,
        toolName: string,
        input: unknown,
        serverName?: string,
    ): Promise<PermissionResult> {
        // Codex MCP elicitation maps both kinds of approval to "accept". Honor an
        // explicit session choice locally, only until this specific grant ends.
        const browser = serverName === HAPPY_MCP_SERVER_NAME && toolName === 'browser'
            && BrowserActionSchema.safeParse(input).success;
        const scope = browser ? this.browserScope?.() : undefined;
        if ((scope && scope === this.approvedBrowser) || this.shouldAutoApprove(toolName, toolCallId, serverName)) {
            logger.debug(`${this.getLogPrefix()} Auto-approving tool ${toolName} (${toolCallId})`);

            this.session.updateAgentState((currentState) => ({
                ...currentState,
                completedRequests: {
                    ...currentState.completedRequests,
                    [toolCallId]: {
                        tool: toolName,
                        arguments: input,
                        createdAt: Date.now(),
                        completedAt: Date.now(),
                        status: 'approved',
                        decision: 'approved',
                    },
                },
            } satisfies AgentState));

            return { decision: 'approved' };
        }

        const result = await new Promise<PermissionResult>((resolve, reject) => {
            // Store the pending request
            this.pendingRequests.set(toolCallId, {
                resolve,
                reject,
                toolName,
                input
            });

            // Update agent state with pending request
            this.addPendingRequestToState(toolCallId, toolName, input);

            logger.debug(`${this.getLogPrefix()} Permission request sent for tool: ${toolName} (${toolCallId})`);
        });
        if (browser && (result.decision === 'approved_for_session' || result.decision === 'approved')) {
            if (scope !== this.browserScope?.()) return { decision: 'denied' };
            if (scope && result.decision === 'approved_for_session') this.approvedBrowser = scope;
        }
        return result;
    }
}
