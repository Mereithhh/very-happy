import { describe, expect, it } from 'vitest';
import {
    BUNDLED_LATEST_MODELS,
    LATEST_MODEL_MODE,
    MACHINE_CONFIG_AGENTS,
    compareTierVersions,
    isResolvedLatestModel,
    parseLatestModelTable,
    resolveLatestModel,
    readLongContextUnsupported,
    latestFlashCode,
    tierVersion,
    type LatestModelTable,
} from './modelLatest';
import { AGENT_CODE_DEFAULTS, CLAUDE_OPUS_55_CAPABILITY } from './agentCodeDefaults';

const claudeTier = BUNDLED_LATEST_MODELS.agents.claude!;
const codexTier = BUNDLED_LATEST_MODELS.agents.codex!;

// Codex 0.154 / 0.166 bundled `model/list` (probed 2026-10-30, empty CODEX_HOME).
const CODEX_154 = ['gpt-6-astra', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna', 'gpt-5.5', 'gpt-5.2'].map((code) => ({ code }));
// Codex 0.171.0 app-server `model/list` (probed 2026-11-21 for B-949, empty CODEX_HOME).
const CODEX_171 = ['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.1-terra', 'gpt-6.1-sol', 'gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna', 'gpt-5.5'].map((code) => ({ code }));
const CODEX_166 = ['gpt-6.1-sol', 'gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna', 'gpt-5.6-sol', 'gpt-6.1-terra', 'gpt-5.6-terra', 'gpt-5.6-luna', 'gpt-5.5'].map((code) => ({ code }));
// Claude SDK catalog: aliases with resolvedModel.
const CLAUDE_CATALOG = [
    { code: 'default', value: 'Default', resolvedModel: 'claude-opus-5-5' },
    { code: 'opus', value: 'Opus 5.5', resolvedModel: 'claude-opus-5-5' },
    { code: 'fable', value: 'Fable 5.1', resolvedModel: 'claude-fable-5-1' },
    { code: 'sonnet', value: 'Sonnet 5', resolvedModel: 'claude-sonnet-5' },
];

describe('account-aware ACP defaults', () => {
    it('keeps the exact DSH wire value and route, and compares numeric versions', () => {
        const grouped = (id: string) => JSON.stringify(['deepseek-official', id]);
        const fresh = grouped('deepseek-v4-10-flash-1214');
        const codes = [grouped('deepseek-v4.9-flash-1231'), fresh, 'deepseek-v4-10-flash-1017',
            'deepseek-v5-pro', '[broken', JSON.stringify(['custom', 'deepseek-flash'])];
        const catalog = codes.map(code => ({ code }));
        expect(resolveLatestModel(null, 'dsh', { kind: 'session', catalog }).model).toBe(fresh);
        expect(latestFlashCode([...codes, grouped('deepseek-flash')])).toBe(grouped('deepseek-flash'));
        expect(resolveLatestModel(null, 'dsh', { kind: 'session', catalog, configuredModel: 'pinned' }).model).toBeNull();
        expect(resolveLatestModel(null, 'dsh', { kind: 'session' }).model).toBeNull();
    });

    it('resolves Antigravity from the live flagship catalog and respects a pin', () => {
        const catalog = ['gemini-4-neon', 'gemini-5-neon', 'gemini-6-flash'].map(code => ({ code }));
        expect(resolveLatestModel(null, 'agy', { kind: 'session', catalog }).model).toBe('gemini-5-neon');
        expect(resolveLatestModel(null, 'agy', { kind: 'session', catalog, configuredModel: 'custom' }).model).toBeNull();
    });
});

describe('code defaults follow latest', () => {
    it('claude / codex / gemini default to the sentinel, never a concrete id', () => {
        expect(AGENT_CODE_DEFAULTS.claude.modelMode).toBe(LATEST_MODEL_MODE);
        expect(AGENT_CODE_DEFAULTS.codex.modelMode).toBe(LATEST_MODEL_MODE);
        expect(AGENT_CODE_DEFAULTS.gemini.modelMode).toBe(LATEST_MODEL_MODE);
        expect(AGENT_CODE_DEFAULTS.pi.modelMode).toBe('default');
        expect(AGENT_CODE_DEFAULTS.agy).toEqual({ permissionMode: 'default', modelMode: 'latest', effortLevel: 'high' });
    });
});

describe('tier versions', () => {
    it('parses ids of the tier and rejects other tiers / dated snapshots', () => {
        expect(tierVersion(claudeTier, 'claude-opus-5-5')).toEqual([5, 5]);
        expect(tierVersion(claudeTier, 'claude-opus-5')).toEqual([5]);
        expect(tierVersion(claudeTier, 'claude-opus-4-20250514')).toBeNull();
        expect(tierVersion(claudeTier, 'claude-fable-5-1')).toBeNull();
        expect(tierVersion(claudeTier, 'claude-opus-5-5[1m]')).toBeNull();
        expect(tierVersion(codexTier, 'gpt-6.1-sol')).toEqual([6, 1]);
        expect(tierVersion(codexTier, 'gpt-6-sol')).toEqual([6]);
        expect(tierVersion(codexTier, 'gpt-6-astra')).toBeNull();
        expect(tierVersion(codexTier, 'gpt-6.1-terra')).toBeNull();
    });

    it('compares numerically with missing parts as 0', () => {
        expect(compareTierVersions([6, 1], [6])).toBeGreaterThan(0);
        expect(compareTierVersions([5, 10], [5, 9])).toBeGreaterThan(0);
        expect(compareTierVersions([6], [6, 0])).toBe(0);
        expect(compareTierVersions([5, 6], [6])).toBeLessThan(0);
    });
});

describe('resolveLatestModel — claude (same tier only)', () => {
    it('today: a capable wrapper runs pinned claude-opus-5-5 with 1M context (B-883), even before its catalog arrives', () => {
        const r = resolveLatestModel(null, 'claude', { kind: 'session', capabilities: [CLAUDE_OPUS_55_CAPABILITY] });
        expect(r).toMatchObject({ model: 'claude-opus-5-5[1m]', newest: 'claude-opus-5-5', limited: false, label: 'Opus 5.5', configured: null });
        expect(resolveLatestModel(null, 'claude', { kind: 'session', capabilities: [CLAUDE_OPUS_55_CAPABILITY], configuredModel: null }).model).toBe('claude-opus-5-5[1m]');
    });

    it('never jumps to Fable or another tier', () => {
        const r = resolveLatestModel(null, 'claude', { kind: 'session', capabilities: [CLAUDE_OPUS_55_CAPABILITY], catalog: CLAUDE_CATALOG });
        expect(r.model).toBe('claude-opus-5-5[1m]');
    });

    it('old wrapper without the capability and no catalog → machine default (null), limited', () => {
        const r = resolveLatestModel(null, 'claude', { kind: 'session', capabilities: [] });
        expect(r).toMatchObject({ model: null, newest: 'claude-opus-5-5', limited: true });
    });

    it('old wrapper falls back to the newest Opus its own catalog runs', () => {
        const r = resolveLatestModel(null, 'claude', {
            kind: 'session', capabilities: [],
            catalog: [{ code: 'opus', value: 'Opus 5', resolvedModel: 'claude-opus-5' }],
        });
        expect(r).toMatchObject({ model: 'claude-opus-5', newest: 'claude-opus-5-5', limited: true });
    });

    it('a newer Opus published by the wrapper catalog wins over a stale table', () => {
        const r = resolveLatestModel(null, 'claude', {
            kind: 'session', capabilities: [CLAUDE_OPUS_55_CAPABILITY],
            catalog: [{ code: 'opus', value: 'Opus 6', resolvedModel: 'claude-opus-6' }],
        });
        expect(r).toMatchObject({ model: 'claude-opus-6', newest: 'claude-opus-6', limited: false });
    });

    it('a server table entry the wrapper cannot prove is not sent', () => {
        const table: LatestModelTable = {
            version: 2,
            agents: { claude: { ...claudeTier, models: [{ model: 'claude-opus-6', requires: { capability: 'claude-opus-6-v1' } }, ...claudeTier.models] } },
        };
        const r = resolveLatestModel(table, 'claude', { kind: 'session', capabilities: [CLAUDE_OPUS_55_CAPABILITY] });
        expect(r).toMatchObject({ model: 'claude-opus-5-5[1m]', newest: 'claude-opus-6', limited: true });
        expect(resolveLatestModel(table, 'claude', { kind: 'session', capabilities: ['claude-opus-6-v1'] }).model).toBe('claude-opus-6');
    });

    it('machine context: an old CLI version rules the entry out, unknown versions do not', () => {
        expect(resolveLatestModel(null, 'claude', { kind: 'machine', cliVersion: '0.2.148' }).model).toBeNull();
        expect(resolveLatestModel(null, 'claude', { kind: 'machine', cliVersion: '0.2.149' }).model).toBe('claude-opus-5-5[1m]');
        expect(resolveLatestModel(null, 'claude', { kind: 'machine' }).model).toBe('claude-opus-5-5[1m]');
        expect(resolveLatestModel(null, 'claude', { kind: 'none' }).model).toBe('claude-opus-5-5[1m]');
    });

    it('B-883: an old wrapper that proves Opus 5.5 only by its catalog gets the plain id (no unrecognized_model)', () => {
        const r = resolveLatestModel(null, 'claude', { kind: 'session', capabilities: [], catalog: CLAUDE_CATALOG });
        expect(r).toMatchObject({ model: 'claude-opus-5-5', limited: false });
        // A newer catalog-only Opus has no table entry saying it takes [1m].
        expect(resolveLatestModel(null, 'claude', {
            kind: 'session', capabilities: [CLAUDE_OPUS_55_CAPABILITY],
            catalog: [{ code: 'opus', value: 'Opus 6', resolvedModel: 'claude-opus-6' }],
        }).model).toBe('claude-opus-6');
    });

    it('B-883: an entry without longContext (or a table from before it) sends the plain id', () => {
        const table: LatestModelTable = { version: 1, agents: { claude: { ...claudeTier, models: [{ model: 'claude-opus-5-5', requires: { capability: CLAUDE_OPUS_55_CAPABILITY } }] } } };
        expect(resolveLatestModel(table, 'claude', { kind: 'session', capabilities: [CLAUDE_OPUS_55_CAPABILITY] }).model).toBe('claude-opus-5-5');
        expect(BUNDLED_LATEST_MODELS.agents.claude!.models[0]).toMatchObject({ model: 'claude-opus-5-5', longContext: true });
    });

});

describe('resolveLatestModel — claude on SDK 0.3.330 (B-949)', () => {
    // CC 2.1.330 catalog without machine overrides (probed 2026-11-21).
    const CC_2_1_330 = [
        { code: 'default', value: 'Default (recommended)', resolvedModel: 'claude-opus-5-5' },
        { code: 'opus', value: 'Opus', resolvedModel: 'claude-opus-5-5' },
        { code: 'claude-fable-5-1[1m]', value: 'Fable', resolvedModel: 'claude-fable-5-1' },
        { code: 'sonnet', value: 'Sonnet', resolvedModel: 'claude-sonnet-5-5' },
        { code: 'haiku', value: 'Haiku', resolvedModel: 'claude-haiku-5-5' },
    ];
    it('still follows Opus 5.5 — newer Sonnet / Haiku never cross the tier, and no newer Opus exists', () => {
        const caps = [CLAUDE_OPUS_55_CAPABILITY, 'claude-sonnet-5-5-v1', 'claude-haiku-5-5-v1'];
        expect(resolveLatestModel(null, 'claude', { kind: 'session', capabilities: caps, catalog: CC_2_1_330 }))
            .toMatchObject({ model: 'claude-opus-5-5[1m]', newest: 'claude-opus-5-5', limited: false });
        expect(BUNDLED_LATEST_MODELS.agents.claude!.models.map((m) => m.model)).toEqual(['claude-opus-5-5']);
    });
});

describe('resolveLatestModel — codex', () => {
    it('Codex 0.171 catalog → gpt-6.2-sol (B-949)', () => {
        expect(resolveLatestModel(null, 'codex', { kind: 'session', catalog: CODEX_171, configuredModel: null })).toMatchObject({ model: 'gpt-6.2-sol', newest: 'gpt-6.2-sol', limited: false });
    });

    it('Codex 0.166 catalog → gpt-6.1-sol, marked limited now that gpt-6.2-sol exists', () => {
        expect(resolveLatestModel(null, 'codex', { kind: 'session', catalog: CODEX_166, configuredModel: null })).toMatchObject({ model: 'gpt-6.1-sol', newest: 'gpt-6.2-sol', limited: true });
    });

    it('Codex 0.154 catalog lacks gpt-6.x-sol → newest sol it lists (no 400)', () => {
        expect(resolveLatestModel(null, 'codex', { kind: 'session', catalog: CODEX_154, configuredModel: null })).toMatchObject({ model: 'gpt-5.6-sol', newest: 'gpt-6.2-sol', limited: true });
    });

    it('a session without a catalog proves nothing → machine default', () => {
        expect(resolveLatestModel(null, 'codex', { kind: 'session', catalog: [], configuredModel: null }).model).toBeNull();
    });

    it('machine context gates by the installed Codex version', () => {
        expect(resolveLatestModel(null, 'codex', { kind: 'machine', agentVersion: '0.154.0' }).model).toBe('gpt-5.6-sol');
        expect(resolveLatestModel(null, 'codex', { kind: 'machine', agentVersion: '0.158.0' }).model).toBe('gpt-6-sol');
        expect(resolveLatestModel(null, 'codex', { kind: 'machine', agentVersion: '0.166.0' }).model).toBe('gpt-6.1-sol');
        // B-949: gpt-6.2-sol entered the bundled catalog in 0.169.1, not 0.169.0.
        expect(resolveLatestModel(null, 'codex', { kind: 'machine', agentVersion: '0.169.0' }).model).toBe('gpt-6.1-sol');
        expect(resolveLatestModel(null, 'codex', { kind: 'machine', agentVersion: '0.169.1' }).model).toBe('gpt-6.2-sol');
        expect(resolveLatestModel(null, 'codex', { kind: 'machine', agentVersion: '0.171.0' }).model).toBe('gpt-6.2-sol');
    });
});

describe('machine configuration wins over follow-latest (codex / gemini)', () => {
    it('a model pinned in the machine config → send nothing, report it', () => {
        expect(resolveLatestModel(null, 'codex', { kind: 'session', catalog: CODEX_166, configuredModel: 'gpt-5.6-sol' }))
            .toMatchObject({ model: null, configured: 'gpt-5.6-sol', label: 'gpt-5.6-sol', limited: false, newest: 'gpt-6.2-sol' });
        expect(resolveLatestModel(null, 'gemini', { kind: 'session', catalog: [{ code: 'gemini-3.1-pro-preview' }], configuredModel: 'gemini-2.5-flash' }).model).toBeNull();
        expect(resolveLatestModel(null, 'codex', { kind: 'machine', agentVersion: '0.166.0', configuredModel: 'gpt-5.6-sol' }).configured).toBe('gpt-5.6-sol');
    });

    it('nothing pinned (null) → newest of the tier as before', () => {
        expect(resolveLatestModel(null, 'codex', { kind: 'session', catalog: CODEX_166, configuredModel: null }))
            .toMatchObject({ model: 'gpt-6.1-sol', configured: null });
    });

    it('a session wrapper that does not report its config sends nothing; the launcher label still guesses', () => {
        expect(resolveLatestModel(null, 'codex', { kind: 'session', catalog: CODEX_166 }).model).toBeNull();
        expect(resolveLatestModel(null, 'codex', { kind: 'machine', agentVersion: '0.166.0' }).model).toBe('gpt-6.1-sol');
    });

    it('applies to codex and gemini only', () => {
        expect(MACHINE_CONFIG_AGENTS).toEqual(['codex', 'gemini']);
        expect(resolveLatestModel(null, 'gemini', { kind: 'session', catalog: [{ code: 'gemini-3.1-pro-preview' }] }).model).toBeNull();
        expect(resolveLatestModel(null, 'gemini', { kind: 'session', catalog: [{ code: 'gemini-3.1-pro-preview' }], configuredModel: null }).model).toBe('gemini-3.1-pro-preview');
    });

    it('B-883: a Claude machine config (settings model / ANTHROPIC_MODEL) wins too: send nothing, report it', () => {
        expect(resolveLatestModel(null, 'claude', { kind: 'session', capabilities: [CLAUDE_OPUS_55_CAPABILITY], configuredModel: 'opus[1m]' }))
            .toMatchObject({ model: null, configured: 'opus[1m]', label: 'opus[1m]', newest: 'claude-opus-5-5' });
        expect(resolveLatestModel(null, 'claude', { kind: 'machine', cliVersion: '0.2.202', configuredModel: 'claude-opus-5-5[1m]' }).configured).toBe('claude-opus-5-5[1m]');
    });

    it('B-883: a Claude wrapper that does not report its config (absent) still follows latest, unlike codex', () => {
        expect(resolveLatestModel(null, 'claude', { kind: 'session', capabilities: [CLAUDE_OPUS_55_CAPABILITY] }).model).toBe('claude-opus-5-5[1m]');
    });
});

describe('resolveLatestModel — gemini', () => {
    it('picks the newest flagship (neon/pro) from the session catalog, else machine default', () => {
        const legacyCatalog = [{ code: 'gemini-2.5-pro' }, { code: 'gemini-3.1-pro-preview' }, { code: 'gemini-3-flash-preview' }];
        expect(resolveLatestModel(null, 'gemini', { kind: 'session', catalog: legacyCatalog, configuredModel: null }).model).toBe('gemini-3.1-pro-preview');
        const g4Catalog = [{ code: 'gemini-3.1-pro-preview' }, { code: 'gemini-4-neon' }, { code: 'gemini-4-carbon' }];
        expect(resolveLatestModel(null, 'gemini', { kind: 'session', catalog: g4Catalog, configuredModel: null }).model).toBe('gemini-4-neon');
        expect(resolveLatestModel(null, 'gemini', { kind: 'session', catalog: [], configuredModel: null }).model).toBeNull();
        expect(resolveLatestModel(null, 'gemini', { kind: 'none' }).model).toBe('gemini-4-neon');
    });

    it('agents without a tier never resolve', () => {
        expect(resolveLatestModel(null, 'pi', { kind: 'none' }).model).toBeNull();
        expect(resolveLatestModel(null, 'openclaw', { kind: 'none' }).model).toBeNull();
    });
});

describe('isResolvedLatestModel', () => {
    it('matches only the id latest resolves to in that context', () => {
        const ctx = { kind: 'session' as const, capabilities: [CLAUDE_OPUS_55_CAPABILITY] };
        // B-883: latest is the 1M twin; the plain id (1M switched off) is a pin.
        expect(isResolvedLatestModel(null, 'claude', ctx, 'claude-opus-5-5[1m]')).toBe(true);
        expect(isResolvedLatestModel(null, 'claude', ctx, 'claude-opus-5-5')).toBe(false);
        expect(isResolvedLatestModel(null, 'claude', ctx, 'opus')).toBe(false);
        expect(isResolvedLatestModel(null, 'codex', { kind: 'session', catalog: CODEX_154, configuredModel: null }, 'gpt-5.6-sol')).toBe(true);
        expect(isResolvedLatestModel(null, 'codex', { kind: 'session', catalog: CODEX_166, configuredModel: null }, 'gpt-5.6-sol')).toBe(false);
    });
});

describe('parseLatestModelTable', () => {
    it('accepts the bundled table and rejects bad shapes / regexes', () => {
        expect(parseLatestModelTable(BUNDLED_LATEST_MODELS)).toEqual(BUNDLED_LATEST_MODELS);
        expect(parseLatestModelTable({ version: 1 })).toBeNull();
        expect(parseLatestModelTable({ version: 1, agents: { claude: { tier: 'opus', pattern: '(', models: [] } } })).toBeNull();
    });

    it('a broken server tier falls back to the bundled one at resolve time', () => {
        const table = { version: 9, agents: { codex: { tier: 'sol', pattern: '(', models: [] } } } as LatestModelTable;
        expect(resolveLatestModel(table, 'codex', { kind: 'none' }).model).toBe('gpt-6.2-sol');
    });
});

describe('B-883b: account/provider without 1M', () => {
    it('follows latest without [1m] once the wrapper recorded a refusal', () => {
        const ctx = { kind: 'session' as const, capabilities: [CLAUDE_OPUS_55_CAPABILITY], configuredModel: null };
        expect(resolveLatestModel(null, 'claude', ctx).model).toBe('claude-opus-5-5[1m]');
        expect(resolveLatestModel(null, 'claude', { ...ctx, longContextUnsupported: true })).toMatchObject({ model: 'claude-opus-5-5', label: 'Opus 5.5', limited: false });
        expect(resolveLatestModel(null, 'claude', { kind: 'machine', longContextUnsupported: true }).model).toBe('claude-opus-5-5');
        // A machine config pin still wins.
        expect(resolveLatestModel(null, 'claude', { ...ctx, configuredModel: 'opus[1m]', longContextUnsupported: true }).model).toBeNull();
    });

    it('reads metadata.longContextUnsupported through a whitelist', () => {
        expect(readLongContextUnsupported({ reason: 'Extra usage is required', at: 5 })).toEqual({ reason: 'Extra usage is required', at: 5 });
        expect(readLongContextUnsupported({ reason: 'x'.repeat(400), at: 5 })?.reason).toHaveLength(300);
        for (const bad of [null, undefined, true, 'x', { reason: 1, at: 5 }, { reason: 'x' }, { reason: 'x', at: NaN }]) {
            expect(readLongContextUnsupported(bad)).toBeNull();
        }
    });
});
