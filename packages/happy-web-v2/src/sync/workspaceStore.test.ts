// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { dispatchOrgRoomRealtimeEvent, type OrgRoomRealtimeEvent } from './orgRoomHelpers';
import { orgSlugFromPath, useWorkspaceStore } from './workspaceStore';

describe('workspaceStore (B-1036)', () => {
    it('extracts org slug from /org/:slug and /org/:slug/rooms/:id paths', () => {
        expect(orgSlugFromPath('/org/acme')).toBe('acme');
        expect(orgSlugFromPath('/org/acme/rooms/room-1')).toBe('acme');
        expect(orgSlugFromPath('/orgs')).toBeNull();
        expect(orgSlugFromPath('/projects')).toBeNull();
    });

    it('tracks unread increments and clears unread locally on room read', () => {
        useWorkspaceStore.setState({
            orgs: [{
                id: 'org-1',
                slug: 'acme',
                name: 'Acme',
                description: null,
                role: 'owner',
                memberCount: 2,
                roomCount: 1,
                agentCount: 1,
                unreadCount: 1,
                domains: ['acme.example'],
                createdAt: 1,
            }],
            roomsByOrgId: {
                'org-1': [{
                    id: 'room-1',
                    orgId: 'org-1',
                    slug: 'general',
                    name: 'General',
                    description: null,
                    visibility: 'org',
                    participantCount: 2,
                    agentHandles: ['bot'],
                    lastMessageSeq: 1,
                    unreadCount: 1,
                    lastMessageAt: 1,
                    lastMessagePreview: 'hi',
                    createdAt: 1,
                }],
            },
        });

        useWorkspaceStore.getState().applyRoomEvent({
            type: 'org-room-event',
            orgId: 'org-1',
            roomId: 'room-1',
            kind: 'message',
            payload: { id: 'm2', seq: 2, body: 'latest' },
        });
        useWorkspaceStore.getState().applyRoomEvent({
            type: 'org-room-event', orgId: 'org-1', roomId: 'room-1', kind: 'message',
            payload: { id: 'm2', seq: 2, body: 'duplicate' },
        });
        expect(useWorkspaceStore.getState().roomsByOrgId['org-1']?.[0]?.lastMessagePreview).toBe('latest');
        expect(useWorkspaceStore.getState().roomsByOrgId['org-1']?.[0]?.unreadCount).toBe(2);
        expect(useWorkspaceStore.getState().orgs[0]?.unreadCount).toBe(2);

        const late: OrgRoomRealtimeEvent = {
            type: 'org-room-event', orgId: 'org-1', roomId: 'room-1', kind: 'message',
            payload: { id: 'm1', seq: 1, body: 'late', mentionTargets: [{ kind: 'all' }] },
        };
        expect(dispatchOrgRoomRealtimeEvent(late)).toBe(true);
        expect(dispatchOrgRoomRealtimeEvent(late)).toBe(false);
        useWorkspaceStore.getState().applyRoomEvent(late);
        expect(useWorkspaceStore.getState().roomsByOrgId['org-1']?.[0]).toMatchObject({
            unreadCount: 3, hasUnreadMention: true, lastMessagePreview: 'latest',
        });
        useWorkspaceStore.getState().markRoomReadLocal('org-1', 'room-1', 1);
        expect(useWorkspaceStore.getState().roomsByOrgId['org-1']?.[0]?.unreadCount).toBe(1);
        useWorkspaceStore.getState().markRoomReadLocal('org-1', 'room-1', 0);
        expect(useWorkspaceStore.getState().orgs[0]?.unreadCount).toBe(1);
        useWorkspaceStore.getState().markRoomReadLocal('org-1', 'room-1', 2);
        expect(useWorkspaceStore.getState().roomsByOrgId['org-1']?.[0]?.unreadCount).toBe(0);
        expect(useWorkspaceStore.getState().orgs[0]?.unreadCount).toBe(0);
    });
});
