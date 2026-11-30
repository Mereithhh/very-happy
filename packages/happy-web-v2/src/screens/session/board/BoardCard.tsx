/** B-766 W-1 — one 汇报板 card: kind chip, title, status, meta row; expanded:
 *  body, options (pick = decide), first reply / answer, and the actions. */
import { forwardRef, useId, type ReactNode } from 'react';
import { CornerDownLeft, CornerUpRight } from 'lucide-react';
import type { AttentionItem } from '@slopus/happy-wire';
import { kindLabel, type BoardCopy } from './boardCopy';
import { choiceLabel, displayTitle, isLive, itemStatus, kindTone, optionMarker, repliesTo, resolveAction, recommendationTag } from './boardModel';
import { useMessage } from '@/sync/storage';
import { Markdown } from '../Markdown';
import { TeamAccountItemActions, teamAccountItemText } from './TeamAccountItem';
import { IssueItemActions, isIssueReviewItem, issueLinkOf } from './IssueItemActions';
import { StaleWrapperItemActions, staleWrapperItemText } from './StaleWrapperItem';
import { WrapupDetails, wrapupHeadlineText } from './WrapupCard';
import { wrapupView } from './wrapupModel';
import { SelectChecklist } from './SelectChecklist';
import { useTeamNavigationSnapshot } from '@/screens/sessions/useTeamNavigation';
import { TEAM_SUBMIT_ACCEPT, teamSubmitOpenTasks } from './teamSubmitGuard';
import { BoardItemAskMainAgent } from '@/assistant/askMainAgentEntries';

export function boardTime(ts: number): string {
    try { return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); } catch { return ''; }
}

export interface BoardCardActions {
    onToggle: (item: AttentionItem) => void;
    onChoose: (item: AttentionItem, optionId: string) => void;
    onResolve: (item: AttentionItem) => void;
    onLocate: (item: AttentionItem) => void;
    onFollowUp: (item: AttentionItem) => void;
}

