/**
 * B-766 — Owner actions on a 汇报板 card (DESIGN §4.4, W0 owner-respond).
 *
 * - 选项: `owner-respond {choose}` settles the item, then the choice is also an
 *   Owner chat message (the lead gets an ordinary user turn). Its localId comes
 *   from `attentionBoardLocalId` so the server's owner-replied rule skips it.
 * - 知道了 / 标为完成 / 已经答了 / 不用跟了: `owner-respond {resolve}`.
 * - 追问: quotes the item into the composer; a closed item is reopened.
 * The card updates at once; the server snapshot (higher version) replaces it.
 */
import { applySelectCheck, applyWrapupCheck, attentionBoardLocalId, MAIN_AGENT_CARD_KEY, isAttentionActive, type AttentionItem } from '@slopus/happy-wire';
import { sync } from '@/sync/sync';
import { respondToAttentionItem } from '@/sync/apiAttention';
import { loadAttentionItems, useAttentionStore } from '@/sync/attentionStore';
import { toast } from '@/ui/Toast';
import { quoteMessage } from '../messageQuote';
import type { BoardCopy } from './boardCopy';
import { choiceLabel, followUpQuote } from './boardModel';
import { ownedTasksRefusalCount } from '@/screens/teams/leadRevive';

function nonce(): string {
    return Math.random().toString(36).slice(2, 10);
}

/** The chat line a board choice sends: 「［汇报板 · 决定］<标题> → B. <label>」. */
/** Key prefix of the main agent's dispatch-gate decision cards (CLI `assistant/gates/dispatchGate.ts`). */
export const MAIN_AGENT_DISPATCH_KEY_PREFIX = 'main-agent-dispatch:';
/** Key prefix of `very-happy settings` decision cards (CLI `attention/ownerApproval.ts`). */
export const SETTINGS_CHANGE_KEY_PREFIX = 'settings-change:';

export function choiceMessage(item: AttentionItem, optionId: string, copy: BoardCopy): string {
    const base = `${copy.choicePrefix}${item.title} → ${choiceLabel(item, optionId)}`;
    // B-916c (QA80 P3): the wake-up names the approval, so the main agent can call
    // dispatch_approved even after a new conversation / compaction lost the receipt.
    const key = item.key ?? '';
    // B-920: a settings card names the card id the agent reruns `very-happy settings set … --approved` with.
    if (key.startsWith(SETTINGS_CHANGE_KEY_PREFIX)) return `${base} (very-happy settings set … --approved ${item.id})`;
    // B-924: likewise the main agent's wrap-up checklist card names itself for wrapup_selected.
    if (key.startsWith(MAIN_AGENT_CARD_KEY.wrapup)) return `${base} (wrapup_selected boardItemId=${item.id})`;
    if (!key.startsWith(MAIN_AGENT_DISPATCH_KEY_PREFIX)) return base;
    return `${base} (dispatch_approved approvalId=${key.slice(MAIN_AGENT_DISPATCH_KEY_PREFIX.length)} boardItemId=${item.id})`;
}

function optimistic(item: AttentionItem, patch: Partial<AttentionItem>): void {
    useAttentionStore.getState().apply({ ...item, ...patch });
}

/** B-921: owner choices need a signed-in login; an old token is told to sign in again, never failed silently. */
export function isReloginRequired(error: unknown): boolean {
    // Read the fields (AttentionApiError shape), not instanceof: the check must hold wherever the error was built.
    const e = error as { status?: unknown; code?: unknown } | null;
    return !!e && typeof e === 'object' && e.status === 403 && e.code === 'owner_login_required';
}

/** Undo the optimistic change (same version, so it replaces), say so, and resync. */
function failed(item: AttentionItem, copy: BoardCopy, error?: unknown): void {
    useAttentionStore.getState().apply(item);
    // B-945: the lead still owns open tasks — say so instead of a generic failure.
    const openTasks = ownedTasksRefusalCount(error as { code?: unknown; details?: unknown } | null);
    if (isReloginRequired(error)) toast.action(copy.reloginRequired, () => { window.location.assign('/settings/account'); });
    else if (openTasks !== null) toast.error(copy.leadOpenTasks(openTasks));
    else toast.error(copy.actionFailed);
    void loadAttentionItems(item.sessionId);
}

export async function chooseOption(item: AttentionItem, optionId: string, copy: BoardCopy): Promise<void> {
    const now = Date.now();
    optimistic(item, { state: 'resolved', ownerChoice: optionId, resolvedBy: 'owner', resolvedAt: now, updatedAt: now });
    try {
        const { item: next } = await respondToAttentionItem(item.id, { action: 'choose', choice: optionId });
        useAttentionStore.getState().apply(next);
    } catch (error) {
        failed(item, copy, error);
        return;
    }
    try {
        await sync.sendMessage(item.sessionId, choiceMessage(item, optionId, copy), { source: 'chat', localId: attentionBoardLocalId(item.id, nonce()) });
    } catch {
        // The item is already settled server-side; only the message to the lead failed.
        toast.error(copy.choiceNotSent);
    }
}

