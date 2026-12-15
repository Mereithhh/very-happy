import { useReadOnlyTranscript } from './readOnlyTranscript';
import { Fragment, isValidElement, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Copy, Ellipsis, GitFork, Info, MessageSquarePlus, Pencil, Quote, RotateCcw, TextQuote, Trash2 } from 'lucide-react';
import { useInRouterContext, useNavigate } from 'react-router-dom';
import type { Session } from '@/sync/storageTypes';
import { isMirrorSession } from '@/assistant/assistantSession';
import { ActionContextMenu, ActionDropdownMenu, Spinner, toast, type MenuItemDef } from '@/ui';
import { useTranslation } from '@/i18n/useTranslation';
import { CopyButton } from '@/ui/CopyButton';
import { Button } from '@/ui/Button';
import { useSession, useSetting } from '@/sync/storage';
import type { AgentTextMessage, UserTextMessage } from '@/sync/typesMessage';
import { ModelFeedbackButtons } from './modelFeedback/ModelFeedbackButtons';
import type { ReusableAttachment } from '@/sync/attachmentTypes';
import { useImeGuard } from '@/utils/ime';
import { insertComposerNewline, isSoftKeyboardDevice, resolveComposerEnter } from '@/utils/composerEnter';
import { quoteMessage } from './messageQuote';
import { getTouchQuoteOffer, setTouchQuoteOffer, useTouchQuoteOffer } from './selectionQuoteOffer';
import { canAnnotateSession } from './chatAnnotations/chatAnnotations';
import { anchorFromSelection } from './chatAnnotations/chatAnnotationDom';
import { openAnnotationEditor } from './chatAnnotations/chatAnnotationsStore';
import { messageActionsCopy } from './messageActionsCopy';
import { MessageTime } from './MessageTime';
import { DeliverOnResumeHint, SendFailedActions, SendingIndicator, SentFlash } from './SendStatusView';
import type { TurnSendStatus } from './sendStatusModel';
import { RewindFailure, rewindConversation } from './conversationRewind';
import { ForkFailure, forkFromMessage, messageForkTarget } from './forkFlow';
import { sessionForkItem } from './useSessionFork';
import { forkReasonText, isForkableFlavor } from './forkModel';
import { canRetryMessage, canRewindMessage, isCodexTurnFollower, supportsAttachmentReuse } from './rewindSupport';
import { sessionCodexGoal } from '@/sync/codexGoal';
import './messageActions.css';

/**
 * MessageActions — copy / quote / edit / delete row under a message, plus the
 * in-place editor and delete confirmation.
 *
 * B-528: edit and delete REPLACE history like Claude Desktop / Codex. Edit
 * turns the bubble itself into an editor; sending it drops this prompt and
 * everything after it — from the screen AND from the agent's memory — and
 * sends the new text as the next prompt. Delete drops just this prompt's turn
 * (the prompt and its replies). Both stop a running turn first. File changes
 * are not rolled back. The runner rewinds its own conversation
 * (conversationRewind.ts): Claude its transcript, Codex (B-961, codex-rewind-v1)
 * `thread/revert`. B-961 retry = edit with the same text: drop this prompt's
 * replies and everything after, then send it again.
 */
export function MessageActions({ text, sessionId, userMessage, createdAt = userMessage?.createdAt, hasAttachments = false, attachments, send = null, status, retryOf, retryHasAttachments = false, retryAttachments, answer, feedbackOnly = false, children }: {
    text: string; sessionId: string; userMessage?: UserTextMessage; createdAt?: number; hasAttachments?: boolean;
    /** B-980: a turn's final answer — offers 👍/👎 when the operator turned model feedback on. */
    answer?: AgentTextMessage;
    feedbackOnly?: boolean;
    /** B-961b: this prompt's uploaded files — edit and retry re-send them by reference. */
    attachments?: ReusableAttachment[];
    /** B-961: on the latest agent reply — the prompt a retry resends (the turn's first one). */
    retryOf?: UserTextMessage; retryHasAttachments?: boolean;
    /** B-961b: that prompt's uploaded files. */
    retryAttachments?: ReusableAttachment[];
    /** B-513: not yet confirmed by the server — copy only; a failed turn shows its recovery actions instead of the time. */
    send?: TurnSendStatus | null;
    /** B-766: an always-visible chip before the time (the owner bubble's 「已答 ↗」). */
    status?: ReactNode;
    children?: ReactNode;
}) {
    if (useReadOnlyTranscript()) return <>{children}</>;
    if (feedbackOnly) return answer ? <ModelFeedbackButtons sessionId={sessionId} message={answer} standalone /> : null;
    return <EditableMessageActions text={text} sessionId={sessionId} userMessage={userMessage} createdAt={createdAt} hasAttachments={hasAttachments} attachments={attachments} send={send} status={status} retryOf={retryOf} retryHasAttachments={retryHasAttachments} retryAttachments={retryAttachments} answer={answer}>{children}</EditableMessageActions>;
}

