import { describe, expect, it } from 'vitest';
import { MAIN_AGENT_ENGINES, ROLE_WORKER_VERSION, canDispatchIssue } from './agentRoles';
import { OrgAgentHarnessSchema } from './orgs';
import { TeamAssistantSchema } from './teams';
import { ISSUE_ASSIGNABLE_AGENTS } from './issues';

describe('agent role contracts', () => {
    it.each(['claude', 'codex', 'agy', 'dsh'])('%s is available for all roles', id => {
        expect(MAIN_AGENT_ENGINES).toContain(id);
        expect(TeamAssistantSchema.parse(id)).toBe(id);
        expect(OrgAgentHarnessSchema.parse(id)).toBe(id);
        expect(ISSUE_ASSIGNABLE_AGENTS).toContain(id);
        expect(canDispatchIssue(id, ROLE_WORKER_VERSION)).toBe(true);
        expect(canDispatchIssue(id, 1)).toBe(['claude', 'codex'].includes(id));
    });
    it('keeps existing adapters and rejects unknown agents even with a high version', () => {
        expect(TeamAssistantSchema.parse('pi-acp')).toBe('pi-acp');
        expect(OrgAgentHarnessSchema.parse('gemini')).toBe('gemini');
        expect(canDispatchIssue('pi', 1)).toBe(true);
        expect(canDispatchIssue('unknown', 99)).toBe(false);
    });
});
