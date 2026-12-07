import { describe, expect, it } from 'vitest';
import {
    AGY_NATIVE_PARITY_CAPABILITY,
    AGY_PERMISSION_MODES,
    CLAUDE_MCP_PROFILES,
    CLAUDE_NATIVE_MODES_CAPABILITY,
    CODEX_COLLABORATION_MODES,
    CODEX_SERVICE_TIERS,
    CODEX_V2_PARITY_CAPABILITY,
    PI_PERMISSION_MODES,
    PI_RPC_CAPABILITY,
    PI_THINKING_LEVELS,
    TEAM_WORKTREE_MODES,
    WORKTREE_DYNAMIC_CAPABILITY,
    normalizeClaudeMcpProfile,
    normalizeCodexCollaborationMode,
    normalizeCodexServiceTier,
} from './runnerParity';
import { MessageMetaSchema } from './messageMeta';
import { TeamActionSchema, TeamAssistantSchema } from './teams';

describe('runnerParity wire contracts (B-1015..B-1018, B-1030)', () => {
    it('exports stable capability identifiers and enums', () => {
        expect(CLAUDE_NATIVE_MODES_CAPABILITY).toBe('claude-native-modes-v1');
        expect(CODEX_V2_PARITY_CAPABILITY).toBe('codex-v2-parity-v1');
        expect(PI_RPC_CAPABILITY).toBe('pi-rpc-v1');
        expect(WORKTREE_DYNAMIC_CAPABILITY).toBe('worktree-dynamic-v1');
        expect(AGY_NATIVE_PARITY_CAPABILITY).toBe('agy-native-parity-v1');
        expect(AGY_PERMISSION_MODES).toEqual(['default', 'plan', 'acceptEdits', 'auto', 'bypassPermissions']);
        expect(TeamAssistantSchema.parse('agy')).toBe('agy');
        expect(CLAUDE_MCP_PROFILES).toEqual(['full', 'minimal', 'none']);
        expect(CODEX_SERVICE_TIERS).toEqual(['default', 'fast', 'flex']);
        expect(CODEX_COLLABORATION_MODES).toEqual(['default', 'plan']);
        expect(TEAM_WORKTREE_MODES).toEqual(['new', 'none']);
        expect(PI_THINKING_LEVELS).toContain('max');
        expect(PI_PERMISSION_MODES).toEqual(['default', 'acceptEdits', 'plan', 'bypassPermissions']);
    });

    it('normalizes optional mode values safely', () => {
        expect(normalizeClaudeMcpProfile('minimal')).toBe('minimal');
        expect(normalizeClaudeMcpProfile('unknown')).toBeUndefined();
        expect(normalizeCodexServiceTier('fast')).toBe('fast');
        expect(normalizeCodexServiceTier('turbo')).toBeUndefined();
        expect(normalizeCodexCollaborationMode('plan')).toBe('plan');
        expect(normalizeCodexCollaborationMode('other')).toBeUndefined();
    });

    it('MessageMetaSchema accepts new optional parity fields and Claude native permission modes', () => {
        const parsed = MessageMetaSchema.parse({
            permissionMode: 'auto',
            effort: 'xhigh',
            serviceTier: 'fast',
            codexCollaborationMode: 'plan',
            mcpProfile: 'minimal',
            additionalDirectories: ['/tmp/extra'],
        });
        expect(parsed.permissionMode).toBe('auto');
        expect(parsed.effort).toBe('xhigh');
        expect(parsed.serviceTier).toBe('fast');
        expect(parsed.codexCollaborationMode).toBe('plan');
        expect(parsed.mcpProfile).toBe('minimal');
        expect(parsed.additionalDirectories).toEqual(['/tmp/extra']);
        expect(MessageMetaSchema.parse({ permissionMode: 'dontAsk' }).permissionMode).toBe('dontAsk');
        expect(MessageMetaSchema.parse({}).serviceTier).toBeUndefined();
    });

    it('TeamActionSchema delegate accepts optional effort, permissionMode, worktreeMode, and baseBranch', () => {
        const parsed = TeamActionSchema.parse({
            type: 'delegate',
            goal: 'Review auth',
            acceptance: ['No regressions'],
            effort: 'high',
            permissionMode: 'default',
            worktreeMode: 'none',
            baseBranch: 'release/v2',
        });
        expect(parsed.type).toBe('delegate');
        if (parsed.type === 'delegate') {
            expect(parsed.effort).toBe('high');
            expect(parsed.permissionMode).toBe('default');
            expect(parsed.worktreeMode).toBe('none');
            expect(parsed.baseBranch).toBe('release/v2');
        }
    });
});
