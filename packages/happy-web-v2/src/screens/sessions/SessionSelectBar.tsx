/**
 * B-992: the bar under the session list while 多选 is on — how many are picked, 「让主 agent 总结」,
 * 「交给主 agent 收尾」 and 取消 (Esc too). See sessionSelect.ts.
 */
import { useEffect } from 'react';
import { ListChecks, Sparkles, X } from 'lucide-react';
import { Button } from '@/ui';
import { useTranslation } from '@/i18n/useTranslation';
import { openMainAgent } from '@/assistant/mainAgentStore';
import { SESSION_SELECT_MAX, summarizePrompt, useSessionSelect, wrapupPrompt } from './sessionSelect';

export function SessionSelectBar() {
    const { lang } = useTranslation();
    const zh = lang.startsWith('zh');
    const active = useSessionSelect((s) => s.active);
    const picked = useSessionSelect((s) => s.picked);
    const stop = useSessionSelect((s) => s.stop);
    useEffect(() => {
        if (!active) return;
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) stop(); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [active, stop]);
    if (!active) return null;
    const none = picked.length === 0;
    const hand = (prompt: string) => { openMainAgent({ text: prompt, send: false }); stop(); };
    return (
        <div className="sb-select-bar" role="toolbar" aria-label={zh ? '多选会话' : 'Selected sessions'}>
            <div className="sb-select-bar-head">
                <span className="sb-select-bar-count" aria-live="polite">
                    {none ? (zh ? '点会话来勾选' : 'Tap sessions to pick them')
                        : zh ? `已选 ${picked.length} 个${picked.length >= SESSION_SELECT_MAX ? `（最多 ${SESSION_SELECT_MAX}）` : ''}`
                        : `${picked.length} selected${picked.length >= SESSION_SELECT_MAX ? ` (max ${SESSION_SELECT_MAX})` : ''}`}
                </span>
                <button type="button" className="sb-select-bar-cancel" onClick={stop} aria-label={zh ? '取消多选' : 'Cancel selection'}>
                    <X size={16} aria-hidden /><span>{zh ? '取消' : 'Cancel'}</span>
                </button>
            </div>
            <div className="sb-select-bar-actions">
                <Button size="sm" variant="secondary" leftIcon={<Sparkles size={14} />} disabled={none} data-action="summarize"
                    onClick={() => hand(summarizePrompt(picked, zh))}>
                    {zh ? '让主 agent 总结' : 'Ask main agent to summarize'}
                </Button>
                <Button size="sm" variant="secondary" leftIcon={<ListChecks size={14} />} disabled={none} data-action="wrapup"
                    onClick={() => hand(wrapupPrompt(picked, zh))}>
                    {zh ? '交给主 agent 收尾' : 'Hand wrap-up to main agent'}
                </Button>
            </div>
        </div>
    );
}