export const BoardCard = forwardRef<HTMLDivElement, {
    item: AttentionItem;
    all: readonly AttentionItem[];
    copy: BoardCopy;
    expanded: boolean;
    selected: boolean;
    unread: boolean;
    actions: BoardCardActions;
    footer?: ReactNode;
    followUpLabel?: string;
}>(function BoardCard({ item, all, copy, expanded, selected, unread, actions, footer, followUpLabel = copy.followUp }, ref) {
    const status = itemStatus(item);
    const resolve = resolveAction(item);
    // B-911: the stale-wrapper card is the machine's, not the lead's.
    const staleText = staleWrapperItemText(item);
    const by = item.source === 'owner' ? copy.you : item.kind === 'wrapup' ? copy.wrapup.by : staleText?.by ?? copy.lead;
    const replies = item.kind === 'question' || item.kind === 'request' ? repliesTo(all, item.id) : [];
    const answering = item.replyToId ? all.find((i) => i.id === item.replyToId) : undefined;
    const bodyId = useId();
    // W0 keeps only the anchor of the lead's first reply: show its snippet, else the transcript text.
    const firstMsg = useMessage(item.sessionId, item.firstReply?.messageId ?? '');
    const firstText = item.firstReply?.snippet ?? (firstMsg?.kind === 'agent-text' ? firstMsg.text : undefined);
    const firstAt = firstMsg?.createdAt;
    // B-850e: a team account refusal reads in the reader's language (the server writes Chinese).
    // B-911: the daemon's stale-wrapper card, likewise (facts from its title).
    const accountText = teamAccountItemText(item) ?? staleText;
    const statusLabel = status ? (status.key === 'decided' && status.choice ? copy.decided(choiceLabel(item, status.choice)) : copy.status[status.key]) : null;
    // B-915: a 收尾 / 交接 card titles itself from its payload (「可以关闭」「2 项待确认」「已交接给 X」).
    const wrapup = wrapupView(item);
    const title = wrapup ? wrapupHeadlineText(wrapup, copy.wrapup) : (accountText?.title ?? item.title);
    // B-945: 「验收」is off while the lead still owns open tasks (accepting would stop it).
    const leadOpen = teamSubmitOpenTasks(item, useTeamNavigationSnapshot());
    return (
        <div ref={ref} className={`brf-card${expanded ? ' is-open' : ''}${selected ? ' is-selected' : ''}${status?.tone === 'done' ? ' is-done' : ''}${wrapup?.failed ? ' is-failed' : ''}`}
            data-item-id={item.id}>
            {unread && <span className="brf-unread" aria-hidden />}
            <button type="button" className="brf-card-head" aria-expanded={expanded} aria-controls={bodyId} onClick={() => actions.onToggle(item)}>
                <span className="brf-r1">
                    <span className={`brf-kind brf-kind--${kindTone(item.kind)}`}>{kindLabel(copy, item.kind)}</span>
                    <span className="brf-title" title={title}>{displayTitle(title)}</span>
                    {statusLabel && <span className={`brf-status brf-status--${status!.tone}`}>{statusLabel}</span>}
                </span>
                <span className="brf-r2">
                    <span>{by} · {boardTime(item.createdAt)}</span>
                    {item.inferred && <span className="brf-inferred">{copy.inferred}</span>}
                    {/* B-915: a wrap-up card is reposted by design (running → result, each new run) — not a merged reminder. */}
                    {item.repostCount > 0 && item.kind !== 'wrapup' && <span>{copy.merged(item.repostCount)}</span>}
                    {item.links?.map((l) => <span key={`${l.type}:${l.ref}`} className="brf-link" title={l.label ?? l.ref}>{l.label ?? l.ref}</span>)}
                </span>
                {item.resolveNote && !isLive(item) && <span className="brf-note">{copy.resolveNote}：{item.resolveNote}</span>}
            </button>
            {expanded && (
                <div className="brf-x" id={bodyId}>
                    {wrapup ? <WrapupDetails item={item} view={wrapup} copy={copy} />
                        : accountText ? <div className="brf-body"><Markdown text={accountText.body} /></div> : item.bodyMd && <div className="brf-body"><Markdown text={item.bodyMd} /></div>}
                    <SelectChecklist item={item} copy={copy} />
                    {leadOpen && <p className="brf-guard" role="alert" data-testid="board-lead-open-tasks">{copy.leadOpenTasks(leadOpen.total)}</p>}
                    {item.options && item.options.length > 0 && !isIssueReviewItem(item) && (
                        <div className="brf-opts" role="group" aria-label={copy.kinds.decision}>
                            {item.options.map((o) => (
                                <button key={o.id} type="button" className={`brf-opt${item.ownerChoice === o.id ? ' is-chosen' : ''}`}
                                    aria-pressed={item.ownerChoice === o.id} disabled={(item.state !== 'open' && item.state !== 'in_progress') || (!!leadOpen && o.id === TEAM_SUBMIT_ACCEPT)}
                                    onClick={() => actions.onChoose(item, o.id)}>
                                    {optionMarker(o) && <b className="brf-opt-id">{optionMarker(o)}</b>}
                                    <span className="brf-opt-text">
                                        <span>{o.label}</span>
                                        {o.detail && <span className="brf-opt-detail">{o.detail}</span>}
                                    </span>
                                    {recommendationTag(item, o) && <span className="brf-opt-rec">{recommendationTag(item, o) === 'lead' ? copy.recommended : copy.recommendedPlain}</span>}
                                </button>
                            ))}
                        </div>
                    )}
                    {item.firstReply && firstText && (
                        <div className="brf-ans">
                            <div className="brf-ans-label">{copy.firstReply}{firstAt ? ` · ${boardTime(firstAt)}` : ''}{item.resolvedBy === 'auto-first-reply' ? ` · ${copy.autoAttached}` : ''}</div>
                            {firstText}
                        </div>
                    )}
                    {replies.map((r) => (
                        <div key={r.id} className="brf-ans">
                            <div className="brf-ans-label">{copy.formalAnswer} · {boardTime(r.createdAt)}</div>
                            {r.title}
                        </div>
                    ))}
                    {replies.length === 0 && item.state === 'in_progress' && (item.kind === 'question' || item.kind === 'request') && (
                        <div className="brf-ans">
                            <div className="brf-ans-label">{item.kind === 'request' ? copy.stillWorking : copy.noAnswerYet}</div>
                            {item.kind === 'request' ? copy.stillWorkingHint : copy.noAnswerYetHint}
                        </div>
                    )}
                    {answering && (
                        <div className="brf-ans">
                            <div className="brf-ans-label">{copy.answers} · {boardTime(answering.createdAt)}</div>
                            {answering.title}
                        </div>
                    )}
                    <div className="brf-acts">
                        {item.anchor && (
                            <button type="button" onClick={() => actions.onLocate(item)}><CornerUpRight size={13} aria-hidden />{copy.locate}</button>
                        )}
                        <TeamAccountItemActions item={item} />
                        <StaleWrapperItemActions item={item} />
                        {issueLinkOf(item) && <IssueItemActions item={item} />}
                        {resolve && <button type="button" onClick={() => actions.onResolve(item)}>{copy.resolve[resolve]}</button>}
                        <button type="button" onClick={() => actions.onFollowUp(item)}><CornerDownLeft size={13} aria-hidden />{followUpLabel}</button>
                        {/* B-990: hand the card to the main agent (prefilled, not sent) */}
                        <BoardItemAskMainAgent item={item} title={title} />
                    </div>
                    {footer}
                </div>
            )}
        </div>
    );
});
