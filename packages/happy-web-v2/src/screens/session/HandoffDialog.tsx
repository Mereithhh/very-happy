/**
 * B-915 / B-1042 「交接给…」:
 * Unified Handoff dialog supporting BOTH:
 *   1. Personal session handoff (`我的会话` — existing B-915 flow)
 *   2. Cross-session Team Bot Handoff (`团队 @Bot` — direct structured handoff via apiOrgs.createHandoff,
 *      with automatic Personal Global Context isolation notice and direct link to track approval).
 */
import { useEffect, useMemo, useState } from 'react';
import type { OrgAgentHandoffMode, OrgDiscoverableAgentView } from '@slopus/happy-wire';
import { Button, Checkbox, Segmented, SelectMenu, Spinner, toast } from '@/ui';
import { DialogHead } from '@/ui/DialogHead';
import { ProviderLogo } from '@/ui/ProviderLogo';
import { useTranslation } from '@/i18n/useTranslation';
import { storage, useAllSessions, useSession } from '@/sync/storage';
import { apiOrgs } from '@/sync/apiOrgs';
import { useWorkspaceStore } from '@/sync/workspaceStore';
import { getSessionName } from '@/utils/sessionUtils';
import { registerHandoffOpener, startHandoff, supportsWrapupCard } from '@/app/sessionWrapup';
import { handoffCandidates } from './handoffTargets';
import '@/screens/sessions/newsession.css';
import './handoff.css';
import { DialogBackdrop } from '@/ui/DialogBackdrop';

export function HandoffDialogHost() {
    const [sessionId, setSessionId] = useState<string | null>(null);
    useEffect(() => {
        registerHandoffOpener(setSessionId);
        return () => registerHandoffOpener(null);
    }, []);
    if (!sessionId) return null;
    return <HandoffDialog key={sessionId} sessionId={sessionId} onClose={() => setSessionId(null)} />;
}

