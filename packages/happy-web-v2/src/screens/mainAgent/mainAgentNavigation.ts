export const MAIN_AGENT_PATH = '/main-agent';
export const MAIN_AGENT_INBOX_SEARCH = '?inbox=1';

export type MainAgentOpenTarget = 'page' | 'waiting' | 'temporary';
type MainAgentEntry = MainAgentOpenTarget | 'shortcut';
type MainAgentRoute = 'page' | 'own-session' | 'session' | 'other';

export function mainAgentPath(rootPath = '/'): string {
    return `${rootPath.replace(/\/$/, '')}${MAIN_AGENT_PATH}`;
}

export function mainAgentRoute(pathname: string, rootPath = '/', sessionId?: string | null): MainAgentRoute {
    const path = pathname.replace(/\/$/, '');
    if (path === mainAgentPath(rootPath)) return 'page';
    const root = rootPath.replace(/\/$/, '');
    const sessionPrefix = `${root}/session/`;
    if (!path.startsWith(sessionPrefix)) return 'other';
    const segment = path.slice(sessionPrefix.length);
    if (sessionId && (segment === sessionId || segment === encodeURIComponent(sessionId))) return 'own-session';
    return 'session';
}

export function resolveMainAgentOpen(entry: MainAgentEntry, route: MainAgentRoute, canDock: boolean, dockOpen: boolean):
    'page' | 'waiting' | 'open-dock' | 'close-dock' | 'back' | 'stay' {
    if (entry === 'waiting') return 'waiting';
    if (route === 'page') return entry === 'shortcut' ? 'back' : 'stay';
    if (route === 'own-session') return 'page';
    if (canDock && (entry === 'temporary' || (entry === 'shortcut' && route === 'session'))) {
        return entry === 'shortcut' && dockOpen ? 'close-dock' : 'open-dock';
    }
    return 'page';
}
