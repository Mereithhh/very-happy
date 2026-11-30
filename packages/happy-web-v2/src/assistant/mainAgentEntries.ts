/**
 * B-991 — the main agent as the front door: the phone home list's ask bar and
 * status line, the sidebar's 「N 件等你」, the empty detail pane, the draft
 * page's 「让主 agent 安排」, a session's ⋯ 「问主 agent」, the empty state's
 * one-tap questions and the 「打开 app 先进主 agent」 cold start.
 *
 * Every entry hands its text over with B-990's `askMainAgent({ prompt, refs },
 * lang)`: the composer is prefilled, the user edits and sends.
 * Pure rules live here; the components only wire them.
 */

import { useMemo } from 'react';
import type { AttentionItem } from '@slopus/happy-wire';
import { needsYouOf } from '@/sync/needsYou';
import { useAttentionStore } from '@/sync/attentionStore';
import { askMainAgent, openMainAgent } from './mainAgentStore';
import type { MainAgentRef } from './askMainAgent';
import type { MainAgentCopy } from './mainAgentCopy';

/** 「N 件等你」: open 汇报板 items across the account that wait on the owner (the board's 「等你」 number). */
export function mainAgentWaitingCount(itemsBySession: Readonly<Record<string, readonly AttentionItem[]>> | null): number {
    return itemsBySession ? needsYouOf(itemsBySession).items : 0;
}

/** Live 「N 件等你」 (socket updates keep the store fresh; the sidebar's useNeedsYouSync loads it). */
export function useMainAgentWaiting(): number {
    const bySession = useAttentionStore((s) => (s.disabled ? null : s.bySession));
    return useMemo(() => mainAgentWaitingCount(bySession), [bySession]);
}

/** B-990's askMainAgent (prefill, never send); an empty ask with nothing to reference just opens the main agent. */
export function askOrOpenMainAgent(prompt: string, lang: string, refs: MainAgentRef[] = [], target: 'temporary' | 'page' = 'temporary'): void {
    if (!prompt.trim() && refs.length === 0) openMainAgent();
    else askMainAgent({ prompt, refs }, lang, target);
}

export interface QuickQuestion {
    key: 'status' | 'waiting' | 'automations';
    /** button label (the first one carries the waiting count) */
    label: string;
    /** what is sent */
    text: string;
}

/** The empty state's three one-tap questions; the first names the waiting count when there is one. */
export function quickQuestions(copy: MainAgentCopy, waiting: number): QuickQuestion[] {
    return [
        { key: 'status', label: copy.quickStatus(waiting), text: copy.quickStatus(0) },
        { key: 'waiting', label: copy.quickWaiting, text: copy.quickWaiting },
        { key: 'automations', label: copy.quickAutomations, text: copy.quickAutomations },
    ];
}

/** Draft page → main agent: the draft text plus where the user meant to start it. */
export function draftArrangeText(copy: MainAgentCopy, draft: string, target: { agent: string; machine: string; path: string }): string {
    const where = [target.agent, target.machine, target.path].filter(Boolean).join(' · ');
    return copy.draftArrangeText(draft.trim(), where);
}

/**
 * 「打开 app 先进主 agent」: only on a cold start (once per page load), only on
 * phones / the installed app, only when the app opened on its root (a
 * notification or a shared link keeps its own page), and only once the synced
 * settings are in (`dataReady`) — an unknown value never redirects.
 */
export function shouldStartOnMainAgent(input: {
    setting: boolean | undefined;
    dataReady: boolean;
    pathname: string;
    rootPath: string;
    phoneOrInstalled: boolean;
    decided: boolean;
}): boolean {
    if (input.decided || !input.dataReady || input.setting !== true || !input.phoneOrInstalled) return false;
    const root = input.rootPath.replace(/\/$/, '') || '/';
    const path = input.pathname.replace(/\/$/, '') || '/';
    return path === root;
}
