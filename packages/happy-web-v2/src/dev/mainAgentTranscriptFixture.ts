/** Reduced transcript from the same normalized message shapes the main agent receives. */
import type { AttentionItem } from '@slopus/happy-wire';
import type { NormalizedMessage } from '@/sync/typesRaw';
import { AUTOMATION_BUILTIN, NOOP_REPLY, WAKE_ONE, wakeText } from '@/screens/session/systemPromptFixtures';
import { MAIN_AGENT_TOOL_FIXTURE } from '@/screens/mainAgent/toolCards/mainAgentToolFixtures';

export function mainAgentTranscriptFixture({ history = 0, live = false, zh = true, blocked = false } = {}): NormalizedMessage[] {
    const l = (cn: string, en: string) => zh ? cn : en;
    const rows: NormalizedMessage[] = [];
    let time = Date.UTC(2026, 10, 28, 2);
    const frame = () => ({
        id: `focus-${rows.length + 1}`, seq: rows.length + 1, createdAt: time += 60_000, isSidechain: false as const,
    });
    const user = (text: string, localId?: string, sentFrom = 'web') => {
        const f = frame();
        rows.push({ ...f, role: 'user', localId: localId ?? `user-${f.seq}`, meta: { sentFrom }, content: { type: 'text', text } });
    };
    const agent = (text: string) => {
        const f = frame();
        rows.push({ ...f, role: 'agent', localId: null, content: [{ type: 'text', text, uuid: f.id, parentUUID: null }] });
    };
    const tool = (fixtureId: string) => {
        const call = MAIN_AGENT_TOOL_FIXTURE(fixtureId);
        const start = frame();
        rows.push({ ...start, role: 'agent', localId: null, content: [{
            type: 'tool-call', id: start.id, name: call.name, input: call.input, description: null, uuid: start.id, parentUUID: null,
        }] });
        if (call.state === 'running') return;
        const end = frame();
        rows.push({ ...end, role: 'agent', localId: null, content: [{
            type: 'tool-result', tool_use_id: start.id, content: call.result, is_error: call.state === 'error', uuid: end.id, parentUUID: null,
        }] });
    };

    for (let i = 1; i <= history; i++) {
        user(l(`查看演示任务 ${i}`, `Check demo task ${i}`));
        agent(l(`演示任务 ${i} 已完成。`, `Demo task ${i} is done.`));
    }
    for (let i = 1; i <= 2; i++) {
        user(WAKE_ONE, `automation-wake-report-noop-${i}`, 'automation');
        tool('teams_list-ok');
        agent(NOOP_REPLY);
    }
    user(wakeText([
        { label: '团队任务等你验收', title: '演示：设置页的开关' },
        { label: '自动化运行失败', title: '演示：每日检查' },
    ]), 'automation-wake-report-focus', 'automation');
    agent(l('设置页的改动等你验收。每日检查稍后会重试。', 'The settings change is ready for review. The daily check will retry shortly.'));
    time = Date.UTC(2026, 10, 29, 2);
    user(AUTOMATION_BUILTIN, 'automation-focus-brief', 'automation');
    agent(l('早报已更新。今天有一件需要你确认。', 'The morning brief is ready. One item needs your approval today.'));
    user(l('新手指南进展怎么样？', 'How is the onboarding guide going?'));
    ['sessions_list-ok', 'teams_list-ok', 'issue_list-ok', 'todo_list-ok', 'lead_message-error'].forEach(tool);
    agent(l('**草稿已经写好。** 文档组今天会补上截图，明天可以验收。', '**The draft is ready.** The docs crew adds screenshots today, so you can review it tomorrow.'));
    user(l('让演示会话给客户回复修复结果。', 'Ask the demo session to send the fix summary to the customer.'));
    tool('session_send-awaiting');
    user(l('把另一份指南交给文档组。', 'Hand the second guide to the docs crew.'));
    tool(blocked ? 'blocked-third-party' : 'lead_delegate-unreachable');

    if (live) {
        user(l('再确认一下文档组的状态。', 'Check the docs crew again.'));
        tool('lead_delegate-running');
    }
    return rows;
}

export function mainAgentFixtureApproval(sessionId: string, zh = true): AttentionItem {
    const at = Date.UTC(2026, 10, 29, 2, 15);
    return {
        id: 'item-1', sessionId, kind: 'decision', state: 'open', needsOwner: true,
        title: zh ? '批准回复客户' : 'Approve the customer reply',
        source: 'agent', version: 1, bodyMd: null, teamId: null, projectId: null, key: null,
        links: null, anchor: null, firstReply: null, replyToId: null, inferred: false,
        ownerChoice: null, ownerNote: null, resolvedBy: null, resolveNote: null,
        repostCount: 0, resolvedAt: null, pushedAt: null,
        options: [
            { id: 'approve', label: 'Approve', recommended: true },
            { id: 'draft', label: 'Draft only' },
            { id: 'drop', label: 'Decline' },
        ],
        createdAt: at, updatedAt: at,
    };
}
