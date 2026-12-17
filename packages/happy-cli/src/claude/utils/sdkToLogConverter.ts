/**
 * Converter from SDK message types to log format (RawJSONLines)
 * Transforms Claude SDK messages into the format expected by session logs
 */

import { randomUUID } from 'node:crypto'
import { execSync } from 'node:child_process'
import type {
    SDKMessage,
    SDKUserMessage,
    SDKAssistantMessage,
    SDKSystemMessage,
    SDKResultMessage
} from '@/claude/sdk'
import type { RawJSONLines } from '@/claude/types'
import {
    isClaudeEdeOnlyResult,
    isClaudeInterruptSentinelContent,
    stripClaudeEdeDiagnosticErrors,
    stripClaudeEdeDiagnosticText,
} from './interruptNoise'

/**
 * Context for converting SDK messages to log format
 */
export interface ConversionContext {
    sessionId: string
    cwd: string
    version?: string
    gitBranch?: string
    parentUuid?: string | null
}

/**
 * Get current git branch for the working directory
 */
function getGitBranch(cwd: string): string | undefined {
    try {
        const branch = execSync('git rev-parse --abbrev-ref HEAD', {
            cwd,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore'],
            windowsHide: true,
        }).trim()
        return branch || undefined
    } catch {
        return undefined
    }
}

/**
 * SDK to Log converter class
 * Maintains state for parent-child relationships between messages
 */
