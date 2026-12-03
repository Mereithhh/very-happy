/**
 * B-992: pick several chat sessions in the list and hand them to the main agent — 「让主 agent 总结」 or
 * 「交给主 agent 收尾」.
 *
 * Entry: a row's ⋯ / right-click / long-press 「多选」 starts the mode with that row picked; while it is on, a
 * click on a chat-session row ticks it instead of opening it. The bar under the list holds the two actions.
 * Both only put a prompt into the main agent's composer (`openMainAgent({ send: false })`) — the owner reads
 * it and sends it, so the turn is the owner's own.
 *
 * 收尾 never wraps anything up by itself: the prompt asks for ONE `wrapup_suggest` checklist card (the same card
 * the evening wrap-up automation posts) and forbids `session_wrapup`; only what the owner ticks on that card is
 * wrapped up (`wrapup_selected`).
 *
 * B-1027 (C-224): picking works like a desktop file list — Shift+click picks the run between the last
 * clicked row and this one, ⌘/Ctrl+click starts the mode from the open session, ⌘/Ctrl+A picks every
 * visible row — and the bar also offers 「移到项目…」 for the picked sessions. Moving has no per-turn
 * budget, so the cap on picks is SESSION_PICK_MAX; only the main-agent actions keep SESSION_SELECT_MAX.
 */
import type { AskMainAgentRequest, MainAgentRef } from '@/assistant/askMainAgent';
import { create } from 'zustand';

export type PickedSession = { id: string; title: string };

/** sessions_search / session_read stay comfortably inside one turn: the main-agent actions' cap. */
export const SESSION_SELECT_MAX = 20;
/** B-1027: how many rows one selection holds (「移到项目…」 has no per-turn budget). */
export const SESSION_PICK_MAX = 200;

/** Pure: tick / untick one session; a full list refuses a new one (returns the same list). */
export function togglePicked(list: readonly PickedSession[], session: PickedSession, max = SESSION_PICK_MAX): readonly PickedSession[] {
    if (list.some((p) => p.id === session.id)) return list.filter((p) => p.id !== session.id);
    if (list.length >= max) return list;
    return [...list, session];
}

/** Pure: add sessions not picked yet, in order, up to the cap (a run or 全选 never unticks). */
export function addPicked(list: readonly PickedSession[], more: readonly PickedSession[], max = SESSION_PICK_MAX): readonly PickedSession[] {
    const have = new Set(list.map((p) => p.id));
    const out = [...list];
    for (const p of more) {
        if (out.length >= max) break;
        if (have.has(p.id)) continue;
        have.add(p.id);
        out.push(p);
    }
    return out.length === list.length ? list : out;
}

/** Pure: the rows from `anchorId` to `targetId` (either direction, both ends included) in list order.
 *  An anchor no longer visible (group collapsed, filtered out) gives just the target. */
export function pickRange(ordered: readonly PickedSession[], anchorId: string | null, targetId: string): PickedSession[] {
    const to = ordered.findIndex((p) => p.id === targetId);
    if (to < 0) return [];
    const from = anchorId ? ordered.findIndex((p) => p.id === anchorId) : -1;
    if (from < 0) return [ordered[to]];
    return ordered.slice(Math.min(from, to), Math.max(from, to) + 1);
}

/** The pickable rows on screen, top to bottom (rows mark themselves `data-pick-id` / `data-pick-title`). */
export function visiblePickOrder(root: ParentNode): PickedSession[] {
    return [...root.querySelectorAll<HTMLElement>('[data-pick-id]')].map((el) => ({ id: el.dataset.pickId!, title: el.dataset.pickTitle ?? '' }));
}

interface SessionSelectState {
    active: boolean;
    picked: readonly PickedSession[];
    /** The row a Shift+click run starts from: the last row clicked (or the one the mode started with). */
    anchor: string | null;
    start: (first?: PickedSession | readonly PickedSession[], anchor?: string) => void;
    toggle: (session: PickedSession) => void;
    /** Shift+click / 全选: add these (never untick); the anchor stays. */
    add: (sessions: readonly PickedSession[]) => void;
    stop: () => void;
}

export const useSessionSelect = create<SessionSelectState>((set) => ({
    active: false,
    picked: [],
    anchor: null,
    start: (first, anchor) => {
        const list = !first ? [] : Array.isArray(first) ? addPicked([], first as readonly PickedSession[]) : [first as PickedSession];
        set({ active: true, picked: list, anchor: anchor ?? list[list.length - 1]?.id ?? null });
    },
    toggle: (session) => set((s) => ({ picked: togglePicked(s.picked, session), anchor: session.id })),
    add: (sessions) => set((s) => ({ picked: addPicked(s.picked, sessions) })),
    stop: () => set({ active: false, picked: [], anchor: null }),
}));

/** A session title as one plain line (the owner's own words; never a second line of instructions). */
function oneLine(title: string): string {
    const t = title.replace(/[\r\n\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
    return t.length > 80 ? `${t.slice(0, 79)}…` : t;
}

function listLines(picked: readonly PickedSession[], zh: boolean): string {
    return picked.map((p) => (zh ? `- 「${oneLine(p.title) || '未命名'}」（${p.id}）` : `- "${oneLine(p.title) || 'Untitled'}" (${p.id})`)).join('\n');
}

function summarizeHead(n: number, zh: boolean): string {
    return zh
        ? `请总结这 ${n} 个会话：用 session_read 看一下，各写一两句现在到哪了、有没有卡住或在等我的事。`
        : `Summarize these ${n} sessions: read each with session_read and say in a line or two where it stands and whether it is stuck or waiting on me.`;
}

function wrapupHead(n: number, zh: boolean): string {
    return zh
        ? `请帮我收尾这 ${n} 个会话：先用 session_read 看一下各自的状态，再调用一次 wrapup_suggest，给每个会话写一句理由，发一张收尾勾选卡。不要自己调用 session_wrapup，等我在卡上勾选后再收尾。`
        : `Help me wrap up these ${n} sessions: read each with session_read, then call wrapup_suggest once with a one-line reason per session to post one wrap-up checklist card. Do not call session_wrapup yourself; wait until I tick them on the card.`;
}

/** Pure: the 「总结」 prompt. */
export function summarizePrompt(picked: readonly PickedSession[], zh: boolean): string {
    return `${summarizeHead(picked.length, zh)}\n${listLines(picked, zh)}`;
}

/** Pure: the 「收尾」 prompt — one checklist card, nothing wrapped up until the owner ticks it. */
export function wrapupPrompt(picked: readonly PickedSession[], zh: boolean): string {
    return `${wrapupHead(picked.length, zh)}\n${listLines(picked, zh)}`;
}

/** B-990: the picked sessions as askMainAgent refs (`session:<id>`, the title as one plain line). */
export function pickedRefs(picked: readonly PickedSession[], zh: boolean): MainAgentRef[] {
    return picked.map((p) => ({ kind: 'session', id: p.id, label: oneLine(p.title) || (zh ? '未命名' : 'Untitled') }));
}

/** B-990: 「让主 agent 总结」 as an askMainAgent request — the question, the sessions as refs. */
export function summarizeAsk(picked: readonly PickedSession[], zh: boolean): AskMainAgentRequest {
    return { prompt: summarizeHead(picked.length, zh), refs: pickedRefs(picked, zh) };
}

/** B-990: 「交给主 agent 收尾」 as an askMainAgent request. */
export function wrapupAsk(picked: readonly PickedSession[], zh: boolean): AskMainAgentRequest {
    return { prompt: wrapupHead(picked.length, zh), refs: pickedRefs(picked, zh) };
}
