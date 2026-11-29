/**
 * B-989: 「失败时不叫主 agent」 — per-automation mute, KV `vh.main-agent-config.v1`.mutedAutomations
 * (wire mainAgentProactive). Written from the automation detail page and the wake card; the daemon skips
 * a muted automation's failures (they still show in the morning brief). Every other config field is kept.
 */

import { automationMuteOf, MAIN_AGENT_MUTE_WEEK_MS, readMainAgentMutedAutomations, withAutomationMute, type MainAgentAutomationMute } from '@slopus/happy-wire';
import type { AuthCredentials } from '@/auth/tokenStorage';
import { kvGet, kvMutate } from '@/sync/apiKv';
import { decodeKvJson, encodeKvJson, MAIN_AGENT_CONFIG_KEY, parseMainAgentConfig } from './mainAgent';
import { useMainAgentStore } from './mainAgentStore';

export type MuteChoice = 'week' | 'forever' | 'off';

export function muteUntil(choice: MuteChoice, now: number): number | null | 'off' {
    return choice === 'week' ? now + MAIN_AGENT_MUTE_WEEK_MS : choice === 'forever' ? null : 'off';
}

/** The mute in force for this automation according to the loaded config, or null. */
export function currentMute(configRaw: unknown, automationId: string, now: number): MainAgentAutomationMute | null {
    return automationMuteOf(readMainAgentMutedAutomations(configRaw), automationId, now);
}

/** Read the newest config, apply the mute, write with its version; one retry on a conflict. */
export async function saveAutomationMute(creds: AuthCredentials, automationId: string, choice: MuteChoice, now: number = Date.now()): Promise<boolean> {
    for (let attempt = 0; attempt < 2; attempt++) {
        const item = await kvGet(creds, MAIN_AGENT_CONFIG_KEY);
        const raw = item ? decodeKvJson(item.value) : null;
        const merged = withAutomationMute(raw, automationId, muteUntil(choice, now), now);
        const res = await kvMutate(creds, [{ key: MAIN_AGENT_CONFIG_KEY, value: encodeKvJson(merged), version: item ? item.version : -1 }]);
        if (res.success) {
            useMainAgentStore.setState({ configRaw: merged, config: parseMainAgentConfig(merged), configVersion: res.results[0].version, configStatus: 'ready' });
            return true;
        }
    }
    return false;
}

export interface MuteCopy {
    label: string;
    hint: string;
    off: string;
    week: string;
    forever: string;
    mutedUntil: (when: string) => string;
    mutedForever: string;
    unmute: string;
    saved: string;
    failed: string;
}

const zh: MuteCopy = {
    label: '失败时不叫主 agent',
    hint: '这个自动化失败时不唤醒主 agent；失败仍记在「需要我决策」和早报里。',
    off: '照常叫',
    week: '7 天',
    forever: '一直',
    mutedUntil: (when) => `失败时不叫主 agent，到 ${when}`,
    mutedForever: '失败时不叫主 agent（一直）',
    unmute: '恢复',
    saved: '已保存',
    failed: '保存失败，请重试',
};

const en: MuteCopy = {
    label: "Don't wake the main agent on failure",
    hint: 'Failures of this automation no longer wake the main agent; they still show in Needs me and the morning brief.',
    off: 'Wake as usual',
    week: '7 days',
    forever: 'Always',
    mutedUntil: (when) => `Not waking the main agent on failure until ${when}`,
    mutedForever: 'Not waking the main agent on failure (always)',
    unmute: 'Resume',
    saved: 'Saved',
    failed: 'Could not save; try again',
};

export function muteCopy(lang: string): MuteCopy {
    return lang.startsWith('zh') ? zh : en;
}
