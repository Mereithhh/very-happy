import { useSyncExternalStore } from 'react';

export type OrgLevel = 'basic' | 'rooms' | 'team';
const channel = 'vh:org-level';
const fallback = new Map<string, OrgLevel>();

function subscribe(update: () => void) {
    window.addEventListener(channel, update);
    window.addEventListener('storage', update);
    return () => {
        window.removeEventListener(channel, update);
        window.removeEventListener('storage', update);
    };
}

// Local navigation density only. Deep links and work awaiting a decision remain accessible.
export function useOrgLevel(accountId?: string | null, orgId?: string | null) {
    const key = accountId && orgId ? 'vh.org.level:' + accountId + ':' + orgId : null;
    const read = (): OrgLevel => {
        if (!key) return 'basic';
        try {
            const value = fallback.get(key) ?? localStorage.getItem(key);
            return value === 'rooms' || value === 'team' ? value : 'basic';
        } catch { return fallback.get(key) ?? 'basic'; }
    };
    const level = useSyncExternalStore(subscribe, read, read);
    const change = (next: OrgLevel) => {
        if (!key) return;
        try { localStorage.setItem(key, next); fallback.delete(key); }
        catch { fallback.set(key, next); }
        window.dispatchEvent(new Event(channel));
    };
    return { level, change, rooms: level !== 'basic', team: level === 'team' };
}
