import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * B-370 wiring guard (source assertions, same style as help/helpScreen.test.ts):
 * the pure functions are unit-tested next to them; this pins that the screens
 * actually consume them for pi instead of the Claude path.
 */
const settings = readFileSync(new URL('./SettingsRoutes.tsx', import.meta.url), 'utf8');
const agentInput = readFileSync(new URL('../session/AgentInput.tsx', import.meta.url), 'utf8');

describe('Settings → Agents renders pi as its own row', () => {
    it('iterates agentKeys (which now include pi) and feeds pi the published model list, not Claude aliases', () => {
        expect(settings).toContain('{agentKeys.map((agent) => {');
        expect(settings).toContain("import { withPiDefaults } from '@/sync/piModelOptions';");
        expect(settings).toContain("const modelOptions = localizeModelDescriptions(agent, localizeModelNames(agent, agent === 'pi' ? piModelOptions : getLauncherModelModes(agent, catalogs, translate, latestTable), t)");
        // B-978: pi goes through the per-machine catalogs (daemon `pi --list-models` tables first).
        expect(settings).toContain("collectRecentCatalogs(allSessions, 'pi', undefined, allMachines)");
        expect(settings).toContain('withPiDefaults(piCatalogs, [piModelOverride])');
    });
});

describe('B-975b: Settings → Codex effort', () => {
    it('lists settingsCodexEffort levels from the machine catalogs and selects the saved one', () => {
        expect(settings).toContain("settingsCodexEffort({ modelMode: resolved.modelMode, catalogs, table: latestTable, saved: savedEffort })");
        expect(settings).toContain('namedEffortOptions(codexEffort?.levels ?? getEffortLevelsForModel(agent, effectiveModel, piEffortCatalog), t)');
        expect(settings).toContain("value={savedEffort ?? '__code_default__'}");
    });

    it('B-978: pi levels come from the machines’ thinking-capable models', () => {
        expect(settings).toContain('piCatalogs.map((catalog) => piDraftThoughtLevels(catalog, effectiveModel))');
    });
});

describe('session selectors write through the session flavor', () => {
    // B-848 (B-849a): a composer pick no longer writes the account default; only the
    // explicit 「设为新会话默认」 does, still through the session flavor (acp → pi slot).
    it('AgentInput writes the account default only from 设为新会话默认, through setAgentDefaultOverride(…, flavor, …)', () => {
        expect(agentInput).toContain("if (!geminiLegacyReadOnly) next = setAgentDefaultOverride(next, flavor, 'modelMode', displayedModelKey ? modelPickToStore(displayedModelKey) : null);");
        expect(agentInput).toContain("next = setAgentDefaultOverride(next, flavor, 'effortLevel',");
        expect(agentInput).not.toContain('modelOverrideAfterSessionPick');
        expect(agentInput).toContain('const agentDefaults = resolveAgentDefaultConfig(agentDefaultOverrides, flavor);');
        // honesty subtitles cover pi too (it publishes permissionMode + currentModelCode); steer/live-RPC stay Claude-only
        expect(agentInput).toContain("const publishesModeFacts = isClaudeFlavor || isPiAgent(flavor) && !independentAcp || flavor === 'dsh' || flavor === 'agy';");
        expect(agentInput).toContain('const permissionDisplayState = publishesModeFacts');
        expect(agentInput).toContain('const permissionSubtitle = !session ? undefined : (() => {');
    });
});
