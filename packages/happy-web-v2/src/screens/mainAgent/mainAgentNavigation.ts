export const MAIN_AGENT_PATH = '/main-agent';
export const MAIN_AGENT_INBOX_SEARCH = '?inbox=1';

export type MainAgentOpenTarget = 'page' | 'waiting' | 'temporary';
type MainAgentEntry = MainAgentOpenTarget | 'shortcut';

export function mainAgentPath(rootPath = '/'): string {
    return `${rootPath.replace(/\/$/, '')}${MAIN_AGENT_PATH}`;
}

export function mainAgentRoute(pathname: string, rootPath = '/'): 'page' | 'session' | 'other' {
    const path = pathname.replace(/\/$/, '');
    if (path === mainAgentPath(rootPath)) return 'page';
    const root = rootPath.replace(/\/$/, '');
    return path.startsWith(`${root}/session/`) ? 'session' : 'other';
}

export function resolveMainAgentOpen(entry: MainAgentEntry, route: ReturnType<typeof mainAgentRoute>, canDock: boolean, dockOpen: boolean):
    'page' | 'waiting' | 'open-dock' | 'close-dock' | 'back' | 'stay' {
    if (entry === 'waiting') return 'waiting';
    if (route === 'page') return entry === 'shortcut' ? 'back' : 'stay';
    if (canDock && (entry === 'temporary' || (entry === 'shortcut' && route === 'session'))) {
        return entry === 'shortcut' && dockOpen ? 'close-dock' : 'open-dock';
    }
    return 'page';
}
