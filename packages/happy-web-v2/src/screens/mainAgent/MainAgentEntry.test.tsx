// @vitest-environment happy-dom
/**
 * B-991: the sidebar row shows 「N 件等你」 (desktop); on phones the home list
 * opens with an ask bar (↑ submits to the current main agent) and a status
 * line. Touch targets are 44px (mainAgent.css, asserted in the CSS test below).
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { AttentionItem } from '@slopus/happy-wire';

const media = vi.hoisted(() => ({ desktop: true }));
vi.mock('@/app/useMediaQuery', () => ({ useIsDesktop: () => media.desktop, useMediaQuery: () => false }));
vi.mock('@/assistant/useMainAgent', () => ({
    useMainAgentState: () => ({ kind: 'ready', session: { id: 's1', thinking: false, agentState: null }, machine: { id: 'm1' }, offline: false }),
    useMainAgentPointerSync: () => {},
}));
vi.mock('@/sync/storage', () => ({ storage: () => true, useLocalSetting: () => null, useSetting: () => false }));
vi.mock('@/sync/sync', () => ({ sync: { onResume: () => () => {} } }));

let MainAgentEntry: typeof import('./MainAgentShell').MainAgentEntry;
let store: typeof import('@/assistant/mainAgentStore').useMainAgentStore;
let attention: typeof import('@/sync/attentionStore').useAttentionStore;
beforeAll(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    ({ MainAgentEntry } = await import('./MainAgentShell'));
    ({ useMainAgentStore: store } = await import('@/assistant/mainAgentStore'));
    ({ useAttentionStore: attention } = await import('@/sync/attentionStore'));
});

let host: HTMLDivElement | null = null;
let root: Root | null = null;
beforeEach(() => {
    media.desktop = true;
    store.getState().reset();
    attention.setState({ disabled: false, bySession: {} });
});
afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    host?.remove();
    host = null; root = null;
});
const need = (id: string) => ({ id, sessionId: 'a', needsOwner: true, state: 'open', kind: 'decision', version: 1 }) as unknown as AttentionItem;

async function mount(initialPath = '/') {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root!.render(<MemoryRouter initialEntries={[initialPath]}><MainAgentEntry /></MemoryRouter>));
    return host;
}

it.each([['/main-agent', 'page'], ['/session/s1', null]])('marks the current page on %s', async (path, current) => {
    const el = await mount(path);
    expect(el.querySelector('.sb-main-agent')?.getAttribute('aria-current')).toBe(current);
});

it('desktop row: 「N 件等你」 only when something waits', async () => {
    const el = await mount();
    expect(el.querySelector('[data-main-agent-waiting]')).toBeNull();
    await act(async () => attention.setState({ bySession: { a: [need('1'), need('2'), need('3')] } }));
    expect(el.querySelector('[data-main-agent-waiting]')!.textContent).toMatch(/3/);
    expect(el.querySelector('.sb-ma-ask')).toBeNull();
});

it('phone home: the ask bar targets the ready main agent and clears; the status line shows the count', async () => {
    media.desktop = false;
    attention.setState({ bySession: { a: [need('1'), need('2')] } });
    const el = await mount();
    expect(el.querySelector('.sb-ma-status-row [data-main-agent-waiting]')!.textContent).toMatch(/2/);
    const input = el.querySelector<HTMLInputElement>('.sb-ma-ask-input')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => { setter.call(input, '哪些会话卡住了'); input.dispatchEvent(new Event('input', { bubbles: true })); });
    const before = store.getState().openRequest;
    await act(async () => el.querySelector<HTMLFormElement>('.sb-ma-ask')!.requestSubmit());
    expect(store.getState().quickAsk).toEqual({ text: '哪些会话卡住了', status: 'opening', sessionId: 's1' });
    expect(store.getState()).toMatchObject({ openRequest: before + 1, openTarget: 'page' });
    expect(input.value).toBe('');
});

it.each([true, false])('conversation and waiting affordances request different destinations (desktop: %s)', async (desktop) => {
    media.desktop = desktop;
    attention.setState({ bySession: { a: [need('1')] } });
    const el = await mount();
    const before = store.getState().openRequest;
    await act(async () => el.querySelector<HTMLButtonElement>(desktop ? '.sb-main-agent' : '.sb-ma-status')!.click());
    expect(store.getState()).toMatchObject({ openRequest: before + 1, openTarget: 'page' });
    await act(async () => el.querySelector<HTMLButtonElement>('[data-main-agent-waiting]')!.click());
    expect(store.getState()).toMatchObject({ openRequest: before + 2, openTarget: 'waiting' });
});

it('touch targets of the new controls are at least 44px', () => {
    const css = readFileSync(resolve(__dirname, 'mainAgent.css'), 'utf8');
    const block = (sel: string) => css.slice(css.indexOf(`${sel} {`), css.indexOf('}', css.indexOf(`${sel} {`)));
    expect(block('.sb-ma-ask-send')).toMatch(/width: 44px;[\s\S]*height: 44px;/);
    expect(block('.sb-ma-status')).toMatch(/min-height: 44px/);
    expect(block('.sb-ma-ask')).toMatch(/min-height: 44px/);
    expect(block('.ma-settings-advanced')).toMatch(/min-height: 44px/);
    expect(css).toMatch(/@media \(pointer: coarse\) \{[\s\S]*\.ma-quick-btn \{\s*min-height: 44px;/);
    const empty = readFileSync(resolve(__dirname, '../sessions/emptyDetail.css'), 'utf8');
    expect(empty).toMatch(/\.empty-detail__ask-send \{[^}]*width: 44px; height: 44px;/);
    const pending = readFileSync(resolve(__dirname, '../session/pendingSession.css'), 'utf8');
    expect(pending).toMatch(/@media \(pointer: coarse\) \{ \.ps-draft-arrange \{ min-height: 44px; \} \}/);
});


it('B-1057: one owner per quick ask, failed submit stays separate and only retries explicitly', async () => {
    const { startQuickAsk, deliverQuickAsk, updateQuickAsk } = await import('@/assistant/mainAgentStore');
    const send = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    expect(startQuickAsk('s1', '/compact')).toBe(false);
    expect(startQuickAsk('s1', 'first')).toBe(true);
    expect(startQuickAsk('s1', 'second')).toBe(false);
    const ask = store.getState().quickAsk!;
    await Promise.all([deliverQuickAsk(ask, send), deliverQuickAsk(ask, send)]);
    expect(send).toHaveBeenCalledExactlyOnceWith('s1', 'first');
    const held = store.getState().quickAsk!;
    expect(held.status).toBe('held');
    await deliverQuickAsk(held, send);
    expect(send).toHaveBeenCalledTimes(1);
    updateQuickAsk(held, 'opening');
    await deliverQuickAsk(store.getState().quickAsk!, send);
    expect(store.getState().quickAsk).toBeNull();
    expect(send).toHaveBeenCalledTimes(2);
});
