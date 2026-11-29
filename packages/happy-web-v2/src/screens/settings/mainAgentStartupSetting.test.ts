// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { AccountSettingsSchema } from '@slopus/happy-wire';
import { applySettings, settingsDefaults, settingsParse } from '@/sync/settings';
import { mainAgentAdvancedVisible } from './mainAgentSettingsModel';

describe('「打开 app 先进主 agent」 (B-991) — synced, default off, old clients unaffected', () => {
    it('defaults to off', () => {
        expect(settingsDefaults.mainAgentStartup).toBe(false);
        expect(settingsParse({}).mainAgentStartup).toBe(false);
    });
    it('a blob written by an older client (no field) reads as off; a newer value is kept', () => {
        expect(settingsParse({ schemaVersion: 1, viewInline: true }).mainAgentStartup).toBe(false);
        expect(settingsParse({ mainAgentStartup: true }).mainAgentStartup).toBe(true);
    });
    it('an older client\'s write keeps the field: unknown keys survive parse + apply', () => {
        // what an old client does: parse the stored object, change one of ITS fields, write the whole object back
        const stored = { ...settingsDefaults, mainAgentStartup: true };
        const { mainAgentStartup: _dropped, ...oldShape } = AccountSettingsSchema.shape;
        expect(Object.keys(oldShape)).not.toContain('mainAgentStartup');
        const written = applySettings(settingsParse(stored), { viewInline: true });
        expect(written.mainAgentStartup).toBe(true);
    });
    it('no zod default (the ghost-pending rule): a partial parse of {} adds nothing', () => {
        expect(AccountSettingsSchema.partial().parse({})).not.toHaveProperty('mainAgentStartup');
    });
});

describe('mainAgentAdvancedVisible (P2-2)', () => {
    const base = { enabled: false, open: false, target: null, loading: false };
    it('not enabled: only the machine pick, the rest folded', () => {
        expect(mainAgentAdvancedVisible(base)).toBe(false);
    });
    it('opened, enabled, or a deep link into a folded row → shown', () => {
        expect(mainAgentAdvancedVisible({ ...base, open: true })).toBe(true);
        expect(mainAgentAdvancedVisible({ ...base, enabled: true })).toBe(true);
        expect(mainAgentAdvancedVisible({ ...base, target: 'mainAgent.skillRoots' })).toBe(true);
        expect(mainAgentAdvancedVisible({ ...base, target: 'mainAgent.machine' })).toBe(false);
    });
});