export class SDKToLogConverter {
    private lastUuid: string | null = null
    private context: ConversionContext
    private responses?: Map<string, { approved: boolean, mode?: 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan', reason?: string }>
    private sidechainLastUUID = new Map<string, string>();
    private sawInterruptSentinel = false
    private sawEdeOnlyAssistantError = false
    private sawVisibleAssistantError = false

    constructor(
        context: Omit<ConversionContext, 'parentUuid'>,
        responses?: Map<string, { approved: boolean, mode?: 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan', reason?: string }>
    ) {
        this.context = {
            ...context,
            gitBranch: context.gitBranch ?? getGitBranch(context.cwd),
            version: context.version ?? process.env.npm_package_version ?? '0.0.0',
            parentUuid: null
        }
        this.responses = responses
    }

    /**
     * Update session ID (for when session changes during resume)
     */
    updateSessionId(sessionId: string): void {
        this.context.sessionId = sessionId
    }

    /**
     * Reset parent chain (useful when starting new conversation)
     */
    resetParentChain(): void {
        this.lastUuid = null
        this.context.parentUuid = null
    }

    /** Drop per-query markers that must never leak into the next SDK query. */
    resetTransientState(): void {
        this.sawInterruptSentinel = false
        this.sawEdeOnlyAssistantError = false
        this.sawVisibleAssistantError = false
    }

    /**
     * Convert SDK message to log format
     */
    convert(sdkMessage: SDKMessage): RawJSONLines | null {
        const uuid = randomUUID()
        const timestamp = new Date().toISOString()
        let parentUuid = this.lastUuid;
        let isSidechain = false;
        const parentToolUseId = (sdkMessage as any).parent_tool_use_id as string | null | undefined;
        if (parentToolUseId) {
            isSidechain = true;
            parentUuid = this.sidechainLastUUID.get(parentToolUseId) ?? null;
            this.sidechainLastUUID.set(parentToolUseId, uuid);
        }
        const baseFields = {
            parentUuid: parentUuid,
            isSidechain: isSidechain,
            userType: 'external' as const,
            cwd: this.context.cwd,
            sessionId: this.context.sessionId,
            version: this.context.version,
            gitBranch: this.context.gitBranch,
            uuid,
            timestamp
        }

        let logMessage: RawJSONLines | null = null

        // B-631: Claude Code's per-command queue bookkeeping (`command_uuid` +
        // state) is a top-level type the SDK union does not declare, so it used
        // to fall through `default` and be persisted verbatim. claudeRemote
        // reads it off the stream before this converter runs
        // (claudeCommandLifecycle.ts); it is not transcript content.
        if ((sdkMessage as { type: string }).type === 'command_lifecycle') return null

        switch (sdkMessage.type) {
            case 'user': {
                const userMsg = sdkMessage as SDKUserMessage
                if (isClaudeInterruptSentinelContent(userMsg.message.content)) {
                    this.sawInterruptSentinel = true
                    return null
                }
                // The SDK marks context-only injections (e.g. Skill tool
                // feeding the skill body back into the conversation) as
                // `isSynthetic: true` in memory; on disk claude writes the
                // equivalent flag as `isMeta`. The downstream mapper and
                // happy-app both already short-circuit on `isMeta`, so
                // forward the same signal whichever shape we received.
                const meta = (userMsg as any).isSynthetic === true || (userMsg as any).isMeta === true
                logMessage = {
                    ...baseFields,
                    type: 'user',
                    message: userMsg.message as any,
                    ...(userMsg.parent_tool_use_id ? { parent_tool_use_id: userMsg.parent_tool_use_id } : {}),
                    ...(meta ? { isMeta: true } : {}),
                    // B-260-P2: structured tool output (Agent/Task final report +
                    // run totals, or the `async_launched` stub marker) and the
                    // message origin (task-notification). Both are consumed by
                    // sessionProtocolMapper; the raw-line schema is passthrough.
                    ...((userMsg as any).tool_use_result !== undefined ? { tool_use_result: (userMsg as any).tool_use_result } : {}),
                    ...((userMsg as any).origin ? { origin: (userMsg as any).origin } : {}),
                }

                // Check if this is a tool result and add mode if available
                if (Array.isArray(userMsg.message.content)) {
                    for (const content of userMsg.message.content) {
                        if (content.type === 'tool_result' && content.tool_use_id && this.responses?.has(content.tool_use_id)) {
                            const response = this.responses.get(content.tool_use_id)
                            if (response?.mode) {
                                (logMessage as any).mode = response.mode
                            }
                        }
                    }
                } else if (typeof userMsg.message.content === 'string') {
                    // Simple string content, no tool result
                }
                break
            }

            case 'assistant': {
                const assistantMsg = sdkMessage as SDKAssistantMessage
                const assistantError = stripClaudeEdeDiagnosticText(assistantMsg.error)
                if (typeof assistantMsg.error === 'string' && assistantMsg.error.trim() && !assistantError) {
                    this.sawEdeOnlyAssistantError = true
                } else if (assistantError) {
                    this.sawVisibleAssistantError = true
                }
                logMessage = {
                    ...baseFields,
                    type: 'assistant',
                    message: assistantMsg.message as any,
                    // Assistant messages often have additional fields
                    requestId: (assistantMsg as any).requestId,
                    ...((assistantMsg as any).isCompactSummary ? { isCompactSummary: true } : {}),
                    ...(assistantMsg.parent_tool_use_id ? { parent_tool_use_id: assistantMsg.parent_tool_use_id } : {}),
                    ...(assistantError ? { error: assistantError } : {}),
                }
                // if (assistantMsg.message.content && Array.isArray(assistantMsg.message.content)) {
                //     for (const content of assistantMsg.message.content) {
                //         if (content.type === 'tool_use' && content.id) {
                //             this.sidechainLastUUID.set(content.id, uuid);
                //         }
                //     }
                // }
                break
            }

            case 'system': {
                const systemMsg = sdkMessage as SDKSystemMessage

                // System messages with subtype 'init' might update session ID
                if (systemMsg.subtype === 'init' && systemMsg.session_id) {
                    this.updateSessionId(systemMsg.session_id)
                }

                // System messages are typically not sent to logs
                // but we can convert them if needed
                logMessage = {
                    ...baseFields,
                    type: 'system',
                    subtype: systemMsg.subtype,
                    model: systemMsg.model,
                    tools: systemMsg.tools,
                    // Include all other fields
                    ...(systemMsg as any)
                }
                break
            }

            case 'result': {
                // Result messages mark turn completion. We forward the
                // per-turn metadata (cost / duration / turn count / cumulative
                // usage) so the app can render it at the end of the turn.
                // SDKResultSuccess additionally carries a `result` string.
                const resultMsg = sdkMessage as SDKResultMessage
                const visibleErrors = stripClaudeEdeDiagnosticErrors(
                    'errors' in resultMsg ? resultMsg.errors : undefined,
                )
                const interruptionSignal = this.sawInterruptSentinel
                    || this.sawEdeOnlyAssistantError
                    || isClaudeEdeOnlyResult(resultMsg)
                // A real adjacent failure always wins. EDE is only a clean
                // cancellation signal when it is the complete error payload.
                const interrupted = interruptionSignal
                    && !this.sawVisibleAssistantError
                    && visibleErrors.length === 0
                this.sawInterruptSentinel = false
                this.sawEdeOnlyAssistantError = false
                this.sawVisibleAssistantError = false
                logMessage = {
                    ...baseFields,
                    type: 'result',
                    subtype: resultMsg.subtype,
                    is_error: resultMsg.is_error,
                    ...(('result' in resultMsg && typeof resultMsg.result === 'string') ? { result: resultMsg.result } : {}),
                    total_cost_usd: resultMsg.total_cost_usd,
                    duration_ms: resultMsg.duration_ms,
                    num_turns: resultMsg.num_turns,
                    usage: resultMsg.usage as any,
                    ...('modelUsage' in resultMsg && resultMsg.modelUsage ? { modelUsage: resultMsg.modelUsage } : {}),
                    ...(visibleErrors.length > 0 ? { errors: visibleErrors } : {}),
                    ...('terminal_reason' in resultMsg && resultMsg.terminal_reason
                        ? { terminal_reason: resultMsg.terminal_reason }
                        : {}),
                    ...(interrupted ? { interrupted: true } : {}),
                } as any
                break
            }

            // These SDK lifecycle/advisory frames are intentionally not part
            // of the persisted Claude transcript. Enumerating them keeps SDK
            // upgrades type-visible instead of silently passing new frames
            // through as conversation messages.
            case 'stream_event':
            case 'tool_progress':
            case 'auth_status':
            case 'tool_use_summary':
            case 'rate_limit_event':
            case 'prompt_suggestion':
            case 'conversation_reset':
                return null

            default: {
                const exhaustive: never = sdkMessage
                return exhaustive
            }
        }

        // Update last UUID for parent tracking. Skip summary and result
        // messages — they are terminal/meta records, not conversation content,
        // and should not become the parent of the next message.
        if (logMessage && logMessage.type !== 'summary' && logMessage.type !== 'result') {
            this.lastUuid = uuid
        }

        return logMessage
    }

    /**
     * Convert multiple SDK messages to log format
     */
    convertMany(sdkMessages: SDKMessage[]): RawJSONLines[] {
        return sdkMessages
            .map(msg => this.convert(msg))
            .filter((msg): msg is RawJSONLines => msg !== null)
    }

    /**
     * Convert a simple string content to a sidechain user message
     * Used for Task tool sub-agent prompts
     */
    convertSidechainUserMessage(toolUseId: string, content: string): RawJSONLines {
        const uuid = randomUUID()
        const timestamp = new Date().toISOString()
        this.sidechainLastUUID.set(toolUseId, uuid);
        return {
            parentUuid: null,
            isSidechain: true,
            parent_tool_use_id: toolUseId,
            userType: 'external' as const,
            cwd: this.context.cwd,
            sessionId: this.context.sessionId,
            version: this.context.version,
            gitBranch: this.context.gitBranch,
            type: 'user',
            message: {
                role: 'user',
                content: content
            },
            uuid,
            timestamp
        }
    }

    /**
     * Generate an interrupted tool result message
     * Used when a tool call is interrupted by the user
     * @param toolUseId - The ID of the tool that was interrupted
     * @param parentToolUseId - Optional parent tool ID if this is a sidechain tool
     */
    generateInterruptedToolResult(toolUseId: string, parentToolUseId?: string | null): RawJSONLines {
        const uuid = randomUUID()
        const timestamp = new Date().toISOString()
        const errorMessage = "[Request interrupted by user for tool use]"
        
        // Determine if this is a sidechain and get parent UUID
        let isSidechain = false
        let parentUuid: string | null = this.lastUuid
        
        if (parentToolUseId) {
            isSidechain = true
            // Look up the parent tool's UUID
            parentUuid = this.sidechainLastUUID.get(parentToolUseId) ?? null
            // Track this tool in the sidechain map
            this.sidechainLastUUID.set(parentToolUseId, uuid)
        }
        
        const logMessage: RawJSONLines = {
            type: 'user',
            isSidechain: isSidechain,
            ...(parentToolUseId ? { parent_tool_use_id: parentToolUseId } : {}),
            uuid,
            message: {
                role: 'user',
                content: [
                    {
                        type: 'tool_result',
                        content: errorMessage,
                        is_error: true,
                        tool_use_id: toolUseId
                    }
                ]
            },
            parentUuid: parentUuid,
            userType: 'external' as const,
            cwd: this.context.cwd,
            sessionId: this.context.sessionId,
            version: this.context.version,
            gitBranch: this.context.gitBranch,
            timestamp,
            toolUseResult: `Error: ${errorMessage}`
        } as any
        
        // Update last UUID for tracking
        this.lastUuid = uuid
        
        return logMessage
    }
}

/**
 * Convenience function for one-off conversions
 */
export function convertSDKToLog(
    sdkMessage: SDKMessage,
    context: Omit<ConversionContext, 'parentUuid'>,
    responses?: Map<string, { approved: boolean, mode?: 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan', reason?: string }>
): RawJSONLines | null {
    const converter = new SDKToLogConverter(context, responses)
    return converter.convert(sdkMessage)
}
