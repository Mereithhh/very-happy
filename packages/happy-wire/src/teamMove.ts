import type { TeamBot, TeamState } from './teams';

/**
 * B-1006 (C-154): 「换到另一台电脑」. A team runs on one computer (`TeamState.machineId`); when that computer
 * died the owner moves it (`move-machine`). These helpers are shared by the server reducer and the Web dialog.
 */

/** A member's repository: the one a move set, else its first launch's, else its own directory. */
export function teamBotSourceRepository(state: Pick<TeamState, 'operations'>, bot: TeamBot): string | null {
    if (bot.repository) return bot.repository;
    return state.operations.find(o => o.botId === bot.id && o.type === 'spawn' && o.directory)?.directory ?? bot.directory;
}

/**
 * The checkout a team worktree (`<happy home>/teams/worktrees/<operation id>`) was created from, by its
 * launch's recorded repository (followed through nested worktrees); any other path as given. A member
 * delegated from inside the lead's worktree records that worktree, which does not exist on another computer.
 */
export function teamWorktreeSource(state: Pick<TeamState, 'operations'>, repository: string | null): string | null {
    let path = repository;
    for (let hop = 0; path && hop < 8; hop++) {
        const m = /[\\/]teams[\\/]worktrees[\\/]([^\\/]+)[\\/]?$/.exec(path);
        const from = m ? state.operations.find(o => o.id === m[1] && o.type === 'spawn')?.directory : undefined;
        if (!from) break;
        path = from;
    }
    return path;
}

/** The team's repository a move maps to the new computer: the lead's, else the one it was created with, else a member's. */
export function teamMoveRepository(team: Pick<TeamState, 'bots' | 'operations' | 'creationLaunch'>): string | null {
    const lead = team.bots.find(b => b.root && b.managed) ?? team.bots.find(b => b.root);
    return teamWorktreeSource(team, lead ? teamBotSourceRepository(team, lead) : null)
        ?? team.creationLaunch?.directory
        ?? team.bots.map(b => teamWorktreeSource(team, teamBotSourceRepository(team, b))).find((d): d is string => !!d)
        ?? null;
}

/** A repository path the executing computer can resolve (`~/` is its own home). */
export const TEAM_MOVE_DIRECTORY = /^(\/|~\/|[A-Za-z]:[\\/])/;
