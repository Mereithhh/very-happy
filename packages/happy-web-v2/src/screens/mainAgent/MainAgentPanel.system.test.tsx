// @vitest-environment happy-dom
/**
 * B-987: the main agent panel (dock column / drawer, and the phone page — all MainAgentPanel) renders system
 * prompts as one-line disclosures, folds a wake-up answered only with 「已看过，无需处理」, and keeps the owner's own
 * 「[主动唤醒] …」 as an ordinary bubble.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import type { MainAgentState } from '@/assistant/mainAgent';
import { NOOP_REPLY, REPORT_DONE, WAKE_ONE, WAKE_TWO } from '@/screens/session/systemPromptFixtures';

const t0 = 1_800_000_000_000;
const messages = [
    { kind: 'user-text', id: 'w1', localId: 'automation-wake-report-1', meta: { sentFrom: 'automation' }, text: WAKE_ONE, createdAt: t0 },
    { kind: 'agent-text', id: 'a1', text: NOOP_REPLY, createdAt: t0 + 1 },
    { kind: 'user-text', id: 'w1b', localId: 'automation-wake-report-1b', meta: { sentFrom: 'automation' }, text: WAKE_ONE, createdAt: t0 + 1.2 },
    { kind: 'agent-text', id: 'a1b', text: '无需处理。', createdAt: t0 + 1.4 },
    { kind: 'user-text', id: 'w2', localId: 'automation-wake-report-2', meta: { sentFrom: 'automation' }, text: WAKE_TWO, createdAt: t0 + 2 },
    { kind: 'agent-text', id: 'a2', text: '示例任务等你验收，我发了一张卡。', createdAt: t0 + 3 },
    { kind: 'user-text', id: 'r1', localId: 'r-1', meta: { sentFrom: 'cli' }, text: REPORT_DONE, createdAt: t0 + 4 },
    { kind: 'user-text', id: 'u1', localId: 'u-1', meta: { sentFrom: 'web' }, text: WAKE_ONE, createdAt: t0 + 5 },
];
vi.mock('@/sync/storage', () => ({
    useSession: () => ({ id: 's1', thinking: false, agentState: null }),
    useSessionMessages: () => ({ messages, isLoaded: true }),
    useLocalSetting: () => null,
}));
vi.mock('./MainAgentVoiceButton', () => ({ MainAgentVoiceButton: () => null }));
vi.mock('@/sync/sync', () => ({ sync: { onSessionEnter: vi.fn(), sendMessage: vi.fn() } }));
vi.mock('@/screens/session/Markdown', () => ({ Markdown: ({ text }: { text: string }) => <span className="md">{text}</span> }));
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
    host?.remove(); host = null; root = null;
});
const ready = { kind: 'ready', session: { id: 's1', metadata: { capabilities: ['main-agent-gates-v1'] } }, machine: { id: 'm1', metadata: { host: 'box' } }, offline: false } as unknown as MainAgentState;

for (const variant of ['dock', 'page'] as const) {
    it(`${variant}: system disclosures, one folded no-op row, the owner's look-alike stays a bubble`, async () => {
        host = document.createElement('div'); document.body.append(host); root = createRoot(host);
        await act(async () => root!.render(<MemoryRouter><MainAgentPanel state={ready} variant={variant} onClose={() => {}} /></MemoryRouter>));
        const folds = host.querySelectorAll('.ma-log .sp-fold');
        expect(folds).toHaveLength(1);
        expect(folds[0].querySelector('.sp-card')).toBeNull();
        const notices = [...host.querySelectorAll<HTMLDetailsElement>('.ma-log .sp-compact')];
        expect(notices).toHaveLength(2);
        expect(notices.every((notice) => !notice.open)).toBe(true);
        await act(async () => {
            for (const notice of notices) {
                notice.open = true;
                notice.dispatchEvent(new Event('toggle'));
            }
        });
        expect(notices.map((notice) => notice.querySelector('.sp-card')?.getAttribute('data-kind'))).toEqual(['wake', 'report']);
        expect(host.textContent).toContain('示例任务等你验收，我发了一张卡。');
        const bubbles = [...host.querySelectorAll('.ma-msg[data-role="user"]')];
        expect(bubbles).toHaveLength(1);
        expect(bubbles[0].textContent).toBe(WAKE_ONE);
        // two back-to-back no-op wake-ups: one row with a visible count; opening it lists one line per wake-up
        expect(folds[0].getAttribute('data-count')).toBe('2');
        expect(folds[0].textContent).toContain('2');
        await act(async () => { folds[0].querySelector<HTMLButtonElement>('.sp-fold-toggle')!.click(); });
        const inner = folds[0].querySelectorAll('.sp-fold-body > .sp-fold');
        expect(inner).toHaveLength(2);
        await act(async () => { inner[0].querySelector<HTMLButtonElement>('.sp-fold-toggle')!.click(); });
        expect(inner[0].querySelector('.sp-card')).not.toBeNull();
        expect(inner[0].textContent).toContain(NOOP_REPLY);
    });
}
