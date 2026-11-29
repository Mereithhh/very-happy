/**
 * B-992: answer a gate 2 「等批准」 card where it shows up — in the main agent's own transcript — instead of
 * leaving for the 汇报板.
 *
 * The card's buttons are the 汇报板 decision card's own options, and a click is the very same action as on the
 * board (`chooseOption`: `owner-respond {choose}`, then the choice line into the main agent's chat). So the
 * server's 「只认本人」 rule (B-921: an owner choice needs a signed-in login, 403 owner_login_required otherwise)
 * guards both places alike, the rollback / re-sign-in toast is the board's, and the two faces never disagree:
 * both read the one attention store, which the socket keeps current.
 */
import { useEffect } from 'react';
import type { AttentionItem } from '@slopus/happy-wire';
import { Button } from '@/ui';
import { useTranslation } from '@/i18n/useTranslation';
import { loadAttentionItems, useAttentionStore } from '@/sync/attentionStore';
import { chooseOption } from '@/screens/session/board/boardActions';
import { boardCopy } from '@/screens/session/board/boardCopy';
import type { ToolStatus } from './mainAgentToolView';
import { mainAgentToolCopy } from './mainAgentToolCopy';

export type DecisionFace =
    | { kind: 'loading' }
    /** no board on this server, or the card is not among the session's items */
    | { kind: 'gone' }
    | { kind: 'open'; item: AttentionItem }
    | { kind: 'settled'; item: AttentionItem; status: ToolStatus; choice: string | null };

/** Gate 2 option ids (CLI gates/dispatchGate.ts DISPATCH_OPTIONS) → the receipt status the card shows once chosen. */
const CHOICE_STATUS: Readonly<Record<string, ToolStatus>> = { approve: 'owner-approved', draft: 'draft-only', drop: 'dropped' };

/** Pure: what the card shows for its board item (`items` undefined = not loaded yet / board off). */
export function decisionFace(items: readonly AttentionItem[] | undefined, boardItemId: string, disabled: boolean): DecisionFace {
    if (disabled) return { kind: 'gone' };
    if (!items) return { kind: 'loading' };
    const item = items.find((i) => i.id === boardItemId);
    if (!item) return { kind: 'gone' };
    if (item.state === 'open' || item.state === 'in_progress') return { kind: 'open', item };
    const choice = item.ownerChoice ?? null;
    return { kind: 'settled', item, choice, status: choice ? CHOICE_STATUS[choice] ?? 'owner-approved' : 'closed' };
}

/** The board item behind a gate 2 card, loaded on first sight. `boardItemId` undefined = not a waiting card. */
export function useDecisionFace(sessionId: string | null, boardItemId: string | undefined): DecisionFace | null {
    const items = useAttentionStore((s) => (sessionId ? s.bySession[sessionId] : undefined));
    const disabled = useAttentionStore((s) => s.disabled);
    const want = !!sessionId && !!boardItemId;
    useEffect(() => {
        if (want && !items && !disabled) void loadAttentionItems(sessionId!);
    }, [want, items, disabled, sessionId]);
    return want ? decisionFace(items, boardItemId!, disabled) : null;
}

export function MainAgentDecisionActions({ face }: { face: DecisionFace }) {
    const { lang } = useTranslation();
    const zh = lang.startsWith('zh');
    const copy = mainAgentToolCopy(lang).decide;
    const label = (id: string, fallback: string) => (id === 'approve' ? copy.approve : id === 'drop' ? copy.drop : id === 'draft' ? copy.draft : fallback);
    if (face.kind === 'loading') return <p className="ma-tc-decide-note">{copy.loading}</p>;
    if (face.kind === 'gone') return null;
    if (face.kind === 'settled') {
        const chosen = face.choice ? label(face.choice, face.item.options?.find((o) => o.id === face.choice)?.label ?? face.choice) : null;
        return <p className="ma-tc-decide-note" data-testid="ma-decision-settled">{chosen ? copy.chosen(chosen) : copy.closed}</p>;
    }
    const { item } = face;
    const options = item.options ?? [];
    const primary = options.find((o) => o.recommended)?.id ?? 'approve';
    return (
        <div className="ma-tc-decide" role="group" aria-label={item.title}>
            {options.map((o) => (
                <Button key={o.id} size="sm" variant={o.id === primary ? 'primary' : 'secondary'} data-option={o.id}
                    onClick={() => { void chooseOption(item, o.id, boardCopy(zh)); }}>
                    {label(o.id, o.label)}
                </Button>
            ))}
        </div>
    );
}
