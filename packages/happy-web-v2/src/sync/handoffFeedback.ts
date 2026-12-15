import { toast } from '@/ui/Toast';
import { getNotificationPrefs, isWithinQuietHours } from './notificationPrefs';
import { isSameTarget, type LocalNotifEntry } from './notificationInbox';
import { markLocalRead } from './localNotificationStore';
import { DISPATCH_TOAST_MS, navigateDispatched } from './dispatchFeedback';
import { useWorkspaceStore } from './workspaceStore';

const key = (account: string, org: string) => 'vh.org.handoffToast:' + JSON.stringify([account, org]);
const fallback = new Map<string, boolean>();

export function handoffAlerts(account: string, org: string): boolean {
    const id = key(account, org);
    try { return fallback.get(id) ?? (localStorage.getItem(id) !== 'off'); }
    catch { return fallback.get(id) ?? true; }
}

export function setHandoffAlerts(account: string, org: string, enabled: boolean) {
    const id = key(account, org);
    try {
        localStorage.setItem(id, enabled ? 'on' : 'off');
        fallback.delete(id);
    } catch { fallback.set(id, enabled); }
}

// Called only after inbox deduplication. Never capture the event's private payload in a toast.
export function showHandoffNotice(notice: LocalNotifEntry, orgId: string, zh: boolean, currentAccount: () => string | null) {
    const account = currentAccount();
    if (!account || typeof document === 'undefined' || document.hidden) return;
    if (isSameTarget(notice.href, location.pathname, location.search)) {
        markLocalRead(notice.id);
        return;
    }
    if (!handoffAlerts(account, orgId) || isWithinQuietHours(getNotificationPrefs())) return;
    toast.show(notice.title, 'info', {
        durationMs: DISPATCH_TOAST_MS,
        button: { label: zh ? '打开' : 'Open', onClick: () => {
            if (account !== currentAccount()) return;
            const state = useWorkspaceStore.getState();
            if (state.loaded && !state.orgListFailed && !state.orgs.some(o => o.id === orgId)) {
                toast.error(zh ? '当前账号已无法访问该组织。' : 'This organization is no longer available.');
                return;
            }
            if (navigateDispatched(notice.href)) markLocalRead(notice.id);
        } },
    });
}
