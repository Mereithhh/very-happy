import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ProjectView } from '@slopus/happy-wire';
import { newSessionProjectHint, projectHintText } from './newSessionProject';
import { suggestProjectFor } from './projectSuggestion';

const p = (id: string, folders: { machineId: string; path: string }[], extra: Partial<ProjectView> = {}): ProjectView => ({ id, name: id.toUpperCase(), goal: null, instructions: '', instructionsVersion: 0, instructionsUpdatedBy: null, instructionsUpdatedAt: null, folders: folders.map(f => ({ ...f, primary: false })), defaults: {}, archivedAt: null, createdAt: 1, updatedAt: 1, teamIds: [], automationIds: [], ...extra });
const projects = [p('repo', [{ machineId: 'm', path: '/code/repo' }]), p('other', [{ machineId: 'm', path: '/code/other' }])];

describe('B-757 新建会话弹窗：所属项目预选与说明', () => {
  it('a folder inside a project preselects it (the same rule as the folder suggestion)', () => {
    const suggested = suggestProjectFor({ machineId: 'm', path: '/code/repo/web' }, projects);
    const hint = newSessionProjectHint(suggested, undefined, projects);
    expect(hint).toEqual({ kind: 'auto', project: projects[0] });
    expect(projectHintText(hint, true)).toBe('目录在「REPO」里，将加入这个项目。');
    expect(projectHintText(hint, false)).toContain('joins it');
  });
  it('no project folder → 不属于任何项目, the picker offers one', () => {
    const hint = newSessionProjectHint(suggestProjectFor({ machineId: 'm', path: '/tmp' }, projects), undefined, projects);
    expect(hint).toEqual({ kind: 'none' });
    expect(projectHintText(hint, true)).toContain('不属于任何项目');
  });
  it('the user’s pick wins: another project, 无项目 against the folder, or re-picking the folder’s project', () => {
    const suggested = projects[0];
    expect(newSessionProjectHint(suggested, 'other', projects)).toEqual({ kind: 'picked', project: projects[1] });
    expect(newSessionProjectHint(null, 'other', projects)).toEqual({ kind: 'picked', project: projects[1] });
    const declined = newSessionProjectHint(suggested, null, projects);
    expect(declined).toEqual({ kind: 'declined', suggested });
    expect(projectHintText(declined, true)).toBe('不加入项目（这个目录属于「REPO」）。');
    expect(newSessionProjectHint(suggested, 'repo', projects).kind).toBe('auto');
    expect(newSessionProjectHint(null, null, projects)).toEqual({ kind: 'none' });
    // a picked project that disappeared (archived elsewhere) is not joined
    expect(newSessionProjectHint(null, 'gone', projects)).toEqual({ kind: 'none' });
  });
  it('the new-session dialog derives its project from the one hint (preselect + explanation line)', () => {
    const modal = readFileSync(new URL('../sessions/NewSessionModal.tsx', import.meta.url), 'utf8');
    expect(modal).toMatch(/const projectHint = newSessionProjectHint\(suggestedProject, pickedProject, liveProjects\);/);
    expect(modal).toMatch(/const projectId = projectHint\.kind === 'auto' \|\| projectHint\.kind === 'picked' \? projectHint\.project\.id : null;/);
    expect(modal).toMatch(/data-testid="ns-project-hint"[^>]*>\{projectHintText\(projectHint, /);
  });
});

describe('B-1069 会话顶部不再显示快捷新建项目确认条', () => {
  it('SessionDetailScreen renders only ProjectSuggestionBanner for unjoined project folders', () => {
    const detail = readFileSync(new URL('../session/SessionDetailScreen.tsx', import.meta.url), 'utf8');
    expect(detail).toMatch(/<ProjectSuggestionBanner key=\{`project-suggestion:\$\{id\}`\} sessionId=\{id\} \/>/);
    expect(detail).not.toContain('QuickSessionProjectBanner');
    expect(detail).not.toContain('isQuickSession');
  });
});
