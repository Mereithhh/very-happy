// @vitest-environment happy-dom
import { appendLocalEntries, getLocalEntries, getRetentionDays, setRetentionDays } from '@/sync/localNotificationStore';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Plain function, not vi.fn(): vitest 3 surfaces an error thrown by a vi.fn
// implementation as a test failure even when the code under test catches it.
const store = vi.hoisted(() => ({ calls: 0, throws: false }));
vi.mock('@/sync/notificationUnreadMarksStore', () => ({
    clearAllUnreadMarks: () => {
        store.calls++;
        if (store.throws) throw new Error('mmkv');
    },
}));

const { clearNotificationStateOnLogout } = await import('./logoutCleanup');

describe('clearNotificationStateOnLogout (B-559)', () => {
    beforeEach(() => {
        store.calls = 0;
        store.throws = false;
    });

    it('clears the app badge, tells the SW count 0 and drops mark-unread', () => {
        const calls: string[] = [];
        const posted: unknown[] = [];
        clearNotificationStateOnLogout({
            setAppBadge: async (n) => { calls.push(`set:${n}`); },
            clearAppBadge: async () => { calls.push('clear'); },
            serviceWorker: { controller: { postMessage: (m) => posted.push(m) } },
        });
        expect(calls).toEqual(['clear']);
        expect(posted).toEqual([{ type: 'vh-badge-count', count: 0 }]);
        expect(store.calls).toBe(1);
    });

    it('clears persisted room and handoff notifications and cached entries without clearing device preferences', () => {
        setRetentionDays(3);
        appendLocalEntries(['room', 'handoff'].map(id => ({
            id, key: id, kind: 'needsInput' as const, href: '/org/private/' + id,
            title: 'Private message', read: false, createdAt: Date.now(),
        })));
        expect(getLocalEntries()).toHaveLength(2);
        clearNotificationStateOnLogout();
        expect(getLocalEntries()).toEqual([]);
        expect(localStorage.getItem('mmkv:notification-center:local-entries-v1')).toBeNull();
        expect(getRetentionDays()).toBe(3);
    });

    it('never throws (no Badging API, failing store)', () => {
        store.throws = true;
        expect(() => clearNotificationStateOnLogout({})).not.toThrow();
        expect(store.calls).toBe(1);
    });
});
