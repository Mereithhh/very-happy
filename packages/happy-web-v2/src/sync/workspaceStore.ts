import { create } from 'zustand';
import type {
    OrgAgentView,
    OrgRoomMessageView,
    OrgRoomSummaryView,
    OrgSessionShareView,
    OrgSummaryView,
    OrgTeamSummaryView,
} from '@slopus/happy-wire';
import {
    apiOrgs,
    bumpOrgUnreadTotal,
    OrgApiError,
    setOrgUnreadTotal,
    subscribeOrgHandoffEvents,
    subscribeOrgRoomEvents,
    type OrgRoomRealtimeEvent,
} from './apiOrgs';
import { storage } from './storage';
import { noteRoomReceipt, roomMessageAlreadyRead } from './orgRoomHelpers';
import { useRoomPrefsStore } from './roomPrefsStore';

export type ActiveWorkspace =
    | { kind: 'personal' }
    | { kind: 'org'; slug: string };

const STORAGE_KEY = 'vh.activeWorkspace.v1';

function loadPersistedWorkspace(): ActiveWorkspace {
    try {
        const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null;
        if (!raw) return { kind: 'personal' };
        const parsed = JSON.parse(raw) as unknown;
        if (parsed && typeof parsed === 'object' && (parsed as { kind?: unknown }).kind === 'org') {
            const slug = (parsed as { slug?: unknown }).slug;
            if (typeof slug === 'string' && slug.length > 0 && slug.length <= 64) {
                return { kind: 'org', slug };
            }
        }
    } catch { /* ignore storage errors */ }
    return { kind: 'personal' };
}

function persistWorkspace(ws: ActiveWorkspace) {
    try {
        if (typeof localStorage !== 'undefined') {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(ws));
        }
    } catch { /* ignore */ }
}

