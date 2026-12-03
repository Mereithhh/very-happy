import { describe, expect, it } from 'vitest';
import {
    CLAUDE_NATIVE_MODES_CAPABILITY,
    CODEX_V2_PARITY_CAPABILITY,
    PI_RPC_CAPABILITY,
} from '@slopus/happy-wire';
import { normalizeClaudeOutboundMode } from './permissionModeOutbound';
import { resolveMessageModeMeta } from './messageMeta';
import { getAvailablePermissionModes, getClaudePermissionModes, getPiPermissionModes } from '@/components/modelModeOptions';
import { buildCommandItems, NATIVE_UNLOCKABLE_COMMANDS } from './suggestionCommandItems';
import { compactSupport } from '@/screens/session/compactCommand';
import { PI_THINKING_LEVELS } from './piModelTable';

const t = (key: string) => key;

describe('B-1018 runner native parity web capability gates', () => {
    it('gates Claude auto and dontAsk on claude-native-modes-v1 (zero regression for old CLIs)', () => {
        // Without capability: legacy 4 modes, outbound auto/dontAsk normalized to default
        expect(getClaudePermissionModes(t as any).map((m) => m.key)).toEqual([
            'default', 'plan', 'acceptEdits', 'bypassPermissions',
        ]);
        expect(normalizeClaudeOutboundMode('auto')).toBe('default');
        expect(normalizeClaudeOutboundMode('dontAsk')).toBe('default');

        // With capability: all 6 native modes offered and preserved outbound
        const caps = [CLAUDE_NATIVE_MODES_CAPABILITY];
        expect(getClaudePermissionModes(t as any, caps).map((m) => m.key)).toEqual([
            'default', 'plan', 'acceptEdits', 'auto', 'dontAsk', 'bypassPermissions',
        ]);
        expect(normalizeClaudeOutboundMode('auto', caps)).toBe('auto');
        expect(normalizeClaudeOutboundMode('dontAsk', caps)).toBe('dontAsk');

        // resolveMessageModeMeta passes auto/dontAsk only when session advertises capability
        const oldMeta = resolveMessageModeMeta({
            permissionMode: 'auto',
            modelMode: null,
            effortLevel: null,
            metadata: { flavor: 'claude', capabilities: [] } as any,
        });
        expect(oldMeta.permissionMode).toBe('default');

        const newMeta = resolveMessageModeMeta({
            permissionMode: 'auto',
            modelMode: null,
            effortLevel: null,
            metadata: { flavor: 'claude', capabilities: [CLAUDE_NATIVE_MODES_CAPABILITY] } as any,
        });
        expect(newMeta.permissionMode).toBe('auto');
    });

    it('gates pi 4-mode permissions, max thinking level, and native /compact on pi-rpc-v1', () => {
        expect(getPiPermissionModes(t as any).map((m) => m.key)).toEqual([
            'default', 'bypassPermissions',
        ]);
        expect(getPiPermissionModes(t as any, [PI_RPC_CAPABILITY]).map((m) => m.key)).toEqual([
            'default', 'plan', 'acceptEdits', 'bypassPermissions',
        ]);
        expect(getAvailablePermissionModes('acp', { capabilities: [PI_RPC_CAPABILITY] } as any, t as any).map((m) => m.key)).toEqual([
            'default', 'plan', 'acceptEdits', 'bypassPermissions',
        ]);
        expect(PI_THINKING_LEVELS).toContain('max');
        expect(compactSupport({ metadata: { flavor: 'acp', capabilities: [PI_RPC_CAPABILITY] } as any })).toBe('supported');
    });

    it('exposes capability-backed native commands and Codex /review without breaking legacy filtering', () => {
        const legacy = buildCommandItems(['/agents', '/hooks', '/review'], []);
        expect(legacy.map((item) => item.command)).not.toContain('agents');
        expect(legacy.map((item) => item.command)).not.toContain('review');

        const nativeClaude = buildCommandItems(['/agents', '/hooks', '/cost'], [], {
            allowNativeCommands: NATIVE_UNLOCKABLE_COMMANDS,
        });
        expect(nativeClaude.map((item) => item.command)).toEqual(expect.arrayContaining(['agents', 'hooks', 'cost']));

        const codexV2 = buildCommandItems([], [], { review: true });
        expect(codexV2.find((item) => item.command === 'review')).toBeTruthy();
        expect(CODEX_V2_PARITY_CAPABILITY).toBe('codex-v2-parity-v1');
    });
});
