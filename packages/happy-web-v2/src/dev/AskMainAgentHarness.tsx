/**
 * DEV-only harness for B-990 「交给主 agent」: route `/dev/ask-main-agent`
 * shows all six entries on their own surface styles (汇报板卡片 — the real
 * BoardCard; 失败的自动化 run; Issue 详情头部; 团队页头部; 通知落地条 — the
 * real bar; 文件预览头部) and, on the right (below on a phone), what the main
 * agent composer receives — never sent. `?state=enable` shows the real panel's
 * enable gate holding the hand-over; `?theme=dark|light` forces a theme.
 * Local example data only — nothing is sent or read.
 */
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { AttentionItem } from '@slopus/happy-wire';
import { useMainAgentStore } from '@/assistant/mainAgentStore';
import { FileAskMainAgent, IssueAskMainAgent, RunAskMainAgent, TeamAskMainAgent } from '@/assistant/askMainAgentEntries';
import { BoardCard } from '@/screens/session/board/BoardCard';
import { boardCopy } from '@/screens/session/board/boardCopy';
import { MainAgentPanel } from '@/screens/mainAgent/MainAgentPanel';
import type { MainAgentState } from '@/assistant/mainAgent';
import { NotificationLandingBar } from '@/app/NotificationLandingBar';
import { noteNotificationLanding } from '@/app/notificationLanding';
import { storage } from '@/sync/storage';
import type { Machine } from '@/sync/storageTypes';
import '@/screens/session/board/board.css';
import '@/screens/automations/automations.css';
import '@/screens/issues/issues.css';
import '@/screens/teams/teams.css';
import '@/screens/files/fsbrowser.css';
import '@/screens/mainAgent/mainAgent.css';

const ZH = typeof navigator === 'undefined' || navigator.language.toLowerCase().startsWith('zh');
const L = (zh: string, en: string) => (ZH ? zh : en);
const now = Date.now();

const card: AttentionItem = {
    id: 'dev-item-1', sessionId: 'dev-session-1', teamId: 'dev-team-1', projectId: null, source: 'lead', kind: 'decision', key: null,
    title: L('登录页改版今天要不要合', 'Merge the login page redesign today?'), bodyMd: L('CI 已绿，等你拍板。', 'CI is green; your call.'),
    options: [{ id: 'a', label: L('今天合', 'Merge today') }, { id: 'b', label: L('明天再说', 'Tomorrow') }],
    links: null, anchor: null, firstReply: null, replyToId: null, inferred: false, needsOwner: true, state: 'open',
    ownerChoice: null, ownerNote: null, resolvedBy: null, resolveNote: null, repostCount: 0, createdAt: now - 20 * 60_000, updatedAt: now, resolvedAt: null, pushedAt: null, version: 1,
};
const run = { id: 'dev-run-7', status: 'failed' as const, automationName: 'nightly-report', sessionId: 'dev-session-2', error: 'API Error 429\nrate limited after retries', attentionReason: 'turn_failed' };
const issue = { id: 'dev-issue-1', key: 'DEMO-12', title: L('导出报表支持 CSV', 'Export reports as CSV') };
const team = { id: 'dev-team-1', name: L('示例团队', 'Example team') };
const noop = { onToggle: () => {}, onChoose: () => {}, onResolve: () => {}, onLocate: () => {}, onFollowUp: () => {} };
const devMachine = (id: string, name: string) => ({ id, metadata: { displayName: name, host: name, platform: 'linux' }, active: true, activeAt: now } as unknown as Machine);

function Section({ title, children }: { title: string; children: React.ReactNode }) {
    return (
        <section style={{ background: 'var(--bg-1)', padding: 'var(--sp-3)', display: 'flex', flexDirection: 'column', gap: 'var(--sp-2)', minWidth: 0 }}>
            <h2 style={{ margin: 0, fontSize: 'var(--fs-11)', fontWeight: 500, color: 'var(--text-faint)' }}>{title}</h2>
            {children}
        </section>
    );
}