/** Extract org slug from `/org/:slug` or `/org/:slug/rooms/:roomId`. */
export function orgSlugFromPath(pathname: string): string | null {
    const m = /^\/org\/([^/?#]+)/.exec(pathname);
    return m ? decodeURIComponent(m[1]) : null;
}

interface WorkspaceState {
    activeWorkspace: ActiveWorkspace;
    orgs: OrgSummaryView[];
    orgsSupported: boolean;
    canCreateOrg: boolean;
    loaded: boolean;
    orgListFailed: boolean;
    roomsByOrgId: Record<string, OrgRoomSummaryView[]>;
    agentsByOrgId: Record<string, OrgAgentView[]>;
    teamsByOrgId: Record<string, OrgTeamSummaryView[]>;
    sharedSessionsByOrgId: Record<string, OrgSessionShareView[]>;
    pendingAttentionByOrgId: Record<string, number>;
    projectCountByOrgId: Record<string, number>;
    freezeByOrgId: Record<string, boolean>;
    loadingOrgId: string | null;

    loadOrgs: () => Promise<void>;
    loadOrgSidebar: (orgId: string) => Promise<void>;
    selectPersonal: () => void;
    selectOrg: (slug: string) => void;
    syncFromPath: (pathname: string) => void;
    setOrgRooms: (orgId: string, rooms: OrgRoomSummaryView[]) => void;
    setOrgAgents: (orgId: string, agents: OrgAgentView[]) => void;
    setOrgTeams: (orgId: string, teams: OrgTeamSummaryView[]) => void;
    setOrgFreezeLocal: (orgId: string, frozen: boolean) => void;
    bumpOrgAttention: (orgId: string, delta?: number) => void;
    markRoomReadLocal: (orgId: string, roomId: string, through: number) => void;
    applyRoomEvent: (evt: OrgRoomRealtimeEvent) => void;
}

let roomSubInitialized = false;

export const useWorkspaceStore = create<WorkspaceState>((set, get) => ({
    activeWorkspace: loadPersistedWorkspace(),
    orgs: [],
    orgsSupported: false,
    canCreateOrg: false,
    loaded: false,
    orgListFailed: false,
    roomsByOrgId: {},
    agentsByOrgId: {},
    teamsByOrgId: {},
    sharedSessionsByOrgId: {},
    pendingAttentionByOrgId: {},
    projectCountByOrgId: {},
    freezeByOrgId: {},
    loadingOrgId: null,

    loadOrgs: async () => {
        if (!roomSubInitialized) {
            roomSubInitialized = true;
            subscribeOrgRoomEvents((evt) => {
                get().applyRoomEvent(evt);
            });
            subscribeOrgHandoffEvents(evt => { void get().loadOrgSidebar(evt.orgId); });
        }
        try {
            const res = await apiOrgs.listOrgs();
            const orgs = res.orgs ?? [];
            const current = get().activeWorkspace;
            let nextWs = current;
            if (current.kind === 'org' && !orgs.some((o) => o.slug === current.slug)) {
                nextWs = { kind: 'personal' };
                persistWorkspace(nextWs);
            }
            const unreadTotal = typeof res.unreadTotal === 'number'
                ? res.unreadTotal
                : orgs.reduce((sum, o) => sum + (o.unreadCount ?? 0), 0);
            setOrgUnreadTotal(unreadTotal);
            set({
                orgs,
                orgsSupported: true,
                canCreateOrg: res.canCreateOrg === true,
                loaded: true,
                orgListFailed: false,
                activeWorkspace: nextWs,
            });
            if (nextWs.kind === 'org') {
                const activeOrg = orgs.find((o) => o.slug === nextWs.slug);
                if (activeOrg) void get().loadOrgSidebar(activeOrg.id);
            }
        } catch (err) {
            if (err instanceof OrgApiError && err.status === 404) {
                set({ orgsSupported: false, loaded: true, orgListFailed: false, activeWorkspace: { kind: 'personal' } });
            } else {
                set({ loaded: true, orgListFailed: true });
            }
        }
    },

    loadOrgSidebar: async (orgId: string) => {
        set({ loadingOrgId: orgId });
        try {
            const [rRes, aRes, sRes, tRes, hRes, iRes, pRes, secRes] = await Promise.all([
                apiOrgs.listRooms(orgId),
                apiOrgs.listAgents(orgId),
                apiOrgs.listSharedSessions(orgId).catch(() => ({ shares: [] as OrgSessionShareView[] })),
                apiOrgs.listTeams(orgId).catch(() => ({ teams: [] as OrgTeamSummaryView[] })),
                apiOrgs.listHandoffs(orgId, { role: 'incoming' }).catch(() => ({ handoffs: [] })),
                apiOrgs.listTeamIssues(orgId, { attentionOnly: true }).catch(() => ({ issues: [] })),
                apiOrgs.listOrgProjectsDetailed(orgId).catch(() => ({ projects: [] })),
                apiOrgs.getSecuritySettings(orgId).catch(() => null),
            ]);
            const me = storage.getState().profile?.id;
            const role = get().orgs.find(o => o.id === orgId)?.role;
            const pendingAgents = role === 'admin' || role === 'owner' ? aRes.agents.filter(a => a.approvalStatus === 'pending').length : 0;
            const pendingCount = hRes.handoffs.filter(h => h.status === 'pending_approval' || h.status === 'awaiting_input').length
                + iRes.issues.filter(i => tRes.teams.some(t => t.id === i.teamId && t.myRole)
                    && (!(i.executionRequestId || i.executionStatus === 'awaiting_input') || i.executionOwnerId === me)).length + pendingAgents;
            set((s) => ({
                roomsByOrgId: { ...s.roomsByOrgId, [orgId]: rRes.rooms },
                agentsByOrgId: { ...s.agentsByOrgId, [orgId]: aRes.agents },
                teamsByOrgId: { ...s.teamsByOrgId, [orgId]: tRes.teams },
                sharedSessionsByOrgId: { ...s.sharedSessionsByOrgId, [orgId]: sRes.shares },
                pendingAttentionByOrgId: { ...s.pendingAttentionByOrgId, [orgId]: pendingCount },
                projectCountByOrgId: { ...s.projectCountByOrgId, [orgId]: pRes.projects?.length ?? 0 },
                freezeByOrgId: secRes
                    ? { ...s.freezeByOrgId, [orgId]: Boolean(secRes.security.freezeExternalHandoffs) }
                    : s.freezeByOrgId,
                loadingOrgId: s.loadingOrgId === orgId ? null : s.loadingOrgId,
            }));
        } catch {
            set((s) => ({ loadingOrgId: s.loadingOrgId === orgId ? null : s.loadingOrgId }));
        }
    },

    selectPersonal: () => {
        const next: ActiveWorkspace = { kind: 'personal' };
        persistWorkspace(next);
        set({ activeWorkspace: next });
    },

    selectOrg: (slug: string) => {
        const next: ActiveWorkspace = { kind: 'org', slug };
        persistWorkspace(next);
        set({ activeWorkspace: next });
        const org = get().orgs.find((o) => o.slug === slug);
        if (org) void get().loadOrgSidebar(org.id);
    },

    syncFromPath: (pathname: string) => {
        const slug = orgSlugFromPath(pathname);
        if (slug) {
            const cur = get().activeWorkspace;
            if (cur.kind !== 'org' || cur.slug !== slug) {
                const next: ActiveWorkspace = { kind: 'org', slug };
                persistWorkspace(next);
                set({ activeWorkspace: next });
            }
            const org = get().orgs.find((o) => o.slug === slug);
            if (org && !get().roomsByOrgId[org.id]) {
                void get().loadOrgSidebar(org.id);
            }
        }
    },

    setOrgRooms: (orgId: string, rooms: OrgRoomSummaryView[]) => {
        const orgUnread = rooms.reduce((sum, r) => sum + (r.unreadCount ?? 0), 0);
        set((s) => ({
            roomsByOrgId: { ...s.roomsByOrgId, [orgId]: rooms },
            orgs: s.orgs.map((o) => o.id === orgId ? { ...o, roomCount: rooms.length, unreadCount: orgUnread } : o),
        }));
    },

    setOrgAgents: (orgId: string, agents: OrgAgentView[]) => {
        set((s) => ({
            agentsByOrgId: { ...s.agentsByOrgId, [orgId]: agents },
            orgs: s.orgs.map((o) => o.id === orgId ? { ...o, agentCount: agents.filter((a) => a.enabled).length } : o),
        }));
    },

    setOrgTeams: (orgId: string, teams: OrgTeamSummaryView[]) => {
        set((s) => ({
            teamsByOrgId: { ...s.teamsByOrgId, [orgId]: teams },
        }));
    },

    setOrgFreezeLocal: (orgId: string, frozen: boolean) => {
        set((s) => ({
            freezeByOrgId: { ...s.freezeByOrgId, [orgId]: frozen },
        }));
    },

    bumpOrgAttention: (orgId: string, delta = 1) => {
        set((s) => ({
            pendingAttentionByOrgId: {
                ...s.pendingAttentionByOrgId,
                [orgId]: Math.max(0, (s.pendingAttentionByOrgId[orgId] ?? 0) + delta),
            },
        }));
    },

    markRoomReadLocal: (orgId, roomId, through) => {
        const accountId = storage.getState().profile?.id;
        if (accountId) noteRoomReceipt(accountId, roomId, through);
        let cleared = 0;
        set((s) => {
            const list = s.roomsByOrgId[orgId];
            const prevRoom = list?.find((r) => r.id === roomId);
            if (!prevRoom || !Number.isFinite(through)) return s;
            const unreadCount = Math.min(prevRoom.unreadCount ?? 0, Math.max(0, (prevRoom.lastMessageSeq ?? 0) - through));
            cleared = (prevRoom.unreadCount ?? 0) - unreadCount;
            if (cleared === 0) return s;
            const nextRooms = list
                ? list.map((r) => r.id === roomId ? { ...r, unreadCount, hasUnreadMention: unreadCount > 0 && r.hasUnreadMention } : r)
                : list;
            const nextOrgs = cleared > 0
                ? s.orgs.map((o) => o.id === orgId ? { ...o, unreadCount: Math.max(0, (o.unreadCount ?? 0) - cleared) } : o)
                : s.orgs;
            return {
                ...(nextRooms ? { roomsByOrgId: { ...s.roomsByOrgId, [orgId]: nextRooms } } : {}),
                orgs: nextOrgs,
            };
        });
        if (cleared && !useRoomPrefsStore.getState().mutedRoomIds.includes(roomId)) bumpOrgUnreadTotal(-cleared);
    },

    applyRoomEvent: (evt: OrgRoomRealtimeEvent) => {
        if (evt.kind === 'read') {
            const read = evt.payload as { accountId?: string; lastReadSeq?: number } | null;
            if (read?.accountId && read.accountId === storage.getState().profile?.id && typeof read.lastReadSeq === 'number') {
                get().markRoomReadLocal(evt.orgId, evt.roomId, read.lastReadSeq);
            }
            return;
        }
        if (evt.kind !== 'message') return;
        const msg = (evt.payload && typeof evt.payload === 'object') ? (evt.payload as OrgRoomMessageView) : null;
        const myAccountId = storage.getState().profile?.id ?? null;
        const alreadyRead = roomMessageAlreadyRead(myAccountId, evt.roomId, msg?.seq);
        const isFromMe = !!(myAccountId && msg?.senderAccountId === myAccountId && msg?.senderKind === 'human');
        const mentionsMe = !alreadyRead && !isFromMe && !!(msg?.mentionTargets ?? []).some(
            (t) => t.kind === 'all' || (t.kind === 'human' && myAccountId && t.id === myAccountId),
        );
        // Clear only after confirmation, even when the tail is currently visible.
        const shouldBumpUnread = !alreadyRead && !isFromMe;
        set((s) => {
            const list = s.roomsByOrgId[evt.orgId];
            if (!list) return s;
            const room = list.find(r => r.id === evt.roomId);
            if (!room || (msg?.seq && msg.seq === room.lastMessageSeq)) return s;
            const nextRooms = list.map((r) => {
                if (r.id !== evt.roomId) return r;
                const updated = {
                    ...r,
                    unreadCount: shouldBumpUnread ? (r.unreadCount ?? 0) + 1 : (r.unreadCount ?? 0),
                    hasUnreadMention: r.hasUnreadMention || mentionsMe,
                };
                if (msg?.seq && msg.seq < (r.lastMessageSeq ?? 0)) return updated;
                return {
                    ...updated,
                    lastMessageSeq: msg?.seq ?? r.lastMessageSeq,
                    lastMessageAt: msg?.createdAt ?? evt.timestamp ?? Date.now(),
                    lastMessagePreview: msg?.body ? msg.body.slice(0, 120) : r.lastMessagePreview,
                    lastMessageSenderName: msg
                        ? (msg.senderKind === 'agent' ? `@${msg.senderHandle ?? 'agent'}` : msg.senderKind === 'system' ? null : msg.senderName)
                        : r.lastMessageSenderName,
                };
            });
            nextRooms.sort((a, b) => (b.lastMessageAt ?? b.createdAt) - (a.lastMessageAt ?? a.createdAt));
            const nextOrgs = shouldBumpUnread
                ? s.orgs.map((o) => o.id === evt.orgId ? { ...o, unreadCount: (o.unreadCount ?? 0) + 1 } : o)
                : s.orgs;
            return {
                roomsByOrgId: { ...s.roomsByOrgId, [evt.orgId]: nextRooms },
                orgs: nextOrgs,
            };
        });
    },
}));
