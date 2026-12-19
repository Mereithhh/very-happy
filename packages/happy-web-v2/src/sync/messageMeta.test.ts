import { describe, expect, it } from 'vitest';
import { resolveMessageModeMeta } from './messageMeta';

function session(partial: {
    permissionMode?: string | null;
    modelMode?: string | null;
    effortLevel?: string | null;
    flavor?: string;
}) {
    return {
        permissionMode: partial.permissionMode ?? null,
        modelMode: partial.modelMode ?? null,
        effortLevel: partial.effortLevel ?? null,
        metadata: partial.flavor ? ({ flavor: partial.flavor, ...(partial.flavor === 'acp' ? { piSessionId: 'pi-legacy' } : {}) } as any) : null,
    } as any;
}

describe('resolveMessageModeMeta (B-103)', () => {
    it.each(['dsh', 'agy'])('preserves a %s native or account selection unless explicitly changed', flavor => {
        const s = session({ flavor });
        const code = flavor === 'agy' ? 'gemini-5-neon' : 'deepseek-flash';
        s.metadata.models = [{ code, value: code }];
        s.metadata.currentModelCode = 'pinned';
        expect(resolveMessageModeMeta(s).model).toBeUndefined();
        s.metadata.currentModelCode = undefined;
        s.metadata.agentProfile = { kind: flavor + '-api', status: 'active', id: 'test' };
        expect(resolveMessageModeMeta(s).model).toBeUndefined();
        s.modelMode = 'my-choice';
        expect(resolveMessageModeMeta(s).model).toBe(flavor === 'dsh' ? undefined : 'my-choice');
        s.metadata.agentProfile = null;
        expect(resolveMessageModeMeta(s).model).toBe('my-choice');
    });

    it('claude fresh session sends EXPLICIT null model/effort (machine-default reset)', () => {
        const meta = resolveMessageModeMeta(session({}));
        // null (present) — not omitted: the CLI decodes null → undefined → SDK
        // runs the machine's own /model + adaptive thinking; an omitted field
        // would leave the CLI's sticky state in force.
        expect(meta.model).toBeNull();
        expect(meta.effort).toBeNull();
        expect('model' in meta).toBe(true);
        expect('effort' in meta).toBe(true);
    });

    it('claude defaults to pinned Opus 5.5 only when the wrapper advertises it', () => {
        const capable = { permissionMode: null, modelMode: null, effortLevel: null,
            metadata: { flavor: 'claude', capabilities: ['claude-steer-v1', 'claude-opus-5-5-v1'] } } as any;
        expect(resolveMessageModeMeta(capable).model).toBe('claude-opus-5-5[1m]');
        // Older wrappers bundle Claude Code < 2.1.280, which 400s on Opus 5.5.
        const old = { ...capable, metadata: { flavor: 'claude', capabilities: ['claude-steer-v1'] } };
        expect(resolveMessageModeMeta(old).model).toBeNull();
        // A synced override still wins over the code default.
        expect(resolveMessageModeMeta(capable, { agentDefaultOverrides: { claude: { modelMode: 'sonnet' } } } as any).model).toBe('sonnet');
        expect(resolveMessageModeMeta(capable, { agentDefaultOverrides: { claude: { modelMode: 'default' } } } as any).model).toBeNull();
        // A pinned Opus 5.5 override (picked in another session) must not
        // break sessions on wrappers that cannot run it.
        expect(resolveMessageModeMeta(old, { agentDefaultOverrides: { claude: { modelMode: 'claude-opus-5-5[1m]' } } } as any).model).toBeNull();
        expect(resolveMessageModeMeta(capable, { agentDefaultOverrides: { claude: { modelMode: 'claude-opus-5-5[1m]' } } } as any).model).toBe('claude-opus-5-5[1m]');
    });

    it("explicit 'default' model still maps to null; picked values pass through", () => {
        expect(resolveMessageModeMeta(session({ modelMode: 'default' })).model).toBeNull();
        expect(resolveMessageModeMeta(session({ modelMode: 'fable' })).model).toBe('fable');
        expect(resolveMessageModeMeta(session({ effortLevel: 'high' })).effort).toBe('high');
    });

    it('settings override wins over the implicit default', () => {
        const meta = resolveMessageModeMeta(session({}), {
            agentDefaultOverrides: { claude: { effortLevel: 'low', modelMode: 'sonnet' } },
        } as any);
        expect(meta.effort).toBe('low');
        expect(meta.model).toBe('sonnet');
    });

    it('non-claude flavors keep omit-when-unset semantics (their runners are not audited for null)', () => {
        const meta = resolveMessageModeMeta(session({ flavor: 'gemini' }));
        expect('model' in meta).toBe(false);
        expect('effort' in meta).toBe(false);
    });

    it('permissionMode passes through when set, omitted when null', () => {
        expect(resolveMessageModeMeta(session({ permissionMode: 'plan' })).permissionMode).toBe('plan');
        expect('permissionMode' in resolveMessageModeMeta(session({}))).toBe(false);
    });

    it('B-262 A2: falls back to the synced override only — never to the code default (yolo)', () => {
        const overrides = (mode?: string) => ({ agentDefaultOverrides: mode ? { claude: { permissionMode: mode } } : {} });
        expect(resolveMessageModeMeta(session({}), overrides('bypassPermissions')).permissionMode).toBe('bypassPermissions');
        // override=plan is a downgrade guess for a session with no local value: omitted (today it would be sent)
        expect('permissionMode' in resolveMessageModeMeta(session({}), overrides('plan'))).toBe(false);
        expect('permissionMode' in resolveMessageModeMeta(session({}), overrides('dontAsk'))).toBe(false);
        expect('permissionMode' in resolveMessageModeMeta(session({}), overrides())).toBe(false);
        // local wins over override, symmetrically
        expect(resolveMessageModeMeta(session({ permissionMode: 'plan' }), overrides('bypassPermissions')).permissionMode).toBe('plan');
        // non-claude vocab untouched
        expect(resolveMessageModeMeta(session({ flavor: 'codex' }), { agentDefaultOverrides: { codex: { permissionMode: 'read-only' } } }).permissionMode).toBe('read-only');
    });

    it('B-262 A1: a dead selector key never reaches the CLI (it would drop the whole message)', () => {
        expect(resolveMessageModeMeta(session({ permissionMode: 'dontAsk' })).permissionMode).toBe('default');
        expect(resolveMessageModeMeta(session({ permissionMode: 'yolo' })).permissionMode).toBe('bypassPermissions');
    });
});

