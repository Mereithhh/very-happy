/**
 * B-990: where a notification tap landed — a push tap (presenceBoot sees the
 * service worker's one-shot marker) or an inbox row (NotificationBell). The
 * landing bar (NotificationLandingBar) offers 「问主 agent 这是怎么回事」 while
 * the user is still on that page; leaving the page or dismissing clears it.
 * Memory only: a reload is not a new tap.
 */
import { useSyncExternalStore } from 'react';

export interface NotificationLanding {
    /** pathname the tap opened (query / hash dropped) */
    path: string;
    title?: string | null;
    detail?: string | null;
    at: number;
}

let current: NotificationLanding | null = null;
const listeners = new Set<() => void>();
const emit = () => { for (const l of listeners) l(); };

export function landingPathOf(href: string): string {
    const p = href.split('#')[0].split('?')[0];
    return p.length > 1 ? p.replace(/\/+$/, '') : p || '/';
}

export function noteNotificationLanding(href: string, info?: { title?: string | null; detail?: string | null }, now = Date.now()): void {
    current = { path: landingPathOf(href), title: info?.title ?? null, detail: info?.detail ?? null, at: now };
    emit();
}

export function clearNotificationLanding(): void {
    if (!current) return;
    current = null;
    emit();
}

export function getNotificationLanding(): NotificationLanding | null {
    return current;
}

function subscribe(l: () => void) {
    listeners.add(l);
    return () => { listeners.delete(l); };
}

export function useNotificationLanding(): NotificationLanding | null {
    return useSyncExternalStore(subscribe, getNotificationLanding, getNotificationLanding);
}
