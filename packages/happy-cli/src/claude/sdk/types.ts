/**
 * Type definitions for Claude Code SDK integration
 * Re-exports from official @anthropic-ai/claude-agent-sdk with adapter types
 */

// Re-export message types from official SDK
export type {
    SDKMessage,
    SDKUserMessage,
    SDKAssistantMessage,
    SDKSystemMessage,
    SDKResultMessage,
    PermissionResult,
    PermissionUpdate,
    CanUseTool,
    ElicitationRequest,
    ElicitationResult,
    OnElicitation,
    OnUserDialog,
    UserDialogRequest,
    UserDialogResult,
} from '@anthropic-ai/claude-agent-sdk'

// Re-export AbortError class
export { AbortError } from '@anthropic-ai/claude-agent-sdk'

// Alias for backward compatibility
import type { CanUseTool } from '@anthropic-ai/claude-agent-sdk'
export type CanCallToolCallback = CanUseTool

/**
 * Adapter type for query options.
 * Maps to official SDK's Options type but preserves existing field names
 * used throughout the codebase. The query() wrapper handles the translation.
 */
export interface QueryOptions {
    abort?: AbortSignal
    /** B-634 ①: the Claude Code child's pid (SDK `onProcessSpawned`, untyped in 0.3.296). */
    onProcessSpawned?: (pid: number) => void
    allowedTools?: string[]
    useClaudeCodePreset?: boolean
    appendSystemPrompt?: string
    customSystemPrompt?: string
    cwd?: string
    additionalDirectories?: string[]
    disallowedTools?: string[]
    /** B-916c: SDK hook callbacks (main agent gate 1 uses PreToolUse). */
    hooks?: import('@anthropic-ai/claude-agent-sdk').Options['hooks']
    maxTurns?: number
    mcpServers?: Record<string, unknown>
    permissionMode?: 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan' | 'auto' | 'dontAsk'
    allowDangerouslySkipPermissions?: boolean
    continue?: boolean
    resume?: string
    model?: string
    fallbackModel?: string
    strictMcpConfig?: boolean
    canCallTool?: CanCallToolCallback
    onElicitation?: import('@anthropic-ai/claude-agent-sdk').OnElicitation
    onUserDialog?: import('@anthropic-ai/claude-agent-sdk').OnUserDialog
    supportedDialogKinds?: string[]
    /** Path to a settings JSON file to pass to Claude via --settings */
    settingsPath?: string
    /** B-1015: Optional path to host Claude Code binary (omit = SDK bundled binary). */
    pathToClaudeCodeExecutable?: string
    /** B-1015: Custom main agent name (--agent). */
    agent?: string
    /** B-1015: Programmatic custom subagents (--agents). */
    agents?: import('@anthropic-ai/claude-agent-sdk').Options['agents']
    /** B-1015: Session-scoped plugins (--plugin-dir). */
    plugins?: import('@anthropic-ai/claude-agent-sdk').Options['plugins']
    /** B-1015: Native SDK sandbox settings (replaces fake-sandbox bypassPermissions in Remote). */
    sandbox?: import('@anthropic-ai/claude-agent-sdk').Options['sandbox']
    /** B-1015: Beta headers (--betas). */
    betas?: import('@anthropic-ai/claude-agent-sdk').Options['betas']
    /** B-1015: Thinking config (adaptive / enabled / disabled). */
    thinking?: import('@anthropic-ai/claude-agent-sdk').Options['thinking']
    maxThinkingTokens?: number
    maxBudgetUsd?: number
    /** B-1015: Periodic AI progress summaries for running subagents (default true). */
    agentProgressSummaries?: boolean
    /** B-1015: Emit hook lifecycle events (hook_started / hook_progress / hook_response). */
    includeHookEvents?: boolean
    /** B-1015: Extra CLI flags merged with replay-user-messages (e.g. chrome, worktree). */
    extraArgs?: Record<string, string | null>
    /**
     * Effort level passed straight through to the Claude Agent SDK option
     * of the same name — controls how much thinking/reasoning Claude
     * applies on each turn ('low' | 'medium' | 'high' | 'xhigh' | 'max').
     * 'xhigh' is supported on the newest Opus generation (e.g. Opus 4.8);
     * the SDK silently downgrades it to 'high' on models without it.
     */
    effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max'
    /**
     * With `resume`: derive a NEW session id instead of appending to the
     * resumed one. Used by side questions (B-283) so a fork sees the main
     * conversation's context without ever writing to its transcript.
     */
    forkSession?: boolean
    /** `[]` disables every built-in tool (side questions must not act). */
    tools?: string[]
    /** `false` keeps the fork out of ~/.claude/projects (no JSONL, not resumable). */
    persistSession?: boolean
    /** Emit `stream_event` partials (token-level text deltas). */
    includePartialMessages?: boolean
    /**
     * Extra environment for the spawned Claude, layered over the wrapper's
     * process.env (e.g. the session's `--claude-env` values, which in local
     * mode only ever reached the main Claude's spawn env).
     */
    env?: Record<string, string>
}

/**
 * Query prompt types
 */
import type { SDKUserMessage as _SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
export type QueryPrompt = string | AsyncIterable<_SDKUserMessage>
