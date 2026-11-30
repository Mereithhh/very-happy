/**
 * SystemPromptCard (B-987) — a prompt the system sent into the chat (wake-up, automation run, 系统通报,
 * Briefing-board choice), parsed by systemPrompt.ts. One title line (icon · source · time), the part a person
 * reads, and the full text sent to the agent folded behind 「查看发给 agent 的原文」 with a copy button.
 *
 * Every string from the prompt renders as React text: no markdown, no autolinks. Links come only from the
 * parser's system-written ids. Used by the main agent panel (dock / drawer / phone page) and by MessageView.
 */
import { useId, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, BellRing, ChevronDown, ClipboardCheck, Clock3, Megaphone, Workflow } from 'lucide-react';
import { useTranslation } from '@/i18n/useTranslation';
import { CopyButton } from '@/ui/CopyButton';
import { Summary } from '@/ui/Summary';
import { MessageTime } from './MessageTime';
import { previewLines, type SystemPrompt } from './systemPrompt';
import { systemPromptCopy, type SystemPromptCopy } from './systemPromptCopy';
import './systemPrompt.css';
import { AutomationMuteControl } from '../automations/AutomationMuteControl';

function title(prompt: SystemPrompt, copy: SystemPromptCopy): string {
    switch (prompt.kind) {
        case 'wake': return copy.wake(prompt.count);
        case 'automation': return copy.automation(prompt.builtin ? copy.builtin[prompt.builtin] : prompt.name);
        case 'report': return copy.report;
        case 'board': return copy.board(prompt.choice);
        case 'other': return copy.other;
    }
}

const ICON = { wake: BellRing, automation: Workflow, report: Megaphone, board: ClipboardCheck, other: Workflow } as const;

function sessionHref(id: string): string {
    return `/session/${encodeURIComponent(id)}`;
}

function SessionLink({ id, copy }: { id: string; copy: SystemPromptCopy }) {
    return <Link to={sessionHref(id)} className="sp-link" title={id}>{copy.openSession}<ArrowUpRight size={13} aria-hidden /></Link>;
}

function External({ copy }: { copy: SystemPromptCopy }) {
    return <span className="sp-ext" title={copy.externalTitle}>{copy.external}</span>;
}

function Preview({ body }: { body: string }) {
    const p = previewLines(body, 3);
    if (p.lines.length === 0) return null;
    return <div className="sp-preview">{p.lines.join('\n')}{p.more ? '\n…' : ''}</div>;
}

function Body({ prompt, copy }: { prompt: SystemPrompt; copy: SystemPromptCopy }): ReactNode {
    switch (prompt.kind) {
        case 'wake':
            return (
                <ul className="sp-events">
                    {prompt.events.map((e, i) => (
                        <li key={i} className="sp-event" data-event-kind={e.kind}>
                            <span className="sp-event-kind">{e.kind === 'unknown' ? e.label : copy.event[e.kind]}</span>
                            {e.title && <span className="sp-event-title">{e.title}</span>}
                            {e.title && <External copy={copy} />}
                            {e.sessionId && <SessionLink id={e.sessionId} copy={copy} />}
                            {e.automationId && <AutomationMuteControl automationId={e.automationId} variant="inline" />}
                        </li>
                    ))}
                    {prompt.more > 0 && <li className="sp-event sp-event--more">{copy.more(prompt.more)}</li>}
                </ul>
            );
        case 'automation':
            return <>
                {!prompt.builtin && <Preview body={prompt.body} />}
                <span className="sp-meta mono">{copy.run(prompt.runId)}</span>
            </>;
        case 'report':
            return (
                <div className="sp-event">
                    <span className="sp-event-title">{prompt.title}</span>
                    <span className="sp-event-kind">{copy.reportBody(prompt.state)}</span>
                    <SessionLink id={prompt.sessionId} copy={copy} />
                </div>
            );
        case 'board':
            return prompt.cardTitle
                ? <div className="sp-event"><span className="sp-event-kind">{copy.boardCard}</span><span className="sp-event-title">{prompt.cardTitle}</span></div>
                : null;
        case 'other':
            return <Preview body={prompt.body} />;
    }
}

