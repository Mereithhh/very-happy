// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest';
import { handoffNotice } from './orgRoomHelpers';
import { handoffAlerts, setHandoffAlerts, showHandoffNotice } from './handoffFeedback';

const mocks = vi.hoisted(() => ({
    show: vi.fn(), error: vi.fn(), read: vi.fn(), open: vi.fn(() => true),
    state: { loaded: true, orgListFailed: false, orgs: [{ id: 'org' }] }, quiet: false,
}));
vi.mock('@/ui/Toast', () => ({ toast: { show: mocks.show, error: mocks.error } }));
vi.mock('./dispatchFeedback', () => ({ DISPATCH_TOAST_MS: 8000, navigateDispatched: mocks.open }));
vi.mock('./workspaceStore', () => ({ useWorkspaceStore: { getState: () => mocks.state } }));
vi.mock('./localNotificationStore', () => ({ markLocalRead: mocks.read }));
vi.mock('./notificationPrefs', () => ({ getNotificationPrefs: () => ({}), isWithinQuietHours: () => mocks.quiet }));

const entry = handoffNotice({ type: 'org-handoff-event', status: 'pending_approval', orgId: 'org',
    orgSlug: 'demo', handoffId: 'task/1', intent: 'private' }, true)!;
let account: string;
const fire = () => showHandoffNotice(entry, 'org', true, () => account);
const open = () => mocks.show.mock.calls.at(-1)![2].button.onClick();
beforeEach(() => {
    vi.clearAllMocks();
    account = 'me';
    mocks.quiet = false;
    mocks.state.orgs = [{ id: 'org' }];
    localStorage.clear();
    history.replaceState(null, '', '/org/other');
});

it('opens only on demand, then retires the exact alert', () => {
    fire();
    expect(mocks.show).toHaveBeenCalledOnce();
    expect(mocks.open).not.toHaveBeenCalled();
    expect(JSON.stringify(mocks.show.mock.calls)).not.toContain('private');
    open();
    expect(mocks.open).toHaveBeenCalledWith('/org/demo?tab=todos&handoffId=task%2F1');
    expect(mocks.read).toHaveBeenCalledWith(entry.id);
});
it('respects account, organization, quiet hours, and the exact active request', () => {
    setHandoffAlerts('me', 'org', false);
    fire();
    expect(handoffAlerts('other', 'org')).toBe(true);
    expect(handoffAlerts('me', 'other')).toBe(true);
    setHandoffAlerts('me', 'org', true);
    mocks.quiet = true;
    fire();
    mocks.quiet = false;
    history.replaceState(null, '', entry.href);
    fire();
    expect(mocks.show).not.toHaveBeenCalled();
    expect(mocks.read).toHaveBeenCalledOnce();
});
it('ignores a previous account or an organization left before clicking', () => {
    fire();
    account = 'other';
    open();
    account = 'me';
    mocks.state.orgs = [];
    open();
    expect(mocks.open).not.toHaveBeenCalled();
    expect(mocks.read).not.toHaveBeenCalled();
});
