/**
 * mainAgentStore — main agent (B-916a) KV state + drawer UI state.
 *
 * Independent zustand store (assistantStore precedent). Holds:
 *  - the account pointer `vh.main-agent.v1` (daemon writes it on spawn; the
 *    web writes it only when the user enables / moves the main agent);
 *  - the config `vh.main-agent-config.v1` (settings page);
 *  - the desktop column (B-923): temporarily open, with width persisted per device; an open
 *    request counter (the shell decides: dock it, or route to /main-agent);
 *    whether this window can dock it right now; a pending draft (⌘K hands a
 *    question over).
 *
 * KV `status: 'unsupported'` = the server has no KV route (404 on the whole
 * API is indistinguishable from "no key", so we only mark unsupported on a
 * thrown non-auth error); the web then falls back to the legacy pick.
 */

import { create } from 'zustand';
import type { AuthCredentials } from '@/auth/tokenStorage';
import { kvGet, kvMutate } from '@/sync/apiKv';
import {
    MAIN_AGENT_CONFIG_KEY,
    MAIN_AGENT_POINTER_KEY,
    EMPTY_MAIN_AGENT_CONFIG,
    decodeKvJson,
    encodeKvJson,
    mergeMainAgentConfig,
    parseMainAgentConfig,
    parseMainAgentPointer,
    nextPointerValue,
    type MainAgentConfig,
    type MainAgentPointer,
} from './mainAgent';
import type { MainAgentOpenTarget } from '@/screens/mainAgent/mainAgentNavigation';
import { readDockPrefs, writeDockPrefs } from '@/screens/mainAgent/mainAgentDock';
import { formatAskText, normalizeRefs, type AskMainAgentRequest, type MainAgentRef } from './askMainAgent';

type LoadStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface PendingDraft {
    text: string;
    send: boolean;
    refs?: MainAgentRef[];
}

export type QuickAsk = { sessionId: string; text: string; status: 'opening' | 'sending' | 'held' };

interface MainAgentStoreState {
    quickAsk: QuickAsk | null;
    pointerStatus: LoadStatus;
    pointer: MainAgentPointer | null;
    pointerVersion: number;
    configStatus: LoadStatus;
    config: MainAgentConfig;
    configRaw: unknown;
    configVersion: number;
    /** B-923: the temporary desktop column is open (shown only while `dockAvailable`) */
    dockOpen: boolean;
    /** B-923: the user's column width (persisted; null = default) */
    dockWidth: number | null;
    /** B-923: this window is wide enough to dock the column (written by the shell) */
    dockAvailable: boolean;
    /** B-923: bumped by openMainAgent — the shell docks the column or routes to the page */
    openRequest: number;
    openTarget: MainAgentOpenTarget;
    /** text to put in (or send from) the composer when the main agent opens; `refs` = what a B-990 hand-over is about */
    pendingDraft: PendingDraft | null;

    setDockOpen: (open: boolean) => void;
    setDockWidth: (width: number | null) => void;
    takePendingDraft: () => PendingDraft | null;
    reset: () => void;
}

const initial = {
    pointerStatus: 'idle' as LoadStatus,
    pointer: null,
    pointerVersion: -1,
    configStatus: 'idle' as LoadStatus,
    config: { ...EMPTY_MAIN_AGENT_CONFIG },
    configRaw: null,
    configVersion: -1,
    pendingDraft: null,
    quickAsk: null,
};

const dockPrefs = readDockPrefs();

export const useMainAgentStore = create<MainAgentStoreState>((set, get) => ({
    ...initial,
    dockOpen: false,
    dockWidth: dockPrefs.width,
    dockAvailable: false,
    openRequest: 0,
    openTarget: 'page',
    setDockOpen: (dockOpen) => set({ dockOpen }),
    setDockWidth: (width) => {
        set({ dockWidth: width });
        writeDockPrefs({ width });
    },
    takePendingDraft: () => {
        const d = get().pendingDraft;
        if (d) set({ pendingDraft: null });
        return d;
    },
    // The column width is this device's preference.
    reset: () => set({ ...initial, dockOpen: false }),
}));

// A home submission never shares the hand-over draft or a card send.
// Identity guards prevent double dispatch after a remount and stale replies after logout.
export function startQuickAsk(sessionId: string, text: string): boolean {
    if (useMainAgentStore.getState().quickAsk || !text.trim() || text.trimStart().startsWith('/')) return false;
    useMainAgentStore.setState({ quickAsk: { sessionId, text: text.trim(), status: 'opening' } });
    openMainAgent(undefined, 'page');
    return true;
}

export function updateQuickAsk(ask: QuickAsk, status: QuickAsk['status'] | null) {
    if (useMainAgentStore.getState().quickAsk !== ask) return;
    useMainAgentStore.setState({ quickAsk: status ? { ...ask, status } : null });
}

