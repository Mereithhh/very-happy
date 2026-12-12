import { describe, expect, it } from 'vitest';
import { CLAUDE_OPUS_55_CAPABILITY, LATEST_MODEL_MODE, type LatestModelTable } from '@slopus/happy-wire';
import {
    isFollowingLatestModel,
    migrateFollowLatestOverrides,
    modelOverrideAfterSessionPick,
    resolveDefaultModelMode,
    resolveLatestForAgent,
} from './agentDefaults';
import { resolveMessageModeMeta } from './messageMeta';
import { collectRecentCatalogs, launcherMachineContext } from './launcherModels';
import { modelSupportNotice } from '@/app/modelSupportPolicy';
import { getLauncherModelModes, withLatestTableModels, getCodexModelModes } from '@/components/modelModeOptions';

// B-844: "follow latest" model defaults.

const models = (ids: string[]) => ids.map((code) => ({ code, value: code }));
const CODEX_154 = models(['gpt-6-astra', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna', 'gpt-5.5', 'gpt-5.2']);
const CODEX_166 = models(['gpt-6.1-sol', 'gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna', 'gpt-5.6-sol', 'gpt-6.1-terra', 'gpt-5.6-terra', 'gpt-5.6-luna', 'gpt-5.5']);
const capable = { capabilities: [CLAUDE_OPUS_55_CAPABILITY] };

function session(partial: { modelMode?: string | null; flavor?: string; metadata?: Record<string, unknown> }) {
    return {
        permissionMode: null,
        modelMode: partial.modelMode ?? null,
        effortLevel: null,
        metadata: { flavor: partial.flavor ?? 'claude', ...partial.metadata },
    } as any;
}

describe('resolveDefaultModelMode with the latest sentinel', () => {
    it('claude: a capable wrapper gets claude-opus-5-5 with 1M (B-883), an old one the machine default', () => {
        expect(resolveDefaultModelMode({}, 'claude', capable)).toBe('claude-opus-5-5[1m]');
        expect(resolveDefaultModelMode({}, 'claude', { capabilities: [] })).toBe('default');
        expect(resolveDefaultModelMode({}, 'claude', null)).toBe('claude-opus-5-5[1m]');
    });

    it('B-883: claude with a machine config model (settings / ANTHROPIC_MODEL) sends nothing, on a session and in the launcher', () => {
        expect(resolveDefaultModelMode({}, 'claude', { ...capable, configuredModel: 'opus[1m]' })).toBe('default');
        expect(resolveDefaultModelMode({}, 'claude', { ...capable, configuredModel: null })).toBe('claude-opus-5-5[1m]');
        expect(resolveDefaultModelMode({}, 'claude', null, { machine: { cliVersion: '0.2.202', configuredModel: 'opus[1m]' } })).toBe('default');
        // An explicit pick (1M off included) is never re-resolved.
        expect(resolveDefaultModelMode({ claude: { modelMode: 'claude-opus-5-5' } }, 'claude', { ...capable, configuredModel: 'opus[1m]' })).toBe('claude-opus-5-5');
    });

    it('codex: resolves from the session catalog, then the machine Codex version', () => {
        expect(resolveDefaultModelMode({}, 'codex', { models: CODEX_166, configuredModel: null })).toBe('gpt-6.1-sol');
        expect(resolveDefaultModelMode({}, 'codex', { models: CODEX_154, configuredModel: null })).toBe('gpt-5.6-sol');
        expect(resolveDefaultModelMode({}, 'codex', { configuredModel: null })).toBe('default');
        expect(resolveDefaultModelMode({}, 'codex', null, { machine: { agentVersion: '0.158.0' } })).toBe('gpt-6-sol');
    });

    it('a pinned override is returned as is and never re-resolved', () => {
        expect(resolveDefaultModelMode({ codex: { modelMode: 'gpt-5.5' } }, 'codex', { models: CODEX_166, configuredModel: null })).toBe('gpt-5.5');
        expect(resolveDefaultModelMode({ claude: { modelMode: 'fable' } }, 'claude', capable)).toBe('fable');
    });

    it('a server table with a newer flagship is followed once the wrapper proves it', () => {
        const table: LatestModelTable = {
            version: 2,
            agents: { codex: { tier: 'sol', pattern: '^gpt-(\\d+)(?:\\.(\\d+))?-sol$', models: [{ model: 'gpt-6.2-sol', requires: { agentVersion: '0.170.0' } }] } },
        };
        expect(resolveDefaultModelMode({}, 'codex', { models: CODEX_166, configuredModel: null }, { table })).toBe('gpt-6.1-sol');
        expect(resolveDefaultModelMode({}, 'codex', { models: [...CODEX_166, { code: 'gpt-6.2-sol', value: 'x' }], configuredModel: null }, { table })).toBe('gpt-6.2-sol');
    });

    it('never returns the sentinel', () => {
        for (const flavor of ['claude', 'codex', 'gemini', 'acp', 'openclaw']) {
            for (const metadata of [null, {}, capable]) {
                expect(resolveDefaultModelMode({}, flavor, metadata)).not.toBe(LATEST_MODEL_MODE);
            }
        }
    });
});

describe('resolveMessageModeMeta follows latest', () => {
    it('claude sends the resolved Opus, or null on a wrapper that cannot prove one', () => {
        expect(resolveMessageModeMeta(session({ metadata: capable }), { agentDefaultOverrides: {} }).model).toBe('claude-opus-5-5[1m]');
        expect(resolveMessageModeMeta(session({}), { agentDefaultOverrides: {} }).model).toBeNull();
        // B-883: the machine's own config wins — no model sent, Claude Code runs it.
        expect(resolveMessageModeMeta(session({ metadata: { ...capable, configuredModel: 'opus[1m]' } }), { agentDefaultOverrides: {} })).toMatchObject({ model: null });
        // 1M switched off in this session = an explicit pick, kept.
        expect(resolveMessageModeMeta(session({ modelMode: 'claude-opus-5-5', metadata: capable }), { agentDefaultOverrides: {} }).model).toBe('claude-opus-5-5');
    });

    it('codex sends the newest sol its catalog lists; nothing before the catalog arrives', () => {
        expect(resolveMessageModeMeta(session({ flavor: 'codex', metadata: { models: CODEX_166, configuredModel: null } }), { agentDefaultOverrides: {} }).model).toBe('gpt-6.1-sol');
        expect(resolveMessageModeMeta(session({ flavor: 'codex', metadata: { models: CODEX_154, configuredModel: null } }), { agentDefaultOverrides: {} }).model).toBe('gpt-5.6-sol');
        expect(resolveMessageModeMeta(session({ flavor: 'codex' }), { agentDefaultOverrides: {} })).not.toHaveProperty('model');
    });

    it('an override or a session pick still wins; a stray `latest` value is resolved, never sent', () => {
        expect(resolveMessageModeMeta(session({ flavor: 'codex', metadata: { models: CODEX_166, configuredModel: null } }), { agentDefaultOverrides: { codex: { modelMode: 'gpt-5.5' } } }).model).toBe('gpt-5.5');
        expect(resolveMessageModeMeta(session({ flavor: 'codex', modelMode: 'gpt-6-luna', metadata: { models: CODEX_166, configuredModel: null } }), { agentDefaultOverrides: {} }).model).toBe('gpt-6-luna');
        expect(resolveMessageModeMeta(session({ flavor: 'codex', modelMode: 'latest', metadata: { models: CODEX_166, configuredModel: null } }), { agentDefaultOverrides: { codex: { modelMode: 'latest' } } }).model).toBe('gpt-6.1-sol');
        expect(resolveMessageModeMeta(session({ flavor: 'codex', modelMode: 'latest' }), { agentDefaultOverrides: {} })).not.toHaveProperty('model');
        expect(resolveMessageModeMeta(session({ modelMode: 'latest', metadata: capable }), { agentDefaultOverrides: {} }).model).toBe('claude-opus-5-5[1m]');
    });

    // B-849a (B-846 short term): the Gemini wrapper writes any sent model into
    // the machine-wide ~/.gemini config, so the Web never sends one — not the
    // resolved latest, not an earlier pick, not an account override.
    it('gemini never sends a model; pi keeps sending no model', () => {
        const gemini = session({ flavor: 'gemini', metadata: { models: models(['gemini-2.5-pro', 'gemini-3.1-pro-preview']), configuredModel: null } });
        expect(resolveMessageModeMeta(gemini, { agentDefaultOverrides: {} })).not.toHaveProperty('model');
        expect(resolveMessageModeMeta({ ...gemini, modelMode: 'gemini-2.5-pro' }, { agentDefaultOverrides: { gemini: { modelMode: 'gemini-2.5-pro' } } })).not.toHaveProperty('model');
        expect(resolveMessageModeMeta(session({ flavor: 'acp', metadata: { models: models(['zai/glm-5.3']) } }), { agentDefaultOverrides: {} })).not.toHaveProperty('model');
    });
});

describe('B-848: a session\'s own 「跟随最新」 beats a pinned account default', () => {
    it('session modelMode `latest` resolves latest even when the account pins another model', () => {
        const claude = session({ flavor: 'claude', modelMode: 'latest', metadata: { capabilities: [CLAUDE_OPUS_55_CAPABILITY] } });
        const pinned = { agentDefaultOverrides: { claude: { modelMode: 'claude-sonnet-5' } } };
        expect(resolveMessageModeMeta(claude, pinned).model).toBe('claude-opus-5-5[1m]');
        expect(resolveMessageModeMeta({ ...claude, modelMode: null }, pinned).model).toBe('claude-sonnet-5');
        const codex = session({ flavor: 'codex', modelMode: 'latest', metadata: { models: CODEX_166, configuredModel: null } });
        expect(resolveMessageModeMeta(codex, { agentDefaultOverrides: { codex: { modelMode: 'gpt-5.5' } } }).model).toBe('gpt-6.1-sol');
    });
});

describe('machine configuration wins (B-844 review)', () => {
    it('codex config pins a model → no model sent, picker default = machine config', () => {
        const pinned = session({ flavor: 'codex', metadata: { models: CODEX_166, configuredModel: 'gpt-5.6-sol' } });
        expect(resolveMessageModeMeta(pinned, { agentDefaultOverrides: {} })).not.toHaveProperty('model');
        expect(resolveDefaultModelMode({}, 'codex', { models: CODEX_166, configuredModel: 'gpt-5.6-sol' })).toBe('default');
        expect(resolveLatestForAgent(null, 'codex', { models: CODEX_166, configuredModel: 'gpt-5.6-sol' }).configured).toBe('gpt-5.6-sol');
    });

    it('nothing pinned → the newest sol is sent', () => {
        const free = session({ flavor: 'codex', metadata: { models: CODEX_166, configuredModel: null } });
        expect(resolveMessageModeMeta(free, { agentDefaultOverrides: {} }).model).toBe('gpt-6.1-sol');
    });

    it('an older wrapper that cannot report its config keeps the old behavior: no model', () => {
        expect(resolveMessageModeMeta(session({ flavor: 'codex', metadata: { models: CODEX_166 } }), { agentDefaultOverrides: {} })).not.toHaveProperty('model');
    });

    // B-844c (QA22b P2-A): an earlier explicit model stays in force in the
    // wrapper; omitting the field would leave it running behind a picker that
    // says "follow machine config".
    it('a sticky model from an earlier explicit send is reset with null', () => {
        const sticky = session({ flavor: 'codex', metadata: { models: CODEX_166, configuredModel: 'gpt-5.6-sol', stickyModel: 'gpt-6-luna' } });
        expect(resolveMessageModeMeta(sticky, { agentDefaultOverrides: {} }).model).toBeNull();
        expect(resolveMessageModeMeta(sticky, { agentDefaultOverrides: { codex: { modelMode: 'latest' } } }).model).toBeNull();
        expect(resolveMessageModeMeta({ ...sticky, modelMode: 'latest' }, { agentDefaultOverrides: {} }).model).toBeNull();
        // Older wrappers (no configuredModel) that report it are reset too.
        expect(resolveMessageModeMeta(session({ flavor: 'codex', metadata: { models: CODEX_166, stickyModel: 'gpt-6-luna' } }), { agentDefaultOverrides: {} }).model).toBeNull();
        // Nothing sticky / wrapper cannot tell → still omitted.
        const clean = session({ flavor: 'codex', metadata: { models: CODEX_166, configuredModel: 'gpt-5.6-sol', stickyModel: null } });
        expect(resolveMessageModeMeta(clean, { agentDefaultOverrides: {} })).not.toHaveProperty('model');
        // Following latest that resolves to a concrete model, or an explicit pick, is unchanged.
        expect(resolveMessageModeMeta(session({ flavor: 'codex', metadata: { models: CODEX_166, configuredModel: null, stickyModel: 'gpt-6-luna' } }), { agentDefaultOverrides: {} }).model).toBe('gpt-6.1-sol');
        expect(resolveMessageModeMeta(sticky, { agentDefaultOverrides: { codex: { modelMode: 'gpt-6-luna' } } }).model).toBe('gpt-6-luna');
    });

    it('an explicit pick (session or Settings) still overrides the machine config', () => {
        const pinned = { models: CODEX_166, configuredModel: 'gpt-5.6-sol' };
        expect(resolveMessageModeMeta(session({ flavor: 'codex', modelMode: 'gpt-6.1-sol', metadata: pinned }), { agentDefaultOverrides: {} }).model).toBe('gpt-6.1-sol');
        expect(resolveMessageModeMeta(session({ flavor: 'codex', metadata: pinned }), { agentDefaultOverrides: { codex: { modelMode: 'gpt-6-sol' } } }).model).toBe('gpt-6-sol');
    });

    it('the launcher label follows the recent session\'s machine config', () => {
        const ctx = launcherMachineContext(null, 'codex', null);
        expect(ctx).toBeNull();
        const machineCtx = launcherMachineContext({ metadata: {} } as any, 'codex', { models: CODEX_166, configuredModel: 'gpt-5.6-sol' } as any);
        expect(machineCtx?.configuredModel).toBe('gpt-5.6-sol');
        expect(resolveLatestForAgent(null, 'codex', null, machineCtx).configured).toBe('gpt-5.6-sol');
    });

    it('no upgrade notice for a session following its machine config', () => {
        expect(modelSupportNotice(session({ flavor: 'codex', metadata: { models: CODEX_154, configuredModel: 'gpt-5.6-sol' } }), null, {})).toBeNull();
        expect(modelSupportNotice(session({ flavor: 'codex', metadata: { models: CODEX_154 } }), null, {})).toBeNull();
    });
});

describe('session picks no longer pin the account default', () => {
    it('picking what latest resolves to clears the override; anything else is remembered', () => {
        expect(modelOverrideAfterSessionPick('claude', 'claude-opus-5-5', 'claude-opus-5-5')).toBeNull();
        expect(modelOverrideAfterSessionPick('claude', 'claude-opus-5-5[1m]', 'claude-opus-5-5')).toBe('claude-opus-5-5[1m]');
        expect(modelOverrideAfterSessionPick('codex', 'gpt-5.6-sol', 'gpt-6.1-sol')).toBe('gpt-5.6-sol');
        expect(modelOverrideAfterSessionPick('codex', 'default', 'gpt-6.1-sol')).toBe('default');
        // Nothing resolvable (old wrapper): the pick is a real choice.
        expect(modelOverrideAfterSessionPick('claude', 'claude-opus-5-5', null)).toBe('claude-opus-5-5');
        // pi's code default is not latest: its picks stay remembered.
        expect(modelOverrideAfterSessionPick('acp', 'zai/glm-5.3', 'zai/glm-5.3')).toBe('zai/glm-5.3');
    });

    it('isFollowingLatestModel reflects the stored override', () => {
        expect(isFollowingLatestModel({}, 'claude')).toBe(true);
        expect(isFollowingLatestModel({ claude: { modelMode: 'claude-opus-5-5' } }, 'claude')).toBe(false);
        expect(isFollowingLatestModel({}, 'acp')).toBe(false);
    });
});

describe('migrateFollowLatestOverrides (one time)', () => {
    it('turns overrides equal to the then-latest model into follow-latest, keeps the rest', () => {
        const migrated = migrateFollowLatestOverrides({
            claude: { modelMode: 'claude-opus-5-5', permissionMode: 'plan' },
            codex: { modelMode: 'gpt-5.5' },
            gemini: { modelMode: 'gemini-3.1-pro-preview' },
        }, null, 42);
        expect(migrated).toEqual({
            agentDefaultOverrides: { claude: { permissionMode: 'plan' }, codex: { modelMode: 'gpt-5.5' } },
            modelFollowLatestMigratedAt: 42,
        });
    });

    it('stamps accounts with nothing to migrate and never runs twice', () => {
        expect(migrateFollowLatestOverrides({ claude: { modelMode: 'fable' } }, null, 7)).toEqual({ modelFollowLatestMigratedAt: 7 });
        expect(migrateFollowLatestOverrides({ claude: { modelMode: 'claude-opus-5-5' } }, 7, 8)).toBeNull();
    });
});

describe('lists without a session merge live catalogs', () => {
    const sessions = [
        { updatedAt: 1, metadata: { flavor: 'codex', machineId: 'm1', models: CODEX_154 } },
        { updatedAt: 3, metadata: { flavor: 'codex', machineId: 'm1', models: CODEX_166 } },
        { updatedAt: 2, metadata: { flavor: 'codex', machineId: 'm2', models: models(['gpt-5.5', 'gpt-x-preview']) } },
        { updatedAt: 9, metadata: { flavor: 'claude', machineId: 'm1', models: models(['opus']) } },
    ];

    it('orders by session start, not by the last status change', () => {
        const started = [
            { createdAt: 1, updatedAt: 99, metadata: { flavor: 'codex', machineId: 'm1', models: CODEX_154, configuredModel: null } },
            { createdAt: 5, updatedAt: 6, metadata: { flavor: 'codex', machineId: 'm1', models: CODEX_166, configuredModel: 'gpt-5.6-sol' } },
        ];
        expect(collectRecentCatalogs(started as any, 'codex', 'm1')[0]?.configuredModel).toBe('gpt-5.6-sol');
    });

    it('one newest catalog per machine, filtered by agent and machine', () => {
        expect(collectRecentCatalogs(sessions as any, 'codex', 'm1').map((m) => m.models!.length)).toEqual([CODEX_166.length]);
        expect(collectRecentCatalogs(sessions as any, 'codex').map((m) => m.machineId)).toEqual(['m1', 'm2']);
    });

    it('the dialog list carries catalog-only models next to the code list', () => {
        const list = getLauncherModelModes('codex', collectRecentCatalogs(sessions as any, 'codex'), (k) => k).map((m) => m.key);
        expect(list[0]).toBe('default');
        expect(list).toContain('gpt-x-preview');
        expect(list).toContain('gpt-6.1-sol');
        expect(new Set(list).size).toBe(list.length);
    });

    it('a model only the server table knows becomes pickable', () => {
        const table: LatestModelTable = {
            version: 2,
            agents: { codex: { tier: 'sol', pattern: '^gpt-(\\d+)(?:\\.(\\d+))?-sol$', models: [{ model: 'gpt-99-sol', label: 'gpt-99-sol' }] } },
        };
        const keys = withLatestTableModels('codex', getCodexModelModes(), table).map((m) => m.key);
        expect(keys.slice(0, 2)).toEqual(['default', 'gpt-99-sol']);
    });

    it('keeps Follow latest on Sol when the catalog also includes a newer Astra', () => {
        const catalog = models(['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.2-astra']);
        expect(resolveDefaultModelMode({}, 'codex', { models: catalog, configuredModel: null })).toBe('gpt-6.2-sol');
    });

    it('machine context reads the CLI and agent versions', () => {
        const machine = {
            metadata: { happyCliVersion: '0.2.190' },
            daemonState: { pid: 1, agentVersionEpoch: 0, agentVersions: { checkedAt: Date.now(), daemonPid: 1, agents: [{ id: 'codex', installed: '0.154.0', latest: '0.166.0', status: 'update-available' }] } },
        };
        expect(launcherMachineContext(machine as any, 'codex', null)).toEqual({ cliVersion: '0.2.190', agentVersion: '0.154.0', catalog: null, longContextUnsupported: false });
        expect(launcherMachineContext(null, 'codex', null)).toBeNull();
    });
});

describe('B-487 notice for a session following latest', () => {
    // B-862: latest on Codex sends the newest id its catalog lists, so a newer
    // table id it lacks (gpt-6.1-sol on 0.154) is never requested — no nag.
    it('a Codex following latest is judged by the model it really sends', () => {
        expect(modelSupportNotice(session({ flavor: 'codex', metadata: { models: CODEX_154, configuredModel: null } }), null, {})).toBeNull();
        expect(modelSupportNotice(session({ flavor: 'codex', metadata: { models: CODEX_166, configuredModel: null } }), null, {})).toBeNull();
    });

    it('a pinned model keeps its own notice (not the latest one)', () => {
        const pinned = session({ flavor: 'codex', modelMode: 'gpt-6-sol', metadata: { models: CODEX_154, configuredModel: null } });
        expect(modelSupportNotice(pinned, null, {})).toMatchObject({ kind: 'codex-gpt6', model: 'gpt-6-sol', minVersion: '0.155.0' });
        expect(modelSupportNotice(session({ flavor: 'codex', metadata: { models: CODEX_154, configuredModel: null } }), null, { codex: { modelMode: 'gpt-5.5' } })).toBeNull();
    });

    it('an old Claude wrapper following latest still gets the Opus 5.5 notice', () => {
        expect(modelSupportNotice(session({ metadata: { capabilities: [], version: '0.2.140' } }), null, {})).toMatchObject({ kind: 'claude-opus-55', model: 'claude-opus-5-5' });
        expect(modelSupportNotice(session({ metadata: capable }), null, {})).toBeNull();
    });
});

describe('B-883b: a machine whose account/provider refused 1M', () => {
    const refused = { reason: 'Extra usage is required for long context requests.', at: 1 };
    it('a session with the wrapper verdict follows latest without [1m]', () => {
        expect(resolveLatestForAgent(null, 'claude', { ...capable, configuredModel: null }).model).toBe('claude-opus-5-5[1m]');
        expect(resolveLatestForAgent(null, 'claude', { ...capable, configuredModel: null, longContextUnsupported: refused }).model).toBe('claude-opus-5-5');
        // An unreadable verdict proves nothing.
        expect(resolveLatestForAgent(null, 'claude', { ...capable, configuredModel: null, longContextUnsupported: { reason: 1 } }).model).toBe('claude-opus-5-5[1m]');
    });
    it('the new-session dialog takes it from the machine\'s recent session', () => {
        const ctx = launcherMachineContext({ metadata: {} } as any, 'claude', { models: [], configuredModel: null, longContextUnsupported: refused } as any);
        expect(ctx?.longContextUnsupported).toBe(true);
        expect(resolveLatestForAgent(null, 'claude', null, ctx).model).toBe('claude-opus-5-5');
        expect(launcherMachineContext({ metadata: {} } as any, 'claude', { models: [], configuredModel: null } as any)?.longContextUnsupported).toBe(false);
    });
});