type SystemPromptCardProps = { prompt: SystemPrompt; createdAt?: number | null; footer?: ReactNode; compact?: boolean };

export function SystemPromptCard({ compact, ...props }: SystemPromptCardProps) {
    const { lang } = useTranslation();
    const copy = systemPromptCopy(lang);
    return compact ? <CompactSystemPrompt {...props} copy={copy} /> : <SystemPromptDetails {...props} copy={copy} />;
}

function CompactSystemPrompt({ prompt, footer, copy }: SystemPromptCardProps & { copy: SystemPromptCopy }) {
    const [expanded, setExpanded] = useState(false);
    return (
        <details className="sp-compact" onToggle={(event) => setExpanded(event.currentTarget.open)}>
            <Summary className="sp-compact-toggle">
                <Clock3 size={13} aria-hidden />
                <span className="sp-fold-label">{title(prompt, copy)}</span>
            </Summary>
            {expanded && <SystemPromptDetails prompt={prompt} footer={footer} copy={copy} />}
        </details>
    );
}

function SystemPromptDetails({ prompt, createdAt, footer, copy }: SystemPromptCardProps & { copy: SystemPromptCopy }) {
    const [open, setOpen] = useState(false);
    const rawId = useId();
    const Icon = ICON[prompt.kind];
    const label = title(prompt, copy);
    return (
        <section className="sp-card" data-kind={prompt.kind} aria-label={label}>
            <header className="sp-head">
                <Icon size={15} aria-hidden />
                <span className="sp-title">{label}</span>
                <MessageTime createdAt={createdAt} />
            </header>
            <div className="sp-body"><Body prompt={prompt} copy={copy} /></div>
            <div className="sp-actions">
                <button type="button" className="sp-raw-toggle vh-disclosure-trigger" aria-expanded={open} aria-controls={rawId} onClick={() => setOpen((v) => !v)}>
                    <span>{open ? copy.hideRaw : copy.showRaw}</span>
                    <ChevronDown size={13} className={`vh-disclosure-icon${open ? ' is-open' : ''}`} aria-hidden />
                </button>
                <CopyButton text={prompt.raw} label={copy.copyRaw} className="sp-copy" />
            </div>
            {open && <pre id={rawId} className="sp-raw vh-disclosure-panel">{prompt.raw}</pre>}
            {footer}
        </section>
    );
}

export type FoldedWake = { id: string; count: number; createdAt?: number | null; body: ReactNode };

/**
 * B-987: wake-ups the main agent only acknowledged — one line with a visible count. One wake-up opens to its
 * card and reply; a run of them (「3 次主动唤醒，均无需处理」) opens to one such line per wake-up.
 */
export function NoopWakeFold({ wakes, showTime = true }: { wakes: readonly FoldedWake[]; showTime?: boolean }) {
    const { lang } = useTranslation();
    const copy = systemPromptCopy(lang);
    const [open, setOpen] = useState(false);
    const id = useId();
    if (wakes.length === 0) return null;
    const single = wakes.length === 1 ? wakes[0] : null;
    const label = single ? copy.noopFold(single.count) : copy.noopRun(wakes.length);
    return (
        <div className="sp-fold" data-open={open || undefined} data-count={wakes.length}>
            <button type="button" className="sp-fold-toggle vh-disclosure-trigger" aria-expanded={open} aria-controls={id} onClick={() => setOpen((v) => !v)}>
                <BellRing size={13} aria-hidden />
                <span className="sp-fold-label">{label}</span>
                <ChevronDown size={13} className={`vh-disclosure-icon${open ? ' is-open' : ''}`} aria-hidden />
            </button>
            {!open && showTime && <MessageTime createdAt={wakes[wakes.length - 1].createdAt} />}
            {open && <div id={id} className="sp-fold-body vh-disclosure-panel">
                {single ? single.body : wakes.map((w) => <NoopWakeFold key={w.id} wakes={[w]} showTime={showTime} />)}
            </div>}
        </div>
    );
}