export async function deliverQuickAsk(ask: QuickAsk, send: (id: string, text: string) => Promise<boolean>) {
    if (ask.status !== 'opening' || useMainAgentStore.getState().quickAsk !== ask) return;
    const pending: QuickAsk = { ...ask, status: 'sending' };
    useMainAgentStore.setState({ quickAsk: pending });
    const accepted = await send(ask.sessionId, ask.text).catch(() => false);
    updateQuickAsk(pending, accepted ? null : 'held');
}

/** Open the main agent page or explicitly request the temporary dock or waiting list. */
export function openMainAgent(draft?: PendingDraft, openTarget: MainAgentOpenTarget = 'page') {
    useMainAgentStore.setState((s) => ({ openRequest: s.openRequest + 1, openTarget, ...(draft ? { pendingDraft: draft } : {}) }));
}

/**
 * B-990: hand something over to the main agent from any surface — opens it
 * (column / page) with the question and the referenced ids in the composer.
 * Never sent automatically. Not enabled yet → the panel shows the enable gate
 * and keeps the draft until the conversation starts. `lang` = the caller's UI
 * language (useTranslation) — the store stays free of the i18n runtime.
 */
export function askMainAgent(req: AskMainAgentRequest, lang: string, target: 'temporary' | 'page' = 'temporary'): PendingDraft {
    const draft: PendingDraft = { text: formatAskText(req, lang), send: false, refs: normalizeRefs(req.refs) };
    openMainAgent(draft, target);
    return draft;
}

export async function refreshMainAgentPointer(creds: AuthCredentials): Promise<void> {
    const st = useMainAgentStore.getState();
    if (st.pointerStatus === 'idle') useMainAgentStore.setState({ pointerStatus: 'loading' });
    try {
        const item = await kvGet(creds, MAIN_AGENT_POINTER_KEY);
        useMainAgentStore.setState({
            pointerStatus: 'ready',
            pointer: item ? parseMainAgentPointer(decodeKvJson(item.value)) : null,
            pointerVersion: item ? item.version : -1,
        });
    } catch {
        // keep the last known pointer; resolution falls back to the legacy pick when none
        useMainAgentStore.setState((s) => ({ pointerStatus: s.pointer ? 'ready' : 'error' }));
    }
}

/**
 * Point the account at a machine (move only; a first enable leaves it to the daemon): `{machineId, sessionId: null}`
 * with generation + 1, written BEFORE the spawn — the daemon refuses to spawn a
 * main agent when the pointer names another machine, and fills `sessionId`
 * itself (spec §2.1). On a version conflict: re-read, write once more, give up.
 */
export async function writeMainAgentPointer(creds: AuthCredentials, machineId: string): Promise<boolean> {
    for (let attempt = 0; attempt < 2; attempt++) {
        const { pointer, pointerVersion } = useMainAgentStore.getState();
        const value = nextPointerValue(pointer, machineId, Date.now());
        const res = await kvMutate(creds, [{ key: MAIN_AGENT_POINTER_KEY, value: encodeKvJson(value), version: pointerVersion }]);
        if (res.success) {
            useMainAgentStore.setState({ pointer: parseMainAgentPointer(value), pointerVersion: res.results[0].version, pointerStatus: 'ready' });
            return true;
        }
        const err = res.errors[0];
        useMainAgentStore.setState({
            pointer: err.value ? parseMainAgentPointer(decodeKvJson(err.value)) : null,
            pointerVersion: err.version,
        });
    }
    return false;
}

export async function loadMainAgentConfig(creds: AuthCredentials): Promise<void> {
    useMainAgentStore.setState({ configStatus: 'loading' });
    try {
        const item = await kvGet(creds, MAIN_AGENT_CONFIG_KEY);
        const raw = item ? decodeKvJson(item.value) : null;
        useMainAgentStore.setState({ configStatus: 'ready', configRaw: raw, config: parseMainAgentConfig(raw), configVersion: item ? item.version : -1 });
    } catch {
        useMainAgentStore.setState({ configStatus: 'error' });
    }
}

/** Save with optimistic concurrency; on a version conflict re-merge onto the newer value once (unknown fields kept). */
export async function saveMainAgentConfig(creds: AuthCredentials, next: MainAgentConfig): Promise<boolean> {
    for (let attempt = 0; attempt < 2; attempt++) {
        const { configRaw, configVersion } = useMainAgentStore.getState();
        const merged = mergeMainAgentConfig(configRaw, next, Date.now());
        const res = await kvMutate(creds, [{ key: MAIN_AGENT_CONFIG_KEY, value: encodeKvJson(merged), version: configVersion }]);
        if (res.success) {
            useMainAgentStore.setState({ configRaw: merged, config: parseMainAgentConfig(merged), configVersion: res.results[0].version, configStatus: 'ready' });
            return true;
        }
        const err = res.errors[0];
        const raw = err.value ? decodeKvJson(err.value) : null;
        useMainAgentStore.setState({ configRaw: raw, configVersion: err.version });
    }
    return false;
}
