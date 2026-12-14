// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    computeNewSessionDefaultsPlan,
    isDirectoryBookmarked,
    toggleDirectoryBookmark,
} from './newSessionDefaults';
import type { AgentProfilesState } from '@/sync/agentProfiles';
import type { PendingSessionRecord } from '@/sync/pendingSessions';
import { pendingSessions } from '@/sync/pendingSessionsRuntime';
import { storage } from '@/sync/storage';
import { sync } from '@/sync/sync';
import { ToastProvider } from '@/ui/Toast';
import { PendingSessionBody } from './PendingSessionParts';

const sampleProfiles: AgentProfilesState = {
    version: 2,
    updatedAt: 100,
    daemonPid: 1234,
    kinds: ['claude-subscription', 'agy-api'],
    defaults: { claude: null, agy: 'acc-agy-1' },
    accounts: [
        {
            id: 'acc-agy-1',
            agent: 'agy',
            kind: 'agy-api',
            label: 'AGY Hub',
            status: 'ok',
            createdAt: 1,
            updatedAt: 1,
        },
        {
            id: 'acc-agy-2',
            agent: 'agy',
            kind: 'agy-api',
            label: 'AGY Backup',
            status: 'ok',
            createdAt: 2,
            updatedAt: 2,
        },
    ],
};

describe('B-1063 newSessionDefaults planner', () => {
    it('returns no changes when agent, top recent machine+path, and account already match defaults', () => {
        const plan = computeNewSessionDefaultsPlan({
            agent: 'agy',
            machineId: 'm-dev',
            path: '/home/ubuntu/code/app',
            accountChoice: undefined,
            currentNewSessionAgent: 'agy',
            currentRecents: [{ machineId: 'm-dev', path: '/home/ubuntu/code/app' }],
            machineProfiles: sampleProfiles,
            machineOnline: true,
        });
        expect(plan.hasChanges).toBe(false);
        expect(plan.settingsDelta).toEqual({});
        expect(plan.accountDefaultChange).toBeNull();
    });

    it('plans newSessionAgent, top recentMachinePaths, and machine default account updates', () => {
        const plan = computeNewSessionDefaultsPlan({
            agent: 'agy',
            machineId: 'm-dev',
            path: '/home/ubuntu/code/new-repo',
            accountChoice: 'acc-agy-2',
            currentNewSessionAgent: 'claude',
            currentRecents: [{ machineId: 'm-mac', path: '/Users/me/old' }],
            machineProfiles: sampleProfiles,
            machineOnline: true,
        });
        expect(plan.hasChanges).toBe(true);
        expect(plan.settingsDelta).toEqual({
            newSessionAgent: 'agy',
            recentMachinePaths: [
                { machineId: 'm-dev', path: '/home/ubuntu/code/new-repo' },
                { machineId: 'm-mac', path: '/Users/me/old' },
            ],
        });
        expect(plan.accountDefaultChange).toEqual({
            machineId: 'm-dev',
            agent: 'agy',
            accountId: 'acc-agy-2',
        });
    });

    it('supports switching machine default account back to machine login (null) and skips project overrides or offline machines', () => {
        const toMachineLogin = computeNewSessionDefaultsPlan({
            agent: 'agy',
            machineId: 'm-dev',
            path: '/home/ubuntu/code/app',
            accountChoice: null,
            currentNewSessionAgent: 'agy',
            currentRecents: [{ machineId: 'm-dev', path: '/home/ubuntu/code/app' }],
            machineProfiles: sampleProfiles,
            machineOnline: true,
        });
        expect(toMachineLogin.accountDefaultChange).toEqual({
            machineId: 'm-dev',
            agent: 'agy',
            accountId: null,
        });

        const withProjectOverride = computeNewSessionDefaultsPlan({
            agent: 'agy',
            machineId: 'm-dev',
            path: '/home/ubuntu/code/app',
            accountChoice: null,
            currentNewSessionAgent: 'agy',
            currentRecents: [{ machineId: 'm-dev', path: '/home/ubuntu/code/app' }],
            machineProfiles: sampleProfiles,
            machineOnline: true,
            hasProjectAccountOverride: true,
        });
        expect(withProjectOverride.accountDefaultChange).toBeNull();
    });

    it('toggles directory bookmarks cleanly without duplicating entries', () => {
        expect(isDirectoryBookmarked([{ id: '1', path: '~/code/a' }], '~/code/a')).toBe(true);
        expect(isDirectoryBookmarked([{ id: '1', path: '~/code/a' }], '~/code/b')).toBe(false);

        const added = toggleDirectoryBookmark([{ id: '1', path: '~/code/a' }], ' ~/code/b ', () => 'id-2');
        expect(added).toEqual({
            saved: true,
            next: [
                { id: '1', path: '~/code/a' },
                { id: 'id-2', path: '~/code/b' },
            ],
        });

        const removed = toggleDirectoryBookmark(added!.next, '~/code/a', () => 'id-3');
        expect(removed).toEqual({
            saved: false,
            next: [{ id: 'id-2', path: '~/code/b' }],
        });
    });
});

