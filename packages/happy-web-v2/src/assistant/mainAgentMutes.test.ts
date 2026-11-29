import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MAIN_AGENT_MUTE_WEEK_MS, readMainAgentProactive } from '@slopus/happy-wire';
import { decodeKvJson, encodeKvJson } from './mainAgent';
import { withProactive } from './mainAgentProactive';

const kv = vi.hoisted(() => ({ value: null as string | null, version: 3, writes: [] as Array<{ value: string; version: number }>, conflictOnce: false }));
vi.mock('@/sync/apiKv', () => ({
    kvGet: async () => (kv.value ? { key: 'vh.main-agent-config.v1', value: kv.value, version: kv.version } : null),
    kvMutate: async (_c: unknown, muts: Array<{ value: string; version: number }>) => {
        if (kv.conflictOnce) { kv.conflictOnce = false; kv.version++; return { success: false, errors: [{ key: 'k', error: 'version-mismatch', version: kv.version, value: kv.value }] }; }
        kv.writes.push(muts[0]); kv.value = muts[0].value; kv.version++;
        return { success: true, results: [{ key: 'k', version: kv.version }] };
    },
}));

import { currentMute, muteUntil, saveAutomationMute } from './mainAgentMutes';

const creds = { token: 't', secret: new Uint8Array(32) } as never;
const NOW = Date.UTC(2026, 10, 29, 4);

describe('B-989 automation mute (Web)', () => {
    beforeEach(() => { kv.value = encodeKvJson({ v: 1, proactive: { level: 'report', dailyWakes: 5 }, quietHours: { enabled: true, start: '23:00', end: '08:00', tz: 'UTC' }, skillRoots: ['/x'] }); kv.version = 3; kv.writes = []; kv.conflictOnce = false; });

    it('7 天 / 一直 / 恢复', () => {
        expect(muteUntil('week', NOW)).toBe(NOW + MAIN_AGENT_MUTE_WEEK_MS);
        expect(muteUntil('forever', NOW)).toBeNull();
        expect(muteUntil('off', NOW)).toBe('off');
    });

    it('writes mutedAutomations with the read version and keeps every other field', async () => {
        expect(await saveAutomationMute(creds, 'auto-1', 'week', NOW)).toBe(true);
        expect(kv.writes[0].version).toBe(3);
        const saved = decodeKvJson(kv.writes[0].value) as Record<string, unknown>;
        expect(saved).toMatchObject({ proactive: { level: 'report', dailyWakes: 5 }, quietHours: { enabled: true }, skillRoots: ['/x'] });
        expect(saved.mutedAutomations).toEqual([{ automationId: 'auto-1', until: NOW + MAIN_AGENT_MUTE_WEEK_MS }]);
        expect(currentMute(saved, 'auto-1', NOW)).not.toBeNull();
        expect(currentMute(saved, 'auto-1', NOW + MAIN_AGENT_MUTE_WEEK_MS)).toBeNull();
        expect(await saveAutomationMute(creds, 'auto-1', 'off', NOW)).toBe(true);
        expect((decodeKvJson(kv.value!) as Record<string, unknown>).mutedAutomations).toEqual([]);
    });

    it('re-reads and retries once on a version conflict', async () => {
        kv.conflictOnce = true;
        expect(await saveAutomationMute(creds, 'auto-1', 'forever', NOW)).toBe(true);
        expect(kv.writes).toHaveLength(1);
        expect((decodeKvJson(kv.value!) as Record<string, unknown>).mutedAutomations).toEqual([{ automationId: 'auto-1', until: null }]);
    });

    it('the 主动程度 save (withProactive) keeps the mutes', async () => {
        await saveAutomationMute(creds, 'auto-1', 'forever', NOW);
        const raw = decodeKvJson(kv.value!);
        const next = withProactive(raw, { ...readMainAgentProactive(raw), level: 'off' }, NOW + 1);
        expect(next.mutedAutomations).toEqual([{ automationId: 'auto-1', until: null }]);
    });
});
