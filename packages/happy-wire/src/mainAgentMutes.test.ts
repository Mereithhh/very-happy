import { describe, expect, it } from 'vitest';
import { automationMuteOf, MAIN_AGENT_MUTED_AUTOMATIONS_DEFAULT, MainAgentMutedAutomationsSchema, readMainAgentMutedAutomations, readMainAgentProactive, withAutomationMute } from './mainAgentProactive';

describe('B-989 mutedAutomations', () => {
    it('defaults to none when absent or broken', () => {
        expect(MAIN_AGENT_MUTED_AUTOMATIONS_DEFAULT).toEqual([]);
        expect(readMainAgentMutedAutomations(null)).toEqual([]);
        expect(readMainAgentMutedAutomations({ mutedAutomations: 'x' })).toEqual([]);
        expect(readMainAgentMutedAutomations({ mutedAutomations: [{ automationId: '', until: 1 }, { automationId: 'a', until: 'soon' }, { automationId: 'b', until: null }] }))
            .toEqual([{ automationId: 'b', until: null }]);
    });

    it('schema accepts the stored shape', () => {
        expect(MainAgentMutedAutomationsSchema.safeParse([{ automationId: 'a', until: 5 }, { automationId: 'b', until: null }]).success).toBe(true);
        expect(MainAgentMutedAutomationsSchema.safeParse([{ automationId: 'a' }]).success).toBe(false);
    });

    it('a mute is in force until its time; null = for good', () => {
        const mutes = [{ automationId: 'a', until: 100 }, { automationId: 'b', until: null }];
        expect(automationMuteOf(mutes, 'a', 99)).not.toBeNull();
        expect(automationMuteOf(mutes, 'a', 100)).toBeNull();
        expect(automationMuteOf(mutes, 'b', 10 ** 13)).not.toBeNull();
        expect(automationMuteOf(mutes, 'c', 0)).toBeNull();
    });

    it('withAutomationMute keeps every other field, replaces the row, drops expired, unmutes', () => {
        const prev = { v: 1, proactive: { level: 'report' }, quietHours: { enabled: true }, mutedAutomations: [{ automationId: 'old', until: 5 }, { automationId: 'a', until: 50 }] };
        const muted = withAutomationMute(prev, 'a', null, 10);
        expect(muted).toMatchObject({ proactive: { level: 'report' }, quietHours: { enabled: true }, updatedAt: 10 });
        expect(muted.mutedAutomations).toEqual([{ automationId: 'a', until: null }]);
        expect(withAutomationMute(muted, 'a', 'off', 11).mutedAutomations).toEqual([]);
    });

    it('lives outside proactive: an old-Web style proactive rewrite keeps it', () => {
        const withMute = withAutomationMute({ v: 1, proactive: { level: 'follow' } }, 'a', null, 1);
        // pre-B-989 Web: { ...base, proactive: { ...readMainAgentProactive(...) } }
        const oldWebWrite = { ...withMute, proactive: { ...readMainAgentProactive(withMute), level: 'report' } };
        expect(readMainAgentMutedAutomations(oldWebWrite)).toEqual([{ automationId: 'a', until: null }]);
    });
});