export function AskMainAgentHarness() {
    const [params] = useSearchParams();
    const theme = params.get('theme');
    const enableState = params.get('state') === 'enable';
    const draft = useMainAgentStore((s) => s.pendingDraft);
    const [last, setLast] = useState<string>('');
    useEffect(() => {
        const el = document.documentElement;
        const previous = el.getAttribute('data-theme');
        if (theme === 'dark' || theme === 'light') el.setAttribute('data-theme', theme);
        return () => { if (previous) el.setAttribute('data-theme', previous); else el.removeAttribute('data-theme'); };
    }, [theme]);
    useEffect(() => {
        // two example machines; the main agent runs on the first (the file entry's second button is on the other one)
        storage.setState((s) => ({ ...s, machines: { ...s.machines, 'dev-m1': devMachine('dev-m1', 'devbox'), 'dev-m2': devMachine('dev-m2', 'laptop') } }));
        useMainAgentStore.setState({ pointer: { machineId: 'dev-m1', sessionId: null, generation: 1, updatedAt: now } as never, pendingDraft: null });
        // the harness route stands in for the page a tap opened (the real refs come from /session/:id etc.)
        noteNotificationLanding(window.location.pathname, { title: L('等你批准：发一封邮件', 'Waiting for approval: send an email') });
    }, []);
    // the harness has no main agent host: show what the composer would get (the real panel takes it when it runs)
    useEffect(() => {
        if (draft && !enableState) { setLast(draft.text); useMainAgentStore.setState({ pendingDraft: null }); }
    }, [draft, enableState]);

    const enable = { kind: 'enable', candidates: [devMachine('dev-m1', 'devbox')], recommended: null } as unknown as MainAgentState;
    return (
        <div style={{ height: '100dvh', overflowY: 'auto', background: 'var(--bg-0)', color: 'var(--text)' }}>
            <NotificationLandingBar />
            <div data-testid="ask-main-agent-harness" className="dev-ask-grid">
                <style>{`
                    .dev-ask-grid { display: grid; grid-template-columns: minmax(0, 1fr) 380px; gap: var(--sp-4); padding: calc(var(--land-bar-h) + var(--sp-4)) var(--sp-4) var(--sp-4); align-items: start; }
                    .dev-ask-col { display: flex; flex-direction: column; gap: var(--sp-3); min-width: 0; }
                    @media (max-width: 760px) { .dev-ask-grid { grid-template-columns: minmax(0, 1fr); padding-left: 16px; padding-right: 16px; } }
                `}</style>
                <div className="dev-ask-col">
                    <p style={{ margin: 0, color: 'var(--text-faint)', fontSize: 'var(--fs-12)' }}>{L('本地示例 · B-990「交给主 agent」6 个入口（数据均为示例，不发送请求）', 'Local example · B-990 “hand to main agent”, six entries (example data, nothing is sent)')}</p>
                    <Section title={L('① 汇报板卡片', '① Board card')}>
                        <BoardCard item={card} all={[card]} copy={boardCopy(ZH)} expanded selected={false} unread={false} actions={noop} />
                    </Section>
                    <Section title={L('② 自动化运行列表：失败的那一行', '② Automation runs: the failed row')}>
                        <ul className="au-runs" style={{ margin: 0 }}>
                            <li className="au-run au-run--attn">
                                <div className="au-run-head"><span className="mono">failed</span><span className="mono au-run-source">schedule</span><span className="au-run-spacer" /></div>
                                <div className="au-run-attn">
                                    <span className="au-attn-reason">{L('运行失败', 'Run failed')} · API Error 429</span>
                                    <div className="au-run-attn-actions"><button type="button" className="au-btn">{L('知道了', 'Got it')}</button><RunAskMainAgent run={run} /></div>
                                </div>
                            </li>
                        </ul>
                    </Section>
                    <Section title={L('③ Issue 详情头部', '③ Issue detail header')}>
                        <div className="is-detail"><header className="is-head">
                            <div className="vh-back-row"><span className="is-key mono">{issue.key}</span><span className="is-muted">{L('待办', 'Todo')}</span></div>
                            <span className="is-head-actions"><IssueAskMainAgent issue={issue} /><button type="button" className="is-icon-btn" aria-label="⋯">⋯</button></span>
                        </header></div>
                    </Section>
                    <Section title={L('④ 团队页头部', '④ Team page header')}>
                        <div className="teams-screen" style={{ padding: 0, minHeight: 0 }}><header className="teams-heading">
                            <div><h1 className="vh-back-row"><span className="teams-heading-name">{team.name}</span></h1><p>{L('在线', 'Online')} · devbox</p></div>
                            <div className="teams-heading-actions"><a href="#guide">{L('使用说明', 'Guide')}</a><TeamAskMainAgent team={team} leadSessionId="dev-lead-1" /></div>
                        </header></div>
                    </Section>
                    <Section title={L('⑤ 从通知点进来：页面顶部那条（见最上方）', '⑤ From a notification: the bar at the very top')}>
                        <span style={{ fontSize: 'var(--fs-12)', color: 'var(--text-dim)' }}>{L('真组件 NotificationLandingBar，点了或离开页面就收起。', 'The real NotificationLandingBar; it goes away once used or when you leave the page.')}</span>
                    </Section>
                    <Section title={L('⑥ 文件预览头部（同一台机器 / 另一台机器）', '⑥ File preview header (same machine / another machine)')}>
                        {[['dev-m1', '/repo/docs/README.md'], ['dev-m2', '/home/demo/notes/plan.md']].map(([m, p]) => (
                            <div key={m} className="fsb-viewer-head" style={{ position: 'static' }}>
                                <span className="fsb-viewer-path" title={p}>{p}</span>
                                <div className="fsb-viewer-actions"><FileAskMainAgent machineId={m} path={p} /></div>
                            </div>
                        ))}
                    </Section>
                </div>
                <div className="dev-ask-col" style={{ position: 'sticky', top: 'var(--sp-4)' }}>
                    {enableState ? (
                        <div style={{ height: 520, display: 'flex' }}><MainAgentPanel state={enable} variant="dock" onClose={() => {}} /></div>
                    ) : (
                        <Section title={L('主 agent 输入框收到的内容（不会自动发送）', 'What the main agent composer gets (not sent)')}>
                            <textarea className="ma-input" data-testid="ask-main-agent-preview" readOnly rows={12} value={last}
                                placeholder={L('点左边任一入口', 'Click any entry on the left')}
                                style={{ width: '100%', minHeight: 220, resize: 'vertical', font: 'inherit', fontSize: 'var(--fs-13)', background: 'var(--bg-0)', color: 'var(--text)', border: '1px solid var(--line)', borderRadius: 'var(--r-btn)', padding: 'var(--sp-2)' }} />
                        </Section>
                    )}
                </div>
            </div>
        </div>
    );
}
