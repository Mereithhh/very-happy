import { sessionAbort } from '@/sync/ops';
import { applyLocalMembership, projectsApi, refreshProjects } from '@/sync/projects';
import { toast } from '@/ui/Toast';
import { useTerminalSessions } from '@/sync/terminalSessions';
import { sessionLink } from './sessionMenu';

/**
 * B-756: the side effects behind the shared session menu (app/sessionMenu.ts),
 * so the sidebar row and the session header run the same flows.
 */
export async function copySessionLink(href: string, zh: boolean): Promise<void> {
  await copySessionText(sessionLink(window.location.origin, href), zh ? '链接已复制' : 'Link copied', zh ? '无法写入剪贴板' : 'Could not copy the link');
}

export async function copySessionTitle(title: string, zh: boolean): Promise<void> {
  await copySessionText(title, zh ? '标题已复制' : 'Title copied', zh ? '无法写入剪贴板' : 'Could not copy the title');
}

async function copySessionText(text: string, success: string, failure: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(success);
  } catch {
    toast.error(failure);
  }
}

export async function stopSessionTurn(sessionId: string, failedCopy: string): Promise<void> {
  try {
    await sessionAbort(sessionId);
  } catch {
    toast.error(failedCopy);
  }
}

export async function leaveSessionProject(projectId: string, sessionId: string, zh: boolean): Promise<void> {
  try {
    await projectsApi.removeMember(projectId, sessionId);
    applyLocalMembership(null, [sessionId]);
  } catch {
    toast.error(zh ? '移出失败' : 'Could not remove');
  } finally {
    void refreshProjects();
  }
}

/** B-868: 「从「X」移出」 for a web terminal — clears `@vh_project` on its machine. */
export async function leaveTerminalProject(terminalId: string, zh: boolean): Promise<void> {
  if (!(await useTerminalSessions.getState().setProject(terminalId, null))) toast.error(zh ? '移出失败' : 'Could not remove');
}
