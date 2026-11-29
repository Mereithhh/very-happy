/**
 * DEV-only harness for B-987 system-prompt cards: route `/dev/system-prompts` shows every card kind and the
 * folded no-op wake-up row, in a main agent column (`.ma-log`) of `?w=` px (default 400). `?theme=dark|light`
 * forces a theme. Local example data only — nothing is sent or read.
 */
import { useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import { parseSystemPrompt } from '@/screens/session/systemPrompt';
import { NoopWakeFold, SystemPromptCard } from '@/screens/session/SystemPromptCard';
import { AUTOMATION_BUILTIN, AUTOMATION_OWN, BOARD_CHOICE, NOOP_REPLY, OTHER_AUTOMATION, REPORT_DONE, WAKE_HOSTILE, WAKE_ONE, WAKE_TWO } from '@/screens/session/systemPromptFixtures';
import '@/screens/mainAgent/mainAgent.css';

const NOW = Date.now();
const FIXTURES = [
    { id: 'wake-2', title: '主动唤醒 · 2 件 + 另有 1 件', text: WAKE_TWO, localId: 'automation-wake-report-h1', sentFrom: 'automation' },
    { id: 'wake-hostile', title: '主动唤醒 · 外部文字带 [ ] ** 且超长', text: WAKE_HOSTILE, localId: 'automation-wake-follow-h2', sentFrom: 'automation' },
    { id: 'automation-builtin', title: '默认自动化（早报）', text: AUTOMATION_BUILTIN, localId: 'automation-run-h3', sentFrom: 'automation' },
    { id: 'automation-own', title: '自建自动化（露出前 3 行）', text: AUTOMATION_OWN, localId: 'automation-run-h4', sentFrom: 'automation' },
    { id: 'report', title: '系统通报', text: REPORT_DONE, localId: 'h5', sentFrom: 'cli' },
    { id: 'board', title: '汇报板选择回传', text: BOARD_CHOICE, localId: 'board-card-example-2-h6', sentFrom: 'web' },
    { id: 'other', title: '其他 sentFrom=automation', text: OTHER_AUTOMATION, localId: 'automation-followup-h7', sentFrom: 'automation' },
] as const;

export function SystemPromptsHarness() {
    const [params] = useSearchParams();
    const theme = params.get('theme');
    const width = Number(params.get('w')) || 400;
    useEffect(() => {
        const el = document.documentElement;
        const previous = el.getAttribute('data-theme');
        if (theme === 'dark' || theme === 'light') el.setAttribute('data-theme', theme);
        return () => { if (previous) el.setAttribute('data-theme', previous); else el.removeAttribute('data-theme'); };
    }, [theme]);
    const noop = parseSystemPrompt({ text: WAKE_ONE, localId: 'automation-wake-report-h0', sentFrom: 'automation' });
    return (
        <div style={{ height: '100dvh', overflowY: 'auto', background: 'var(--bg-0)', color: 'var(--text)' }}>
            <div data-testid="system-prompts" style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--sp-4)', padding: 'var(--sp-4)', alignItems: 'flex-start' }}>
                <p style={{ flexBasis: '100%', margin: 0, color: 'var(--text-faint)', fontSize: 'var(--fs-12)' }}>本地示例 · B-987 系统消息卡片（数据均为示例，不发送请求）</p>
                {noop && (
                    <section data-fixture="noop-fold" style={{ width, maxWidth: '100%', background: 'var(--bg-1)', padding: 'var(--sp-2)' }}>
                        <h2 style={{ margin: '0 0 var(--sp-1)', fontSize: 'var(--fs-11)', fontWeight: 500, color: 'var(--text-faint)' }}>无事可做的唤醒（单次 / 连续合并）</h2>
                        <div className="ma-log" style={{ padding: 0 }}>
                            <NoopWakeFold wakes={[{ id: 'n0', count: 1, createdAt: NOW - 3_600_000, body: <><div className="ma-system"><SystemPromptCard prompt={noop} createdAt={NOW - 3_600_000} /></div><div className="ma-msg" data-role="assistant">{NOOP_REPLY}</div></> }]} />
                            <p style={{ margin: 0, color: 'var(--text-faint)', fontSize: 'var(--fs-11)' }}>连续 3 次（合并计数）</p>
                            <NoopWakeFold wakes={[{ id: 'r3', count: 1, createdAt: NOW - 3_200_000, body: <><div className="ma-system"><SystemPromptCard prompt={noop} createdAt={NOW - 3_200_000} /></div><div className="ma-msg" data-role="assistant">{NOOP_REPLY}</div></> },{ id: 'r2', count: 1, createdAt: NOW - 2_200_000, body: <><div className="ma-system"><SystemPromptCard prompt={noop} createdAt={NOW - 2_200_000} /></div><div className="ma-msg" data-role="assistant">{NOOP_REPLY}</div></> },{ id: 'r1', count: 1, createdAt: NOW - 1_200_000, body: <><div className="ma-system"><SystemPromptCard prompt={noop} createdAt={NOW - 1_200_000} /></div><div className="ma-msg" data-role="assistant">{NOOP_REPLY}</div></> }]} />
                        </div>
                    </section>
                )}
                {FIXTURES.map((f) => {
                    const prompt = parseSystemPrompt(f);
                    return (
                        <section key={f.id} data-fixture={f.id} style={{ width, maxWidth: '100%', background: 'var(--bg-1)', padding: 'var(--sp-2)' }}>
                            <h2 style={{ margin: '0 0 var(--sp-1)', fontSize: 'var(--fs-11)', fontWeight: 500, color: 'var(--text-faint)' }}>{f.title}</h2>
                            <div className="ma-log" style={{ padding: 0 }}>
                                {prompt ? <div className="ma-system"><SystemPromptCard prompt={prompt} createdAt={NOW - 600_000} /></div> : <span data-unrecognized>bubble</span>}
                            </div>
                        </section>
                    );
                })}
            </div>
        </div>
    );
}
