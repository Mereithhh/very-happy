import type { OrgAgentView, OrgTeamIssueView, OrgTeamSummaryView } from '@slopus/happy-wire';

export function defaultIssueTeam(teams: readonly Pick<OrgTeamSummaryView, 'id' | 'myRole'>[], source?: string | null) {
    const eligible = teams.filter((t) => t.myRole != null);
    if (source) return eligible.some((t) => t.id === source) ? source : '';
    return eligible.length === 1 ? eligible[0].id : '';
}

export function canClaimIssue(issue: Pick<OrgTeamIssueView, 'status' | 'claimStatus' | 'assigneeAgentId' | 'assigneeAccountId'>) {
    return (issue.status === 'open' || issue.status === 'triage') && !issue.assigneeAgentId
        && !issue.assigneeAccountId && issue.claimStatus !== 'pending_approval';
}

export function claimResult(zh: boolean, mode: 'auto_claimed' | 'pending_approval' | 'approve' | 'reject', room?: string | null) {
    if (mode === 'pending_approval') return zh ? '已申请认领，等待批准' : 'Claim awaiting approval';
    if (mode === 'reject') return zh ? '已拒绝认领' : 'Claim rejected';
    const label = mode === 'approve' ? (zh ? '已批准认领' : 'Claim approved') : (zh ? 'Bot 已认领' : 'Bot claimed the issue');
    return room ? label + (zh ? '，可进入任务群' : '. Issue room available') : label;
}

export function botSaveResult(zh: boolean, bot: Pick<OrgAgentView, 'handle' | 'approvalStatus' | 'hasPendingConfig' | 'enabled' | 'paused'>, pendingTeams: string[]) {
    const label = `@${bot.handle}`;
    const status = bot.approvalStatus === 'pending' || bot.hasPendingConfig
        ? (zh ? '权限变更待审批' : 'Permission changes await approval')
        : !bot.enabled ? (zh ? '已停用' : 'Disabled')
        : bot.paused ? (zh ? '已暂停' : 'Paused') : (zh ? '配置已保存' : 'Settings saved');
    const teams = pendingTeams.length ? (zh ? `，待团队批准加入 ${pendingTeams.join('、')}` : `. Awaiting approval to join ${pendingTeams.join(', ')}`) : '';
    return `${label} · ${status}${teams}`;
}

export function roomPath(slug: string, roomId: string) {
    return `/org/${encodeURIComponent(slug)}/rooms/${encodeURIComponent(roomId)}`;
}
