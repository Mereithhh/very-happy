// @vitest-environment happy-dom
/** B-990: the landing bar shows only on the page a notification tap opened; leaving or asking clears it. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { NotificationLandingBar } from './NotificationLandingBar';
import { clearNotificationLanding, getNotificationLanding, landingPathOf, noteNotificationLanding } from './notificationLanding';
import { useMainAgentStore } from '@/assistant/mainAgentStore';
import { setLanguage } from '@/text';

let root: Root | null = null;
let go: (p: string) => void = () => {};
function Nav() { go = useNavigate(); return null; }
beforeEach(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    await setLanguage('zh-Hans');
    clearNotificationLanding();
    useMainAgentStore.setState({ pendingDraft: null });
});
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = null; document.body.innerHTML = ''; });

async function render(path: string) {
    const host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root!.render(<MemoryRouter initialEntries={[path]}><Nav /><NotificationLandingBar /></MemoryRouter>));
    return host;
}

it('landingPathOf drops query, hash and a trailing slash', () => {
    expect(landingPathOf('/session/a?x=1#m')).toBe('/session/a');
    expect(landingPathOf('/teams/t/')).toBe('/teams/t');
    expect(landingPathOf('/')).toBe('/');
});

it('shows on the landed page, asks with its ids, then goes away', async () => {
    noteNotificationLanding('/session/s1?tid=1', { title: '等你批准' });
    const host = await render('/session/s1');
    expect(host.querySelector('[data-testid="notification-landing-bar"]')?.textContent).toContain('来自通知：等你批准');
    expect(document.documentElement.hasAttribute('data-land-bar')).toBe(true);
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="ask-main-agent-notification"]')!.click());
    expect(useMainAgentStore.getState().pendingDraft).toMatchObject({ send: false, refs: [{ kind: 'session', id: 's1' }] });
    expect(getNotificationLanding()).toBeNull();
    expect(host.querySelector('[data-testid="notification-landing-bar"]')).toBeNull();
    expect(document.documentElement.hasAttribute('data-land-bar')).toBe(false);
});

it('navigating elsewhere clears the offer; another page never shows it', async () => {
    noteNotificationLanding('/session/s1');
    const host = await render('/session/s1');
    expect(host.querySelector('[data-testid="notification-landing-bar"]')).not.toBeNull();
    await act(async () => go('/session/s2'));
    expect(host.querySelector('[data-testid="notification-landing-bar"]')).toBeNull();
    expect(getNotificationLanding()).toBeNull();
    await act(async () => go('/session/s1'));
    expect(host.querySelector('[data-testid="notification-landing-bar"]')).toBeNull();
});
