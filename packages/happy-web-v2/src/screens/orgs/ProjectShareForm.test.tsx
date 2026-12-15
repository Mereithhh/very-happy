// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { OrgTeamSummaryView } from '@slopus/happy-wire';
import { ProjectShareForm } from './ProjectShareForm';

const api = vi.hoisted(() => ({ promoteProjectToOrg: vi.fn(), confirm: vi.fn(), refreshProjects: vi.fn() }));
vi.mock('@/screens/projects/ProjectShareDialog', () => ({
    ProjectShareDialog: ({ projectId, onOpenChange }: { projectId: string; onOpenChange: (open: boolean) => void }) =>
        <button onClick={() => onOpenChange(false)}>Personal {projectId}</button>,
}));
vi.mock('@/sync/apiOrgs', () => ({ apiOrgs: api }));
vi.mock('@/modal', () => ({ Modal: { confirm: api.confirm } }));
vi.mock('@/sync/projects', () => ({
    refreshProjects: api.refreshProjects,
    useProjects: () => ({ projects: [
        ...Array.from({ length: 15 }, (_, i) => ({ id: 'p' + i, name: 'CSV ' + i })),
        { id: 'archived', name: 'Archived', archivedAt: 5 },
        { id: 'elsewhere', name: 'Elsewhere', organizationProject: true },
    ] }),
}));

// Use plain option buttons to drive selection without relying on portal layout.
function Picker({ options, onChange }: { options: { value: string; label: string }[]; onChange: (id: string) => void }) {
    return <div>{options.map(o => <button key={o.value} onClick={() => onChange(o.value)}>{o.label}</button>)}</div>;
}
vi.mock('@/ui/Combobox', () => ({ Combobox: Picker }));
vi.mock('@/ui', async importOriginal => ({ ...await importOriginal<typeof import('@/ui')>(), SelectMenu: Picker }));

it('requires a confirmed audience for every project and never falls back to org access when team membership changes', async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    const host = document.createElement('div');
    const root = createRoot(host);
    const reload = vi.fn();
    const render = async (member: boolean) => {
        const team = { id: 'team', name: 'Reports', myRole: member ? 'member' : null } as OrgTeamSummaryView;
        await act(async () => root.render(<ProjectShareForm orgId="org" orgSlug="demo" zh shared={[]} teams={[team]} reload={reload} />));
    };
    const button = (name: string) => Array.from(host.querySelectorAll('button')).find(b => b.textContent === name)!;
    const click = async (name: string) => act(async () => button(name).click());
    try {
        await render(true);
        expect(button('Elsewhere')).toBeUndefined();
        expect(button('Archived')).toBeUndefined();
        expect(button('共享项目').disabled).toBe(true);
        await click('CSV 14');
        expect(api.promoteProjectToOrg).not.toHaveBeenCalled();
        await click('共享项目');
        expect(api.confirm).not.toHaveBeenCalled();
        expect(api.promoteProjectToOrg).not.toHaveBeenCalled();
        expect(host.textContent).toContain('已有和后续加入的会话');
        await click('Personal p14');
        await click('全组织可见');
        api.confirm.mockResolvedValueOnce(false);
        await click('共享项目');
        expect(api.confirm).toHaveBeenCalledWith('共享项目', expect.stringContaining('组织 @demo 的全体成员'));
        expect(api.promoteProjectToOrg).not.toHaveBeenCalled();
        await click('仅团队 · Reports');
        await render(false);
        expect(button('共享项目').disabled).toBe(true);
        await render(true);
        api.confirm.mockResolvedValueOnce(true);
        await click('共享项目');
        expect(api.confirm).toHaveBeenLastCalledWith('共享项目', expect.stringContaining('团队「Reports」'));
        expect(api.promoteProjectToOrg).toHaveBeenCalledExactlyOnceWith('org', 'p14', { teamId: 'team', visibility: 'team' });
        expect(reload).toHaveBeenCalledOnce();
        expect(api.refreshProjects).toHaveBeenCalledOnce();
        expect(button('共享项目').disabled).toBe(true);
    } finally {
        act(() => root.unmount());
    }
});