export function HandoffDialog({ sessionId, onClose }: { sessionId: string; onClose: () => void }) {
    const { t, lang } = useTranslation();
    const zh = lang.toLowerCase().startsWith('zh');
    const source = useSession(sessionId);
    const sessions = useAllSessions();
    const machines = storage((s) => s.machines);
    const orgs = useWorkspaceStore((s) => s.orgs);

    const [kind, setKind] = useState<'session' | 'bot'>('session');
    const [query, setQuery] = useState('');
    const [target, setTarget] = useState<string | null>(null);
    const [note, setNote] = useState('');
    const [archiveAfter, setArchiveAfter] = useState(false);
    const [busy, setBusy] = useState(false);

    // Team Bot handoff state
    const [selectedOrgId, setSelectedOrgId] = useState<string>(() => orgs[0]?.id ?? '');
    const [bots, setBots] = useState<OrgDiscoverableAgentView[]>([]);
    const [loadingBots, setLoadingBots] = useState(false);
    const [selectedBotHandle, setSelectedBotHandle] = useState<string>('');
    const [botMode, setBotMode] = useState<OrgAgentHandoffMode>('ask');
    const [botIntent, setBotIntent] = useState<string>(() => (source ? `${zh ? '跟进会话：' : 'Follow up on: '}${getSessionName(source)}` : ''));
    const [botFacts, setBotFacts] = useState<string>('');

    useEffect(() => {
        if (!selectedOrgId && orgs[0]?.id) setSelectedOrgId(orgs[0].id);
    }, [orgs, selectedOrgId]);

    useEffect(() => {
        if (kind !== 'bot' || !selectedOrgId) return;
        let cancelled = false;
        setLoadingBots(true);
        setBots([]);
        apiOrgs.discoverAgents({ orgId: selectedOrgId })
            .then((res) => {
                if (cancelled) return;
                setBots(res.agents);
                setSelectedBotHandle(handle => res.agents.some(a => a.handle === handle) ? handle : res.agents[0]?.handle ?? '');
            })
            .catch(() => { if (!cancelled) setBots([]); })
            .finally(() => { if (!cancelled) setLoadingBots(false); });
        return () => { cancelled = true; };
    }, [kind, selectedOrgId]);

    const candidates = useMemo(() => handoffCandidates(sessions, machines, sessionId, query), [sessions, machines, sessionId, query]);
    const picked = target ? candidates.find((c) => c.id === target) ?? null : null;
    const canArchive = supportsWrapupCard(source);

    useEffect(() => { document.getElementById('handoff-search')?.focus(); }, []);
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [onClose]);

    const confirmSession = async () => {
        if (!picked || busy) return;
        setBusy(true);
        const outcome = await startHandoff(sessionId, {
            to: { id: picked.id, title: picked.title, machineId: picked.machineId },
            note,
            archiveAfter: canArchive && archiveAfter,
        });
        setBusy(false);
        if (outcome === 'sent' || outcome === 'already') onClose();
    };

    const confirmBot = async () => {
        if (!selectedOrgId || loadingBots || !visibleTarget || !botIntent.trim() || busy) return;
        setBusy(true);
        try {
            const res = await apiOrgs.createHandoff(selectedOrgId, {
                toHandle: selectedBotHandle,
                mode: botMode,
                intent: botIntent.trim(),
                verifiedFacts: botFacts.trim() || undefined,
                fromSessionId: sessionId,
            });
            const orgSlug = orgs.find((o) => o.id === selectedOrgId)?.slug;
            const statusText = res.handoff.status === 'pending_approval'
                ? (zh ? '已发出，等待 Bot 主人审批' : 'Sent, awaiting Bot owner approval')
                : (zh ? '已排队，等待 Bot 接单' : 'Queued for Bot pickup');
            toast.show(
                `@${selectedBotHandle} · ${statusText}`,
                'success',
                orgSlug ? {
                    button: {
                        label: zh ? '查看进度' : 'Track',
                        onClick: () => { window.location.assign(`/org/${encodeURIComponent(orgSlug)}?tab=handoffs`); },
                    },
                } : undefined,
            );
            onClose();
        } catch (err) {
            toast.error(err instanceof Error ? err.message : (zh ? '发起交接失败' : 'Failed to create handoff'));
        } finally {
            setBusy(false);
        }
    };

    const filteredBots = useMemo(() => {
        const q = query.trim().toLowerCase();
        if (!q) return bots;
        return bots.filter((b) =>
            b.handle.toLowerCase().includes(q)
            || b.displayName.toLowerCase().includes(q)
            || (b.description ?? '').toLowerCase().includes(q)
            || b.capabilities?.some(c => c.toLowerCase().includes(q))
            || (b.ownerDisplayName ?? '').toLowerCase().includes(q),
        );
    }, [bots, query]);
    const visibleTarget = filteredBots.find(b => b.handle === selectedBotHandle && b.orgId === selectedOrgId);

    return (
        <DialogBackdrop className="ns-backdrop vh-dialog-overlay" onClose={onClose}>
            <div className="ns-card vh-dialog hof-card" role="dialog" aria-modal="true" aria-labelledby="handoff-dialog-title" onClick={(e) => e.stopPropagation()}>
                <DialogHead title={t('wrapup.dialogTitle')} titleId="handoff-dialog-title" description={source ? getSessionName(source) : undefined} onClose={onClose} />

                {orgs.length > 0 && (
                    <div style={{ marginBottom: 8 }}>
                        <Segmented<'session' | 'bot'>
                            label={zh ? '交接目标类型' : 'Handoff target type'}
                            value={kind}
                            onChange={(v) => setKind(v)}
                            options={[
                                { value: 'session', label: zh ? '我的会话' : 'My Sessions' },
                                { value: 'bot', label: zh ? '团队 @Bot' : 'Team @Bot' },
                            ]}
                        />
                    </div>
                )}

                {kind === 'session' ? (
                    <>
                        <p className="hof-desc">{t('wrapup.dialogDescription')}</p>
                        <label className="ns-label" htmlFor="handoff-search">{t('wrapup.targetLabel')}</label>
                        <input
                            id="handoff-search"
                            className="ns-input hof-search"
                            type="search"
                            value={query}
                            placeholder={t('wrapup.searchPlaceholder')}
                            autoComplete="off"
                            onChange={(e) => setQuery(e.target.value)}
                            onKeyDown={(e) => { if (e.key === 'Enter' && !target && candidates.length > 0) setTarget(candidates[0].id); }}
                        />
                        <div className="hof-list" role="radiogroup" aria-label={t('wrapup.targetLabel')}>
                            {candidates.length === 0 && <div className="hof-empty">{t('wrapup.noTargets')}</div>}
                            {candidates.map((c) => (
                                <button
                                    key={c.id}
                                    type="button"
                                    role="radio"
                                    aria-checked={target === c.id}
                                    className={`hof-row${target === c.id ? ' is-picked' : ''}`}
                                    onClick={() => setTarget(c.id)}
                                >
                                    <span className={`hof-dot${c.online ? ' is-on' : ''}`} aria-hidden />
                                    <span className="hof-row-text">
                                        <span className="hof-row-title">{c.title}</span>
                                        <span className="hof-row-meta">
                                            {[c.machineName, c.online ? t('wrapup.online') : t('wrapup.offline')].filter(Boolean).join(' · ')}
                                        </span>
                                    </span>
                                </button>
                            ))}
                        </div>
                        <label className="ns-label" htmlFor="handoff-note">{t('wrapup.noteLabel')}</label>
                        <textarea
                            id="handoff-note"
                            className="ns-input hof-note"
                            rows={2}
                            value={note}
                            maxLength={2000}
                            placeholder={t('wrapup.notePlaceholder')}
                            onChange={(e) => setNote(e.target.value)}
                        />
                        <Checkbox className="hof-archive" checked={canArchive && archiveAfter} disabled={!canArchive} onCheckedChange={setArchiveAfter}>
                            {t('wrapup.archiveAfter')}
                        </Checkbox>
                        <p className="hof-hint">{canArchive ? t('wrapup.archiveAfterHint') : t('wrapup.archiveNeedsUpgrade')}</p>
                        <div className="ns-actions vh-dialog-foot">
                            <Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
                            <Button variant="primary" disabled={!picked || busy} aria-busy={busy || undefined} onClick={() => void confirmSession()}>{t('wrapup.confirm')}</Button>
                        </div>
                    </>
                ) : (
                    <>
                        <p className="hof-desc">
                            {zh
                                ? '向组织队友的 @Bot 发起结构化交接。你的个人全局上下文默认剥离，仅发送下方摘要与事实。'
                                : 'Send a structured handoff to a teammate @Bot. Personal Global Context is stripped by default.'}
                        </p>
                        {orgs.length > 1 && (
                            <SelectMenu
                                label={zh ? '所属组织' : 'Organization'}
                                value={selectedOrgId}
                                onChange={(v) => { setSelectedOrgId(v); setSelectedBotHandle(''); }}
                                options={orgs.map((o) => ({ value: o.id, label: o.name }))}
                            />
                        )}
                        <input
                            id="handoff-search"
                            className="ns-input hof-search"
                            type="search"
                            value={query}
                            placeholder={zh ? '搜索队友 @Bot 名称或主人…' : 'Filter teammate @bots…'}
                            autoComplete="off"
                            onChange={(e) => setQuery(e.target.value)}
                        />
                        <div className="hof-list" role="radiogroup" aria-label={zh ? '选择团队 Bot' : 'Select Team Bot'}>
                            {loadingBots ? (
                                <div className="hof-empty"><Spinner size={14} /></div>
                            ) : filteredBots.length === 0 ? (
                                <div className="hof-empty">{zh ? '当前组织暂无可调用的 @Bot' : 'No discoverable @bots in this org'}</div>
                            ) : filteredBots.map((b) => (
                                <button
                                    key={b.id}
                                    type="button"
                                    role="radio"
                                    aria-checked={selectedBotHandle === b.handle}
                                    className={`hof-row${selectedBotHandle === b.handle ? ' is-picked' : ''}`}
                                    onClick={() => setSelectedBotHandle(b.handle)}
                                >
                                    <span className={`hof-dot${b.online ? ' is-on' : ''}`} aria-hidden />
                                    <ProviderLogo harness={b.harness} size={14} tone="brand" />
                                    <span className="hof-row-text">
                                        <span className="hof-row-title">@{b.handle} · {b.displayName}</span>
                                        <span className="hof-row-meta">
                                            {[b.ownerDisplayName, ...(b.capabilities ?? []), b.online ? (zh ? '在线' : 'Online') : (zh ? '离线' : 'Offline'), b.requiresApprovalForMe ? (zh ? '需主人审批' : 'Needs approval') : (zh ? '直通' : 'Direct')].filter(Boolean).join(' · ')}
                                        </span>
                                    </span>
                                </button>
                            ))}
                        </div>
                        <SelectMenu<OrgAgentHandoffMode>
                            label={zh ? '交接模式' : 'Handoff mode'}
                            value={botMode}
                            onChange={(v) => setBotMode(v)}
                            options={[
                                { value: 'ask', label: zh ? '轻量查证 / 问答 (ask)' : 'Lightweight Ask (ask)' },
                                { value: 'delegate', label: zh ? '委派实现 (delegate)' : 'Delegate Implementation (delegate)' },
                            ]}
                        />
                        <label className="ns-label" htmlFor="handoff-bot-intent">{zh ? '交接目标与验收标准' : 'Intent & acceptance criteria'}</label>
                        <textarea
                            id="handoff-bot-intent"
                            className="ns-input hof-note"
                            rows={2}
                            value={botIntent}
                            maxLength={2000}
                            placeholder={zh ? '说明要对方 @Bot 完成什么、不要改动什么…' : 'Describe the goal and boundaries…'}
                            onChange={(e) => setBotIntent(e.target.value)}
                        />
                        <label className="ns-label" htmlFor="handoff-bot-facts">{zh ? '已核实事实 / 路径（可选）' : 'Verified facts / paths (optional)'}</label>
                        <textarea
                            id="handoff-bot-facts"
                            className="ns-input hof-note"
                            rows={2}
                            value={botFacts}
                            maxLength={2000}
                            placeholder={zh ? '贴关键结论或文件路径，避免粘贴大段噪声…' : 'Key facts or file paths…'}
                            onChange={(e) => setBotFacts(e.target.value)}
                        />
                        <div className="ns-actions vh-dialog-foot">
                            <Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
                            <Button
                                variant="primary"
                                disabled={loadingBots || !visibleTarget || !botIntent.trim() || busy}
                                aria-busy={busy || undefined}
                                onClick={() => void confirmBot()}
                            >
                                {zh ? '发送交接' : 'Send Handoff'}
                            </Button>
                        </div>
                    </>
                )}
            </div>
        </DialogBackdrop>
    );
}
