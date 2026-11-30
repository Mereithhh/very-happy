import { describe, expect, it } from 'vitest';
import { mainAgentPath, mainAgentRoute, resolveMainAgentOpen } from './mainAgentNavigation';

describe('main agent opening rules', () => {
    it.each([
        // entry, route, narrow, wide, wide with a dock already open
        ['page', 'page', 'stay', 'stay', 'stay'],
        ['page', 'session', 'page', 'page', 'page'],
        ['page', 'own-session', 'page', 'page', 'page'],
        ['page', 'other', 'page', 'page', 'page'],
        ['waiting', 'page', 'waiting', 'waiting', 'waiting'],
        ['waiting', 'session', 'waiting', 'waiting', 'waiting'],
        ['waiting', 'own-session', 'waiting', 'waiting', 'waiting'],
        ['waiting', 'other', 'waiting', 'waiting', 'waiting'],
        ['shortcut', 'page', 'back', 'back', 'back'],
        ['shortcut', 'session', 'page', 'open-dock', 'close-dock'],
        ['shortcut', 'own-session', 'page', 'page', 'page'],
        ['shortcut', 'other', 'page', 'page', 'page'],
        ['temporary', 'page', 'stay', 'stay', 'stay'],
        ['temporary', 'session', 'page', 'open-dock', 'open-dock'],
        ['temporary', 'own-session', 'page', 'page', 'page'],
        ['temporary', 'other', 'page', 'open-dock', 'open-dock'],
    ] as const)('%s from %s', (entry, route, narrow, wide, open) => {
        expect(resolveMainAgentOpen(entry, route, false, false)).toBe(narrow);
        expect(resolveMainAgentOpen(entry, route, false, true)).toBe(narrow);
        expect(resolveMainAgentOpen(entry, route, true, false)).toBe(wide);
        expect(resolveMainAgentOpen(entry, route, true, true)).toBe(open);
    });

    it('recognizes regular pages and routes below the device harness root', () => {
        expect(mainAgentPath()).toBe('/main-agent');
        expect(mainAgentPath('/dev/device/')).toBe('/dev/device/main-agent');
        expect(mainAgentRoute('/main-agent/')).toBe('page');
        expect(mainAgentRoute('/session/example')).toBe('session');
        expect(mainAgentRoute('/session/example', '/', 'example')).toBe('own-session');
        expect(mainAgentRoute('/session/example-extra', '/', 'example')).toBe('session');
        expect(mainAgentRoute('/dev/device/session/main%20agent/', '/dev/device/', 'main agent')).toBe('own-session');
        expect(mainAgentRoute('/dev/device/session/example', '/dev/device')).toBe('session');
        expect(mainAgentRoute('/dev/device/settings/main-agent', '/dev/device')).toBe('other');
    });
});
