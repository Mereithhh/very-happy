import { describe, expect, it } from 'vitest';
import {
    SESSION_AGENTS,
    agentSearchedBeyondPath,
    agentSetupInstruction,
    agentsNeedingSetup,
    isAgentOffered,
    resolveAgentAvailability,
} from './agentAvailability';
import {
    AGENT_ACCOUNT_KINDS,
    SESSION_ACCOUNT_AGENTS,
    geminiApiAddFields,
    machineHasAgentAccounts,
    parseAgentProfilesState,
} from '@/sync/agentProfiles';
import { canOfferRestore, restoreEligibility } from '@/app/sessionRestoreRules';
import { AGY_LIVE_PERMISSION_CAPABILITY, shouldApplyPermissionModeLive } from '@/screens/session/livePermissionMode';
import { AGY_STEER_CAPABILITY, wrapperSupportsSteer } from '@/screens/session/steerSupport';
import { AGY_NATIVE_PARITY_CAPABILITY } from '@slopus/happy-wire';
import { getAvailableModels, getAvailablePermissionModes, getEffortLevelsForModel, getHardcodedEffortLevels, getHardcodedModelModes, getHardcodedPermissionModes } from '@/components/modelModeOptions';
import { resolveMessageModeMeta } from '@/sync/messageMeta';
import { sessionDshContext } from '@/sync/dshContext';
import { teamAssistantAgent, teamAssistantHarness, teamHarnessChoices } from '@/screens/teams/teamHarnessModel';
import { agentKindLabel, agentKindOf } from '@/screens/session/agentIdentity';
import { sessionAgentLabel } from '@/screens/session/sessionAgentLabel';
import { compactSupport } from '@/screens/session/compactCommand';
import { MetadataSchema } from '@/sync/storageTypes';

const t = (key: string) => key;

