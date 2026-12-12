// @vitest-environment happy-dom
/**
 * B-923 QA P1: the composer draft survives the column unmounting (⌘⇧E close,
 * a window narrowed below the dock threshold) and moving to the /main-agent
 * page — the standard session composer uses the same persisted draft.
 */
import { flushPendingDrafts } from '@/app/draftFlush';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Outlet, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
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
vi.mock('./MainAgentVoiceButton', () => ({ MainAgentVoiceButton: () => null }));
vi.mock('@/sync/sync', () => ({ sync: { onSessionEnter: vi.fn(), sendMessage: vi.fn() } }));
vi.mock('@/screens/session/Markdown', () => ({ Markdown: () => null }));
vi.mock('@/assistant/useMainAgent', () => ({ useMainAgentActions: () => ({ spawning: false, spawnError: null, enable: vi.fn(), replace: vi.fn() }) }));
vi.mock('@/modal', () => ({ Modal: { confirm: vi.fn() } }));

let MainAgentPanel: typeof import('./MainAgentPanel').MainAgentPanel;
beforeAll(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    ({ MainAgentPanel } = await import('./MainAgentPanel'));
});

let host: HTMLDivElement | null = null;
let root: Root | null = null;
afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    host?.remove();
    host = null; root = null;
});

const ready = { kind: 'ready', session: { id: 's1', metadata: { capabilities: ['main-agent-gates-v1'] } }, machine: { id: 'm1', metadata: { host: 'box' } }, offline: false } as unknown as MainAgentState;

function CurrentPath() {
    return <output>{useLocation().pathname}</output>;
}

async function mount(variant: 'dock' | 'page', initialPath = '/', rootPath?: string, layoutPath = '/') {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root!.render(
        <MemoryRouter initialEntries={[initialPath]}>
            <Routes>
                <Route path={layoutPath} element={<>
                    <MainAgentPanel state={ready} variant={variant} rootPath={rootPath} onClose={() => {}} />
                    <CurrentPath />
                    <Outlet />
                </>}>
                    <Route path="*" element={null} />
                </Route>
            </Routes>
        </MemoryRouter>,
    ));
    return host.querySelector<HTMLTextAreaElement>('.ma-input')!;
}
async function unmount() {
    await act(async () => root!.unmount());
    host!.remove(); root = null; host = null;
}

it('keeps the unsent draft across unmount / remount and between the column and the page', async () => {
    let input = await mount('dock');
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => {
        setter.call(input, 'half-written question');
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    flushPendingDrafts();
    expect(sessionBuffer.draft).toBe('half-written question');
    await unmount(); // ⌘⇧E closes the column / the window got too narrow
    input = await mount('dock');
    expect(input.value).toBe('half-written question');
    await unmount();
    sessionBuffer.draft = 'edited in full screen';
    input = await mount('dock');
    expect(input.value).toBe('edited in full screen');
});

it.each(['/', '/dev/device', '/dev/device/'])('opens the full page under %s from the dock', async (rootPath) => {
    const prefix = rootPath.replace(/\/$/, '');
    await mount('dock', `${prefix}/session/s2`, undefined, rootPath);
    const fullscreen = host!.querySelector<HTMLAnchorElement>('.ma-fullscreen')!;
    expect(fullscreen.getAttribute('href')).toBe(`${prefix}/main-agent`);
    await act(async () => fullscreen.click());
    expect(host!.querySelector('output')?.textContent).toBe(`${prefix}/main-agent`);
});

it.each(['/', '/dev/device', '/dev/device/'])('opens the full session under %s from the page menu', async (rootPath) => {
    const prefix = rootPath.replace(/\/$/, '');
    await mount('page', `${prefix}/main-agent`, rootPath);
    const menu = host!.querySelector<HTMLButtonElement>('[data-main-agent-menu]')!;
    await act(async () => {
        menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    const sessionLink = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'))
        .find((item) => /View the full conversation|在会话页查看完整过程/.test(item.textContent ?? ''));
    expect(sessionLink).toBeDefined();
    await act(async () => sessionLink!.click());
    expect(host!.querySelector('output')?.textContent).toBe(`${prefix}/session/s1`);
});
