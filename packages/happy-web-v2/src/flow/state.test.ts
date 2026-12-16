import { afterEach, describe, expect, it, vi } from 'vitest';
import { IS_MAC } from '@/app/appChord';
import { adjacent, isPreviousKey, flowChord, leaveFlow, promotePrevious, queue, remember, visit, toggleFlow, useFlow } from './state';

const chat = { id: 'session:a', path: '/session/a', title: 'Chat' };
const term = { id: 'terminal:b', path: '/terminal/m?tid=b', title: 'Terminal' };
afterEach(() => {
    useFlow.setState(useFlow.getInitialState(), true);
    vi.unstubAllGlobals();
});

describe('flow workspace', () => {
    it('keeps traversal order when visiting an existing neighbor', () => {
        const third = { ...chat, id: 'session:c', path: '/session/c' };
        const visited = visit([chat, term, third], { ...term, title: 'Renamed' });
        expect(visited[1].title).toBe('Renamed');
        expect(adjacent(visited, term.id, -1)).toEqual(chat);
        expect(adjacent(visited, term.id, 1)).toEqual(third);
    });
    it('cycles distinct targets and only promotes an available row', () => {
        const history = remember(remember([chat], term), chat);
        expect(history).toEqual([chat, term]);
        expect(adjacent(history, chat.id, -1)).toEqual(term);
        expect(adjacent(history, 'lost', 1)).toBeNull();
        const rows = [
            { key: 'needs:a', title: 'Reply' },
            { key: term.id, title: 'Test' },
        ];
        expect(promotePrevious(rows, term, 'Back')[0].title).toBe('Back · Test');
        expect(promotePrevious(rows, chat, 'Back')[0].key).toBe('needs:a');
        expect(promotePrevious([{ ...rows[1], badge: 'archived' }], term, 'Back')[0].title).toBe('Test');
    });
    it('selects only the previous target even when it arrives after unrelated actions', () => {
        expect(isPreviousKey('action:flow', term)).toBe(false);
        expect(isPreviousKey(undefined, term)).toBe(false);
        expect(isPreviousKey('terminal:b', term)).toBe(true);
        expect(isPreviousKey('needs:a', chat)).toBe(true);
        expect(isPreviousKey('session:a', undefined)).toBe(false);
    });
    it('reserves only shifted app chords, never plain terminal keys', () => {
        const event = { key: 'K', shiftKey: true, metaKey: IS_MAC, ctrlKey: !IS_MAC } as KeyboardEvent;
        expect(flowChord(event)).toBe('queue');
        expect(flowChord({ ...event, key: 'Enter' } as KeyboardEvent)).toBe('toggle');
        for (const key of ['Escape', '[', 'j', 'c', 'Tab'])
            expect(flowChord({ ...event, key } as KeyboardEvent)).toBeNull();
        expect(flowChord({ ...event, shiftKey: false } as KeyboardEvent)).toBeNull();
    });
    it('keeps single-column mode on denial and never exits an existing fullscreen', async () => {
        const doc = {
            fullscreenElement: null as object | null,
            documentElement: { requestFullscreen: vi.fn().mockRejectedValue('denied') },
            exitFullscreen: vi.fn().mockResolvedValue(null),
        };
        vi.stubGlobal('document', doc);
        toggleFlow();
        expect(useFlow.getState().enabled).toBe(false);
        useFlow.setState({ available: true });
        toggleFlow();
        await Promise.resolve();
        queue('todos');
        expect(useFlow.getState()).toMatchObject({ enabled: true, surface: 'queue', request: { group: 'todos' } });
        leaveFlow();
        doc.fullscreenElement = doc.documentElement;
        toggleFlow();
        leaveFlow();
        expect(doc.exitFullscreen).not.toHaveBeenCalled();
        expect(useFlow.getState().mounted).toBe(false);
    });
    it('releases a delayed fullscreen grant after leaving', async () => {
        const doc = {
            fullscreenElement: null as object | null,
            documentElement: { requestFullscreen: vi.fn().mockResolvedValue(undefined) },
            exitFullscreen: vi.fn().mockResolvedValue(undefined),
        };
        vi.stubGlobal('document', doc);
        useFlow.setState({ available: true });
        toggleFlow();
        leaveFlow();
        doc.fullscreenElement = doc.documentElement;
        await Promise.resolve();
        expect(doc.exitFullscreen).toHaveBeenCalledOnce();
    });
});
