import { normalizeAgentKey, type AgentKey } from '@/sync/agentDefaults';
import { machineHasAgentAccounts, type AgentProfilesState, type SpawnAccountChoice } from '@/sync/agentProfiles';
import type { Settings } from '@/sync/settings';
import { pushRecentMachinePath, type RecentMachinePath } from '@/utils/quickChat';
import { isInsideTeamWorktree, withoutTeamWorktrees } from '@/utils/teamWorktree';

export interface PathPresetItem {
    id: string;
    path: string;
    label?: string;
}

export interface NewSessionDefaultsInput {
    agent: string;
    machineId: string;
    path: string;
    accountChoice?: SpawnAccountChoice;
    currentNewSessionAgent: string | null | undefined;
    currentRecents: readonly RecentMachinePath[] | null | undefined;
    machineProfiles?: AgentProfilesState | null;
    machineOnline?: boolean;
    hasProjectAccountOverride?: boolean;
}

export interface NewSessionDefaultsPlan {
    settingsDelta: Partial<Pick<Settings, 'newSessionAgent' | 'recentMachinePaths'>>;
    accountDefaultChange: { machineId: string; agent: AgentKey; accountId: string | null } | null;
    hasChanges: boolean;
}

/**
 * Pure planner for saving the new-session launcher's current target fields
 * (agent, machine + directory, and optional explicit machine account) as the
 * defaults used by future quick new chats (B-1063).
 */
export function computeNewSessionDefaultsPlan(input: NewSessionDefaultsInput): NewSessionDefaultsPlan {
    const normalizedAgent = normalizeAgentKey(input.agent);
    const settingsDelta: Partial<Pick<Settings, 'newSessionAgent' | 'recentMachinePaths'>> = {};

    if (normalizeAgentKey(input.currentNewSessionAgent) !== normalizedAgent) {
        settingsDelta.newSessionAgent = normalizedAgent;
    }

    const trimmedPath = input.path.trim();
    const recents = [...(input.currentRecents ?? [])];
    if (input.machineId && trimmedPath && !isInsideTeamWorktree(trimmedPath)) {
        const cleaned = withoutTeamWorktrees(recents);
        const top = cleaned[0];
        if (!top || top.machineId !== input.machineId || top.path !== trimmedPath) {
            settingsDelta.recentMachinePaths = pushRecentMachinePath(recents, {
                machineId: input.machineId,
                path: trimmedPath,
            });
        }
    }

    let accountDefaultChange: NewSessionDefaultsPlan['accountDefaultChange'] = null;
    if (
        input.accountChoice !== undefined
        && !input.hasProjectAccountOverride
        && input.machineOnline
        && input.machineProfiles
        && machineHasAgentAccounts(input.machineProfiles, normalizedAgent)
    ) {
        const currentDefault = input.machineProfiles.defaults[normalizedAgent] ?? null;
        if (currentDefault !== input.accountChoice) {
            accountDefaultChange = {
                machineId: input.machineId,
                agent: normalizedAgent,
                accountId: input.accountChoice,
            };
        }
    }

    return {
        settingsDelta,
        accountDefaultChange,
        hasChanges: Object.keys(settingsDelta).length > 0 || accountDefaultChange !== null,
    };
}

export function isDirectoryBookmarked(
    presets: readonly PathPresetItem[] | null | undefined,
    path: string,
): boolean {
    const trimmed = path.trim();
    if (!trimmed) return false;
    return (presets ?? []).some((p) => p.path === trimmed);
}

export function toggleDirectoryBookmark(
    presets: readonly PathPresetItem[] | null | undefined,
    path: string,
    createId: () => string,
): { next: PathPresetItem[]; saved: boolean } | null {
    const trimmed = path.trim();
    if (!trimmed) return null;
    const list = [...(presets ?? [])];
    const existing = list.some((p) => p.path === trimmed);
    if (existing) {
        return {
            next: list.filter((p) => p.path !== trimmed),
            saved: false,
        };
    }
    return {
        next: [...list, { id: createId(), path: trimmed }],
        saved: true,
    };
}
