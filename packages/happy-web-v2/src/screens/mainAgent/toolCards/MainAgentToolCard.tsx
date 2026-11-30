/**
 * B-923: one main agent tool call as a semantic card (view model from
 * mainAgentToolView). Fill-only header pill, one closed outline (.vh-panel),
 * the raw input / receipt folded into a <details> at the bottom.
 *
 * Board links open the briefing on the full-page main agent.
 */

import { useLocation, useNavigate } from 'react-router-dom';
import { AlertTriangle, Ban, Bot, CheckCircle2, ClipboardList, FileText, GitBranch, ListChecks, MessageSquare, NotebookPen, RotateCcw, ShieldAlert, SquareStack, Users } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { getAppRoot } from '@/app/appBack';
import { useMainAgentStore } from '@/assistant/mainAgentStore';
import { mainAgentPath, MAIN_AGENT_INBOX_SEARCH } from '../mainAgentNavigation';
import { Spinner } from '@/ui';
import { Summary } from '@/ui/Summary';
import { useTranslation } from '@/i18n/useTranslation';
import { STATUS_TONE, type ToolCardKind, type ToolCardView, type ToolLink } from './mainAgentToolView';
import { explain, mainAgentToolCopy } from './mainAgentToolCopy';
import { MainAgentDecisionActions, useDecisionFace } from './MainAgentDecision';
import './toolCards.css';

const KIND_ICON: Record<ToolCardKind, LucideIcon> = {
    delegate: Users, 'lead-message': MessageSquare, session: Bot, issue: ClipboardList, todo: ListChecks, note: NotebookPen, board: SquareStack,
    decision: CheckCircle2, lifecycle: RotateCcw, list: FileText, blocked: ShieldAlert, unavailable: Ban, error: AlertTriangle,
};

const PREVIEW_MAX = 600;

export function linkHref(link: ToolLink, rootPath = '/'): string {
    switch (link.kind) {
        case 'session': return `/session/${link.sessionId}`;
        case 'board': return `${mainAgentPath(rootPath)}${MAIN_AGENT_INBOX_SEARCH}`;
        case 'settings': return '/settings/main-agent';
        case 'issue': return `/issues/${link.ref.toUpperCase()}`;
    }
}

export function MainAgentToolCard({ view, mainAgentSessionId, decisionOnly = false }: {
    view: ToolCardView;
    mainAgentSessionId: string | null;
    decisionOnly?: boolean;
}) {
    const { lang } = useTranslation();
    const copy = mainAgentToolCopy(lang);
    const navigate = useNavigate();
    const location = useLocation();
    const Icon = view.kind === 'delegate' ? Users : view.tool === 'session_handoff' ? GitBranch : KIND_ICON[view.kind];
    // B-992: a waiting gate 2 card follows its 汇报板 card — answered there or here, both show the result.
    const face = useDecisionFace(mainAgentSessionId, view.status === 'awaiting' ? view.boardItemId : undefined);
    if (decisionOnly && face?.kind !== 'open' && face?.kind !== 'loading') return null;
    const status = face?.kind === 'settled' ? face.status : view.status;
    const tone = STATUS_TONE[status];
    const reason = face?.kind === 'settled' ? null : explain(view, copy);
    const rootPath = getAppRoot();
    const links = view.links.map((link) => ({ link, href: linkHref(link, rootPath) }));
    const openLink = (link: ToolLink, href: string) => {
        if (link.kind === 'board') {
            useMainAgentStore.getState().setDockOpen(false);
            navigate(href, { replace: location.pathname === mainAgentPath(rootPath) });
        } else navigate(href);
    };
    const preview = view.preview && view.preview.length > PREVIEW_MAX ? `${view.preview.slice(0, PREVIEW_MAX)}…` : view.preview;
    return (
        <div className="ma-tc vh-panel" data-kind={view.kind} data-status={status} data-tool={view.tool}>
            <div className="ma-tc-head">
                <Icon size={14} aria-hidden className="ma-tc-icon" />
                <span className="ma-tc-name">{decisionOnly ? copy.kind.decision : copy.tool[view.tool] ?? displayToolName(view.tool)}</span>
                <span className={`vh-pill ma-tc-pill${tone === 'live' ? ' vh-pill--live' : tone === 'warn' ? ' vh-pill--warn' : tone === 'danger' ? ' vh-pill--danger' : ''}`} data-tone={tone}>
                    {view.status === 'running' && <Spinner size={10} />}
                    {copy.status[status]}
                </span>
            </div>
            {(view.heading || view.kind === 'list') && view.status !== 'running' && (
                <div className="ma-tc-heading">
                    {view.kind === 'list' ? copy.count(Number(view.heading ?? 0)) : view.heading}
                </div>
            )}
            {reason && <p className="ma-tc-reason" role={view.kind === 'blocked' || view.status === 'failed' ? 'alert' : undefined}>{reason}</p>}
            {view.fields.length > 0 && (
                <dl className="ma-tc-fields">
                    {view.fields.map((f) => (
                        <div key={f.key} className="ma-tc-field">
                            <dt>{copy.field[f.key]}</dt>
                            <dd className={f.mono ? 'mono' : undefined}>{f.key === 'to' && f.value === 'new' ? copy.toNew : f.value}</dd>
                        </div>
                    ))}
                </dl>
            )}
            {preview && <p className="ma-tc-preview">{preview}</p>}
            {view.items && view.items.length > 0 && (
                <div className="ma-tc-items">
                    {view.kind === 'delegate' && <div className="ma-tc-items-label">{copy.acceptance}</div>}
                    {view.kind === 'board' && <div className="ma-tc-items-label">{copy.options}</div>}
                    <ul>
                        {view.items.map((it, i) => <li key={i} className={view.kind === 'list' ? 'mono' : undefined}>{it}</li>)}
                    </ul>
                    {view.more ? <div className="ma-tc-more">{copy.more(view.more)}</div> : null}
                </div>
            )}
            {face && <MainAgentDecisionActions face={face} />}
            {links.length > 0 && (
                <div className="ma-tc-links">
                    {links.map(({ link, href }) => (
                        <button key={href} type="button" className="ma-tc-link vh-hit" onClick={() => openLink(link, href)}>{copy.link(link)}</button>
                    ))}
                </div>
            )}
            {!decisionOnly && <details className="ma-tc-raw">
                <Summary className="ma-tc-raw-summary">{copy.raw}</Summary>
                <div className="ma-tc-raw-body">
                    <div className="ma-tc-raw-label">{copy.rawInput}</div>
                    <pre className="mono">{safeJson(view.raw.input)}</pre>
                    {view.raw.result !== null && (
                        <>
                            <div className="ma-tc-raw-label">{copy.rawResult}</div>
                            <pre className="mono">{prettyMaybeJson(view.raw.result)}</pre>
                        </>
                    )}
                </div>
            </details>}
        </div>
    );
}

/** `mcp__chat__send_message` → `chat · send_message` (a stopped third-party tool). */
export function displayToolName(name: string): string {
    const m = /^mcp__([^_]+(?:_[^_]+)*?)__(.+)$/.exec(name);
    return m ? `${m[1]} · ${m[2]}` : name;
}

function safeJson(value: unknown): string {
    try { return JSON.stringify(value, null, 2) ?? ''; } catch { return String(value); }
}
function prettyMaybeJson(text: string): string {
    const t = text.trim();
    if (!t.startsWith('{') && !t.startsWith('[')) return text;
    try { return JSON.stringify(JSON.parse(t), null, 2); } catch { return text; }
}
