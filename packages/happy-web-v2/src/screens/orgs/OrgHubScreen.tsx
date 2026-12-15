import { Combobox } from '@/ui/Combobox';
import { BotDebug, reviewNote } from './CollaborationControls';
import { useOrgLevel } from './orgLevel';
import { OVERLAY_PRIORITY, useOverlayTurn } from '@/app/overlayQueue';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
    AlertTriangle,
    BookOpen,
    Building2,
    CheckCircle2,
    CheckSquare,
    Copy,
    ExternalLink,
    FolderKanban,
    Layers,
    MessageSquare,
    MoreHorizontal,
    PauseCircle,
    Pencil,
    PlayCircle,
    Plus,
    RefreshCw,
    Shield,
    ShieldAlert,
    Trash2,
    UserPlus,
    Users,
    X,
} from 'lucide-react';
import type {
    OrgAgentView,
    OrgInviteView,
    OrgMemberRole,
    OrgMemberView,
    OrgRoomBotReplyMode,
    OrgRoomDispatchView,
    OrgRoomDetailView,
    OrgRoomMentionTarget,
    OrgRoomSummaryView,
    OrgRoomVisibility,
    OrgSessionShareView,
    OrgSummaryView,
    OrgTeamIssuePriority,
    OrgTeamIssueView,
    OrgTeamSummaryView,
} from '@slopus/happy-wire';
import { useRootScrollLock } from '@/app/viewportVars';
import { SplitPeekPane } from '@/app/SplitPeekPane';
import { BackButton } from '@/app/BackButton';
import { useIsDesktop } from '@/app/useMediaQuery';
import { useTranslation } from '@/i18n/useTranslation';
import { useAllMachines, useLocalSettingMutable, storage } from '@/sync/storage';
import { type LiveRoom, type OrgRoomRealtimeEvent, mergeRoomHistory, reconcileRoomSnapshot, roomActivity } from '@/sync/orgRoomHelpers';
import { apiSocket } from '@/sync/apiSocket';
import { sync } from '@/sync/sync';
import { RoomInbox } from './RoomInbox';
import { useWorkspaceStore } from '@/sync/workspaceStore';
import { orgSessionPath, useWorkbenchTabsStore } from '@/sync/workbenchTabsStore';
import { getSessionName } from '@/utils/sessionUtils';
import {
    apiOrgs,
    OrgApiError,
    reduceOrgRoomEvent,
    subscribeOrgRoomEvents,
} from '@/sync/apiOrgs';
import { ActionContextMenu, Button, EmptyState, Input, Spinner, toast, type MenuItemDef } from '@/ui';
import { ProviderLogo } from '@/ui/ProviderLogo';
import { SelectMenu } from '@/ui/SelectMenu';
import { WorkspaceSwitcher } from '../sessions/WorkspaceSwitcher';
import { Modal } from '@/modal';
import { AgentPolicyWizardModal } from './AgentPolicyWizardModal';
import { OrgOnboardingGuide, isOrgOnboardingDismissed, markOrgOnboardingDismissed } from './OrgOnboardingGuide';
import { ContextDocsEditor } from './ContextDocsEditor';
import { CreateRoomModal } from './CreateRoomModal';
import { OrgRoomView } from './OrgRoomView';
import type { RoomDrafts } from './roomDrafts';
import { ShareDialog } from '@/screens/session/ShareDialog';
import { OrgTodosPanel } from './OrgTodosPanel';
import { TeamWorkspacePanel } from './TeamWorkspacePanel';
import { defaultIssueTeam, roomPath } from './orgWorkflow';
import { orgCopy } from './orgCopy';
import './orgs.css';

type HubTab = 'rooms' | 'todos' | 'teams' | 'people' | 'shared' | 'context' | 'security';

function normalizeHubTab(v: string | null): HubTab | null {
    if (v === 'handoffs' || v === 'todos') return 'todos';
    if (v === 'rooms' || v === 'teams' || v === 'people' || v === 'shared' || v === 'context' || v === 'security') return v;
    return null;
}

export function OrgHubScreen({ standalone = false }: { standalone?: boolean }) {
    useRootScrollLock();
    const { slug } = useParams();
    // A new organization owns a fresh set of members, dialogs and requests.
    const isDesktop = useIsDesktop();
    const hub = <OrgHub key={slug} standalone={standalone} />;
    if (!standalone) return hub;
    return (
        <div className="app-detail-body org-room-standalone" data-room-standalone>
            <div className="app-detail-primary">{hub}</div>
            {isDesktop && <SplitPeekPane orgSlug={slug} />}
        </div>
    );
}