describe('Antigravity CLI (agy) & Gemini CLI first-class Web v2 support', () => {
    const baseAvail = { claude: true, codex: true, gemini: true, openclaw: false, pi: true, dsh: true, detectedAt: 1 };

    it('offers agy only on daemons reporting cliAvailability.agy and enables only on true', () => {
        expect(SESSION_AGENTS).toContain('agy');
        expect(isAgentOffered({ cliAvailability: baseAvail } as any, 'agy')).toBe(false);
        expect(resolveAgentAvailability({ cliAvailability: baseAvail } as any, 'agy').available).toBe(false);
        expect(isAgentOffered({ cliAvailability: { ...baseAvail, agy: false } } as any, 'agy')).toBe(true);
        expect(agentsNeedingSetup({ cliAvailability: { ...baseAvail, agy: false } } as any)).toEqual(['agy', 'openclaw']);
        expect(resolveAgentAvailability({ cliAvailability: { ...baseAvail, agy: true } } as any, 'agy').available).toBe(true);
        expect(agentSetupInstruction('agy')).toEqual({ kind: 'command', command: 'curl -fsSL https://antigravity.google/install.sh | sh' });
        expect(agentSearchedBeyondPath('agy', { cliAvailability: { ...baseAvail, agy: false, binSearch: 1 } } as any)).toBe(true);
    });

    it('registers agy-api and gemini-api accounts with optional baseUrl and models', () => {
        expect(AGENT_ACCOUNT_KINDS.agy).toEqual(['agy-api']);
        expect(AGENT_ACCOUNT_KINDS.gemini).toEqual(['gemini-api']);
        expect(SESSION_ACCOUNT_AGENTS).toContain('agy');
        expect(SESSION_ACCOUNT_AGENTS).toContain('gemini');

        const state = parseAgentProfilesState({
            daemonPid: 1,
            updatedAt: 1,
            accounts: [],
            defaults: {},
            kinds: ['claude-subscription', 'claude-api', 'gemini-api', 'agy-api'],
        });
        expect(machineHasAgentAccounts(state, 'agy')).toBe(true);
        expect(machineHasAgentAccounts(state, 'gemini')).toBe(true);

        expect(geminiApiAddFields({ label: 'LLM Hub', baseUrl: 'https://your-gateway.example.com/', models: 'gemini-4-neon, gemini-4-carbon' })).toEqual({
            label: 'LLM Hub',
            baseUrl: 'https://your-gateway.example.com',
            models: ['gemini-4-neon', 'gemini-4-carbon'],
        });
        expect(geminiApiAddFields({ label: 'AI Studio', baseUrl: '', models: '' })).toEqual({ label: 'AI Studio' });
        expect(geminiApiAddFields({ label: 'Bad', baseUrl: 'https://user:pass@example.com', models: '' })).toBeNull();
    });

    it('supports session restore, metadata retention, identity, compact check, and live permission mode for agy and gemini', () => {
        expect(MetadataSchema.parse({ path: '/p', host: 'h', flavor: 'agy', agySessionId: 'agy-1' }).agySessionId).toBe('agy-1');
        expect(MetadataSchema.parse({ path: '/p', host: 'h', flavor: 'gemini', geminiSessionId: 'gem-1' }).geminiSessionId).toBe('gem-1');
        const machines = { m1: { id: 'm1', active: true } };
        const sess = { active: false, archivedAt: 1, metadata: { machineId: 'm1', flavor: 'agy', agySessionId: 'agy-1' } as any };
        expect(restoreEligibility(sess, machines)).toEqual({ ok: true, machineId: 'm1' });
        expect(canOfferRestore(sess, machines.m1)).toBe(true);

        const gemSess = { active: false, archivedAt: 1, metadata: { machineId: 'm1', flavor: 'gemini', geminiSessionId: 'gem-1' } as any };
        expect(restoreEligibility(gemSess, machines)).toEqual({ ok: true, machineId: 'm1' });
        expect(canOfferRestore(gemSess, machines.m1)).toBe(true);

        expect(compactSupport({ metadata: { flavor: 'agy', slashCommands: ['compact'] } as any })).toBe('supported');
        expect(compactSupport({ metadata: { flavor: 'agy', slashCommands: ['help'] } as any })).toBe('unsupported');
        expect(compactSupport({ metadata: { flavor: 'agy' } as any })).toBe('unknown');

        expect(agentKindOf('agy')).toBe('agy');
        expect(agentKindLabel('agy')).toBe('Antigravity');
        expect(sessionAgentLabel('agy', 'unknown')).toBe('Antigravity');
        expect(agentKindOf('gemini')).toBe('gemini');
        expect(sessionAgentLabel('gemini', 'unknown')).toBe('Gemini CLI');

        expect(shouldApplyPermissionModeLive({
            isClaude: false,
            isAgy: true,
            isWorking: true,
            isRemote: true,
            isOnline: true,
            capabilities: [AGY_LIVE_PERMISSION_CAPABILITY],
        })).toBe(true);
        expect(shouldApplyPermissionModeLive({
            isClaude: false,
            isAgy: true,
            isWorking: true,
            isRemote: true,
            isOnline: true,
            capabilities: [],
        })).toBe(false);
    });

    it('offers Gemini 4 models in Gemini fallback list and leaves agy models to ACP catalog', () => {
        const geminiModels = getAvailableModels('gemini', { models: [] } as any, t).map((m) => m.key);
        expect(geminiModels).toContain('gemini-4-neon');
        expect(geminiModels).toContain('gemini-4-carbon');
        expect(geminiModels).not.toContain('gemini-2.5-pro');

        expect(getAvailableModels('agy', { models: [] } as any, t).map((m) => m.key)).toEqual(['default', 'gemini-4-neon']);
        expect(getHardcodedPermissionModes('agy', t).map((m) => m.key)).toEqual(['default', 'bypassPermissions']);
        expect(getHardcodedPermissionModes('agy', t, [AGY_NATIVE_PARITY_CAPABILITY]).map((m) => m.key)).toEqual([
            'default', 'plan', 'acceptEdits', 'auto', 'bypassPermissions',
        ]);
        expect(getAvailablePermissionModes('agy', {
            capabilities: [AGY_NATIVE_PARITY_CAPABILITY],
            operatingModes: [
                { code: 'default', value: 'Default' },
                { code: 'accept-edits', value: 'Accept edits' },
                { code: 'auto', value: 'Auto' },
                { code: 'plan', value: 'Plan' },
            ],
        } as any, t).map((m) => m.key)).toEqual(['default', 'plan', 'acceptEdits', 'auto', 'bypassPermissions']);
    });

    it('B-1030: reads 1M agy context usage behind AGY_NATIVE_PARITY_CAPABILITY and exposes agy in Agent Teams', () => {
        expect(sessionDshContext({
            metadata: { flavor: 'agy', capabilities: [AGY_NATIVE_PARITY_CAPABILITY], agySessionId: 'agy-1' },
            agentState: { dshContextUsage: { sessionId: 'agy-1', tokens: 14_679, contextWindow: 1_048_576, updatedAt: 1 } },
        })).toEqual({ tokens: 14_679, contextWindow: 1_048_576 });
        expect(sessionDshContext({
            metadata: { flavor: 'agy', capabilities: [], agySessionId: 'agy-1' },
            agentState: { dshContextUsage: { sessionId: 'agy-1', tokens: 14_679, contextWindow: 1_048_576, updatedAt: 1 } },
        })).toBeUndefined();

        expect(teamAssistantAgent('agy')).toBe('agy');
        expect(teamAssistantHarness('agy')).toBeNull();
        expect(teamHarnessChoices({ cliAvailability: { ...baseAvail, agy: true } } as any, 'claude').map((c) => c.value)).toContain('agy');
        expect(teamHarnessChoices({ cliAvailability: { ...baseAvail, agy: false } } as any, 'claude').map((c) => c.value)).not.toContain('agy');
    });

    it('B-1035: defaults agy to the newest available flagship + high thinking and enables Steer when agy-steer-v1 is advertised', () => {
        expect(getHardcodedModelModes('agy', t).map((m) => m.key)).toContain('gemini-4-neon');
        expect(getHardcodedEffortLevels('agy').map((e) => e.key)).toContain('high');
        expect(getEffortLevelsForModel('agy', 'gemini-4-neon', undefined).map((e) => e.key)).toContain('high');
        expect(resolveMessageModeMeta({ permissionMode: null, modelMode: null, effortLevel: null, metadata: { flavor: 'agy' } as any })).toMatchObject({
            modelIntent: 'latest',
            effort: 'high',
        });
        expect(wrapperSupportsSteer('agy', [AGY_STEER_CAPABILITY])).toBe(true);
        expect(wrapperSupportsSteer('agy', ['prompt-queue-v1'])).toBe(false);
    });
});