describe('pi sessions (flavor acp) resolve against the pi slot (B-370)', () => {
    const claudeOverride = { modelMode: 'sonnet', effortLevel: 'low', permissionMode: 'bypassPermissions' };

    it('reads pi overrides, not claude ones, and keeps omit-when-unset for model/effort', () => {
        const meta = resolveMessageModeMeta(session({ flavor: 'acp' }), {
            agentDefaultOverrides: { claude: claudeOverride, pi: { modelMode: 'llm-hub/claude-fable-5-1' } },
        } as any);
        expect(meta.model).toBe('llm-hub/claude-fable-5-1');
        expect('effort' in meta).toBe(false);
        // claude's yolo override is no longer pi's
        expect('permissionMode' in meta).toBe(false);
    });

    it('with no pi override nothing is sent — never the code default (B-262 A2)', () => {
        const bare = resolveMessageModeMeta(session({ flavor: 'acp' }), { agentDefaultOverrides: { claude: claudeOverride } } as any);
        expect('model' in bare).toBe(false);
        expect('effort' in bare).toBe(false);
        expect('permissionMode' in bare).toBe(false);
    });

    it("speaks Claude's permission vocabulary: yolo → bypassPermissions, dead keys → default, upgrade-only override", () => {
        expect(resolveMessageModeMeta(session({ flavor: 'acp', permissionMode: 'yolo' })).permissionMode).toBe('bypassPermissions');
        expect(resolveMessageModeMeta(session({ flavor: 'acp', permissionMode: 'dontAsk' })).permissionMode).toBe('default');
        const overrides = (mode: string) => ({ agentDefaultOverrides: { pi: { permissionMode: mode } } } as any);
        expect(resolveMessageModeMeta(session({ flavor: 'acp' }), overrides('bypassPermissions')).permissionMode).toBe('bypassPermissions');
        expect('permissionMode' in resolveMessageModeMeta(session({ flavor: 'acp' }), overrides('default'))).toBe(false);
    });
});


