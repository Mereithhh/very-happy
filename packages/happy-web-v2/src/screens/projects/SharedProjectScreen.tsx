/**
 * SharedProjectScreen (B-878 PR-B) — a project someone shared with me, at
 * `/shared/project/:grantId`. Same structure as my own project page, read
 * only: no composer, no settings, no new session / terminal. Sessions open
 * the normal shared-session page (view only or can send, per the share);
 * terminals open the view-only shared terminal page — or, when the owner
 * also shared that terminal with me directly, that grant's page (B-899:
 * effective = max(direct, project)). The list follows the
 * project's current membership (server-derived), re-read on every
 * `project-share-changed`. C-146: sessions that are a team's lead / members
 * show under that team (team pages stay the owner's); the rest below.
 */
import { FolderKanban, SquareTerminal, UsersRound } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { BackButton } from '@/app/BackButton';
import { Button } from '@/ui';
import { Modal } from '@/modal';
import { useTranslation } from '@/i18n/useTranslation';
import { useSession } from '@/sync/storage';
import { getSessionName } from '@/utils/sessionUtils';
import { SessionShareApiError } from '@/sync/apiSessionShares';
import { getSharedProject } from '@/sync/apiProjectShares';
import { onProjectShareChanged, useIncomingProjectShares, useProjectShares } from '@/sync/projectSharesStore';
import { groupSharedProjectSessions, pendingDirectGrantIds, projectTerminalLink, type SharedProjectPage } from '@/sync/projectShareTypes';
import { AgentGlyph } from '@/screens/session/AgentChip';
import { agentKindOf } from '@/screens/session/agentIdentity';
import { useIncomingTerminalShares, useTerminalShares } from '@/sync/terminalSharesStore';
import { Markdown } from '@/screens/session/Markdown';
import './projects.css';

export function sharedProjectPath(grantId: string): string {
    return `/shared/project/${encodeURIComponent(grantId)}`;
}

