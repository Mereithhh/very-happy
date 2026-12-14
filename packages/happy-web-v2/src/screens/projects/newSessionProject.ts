import type { ProjectView } from '@slopus/happy-wire';

/**
 * B-757 新建会话弹窗的「所属项目」说明. `suggested` is `suggestProjectFor` for the
 * chosen folder (the one directory rule, B-649/B-755); `picked` is the user's
 * own choice — undefined until they touch the picker, null for「无项目」.
 */
export type NewSessionProjectHint =
  | { kind: 'auto'; project: ProjectView }
  | { kind: 'picked'; project: ProjectView }
  | { kind: 'declined'; suggested: ProjectView }
  | { kind: 'none' };
export function newSessionProjectHint(suggested: ProjectView | null, picked: string | null | undefined, projects: ProjectView[]): NewSessionProjectHint {
  if (picked === undefined) return suggested ? { kind: 'auto', project: suggested } : { kind: 'none' };
  const project = picked ? projects.find((p) => p.id === picked) : undefined;
  if (project) return project.id === suggested?.id ? { kind: 'auto', project } : { kind: 'picked', project };
  return suggested ? { kind: 'declined', suggested } : { kind: 'none' };
}

/** The line under the dialog's project picker (zh-Hans / English). */
export function projectHintText(hint: NewSessionProjectHint, zh: boolean): string {
  switch (hint.kind) {
    case 'auto': return zh ? `目录在「${hint.project.name}」里，将加入这个项目。` : `This folder is in “${hint.project.name}”; the session joins it.`;
    case 'picked': return zh ? `将加入项目「${hint.project.name}」。` : `The session joins “${hint.project.name}”.`;
    case 'declined': return zh ? `不加入项目（这个目录属于「${hint.suggested.name}」）。` : `No project (this folder belongs to “${hint.suggested.name}”).`;
    default: return zh ? '不属于任何项目。需要时在上面选择项目。' : 'Not in any project. Choose one above if needed.';
  }
}
