// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { storage } from '@/sync/storage';
import { useWorkbenchTabsStore } from '@/sync/workbenchTabsStore';
import { useWorkspaceStore } from '@/sync/workspaceStore';
import { ToastProvider } from '@/ui/Toast';
import { WorkbenchTabBar } from './WorkbenchTabBar';

describe('B-1063 WorkbenchTabBar per-space defaults and user toggles', () => {
    let host: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        host = document.createElement('div');
        document.body.append(host);
        root = createRoot(host);
        useWorkbenchTabsStore.setState({
            tabs: [],
            closedTabs: [],
            activeTabId: null,
            tabBarVisible: false,
            splitPeek: null,
            roomLiveState: {},
        });
        storage.getState().applyLocalSettings({
            workbenchTabsPersonal: false,
            workbenchTabsOrg: true,
        });
        useWorkspaceStore.setState((s) => ({
            ...s,
            loaded: true,
            activeWorkspace: { kind: 'personal' },
            orgs: [{ id: 'org-1', slug: 'acme', name: 'Acme', role: 'owner', memberCount: 3 } as any],
        }));
    });

    afterEach(() => {
        act(() => root.unmount());
        host.remove();
    });

    it('stays hidden and does not accumulate tabs in Personal space by default, until enabled by user', () => {
        useWorkbenchTabsStore.setState({
            tabs: [
                { id: 'session:s1', kind: 'session', path: '/session/s1', title: 'S1', sessionId: 's1', workspaceScope: 'personal', lastActiveAt: 1 },
                { id: 'session:s2', kind: 'session', path: '/session/s2', title: 'S2', sessionId: 's2', workspaceScope: 'personal', lastActiveAt: 2 },
            ],
            activeTabId: 'session:s2',
        });

        act(() => {
            root.render(
                <ToastProvider>
                    <MemoryRouter initialEntries={['/session/s3']}>
                        <WorkbenchTabBar />
                    </MemoryRouter>
                </ToastProvider>,
            );
        });

        expect(host.querySelector('[data-workbench-tabbar]')).toBeNull();
        expect(useWorkbenchTabsStore.getState().tabBarVisible).toBe(false);
        expect(useWorkbenchTabsStore.getState().tabs.map((t) => t.id)).toEqual(['session:s1', 'session:s2']);

        act(() => {
            storage.getState().applyLocalSettings({ workbenchTabsPersonal: true });
        });

        expect(host.querySelector('[data-workbench-tabbar]')).not.toBeNull();
        expect(useWorkbenchTabsStore.getState().tabBarVisible).toBe(true);
        expect(useWorkbenchTabsStore.getState().tabs.map((t) => t.id)).toEqual(['session:s1', 'session:s2', 'session:s3']);
    });

    it('is enabled by default in Organization spaces and can be turned off independently', () => {
        useWorkspaceStore.setState((s) => ({
            ...s,
            activeWorkspace: { kind: 'org', slug: 'acme' },
        }));
        useWorkbenchTabsStore.setState({
            tabs: [
                { id: 'room:r1', kind: 'room', path: '/org/acme/rooms/r1', title: '#general', orgSlug: 'acme', roomId: 'r1', workspaceScope: 'org', lastActiveAt: 1 },
            ],
            activeTabId: 'room:r1',
        });

        act(() => {
            root.render(
                <ToastProvider>
                    <MemoryRouter initialEntries={['/org/acme/rooms/r2']}>
                        <WorkbenchTabBar />
                    </MemoryRouter>
                </ToastProvider>,
            );
        });

        expect(host.querySelector('[data-workbench-tabbar]')).not.toBeNull();
        expect(useWorkbenchTabsStore.getState().tabBarVisible).toBe(true);
        expect(useWorkbenchTabsStore.getState().tabs.map((t) => t.id)).toEqual(['room:r1', 'room:r2']);

        act(() => {
            storage.getState().applyLocalSettings({ workbenchTabsOrg: false });
        });

        expect(host.querySelector('[data-workbench-tabbar]')).toBeNull();
        expect(useWorkbenchTabsStore.getState().tabBarVisible).toBe(false);
    });
});
