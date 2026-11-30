import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from '@/i18n/useTranslation';
import type { TranscriptEntry } from '@/assistant/assistantView';
import type { MainAgentCopy } from '@/assistant/mainAgentCopy';
import { Markdown } from '@/screens/session/Markdown';
import { NoopWakeFold, SystemPromptCard } from '@/screens/session/SystemPromptCard';
import { sync } from '@/sync/sync';
import { Button, Spinner, toast } from '@/ui';
import { MainAgentMessageTime } from './MainAgentMessageTime';
import { focusTurn, MAIN_AGENT_HISTORY_PAGE, processingStep } from './mainAgentTranscript';
import { groupNoopWakes, splitTranscriptTurns, transcriptDay } from './systemTurns';
import { MainAgentToolCard } from './toolCards/MainAgentToolCard';
import { mainAgentToolCopy } from './toolCards/mainAgentToolCopy';

export function MainAgentLog({
    sessionId, transcript, live, latestFailure, isLoaded, hasMoreOlder, isLoadingOlder, copy, onOption, empty,
}: {
    sessionId: string;
    transcript: readonly TranscriptEntry[];
    live: boolean;
    latestFailure?: { at: number; summary: string } | null;
    isLoaded: boolean;
    hasMoreOlder: boolean;
    isLoadingOlder: boolean;
    copy: MainAgentCopy;
    onOption: (option: string) => void;
    empty: ReactNode;
}) {
    const { lang } = useTranslation();
    const toolCopy = mainAgentToolCopy(lang);
    const dateLabel = useMemo(() => new Intl.DateTimeFormat(lang, { dateStyle: 'long' }), [lang]);
    const turns = useMemo(() => splitTranscriptTurns(transcript), [transcript]);
    const [limit, setLimit] = useState(MAIN_AGENT_HISTORY_PAGE);
    const rows = useMemo(() => groupNoopWakes(turns.slice(-limit), { live }), [turns, limit, live]);
    const canPage = turns.length > limit || hasMoreOlder;

    const log = useRef<HTMLDivElement>(null);
    const content = useRef<HTMLDivElement>(null);
    const follow = useRef(true);
    const prepend = useRef<{ first: Element | null; top: number; oldHeight: number } | null>(null);

    useLayoutEffect(() => {
        const viewport = log.current;
        if (!viewport) return;
        const anchor = prepend.current;
        if (anchor) {
            const shift = anchor.first?.isConnected
                ? anchor.first.getBoundingClientRect().top - anchor.top
                : viewport.scrollHeight - anchor.oldHeight;
            viewport.scrollTop += shift;
            prepend.current = null;
        } else if (follow.current) {
            viewport.scrollTop = viewport.scrollHeight;
        }
    }, [rows, isLoaded, latestFailure]);

    useEffect(() => {
        const viewport = log.current;
        if (!viewport || !content.current || typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(() => {
            if (follow.current) viewport.scrollTop = viewport.scrollHeight;
        });
        observer.observe(viewport);
        observer.observe(content.current);
        return () => observer.disconnect();
    }, []);

    const earlier = async () => {
        const viewport = log.current;
        if (!viewport) return;
        const captureAnchor = () => {
            // The first turn may lose its date separator when earlier turns on the same day appear.
            const first = content.current?.querySelector('.ma-turn > :not(.ma-date)') ?? null;
            prepend.current = { first, top: first?.getBoundingClientRect().top ?? 0, oldHeight: viewport.scrollHeight };
        };
        follow.current = false;
        const hidden = Math.max(0, turns.length - limit);
        // Reveal buffered turns immediately. Requests still use the session's existing history cursor.
        if (hidden > 0) {
            captureAnchor();
            setLimit(limit + Math.min(hidden, MAIN_AGENT_HISTORY_PAGE));
            return;
        }
        if (!hasMoreOlder || isLoadingOlder) return;
        try {
            await sync.loadOlderMessages(sessionId);
            captureAnchor();
            setLimit(limit + MAIN_AGENT_HISTORY_PAGE);
        } catch {
            toast.error(copy.earlierFailed);
        }
    };

    const message = (entry: TranscriptEntry, expandedWake = false) => (
        <MainAgentMessageTime key={entry.id} createdAt={entry.createdAt}>
            {entry.system
                ? <SystemPromptCard prompt={entry.system} compact={!expandedWake} />
                : <div className="ma-msg" data-role={entry.role}>
                    {entry.role === 'user' ? entry.text : <Markdown text={entry.text} onOption={onOption} />}
                </div>}
        </MainAgentMessageTime>
    );

    let day: string | undefined;
    const dateSeparator = (time?: number) => {
        const next = transcriptDay(time);
        if (!next || next === day) return null;
        day = next;
        return <div className="ma-date"><time dateTime={day}>{dateLabel.format(time)}</time></div>;
    };
    const shownApprovals = new Set<string>();

    return (
        <>
            <div
                className="ma-log"
                role="log"
                aria-live="polite"
                ref={log}
                onScroll={(event) => {
                    const el = event.currentTarget;
                    follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
                }}
            >
                <div className="ma-log-content" ref={content}>
                    {!isLoaded && <div className="ma-center"><Spinner size={18} /></div>}
                    {isLoaded && transcript.length === 0 && !canPage && empty}
                    {canPage && <Button className="ma-earlier" variant="ghost" size="sm" loading={isLoadingOlder} onClick={() => void earlier()}>
                        {copy.earlier}
                    </Button>}
                    {rows.map((row, index) => {
                        if (row.type === 'noop-wakes') {
                            const last = row.wakes[row.wakes.length - 1].wake;
                            return <div key={row.key} className="ma-turn">
                                {dateSeparator(row.wakes[0].wake.createdAt)}
                                <MainAgentMessageTime createdAt={last.createdAt}>
                                    <NoopWakeFold showTime={false} wakes={row.wakes.map((w) => ({
                                        id: w.wake.id, count: w.count,
                                        body: [message(w.wake, true), ...w.turn.filter((e) => e.role === 'assistant').map((e) => message(e))],
                                    }))} />
                                </MainAgentMessageTime>
                            </div>;
                        }
                        const last = index === rows.length - 1;
                        const entries = focusTurn(row.entries, { copy, toolCopy, live: last && live, latestFailure: last ? latestFailure : null });
                        return <div key={row.key} className="ma-turn">
                            {entries.map((item) => {
                                if (item.type === 'failure') {
                                    const label = copy.stepFailed(item.reason);
                                    return <Fragment key={item.id}>
                                        {dateSeparator(item.createdAt)}
                                        <p className="ma-step-failed" title={label}>{label}</p>
                                    </Fragment>;
                                }
                                const { entry } = item;
                                if (item.type === 'approval') {
                                    const id = item.card.boardItemId!;
                                    if (shownApprovals.has(id)) return null;
                                    shownApprovals.add(id);
                                    return <MainAgentToolCard key={entry.id} view={item.card} mainAgentSessionId={sessionId} decisionOnly />;
                                }
                                return <Fragment key={entry.id}>
                                    {dateSeparator(entry.createdAt)}
                                    {message(entry)}
                                </Fragment>;
                            })}
                        </div>;
                    })}
                </div>
            </div>
            {live && <div className="ma-thinking" role="status">
                <Spinner size={14} /> {copy.processing(processingStep(turns.at(-1) ?? [], copy, toolCopy))}
            </div>}
        </>
    );
}
