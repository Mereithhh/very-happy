import { describe, expect, it } from 'vitest';
import {
    attenuatePermissionTier,
    evaluateHandoffPolicy,
    orgReadOnlyMode,
    isDirectoryAllowed,
    normalizeOrgTeamSettings,
    redactOrgSecrets,
} from './orgTeams';

describe('B-1041 orgTeams security & policy helpers', () => {
    it('only offers read-only questions on workers with a native read-only mode', () => {
        expect(orgReadOnlyMode('claude')).toBe('plan');
        expect(orgReadOnlyMode('codex')).toBe('read-only');
        for (const engine of ['pi', 'agy', 'dsh', 'gemini', 'unknown']) expect(orgReadOnlyMode(engine)).toBeNull();
    });
    it('attenuates permission tiers strictly (never escalates)', () => {
        expect(attenuatePermissionTier('readonly', 'autonomous')).toBe('readonly');
        expect(attenuatePermissionTier('autonomous', 'readonly')).toBe('readonly');
        expect(attenuatePermissionTier('owner_gated', 'autonomous')).toBe('owner_gated');
        expect(attenuatePermissionTier('autonomous', 'autonomous')).toBe('autonomous');
    });

    it('evaluates handoff caller policy and approval gates accurately', () => {
        const base = {
            callerAccountId: 'colleague-1',
            ownerAccountId: 'owner-1',
            agentPaused: false,
            agentEnabled: true,
            agentApprovalStatus: 'approved' as const,
            orgFreezeExternalHandoffs: false,
            callerScope: 'team_members' as const,
            allowedCallerIds: [],
            acceptMode: 'team_auto_cross_approve' as const,
            trustedTeamIds: [],
            sharedTeamIds: ['team-infra'],
            requestTeamId: 'team-infra',
        };

        expect(evaluateHandoffPolicy({ ...base, callerAccountId: 'owner-1' })).toEqual({
            allowed: true, requiresApproval: false, reason: 'owner_direct',
        });
        expect(evaluateHandoffPolicy({ ...base, agentPaused: true })).toEqual({
            allowed: false, reason: 'agent_paused',
        });
        expect(evaluateHandoffPolicy({ ...base, orgFreezeExternalHandoffs: true })).toEqual({
            allowed: false, reason: 'org_frozen',
        });
        expect(evaluateHandoffPolicy({ ...base, callerScope: 'owner_only' })).toEqual({
            allowed: false, reason: 'caller_not_allowed',
        });
        expect(evaluateHandoffPolicy(base)).toEqual({
            allowed: true, requiresApproval: false, reason: 'same_team',
        });
        expect(evaluateHandoffPolicy({
            ...base,
            callerScope: 'org_members',
            sharedTeamIds: [],
            requestTeamId: 'team-other',
        })).toEqual({
            allowed: true, requiresApproval: true, reason: 'approval_required',
        });
        expect(evaluateHandoffPolicy({
            ...base,
            acceptMode: 'owner_approve_first',
        })).toEqual({
            allowed: true, requiresApproval: true, reason: 'approval_required',
        });
        expect(evaluateHandoffPolicy({
            ...base,
            acceptMode: 'owner_approve_first',
            trustedTeamIds: ['team-infra'],
        })).toEqual({
            allowed: true, requiresApproval: false, reason: 'trusted_team',
        });
    });

    it('guards allowedDirectories against path traversal and sibling prefixes', () => {
        expect(isDirectoryAllowed('/srv/repos/app/sub', ['/srv/repos/app'])).toBe(true);
        expect(isDirectoryAllowed('/srv/repos/app-evil', ['/srv/repos/app'])).toBe(false);
        expect(isDirectoryAllowed('/srv/repos/app/../../etc/passwd', ['/srv/repos/app'])).toBe(false);
        expect(isDirectoryAllowed('/any/path', [])).toBe(true);
    });

    it('redacts common secrets without mangling normal code or IDs', () => {
        const fakeAws = `AKIA${'0123456789ABCDEF'}`;
        const fakeOpenAi = `sk-proj-${'abcdefghijklmnopqrstuvwxyz123456'}`;
        const fakeGh = `ghp_${'a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6q7r8'}`;
        const sample = `Normal session cmx12345 and key ${fakeAws} plus ${fakeOpenAi} and ${fakeGh}.`;
        const res = redactOrgSecrets(sample);
        expect(res.redactedCount).toBe(3);
        expect(res.text).toContain('Normal session cmx12345');
        expect(res.text).not.toContain(fakeAws);
        expect(res.text).not.toContain(fakeOpenAi);
        expect(res.text).not.toContain(fakeGh);
        expect(res.kinds).toEqual(expect.arrayContaining(['aws_access_key', 'anthropic_or_openai_key', 'github_token']));
    });

    it('normalizes OrgTeamSettings defaults cleanly', () => {
        const defaults = normalizeOrgTeamSettings({});
        expect(defaults.autoClaimIssues).toBe(false);
        expect(defaults.autoCreateIssueRoom).toBe(true);
        expect(defaults.requireIssueReview).toBe(true);
        expect(normalizeOrgTeamSettings({ autoClaimIssues: true }).autoClaimIssues).toBe(true);
    });
});
