// @vitest-environment happy-dom
/**
 * B-991: the panel side of the main agent entries — one-tap questions in the
 * empty state (the first names the waiting count), a hand-over that arrives
 * while the panel is already open (prefilled, never sent), and the phone page
 * header that keeps only a status dot (machine name in ⋯).
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { AttentionItem } from '@slopus/happy-wire';
import type { MainAgentState } from '@/assistant/mainAgent';

const sessionBuffer = vi.hoisted(() => ({ draft: '' }));
vi.mock('@/sync/storage', () => ({
    storage: { getState: () => ({ updateSessionDraft: (id: string, text: string | null) => {
        if (id === 's1') sessionBuffer.draft = text ?? '';
    } }) },
    useSession: () => ({ id: 's1', thinking: false, agentState: null, draft: sessionBuffer.draft }),
    useSessionMessages: () => ({ messages: [], isLoaded: true }),
    useLocalSetting: () => null,
}));
const sendMessage = vi.hoisted(() => vi.fn());
vi.mock('@/sync/sync', () => ({ sync: { onSessionEnter: vi.fn(), sendMessage, onResume: () => () => {} } }));
vi.mock('./MainAgentVoiceButton', () => ({ MainAgentVoiceButton: () => null }));
vi.mock('@/screens/session/Markdown', () => ({ Markdown: () => null }));
vi.mock('@/assistant/useMainAgent', () => ({ useMainAgentActions: () => ({ spawning: false, spawnError: null, enable: vi.fn(), replace: vi.fn() }) }));
vi.mock('@/modal', () => ({ Modal: { confirm: vi.fn() } }));

let MainAgentPanel: typeof import('./MainAgentPanel').MainAgentPanel;
let mainAgentStore: typeof import('@/assistant/mainAgentStore');
let attention: typeof import('@/sync/attentionStore').useAttentionStore;
beforeAll(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    ({ MainAgentPanel } = await import('./MainAgentPanel'));
    mainAgentStore = await import('@/assistant/mainAgentStore');
    ({ useAttentionStore: attention } = await import('@/sync/attentionStore'));
});

let host: HTMLDivElement | null = null;
let root: Root | null = null;
beforeEach(() => {
    sendMessage.mockClear();
    mainAgentStore.useMainAgentStore.getState().reset();
    attention.setState({ disabled: false, bySession: {} });
});
afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    host?.remove();
    host = null; root = null;
});

const ready = { kind: 'ready', session: { id: 's1', metadata: { capabilities: ['main-agent-gates-v1'] } }, machine: { id: 'm1', metadata: { host: 'a-very-long-machine-name' } }, offline: false } as unknown as MainAgentState;
const need = (id: string, sessionId: string) => ({ id, sessionId, needsOwner: true, state: 'open', kind: 'decision', version: 1 }) as unknown as AttentionItem;

async function mount(variant: 'dock' | 'page') {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root!.render(<MemoryRouter><MainAgentPanel state={ready} variant={variant} onClose={() => {}} /></MemoryRouter>));
    return host;
}

it('empty state offers three one-tap questions; the first carries the waiting count and sends without it', async () => {
    attention.setState({ bySession: { a: [need('i1', 'a'), need('i2', 'a')], b: [need('i3', 'b')] } });
    const el = await mount('dock');
    const buttons = [...el.querySelectorAll<HTMLButtonElement>('[data-main-agent-quick] button')];
    expect(buttons.map((b) => b.dataset.quick)).toEqual(['status', 'waiting', 'automations']);
    expect(buttons[0].textContent).toContain('3');
    await act(async () => buttons[0].click());
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage.mock.calls[0][1]).not.toMatch(/\d/);
});

it('no waiting items → the first question has no number', async () => {
    const el = await mount('dock');
    expect(el.querySelector('[data-quick="status"]')!.textContent).not.toMatch(/\d/);
});

it('a hand-over while the panel is open fills the composer and is not sent', async () => {
    const el = await mount('dock');
    await act(async () => mainAgentStore.openMainAgent({ text: 'from the empty detail', send: false }));
    expect(el.querySelector<HTMLTextAreaElement>('.ma-input')!.value).toBe('from the empty detail');
    expect(sendMessage).not.toHaveBeenCalled();
    expect(mainAgentStore.useMainAgentStore.getState().pendingDraft).toBeNull();
});

it('phone page header: a status dot only, machine name and actions move into ⋯', async () => {
    const el = await mount('page');
    const head = el.querySelector('.ma-head')!;
    expect(head.textContent).not.toContain('a-very-long-machine-name');
    expect(head.querySelector('.ma-head-status[role=img]')).not.toBeNull();
    expect(head.querySelector('[data-main-agent-menu]')).not.toBeNull();
    expect(head.querySelectorAll('.ma-icon-btn').length).toBe(2); // back + ⋯
});

it('dock header shows full-screen, close and menu controls beside the status dot', async () => {
    const el = await mount('dock');
    const head = el.querySelector('.ma-head')!;
    expect(head.textContent).not.toContain('a-very-long-machine-name');
    expect(head.querySelector('.ma-head-status[role=img]')).not.toBeNull();
    expect(head.querySelector('[data-main-agent-menu]')).not.toBeNull();
    expect(head.querySelector('.ma-fullscreen')?.getAttribute('href')).toBe('/main-agent');
    expect(head.querySelectorAll('.ma-icon-btn')).toHaveLength(3);
});
