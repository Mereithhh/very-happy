import { useState } from 'react';
import type { EffectiveContextResponse, OrgAgentView, OrgTeamIssueView, OrgTeamSummaryView } from '@slopus/happy-wire';
import { Modal } from '@/modal';
import { apiOrgs } from '@/sync/apiOrgs';
import { Button, Input, Segmented, SelectMenu } from '@/ui';
import { useOrgLevel, type OrgLevel } from './orgLevel';

export function CollaborationControls({ accountId, orgId, zh, guide }: {
    accountId: string | null; orgId: string; zh: boolean; guide: () => void;
}) {
    const { level, change } = useOrgLevel(accountId, orgId);
    return <div className="org-level" data-org-level={level}>
        <Segmented<OrgLevel> label={zh ? '显示协作入口' : 'Collaboration shortcuts'} value={level} onChange={change}
            options={[
                { value: 'basic', label: zh ? '基础' : 'Basic' },
                { value: 'rooms', label: zh ? '加群聊' : '+ Chat' },
                { value: 'team', label: zh ? '加团队任务' : '+ Issues' },
            ]} />
        <Button size="sm" variant="ghost" onClick={guide}>{zh ? '新人指南' : 'Guide'}</Button>
        <span className="org-faint">{zh ? '仅调整本机入口，已有任务与审批保留。' : 'Local shortcuts only. Pending decisions stay visible.'}</span>
    </div>;
}

export function IssueExecution({ issue, accountId, zh, refresh, disabled }: {
    issue: OrgTeamIssueView; accountId: string | null; zh: boolean; refresh?: () => Promise<void>; disabled?: boolean;
}) {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const id = issue.executionRequestId;
    const decide = async (decision: 'approve' | 'reject') => {
        if (!id || !refresh || busy || disabled) return;
        setBusy(true);
        setError('');
        try {
            await apiOrgs.decideIssueExecution(issue.orgId, issue.id, id, decision);
            await refresh();
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
        } finally { setBusy(false); }
    };
    if (id) return <div className="org-level">
        <span>{zh ? '待 ' + (issue.executionOwnerName || 'Bot 主人') + ' 批准执行' : 'Execution approval · ' + (issue.executionOwnerName || 'Bot owner')}</span>
        {refresh && accountId && issue.executionOwnerId === accountId && <>
            <Button size="sm" disabled={busy || disabled} onClick={() => void decide('approve')}>{zh ? '批准本次执行' : 'Approve run'}</Button>
            <Button size="sm" variant="ghost" disabled={busy || disabled} onClick={() => void decide('reject')}>{zh ? '拒绝执行' : 'Reject run'}</Button>
        </>}
        {error && <span role="alert">{error}</span>}
    </div>;
    if (issue.status === 'claimed') return <span className="org-faint">{
        issue.executionStatus === 'offline_queued' ? (zh ? '执行机离线，等待上线' : 'Waiting for machine')
        : issue.executionStatus === 'queued' ? (zh ? '已排队，等待执行机接单' : 'Queued for pickup')
        : (zh ? '未派发，需团队成员跟进' : 'No dispatch. Team follow-up needed.')
    }</span>;
    if (issue.status === 'awaiting_input' && issue.executionStatus) return <span className="org-faint">{
        issue.executionStatus === 'failed' || issue.executionStatus === 'cancelled'
            ? (zh ? '执行已停止，在任务群检查原因并重试' : 'Stopped. Check the issue room and retry.')
            : (zh ? '等待 Bot 主人在执行会话中回复' : 'Waiting for input in the Bot session')
    }</span>;
    return null;
}

export function SharedResult({ text }: { text: string }) {
    return <div className="org-result">{text.split(/(https?:\/\/[^\s<>"'）。，)]+)/gu).map((part, i) =>
        i % 2 ? <a key={i} href={part} target="_blank" rel="noopener noreferrer">{part}</a> : part)}</div>;
}

export function reviewNote(zh: boolean) {
    return Modal.prompt(zh ? '退回修改' : 'Request changes', zh ? '意见会随本轮任务发给执行方。' : 'Feedback goes to the assignee.', {
        multiline: true, placeholder: zh ? '还需要改什么？' : 'What needs to change?',
        confirmText: zh ? '退回' : 'Send feedback', cancelText: zh ? '取消' : 'Cancel',
    });
}

export function BotDebug({ agent, teams, zh, track }: {
    agent: OrgAgentView; teams: readonly OrgTeamSummaryView[]; zh: boolean; track: () => void;
}) {
    const [preview, setPreview] = useState<EffectiveContextResponse>();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [intent, setIntent] = useState('');
    const [team, setTeam] = useState('');
    const choices = teams.filter(t => t.myRole && agent.teamIds?.includes(t.id));
    const inspect = async (teamId: string) => {
        setBusy(true); setError(''); setTeam(teamId);
        try {
            const result = await apiOrgs.getEffectiveContext({ orgId: agent.orgId, agentId: agent.id, teamId });
            if (!result.agent?.delegated || result.agent.agentId !== agent.id) throw new Error(zh ? '当前服务不支持受托预览' : 'Preview unavailable');
            setPreview(result);
        } catch (err) { setPreview(undefined); setError(String(err)); }
        finally { setBusy(false); }
    };
    const test = async () => {
        if (!intent.trim() || busy) return;
        setBusy(true); setError('');
        try {
            await apiOrgs.createHandoff(agent.orgId, { toAgentId: agent.id, teamId: team || undefined,
                intent: intent.trim(), mode: 'ask', callerTier: 'readonly' });
            track();
        } catch (err) { setError(String(err)); }
        finally { setBusy(false); }
    };
    return <div className="org-debug">
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => preview ? setPreview(undefined) : void inspect('')}>
            {preview ? (zh ? '收起调试' : 'Close preview') : (zh ? '调试 Bot' : 'Test Bot')}
        </Button>
        {error && <div role="alert">{error}</div>}
        {preview && <div className="org-debug-body">
            <strong>{zh ? '同事调用时的上下文' : 'Delegated context'}</strong>
            {choices.length > 0 && <SelectMenu label={zh ? '调用范围' : 'Caller scope'} value={team}
                options={[{ value: '', label: zh ? '仅组织' : 'Organization only' }, ...choices.map(t => ({ value: t.id, label: t.name }))]}
                disabled={busy} onChange={v => void inspect(v)} />}
            <div className="org-result">{[preview.agent?.systemInstructions,
                ...preview.orgs.map(o => o.indexContent), ...(preview.teams ?? []).map(t => t.indexContent),
                ...(preview.agent?.mountedDocs ?? []).map(d => d.title + '\n' + d.content),
            ].filter(Boolean).join('\n\n') || (zh ? '没有附加上下文' : 'No additional context')}</div>
            <span className="org-faint">{zh ? '试问会在你的执行机上运行一次，只读，结果见组织待办。' : 'Run a read-only test on your machine. Results appear in Todos.'}</span>
            <Input value={intent} maxLength={2000} onChange={e => setIntent(e.target.value)} placeholder={zh ? '例如，你能解答哪些导出问题？' : 'Ask a test question'} />
            <Button size="sm" disabled={busy || !intent.trim() || !agent.online || agent.paused || !agent.enabled || agent.approvalStatus !== 'approved'}
                onClick={() => void test()}>{zh ? '只读试问' : 'Run test'}</Button>
        </div>}
    </div>;
}
