/**
 * B-1006 (C-154): 「换到另一台电脑」— the team page's view of moving a team whose computer died or is
 * offline. The rules live in the server reducer (`move-machine`) and happy-wire (`teamMoveRepository`).
 */
import { TEAM_MOVE_DIRECTORY, teamMoveRepository, type TeamState } from "@slopus/happy-wire";
import { useTranslation } from "@/i18n/useTranslation";

type MachineLike = { id: string; metadata?: unknown; active?: boolean; activeAt?: number };

/** Computers the team can move to: the account's other online computers whose daemon runs team launches. */
export function teamMoveTargets<M extends MachineLike>(team: Pick<TeamState, "machineId">, machines: readonly M[], online: (m: M) => boolean): M[] {
  return machines.filter(m => m.id !== team.machineId && online(m) && (m.metadata as { teamLaunchVersion?: unknown } | null | undefined)?.teamLaunchVersion === 1);
}

/** Members a move relaunches now (open work); the server decides, this is the dialog's count. */
export function teamMoveRelaunchCount(team: Pick<TeamState, "archivedAt" | "bots" | "tasks">): number {
  if (team.archivedAt !== undefined) return 0;
  const open = (botId: string) => team.tasks.some(t => t.assigneeBotId === botId && ["queued", "running", "submitted"].includes(t.status));
  const ownsOpen = (botId: string) => team.tasks.some(t => t.ownerBotId === botId && ["queued", "running", "submitted"].includes(t.status));
  return team.bots.filter(b => open(b.id) || (b.root && ownsOpen(b.id))).length;
}

export function teamMoveDefaultDirectory(team: Pick<TeamState, "bots" | "operations" | "creationLaunch">): string {
  return teamMoveRepository(team) ?? "";
}

export function teamMoveDirectoryValid(directory: string): boolean {
  return TEAM_MOVE_DIRECTORY.test(directory.trim());
}

const en = {
  menu: "Move to another computer",
  noticeTitle: "The team's computer is offline",
  noticeBody: "If it is not coming back, move the team to another computer: members with open work start again there.",
  title: "Move the team to another computer",
  target: "Computer",
  noTargets: "No other online computer can run this team. Start Very Happy on another computer (CLI 0.2.125 or later) and come back.",
  directory: "Repository on that computer",
  directoryHint: "The same repository checked out on the new computer. Members delegated to another repository keep their own path.",
  directoryInvalid: "Use an absolute path (or ~/…).",
  relaunch: (n: number) => n === 0 ? "No member has open work: nothing starts now. New tasks will run on the new computer." : `${n} ${n === 1 ? "member starts" : "members start"} again on the new computer, in fresh conversations and new worktrees. Tasks keep their goals, owners and history; submitted results stay for review.`,
  archived: "The team is archived: nothing starts now. Restore it afterwards and its members start on the new computer.",
  lost: "Conversations and uncommitted or unpushed changes stay on the old computer. If it comes back, its old sessions can no longer act for the team.",
  online: "The team's computer is online. Move only if you want the team to stop using it: its running members lose the team.",
  account: "Members use the new computer's default login; set accounts again in Settings if needed.",
  confirm: "Move team",
  moved: (to: string) => `Moved to ${to}.`,
  refusals: {
    same_machine: "The team already runs on this computer.",
    directory_not_absolute: "Use an absolute path (or ~/…).",
    directory_required: "Choose the repository on the new computer.",
    machine_not_found: "That computer is not in your account any more.",
    owner_login_required: "Sign in on the Web to move a team.",
  } as Record<string, string>,
};
const zh: typeof en = {
  menu: "换到另一台电脑",
  noticeTitle: "执行电脑离线",
  noticeBody: "如果这台电脑回不来了，可以把团队换到另一台电脑：有未完成工作的成员会在那边重新启动。",
  title: "把团队换到另一台电脑",
  target: "电脑",
  noTargets: "没有其他在线、能运行团队的电脑。先在另一台电脑上启动 Very Happy（CLI 0.2.125 及以上）再回来。",
  directory: "那台电脑上的仓库",
  directoryHint: "新电脑上同一个仓库的路径。派到其他仓库的成员保持原路径。",
  directoryInvalid: "请填写绝对路径（或 ~/ 开头）。",
  relaunch: (n) => n === 0 ? "没有成员有未完成的工作，现在不会启动任何会话；之后新派的任务会在新电脑上运行。" : `${n} 个成员会在新电脑上重新启动（新对话、新工作目录）。任务的目标、负责人和历史都保留，已提交的结果继续等你验收。`,
  archived: "团队已归档，现在不会启动任何会话。换完后点「恢复团队」，成员会在新电脑上启动。",
  lost: "原来的对话、没提交或没推送的改动留在旧电脑上。旧电脑恢复后，上面的旧会话也不能再代表团队操作。",
  online: "执行电脑现在在线。只有确定不再用它时才换：它上面正在跑的成员会失去团队。",
  account: "成员会用新电脑的默认登录；需要的话再到「设置」里重新选账号。",
  confirm: "换过去",
  moved: (to) => `已换到 ${to}。`,
  refusals: {
    same_machine: "团队已经在这台电脑上运行。",
    directory_not_absolute: "请填写绝对路径（或 ~/ 开头）。",
    directory_required: "请填写新电脑上的仓库路径。",
    machine_not_found: "这台电脑已不在你的账号下。",
    owner_login_required: "需要在网页登录后才能换电脑。",
  },
};
export const TEAM_MOVE_COPY = { en, zh };
export type TeamMoveCopy = typeof en;
export function teamMoveCopyFor(lang: string | undefined): TeamMoveCopy { return lang?.startsWith("zh") ? zh : en; }
export function useTeamMoveCopy(): TeamMoveCopy { return teamMoveCopyFor(useTranslation().lang); }