function EditableMessageActions({ text, sessionId, userMessage, createdAt, hasAttachments, attachments, send, status, retryOf, retryHasAttachments, retryAttachments, answer, children }: {
    text: string; sessionId: string; userMessage?: UserTextMessage; createdAt?: number; hasAttachments: boolean; send: TurnSendStatus | null; status?: ReactNode;
    answer?: AgentTextMessage;
    retryOf?: UserTextMessage; retryHasAttachments: boolean;
    attachments?: ReusableAttachment[]; retryAttachments?: ReusableAttachment[]; children?: ReactNode;
}) {
    const { t, lang } = useTranslation();
    const copy = messageActionsCopy(lang);
    const session = useSession(sessionId);
    const enterToSend = useSetting('agentInputEnterToSend');
    const ime = useImeGuard();
    const hintId = useId();
    const menuButton = useRef<HTMLButtonElement>(null);
    const textarea = useRef<HTMLTextAreaElement>(null);
    // B-577 touch: a selection inside this message, still for 500ms (SelectionQuote).
    const actionsRef = useRef<HTMLDivElement>(null);
    const selectionQuote = useTouchQuoteOffer(actionsRef);
    const [mode, setMode] = useState<'idle' | 'edit' | 'delete' | 'retry'>('idle');
    const [edited, setEdited] = useState(text);
    const [busy, setBusy] = useState(false);
    const busyRef = useRef(false);
    const [error, setError] = useState<string | null>(null);
    const [forkNote, setForkNote] = useState<string | null>(null);
    const inRouter = useInRouterContext();

    // B-619 / B-961: owner only; Claude, and Codex wrappers that advertise codex-rewind-v1.
    // B-961: a Codex prompt inside another's turn is edited through that one (hint instead of buttons).
    const follower = isCodexTurnFollower(session, userMessage);
    const canRewind = canRewindMessage(session, userMessage, send) && !follower;
    // B-961b: an edit re-sends this prompt's files — only a wrapper that can
    // resolve them may offer it; an older one would drop them silently.
    const canEdit = canRewind && (!hasAttachments || supportsAttachmentReuse(session));
    // Retry: on a prompt, or (retryOf) on the latest reply for the prompt that opened its turn.
    const retryTarget = userMessage ?? retryOf;
    const retryFiles = userMessage ? (attachments ?? []) : (retryAttachments ?? []);
    const canRetry = canRetryMessage(
        canRewindMessage(session, retryTarget, send) && !isCodexTurnFollower(session, retryTarget),
        userMessage ? hasAttachments : retryHasAttachments,
        retryTarget?.text ?? '',
        supportsAttachmentReuse(session),
    );
    // B-961b: an edit keeps this prompt's files; they ride along by reference.
    const ownFiles = attachments ?? [];
    // B-961: Stop pauses an active /goal before the rewind (B-953) — say so where it is confirmed.
    const goalNote = sessionCodexGoal(session)?.status === 'active' ? ` ${copy.goalPaused}` : '';
    // B-961: Codex rewinds from a turn to the end (thread/revert) — a delete says so.
    const codexSession = session?.metadata?.flavor === 'codex';
    const deleteTitle = codexSession ? copy.deleteTitleCodex : copy.deleteTitle;
    const deleteHint = codexSession ? copy.deleteHintCodex : copy.deleteHint;
    // B-851: 「从这里分叉」 — Claude and Codex; a blocked fork explains itself under the row.
    const ownPrompt = inRouter && !!userMessage && !!session && !send && !session.share && !isMirrorSession(session);
    const canFork = ownPrompt && isForkableFlavor(session.metadata?.flavor);
    const wholeOnly = ownPrompt && session.metadata?.flavor === 'agy' && userMessage.seq != null
        && !userMessage.inputState && !userMessage.cancelReason;

    // Grow with the text, like the bubble it replaces.
    useLayoutEffect(() => {
        const el = textarea.current;
        if (!el || mode !== 'edit') return;
        el.style.height = 'auto';
        el.style.height = `${el.scrollHeight}px`;
    }, [edited, mode]);

    const close = (_focus: 'edit' | 'delete' | 'retry') => {
        if (busyRef.current) return;
        setMode('idle');
        setError(null);
        requestAnimationFrame(() => menuButton.current?.focus());
    };
    const openEditor = () => {
        setEdited(text);
        setError(null);
        setMode('edit');
        requestAnimationFrame(() => {
            const el = textarea.current;
            if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
        });
    };
    const failureText = (cause: unknown) => {
        if (cause instanceof RewindFailure) {
            if (cause.kind === 'unsupported') return copy.unsupported;
            if (cause.kind === 'outdated') return copy.codexOutdated;
            if (cause.kind === 'unsent') return copy.unsent;
            if (cause.kind === 'send') return copy.sendFailed;
            if (cause.kind === 'record') return copy.recordFailed;
            // B-961c: say which files.
            if (cause.kind === 'attachments') return cause.files.length > 0 ? copy.attachmentGoneFiles(cause.files.join(', ')) : copy.attachmentGone;
            return `${copy.failed} ${cause.message}`;
        }
        return copy.failed;
    };
    const run = async (request: { action: 'delete' } | { action: 'edit'; text: string }, target: UserTextMessage | undefined = userMessage) => {
        if (busyRef.current || !target) return;
        busyRef.current = true;
        setBusy(true);
        setError(null);
        // B-961b: edit and retry re-send the prompt's own files; the wrapper
        // resolves them from the machine (or refuses, naming them).
        const files = request.action === 'edit' ? (target === retryOf ? retryFiles : ownFiles) : [];
        try {
            await rewindConversation(sessionId, target, request, undefined, files);
            busyRef.current = false;
            setMode('idle');
        } catch (cause) {
            setError(failureText(cause));
        } finally {
            busyRef.current = false;
            setBusy(false);
        }
    };
    const submitEdit = () => {
        const next = edited.trim();
        if (!next) return;
        if (next === text.trim()) { close('edit'); return; }
        void run({ action: 'edit', text: edited });
    };

    if (userMessage && mode === 'edit') {
        return <section className="msg-edit-inline" aria-label={copy.edit} onKeyDown={event => {
            if (event.key === 'Escape' && !ime.isGuarded(event)) { event.preventDefault(); close('edit'); }
        }}>
            <textarea
                ref={textarea}
                rows={1}
                value={edited}
                disabled={busy}
                aria-label={copy.text}
                aria-describedby={hintId}
                onChange={(event) => setEdited(event.target.value)}
                onCompositionStart={ime.onCompositionStart}
                onCompositionEnd={ime.onCompositionEnd}
                onKeyDown={event => {
                    const action = resolveComposerEnter(event, { guarded: ime.isGuarded(event), enterToSend, softKeyboard: isSoftKeyboardDevice() });
                    if (action === 'send') { event.preventDefault(); submitEdit(); }
                    else if (action === 'newline') { event.preventDefault(); insertComposerNewline(event.currentTarget); }
                }}
            />
            {error && <p role="alert" className="msg-edit-error">{error}</p>}
            <div className="msg-edit-footer">
                {/* B-722: the save is visible where it happens; the new prompt then shows its own send state. */}
                <p id={hintId} className="msg-edit-hint" aria-live="polite" data-save-state={busy ? 'saving' : undefined}>{busy ? t('session.chat.saveState.saving') : `${copy.editHint}${goalNote}`}</p>
                <Button size="sm" onClick={() => close('edit')} disabled={busy}>{copy.cancel}</Button>
                <Button size="sm" variant="primary" loading={busy} disabled={!edited.trim()} onClick={submitEdit}>{copy.submit}</Button>
            </div>
        </section>;
    }

    const ctxMenuItems: MenuItemDef[] = text ? [
        {
            key: 'copy',
            label: t('message.copyMessage'),
            icon: Copy,
            onSelect: () => {
                navigator.clipboard?.writeText(text).catch(() => {});
                toast.success(lang.toLowerCase().startsWith('zh') ? '已复制消息' : 'Message copied');
            },
        },
        ...(!send ? [{
            key: 'quote',
            label: copy.quote,
            icon: Quote,
            onSelect: () => quoteMessage(sessionId, text),
        }] : []),
        ...(canEdit ? [{
            key: 'edit',
            label: copy.edit,
            icon: Pencil,
            separatorBefore: true,
            onSelect: openEditor,
        }] : []),
        ...(canRetry ? [{
            key: 'retry',
            label: copy.retry,
            icon: RotateCcw,
            onSelect: () => { setError(null); setMode('retry'); },
        }] : []),
        ...(canRewind ? [{
            key: 'delete',
            label: copy.delete,
            icon: Trash2,
            danger: true,
            separatorBefore: true,
            onSelect: () => { setError(null); setMode('delete'); },
        }] : []),
    ] : [];

    const secondary = ctxMenuItems.filter((item) => item.key !== 'copy' && item.key !== 'quote');
    const menu = (fork?: MenuItemDef, forking = false) => {
        const items = fork ? [fork, ...secondary] : secondary;
        if (!items.length) return null;
        return <ActionDropdownMenu align="end" items={items.map((item, i) => i ? item : { ...item, separatorBefore: false })}>
            <button type="button" className="msg-action" ref={menuButton} aria-label={copy.actions} title={copy.actions} aria-busy={forking}>
                {forking ? <Spinner size={14} /> : <Ellipsis size={15} aria-hidden />}
            </button>
        </ActionDropdownMenu>;
    };

    // B-1067: attach the context menu directly to the bubble element (asChild)
    // instead of introducing an extra wrapper <div>, which broke direct-child
    // rules (.msg-bubble-wrap > .msg-bubble max-width: 100%, unsent dimming) and
    // caused user bubbles to shrink to 90% of their own single-line width.
    const contextTarget = ctxMenuItems.length > 0 && isValidElement(children) && children.type !== Fragment ? (
        /* touch-parity-allow: copy, quote and the action menu are available directly below the bubble */
        <ActionContextMenu items={ctxMenuItems} sheetTitle={copy.actions}>
            {children}
        </ActionContextMenu>
    ) : children;

    return <>
        {contextTarget}
        {(mode === 'delete' && userMessage) || (mode === 'retry' && retryTarget)
            ? <div className="msg-delete-confirm" role="group" aria-label={mode === 'retry' ? copy.retryTitle : deleteTitle} onKeyDown={event => {
                if (event.key === 'Escape') { event.preventDefault(); close(mode); }
            }}>
                <p className="msg-delete-text"><strong>{mode === 'retry' ? copy.retryTitle : deleteTitle}</strong> {mode === 'retry' ? copy.retryHint : deleteHint}{goalNote}</p>
                {error && <p role="alert" className="msg-edit-error">{error}</p>}
                <div className="msg-edit-footer">
                    <Button size="sm" onClick={() => close(mode)} disabled={busy} autoFocus>{copy.cancel}</Button>
                    {mode === 'retry'
                        ? <Button size="sm" variant="primary" loading={busy} onClick={() => retryTarget && void run({ action: 'edit', text: retryTarget.text }, retryTarget)}>{copy.retry}</Button>
                        : <Button size="sm" variant="danger" loading={busy} onClick={() => void run({ action: 'delete' })}>{copy.delete}</Button>}
                </div>
            </div>
            : <div ref={actionsRef} className="msg-actions" role={text ? 'group' : undefined} aria-label={text ? copy.actions : undefined}>
                {text && <div className="msg-actions-items">
                    <CopyButton text={text} size={14} label={t('message.copyMessage')} />
                    {!send && <button type="button" className="msg-action" aria-label={copy.quote} title={copy.quote} onClick={() => quoteMessage(sessionId, text)}><Quote size={14} aria-hidden /></button>}
                    {!send && selectionQuote && <button
                        type="button"
                        className="msg-action msg-action--selection"
                        // Keep the system selection while the tap lands.
                        onPointerDown={(event) => event.preventDefault()}
                        onClick={() => {
                            const offer = getTouchQuoteOffer();
                            quoteMessage(sessionId, offer?.text ?? selectionQuote, 'cursor');
                            setTouchQuoteOffer(null);
                        }}
                    ><TextQuote size={14} aria-hidden /><span>{t('session.chat.readingAids.quoteSelectionLong')}</span></button>}
                    {/* B-891: comment on the selection in place — the editor is a bottom sheet on touch. */}
                    {!send && selectionQuote && canAnnotateSession(session) && <button
                        type="button"
                        className="msg-action msg-action--selection"
                        onPointerDown={(event) => event.preventDefault()}
                        onClick={() => {
                            const offer = getTouchQuoteOffer();
                            const anchor = offer?.range ? anchorFromSelection({ source: offer.source, range: offer.range, text: offer.text }) : null;
                            setTouchQuoteOffer(null);
                            if (!anchor) { toast.show(t('session.chat.annotations.cannotAnchor'), 'info'); return; }
                            openAnnotationEditor({ sessionId, kind: 'new', anchor, place: null });
                        }}
                    ><MessageSquarePlus size={14} aria-hidden /><span>{t('session.chat.annotations.annotate')}</span></button>}
                    {!send && answer && <ModelFeedbackButtons sessionId={sessionId} message={answer} />}
                    {canFork ? <ForkActions session={session} message={userMessage} hasAttachments={hasAttachments} onNote={setForkNote} menu={menu} />
                        : wholeOnly ? <AgyForkAction session={session} menu={menu} /> : menu()}
                    {follower && !send && <span className="msg-action msg-action--hint" role="note" aria-label={copy.followerHint} title={copy.followerHint}><Info size={14} aria-hidden /></span>}
                </div>}
                {send?.state === 'failed'
                    ? <SendFailedActions sessionId={sessionId} status={send} />
                    : <>
                        {send?.state === 'sending' && <SendingIndicator localId={userMessage?.localId ?? send.localId} />}
                        {!send && userMessage && <SentFlash localId={userMessage.localId} />}
                        {!send && userMessage && <DeliverOnResumeHint sessionId={sessionId} messageId={userMessage.id} />}
                        {!send && status}
                        <MessageTime createdAt={createdAt} />
                    </>}
            </div>}
        {forkNote && mode === 'idle' && <p role="alert" className="msg-edit-error msg-fork-note">{forkNote}</p>}
    </>;
}

