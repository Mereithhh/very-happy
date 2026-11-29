/** B-987: copy for the system-prompt cards — zh / en (the mainAgentToolCopy pattern). */
import type { MainAgentAutomationKind } from '@slopus/happy-wire';
import type { WakeEventKind } from './systemPrompt';

export interface SystemPromptCopy {
    wake: (n: number) => string;
    automation: (name: string) => string;
    builtin: Record<MainAgentAutomationKind, string>;
    report: string;
    reportBody: (state: 'completed' | 'waiting') => string;
    board: (choice: string) => string;
    boardCard: string;
    other: string;
    event: Record<Exclude<WakeEventKind, 'unknown'>, string>;
    external: string;
    externalTitle: string;
    openSession: string;
    more: (n: number) => string;
    run: (id: string) => string;
    showRaw: string;
    hideRaw: string;
    copyRaw: string;
    noopFold: (n: number) => string;
    noopRun: (n: number) => string;
}

const zh: SystemPromptCopy = {
    wake: (n) => `主动唤醒 · ${n} 件事`,
    automation: (name) => `自动化「${name}」`,
    builtin: { brief: '早报', stuck: '卡住的会话', wrapup: '收尾清单' },
    report: '系统通报',
    reportBody: (s) => (s === 'completed' ? '已完成' : '在等输入'),
    board: (choice) => `你在汇报板选了：${choice}`,
    boardCard: '卡片',
    other: '自动化消息',
    event: {
        team_submitted: '团队任务等验收',
        session_error: '会话异常结束',
        request_human_stale: '会话等人很久了',
        automation_failed: '自动化运行失败',
        followup_done: '派的活完成了',
        followup_stuck: '派的活卡住了',
        followup_blocked: '派的活在等输入',
    },
    external: '来自外部',
    externalTitle: '这段文字是从卡片、会话或日志里原样摘的，不是系统写的',
    openSession: '打开会话',
    more: (n) => `另有 ${n} 件`,
    run: (id) => `运行 ${id}`,
    showRaw: '查看发给 agent 的原文',
    hideRaw: '收起原文',
    copyRaw: '复制全文',
    noopFold: (n) => `主动唤醒：${n} 件事 · 已看过，无需处理`,
    noopRun: (n) => `${n} 次主动唤醒，均无需处理`,
};

const en: SystemPromptCopy = {
    wake: (n) => `Wake-up · ${n} ${n === 1 ? 'event' : 'events'}`,
    automation: (name) => `Automation “${name}”`,
    builtin: { brief: 'Morning brief', stuck: 'Stuck sessions', wrapup: 'Wrap-up checklist' },
    report: 'System notice',
    reportBody: (s) => (s === 'completed' ? 'finished' : 'is waiting for input'),
    board: (choice) => `You chose on the Briefing board: ${choice}`,
    boardCard: 'Card',
    other: 'Automation message',
    event: {
        team_submitted: 'Team task awaits review',
        session_error: 'Session ended abnormally',
        request_human_stale: 'Session waiting for a person',
        automation_failed: 'Automation run failed',
        followup_done: 'Dispatched work finished',
        followup_stuck: 'Dispatched work is stuck',
        followup_blocked: 'Dispatched work needs input',
    },
    external: 'External',
    externalTitle: 'Copied verbatim from a card, session or log — not written by the system',
    openSession: 'Open session',
    more: (n) => `${n} more`,
    run: (id) => `Run ${id}`,
    showRaw: 'Show the text sent to the agent',
    hideRaw: 'Hide the text',
    copyRaw: 'Copy full text',
    noopFold: (n) => `Wake-up: ${n} ${n === 1 ? 'event' : 'events'} · Seen, nothing to do`,
    noopRun: (n) => `${n} wake-ups, nothing to do`,
};

export function systemPromptCopy(lang: string): SystemPromptCopy {
    return lang.startsWith('zh') ? zh : en;
}