export function SharedProjectScreen() {
    const { t } = useTranslation();
    const navigate = useNavigate();
    const { grantId = '' } = useParams<{ grantId: string }>();
    const incoming = useIncomingProjectShares();
    const share = incoming.find((g) => g.id === grantId) ?? null;
    const ended = useProjectShares((s) => s.ended[grantId]);
    const respond = useProjectShares((s) => s.respond);
    const respondTerminal = useTerminalShares((s) => s.respond);
    const [acceptBusy, setAcceptBusy] = useState(false);
    const [acceptError, setAcceptError] = useState<string | null>(null);
    const [page, setPage] = useState<SharedProjectPage | null>(null);
    const [state, setState] = useState<'loading' | 'ready' | 'missing' | 'old'>('loading');
    const [tab, setTab] = useState<'overview' | 'context'>('overview');

    const load = useCallback(async () => {
        try { setPage(await getSharedProject(grantId)); setState('ready'); }
        catch (e) {
            const code = e instanceof SessionShareApiError ? e.code : '';
            setState(code === 'http_404' ? 'old' : 'missing');
        }
    }, [grantId]);
    useEffect(() => { void load(); }, [load, share?.status]);
    useEffect(() => onProjectShareChanged((id) => { if (id === grantId) void load(); }), [grantId, load]);
    // B-899: a direct terminal grant shared / accepted / re-roled / revoked changes where a terminal row leads.
    // Revoking the last one empties the list, which must reload too (only the first render is skipped).
    const directKey = useIncomingTerminalShares().map((g) => `${g.id}:${g.status}:${g.role}:${g.expiresAt}`).sort().join('|');
    const seenDirectKey = useRef<string | null>(null);
    useEffect(() => {
        const first = seenDirectKey.current === null;
        seenDirectKey.current = directKey;
        if (!first) void load();
    }, [directKey]); // eslint-disable-line react-hooks/exhaustive-deps

    if (ended) return <Empty text={t('share.project.ended')} onHome={() => navigate('/')} />;
    if (share?.status === 'pending') {
        return (
            <Empty text={t('share.project.invite', { owner: share.owner.displayName, name: share.name })}>
                <Button type="button" variant="primary" size="md" onClick={() => void respond(share.id, true)}>{t('share.invites.accept')}</Button>
            </Empty>
        );
    }
    if (state === 'old') return <Empty text={t('share.project.serverTooOld')} onHome={() => navigate('/')} />;
    if (state === 'missing') return <Empty text={t('share.project.notFound')} onHome={() => navigate('/')} />;
    if (!page) return <Empty text={t('common.loading')} />;

    const owner = share?.owner.displayName ?? '';
    const grouped = groupSharedProjectSessions(page);
    // B-900: an owner's "operate every terminal here" makes one pending grant per terminal — accept them in one go.
    const pendingDirect = pendingDirectGrantIds(page.terminals, Date.now());
    const acceptAll = async () => {
        if (acceptBusy) return;
        setAcceptBusy(true); setAcceptError(null);
        const failed: string[] = [];
        for (const id of pendingDirect) {
            try { await respondTerminal(id, true); } catch (e) { failed.push(e instanceof SessionShareApiError ? e.code : 'unknown'); }
        }
        if (failed.length) setAcceptError(t('share.dialog.errors.generic', { error: failed.join(', ') }));
        setAcceptBusy(false);
        void load();
    };
    const leave = async () => {
        const ok = await Modal.confirm(t('share.project.leaveConfirm', { owner }), undefined, { confirmText: t('share.project.leave'), destructive: true });
        if (!ok) return;
        await respond(grantId, false);
        navigate('/');
    };
    return (
        <main className="pj-screen" data-testid="shared-project">
            <header className="pj-head">
                <div className="pj-head-text">
                    <div className="vh-back-row"><BackButton narrow /></div>
                    <h1><FolderKanban size={22} aria-hidden />{page.project.name}</h1>
                    <p className="pj-goal">{share?.role === 'driver' ? t('share.project.readOnlyDriver', { owner }) : t('share.project.readOnly', { owner })}</p>
                    {page.project.goal && <p className="pj-goal">{page.project.goal}</p>}
                </div>
                <Button type="button" variant="ghost" size="sm" onClick={() => void leave()}>{t('share.project.leave')}</Button>
            </header>
            <div className="vh-segmented pj-tabs" role="tablist">
                <button type="button" role="tab" aria-selected={tab === 'overview'} onClick={() => setTab('overview')}>{t('share.project.sessions')}</button>
                <button type="button" role="tab" aria-selected={tab === 'context'} onClick={() => setTab('context')}>{t('share.project.instructions')}</button>
            </div>
            {tab === 'overview' ? (
                <div className="pj-overview">
                    {grouped.teams.map((team) => (
                        <section key={team.id} className="pj-section" data-testid="shared-project-team">
                            <h2><UsersRound size={16} aria-hidden />{team.name} <span className="pj-count">{team.members.length}</span></h2>
                            {team.members.map((m) => (
                                <SharedSessionLink key={m.sessionId} sessionId={m.sessionId} label={m.name} assistant={m.assistant ?? null} role={m.lead ? t('share.project.teamLead') : null} />
                            ))}
                        </section>
                    ))}
                    {(grouped.teams.length === 0 || grouped.loose.length > 0) && (
                        <section className="pj-section">
                            <h2>{grouped.teams.length > 0 ? t('share.project.otherSessions') : t('share.project.sessions')} <span className="pj-count">{grouped.loose.length}</span></h2>
                            {grouped.loose.length === 0 ? <p className="pj-muted pj-empty">{t('share.project.noSessions')}</p>
                                : grouped.loose.map((id) => <SharedSessionLink key={id} sessionId={id} />)}
                        </section>
                    )}
                    <section className="pj-section">
                        <h2>{t('share.project.terminals')} <span className="pj-count">{page.terminals.length}</span></h2>
                        {pendingDirect.length > 0 && (
                            <div className="pj-accept-all" role="group" data-testid="project-accept-all">
                                <p className="pj-muted">{t('share.project.acceptAllBanner', { owner, count: pendingDirect.length })}</p>
                                <Button type="button" variant="primary" size="sm" loading={acceptBusy} onClick={() => void acceptAll()}>{t('share.project.acceptAll', { count: pendingDirect.length })}</Button>
                            </div>
                        )}
                        {acceptError && <p className="pj-accept-error" role="alert">{acceptError}</p>}
                        {page.terminals.length === 0 ? <p className="pj-muted pj-empty">{t('share.project.noTerminals')}</p>
                            : page.terminals.map((term) => {
                                const link = projectTerminalLink(term, Date.now());
                                return (
                                    <Link key={term.shareId} className="pj-row" data-terminal-via={link.via} to={`/shared/terminal/${encodeURIComponent(link.shareId)}?title=${encodeURIComponent(term.title ?? '')}${term.machineName ? `&machine=${encodeURIComponent(term.machineName)}` : ''}`}>
                                        <SquareTerminal size={14} aria-hidden />{term.title || t('share.terminal.untitled')}
                                        {term.cwd && <span className="pj-muted">· {term.cwd}</span>}
                                        <span className="pj-muted pj-row-role">{link.pending ? t('share.project.terminalPending') : link.role === 'operator' ? t('share.roleOperator') : t('share.roleViewer')}</span>
                                    </Link>
                                );
                            })}
                    </section>
                </div>
            ) : (
                <div className="pj-overview">
                    <section className="pj-section">
                        <h2>{t('share.project.instructions')}</h2>
                        {page.project.instructions?.trim() ? <div className="pj-instr-preview"><Markdown text={page.project.instructions} /></div> : <p className="pj-muted pj-empty">{t('share.project.noInstructions')}</p>}
                    </section>
                    <section className="pj-section">
                        <h2>{t('share.project.log')} <span className="pj-count">{page.log.length}</span></h2>
                        {page.log.length === 0 ? <p className="pj-muted pj-empty">{t('share.project.noLog')}</p>
                            : page.log.filter((e) => !e.supersededBy).map((e) => (
                                <div key={e.id} className="pj-log-entry">
                                    <strong>{e.title}</strong> <span className="pj-muted">· {e.kind}</span>
                                    {e.body && <p className="pj-hint">{e.body}</p>}
                                </div>
                            ))}
                    </section>
                </div>
            )}
        </main>
    );
}

/** A session row; a team member row leads with the member's name (and its session's title, muted). */
function SharedSessionLink({ sessionId, label, assistant, role }: { sessionId: string; label?: string; assistant?: string | null; role?: string | null }) {
    const { t } = useTranslation();
    const session = useSession(sessionId);
    const title = session ? getSessionName(session) : t('common.loading');
    const name = label?.trim();
    return (
        <Link className="pj-row" to={`/session/${encodeURIComponent(sessionId)}`}>
            {assistant !== undefined && <AgentGlyph kind={agentKindOf(assistant)} />}
            {name ? <><span className="pj-row-name">{name}</span><span className="pj-muted pj-row-sub">{title}</span></> : title}
            {role && role.toLowerCase() !== name?.toLowerCase() && <span className="pj-muted pj-row-role">{role}</span>}
        </Link>
    );
}

function Empty({ text, onHome, children }: { text: string; onHome?: () => void; children?: React.ReactNode }) {
    const { t } = useTranslation();
    return (
        <main className="pj-screen">
            <BackButton />
            <p className="pj-muted" role="status">{text}</p>
            {children}
            {onHome && <Button type="button" variant="secondary" size="md" onClick={onHome}>{t('share.terminal.backHome')}</Button>}
        </main>
    );
}
