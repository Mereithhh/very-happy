import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ChevronRight, RotateCcw } from 'lucide-react';
import { Button } from '@/ui/Button';
import { Summary } from '@/ui/Summary';
import { toast } from '@/ui/Toast';
import type { AttentionItem } from '@slopus/happy-wire';
import { loadAttentionItems, markItemSeen, useAttentionStore, useSeenItemIds } from '@/sync/attentionStore';
import { storage, useSession } from '@/sync/storage';
import { machineRestartSession } from '@/sync/ops';
import { mainAgentCopy } from '@/assistant/mainAgentCopy';
import { useTranslation } from '@/i18n/useTranslation';
import { getSessionName } from '@/utils/sessionUtils';
import { BoardCard } from '@/screens/session/board/BoardCard';
import { boardCopy, type BoardCopy } from '@/screens/session/board/boardCopy';
import { chooseOption, replyToBoardItem, resolveItem, resolveItemsBatch } from '@/screens/session/board/boardActions';
import { followUpQuote, isUnread } from '@/screens/session/board/boardModel';
import { requestChatJump } from '@/screens/search/chatJump';
import { buildMainAgentInbox, restartableMaintenanceItems } from './mainAgentInboxModel';
import '@/screens/session/board/board.css';

const COPY = {
    zh: {
        waiting: (n: number) => `等你处理（${n}）`,
        open: (n: number) => `等你 ${n}`,
        maintenance: (n: number) => `旧版会话可升级（${n}）`,
        restartAllIdle: '全部空闲后重启',
        dismissAll: '全部忽略',
        restartedAll: (ok: number, total: number) => (ok === total ? `已为 ${ok} 个会话排队空闲重启` : `已排队 ${ok}/${total} 个会话空闲重启`),
        dismissedAll: (ok: number) => `已忽略 ${ok} 条升级提醒`,
        reports: '主 agent 的汇报',
        closed: (n: number) => `已处理（${n}）`,
        noWaiting: '暂时没有等你处理的事',
        noReports: '暂无汇报',
        show: '打开汇报板',
        hide: '收起汇报板',
        close: '关闭汇报板',
        session: '查看来源会话',
        reply: '回复',
        send: '发送',
        cancel: '取消',
    },
    en: {
        waiting: (n: number) => `Waiting on you (${n})`,
        open: (n: number) => `Waiting (${n})`,
        maintenance: (n: number) => `Outdated sessions (${n})`,
        restartAllIdle: 'Restart all when idle',
        dismissAll: 'Dismiss all',
        restartedAll: (ok: number, total: number) => (ok === total ? `Queued idle restart for ${ok} sessions` : `Queued idle restart for ${ok}/${total} sessions`),
        dismissedAll: (ok: number) => `Dismissed ${ok} upgrade reminders`,
        reports: 'Main agent reports',
        closed: (n: number) => `Handled (${n})`,
        noWaiting: 'Nothing needs your attention right now',
        noReports: 'No reports yet',
        show: 'Open briefing',
        hide: 'Collapse briefing',
        close: 'Close briefing',
        session: 'View source session',
        reply: 'Reply',
        send: 'Send',
        cancel: 'Cancel',
    },
};

export function mainAgentInboxCopy(lang: string) {
    return lang.startsWith('zh') ? COPY.zh : COPY.en;
}

export function MainAgentInbox({ sessionId, rootPath }: { sessionId: string | null; rootPath: string }) {
    const { lang } = useTranslation();
    const copy = mainAgentInboxCopy(lang);
    const cardCopy = boardCopy(lang.startsWith('zh'));
    const bySession = useAttentionStore((s) => s.disabled ? null : s.bySession);
    const sessions = storage((s) => s.sessions);
    const machines = storage((s) => s.machines);
    const { waiting, maintenance, reports, closedReports } = useMemo(() => buildMainAgentInbox(bySession, sessionId), [bySession, sessionId]);
    const restartable = useMemo(() => restartableMaintenanceItems(maintenance, sessions, machines), [maintenance, sessions, machines]);
    const [restartingAll, setRestartingAll] = useState(false);
    const [dismissingAll, setDismissingAll] = useState(false);

    useEffect(() => {
        if (sessionId) void loadAttentionItems(sessionId);
    }, [sessionId]);

    const onRestartAll = async () => {
        if (restartable.length === 0 || restartingAll) return;
        setRestartingAll(true);
        try {
            let ok = 0;
            for (const { item, machineId } of restartable) {
                const res = await machineRestartSession({ machineId, sessionId: item.sessionId, whenIdle: true }).catch(() => ({ type: 'error' as const }));
                if (res.type === 'success') {
                    ok += 1;
                    useAttentionStore.getState().apply({ ...item, state: 'in_progress', updatedAt: Date.now() });
                }
            }
            if (ok > 0) toast.success(copy.restartedAll(ok, restartable.length));
            else toast.error(cardCopy.actionFailed);
        } finally {
            setRestartingAll(false);
        }
    };

    const onDismissAll = async () => {
        if (maintenance.length === 0 || dismissingAll) return;
        setDismissingAll(true);
        try {
            const { ok, failed } = await resolveItemsBatch(maintenance, cardCopy);
            if (ok > 0 && failed === 0) toast.success(copy.dismissedAll(ok));
        } finally {
            setDismissingAll(false);
        }
    };

    const renderCard = (item: AttentionItem) => (
        <InboxCard key={item.id} item={item} all={bySession?.[item.sessionId] ?? []}
            copy={copy} cardCopy={cardCopy} rootPath={rootPath} fromMainAgent={item.sessionId === sessionId} />
    );

    return (
        <>
            <section aria-label={copy.waiting(waiting.length)} className="ma-inbox-group">
                {waiting.length ? waiting.map(renderCard) : <p className="ma-inbox-empty">{copy.noWaiting}</p>}
                {maintenance.length > 0 && (
                    <details className="ma-inbox-closed ma-inbox-maintenance" data-testid="inbox-maintenance">
                        <Summary>{copy.maintenance(maintenance.length)}</Summary>
                        <div className="ma-inbox-maint-actions">
                            {restartable.length > 0 && (
                                <Button type="button" variant="secondary" size="sm" leftIcon={<RotateCcw size={13} aria-hidden />}
                                    loading={restartingAll} disabled={dismissingAll} data-testid="inbox-maintenance-restart-all"
                                    onClick={() => void onRestartAll()}>
                                    {copy.restartAllIdle}
                                </Button>
                            )}
                            <Button type="button" variant="ghost" size="sm"
                                loading={dismissingAll} disabled={restartingAll} data-testid="inbox-maintenance-dismiss-all"
                                onClick={() => void onDismissAll()}>
                                {copy.dismissAll}
                            </Button>
                        </div>
                        {maintenance.map(renderCard)}
                    </details>
                )}
            </section>
            <section className="ma-inbox-group">
                <h2 className="ma-inbox-heading">{copy.reports}</h2>
                {reports.map(renderCard)}
                {closedReports.length > 0 && (
                    <details className="ma-inbox-closed">
                        <Summary>{copy.closed(closedReports.length)}</Summary>
                        {closedReports.map(renderCard)}
                    </details>
                )}
                {reports.length === 0 && closedReports.length === 0 && <p className="ma-inbox-empty">{copy.noReports}</p>}
            </section>
        </>
    );
}