// Antigravity clones the whole session. Never send a cut point or mark
// the child as forked from this particular message.
function AgyForkAction({ session, menu }: { session: Session; menu: (fork?: MenuItemDef) => ReactNode }) {
    const { t, lang } = useTranslation();
    const item = sessionForkItem(session, useNavigate(), t, lang);
    return menu(item ? { ...item, label: t('session.forkEntire') } : undefined);
}

/** B-851: 「从这里分叉」 — a blocked or failed fork explains itself under the row (`onNote`). */
function ForkActions({ session, message, hasAttachments, onNote, menu }: {
    menu: (fork: MenuItemDef, busy: boolean) => ReactNode;
    session: Session; message: UserTextMessage; hasAttachments: boolean; onNote: (note: string | null) => void;
}) {
    const { t } = useTranslation();
    const navigate = useNavigate();
    const [forking, setForking] = useState(false);
    const start = () => {
        if (forking) return;
        const target = messageForkTarget(session, message, hasAttachments);
        if (typeof target === 'string') { onNote(forkReasonText(t, target)); return; }
        onNote(null);
        setForking(true);
        forkFromMessage(session, target, message.text)
            .then((id) => navigate(`/session/${encodeURIComponent(id)}`))
            .catch((cause) => {
                const failure = cause instanceof ForkFailure ? cause : new ForkFailure('failed', String(cause));
                onNote(forkReasonText(t, failure.kind, failure.message));
            })
            .finally(() => setForking(false));
    };
    return menu({ key: 'fork', label: t('session.forkFromHere'), icon: GitFork, disabled: forking, onSelect: start }, forking);
}
