// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '@/sync/typesMessage';
import type { Session } from '@/sync/storageTypes';

const mocks = vi.hoisted(() => ({
    restartBrokenSession: vi.fn(),
    toastError: vi.fn(),
}));

vi.mock('@/app/sessionRestartAction', () => ({
    restartBrokenSession: mocks.restartBrokenSession,
}));
vi.mock('@/i18n/useTranslation', () => ({
    useTranslation: () => ({
        t: (key: string, params?: Record<string, unknown>) =>
            params ? `${key}:${JSON.stringify(params)}` : key,
    }),
}));
vi.mock('@/ui', async () => ({
    ...await vi.importActual<typeof import('@/ui/Spinner')>('@/ui/Spinner'),
    useToast: () => ({ error: mocks.toastError }),
}));

import { PendingResponseNotice } from './PendingResponseNotice';

const makeSession = (bgCount = 0): Session => ({
    id: 's1',
    presence: 'online',
    thinking: false,
    archivedAt: null,
    metadata: { machineId: 'm1', flavor: 'claude' },
    agentState: bgCount > 0 ? {
        backgroundTasks: {
            updatedAt: 1,
            tasks: Array.from({ length: bgCount }, (_, i) => ({
                id: `t${i}`, type: 'local_bash', description: 'monitor', startedAt: 1,
            })),
        },
    } : {},
} as unknown as Session);

const compactMsg = (createdAt: number): Message => ({
    kind: 'user-text',
    id: 'u-compact',
    localId: 'l-compact',
    createdAt,
    text: '/compact',
} as Message);

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    vi.setSystemTime(new Date(100_000));
    mocks.restartBrokenSession.mockReset().mockResolvedValue(true);
    mocks.toastError.mockReset();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});

afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.useRealTimers();
});

describe('PendingResponseNotice', () => {
    it('shows waiting state immediately for /compact, escalates to slow with background hint and triggers restart', async () => {
        act(() => {
            root.render(
                <PendingResponseNotice
                    sessionId="s1"
                    session={makeSession(1)}
                    chronological={[compactMsg(100_000)]}
                    sessionLive={false}
                    hasLiveDraft={false}
                />,
            );
        });
        const waiting = host.querySelector('[data-testid="pending-response-notice"]');
        expect(waiting?.getAttribute('data-pending-kind')).toBe('compact');
        expect(waiting?.getAttribute('data-pending-phase')).toBe('waiting');
        expect(waiting?.textContent).toContain('session.chat.pendingCompactWaiting');
        expect(host.querySelector('.prn-action')).toBeNull();

        act(() => { vi.advanceTimersByTime(10_000); });
        const slow = host.querySelector('[data-testid="pending-response-notice"]');
        expect(slow?.getAttribute('data-pending-phase')).toBe('slow');
        expect(slow?.textContent).toContain('session.chat.pendingCompactSlowBackground:{"count":1}');
        const restartBtn = host.querySelector<HTMLButtonElement>('.prn-action');
        expect(restartBtn).not.toBeNull();

        await act(async () => { restartBtn!.click(); });
        expect(mocks.restartBrokenSession).toHaveBeenCalledWith('s1');
    });

    it('renders nothing when session is already live', () => {
        act(() => {
            root.render(
                <PendingResponseNotice
                    sessionId="s1"
                    session={makeSession(1)}
                    chronological={[compactMsg(90_000)]}
                    sessionLive={true}
                    hasLiveDraft={false}
                />,
            );
        });
        expect(host.querySelector('[data-testid="pending-response-notice"]')).toBeNull();
    });
});
