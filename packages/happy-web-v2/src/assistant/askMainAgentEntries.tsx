/**
 * B-990 — the six 「交给主 agent」 entries, one small component each, so every
 * surface mounts a single line and each entry's prefill is tested as rendered
 * (askMainAgentEntries.test.tsx).
 */
import type { AttentionItem, AutomationRun, IssueView, TeamState } from '@slopus/happy-wire';
import { useMachine } from '@/sync/storage';
import { machineLabel } from '@/utils/machineUtils';
import { AskMainAgentButton } from './AskMainAgentButton';
import { askForBoardItem, askForFailedRun, askForFile, askForIssue, askForNotification, askForTeam } from './askMainAgent';
import { useMainAgentStore } from './mainAgentStore';

/** 汇报板卡片 →「交给主 agent 处理」 (`title` = what the card shows, e.g. a wrap-up headline) */
export function BoardItemAskMainAgent({ item, title }: { item: Pick<AttentionItem, 'id' | 'sessionId' | 'kind' | 'title'>; title?: string }) {
    return <AskMainAgentButton entry="board" build={(lang) => askForBoardItem({ ...item, title: title ?? item.title }, lang)} />;
}

/** 自动化运行列表里失败的那一行 →「让主 agent 查」 (only failed runs) */
export function RunAskMainAgent({ run, className = 'au-btn' }: { run: Pick<AutomationRun, 'id' | 'status' | 'automationName' | 'sessionId' | 'error' | 'attentionReason'>; className?: string }) {
    if (run.status !== 'failed') return null;
    return <AskMainAgentButton entry="run" className={className} build={(lang) => askForFailedRun(run, lang)} />;
}

/** Issue 详情 →「交给主 agent 安排」 */
export function IssueAskMainAgent({ issue, className = 'is-ghost' }: { issue: Pick<IssueView, 'id' | 'key' | 'title'>; className?: string }) {
    return <AskMainAgentButton entry="issue" className={className} build={(lang) => askForIssue(issue, lang)} />;
}

/** 团队页头部 →「问主 agent 这个团队怎么样」 */
export function TeamAskMainAgent({ team, leadSessionId, className = 'teams-ask-main-agent' }: { team: Pick<TeamState, 'id' | 'name'>; leadSessionId: string | null; className?: string }) {
    return <AskMainAgentButton entry="team" className={className} iconSize={16} build={(lang) => askForTeam({ id: team.id, name: team.name, leadSessionId }, lang)} />;
}

/** 通知落地页顶部 →「问主 agent 这是怎么回事」 */
export function NotificationAskMainAgent({ landing, onAsked, className = 'land-bar-ask' }: { landing: { path: string; title?: string | null; detail?: string | null }; onAsked?: () => void; className?: string }) {
    return <AskMainAgentButton entry="notification" className={className} build={(lang) => askForNotification(landing, lang)} onAsked={onAsked} />;
}

/** 文件预览 →「交给主 agent」: path + machine; a file on another machine than the main agent's says so in the prompt. */
export function FileAskMainAgent({ machineId, path, sessionId, className = 'fsb-iconbtn' }: { machineId: string; path: string; sessionId?: string; className?: string }) {
    const machine = useMachine(machineId);
    const mainMachineId = useMainAgentStore((s) => s.pointer?.machineId ?? null);
    const machineName = machine ? machineLabel(machine) : machineId.slice(0, 8);
    return <AskMainAgentButton entry="file" iconOnly iconSize={14} className={className}
        build={(lang) => askForFile({ path, machineId, machineName, sessionId: sessionId ?? null }, mainMachineId, lang)} />;
}