describe('B-1063 DraftTarget expanded by default + inline save as default', () => {
    let host: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        host = document.createElement('div');
        document.body.append(host);
        root = createRoot(host);
    });

    afterEach(() => {
        act(() => root.unmount());
        host.remove();
        vi.restoreAllMocks();
    });

    it('renders Session settings expanded (<details open>) on an online machine and saves defaults inline', () => {
        const now = Date.now();
        vi.spyOn(pendingSessions, 'isOwnedHere').mockReturnValue(true);
        const applySettingsSpy = vi.spyOn(sync, 'applySettings').mockImplementation((delta) => {
            storage.getState().applySettingsLocal(delta);
        });

        storage.setState((s) => ({
            ...s,
            isDataReady: true,
            machines: {
                'm-dev': {
                    id: 'm-dev',
                    seq: 1,
                    createdAt: now,
                    updatedAt: now,
                    active: true,
                    activeAt: now,
                    metadata: { host: 'dev-sg', displayName: 'dev-sg', homeDir: '/home/ubuntu' } as any,
                    metadataVersion: 1,
                    daemonState: null,
                    daemonStateVersion: 1,
                },
            },
            settings: {
                ...s.settings,
                newSessionAgent: 'claude',
                recentMachinePaths: [{ machineId: 'm-mac', path: '/Users/me/work' }],
                sessionPathPresets: [],
            },
        }));

        const record: PendingSessionRecord = {
            pendingId: 'pending-draft-1',
            state: 'draft',
            source: 'quick',
            deferred: true,
            agent: 'agy',
            machineId: 'm-dev',
            path: '/home/ubuntu/code/very-happy',
            permissionMode: 'default',
            createdAt: now,
            ownerTab: 'tab-1',
            outbox: [],
        };

        act(() => {
            root.render(
                <ToastProvider>
                    <MemoryRouter>
                        <PendingSessionBody record={record} />
                    </MemoryRouter>
                </ToastProvider>,
            );
        });

        const details = host.querySelector<HTMLDetailsElement>('details.ps-settings');
        expect(details).not.toBeNull();
        expect(details!.open).toBe(true);

        const saveBtn = host.querySelector<HTMLButtonElement>('[data-testid="draft-save-default"]')!;
        expect(saveBtn.disabled).toBe(false);

        act(() => {
            saveBtn.click();
        });

        expect(applySettingsSpy).toHaveBeenCalledWith({
            newSessionAgent: 'agy',
            recentMachinePaths: [
                { machineId: 'm-dev', path: '/home/ubuntu/code/very-happy' },
                { machineId: 'm-mac', path: '/Users/me/work' },
            ],
        });
        expect(saveBtn.disabled).toBe(true);

        const bookmarkBtn = host.querySelector<HTMLButtonElement>('[data-testid="draft-dir-bookmark"]')!;
        expect(bookmarkBtn.getAttribute('aria-pressed')).toBe('false');
        act(() => {
            bookmarkBtn.click();
        });
        expect(storage.getState().settings.sessionPathPresets).toMatchObject([
            { path: '/home/ubuntu/code/very-happy' },
        ]);
        expect(bookmarkBtn.getAttribute('aria-pressed')).toBe('true');
    });
});
