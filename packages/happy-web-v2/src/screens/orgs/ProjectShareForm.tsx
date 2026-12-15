import { useState } from 'react';
import type { OrgProjectView, OrgTeamSummaryView } from '@slopus/happy-wire';
import { ProjectShareDialog } from '@/screens/projects/ProjectShareDialog';
import { Modal } from '@/modal';
import { apiOrgs } from '@/sync/apiOrgs';
import { refreshProjects, useProjects } from '@/sync/projects';
import { Button, SelectMenu, toast } from '@/ui';
import { Combobox } from '@/ui/Combobox';

export function ProjectShareForm({ orgId, orgSlug, zh, teams, shared, reload }: {
    orgId: string;
    orgSlug: string;
    zh: boolean;
    teams: readonly OrgTeamSummaryView[];
    shared: readonly OrgProjectView[];
    reload: () => Promise<void>;
}) {
    const { projects } = useProjects();
    const [projectId, setProjectId] = useState('');
    const [audience, setAudience] = useState('person');
    const [personalShare, setPersonalShare] = useState('');
    const teamId = audience.startsWith('team:') ? audience.slice(5) : '';
    const [busy, setBusy] = useState(false);
    const sharedIds = new Set(shared.map(p => p.id));
    const personal = projects.filter(p => !p.archivedAt && !p.organizationProject && !sharedIds.has(p.id));
    if (!personal.length) return null;
    const project = personal.find(p => p.id === projectId);
    const eligible = teams.filter(t => t.myRole);
    const team = eligible.find(t => t.id === teamId);
    const unavailable = !!teamId && !team;
    const share = async () => {
        if (busy || !project || unavailable) return;
        if (audience === 'person') {
            setPersonalShare(project.id);
            return;
        }
        const recipients = team ? (zh ? '团队「' + team.name + '」的成员' : 'Members of ' + team.name)
            : (zh ? '组织 @' + orgSlug + ' 的全体成员' : 'Everyone in @' + orgSlug);
        setBusy(true);
        try {
            const confirmed = await Modal.confirm(zh ? '共享项目' : 'Share project', zh
                ? recipients + '将能查看「' + project.name + '」的目标与指令。私人会话不会随之公开，已有的个人授权仍然有效。'
                : recipients + ' will see the goal and instructions of “' + project.name + '”. Existing individual grants remain in effect. No session access is added.');
            if (!confirmed) return;
            await apiOrgs.promoteProjectToOrg(orgId, project.id, {
                teamId: teamId || null, visibility: teamId ? 'team' : 'org',
            });
            setProjectId('');
            toast.success(zh ? '已共享项目' : 'Project shared');
            await Promise.all([reload(), refreshProjects()]);
        } catch {
            toast.error(zh ? '无法共享项目，请刷新后重试。' : 'Unable to share this project. Refresh and try again.');
        } finally { setBusy(false); }
    };
    return <div className="org-form-grid" data-org-project-share>
        <Combobox searchable disabled={busy} label={zh ? '我的项目' : 'My projects'} value={project?.id ?? ''}
            onChange={setProjectId} placeholder={zh ? '选择我的项目' : 'Choose a project'}
            options={personal.map(p => ({ value: p.id, label: p.name, description: p.goal || undefined }))} />
        <SelectMenu label={zh ? '共享范围' : 'Share with'} value={audience} onChange={setAudience} disabled={busy}
            options={[
                { value: 'person', label: zh ? '指定个人' : 'Specific people' },
                { value: 'org', label: zh ? '全组织可见' : 'Entire organization' },
                ...eligible.map(t => ({ value: 'team:' + t.id, label: (zh ? '仅团队 · ' : 'Team only · ') + t.name })),
            ]} />
        <Button variant="secondary" disabled={busy || !project || unavailable} onClick={() => void share()}>
            {zh ? '共享项目' : 'Share project'}
        </Button>
        {audience === 'person' && <span className="org-faint">{zh
            ? '个人授权包含项目已有和后续加入的会话、终端，以及项目说明和记录。收件人可来自组织外。'
            : 'Personal grants include current and future sessions and terminals, project instructions and logs. Recipients may be outside the organization.'}</span>}
        {project && personalShare === project.id && <ProjectShareDialog projectId={project.id} open
            onOpenChange={open => { if (!open) setPersonalShare(''); }} />}
        {unavailable && <span role="status">{zh ? '请选择可用的共享范围。' : 'Select an available audience.'}</span>}
    </div>;
}
