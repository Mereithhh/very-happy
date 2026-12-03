/**
 * B-992: the bar under the session list while 多选 is on — how many are picked, 「让主 agent 总结」,
 * 「交给主 agent 收尾」 and 取消 (Esc too). See sessionSelect.ts.
 *
 * B-1027 (C-224): 「移到项目…」 for everything picked (the same dialog as a row's ⋯, all pre-checked),
 * 「全选」 and ⌘/Ctrl+A for every visible row. The main-agent actions keep their 20-session cap.
 */
import { useEffect, useRef, useState } from 'react';
import { FolderInput, ListChecks, Sparkles, X } from 'lucide-react';
import { Button } from '@/ui';
import { useTranslation } from '@/i18n/useTranslation';
import { askMainAgent } from '@/assistant/mainAgentStore';
import type { AskMainAgentRequest } from '@/assistant/askMainAgent';
import { isEditableTarget } from '@/app/closeGuard';
import { useProjects } from '@/sync/projects';
import { MoveToProjectModal } from '@/screens/projects/MoveToProjectModal';
import { SESSION_PICK_MAX, SESSION_SELECT_MAX, summarizeAsk, useSessionSelect, visiblePickOrder, wrapupAsk } from './sessionSelect';

export function SessionSelectBar() {
    const { lang } = useTranslation();
    const zh = lang.startsWith('zh');
    const active = useSessionSelect((s) => s.active);
    const picked = useSessionSelect((s) => s.picked);
    const stop = useSessionSelect((s) => s.stop);
    const projectsReady = useProjects().status === 'ready';
    const [moving, setMoving] = useState(false);
    const barRef = useRef<HTMLDivElement>(null);
    // The list this bar belongs to (falls back to the document in isolated renders).
    const listRoot = (): ParentNode => barRef.current?.parentElement?.querySelector('.sb-scroll') ?? document;
    const selectAll = () => useSessionSelect.getState().add(visiblePickOrder(listRoot()));
    useEffect(() => {
        if (!active || moving) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.defaultPrevented) return;
            if (e.key === 'Escape') { stop(); return; }
            if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && (e.key === 'a' || e.key === 'A') && !isEditableTarget(e.target)) {
                e.preventDefault();
                selectAll();
            }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [active, moving, stop]);
    if (!active) return null;
    const none = picked.length === 0;
    // The main agent reads each session in one turn: past SESSION_SELECT_MAX those two actions wait.
    const tooManyForAgent = picked.length > SESSION_SELECT_MAX;
    // B-990: the shared hand-over — prefilled, not sent; the picked sessions go along as `session:<id>` refs
    const hand = (req: AskMainAgentRequest) => { askMainAgent(req, lang); stop(); };
    const countLabel = none ? (zh ? '点会话来勾选，Shift 连选' : 'Tap sessions to pick them; Shift picks a run')
        : zh ? `已选 ${picked.length} 个${picked.length >= SESSION_PICK_MAX ? `（最多 ${SESSION_PICK_MAX}）` : ''}`
        : `${picked.length} selected${picked.length >= SESSION_PICK_MAX ? ` (max ${SESSION_PICK_MAX})` : ''}`;
    const agentTitle = tooManyForAgent
        ? (zh ? `主 agent 一次最多处理 ${SESSION_SELECT_MAX} 个会话` : `The main agent takes at most ${SESSION_SELECT_MAX} sessions at a time`)
        : undefined;
    return (
        <div ref={barRef} className="sb-select-bar" role="toolbar" aria-label={zh ? '多选会话' : 'Selected sessions'}>
            <div className="sb-select-bar-head">
                <span className="sb-select-bar-count" aria-live="polite">{countLabel}</span>
                <span className="sb-select-bar-tools">
                    <button type="button" className="sb-select-bar-cancel sb-select-bar-all" data-action="select-all" onClick={selectAll}
                        title={zh ? '全选列表里可见的会话（⌘/Ctrl+A）' : 'Pick every visible session (⌘/Ctrl+A)'}>
                        <span>{zh ? '全选' : 'All'}</span>
                    </button>
                    <button type="button" className="sb-select-bar-cancel" data-action="cancel" onClick={stop} aria-label={zh ? '取消多选' : 'Cancel selection'}>
                        <X size={16} aria-hidden /><span>{zh ? '取消' : 'Cancel'}</span>
                    </button>
                </span>
            </div>
            <div className="sb-select-bar-actions">
                {projectsReady && (
                    <Button size="sm" variant="secondary" leftIcon={<FolderInput size={14} />} disabled={none} data-action="move-project"
                        onClick={() => setMoving(true)}>
                        {zh ? '移到项目…' : 'Move to project…'}
                    </Button>
                )}
                <Button size="sm" variant="secondary" leftIcon={<Sparkles size={14} />} disabled={none || tooManyForAgent} title={agentTitle} data-action="summarize"
                    onClick={() => hand(summarizeAsk(picked, zh))}>
                    {zh ? '让主 agent 总结' : 'Ask main agent to summarize'}
                </Button>
                <Button size="sm" variant="secondary" leftIcon={<ListChecks size={14} />} disabled={none || tooManyForAgent} title={agentTitle} data-action="wrapup"
                    onClick={() => hand(wrapupAsk(picked, zh))}>
                    {zh ? '交给主 agent 收尾' : 'Hand wrap-up to main agent'}
                </Button>
            </div>
            {tooManyForAgent && <span className="sb-select-bar-count">{agentTitle}</span>}
            {moving && picked.length > 0 && (
                <MoveToProjectModal
                    initialSessionId={picked[0].id}
                    candidates={picked.map((p) => ({ sessionId: p.id, title: p.title || p.id.slice(0, 8) }))}
                    initialSelected={picked.map((p) => p.id)}
                    onMoved={stop}
                    onClose={() => setMoving(false)}
                />
            )}
        </div>
    );
}