function InboxCard({ item, all, copy, cardCopy, rootPath, fromMainAgent }: {
    item: AttentionItem;
    all: readonly AttentionItem[];
    copy: ReturnType<typeof mainAgentInboxCopy>;
    cardCopy: BoardCopy;
    rootPath: string;
    fromMainAgent: boolean;
}) {
    const { lang } = useTranslation();
    const session = useSession(item.sessionId);
    const sourceName = session ? getSessionName(session) : copy.session;
    const to = `${rootPath.replace(/\/$/, '')}/session/${encodeURIComponent(item.sessionId)}`;
    const navigate = useNavigate();
    const [expanded, setExpanded] = useState(false);
    const [replying, setReplying] = useState(false);
    const seen = useSeenItemIds(all);
    return (
        <div className="ma-inbox-card">
            {fromMainAgent
                ? <div className="ma-inbox-source"><span>{mainAgentCopy(lang).title}</span></div>
                : <Link className="ma-inbox-source" to={to} title={sourceName}>
                    <span>{sourceName}</span><ChevronRight size={14} aria-hidden />
                </Link>}
            <BoardCard item={item} all={all} copy={cardCopy} expanded={expanded} selected={false} unread={isUnread(item, seen)}
                actions={{
                    onToggle: () => { setExpanded(!expanded); markItemSeen(item.id); },
                    onChoose: (current, option) => { void chooseOption(current, option, cardCopy); },
                    onResolve: (current) => { void resolveItem(current, cardCopy); },
                    onLocate: (current) => {
                        const a = current.anchor;
                        if (!a) return;
                        const anchor = { localId: a.localId ?? undefined, messageId: a.messageId ?? undefined, snippet: a.snippet ?? undefined };
                        requestChatJump(current.sessionId, current.source === 'owner'
                            ? { terms: [], messageId: anchor.messageId, localId: anchor.localId, flash: true }
                            : { terms: [], anchor, flash: true });
                        navigate(to);
                    },
                    onFollowUp: () => setReplying(true),
                }}
                followUpLabel={copy.reply}
                footer={replying && <InboxReply item={item} copy={copy} cardCopy={cardCopy} onClose={() => setReplying(false)} />} />
        </div>
    );
}

function InboxReply({ item, copy, cardCopy, onClose }: {
    item: AttentionItem;
    copy: ReturnType<typeof mainAgentInboxCopy>;
    cardCopy: BoardCopy;
    onClose: () => void;
}) {
    const [text, setText] = useState('');
    const [sending, setSending] = useState(false);
    const submit = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        if (!text.trim() || sending) return;
        setSending(true);
        const sent = await replyToBoardItem(item, text.trim(), cardCopy);
        if (sent) onClose();
        else setSending(false);
    };
    return (
        <form className="ma-inbox-reply" onSubmit={(event) => void submit(event)}>
            <blockquote>{followUpQuote(item, cardCopy.followUpPrefix)}</blockquote>
            <textarea aria-label={copy.reply} placeholder={copy.reply} autoFocus rows={2}
                value={text} disabled={sending} onChange={(event) => setText(event.target.value)} />
            <div>
                <Button type="button" variant="ghost" onClick={onClose} disabled={sending}>{copy.cancel}</Button>
                <Button type="submit" variant="primary" disabled={!text.trim()} loading={sending}>{copy.send}</Button>
            </div>
        </form>
    );
}