it('clears stale ultra when switching to a model whose catalog does not support it', () => {
    const meta = resolveMessageModeMeta({ modelMode: 'gpt-5.6-luna', effortLevel: 'ultra', metadata: {
        flavor: 'codex', models: [{ code: 'gpt-5.6-luna', value: 'Luna', reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultReasoningEffort: 'medium' }],
    } } as any);
    expect(meta.effort).toBe('medium');
});


it('does not send the previous pi model thinking level along with a new model', () => {
    expect(resolveMessageModeMeta({ modelMode: 'small', effortLevel: 'xhigh', metadata: {
        flavor: 'acp', piSessionId: 'legacy', currentModelCode: 'deep', thoughtLevels: [{ code: 'xhigh', value: 'Extra high' }],
    } } as any)).toMatchObject({ model: 'small', effort: null });
});

describe('B-908: an account that switched 1M off', () => {
    const caps = ['claude-steer-v1', 'claude-opus-5-5-v1'];
    const fresh = { permissionMode: null, modelMode: null, effortLevel: null, metadata: { flavor: 'claude', capabilities: caps } } as any;
    const off = { agentDefaultOverrides: {}, claudeLongContextOptOut: true } as any;

    it('a new session following latest starts on the plain id', () => {
        expect(resolveMessageModeMeta(fresh).model).toBe('claude-opus-5-5[1m]');
        expect(resolveMessageModeMeta(fresh, off).model).toBe('claude-opus-5-5');
        expect(resolveMessageModeMeta(fresh, off).modelIntent).toBe('latest');
    });

    it('a session already running 1M keeps it (the opt-out never moves a running session)', () => {
        const running = { ...fresh, metadata: { ...fresh.metadata, currentModelCode: 'claude-opus-5-5[1m]' } };
        expect(resolveMessageModeMeta(running, off).model).toBe('claude-opus-5-5[1m]');
        const plain = { ...fresh, metadata: { ...fresh.metadata, currentModelCode: 'claude-opus-5-5' } };
        expect(resolveMessageModeMeta(plain, off).model).toBe('claude-opus-5-5');
    });

    it('an explicit pick wins either way', () => {
        expect(resolveMessageModeMeta({ ...fresh, modelMode: 'claude-fable-5-2[1m]' }, off).model).toBe('claude-fable-5-2[1m]');
    });

    it('an old wrapper (no Opus 5.5 capability, no currentModelCode) still gets the machine default', () => {
        const old = { ...fresh, metadata: { flavor: 'claude', capabilities: ['claude-steer-v1'] } };
        expect(resolveMessageModeMeta(old).model).toBeNull();
        expect(resolveMessageModeMeta(old, off).model).toBeNull();
    });
});

it.each(['acp', 'opencode'])('isolates default credentials and modes on %s', (flavor) => {
    const prefs = { modelMode: 'private', permissionMode: 'bypassPermissions' };
    const settings = { agentDefaultOverrides: { pi: prefs, claude: prefs } };
    const custom = { ...session({}), metadata: { flavor, capabilities: ['acp-session-mode-v1'], operatingModes: [{ code: 'custom', value: 'Custom' }] } };
    expect(resolveMessageModeMeta(custom, settings)).toEqual({});
    expect(resolveMessageModeMeta({ ...custom, permissionMode: 'custom' }, settings)).toEqual({ acpMode: 'custom' });
});

it('sends Gemini model picks only to session-scoped ACP selectors, never API accounts or legacy wrappers', () => {
    const pick = session({ flavor: 'gemini', modelMode: 'gemini-4-carbon' });
    expect(resolveMessageModeMeta(pick)).not.toHaveProperty('model');
    pick.metadata.capabilities = ['gemini-session-model-v1'];
    expect(resolveMessageModeMeta(pick)).toMatchObject({ model: 'gemini-4-carbon', modelIntent: 'gemini-4-carbon' });
    pick.metadata.configuredModel = 'machine';
    expect(resolveMessageModeMeta({ ...pick, modelMode: 'latest' })).toMatchObject({ model: null, modelIntent: 'latest' });
    pick.metadata.agentProfile = { kind: 'gemini-api' };
    expect(resolveMessageModeMeta(pick)).not.toHaveProperty('model');
});

it('never passes OpenClaw a local permission override', () => {
    expect(resolveMessageModeMeta(session({ flavor: 'openclaw', permissionMode: 'bypassPermissions' }))).toEqual({});
});