export async function resolveItem(item: AttentionItem, copy: BoardCopy): Promise<void> {
    const now = Date.now();
    optimistic(item, { state: 'resolved', resolvedBy: 'owner', resolvedAt: now, updatedAt: now });
    try {
        const { item: next } = await respondToAttentionItem(item.id, { action: 'resolve' });
        useAttentionStore.getState().apply(next);
    } catch (error) {
        failed(item, copy, error);
    }
}

/** B-1079: resolve a batch of cards (e.g. folded stale-wrapper maintenance items) with at most one failure toast. */
export async function resolveItemsBatch(items: readonly AttentionItem[], copy: BoardCopy): Promise<{ ok: number; failed: number }> {
    if (items.length === 0) return { ok: 0, failed: 0 };
    const now = Date.now();
    for (const item of items) {
        optimistic(item, { state: 'resolved', resolvedBy: 'owner', resolvedAt: now, updatedAt: now });
    }
    let ok = 0;
    let failCount = 0;
    let relogin = false;
    const failedSessions = new Set<string>();
    const results = await Promise.allSettled(items.map(async (item) => {
        const { item: next } = await respondToAttentionItem(item.id, { action: 'resolve' });
        useAttentionStore.getState().apply(next);
    }));
    results.forEach((res, idx) => {
        if (res.status === 'fulfilled') {
            ok += 1;
            return;
        }
        failCount += 1;
        const item = items[idx]!;
        useAttentionStore.getState().apply(item);
        failedSessions.add(item.sessionId);
        if (isReloginRequired(res.reason)) relogin = true;
    });
    if (failCount > 0) {
        if (relogin) toast.action(copy.reloginRequired, () => { window.location.assign('/settings/account'); });
        else toast.error(copy.actionFailed);
        for (const sid of failedSessions) void loadAttentionItems(sid);
    }
    return { ok, failed: failCount };
}

export async function followUp(item: AttentionItem, copy: BoardCopy): Promise<void> {
    quoteMessage(item.sessionId, followUpQuote(item, copy.followUpPrefix));
    await reopenForFollowUp(item, copy);
}

/** Send a quoted reply directly from the full-page main agent's briefing. */
export async function replyToBoardItem(item: AttentionItem, text: string, copy: BoardCopy): Promise<boolean> {
    try {
        const quote = followUpQuote(item, copy.followUpPrefix).split('\n').map((line) => `> ${line}`).join('\n');
        const receipt = await sync.sendMessage(item.sessionId, `${quote}\n\n${text}`, { source: 'chat' });
        if (!receipt) throw new Error('Reply did not enter the outbox');
    } catch {
        toast.error(copy.actionFailed);
        return false;
    }
    // The reply already entered the outbox. A failed reopen is surfaced on
    // its own, so retrying the reply cannot accidentally send it twice.
    await reopenForFollowUp(item, copy);
    return true;
}

async function reopenForFollowUp(item: AttentionItem, copy: BoardCopy): Promise<void> {
    if (isAttentionActive(item.state)) return;
    try {
        const { item: next } = await respondToAttentionItem(item.id, { action: 'reopen' });
        useAttentionStore.getState().apply(next);
    } catch (error) {
        failed(item, copy, error);
    }
}

/**
 * B-924: tick / untick one entry of a decision card's checklist
 * (`owner-respond {check}`); same optimistic tick and rollback as below.
 */
export async function checkSelectItem(item: AttentionItem, checkId: string, checked: boolean, copy: BoardCopy): Promise<void> {
    const payload = applySelectCheck(item.payload, checkId, checked);
    if (!payload) return;
    optimistic(item, { payload, updatedAt: Date.now() });
    try {
        const { item: next } = await respondToAttentionItem(item.id, { action: 'check', checkId, checked });
        useAttentionStore.getState().apply(next);
    } catch {
        useAttentionStore.getState().apply(item);
        toast.error(copy.select.checkFailed);
        void loadAttentionItems(item.sessionId);
    }
}

/**
 * B-915: tick / untick one 待确认 entry of a 收尾 card (`owner-respond {check}`).
 * The tick shows at once; a failure puts the card back and says so.
 */
export async function checkWrapupItem(item: AttentionItem, checkId: string, checked: boolean, copy: BoardCopy): Promise<void> {
    const payload = applyWrapupCheck(item.payload, checkId, checked);
    if (!payload) return;
    optimistic(item, { payload, updatedAt: Date.now() });
    try {
        const { item: next } = await respondToAttentionItem(item.id, { action: 'check', checkId, checked });
        useAttentionStore.getState().apply(next);
    } catch (error) {
        useAttentionStore.getState().apply(item);
        if (isReloginRequired(error)) toast.action(copy.reloginRequired, () => { window.location.assign('/settings/account'); });
        else toast.error(copy.wrapup.checkFailed);
        void loadAttentionItems(item.sessionId);
    }
}
