/**
 * B-1015..B-1018: Native runner parity capabilities and shared constants
 * (specs/2026-12-native-runner-parity.md).
 *
 * All capabilities are advertised on `session.metadata.capabilities` so Web
 * gates new controls per-session rather than by machine CLI version (AGENTS #14).
 */

/** B-1015: Claude wrapper supports `auto`/`dontAsk` permission modes, MCP profiles, and native SDK options. */
export const CLAUDE_NATIVE_MODES_CAPABILITY = 'claude-native-modes-v1';

/** B-1016: Codex wrapper consumes v2 deltas/items, `requestUserInput`, child controls, `plan`, `fast`, `/review`. */
export const CODEX_V2_PARITY_CAPABILITY = 'codex-v2-parity-v1';

/** B-1017: pi session runs directly over native `pi --mode rpc` (4 permission modes, `max` thinking, fork/tree, real usage, image steer, extension UI). */
export const PI_RPC_CAPABILITY = 'pi-rpc-v1';

/** B-1018: dynamic worktree tracking (`EnterWorktree`/`ExitWorktree`) + worktree merge/rebase RPCs. */
export const WORKTREE_DYNAMIC_CAPABILITY = 'worktree-dynamic-v1';

/** B-1030: Antigravity CLI (`agy`) native parity (5 permission modes, 1M usage meter, image/file attachments, auto title sync, native checklist/subagent cards). */
export const AGY_NATIVE_PARITY_CAPABILITY = 'agy-native-parity-v1';

export const AGY_PERMISSION_MODES = ['default', 'plan', 'acceptEdits', 'auto', 'bypassPermissions'] as const;
export type AgyPermissionMode = (typeof AGY_PERMISSION_MODES)[number];

export const CLAUDE_MCP_PROFILES = ['full', 'minimal', 'none'] as const;
export type ClaudeMcpProfile = (typeof CLAUDE_MCP_PROFILES)[number];

export function normalizeClaudeMcpProfile(value: unknown): ClaudeMcpProfile | undefined {
    if (value === 'full' || value === 'minimal' || value === 'none') return value;
    return undefined;
}

export const CODEX_SERVICE_TIERS = ['default', 'fast', 'flex'] as const;
export type CodexServiceTier = (typeof CODEX_SERVICE_TIERS)[number];

export function normalizeCodexServiceTier(value: unknown): CodexServiceTier | undefined {
    if (value === 'default' || value === 'fast' || value === 'flex') return value;
    return undefined;
}

export const CODEX_COLLABORATION_MODES = ['default', 'plan'] as const;
export type CodexCollaborationMode = (typeof CODEX_COLLABORATION_MODES)[number];

export function normalizeCodexCollaborationMode(value: unknown): CodexCollaborationMode | undefined {
    if (value === 'default' || value === 'plan') return value;
    return undefined;
}

export const TEAM_WORKTREE_MODES = ['new', 'none'] as const;
export type TeamWorktreeMode = (typeof TEAM_WORKTREE_MODES)[number];

export const PI_THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type PiThinkingLevel = (typeof PI_THINKING_LEVELS)[number];

export const PI_PERMISSION_MODES = ['default', 'acceptEdits', 'plan', 'bypassPermissions'] as const;
export type PiPermissionMode = (typeof PI_PERMISSION_MODES)[number];
