import { create } from 'zustand';
import { isAppChord } from '@/app/appChord';

export type FlowGroup = 'todos' | 'waiting' | 'resume';
export type FlowTarget = { id: string; path: string; title: string; machine?: string };
export type Surface = 'queue' | 'help' | 'confirm' | null;

export function remember(targets: FlowTarget[], item: FlowTarget) {
    return [item, ...targets.filter((t) => t.id !== item.id)].slice(0, 30);
}
// Browsing a neighbor must not reorder the next H/L traversal.
export function visit(targets: FlowTarget[], item: FlowTarget) {
    return targets.some((t) => t.id === item.id)
        ? targets.map((t) => (t.id === item.id ? item : t))
        : [...targets, item].slice(-30);
}
export function adjacent(targets: FlowTarget[], id: string, direction: number) {
    const index = targets.findIndex((t) => t.id === id);
    return index < 0 || targets.length < 2 ? null : targets[(index + direction + targets.length) % targets.length];
}
export function flowChord(e: KeyboardEvent) {
    if (!isAppChord(e) || !e.shiftKey || e.altKey) return null;
    return e.key === 'Enter' ? 'toggle' : e.code === 'KeyK' || e.key.toLowerCase() === 'k' ? 'queue' : null;
}
export const useFlow = create<{
    enabled: boolean;
    available: boolean;
    history: FlowTarget[];
    origin?: FlowTarget;
    terminalReady?: string;
    surface: Surface;
    request: { group: FlowGroup };
    mounted: boolean;
    ownedFullscreen: boolean;
    tools: boolean;
}>(() => ({
    enabled: false,
    available: false,
    history: [],
    surface: null,
    request: { group: 'resume' },
    mounted: false,
    ownedFullscreen: false,
    tools: false,
}));

export function enterFullscreen() {
    if (document.fullscreenElement || !document.documentElement.requestFullscreen) return;
    void document.documentElement
        .requestFullscreen()
        .then(() => {
            if (useFlow.getState().enabled) useFlow.setState({ ownedFullscreen: true });
            else if (document.fullscreenElement === document.documentElement)
                void document.exitFullscreen().catch(() => {});
        })
        .catch(() => {}); // Still usable in an iframe / a browser without permission.
}
export function leaveFlow() {
    const owned = useFlow.getState().ownedFullscreen;
    useFlow.setState({
        enabled: false,
        surface: null,
        origin: undefined,
        mounted: false,
        tools: false,
        ownedFullscreen: false,
    });
    if (owned && document.fullscreenElement === document.documentElement)
        void document.exitFullscreen().catch(() => {});
}
// Called in the same user gesture that selects a live target on the home page.
export function enterFlow() {
    useFlow.setState({ enabled: true });
    enterFullscreen();
}
export function toggleFlow() {
    const { enabled, available } = useFlow.getState();
    if (enabled) return leaveFlow();
    if (available) enterFlow();
}
export function queue(group: FlowGroup = 'resume') {
    if (!useFlow.getState().enabled) return;
    useFlow.setState((s) => ({
        surface: 'queue',
        mounted: true,
        request: { group },
        origin: s.origin ?? s.history[0],
    }));
}
export function dismissFlowSurface() {
    useFlow.setState({ surface: null });
}

export function isPreviousKey(key: string | undefined, previous: FlowTarget | undefined) {
    if (!previous || !key) return false;
    return key === previous.id || (previous.id.startsWith('session:') && key === previous.id.replace(/^session:/, 'needs:'));
}

export function promotePrevious<T extends { key: string; title: string; badge?: string }>(
    items: T[],
    previous: FlowTarget | undefined,
    prefix: string,
): T[] {
    if (!previous) return items;
    const found = items.find((row) => !row.badge && isPreviousKey(row.key, previous));
    if (!found) return items;
    return [{ ...found, title: prefix + ' · ' + found.title }, ...items.filter((row) => row !== found)];
}