function OrgHub({ standalone }: { standalone: boolean }) {
    const location = useLocation();
    const { slug = '', roomId: routeRoomId } = useParams();
    const [searchParams, setSearchParams] = useSearchParams();
    const navigate = useNavigate();
    const isDesktop = useIsDesktop();
    const { lang } = useTranslation();
    const c = orgCopy(lang);
    const myMachines = useAllMachines({ includeOffline: true });
    const sessionsById = storage((s) => s.sessions);
    const myAccountId = storage((s) => s.profile?.id ?? null);
    const myProfile = storage((s) => s.profile);

    const activeWorkspace = useWorkspaceStore((s) => s.activeWorkspace);
    const allOrgs = useWorkspaceStore((s) => s.orgs);
    const orgsSupported = useWorkspaceStore((s) => s.orgsSupported);
    const canCreateOrg = useWorkspaceStore((s) => s.canCreateOrg);
    const freezeByOrgId = useWorkspaceStore((s) => s.freezeByOrgId);
    const pendingAttentionByOrgId = useWorkspaceStore((s) => s.pendingAttentionByOrgId);
    const selectPersonal = useWorkspaceStore((s) => s.selectPersonal);
    const selectOrg = useWorkspaceStore((s) => s.selectOrg);

    const [org, setOrg] = useState<OrgSummaryView | null>(null);
    const [loading, setLoading] = useState(true);
    const level = useOrgLevel(myAccountId, org?.id);
    const [tab, setTab] = useState<HubTab>(() => standalone || routeRoomId ? 'rooms' : normalizeHubTab(searchParams.get('tab')) ?? 'todos');

    const [members, setMembers] = useState<OrgMemberView[]>([]);
    const [agents, setAgents] = useState<OrgAgentView[]>([]);
    const [teams, setTeams] = useState<OrgTeamSummaryView[]>([]);
    const [wizardOpen, setWizardOpen] = useState(false);
    const [wizardAgent, setWizardAgent] = useState<OrgAgentView | null>(null);
    const [askRequest, setAskRequest] = useState(0);
    const handoffId = tab === 'todos' ? searchParams.get('handoffId') : null;
    const [guideOpen, setGuideOpen] = useState(false);
    const [welcome, setWelcome] = useState(false);
    const guideTurn = useOverlayTurn(guideOpen, OVERLAY_PRIORITY.interaction);
    const guideAutoCheckedOrgRef = useRef<string | null>(null);
    const rooms = useWorkspaceStore(s => org ? s.roomsByOrgId[org.id] : undefined) ?? [];
    const [collapsed, setCollapsed] = useLocalSettingMutable('roomListCollapsed');
    const roomLayout = useRef<HTMLDivElement>(null);
    const [available, setAvailable] = useState(0);
    useLayoutEffect(() => {
        const node = roomLayout.current;
        if (!node || !standalone) return;
        const measure = () => setAvailable(node.clientWidth);
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(node);
        return () => observer.disconnect();
    }, [loading, org, standalone]);
    const split = standalone && available >= 660;
    const showList = split ? !collapsed || !routeRoomId : !routeRoomId && (standalone || !isDesktop);
    const [personShare, setPersonShare] = useState<{ org: string; session: string } | null>(null);
    const [sessionToShare, setSessionToShare] = useState('');
    const [sharing, setSharing] = useState(false);
    const [shares, setShares] = useState<OrgSessionShareView[]>([]);
    const [invites, setInvites] = useState<OrgInviteView[]>([]);

    const [previewId, setPreviewId] = useState<string | null>(null);
    const mobileRoomOpen = Boolean(routeRoomId);
    const selectedRoomId = tab === 'rooms' ? routeRoomId ?? (isDesktop && !standalone ? previewId : null) : null;
    const drafts = useRef<RoomDrafts>(new Map());
    const roomRequest = useRef(0);
    const readingSeq = useRef<number | null>(null);
    const refreshHistory = useRef(false);
    const currentRoom = useRef<string | null>(null);
    const duringFetch = useRef<OrgRoomRealtimeEvent[] | null>(null);
    const applyEvent = useCallback((evt: OrgRoomRealtimeEvent) => {
        if (evt.roomId !== currentRoom.current) return;
        duringFetch.current?.push(evt);
        setRoomDetail((prev) => reduceOrgRoomEvent(prev, evt));
    }, []);
    const orgRequest = useRef(0);
    const [loadError, setLoadError] = useState('');
    const [roomError, setRoomError] = useState<'access' | 'load' | null>(null);
    useLayoutEffect(() => {
        currentRoom.current = selectedRoomId;
        readingSeq.current = null;
        refreshHistory.current = false;
        setRoomError(null);
        setRoomDetail(null);
        setInitialUnreadSeq(null);
        setConvertMsg(null);
        return () => {
            currentRoom.current = null;
            roomRequest.current++;
            duringFetch.current = null;
        };
    }, [selectedRoomId]);
    useLayoutEffect(() => () => { orgRequest.current++; }, []);
    const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
    const [loadedRoom, setRoomDetail] = useState<LiveRoom | null>(null);
    const roomDetail = loadedRoom?.room.id === selectedRoomId && loadedRoom.room.orgId === org?.id ? loadedRoom : null;
    const [roomLoading, setRoomLoading] = useState(false);
    const [initialUnreadSeq, setInitialUnreadSeq] = useState<number | null>(null);
    const [loadedIssue, setLinkedIssue] = useState<OrgTeamIssueView | null>(null);
    const linkedIssue = loadedIssue?.id === roomDetail?.room.linkedIssueId ? loadedIssue : null;

    const [retryingDispatchId, setRetryingDispatchId] = useState<string | null>(null);
    const [cancellingDispatchId, setCancellingDispatchId] = useState<string | null>(null);
    const [quickRegistering, setQuickRegistering] = useState(false);
    const [quickDismissed, setQuickDismissed] = useState(false);
    const roomsRef = useRef<OrgRoomSummaryView[]>([]);
    roomsRef.current = rooms;

    // Create Room modal
    const [showNewRoom, setShowNewRoom] = useState(false);
    const [newRoomDefaultTeamId, setNewRoomDefaultTeamId] = useState<string | null>(null);
    const [creatingRoom, setCreatingRoom] = useState(false);

    // B-1042: 1-step Convert Message to Issue dialog
    const [convertMsg, setConvertMsg] = useState<{ id: string; body: string } | null>(null);
    const [convertTitle, setConvertTitle] = useState('');
    const [convertTeamId, setConvertTeamId] = useState('');
    const [convertPriority, setConvertPriority] = useState<OrgTeamIssuePriority>('medium');
    const [convertNewTeamName, setConvertNewTeamName] = useState('');
    const [convertNewTeamPrefix, setConvertNewTeamPrefix] = useState('ENG');
    const [convertingIssue, setConvertingIssue] = useState(false);

    // Admin member actions
    const [confirmRemoveMember, setConfirmRemoveMember] = useState<string | null>(null);
    const [svcAccountId, setSvcAccountId] = useState('');
    const [svcEmail, setSvcEmail] = useState('');
    const [backfilling, setBackfilling] = useState(false);

    const isAdmin = org?.role === 'owner' || org?.role === 'admin';
    const isOwner = org?.role === 'owner';
    const issueTeams = teams.filter((team) => team.myRole != null);

    const selectTab = useCallback((nextTab: HubTab, opts?: { team?: string | null; issue?: string; action?: 'ask'; handoffId?: string }) => {
        setAskRequest(previous => opts?.action === 'ask' ? previous + 1 : 0);
        if (!standalone) setTab(nextTab);
        setMobileMoreOpen(false);
        if (!slug) return;
        const params = new URLSearchParams();
        params.set('tab', nextTab);
        if (opts?.team) params.set('team', opts.team);
        if (opts?.issue) params.set('issue', opts.issue);
        if (opts?.handoffId) params.set('handoffId', opts.handoffId);
        const qs = params.toString();
        const target = `/org/${encodeURIComponent(slug)}${qs ? `?${qs}` : ''}`;
        if (routeRoomId) {
            navigate(target);
        } else {
            setSearchParams(params, { replace: true });
        }
    }, [slug, routeRoomId, navigate, setSearchParams, standalone]);

    const loadOrgData = useCallback(async (opts?: { silent?: boolean }) => {
        if (!slug) return;
        const request = ++orgRequest.current;
        if (!opts?.silent) setLoading(true);
        try {
            const { org: loaded } = await apiOrgs.getOrg(slug);
            const [mRes, aRes, rRes, sRes, tRes, secRes] = await Promise.all([
                apiOrgs.listMembers(loaded.id, loaded.role === 'owner' || loaded.role === 'admin'),
                apiOrgs.listAgents(loaded.id),
                apiOrgs.listRooms(loaded.id),
                standalone ? { shares: [] } : apiOrgs.listSharedSessions(loaded.id),
                apiOrgs.listTeams(loaded.id).catch(() => ({ teams: [] })),
                apiOrgs.getSecuritySettings(loaded.id).catch(() => null),
            ]);
            if (request !== orgRequest.current) return;
            setOrg(loaded);
            setLoadError('');
            setMembers(mRes.members);
            setAgents(aRes.agents);
            setShares(sRes.shares);
            setTeams(tRes.teams);
            useWorkspaceStore.getState().setOrgRooms(loaded.id, rRes.rooms);
            useWorkspaceStore.getState().setOrgAgents(loaded.id, aRes.agents);
            useWorkspaceStore.getState().setOrgTeams(loaded.id, tRes.teams);
            if (secRes) {
                useWorkspaceStore.getState().setOrgFreezeLocal(loaded.id, Boolean(secRes.security.freezeExternalHandoffs));
            }
            // Desktop may preview a read room. The mobile list never opens one,
            // and only explicit room routes can send a read receipt.
            setPreviewId((prev) => {
                const read = rRes.rooms.filter((r) => r.unreadCount === 0);
                return read.find((r) => r.id === prev)?.id ?? read[0]?.id ?? null;
            });
            if (!standalone && (loaded.role === 'owner' || loaded.role === 'admin')) {
                const iRes = await apiOrgs.listInvites(loaded.id);
                if (request === orgRequest.current) setInvites(iRes.invites);
            }
        } catch (err) {
            if (request !== orgRequest.current) return;
            const denied = err instanceof OrgApiError && (err.status === 403 || err.status === 404);
            const message = denied
                ? (c.zh ? '组织不存在或你不是该组织的成员。可向组织管理员索取邀请。' : 'Organization unavailable or membership required. Ask an administrator for an invitation.')
                : (c.zh ? '组织加载失败，稍后重试。' : 'Unable to load this organization. Try again.');
            if (denied) {
                setOrg(null);
                setRoomDetail(null);
                roomRequest.current++;
                duringFetch.current = null;
            }
            setLoadError(message);
            if (opts?.silent) toast.error(message);
        } finally {
            if (request === orgRequest.current) setLoading(false);
        }
    }, [slug, c.zh, standalone]);

    // Reset stale room state and keep Workspace Switcher in sync (even on mobile where Sidebar is unmounted)
    useEffect(() => {
        const ws = useWorkspaceStore.getState();
        if (!ws.loaded) void ws.loadOrgs();
        if (slug && !standalone) ws.syncFromPath(`/org/${encodeURIComponent(slug)}`);
    }, [slug, standalone]);

    useEffect(() => {
        void loadOrgData();
    }, [loadOrgData]);

    useEffect(() => {
        if (routeRoomId) {
            setTab('rooms');
        }
    }, [routeRoomId]);

    useEffect(() => {
        if (tab !== 'todos' || handoffId !== null) setAskRequest(0);
    }, [tab, handoffId]);

    // Sync ?tab=, ?newRoom=1, ?newAgent=1 shortcuts from OrgSidebarBody
    useEffect(() => {
        if (standalone) return;
        const qTab = normalizeHubTab(searchParams.get('tab'));
        if (qTab) {
            setTab(qTab);
        } else if (!routeRoomId && searchParams.get('tab') === null) {
            setTab('todos');
        }
        if (searchParams.get('newRoom') === '1') {
            setTab('rooms');
            setShowNewRoom(true);
            const next = new URLSearchParams(searchParams);
            next.delete('newRoom');
            next.set('tab', 'rooms');
            setSearchParams(next, { replace: true });
        }
        if (searchParams.get('newAgent') === '1') {
            setTab('people');
            setWizardAgent(null);
            setWizardOpen(true);
            const next = new URLSearchParams(searchParams);
            next.delete('newAgent');
            next.set('tab', 'people');
            setSearchParams(next, { replace: true });
        }
        if (searchParams.get('guide') === '1') {
            setWelcome(true);
            setGuideOpen(true);
        }
    }, [searchParams, setSearchParams, routeRoomId, standalone]);

    // Consume the successful join once, after permission-filtered rooms have loaded.
    useEffect(() => {
        if (standalone || loading || !org || routeRoomId || location.state?.joinedOrgId !== org.id) return;
        guideAutoCheckedOrgRef.current = org.id;
        setWelcome(true);
        setGuideOpen(true);
        navigate(location.pathname, { replace: true, state: null });
    }, [loading, org, location.state, location.pathname, navigate, routeRoomId, standalone]);

    // B-1047: Offer the tour in an empty workspace. Existing rooms remain directly accessible.
    useEffect(() => {
        if (standalone || loading || !org || !myAccountId || routeRoomId || handoffId !== null || (tab !== 'rooms' && tab !== 'todos') || guideAutoCheckedOrgRef.current === org.id) return;
        guideAutoCheckedOrgRef.current = org.id;
        if (!rooms.length && !isOrgOnboardingDismissed(org.id, myAccountId) && agents.filter((a) => a.ownerAccountId === myAccountId).length === 0) {
            setWelcome(true);
            setGuideOpen(true);
        }
    }, [loading, org, agents, rooms.length, myAccountId, routeRoomId, tab, standalone, handoffId]);

    // Load linked Issue metadata when opening an Issue War Room
    useEffect(() => {
        const issueId = roomDetail?.room.linkedIssueId ?? null;
        if (!org?.id || !issueId) {
            setLinkedIssue(null);
            return;
        }
        let sequence = 0;
        const refreshIssue = async () => {
            const request = ++sequence;
            try {
                const { issue } = await apiOrgs.getTeamIssueDetail(org.id, issueId);
                if (sequence === request) setLinkedIssue(issue);
            } catch { if (sequence === request) setLinkedIssue(null); }
        };
        void refreshIssue();
        let timer: ReturnType<typeof setTimeout> | undefined;
        const stop = subscribeOrgRoomEvents(evt => {
            if (evt.roomId !== roomDetail?.room.id || timer || (evt.kind !== 'dispatch' && evt.kind !== 'message')) return;
            timer = setTimeout(() => { timer = undefined; void refreshIssue(); }, 400);
        });
        return () => { sequence++; stop(); clearTimeout(timer); };
    }, [org?.id, roomDetail?.room.id, roomDetail?.room.linkedIssueId]);

    const markCurrentRoomRead = useCallback(async (rid: string, seq: number) => {
        if (!org || document.hidden || currentRoom.current !== rid) return;
        try {
            const { lastReadSeq } = await apiOrgs.markRoomRead(rid, seq);
            if (currentRoom.current === rid) useWorkspaceStore.getState().markRoomReadLocal(org.id, rid, lastReadSeq);
        } catch { /* next visit or reconnect retries the visible tail */ }
    }, [org]);

    const loadRoomDetail = useCallback(async (rid: string) => {
        if (!org || currentRoom.current !== rid) return;
        const request = ++roomRequest.current;
        const events: OrgRoomRealtimeEvent[] = [];
        duringFetch.current = events;
        setRoomError(null);
        setRoomLoading(true);
        try {
            const summary = roomsRef.current.find((r) => r.id === rid);
            const unreadBefore = summary?.unreadCount ?? 0;
            const detail = await apiOrgs.getRoom(rid, 100);
            if (request !== roomRequest.current || currentRoom.current !== rid) return;
            const refresh = refreshHistory.current;
            const at = readingSeq.current;
            // Revalidate the visible older page on resume. Drop other cached
            // pages, which may include messages recalled while disconnected.
            const older = refresh && at && at < (detail.messages[0]?.seq ?? 0)
                ? await apiOrgs.roomHistory(rid, Math.max(0, at - 26), 100)
                : null;
            if (request !== roomRequest.current || currentRoom.current !== rid) return;
            if (detail.room.orgId !== org.id || detail.room.id !== rid) throw new Error('Room outside workspace');
            // The snapshot may have been taken before a newer live frame or send receipt.
            refreshHistory.current = false;
            setRoomDetail(prev => {
                const prior = refresh && prev ? { ...prev, messages: [], issueLinks: [] } : prev;
                const snapshot = older ? mergeRoomHistory(detail, older) ?? detail : detail;
                return reconcileRoomSnapshot(snapshot, prior, events);
            });
            const lastSeq = detail.messages[detail.messages.length - 1]?.seq ?? detail.room.lastMessageSeq ?? 0;
            setInitialUnreadSeq(unreadBefore > 0 && lastSeq >= unreadBefore ? lastSeq - unreadBefore : null);
        } catch (error) {
            if (request !== roomRequest.current) return;
            const denied = error instanceof OrgApiError && (error.status === 403 || error.status === 404);
            if (denied) setRoomDetail(null);
            setRoomError(denied ? 'access' : 'load');
        } finally {
            if (request === roomRequest.current) {
                duringFetch.current = null;
                setRoomLoading(false);
            }
        }
    }, [org]);

    useEffect(() => {
        if (tab === 'rooms' && selectedRoomId) {
            void loadRoomDetail(selectedRoomId);
        }
    }, [tab, selectedRoomId, loadRoomDetail]);

    // Background tabs can have multiple Bots in flight. One completion cannot clear the others.
    const knownWork = useRef(new Map<string, OrgRoomDispatchView[]>());
    useEffect(() => {
        if (!roomDetail) return;
        const { room, activeDispatches } = roomDetail;
        knownWork.current.set(room.id, activeDispatches);
        useWorkbenchTabsStore.getState().setRoomLiveState(room.id, roomActivity(activeDispatches));
    }, [roomDetail]);

    // Real-time room updates from WS ephemeral events (canonical `evt.kind`)
    useEffect(() => {
        return subscribeOrgRoomEvents((evt) => {
            if (org && evt.orgId !== org.id) return;
            if (evt.roomId !== selectedRoomId && evt.kind === 'dispatch' && evt.payload && typeof evt.payload === 'object') {
                const d = evt.payload as OrgRoomDispatchView;
                const rest = (knownWork.current.get(evt.roomId) ?? []).filter(item => item.id !== d.id);
                const active = d.status === 'completed' ? rest : [...rest, d];
                knownWork.current.set(evt.roomId, active);
                useWorkbenchTabsStore.getState().setRoomLiveState(evt.roomId, roomActivity(active));
            }
            if (evt.roomId === selectedRoomId && tab === 'rooms') {
                if (evt.kind === 'participant') {
                    const p = evt.payload && typeof evt.payload === 'object' ? (evt.payload as { action?: string }) : null;
                    if (p?.action === 'bound') {
                        applyEvent(evt);
                    } else {
                        void loadRoomDetail(evt.roomId);
                    }
                    return;
                }
                applyEvent(evt);
            }
        });
    }, [org, selectedRoomId, tab, loadRoomDetail, applyEvent]);

    // B-1046: Re-sync active room & org list after WebSocket reconnect or tab resume so missed ephemeral frames are recovered.
    useEffect(() => {
        const recover = () => {
            // A fresh org snapshot triggers the detail effect above. Wait for
            // the room list first so it cannot overwrite a newer read receipt.
            refreshHistory.current = true;
            void loadOrgData({ silent: true });
        };
        const offReconnected = apiSocket.onReconnected(recover);
        const offResume = sync.onResume(recover);
        return () => {
            offReconnected();
            offResume();
        };
    }, [loadOrgData]);

    const applyDispatch = (dispatch: OrgRoomDispatchView) => {
        applyEvent({ type: 'org-room-event', orgId: dispatch.orgId, roomId: dispatch.roomId, kind: 'dispatch', payload: dispatch });
    };

    const handleSendMessage = async (
        body: string,
        replyToMessageId?: string,
        mentionTargets?: OrgRoomMentionTarget[],
    ) => {
        if (!body || !selectedRoomId) return;
        try {
            const res = await apiOrgs.postRoomMessage(selectedRoomId, body, replyToMessageId, mentionTargets);
            if (org) {
                applyEvent({ type: 'org-room-event', orgId: org.id, roomId: selectedRoomId, kind: 'message', payload: res.message });
                res.dispatches.forEach(applyDispatch);
            }
            // Keep sidebar preview & timestamp live immediately
            if (org) {
                const updatedRooms = roomsRef.current.map((r) => r.id === selectedRoomId
                    ? {
                        ...r,
                        lastMessageAt: res.message.createdAt,
                        lastMessagePreview: res.message.body.slice(0, 120),
                        lastMessageSenderName: res.message.senderName,
                    }
                    : r);
                useWorkspaceStore.getState().setOrgRooms(org.id, updatedRooms);
            }
        } catch (err) {
            toast.error(err instanceof OrgApiError ? err.code : (c.zh ? '发送失败' : 'Failed to send'));
            throw err;
        }
    };

    const addHistory = useCallback((page: OrgRoomDetailView) => {
        setRoomDetail(current => mergeRoomHistory(current, page));
    }, []);

    const handleToggleReaction = async (messageId: string, emoji: string) => {
        if (!selectedRoomId) return;
        try {
            const res = await apiOrgs.toggleRoomMessageReaction(selectedRoomId, messageId, emoji);
            setRoomDetail((prev) => {
                if (!prev || prev.room.id !== selectedRoomId) return prev;
                return {
                    ...prev,
                    messages: prev.messages.map((m) => m.id === res.messageId ? { ...m, reactions: res.reactions } : m),
                };
            });
        } catch (err) {
            toast.error(err instanceof OrgApiError ? err.code : (c.zh ? '表态失败' : 'Reaction failed'));
        }
    };

    const handleRecallMessage = async (messageId: string) => {
        if (!selectedRoomId) return;
        try {
            const { message } = await apiOrgs.recallRoomMessage(selectedRoomId, messageId);
            let nextPreview: string | null = null;
            let nextSender: string | null = null;
            let nextAt: number | null = null;
            setRoomDetail((prev) => {
                if (!prev || prev.room.id !== selectedRoomId) return prev;
                const nextMessages = prev.messages.map((m) => m.id === message.id ? message : m);
                const latestActive = [...nextMessages].reverse().find((m) => !m.deletedAt);
                nextPreview = latestActive ? latestActive.body.slice(0, 120) : null;
                nextSender = latestActive
                    ? (latestActive.senderKind === 'agent' ? `@${latestActive.senderHandle ?? 'agent'}` : latestActive.senderKind === 'system' ? null : latestActive.senderName)
                    : null;
                nextAt = latestActive?.createdAt ?? null;
                return {
                    ...prev,
                    messages: nextMessages,
                };
            });
            if (org) {
                const updatedRooms = roomsRef.current.map((r) => r.id === selectedRoomId
                    ? {
                        ...r,
                        lastMessagePreview: nextPreview,
                        lastMessageSenderName: nextSender,
                        lastMessageAt: nextAt,
                    }
                    : r);
                useWorkspaceStore.getState().setOrgRooms(org.id, updatedRooms);
            }
            toast.success(c.zh ? '已撤回消息' : 'Message recalled');
        } catch (err) {
            toast.error(err instanceof OrgApiError ? err.code : (c.zh ? '撤回失败' : 'Failed to recall'));
        }
    };

    const handlePinMessage = async (messageId: string | null) => {
        if (!selectedRoomId) return;
        try {
            const { pinnedMessage } = await apiOrgs.pinRoomMessage(selectedRoomId, messageId);
            setRoomDetail((prev) => prev && prev.room.id === selectedRoomId ? { ...prev, pinnedMessage } : prev);
            toast.success(pinnedMessage ? (c.zh ? '已置顶到群顶' : 'Message pinned') : (c.zh ? '已取消置顶' : 'Message unpinned'));
        } catch (err) {
            toast.error(err instanceof OrgApiError ? err.code : (c.zh ? '置顶操作失败' : 'Failed to update pin'));
        }
    };

    const handleSaveMessageToContext = async (messageId: string) => {
        if (!selectedRoomId || !org) return;
        try {
            const res = await apiOrgs.saveRoomMessageToContext(selectedRoomId, messageId);
            toast.show(
                c.zh ? `已沉淀到组织上下文「${res.title}」(v${res.version})` : `Saved to Org Context "${res.title}" (v${res.version})`,
                'success',
                {
                    button: {
                        label: c.zh ? '查看上下文' : 'Open context',
                        onClick: () => navigate(`/org/${encodeURIComponent(org.slug)}?tab=context`),
                    },
                },
            );
        } catch (err) {
            toast.error(err instanceof OrgApiError ? err.code : (c.zh ? '沉淀失败' : 'Failed to save to context'));
        }
    };

    const handleBatchInviteToRoom = async (selection: { accountIds: string[]; agentIds: string[] }) => {
        if (!selectedRoomId) throw new Error('no_room');
        const res = await apiOrgs.addRoomParticipantsBatch(selectedRoomId, selection);
        await loadRoomDetail(selectedRoomId);
        const total = res.addedHumans + res.addedAgents;
        toast.success(c.zh ? `已添加 ${total} 位参与者` : `Added ${total} participant(s)`);
    };

    const handleUpdateRoom = async (input: {
        name?: string;
        description?: string | null;
        avatarUrl?: string | null;
        avatarEmoji?: string | null;
        avatarColor?: string | null;
        botReplyMode?: OrgRoomBotReplyMode;
    }) => {
        if (!selectedRoomId) throw new Error('no_room');
        const { room } = await apiOrgs.updateRoom(selectedRoomId, input);
        const patch = {
            name: room.name,
            description: room.description,
            avatarUrl: room.avatarUrl ?? null,
            avatarEmoji: room.avatarEmoji ?? null,
            avatarColor: room.avatarColor ?? null,
            ...(room.botReplyMode ? { botReplyMode: room.botReplyMode } : {}),
        };
        setRoomDetail((prev) => prev && prev.room.id === selectedRoomId
            ? { ...prev, room: { ...prev.room, ...patch } }
            : prev);
        const nextRooms = roomsRef.current.map((r) => r.id === selectedRoomId ? { ...r, ...patch } : r);
        if (org) useWorkspaceStore.getState().setOrgRooms(org.id, nextRooms);
        toast.success(c.zh ? '已更新群聊信息' : 'Room info updated');
    };

    const handleRemoveParticipant = async (participantId: string) => {
        if (!selectedRoomId) throw new Error('no_room');
        await apiOrgs.removeRoomParticipant(selectedRoomId, participantId);
        await loadRoomDetail(selectedRoomId);
        toast.success(c.removedParticipant);
    };

    const handleRetryDispatch = async (dispatchId: string, handle: string) => {
        if (!selectedRoomId || retryingDispatchId) return;
        setRetryingDispatchId(dispatchId);
        try {
            const { dispatch } = await apiOrgs.retryRoomDispatch(selectedRoomId, dispatchId);
            applyDispatch(dispatch);
            toast.success(c.retriedDispatch(handle));
        } catch (err) {
            toast.error(err instanceof OrgApiError ? err.code : (c.zh ? '重试失败' : 'Retry failed'));
        } finally {
            setRetryingDispatchId(null);
        }
    };

    const handleCancelDispatch = async (dispatchId: string, handle: string) => {
        if (!selectedRoomId || cancellingDispatchId) return;
        setCancellingDispatchId(dispatchId);
        try {
            const { dispatch } = await apiOrgs.cancelRoomDispatch(selectedRoomId, dispatchId);
            applyDispatch(dispatch);
            toast.success(c.cancelledDispatch(handle));
        } catch (err) {
            toast.error(err instanceof OrgApiError ? err.code : (c.zh ? '停止失败' : 'Failed to stop'));
        } finally {
            setCancellingDispatchId(null);
        }
    };

    const firstOnlineMachine = useMemo(
        () => myMachines.find((m) => m.active) ?? myMachines[0] ?? null,
        [myMachines],
    );
    const myRegisteredAgentsCount = useMemo(
        () => myAccountId ? agents.filter((a) => a.ownerAccountId === myAccountId && a.enabled).length : 0,
        [agents, myAccountId],
    );
    const suggestedQuickHandle = useMemo(() => {
        const base = (myProfile?.username || myProfile?.firstName || firstOnlineMachine?.metadata?.host || 'my')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-|-$/g, '')
            .slice(0, 18) || 'my';
        return `${base}-bot`;
    }, [myProfile, firstOnlineMachine]);

    const handleQuickRegisterAgent = async () => {
        if (!org || !firstOnlineMachine || quickRegistering) return;
        setQuickRegistering(true);
        try {
            const hostLabel = firstOnlineMachine.metadata?.displayName || firstOnlineMachine.metadata?.host || firstOnlineMachine.id;
            const { agent } = await apiOrgs.createAgent(org.id, {
                handle: suggestedQuickHandle,
                displayName: `${hostLabel} Agent`,
                harness: 'claude',
                machineIds: [firstOnlineMachine.id],
                offlinePolicy: 'fallback',
                permissionTier: 'readonly', callerScope: 'org_members', acceptMode: 'owner_approve_first', policyConfigured: true,
            });
            const nextAgents = [...agents, agent];
            setAgents(nextAgents);
            useWorkspaceStore.getState().setOrgAgents(org.id, nextAgents);
            toast.success(c.zh ? `已一键注册 @${agent.handle}` : `Registered @${agent.handle}`);
        } catch (err) {
            toast.error(err instanceof OrgApiError ? err.code : (c.zh ? '注册失败' : 'Registration failed'));
        } finally {
            setQuickRegistering(false);
        }
    };

    const handleCreateRoom = async (input: {
        name: string;
        description?: string;
        visibility: OrgRoomVisibility;
        botReplyMode?: OrgRoomBotReplyMode;
        teamId?: string | null;
        memberAccountIds: string[];
        agentIds: string[];
    }) => {
        if (!org || !input.name.trim() || creatingRoom) return;
        setCreatingRoom(true);
        try {
            const { room } = await apiOrgs.createRoom(org.id, {
                name: input.name.trim(),
                description: input.description?.trim() || undefined,
                visibility: input.visibility,
                ...(input.botReplyMode ? { botReplyMode: input.botReplyMode } : {}),
                ...(input.teamId ? { teamId: input.teamId } : {}),
                memberAccountIds: input.memberAccountIds,
                agentIds: input.agentIds,
            });
            const nextRooms = [room, ...rooms];
            useWorkspaceStore.getState().setOrgRooms(org.id, nextRooms);
            setShowNewRoom(false);
            setNewRoomDefaultTeamId(null);
            navigate(roomPath(org.slug, room.id) + (standalone ? '/standalone' : ''));
            toast.success(c.zh ? `已创建群聊 ${room.name}` : `Created #${room.name}`);
        } catch (err) {
            toast.error(err instanceof OrgApiError ? err.code : (c.zh ? '创建群聊失败' : 'Failed to create room'));
        } finally {
            setCreatingRoom(false);
        }
    };

    const handleDecideAgentApproval = async (agent: OrgAgentView, decision: 'approve' | 'reject') => {
        if (!org) return;
        try {
            await apiOrgs.decideAgentPendingConfig(org.id, agent.id, decision);
            toast.success(decision === 'approve'
                ? (c.zh ? `已批准 @${agent.handle} 的配置变更` : `Approved @${agent.handle}`)
                : (c.zh ? `已驳回 @${agent.handle} 的配置变更` : `Rejected @${agent.handle}`));
            await loadOrgData();
        } catch (err) {
            toast.error(err instanceof OrgApiError ? err.code : (c.zh ? '审批失败' : 'Approval failed'));
        }
    };

    const handleReviewLinkedIssue = async (decision: 'approve' | 'request_changes') => {
        if (!org || !linkedIssue) return;
        try {
            const note = decision === 'request_changes' ? await reviewNote(c.zh) : undefined;
            if (decision === 'request_changes' && !note?.trim()) return;
            const { issue } = await apiOrgs.reviewTeamIssue(org.id, linkedIssue.id, { decision, note: note?.trim(), expectedUpdatedAt: linkedIssue.updatedAt });
            setLinkedIssue(issue);
            toast.success(decision === 'approve'
                ? (c.zh ? `已验收通过 ${issue.issueKey}` : `Approved ${issue.issueKey}`)
                : (c.zh ? `已退回修改 ${issue.issueKey}` : `Requested changes on ${issue.issueKey}`));
            await loadOrgData();
        } catch (err) {
            toast.error(err instanceof OrgApiError ? err.code : (c.zh ? '验收操作失败' : 'Review failed'));
        }
    };

    const handleChangeMemberRole = async (targetAccountId: string, role: OrgMemberRole) => {
        if (!org) return;
        try {
            const { member } = await apiOrgs.updateMember(org.id, targetAccountId, { role });
            setMembers(prev => prev.map(m => m.accountId === targetAccountId ? member : m));
            toast.success(c.zh ? '已更新成员角色' : 'Updated member role');
        } catch (err) {
            toast.error(err instanceof OrgApiError ? err.code : (c.zh ? '更新角色失败' : 'Failed to update role'));
        }
    };

    const handleRemoveMember = async (targetAccountId: string) => {
        if (!org) return;
        try {
            await apiOrgs.updateMember(org.id, targetAccountId, { status: 'removed' });
            setMembers(prev => prev.filter(m => m.accountId !== targetAccountId));
            setConfirmRemoveMember(null);
            toast.success(c.zh ? '已移除成员' : 'Member removed');
        } catch (err) {
            toast.error(err instanceof OrgApiError ? err.code : (c.zh ? '移除失败' : 'Failed to remove member'));
        }
    };

    const handleBackfill = async () => {
        if (!org || backfilling) return;
        setBackfilling(true);
        try {
            const res = await apiOrgs.backfillDomains(org.id);
            toast.success(c.zh ? `按域名补录完成：新增 ${res.added} 人，跳过 ${res.skipped} 人` : `Backfill complete: added ${res.added}, skipped ${res.skipped}`);
            await loadOrgData();
        } catch (err) {
            toast.error(err instanceof OrgApiError ? err.code : (c.zh ? '补录失败' : 'Backfill failed'));
        } finally {
            setBackfilling(false);
        }
    };

    const handleCreateInvite = async () => {
        if (!org) return;
        try {
            const { invite } = await apiOrgs.createInvite(org.id, { role: 'member', expiresInHours: 168 });
            setInvites(prev => [invite, ...prev]);
            const url = `${window.location.origin}/join/${org.slug}?invite=${invite.code}`;
            void navigator.clipboard?.writeText(url);
            toast.success(c.zh ? '已生成邀请链接并复制到剪贴板' : 'Invite link created & copied');
        } catch (err) {
            toast.error(err instanceof OrgApiError ? err.code : (c.zh ? '创建邀请失败' : 'Failed to create invite'));
        }
    };

    const handleAddServiceMember = async () => {
        if (!org || !svcAccountId.trim()) return;
        try {
            await apiOrgs.addServiceMember(org.id, {
                accountId: svcAccountId.trim(),
                verifiedEmail: svcEmail.trim() || undefined,
            });
            setSvcAccountId('');
            setSvcEmail('');
            await loadOrgData();
            toast.success(c.zh ? '已添加服务账号成员' : 'Service account added');
        } catch (err) {
            toast.error(err instanceof OrgApiError ? err.code : (c.zh ? '添加失败' : 'Failed to add service account'));
        }
    };

    const openConvertMessageToIssue = (messageId: string, body: string) => {
        const firstLine = body.replace(/\s+/g, ' ').trim().slice(0, 100);
        setConvertMsg({ id: messageId, body });
        setConvertTitle(firstLine || (c.zh ? '来自群聊的需求' : 'Issue from room message'));
        setConvertTeamId(defaultIssueTeam(issueTeams, roomDetail?.room.teamId));
        setConvertPriority('medium');
        setConvertNewTeamName('');
        setConvertNewTeamPrefix('ENG');
    };

    const submitConvertMessageToIssue = async () => {
        if (!selectedRoomId || !org || !convertMsg || convertingIssue) return;
        setConvertingIssue(true);
        try {
            let targetTeamId = convertTeamId;
            if (issueTeams.length && !issueTeams.some((team) => team.id === targetTeamId)) return;
            if (!targetTeamId) {
                const name = convertNewTeamName.trim();
                if (!name) {
                    toast.error(c.zh ? '请输入新 Team 名称' : 'Enter a team name');
                    setConvertingIssue(false);
                    return;
                }
                const prefix = (convertNewTeamPrefix.trim() || 'ENG').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6) || 'ENG';
                const rawSlug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
                const slugVal = rawSlug.length >= 2 ? rawSlug : `team-${Math.random().toString(36).slice(2, 6)}`;
                const { team } = await apiOrgs.createTeam(org.id, { name, slug: slugVal, keyPrefix: prefix });
                targetTeamId = team.id;
                setConvertTeamId(team.id);
                const nextTeams = [...teams, team];
                setTeams(nextTeams);
                useWorkspaceStore.getState().setOrgTeams(org.id, nextTeams);
            }
            const { issue } = await apiOrgs.convertRoomMessageToIssue(selectedRoomId, convertMsg.id, {
                teamId: targetTeamId,
                title: convertTitle.trim() || undefined,
                priority: convertPriority,
            });
            setRoomDetail(current => {
                if (!current || current.room.id !== selectedRoomId) return current;
                const link = { id: issue.id, teamId: issue.teamId, issueKey: issue.issueKey, sourceMessageId: convertMsg.id };
                return { ...current, issueLinks: [...(current.issueLinks ?? []), link] };
            });
            setConvertMsg(null);
            toast.show(
                c.zh ? `已转为团队 Issue ${issue.issueKey}` : `Converted to Team Issue ${issue.issueKey}`,
                'success',
                {
                    button: {
                        label: c.zh ? `查看 ${issue.issueKey}` : `Open ${issue.issueKey}`,
                        onClick: () => navigate(`/org/${encodeURIComponent(org.slug)}?tab=teams&team=${encodeURIComponent(issue.teamId)}&issue=${encodeURIComponent(issue.id)}`),
                    },
                },
            );
        } catch (err) {
            toast.error(err instanceof OrgApiError ? err.code : (c.zh ? '转为 Issue 失败' : 'Failed to convert to Issue'));
        } finally {
            setConvertingIssue(false);
        }
    };

    const copyJoinLink = () => {
        if (!org) return;
        const url = `${window.location.origin}/join/${org.slug}`;
        void navigator.clipboard?.writeText(url);
        toast.success(c.copiedJoinLink(url));
    };

    if (!loading && !org && loadError) {
        return <div className="org-page"><EmptyState
            title={c.zh ? '无法打开组织' : 'Cannot open organization'}
            description={loadError}
            actions={<>
                <Button onClick={() => void loadOrgData()}>{c.zh ? '重试' : 'Retry'}</Button>
                <Button onClick={() => navigate('/orgs')}>{c.zh ? '查看组织' : 'Organizations'}</Button>
            </>}
        /></div>;
    }
    if (loading || !org) {
        return (
            <div className="org-page">
                <div className="org-page-inner"><div className="org-center-spinner"><Spinner /></div></div>
            </div>
        );
    }

    const channels = rooms.filter(r => !r.kind || r.kind === 'channel');
    const firstChannel = channels.find(r => r.visibility === 'org') ?? channels[0];
    const totalRoomUnread = rooms.reduce((sum, r) => sum + (r.unreadCount ?? 0), 0);
    const pendingAttention = pendingAttentionByOrgId[org.id] ?? 0;
    const isOrgFrozen = Boolean(freezeByOrgId[org.id]);
    const showQuickAgentBanner = !quickDismissed && firstOnlineMachine !== null && myRegisteredAgentsCount === 0;
    const quickAgentHostLabel = firstOnlineMachine?.metadata?.displayName || firstOnlineMachine?.metadata?.host || firstOnlineMachine?.id || '';
    const shareable = tab === 'shared' ? Object.values(sessionsById).filter(s =>
        !s.share && !s.archivedAt && !s.legacyKey && !shares.some(item => item.sessionId === s.id)
    ).sort((a, b) => b.updatedAt - a.updatedAt) : [];
    const shareTarget = shareable.find(s => s.id === sessionToShare);
    const isRoomsTab = tab === 'rooms';
    const isContextTab = tab === 'context';
    const isMobileInsideRoom = !isDesktop && isRoomsTab && mobileRoomOpen && Boolean(selectedRoomId);
    const myDisplayName =
        [myProfile?.firstName, myProfile?.lastName].filter(Boolean).join(' ').trim() ||
        myProfile?.username ||
        members.find((m) => m.accountId === myAccountId)?.displayName ||
        '';
    const isMoreTab = (level.team && tab === 'people') || (level.rooms && tab === 'shared') || tab === 'context' || tab === 'security';
    const orgAttentionTotal = allOrgs.reduce((acc, o) => acc + (o.unreadCount ?? 0), 0);

    return (
        <div
            className={`org-page ${isRoomsTab ? 'org-page--fixed org-page--im' : isContextTab ? 'org-page--fixed' : ''}`}
            data-org-mobile={!isDesktop ? '1' : undefined}
        >
            {/* B-1042: Global Org Freeze Banner across ALL tabs including Rooms */}
            {isOrgFrozen && (
                <div className="org-freeze-banner" data-org-freeze-banner>
                    <span className="org-row-title">
                        <AlertTriangle size={14} />
                        <span>
                            {c.zh
                                ? '组织已开启全局熔断：所有外部 Bot 派发、认领与交接已暂停。'
                                : 'Organization Kill Switch active: all external bot triggers and handoffs are frozen.'}
                        </span>
                    </span>
                    {isAdmin && tab !== 'security' && (
                        <Button variant="secondary" size="sm" onClick={() => selectTab('security')}>
                            {c.zh ? '前往解冻' : 'Manage'}
                        </Button>
                    )}
                </div>
            )}

            {/* B-1042: Mobile Top Workspace Bar (hidden when inside an open Room so chat gets 100% height) */}
            {!standalone && !isDesktop && !isMobileInsideRoom && (
                <div className="org-mobile-top-ws" data-org-mobile-top-ws>
                    <WorkspaceSwitcher
                        activeWorkspace={activeWorkspace.kind === 'org' ? activeWorkspace : { kind: 'org', slug: org.slug }}
                        orgs={allOrgs.length > 0 ? allOrgs : [org]}
                        orgsSupported={orgsSupported || true}
                        canCreateOrg={canCreateOrg}
                        orgAttention={orgAttentionTotal}
                        onSelectPersonal={() => { selectPersonal(); navigate('/'); }}
                        onSelectOrg={(nextSlug) => { selectOrg(nextSlug); navigate(`/org/${encodeURIComponent(nextSlug)}`); }}
                        onOpenOrgsList={() => navigate('/orgs')}
                        onCreateOrg={() => navigate('/orgs?new=1')}
                        onOpenHelp={() => navigate('/help')}
                    />
                    <div className="org-actions">
                        {isRoomsTab ? (
                            <Button variant="secondary" size="sm" onClick={() => setShowNewRoom(true)}>
                                <Plus size={14} /> {c.newRoom}
                            </Button>
                        ) : (
                            <Button variant="ghost" size="sm" onClick={copyJoinLink}>
                                <Copy size={13} /> {c.zh ? '邀请' : 'Invite'}
                            </Button>
                        )}
                    </div>
                </div>
            )}

            {/* B-1047: Interactive Org Onboarding Walkthrough */}
            {guideOpen && guideTurn && (
                <OrgOnboardingGuide
                    zh={c.zh}
                    orgName={org.name}
                    hasMyBot={myRegisteredAgentsCount > 0}
                    welcome={welcome}
                    role={org.role}
                    onOpenPeople={() => selectTab('people')}
                    onOpenShared={() => selectTab('shared')}
                    onEnableRooms={() => { if (!level.rooms) level.change('rooms'); selectTab('rooms'); }}
                    onEnableTeam={() => { level.change('team'); selectTab('teams'); }}
                    hasRooms={!!firstChannel}
                    firstRoomName={firstChannel?.name ?? null}
                    onClose={(dismissed) => {
                        if (dismissed && myAccountId) markOrgOnboardingDismissed(org.id, myAccountId);
                        setGuideOpen(false);
                        setWelcome(false);
                        if (searchParams.get('guide')) {
                            const next = new URLSearchParams(searchParams);
                            next.delete('guide');
                            setSearchParams(next, { replace: true });
                        }
                    }}
                    onOpenBotWizard={() => { setWizardAgent(null); setWizardOpen(true); }}
                    onOpenRoom={() => {
                        const first = firstChannel;
                        if (first) {
                            setTab('rooms');
                            navigate(`/org/${encodeURIComponent(org.slug)}/rooms/${encodeURIComponent(first.id)}`);
                        }
                    }}
                    onCreateRoom={() => setShowNewRoom(true)}
                    onOpenTodos={() => selectTab('todos')}
                    onAsk={() => selectTab('todos', { action: 'ask' })}
                />
            )}

            {wizardOpen && (
                <AgentPolicyWizardModal
                    orgId={org.id}
                    zh={c.zh}
                    editingAgent={wizardAgent}
                    teams={teams}
                    myMachines={myMachines}
                    onClose={() => { setWizardOpen(false); setWizardAgent(null); }}
                    onSaved={() => loadOrgData({ silent: true })}
                />
            )}

            {/* B-1042: 1-Step Convert Room Message to Team Issue Dialog */}
            {convertMsg && (
                <div className="org-modal-backdrop" onClick={() => !convertingIssue && setConvertMsg(null)}>
                    <div className="org-modal org-wizard-modal" style={{ maxWidth: 460 }} data-convert-issue-modal onClick={(e) => e.stopPropagation()}>
                        <div className="org-modal-head">
                            <span className="org-wizard-title-row">
                                <Layers size={15} />
                                <strong>{c.zh ? '转为团队 Issue' : 'Convert to Team Issue'}</strong>
                            </span>
                            <button type="button" className="org-icon-btn" onClick={() => setConvertMsg(null)} aria-label={c.cancel}>
                                <X size={15} />
                            </button>
                        </div>
                        <div className="org-wizard-body">
                            <div className="org-field">
                                <label className="org-field-label">{c.zh ? 'Issue 标题' : 'Issue title'}</label>
                                <Input
                                    value={convertTitle}
                                    onChange={(e) => setConvertTitle(e.target.value)}
                                    placeholder={c.zh ? '一句话描述需求' : 'Short summary'}
                                />
                            </div>
                            <div className="org-muted">{c.zh ? '原消息会复制到 Issue，接收团队的成员都能看到。' : 'The receiving team will see a copy of this message.'}</div>
                            {issueTeams.length > 0 ? (
                                <div className="org-form-grid">
                                    <div className="org-field">
                                        <label className="org-field-label">{c.zh ? '归属 Team' : 'Target Team'}</label>
                                        <SelectMenu
                                            value={convertTeamId}
                                            placeholder={c.zh ? '选择接收原消息的团队' : 'Choose a team to receive the message'}
                                            label={c.zh ? '归属 Team' : 'Target Team'}
                                            options={issueTeams.map((t) => ({ value: t.id, label: `${t.keyPrefix} · ${t.name}` }))}
                                            onChange={(v) => setConvertTeamId(v)}
                                        />
                                    </div>
                                    <div className="org-field">
                                        <label className="org-field-label">{c.zh ? '优先级' : 'Priority'}</label>
                                        <SelectMenu<OrgTeamIssuePriority>
                                            value={convertPriority}
                                            label={c.zh ? '优先级' : 'Priority'}
                                            options={[
                                                { value: 'urgent', label: c.zh ? 'P0 紧急' : 'P0 Urgent' },
                                                { value: 'high', label: c.zh ? 'P1 高' : 'P1 High' },
                                                { value: 'medium', label: c.zh ? 'P2 中' : 'P2 Medium' },
                                                { value: 'low', label: c.zh ? 'P3 低' : 'P3 Low' },
                                            ]}
                                            onChange={(v) => setConvertPriority(v)}
                                        />
                                    </div>
                                </div>
                            ) : (
                                <div className="org-stack">
                                    <div className="org-muted">
                                        {c.zh ? '你还没有可提交的团队。填写名称即可新建团队并转为 Issue。' : 'Create a team to receive this issue.'}
                                    </div>
                                    <div className="org-form-grid">
                                        <div className="org-field">
                                            <label className="org-field-label">{c.zh ? '新 Team 名称' : 'New Team name'}</label>
                                            <Input
                                                value={convertNewTeamName}
                                                onChange={(e) => setConvertNewTeamName(e.target.value)}
                                                placeholder={c.zh ? '如 基础设施组' : 'e.g. Platform'}
                                            />
                                        </div>
                                        <div className="org-field">
                                            <label className="org-field-label">{c.zh ? '编号前缀' : 'Key prefix'}</label>
                                            <Input
                                                value={convertNewTeamPrefix}
                                                onChange={(e) => setConvertNewTeamPrefix(e.target.value.toUpperCase())}
                                                placeholder="INF"
                                            />
                                        </div>
                                    </div>
                                </div>
                            )}
                            <div className="org-actions" style={{ justifyContent: 'flex-end' }}>
                                <Button variant="ghost" size="sm" onClick={() => setConvertMsg(null)} disabled={convertingIssue}>
                                    {c.cancel}
                                </Button>
                                <Button variant="primary" size="sm" data-convert-issue-submit onClick={() => void submitConvertMessageToIssue()} disabled={convertingIssue || (issueTeams.length > 0 && !issueTeams.some((t) => t.id === convertTeamId))}>
                                    {convertingIssue ? c.saving : (c.zh ? '创建 Issue' : 'Create Issue')}
                                </Button>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* B-1038/B-1044: Feishu Dual-Pane Create Room Modal (smart auto-name + batch invite + team isolation) */}
            {showNewRoom && (
                <CreateRoomModal
                    zh={c.zh}
                    myAccountId={myAccountId}
                    myDisplayName={myDisplayName}
                    members={members}
                    agents={agents}
                    teams={teams}
                    defaultTeamId={newRoomDefaultTeamId}
                    submitting={creatingRoom}
                    onClose={() => { setShowNewRoom(false); setNewRoomDefaultTeamId(null); }}
                    onCreate={handleCreateRoom}
                />
            )}

            {/* TAB 1: FULL-BLEED FEISHU-STYLE MIXED HUMAN x AGENT ROOMS (NO outer org header!) */}
            {isRoomsTab ? (
                <div ref={roomLayout}
                    className={`org-rooms-layout org-rooms-layout--bleed ${mobileRoomOpen && selectedRoomId ? 'org-rooms-layout--room-open' : ''}`}
                    data-show-list={showList} data-room-split={split}>
                    {(standalone || !isDesktop) && (
                        <RoomInbox rooms={rooms} name={org.name} slug={org.slug} drafts={drafts.current}
                            zh={c.zh} activeId={routeRoomId} available={available} split={split}
                            standalone={standalone} onNew={() => setShowNewRoom(true)} onCollapse={() => setCollapsed(true)} />
                    )}

                    <OrgRoomView
                        key={selectedRoomId ?? 'list'}
                        drafts={drafts.current}
                        canEditReplyMode={isAdmin || teams.some((t) => t.id === roomDetail?.room.teamId && t.myRole === 'lead')}
                        roomError={roomError}
                        onRetryRoom={() => { if (selectedRoomId) void loadRoomDetail(selectedRoomId); }}
                        c={c}
                        orgSlug={org.slug}
                        orgName={org.name}
                        roomDetail={roomDetail}
                        roomLoading={roomLoading}
                        selectedRoomId={selectedRoomId}
                        initialUnreadSeq={initialUnreadSeq}
                        readingSeq={readingSeq}
                        onReadThrough={routeRoomId === selectedRoomId ? markCurrentRoomRead : undefined}
                        onLoadHistory={addHistory}
                        focusMessageId={searchParams.get('message')}
                        members={members}
                        agents={agents}
                        myMachines={myMachines}
                        myAccountId={myAccountId}
                        isAdmin={isAdmin}
                        showQuickAgentBanner={!standalone && showQuickAgentBanner}
                        quickAgentHostLabel={quickAgentHostLabel}
                        suggestedQuickHandle={suggestedQuickHandle}
                        quickRegistering={quickRegistering}
                        onQuickRegisterAgent={handleQuickRegisterAgent}
                        onDismissQuickAgent={() => setQuickDismissed(true)}
                        onMobileBack={() => {
                            if (standalone) {
                                if (split) setCollapsed(false);
                                navigate('/org/' + encodeURIComponent(org.slug) + '/rooms', { replace: true });
                            } else if (!routeRoomId) setPreviewId(null);
                            else if (location.state?.roomList === org.slug) navigate(-1);
                            else navigate(`/org/${encodeURIComponent(org.slug)}`, { replace: true });
                        }}
                        standalone={standalone}
                        singleColumn={!split}
                        onShowRooms={split && collapsed ? () => setCollapsed(false) : undefined}
                        onSendMessage={handleSendMessage}
                        onToggleReaction={handleToggleReaction}
                        onRecallMessage={handleRecallMessage}
                        onPinMessage={handlePinMessage}
                        onSaveToContext={handleSaveMessageToContext}
                        onConvertToIssue={openConvertMessageToIssue}
                        linkedIssue={linkedIssue}
                        onReviewLinkedIssue={linkedIssue?.status === 'in_review' && teams.some((team) => team.id === linkedIssue.teamId && team.myRole) ? handleReviewLinkedIssue : undefined}
                        onOpenLinkedIssue={linkedIssue ? () => selectTab('teams', { team: linkedIssue.teamId, issue: linkedIssue.id }) : undefined}
                        onBatchInvite={handleBatchInviteToRoom}
                        onRemoveParticipant={handleRemoveParticipant}
                        onUpdateRoom={handleUpdateRoom}
                        onRetryDispatch={handleRetryDispatch}
                        onCancelDispatch={handleCancelDispatch}
                        onOpenMyProfile={() => navigate('/profile')}
                        onOpenOrgAgents={() => selectTab('people')}
                        retryingDispatchId={retryingDispatchId}
                        cancellingDispatchId={cancellingDispatchId}
                    />
                </div>
            ) : isContextTab ? (
                <ContextDocsEditor
                    scope="org"
                    scopeId={org.id}
                    canEdit={isAdmin}
                    fullScreen
                    heading={c.zh ? `${org.name} 组织上下文` : `${org.name} Org Context`}
                    description={c.zh
                        ? '自动注入所有组织成员的跨机器、跨 Harness 会话首轮（管理员可编辑，全员只读）。'
                        : 'Injects automatically on turn 1 across all members\' machines and harnesses (editable by org admins).'}
                />
            ) : (
            <div className="org-page-inner org-page-inner--wide org-page-inner--scroll">
                {isDesktop && (
                    <div className="org-header">
                        <div className="org-header-left">
                            <BackButton />
                            <div>
                                <div className="org-row-title">
                                    <Building2 size={20} />
                                    <h1 className="org-title">{org.name}</h1>
                                    <span className="org-badge">@{org.slug}</span>
                                    <span className="org-badge">{c.roles[org.role]}</span>
                                </div>
                                <div className="org-subtitle">
                                    {c.membersCount(org.memberCount)} · {c.agentsCount(org.agentCount)}{level.rooms && <> · {c.roomsCount(org.roomCount)}</>}
                                    {(org.domains ?? []).length > 0 ? ` · ${(org.domains ?? []).map(d => `@${d}`).join(', ')}` : ''}
                                </div>
                            </div>
                        </div>
                        <div className="org-actions">
                            <Button variant="secondary" size="sm" onClick={copyJoinLink}>
                                <Copy size={13} /> {c.copyJoinLink}
                            </Button>
                            <Button variant="ghost" size="sm" onClick={() => void loadOrgData()}>
                                <RefreshCw size={13} /> {c.refresh}
                            </Button>
                        </div>
                    </div>
                )}

                {/* B-1041/1042: TEAMS & TEAM ISSUES CLOSED LOOP */}
                {tab === 'teams' && (
                    <TeamWorkspacePanel
                        orgId={org.id}
                        orgSlug={org.slug}
                        mode="teams"
                        zh={c.zh}
                        isAdmin={isAdmin}
                        myAccountId={myAccountId}
                        initialTeamId={searchParams.get('team')}
                        initialIssueId={searchParams.get('issue')}
                        createTeam={searchParams.get('newTeam') === '1'}
                        onTeamChange={(team) => selectTab('teams', { team })}
                        members={members}
                        agents={agents}
                        myMachines={myMachines}
                        onCreateTeamRoom={(tid) => { setNewRoomDefaultTeamId(tid); setShowNewRoom(true); }}
                        onRefreshOrg={() => loadOrgData({ silent: true })}
                    />
                )}

                {/* B-1043: UNIFIED ORG TODOS & ACTION CENTER (Approvals + Issues + Handoffs closed loop) */}
                {tab === 'todos' && (
                    <OrgTodosPanel
                        teamEnabled={level.team}
                        roomsEnabled={level.rooms}
                        askRequest={askRequest}
                        key={JSON.stringify([org.id, myAccountId, handoffId])}
                        handoffId={handoffId}
                        onGuide={() => { setWelcome(true); setGuideOpen(true); }}
                        onOpenRequest={id => selectTab('todos', { handoffId: id })}
                        onOpenShared={() => selectTab('shared')}
                        onOpenPeople={() => selectTab('people')}
                        orgId={org.id}
                        orgSlug={org.slug}
                        zh={c.zh}
                        isAdmin={isAdmin}
                        myAccountId={myAccountId}
                        teams={teams}
                        agents={agents}
                        onOpenTeam={(team, issue) => selectTab('teams', { team, issue })}
                        onRefreshOrg={() => loadOrgData({ silent: true })}
                    />
                )}

                {/* TAB 2: PEOPLE & NAMED ORG AGENTS */}
                {tab === 'people' && (
                    <div className="org-stack">
                        <div className="org-card">
                            <div className="org-header">
                                <div>
                                    <div style={{ fontWeight: 600, fontSize: 15 }}>{c.agentsHeading}</div>
                                    <div className="org-subtitle">{c.agentsSub}</div>
                                </div>
                                <div className="org-actions">
                                    <Button size="sm" variant="primary" data-open-policy-wizard onClick={() => { setWizardAgent(null); setWizardOpen(true); }}>
                                        <Plus size={14} /> {c.zh ? '注册 Bot' : 'Register Bot'}
                                    </Button>
                                </div>
                            </div>

                            {agents.length === 0 ? (
                                <div className="org-muted">{c.zh ? '组织内尚未注册命名 Agent。' : 'No named org agents registered yet.'}</div>
                            ) : agents.map((a) => {
                                const canManageAgent = myAccountId && a.ownerAccountId === myAccountId;
                                const revokeTeam = async (id: string, name: string) => {
                                    const request = orgRequest.current;
                                    const title = c.zh ? `撤销对「${name}」的信任` : `Revoke trust for “${name}”`;
                                    const confirmed = await Modal.confirm(title, `${org.slug} · @${a.handle}`, {
                                        destructive: true, confirmText: title, cancelText: c.zh ? '取消' : 'Cancel',
                                    });
                                    if (!confirmed || request !== orgRequest.current) return;
                                    try {
                                        const fresh = (await apiOrgs.listAgents(org.id)).agents.find((x) => x.id === a.id);
                                        if (request !== orgRequest.current || !fresh || fresh.ownerAccountId !== myAccountId) return;
                                        if (fresh.trustedTeamIds?.includes(id)) {
                                            await apiOrgs.updateAgent(org.id, a.id, { trustedTeamIds: fresh.trustedTeamIds.filter((x) => x !== id) });
                                        }
                                        if (request === orgRequest.current) await loadOrgData({ silent: true });
                                    } catch (err) {
                                        toast.error(err instanceof OrgApiError ? err.code : 'Update failed');
                                    }
                                };
                                const togglePause = async () => {
                                    try {
                                        const { agent } = await apiOrgs.updateAgent(org.id, a.id, { paused: !a.paused });
                                        setAgents((prev) => prev.map((x) => (x.id === agent.id ? agent : x)));
                                        toast.success(agent.paused
                                            ? (c.zh ? `已暂停 @${a.handle} 外部接单 (Kill Switch)` : `Paused @${a.handle} intake`)
                                            : (c.zh ? `已恢复 @${a.handle} 接单` : `Resumed @${a.handle}`));
                                    } catch (err) {
                                        toast.error(err instanceof OrgApiError ? err.code : 'Update failed');
                                    }
                                };
                                const confirmDeleteAgent = async () => {
                                    if (!window.confirm(c.zh ? `确认删除 @${a.handle}？删除后无法恢复。` : `Delete @${a.handle}? This cannot be undone.`)) return;
                                    try {
                                        await apiOrgs.deleteAgent(org.id, a.id);
                                        const nextAgents = agents.filter(x => x.id !== a.id);
                                        setAgents(nextAgents);
                                        useWorkspaceStore.getState().setOrgAgents(org.id, nextAgents);
                                        toast.success(c.zh ? `已删除 @${a.handle}` : `Deleted @${a.handle}`);
                                    } catch (err) {
                                        toast.error(err instanceof OrgApiError ? err.code : 'Delete failed');
                                    }
                                };
                                const agentMenu: MenuItemDef[] = [
                                    {
                                        key: 'copy-handle',
                                        label: c.zh ? `复制 @${a.handle}` : `Copy @${a.handle}`,
                                        icon: Copy,
                                        onSelect: () => {
                                            navigator.clipboard?.writeText(`@${a.handle}`).catch(() => {});
                                            toast.success(`@${a.handle}`);
                                        },
                                    },
                                    ...(myAccountId && a.ownerAccountId === myAccountId ? (a.trustedTeamIds ?? []).map((id): MenuItemDef => {
                                        const name = teams.find((team) => team.id === id)?.name ?? id;
                                        return { key: `revoke-${id}`, icon: Shield, label: c.zh ? `撤销信任 · ${name}` : `Revoke trust · ${name}`,
                                            onSelect: () => void revokeTeam(id, name) };
                                    }) : []),
                                    ...(canManageAgent ? [{
                                        key: 'policy-wizard',
                                        label: c.zh ? '配置 Bot 与安全策略' : 'Edit Bot & Security Policy',
                                        icon: Shield,
                                        onSelect: () => { setWizardAgent(a); setWizardOpen(true); },
                                    }] : []),
                                    ...(canManageAgent || isAdmin ? [{
                                        key: 'pause',
                                        label: a.paused ? (c.zh ? '恢复外部接单' : 'Resume intake') : (c.zh ? '暂停外部接单 (Kill Switch)' : 'Pause intake (Kill Switch)'),
                                        icon: a.paused ? PlayCircle : PauseCircle,
                                        onSelect: () => void togglePause(),
                                    }, {
                                        key: 'delete',
                                        label: c.zh ? '删除 Bot' : 'Delete Bot',
                                        icon: Trash2,
                                        danger: true,
                                        separatorBefore: true,
                                        onSelect: () => void confirmDeleteAgent(),
                                    }] : []),
                                ];
                                const nonNominalBadge = a.paused
                                    ? (c.zh ? '已熔断暂停' : 'paused')
                                    : a.approvalStatus === 'pending'
                                        ? (c.zh ? '待管理员审批' : 'pending approval')
                                        : !a.enabled
                                            ? (c.zh ? '已停用' : 'disabled')
                                            : null;
                                const activeHostLabel = a.activeMachineId
                                    ? (myMachines.find(m => m.id === a.activeMachineId)?.metadata?.displayName || myMachines.find(m => m.id === a.activeMachineId)?.metadata?.host || a.activeMachineId)
                                    : null;
                                return (
                                    /* touch-parity-allow: policy, approve, pause and delete actions are rendered as inline buttons on the row */
                                    <ActionContextMenu key={a.id} items={agentMenu} sheetTitle={`@${a.handle}`}>
                                    <div className="org-card-row" data-org-agent-row={a.handle}>
                                        <div>
                                            <div className="org-row-title">
                                                <span className={`org-dot ${a.online && !a.paused ? 'org-dot--live' : ''}`} />
                                                <ProviderLogo harness={a.harness} model={a.model} size={15} framed tone="brand" />
                                                <span style={{ fontWeight: 600 }}>@{a.handle}</span>
                                                <span>{a.displayName}</span>
                                                {nonNominalBadge && <span className="org-badge org-badge--warn">{nonNominalBadge}</span>}
                                            </div>
                                            <div className="org-agent-spec-line">
                                                {a.harness} · {a.permissionTier} · {a.ownerDisplayName} · {a.online ? (activeHostLabel || (c.zh ? '在线' : 'Online')) : (c.zh ? '离线' : 'Offline')}
                                            </div>
                                            {a.description && <div className="org-faint">{a.description}</div>}
                                            {a.capabilities && a.capabilities.length > 0 && <div className="org-faint">{a.capabilities.join(' · ')}</div>}
                                            {canManageAgent && <BotDebug key={a.updatedAt} agent={a} teams={teams} zh={c.zh} track={id => selectTab('todos', { handoffId: id })} />}
                                        </div>
                                        <div className="org-actions">
                                            {isAdmin && a.approvalStatus === 'pending' && (
                                                <>
                                                    <Button variant="primary" size="sm" data-agent-approve={a.handle} onClick={() => void handleDecideAgentApproval(a, 'approve')}>
                                                        <CheckCircle2 size={13} /> {c.zh ? '批准' : 'Approve'}
                                                    </Button>
                                                    <Button variant="ghost" size="sm" data-agent-reject={a.handle} onClick={() => void handleDecideAgentApproval(a, 'reject')}>
                                                        {c.zh ? '驳回' : 'Reject'}
                                                    </Button>
                                                </>
                                            )}
                                            {(canManageAgent || isAdmin) && (
                                                <>
                                                    {canManageAgent && <Button variant="ghost" size="sm" data-agent-policy-btn={a.handle} onClick={() => { setWizardAgent(a); setWizardOpen(true); }}>
                                                        <Pencil size={13} /> {c.zh ? '配置' : 'Edit'}
                                                    </Button>}
                                                    <Button variant="ghost" size="sm" onClick={() => void togglePause()} title={a.paused ? (c.zh ? '恢复接单' : 'Resume') : (c.zh ? '暂停接单' : 'Pause')}>
                                                        {a.paused ? <PlayCircle size={13} /> : <PauseCircle size={13} />}
                                                    </Button>
                                                    <Button variant="ghost" size="sm" onClick={() => void confirmDeleteAgent()}>
                                                        <Trash2 size={14} />
                                                    </Button>
                                                </>
                                            )}
                                        </div>
                                    </div>
                                    </ActionContextMenu>
                                );
                            })}
                        </div>

                        <div className="org-card">
                            <div className="org-header">
                                <div>
                                    <div style={{ fontWeight: 600, fontSize: 15 }}>{c.membersHeading(members.length)}</div>
                                    <div className="org-subtitle">{c.membersSub(org.name)}</div>
                                </div>
                                {isAdmin && (
                                    <div className="org-actions">
                                        {org.domains.length > 0 && (
                                            <Button variant="secondary" size="sm" onClick={handleBackfill} disabled={backfilling}>
                                                <UserPlus size={13} /> {backfilling ? c.backfillingBtn : c.backfillBtn}
                                            </Button>
                                        )}
                                        <Button variant="secondary" size="sm" onClick={handleCreateInvite}>
                                            <Plus size={13} /> {c.createInviteBtn}
                                        </Button>
                                    </div>
                                )}
                            </div>

                            {members.map((m) => {
                                const canEditMember = isAdmin && m.accountId !== myAccountId && (isOwner || m.role !== 'owner');
                                return (
                                    <div key={m.id} className="org-card-row">
                                        <div>
                                            <div className="org-row-title">
                                                <span style={{ fontWeight: 500 }}>{m.displayName}</span>
                                                <span className="org-badge">{c.roles[m.role]}</span>
                                                {m.kind === 'service' && <span className="org-badge org-badge--warn">service</span>}
                                                {m.onlineMachines > 0 && (
                                                    <span className="org-badge org-badge--live">
                                                        {m.onlineMachines} {c.zh ? '台在线' : 'online'}
                                                    </span>
                                                )}
                                            </div>
                                            <div className="org-faint">
                                                {m.verifiedEmail ?? (c.zh ? '无企业邮箱' : 'No work email')} · {m.verifiedVia}
                                            </div>
                                        </div>
                                        {canEditMember && (
                                            <div className="org-actions">
                                                <SelectMenu<OrgMemberRole>
                                                    value={m.role}
                                                    label={c.zh ? '角色' : 'Role'}
                                                    align="end"
                                                    options={[
                                                        ...(isOwner ? [{ value: 'owner' as const, label: c.roles.owner }] : []),
                                                        { value: 'admin', label: c.roles.admin },
                                                        { value: 'member', label: c.roles.member },
                                                        { value: 'guest', label: c.roles.guest },
                                                    ]}
                                                    onChange={(nextRole) => void handleChangeMemberRole(m.accountId, nextRole)}
                                                />
                                                {confirmRemoveMember === m.accountId ? (
                                                    <>
                                                        <Button variant="danger" size="sm" onClick={() => void handleRemoveMember(m.accountId)}>
                                                            {c.confirmRemove}
                                                        </Button>
                                                        <Button variant="ghost" size="sm" onClick={() => setConfirmRemoveMember(null)}>
                                                            {c.cancel}
                                                        </Button>
                                                    </>
                                                ) : (
                                                    <Button variant="ghost" size="sm" onClick={() => setConfirmRemoveMember(m.accountId)}>
                                                        {c.remove}
                                                    </Button>
                                                )}
                                            </div>
                                        )}
                                    </div>
                                );
                            })}

                            {isAdmin && (
                                <div className="org-card org-card--nested">
                                    <div className="org-field-label">{c.zh ? '管理员工具：添加服务账号' : 'Admin tool: add service account'}</div>
                                    <div className="org-composer-row">
                                        <Input placeholder="Account ID" value={svcAccountId} onChange={(e) => setSvcAccountId(e.target.value)} />
                                        <Input placeholder={c.zh ? '标注邮箱（可选）' : 'Label email (optional)'} value={svcEmail} onChange={(e) => setSvcEmail(e.target.value)} />
                                        <Button size="sm" onClick={handleAddServiceMember} disabled={!svcAccountId.trim()}>
                                            {c.zh ? '添加' : 'Add'}
                                        </Button>
                                    </div>
                                    {invites.length > 0 && (
                                        <div className="org-stack" style={{ marginTop: 8 }}>
                                            <div className="org-field-label">{c.zh ? `邀请链接 (${invites.length})` : `Invite links (${invites.length})`}</div>
                                            {invites.slice(0, 6).map((inv) => (
                                                <div key={inv.id} className="org-card-row">
                                                    <span className="org-muted">
                                                        <code>{inv.code}</code> · {inv.usedCount}{inv.maxUses ? `/${inv.maxUses}` : ''}
                                                        {inv.revokedAt ? (c.zh ? ' · 已撤销' : ' · revoked') : ''}
                                                    </span>
                                                    <div className="org-actions">
                                                        {!inv.revokedAt && (
                                                            <>
                                                                <Button
                                                                    variant="ghost"
                                                                    size="sm"
                                                                    onClick={() => {
                                                                        void navigator.clipboard?.writeText(`${window.location.origin}/join/${org.slug}?invite=${inv.code}`);
                                                                        toast.success(c.zh ? '已复制邀请链接' : 'Copied invite link');
                                                                    }}
                                                                >
                                                                    {c.zh ? '复制' : 'Copy'}
                                                                </Button>
                                                                <Button
                                                                    variant="ghost"
                                                                    size="sm"
                                                                    onClick={async () => {
                                                                        await apiOrgs.revokeInvite(org.id, inv.id);
                                                                        setInvites(prev => prev.map(x => x.id === inv.id ? { ...x, revokedAt: Date.now() } : x));
                                                                    }}
                                                                >
                                                                    {c.zh ? '撤销' : 'Revoke'}
                                                                </Button>
                                                            </>
                                                        )}
                                                    </div>
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>
                    </div>
                )}

                {/* TAB 3: SHARED SESSIONS & ORG / TEAM PROJECTS */}
                {tab === 'shared' && (
                    <div className="org-stack">
                        {shareable.length > 0 && <div className="org-form-grid">
                            <Combobox searchable value={shareTarget?.id ?? ''} onChange={setSessionToShare}
                                label={c.zh ? '我的会话' : 'My sessions'}
                                placeholder={c.zh ? '选择我的会话' : 'Choose one of my sessions'}
                                options={shareable.map(s => ({ value: s.id, label: getSessionName(s) }))} />
                            <Button disabled={!shareTarget || sharing} onClick={() => {
                                if (shareTarget) setPersonShare({ org: org.id, session: shareTarget.id });
                            }}>{c.zh ? '分享给指定个人' : 'Share with a person'}</Button>
                            {shareTarget && personShare?.org === org.id && personShare.session === shareTarget.id &&
                                <ShareDialog peopleOnly sessionId={shareTarget.id} open onOpenChange={open => { if (!open) setPersonShare(null); }} />}
                            <Button variant="secondary" disabled={!shareTarget || sharing} onClick={async () => {
                                if (!shareTarget || sharing) return;
                                const name = getSessionName(shareTarget);
                                if (!await Modal.confirm(c.zh ? '只读分享会话' : 'Share read-only',
                                    c.zh ? org.name + ' 全体成员都能看到「' + name + '」的历史和后续消息。'
                                        : 'All members of ' + org.name + ' can read past and future messages in ' + name + '.')) return;
                                setSharing(true);
                                try {
                                    await apiOrgs.shareSessionWithOrg(org.id, shareTarget.id, 'viewer');
                                    setSessionToShare('');
                                    toast.success(c.shareOrgSuccess(org.name));
                                    await loadOrgData({ silent: true });
                                } catch { toast.error(c.shareOrgFailed); }
                                finally { setSharing(false); }
                            }}>{c.zh ? '只读分享给组织' : 'Share read-only with org'}</Button>
                        </div>}
                        <TeamWorkspacePanel
                            orgId={org.id}
                            orgSlug={org.slug}
                            mode="projects"
                            zh={c.zh}
                            isAdmin={isAdmin}
                            myAccountId={myAccountId}
                            agents={agents}
                            myMachines={myMachines}
                            onRefreshOrg={() => loadOrgData({ silent: true })}
                        />
                        <div className="org-card">
                            <div style={{ fontWeight: 600, fontSize: 15 }}>
                                {c.zh ? `共享给组织的会话 (${shares.length})` : `Sessions shared with org (${shares.length})`}
                            </div>
                            {shares.length === 0 ? (
                                <div className="org-muted">
                                    {c.zh
                                        ? '暂时没有共享会话。你也可以在自己的会话里选择「分享」。'
                                        : 'No sessions shared with this org yet. Use Share -> Share with org in any session.'}
                                </div>
                            ) : shares.map((s) => {
                                const sess = sessionsById[s.sessionId];
                                const title = sess ? getSessionName(sess) : (c.zh ? `会话 ${s.sessionId.slice(0, 12)}` : `Session ${s.sessionId.slice(0, 12)}`);
                                return (
                                <div key={s.id} className="org-card-row">
                                    <div>
                                        <Link to={orgSessionPath(org.slug, s.sessionId)} className="org-link">
                                            {title}
                                        </Link>
                                        <div className="org-faint">
                                            {s.sharedByName} · {s.role} · {new Date(s.updatedAt).toLocaleString()}
                                        </div>
                                    </div>
                                    <div className="org-actions">
                                        <Link className="org-msg-workcard" to={orgSessionPath(org.slug, s.sessionId)}>
                                            <ExternalLink size={12} /> {c.enter}
                                        </Link>
                                        <Button
                                            variant="ghost"
                                            size="sm"
                                            onClick={async () => {
                                                try {
                                                    await apiOrgs.revokeOrgSessionShare(org.id, s.sessionId);
                                                    setShares(prev => prev.filter(x => x.id !== s.id));
                                                    toast.success(c.zh ? '已取消共享' : 'Share revoked');
                                                } catch {
                                                    toast.error(c.zh ? '无权限取消该共享' : 'Cannot revoke share');
                                                }
                                            }}
                                        >
                                            {c.zh ? '取消共享' : 'Revoke'}
                                        </Button>
                                    </div>
                                </div>
                                );
                            })}
                        </div>
                    </div>
                )}

                {/* TAB 5: SECURITY & AUDIT (Top-level, no longer buried under Context!) */}
                {tab === 'security' && (
                    <div className="org-stack">
                        <TeamWorkspacePanel
                            orgId={org.id}
                            orgSlug={org.slug}
                            mode="security"
                            zh={c.zh}
                            isAdmin={isAdmin}
                            myAccountId={myAccountId}
                            members={members}
                            agents={agents}
                            myMachines={myMachines}
                            onRefreshOrg={() => loadOrgData({ silent: true })}
                        />
                    </div>
                )}
            </div>
            )}

            {/* B-1042: Mobile 4-Tab Org Bar (STRICTLY hidden inside an open Room!) */}
            {!standalone && !isDesktop && !isMobileInsideRoom && (
                <nav className="org-mobile-org-bar" data-org-mobile-bar aria-label={c.zh ? '组织导航' : 'Org navigation'}>
                    {level.rooms ? <button
                        type="button"
                        className={`org-mobile-org-tab ${tab === 'rooms' ? 'is-active' : ''}`}
                        data-mobile-org-tab="rooms"
                        onClick={() => { selectTab('rooms'); }}
                    >
                        <MessageSquare size={18} />
                        <span>{c.zh ? '群聊' : 'Rooms'}</span>
                        {totalRoomUnread > 0 && (
                            <span className="org-mobile-org-badge">{totalRoomUnread > 99 ? '99+' : totalRoomUnread}</span>
                        )}
                    </button> : <button type="button" className={'org-mobile-org-tab' + (tab === 'shared' ? ' is-active' : '')}
                        onClick={() => selectTab('shared')}><FolderKanban size={18} /><span>{c.zh ? '共享' : 'Shared'}</span></button>}
                    <button
                        type="button"
                        className={`org-mobile-org-tab ${tab === 'todos' ? 'is-active' : ''}`}
                        data-mobile-org-tab="todos"
                        onClick={() => selectTab('todos')}
                    >
                        <CheckSquare size={18} />
                        <span>{c.zh ? '待办' : 'Todos'}</span>
                        {pendingAttention > 0 && (
                            <span className="org-mobile-org-badge">{pendingAttention > 99 ? '99+' : pendingAttention}</span>
                        )}
                    </button>
                    {level.team ? <button
                        type="button"
                        className={`org-mobile-org-tab ${tab === 'teams' ? 'is-active' : ''}`}
                        data-mobile-org-tab="teams"
                        onClick={() => selectTab('teams')}
                    >
                        <Layers size={18} />
                        <span>{c.zh ? '团队' : 'Teams'}</span>
                    </button> : <button type="button" className={'org-mobile-org-tab' + (tab === 'people' ? ' is-active' : '')}
                        onClick={() => selectTab('people')}><Users size={18} /><span>{c.zh ? '成员与 Bot' : 'Bots'}</span></button>}
                    <button
                        type="button"
                        className={`org-mobile-org-tab ${isMoreTab || mobileMoreOpen ? 'is-active' : ''}`}
                        data-mobile-org-tab="more"
                        onClick={() => setMobileMoreOpen(true)}
                    >
                        <MoreHorizontal size={18} />
                        <span>{c.zh ? '更多' : 'More'}</span>
                    </button>
                </nav>
            )}

            {/* Mobile "More" Sheet */}
            {!isDesktop && mobileMoreOpen && (
                <div className="org-mobile-more-backdrop" onClick={() => setMobileMoreOpen(false)}>
                    <div className="org-mobile-more-sheet" data-org-mobile-more-sheet onClick={(e) => e.stopPropagation()}>
                        <div className="org-header" style={{ marginBottom: 4 }}>
                            <strong>{org.name}</strong>
                            <button type="button" className="org-icon-btn" onClick={() => setMobileMoreOpen(false)} aria-label={c.cancel}>
                                <X size={15} />
                            </button>
                        </div>
                        <button type="button" className="org-mobile-more-item" onClick={() => { setMobileMoreOpen(false); setWelcome(true); setGuideOpen(true); }}>
                            <span className="org-row-title"><BookOpen size={15} /> {c.zh ? '新人指南' : 'Guide'}</span>
                        </button>
                        <button type="button" className={`org-mobile-more-item ${tab === 'people' ? 'is-active' : ''}`} onClick={() => selectTab('people')}>
                            <span className="org-row-title"><Users size={15} /> {c.zh ? '成员与 Bot' : 'People & Bots'}</span>
                            <span className="org-faint">{members.length} / {agents.length}</span>
                        </button>
                        <button type="button" className={`org-mobile-more-item ${tab === 'shared' ? 'is-active' : ''}`} onClick={() => selectTab('shared')}>
                            <span className="org-row-title"><FolderKanban size={15} /> {c.zh ? '组织项目与共享' : 'Org Projects & Shares'}</span>
                            <span className="org-faint">{shares.length}</span>
                        </button>
                        <button type="button" className={`org-mobile-more-item ${tab === 'context' ? 'is-active' : ''}`} onClick={() => selectTab('context')}>
                            <span className="org-row-title"><BookOpen size={15} /> {c.zh ? '组织上下文' : 'Org Context'}</span>
                        </button>
                        <button type="button" className={`org-mobile-more-item ${tab === 'security' ? 'is-active' : ''}`} onClick={() => selectTab('security')}>
                            <span className="org-row-title"><ShieldAlert size={15} /> {c.zh ? '安全与熔断审计' : 'Security & Audit'}</span>
                            {isOrgFrozen && <span className="org-badge org-badge--danger">{c.zh ? '已冻结' : 'Frozen'}</span>}
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
}
