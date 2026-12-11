import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
    ArrowRightLeft,
    BookOpen,
    Building2,
    Copy,
    ExternalLink,
    FolderKanban,
    Layers,
    MessageSquare,
    PauseCircle,
    Pencil,
    PlayCircle,
    Plus,
    RefreshCw,
    Share2,
    Shield,
    Trash2,
    UserPlus,
    Users,
} from 'lucide-react';
import type {
    OrgAgentHarness,
    OrgAgentOfflinePolicy,
    OrgAgentPermissionTier,
    OrgAgentView,
    OrgInviteView,
    OrgMemberRole,
    OrgMemberView,
    OrgRoomDetailView,
    OrgRoomMentionTarget,
    OrgRoomSummaryView,
    OrgSessionShareView,
    OrgSummaryView,
    OrgTeamSummaryView,
} from '@slopus/happy-wire';
import { BackButton } from '@/app/BackButton';
import { useTranslation } from '@/i18n/useTranslation';
import { useAllMachines, storage } from '@/sync/storage';
import { useWorkspaceStore } from '@/sync/workspaceStore';
import { useWorkbenchTabsStore } from '@/sync/workbenchTabsStore';
import {
    apiOrgs,
    bumpOrgUnreadTotal,
    OrgApiError,
    reduceOrgRoomEvent,
    setActiveOrgRoomId,
    subscribeOrgRoomEvents,
} from '@/sync/apiOrgs';
import { ActionContextMenu, Button, Input, Spinner, toast, type MenuItemDef } from '@/ui';
import { ProviderLogo } from '@/ui/ProviderLogo';
import { SelectMenu } from '@/ui/SelectMenu';
import { AgentPolicyWizardModal } from './AgentPolicyWizardModal';
import { ContextDocsEditor } from './ContextDocsEditor';
import { CreateRoomModal } from './CreateRoomModal';
import { OrgRoomView } from './OrgRoomView';
import { TeamWorkspacePanel } from './TeamWorkspacePanel';
import { orgCopy } from './orgCopy';
import './orgs.css';

type HubTab = 'rooms' | 'teams' | 'handoffs' | 'people' | 'shared' | 'context';

export function OrgHubScreen() {
    const { slug = '', roomId: routeRoomId } = useParams();
    const [searchParams, setSearchParams] = useSearchParams();
    const navigate = useNavigate();
    const { lang } = useTranslation();
    const c = orgCopy(lang);
    const myMachines = useAllMachines({ includeOffline: true });
    const myAccountId = storage((s) => s.profile?.id ?? null);
    const myProfile = storage((s) => s.profile);

    const [org, setOrg] = useState<OrgSummaryView | null>(null);
    const [loading, setLoading] = useState(true);
    const [tab, setTab] = useState<HubTab>(() => {
        const t = searchParams.get('tab');
        return (t === 'teams' || t === 'handoffs' || t === 'people' || t === 'shared' || t === 'context') ? t : 'rooms';
    });

    const [members, setMembers] = useState<OrgMemberView[]>([]);
    const [agents, setAgents] = useState<OrgAgentView[]>([]);
    const [teams, setTeams] = useState<OrgTeamSummaryView[]>([]);
    const [wizardOpen, setWizardOpen] = useState(false);
    const [wizardAgent, setWizardAgent] = useState<OrgAgentView | null>(null);
    const [rooms, setRooms] = useState<OrgRoomSummaryView[]>([]);
    const [shares, setShares] = useState<OrgSessionShareView[]>([]);
    const [projects, setProjects] = useState<Array<{ id: string; name: string; goal: string | null; updatedAt: number }>>([]);
    const [invites, setInvites] = useState<OrgInviteView[]>([]);

    const [selectedRoomId, setSelectedRoomId] = useState<string | null>(routeRoomId ?? null);
    const [mobileRoomOpen, setMobileRoomOpen] = useState(Boolean(routeRoomId));
    const [roomDetail, setRoomDetail] = useState<OrgRoomDetailView | null>(null);
    const [roomLoading, setRoomLoading] = useState(false);
    const [initialUnreadSeq, setInitialUnreadSeq] = useState<number | null>(null);

    const [retryingDispatchId, setRetryingDispatchId] = useState<string | null>(null);
    const [cancellingDispatchId, setCancellingDispatchId] = useState<string | null>(null);
    const [quickRegistering, setQuickRegistering] = useState(false);
    const [quickDismissed, setQuickDismissed] = useState(false);
    const roomsRef = useRef<OrgRoomSummaryView[]>([]);
    roomsRef.current = rooms;

    // Create Room modal
    const [showNewRoom, setShowNewRoom] = useState(false);
    const [creatingRoom, setCreatingRoom] = useState(false);

    // Register / Edit OrgAgent form
    const [showAgentForm, setShowAgentForm] = useState(false);
    const [editingAgentId, setEditingAgentId] = useState<string | null>(null);
    const [agentHandle, setAgentHandle] = useState('');
    const [agentName, setAgentName] = useState('');
    const [agentHarness, setAgentHarness] = useState<OrgAgentHarness>('claude');
    const [agentModel, setAgentModel] = useState('');
    const [agentDir, setAgentDir] = useState('');
    const [agentMachineIds, setAgentMachineIds] = useState<string[]>([]);
    const [agentOfflinePolicy, setAgentOfflinePolicy] = useState<OrgAgentOfflinePolicy>('fallback');
    const [agentPermTier, setAgentPermTier] = useState<OrgAgentPermissionTier>('readonly');
    const [agentEnabled, setAgentEnabled] = useState(true);

    // Admin member actions
    const [confirmRemoveMember, setConfirmRemoveMember] = useState<string | null>(null);
    const [svcAccountId, setSvcAccountId] = useState('');
    const [svcEmail, setSvcEmail] = useState('');
    const [backfilling, setBackfilling] = useState(false);

    const isAdmin = org?.role === 'owner' || org?.role === 'admin';
    const isOwner = org?.role === 'owner';

    const loadOrgData = useCallback(async () => {
        if (!slug) return;
        setLoading(true);
        try {
            const { org: loaded } = await apiOrgs.getOrg(slug);
            setOrg(loaded);
            const [mRes, aRes, rRes, sRes, pRes, tRes] = await Promise.all([
                apiOrgs.listMembers(loaded.id, loaded.role === 'owner' || loaded.role === 'admin'),
                apiOrgs.listAgents(loaded.id),
                apiOrgs.listRooms(loaded.id),
                apiOrgs.listSharedSessions(loaded.id),
                apiOrgs.listOrgProjects(loaded.id),
                apiOrgs.listTeams(loaded.id).catch(() => ({ teams: [] })),
            ]);
            setMembers(mRes.members);
            setAgents(aRes.agents);
            setRooms(rRes.rooms);
            setShares(sRes.shares);
            setProjects(pRes.projects);
            setTeams(tRes.teams);
            useWorkspaceStore.getState().setOrgRooms(loaded.id, rRes.rooms);
            useWorkspaceStore.getState().setOrgAgents(loaded.id, aRes.agents);
            // B-1036: Never auto-select an unread room on landing so unread badges stay trustworthy.
            if (!routeRoomId && rRes.rooms.length > 0) {
                const safeDefault = rRes.rooms.find((r) => (r.unreadCount ?? 0) === 0) ?? null;
                setSelectedRoomId((prev) => prev ?? safeDefault?.id ?? null);
            }
            if (loaded.role === 'owner' || loaded.role === 'admin') {
                const iRes = await apiOrgs.listInvites(loaded.id);
                setInvites(iRes.invites);
            }
        } catch (err) {
            toast.error(err instanceof OrgApiError ? err.code : (c.zh ? '加载组织失败' : 'Failed to load organization'));
        } finally {
            setLoading(false);
        }
    }, [slug, routeRoomId, c.zh]);

    // Reset stale room state and keep Workspace Switcher in sync (even on mobile where Sidebar is unmounted)
    useEffect(() => {
        if (slug) useWorkspaceStore.getState().syncFromPath(`/org/${encodeURIComponent(slug)}`);
        setRoomDetail(null);
        setSelectedRoomId(routeRoomId ?? null);
        setMobileRoomOpen(Boolean(routeRoomId));
        setInitialUnreadSeq(null);
        setQuickDismissed(false);
        setShowNewRoom(false);
    }, [slug]);

    useEffect(() => {
        void loadOrgData();
    }, [loadOrgData]);

    useEffect(() => {
        if (routeRoomId) {
            setSelectedRoomId(routeRoomId);
            setMobileRoomOpen(true);
            setTab('rooms');
        }
    }, [routeRoomId]);

    // Sync ?tab=, ?newRoom=1, ?newAgent=1 shortcuts from OrgSidebarBody
    useEffect(() => {
        const qTab = searchParams.get('tab');
        if (qTab === 'teams' || qTab === 'handoffs' || qTab === 'people' || qTab === 'shared' || qTab === 'context' || qTab === 'rooms') {
            setTab(qTab);
        }
        if (searchParams.get('newRoom') === '1') {
            setTab('rooms');
            setShowNewRoom(true);
            const next = new URLSearchParams(searchParams);
            next.delete('newRoom');
            setSearchParams(next, { replace: true });
        }
        if (searchParams.get('newAgent') === '1') {
            setTab('people');
            setEditingAgentId(null);
            setAgentMachineIds(myMachines.filter(m => m.active).slice(0, 1).map(m => m.id));
            setShowAgentForm(true);
            const next = new URLSearchParams(searchParams);
            next.delete('newAgent');
            setSearchParams(next, { replace: true });
        }
    }, [searchParams, setSearchParams, myMachines]);

    // Track active room so live notifications suppress double-counting for the room currently open
    useEffect(() => {
        const active = tab === 'rooms' ? selectedRoomId : null;
        setActiveOrgRoomId(active);
        return () => { setActiveOrgRoomId(null); };
    }, [tab, selectedRoomId]);

    const markCurrentRoomRead = useCallback(async (rid: string, seq?: number) => {
        try {
            await apiOrgs.markRoomRead(rid, seq);
            const cleared = roomsRef.current.find(r => r.id === rid)?.unreadCount ?? 0;
            setRooms((prev) => prev.map(r => r.id === rid ? { ...r, unreadCount: 0, hasUnreadMention: false } : r));
            if (org) useWorkspaceStore.getState().markRoomReadLocal(org.id, rid);
            if (cleared > 0) bumpOrgUnreadTotal(-cleared);
        } catch { /* best effort */ }
    }, [org]);

    const loadRoomDetail = useCallback(async (rid: string) => {
        setRoomLoading(true);
        try {
            const summary = roomsRef.current.find((r) => r.id === rid);
            const unreadBefore = summary?.unreadCount ?? 0;
            const detail = await apiOrgs.getRoom(rid, 100);
            setRoomDetail(detail);
            const lastSeq = detail.messages[detail.messages.length - 1]?.seq ?? detail.room.lastMessageSeq ?? 0;
            setInitialUnreadSeq(unreadBefore > 0 && lastSeq >= unreadBefore ? lastSeq - unreadBefore : null);
            if (typeof lastSeq === 'number' && lastSeq > 0) {
                void markCurrentRoomRead(rid, lastSeq);
            }
        } catch {
            toast.error(c.zh ? '加载群聊失败' : 'Failed to load room');
        } finally {
            setRoomLoading(false);
        }
    }, [c.zh, markCurrentRoomRead]);

    useEffect(() => {
        if (tab === 'rooms' && selectedRoomId) {
            void loadRoomDetail(selectedRoomId);
        }
    }, [tab, selectedRoomId, loadRoomDetail]);

    // Sync active room's live dispatch state to WorkbenchTabBar so background Room tabs glow when agents work or need input
    useEffect(() => {
        if (!roomDetail) return;
        const dispatches = roomDetail.activeDispatches;
        const state = dispatches.some((d) => d.status === 'awaiting_input' || d.phase === 'awaiting_input')
            ? 'awaiting_input'
            : dispatches.some((d) => d.status === 'queued' || d.status === 'claimed' || d.status === 'running')
                ? 'working'
                : dispatches.some((d) => d.status === 'failed')
                    ? 'failed'
                    : 'idle';
        useWorkbenchTabsStore.getState().setRoomLiveState(roomDetail.room.id, state);
    }, [roomDetail]);

    // Real-time room updates from WS ephemeral events (canonical `evt.kind`)
    useEffect(() => {
        return subscribeOrgRoomEvents((evt) => {
            if (org && evt.orgId !== org.id) return;
            if (evt.kind === 'dispatch' && evt.payload && typeof evt.payload === 'object') {
                const d = evt.payload as { status?: string; phase?: string };
                const liveState =
                    d.status === 'awaiting_input' || d.phase === 'awaiting_input'
                        ? 'awaiting_input'
                        : d.status === 'queued' || d.status === 'claimed' || d.status === 'running'
                            ? 'working'
                            : d.status === 'failed'
                                ? 'failed'
                                : 'idle';
                useWorkbenchTabsStore.getState().setRoomLiveState(evt.roomId, liveState);
            }
            if (evt.roomId === selectedRoomId && tab === 'rooms') {
                if (evt.kind === 'participant') {
                    const p = evt.payload && typeof evt.payload === 'object' ? (evt.payload as { action?: string }) : null;
                    if (p?.action === 'bound') {
                        setRoomDetail((prev) => reduceOrgRoomEvent(prev, evt));
                    } else {
                        void loadRoomDetail(evt.roomId);
                    }
                    return;
                }
                setRoomDetail((prev) => reduceOrgRoomEvent(prev, evt));
                if (evt.kind === 'message' && evt.payload && typeof evt.payload === 'object') {
                    const msg = evt.payload as { seq?: number };
                    if (typeof msg.seq === 'number') void markCurrentRoomRead(evt.roomId, msg.seq);
                }
                return;
            }
            if (evt.kind === 'message') {
                setRooms((prev) => prev.map(r => r.id === evt.roomId
                    ? { ...r, unreadCount: (r.unreadCount ?? 0) + 1 }
                    : r));
            }
        });
    }, [org, selectedRoomId, tab, loadRoomDetail, markCurrentRoomRead]);

    const handleSendMessage = async (
        body: string,
        replyToMessageId?: string,
        mentionTargets?: OrgRoomMentionTarget[],
    ) => {
        if (!body || !selectedRoomId) return;
        try {
            const res = await apiOrgs.postRoomMessage(selectedRoomId, body, replyToMessageId, mentionTargets);
            setRoomDetail((prev) => {
                if (!prev || prev.room.id !== selectedRoomId) return prev;
                const exists = prev.messages.some(m => m.id === res.message.id);
                const msgs = exists ? prev.messages : [...prev.messages, res.message].sort((a, b) => a.seq - b.seq);
                const mergedDispatches = [
                    ...res.dispatches,
                    ...prev.activeDispatches.filter(d => !res.dispatches.some(nd => nd.id === d.id)),
                ];
                return { ...prev, messages: msgs, activeDispatches: mergedDispatches };
            });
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
                setRooms(updatedRooms);
                useWorkspaceStore.getState().setOrgRooms(org.id, updatedRooms);
            }
        } catch (err) {
            toast.error(err instanceof OrgApiError ? err.code : (c.zh ? '发送失败' : 'Failed to send'));
            throw err;
        }
    };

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
                setRooms(updatedRooms);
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
        if (!selectedRoomId) return;
        try {
            const res = await apiOrgs.addRoomParticipantsBatch(selectedRoomId, selection);
            await loadRoomDetail(selectedRoomId);
            const total = res.addedHumans + res.addedAgents;
            toast.success(c.zh ? `已拉入 ${total} 位参与者` : `Added ${total} participant(s)`);
        } catch (err) {
            toast.error(err instanceof OrgApiError ? err.code : (c.zh ? '拉人失败' : 'Failed to add participants'));
        }
    };

    const handleUpdateRoom = async (input: { name?: string; description?: string | null }) => {
        if (!selectedRoomId) return;
        try {
            const { room } = await apiOrgs.updateRoom(selectedRoomId, input);
            setRoomDetail((prev) => prev && prev.room.id === selectedRoomId
                ? { ...prev, room: { ...prev.room, name: room.name, description: room.description } }
                : prev);
            const nextRooms = roomsRef.current.map((r) => r.id === selectedRoomId ? { ...r, name: room.name, description: room.description } : r);
            setRooms(nextRooms);
            if (org) useWorkspaceStore.getState().setOrgRooms(org.id, nextRooms);
            toast.success(c.zh ? '已更新群聊信息' : 'Room info updated');
        } catch (err) {
            toast.error(err instanceof OrgApiError ? err.code : (c.zh ? '更新失败' : 'Failed to update room'));
        }
    };

    const handleRemoveParticipant = async (participantId: string) => {
        if (!selectedRoomId) return;
        try {
            await apiOrgs.removeRoomParticipant(selectedRoomId, participantId);
            await loadRoomDetail(selectedRoomId);
            toast.success(c.removedParticipant);
        } catch (err) {
            toast.error(err instanceof OrgApiError ? err.code : (c.zh ? '移出失败' : 'Failed to remove participant'));
        }
    };

    const handleRetryDispatch = async (dispatchId: string, handle: string) => {
        if (!selectedRoomId || retryingDispatchId) return;
        setRetryingDispatchId(dispatchId);
        try {
            const { dispatch } = await apiOrgs.retryRoomDispatch(selectedRoomId, dispatchId);
            setRoomDetail((prev) => {
                if (!prev || prev.room.id !== selectedRoomId) return prev;
                return {
                    ...prev,
                    activeDispatches: prev.activeDispatches.map((d) => d.id === dispatch.id ? dispatch : d),
                };
            });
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
            setRoomDetail((prev) => {
                if (!prev || prev.room.id !== selectedRoomId) return prev;
                return {
                    ...prev,
                    activeDispatches: prev.activeDispatches.map((d) => d.id === dispatch.id ? dispatch : d),
                };
            });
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
                permissionTier: 'readonly',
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
        visibility: 'org' | 'private';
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
                memberAccountIds: input.memberAccountIds,
                agentIds: input.agentIds,
            });
            const nextRooms = [room, ...rooms];
            setRooms(nextRooms);
            useWorkspaceStore.getState().setOrgRooms(org.id, nextRooms);
            setSelectedRoomId(room.id);
            setMobileRoomOpen(true);
            setShowNewRoom(false);
            navigate(`/org/${encodeURIComponent(org.slug)}/rooms/${encodeURIComponent(room.id)}`);
            toast.success(c.zh ? `已创建群聊 ${room.name}` : `Created #${room.name}`);
        } catch (err) {
            toast.error(err instanceof OrgApiError ? err.code : (c.zh ? '创建群聊失败' : 'Failed to create room'));
        } finally {
            setCreatingRoom(false);
        }
    };

    const openCreateAgentForm = () => {
        setEditingAgentId(null);
        setAgentHandle('');
        setAgentName('');
        setAgentHarness('claude');
        setAgentModel('');
        setAgentDir('');
        setAgentMachineIds(myMachines.filter(m => m.active).slice(0, 1).map(m => m.id));
        setAgentOfflinePolicy('fallback');
        setAgentPermTier('readonly');
        setAgentEnabled(true);
        setShowAgentForm(true);
    };

    const openEditAgentForm = (a: OrgAgentView) => {
        setEditingAgentId(a.id);
        setAgentHandle(a.handle);
        setAgentName(a.displayName);
        setAgentHarness(a.harness);
        setAgentModel(a.model ?? '');
        setAgentDir(a.directory ?? '');
        setAgentMachineIds(a.machineIds);
        setAgentOfflinePolicy(a.offlinePolicy);
        setAgentPermTier(a.permissionTier);
        setAgentEnabled(a.enabled);
        setShowAgentForm(true);
    };

    const handleSaveAgent = async () => {
        if (!org || !agentName.trim() || agentMachineIds.length === 0) {
            toast.error(c.zh ? '请填写名称并至少选择 1 台宿主机' : 'Provide a name and select at least 1 host machine');
            return;
        }
        try {
            if (editingAgentId) {
                const { agent } = await apiOrgs.updateAgent(org.id, editingAgentId, {
                    displayName: agentName.trim(),
                    harness: agentHarness,
                    model: agentModel.trim() || null,
                    directory: agentDir.trim() || null,
                    machineIds: agentMachineIds,
                    offlinePolicy: agentOfflinePolicy,
                    permissionTier: agentPermTier,
                    enabled: agentEnabled,
                });
                const nextAgents = agents.map(x => x.id === agent.id ? agent : x);
                setAgents(nextAgents);
                useWorkspaceStore.getState().setOrgAgents(org.id, nextAgents);
                toast.success(c.zh ? `已更新 @${agent.handle}` : `Updated @${agent.handle}`);
            } else {
                if (!agentHandle.trim()) {
                    toast.error(c.zh ? '请填写 @handle' : 'Provide an @handle');
                    return;
                }
                const { agent } = await apiOrgs.createAgent(org.id, {
                    handle: agentHandle.trim().toLowerCase(),
                    displayName: agentName.trim(),
                    harness: agentHarness,
                    model: agentModel.trim() || undefined,
                    directory: agentDir.trim() || undefined,
                    machineIds: agentMachineIds,
                    offlinePolicy: agentOfflinePolicy,
                    permissionTier: agentPermTier,
                });
                const nextAgents = [...agents, agent];
                setAgents(nextAgents);
                useWorkspaceStore.getState().setOrgAgents(org.id, nextAgents);
                toast.success(c.zh ? `已注册 @${agent.handle}` : `Registered @${agent.handle}`);
            }
            setShowAgentForm(false);
            setEditingAgentId(null);
        } catch (err) {
            toast.error(err instanceof OrgApiError ? err.code : (c.zh ? '保存 Agent 失败' : 'Failed to save agent'));
        }
    };

    const toggleMachineInPool = (machineId: string) => {
        setAgentMachineIds(prev => prev.includes(machineId) ? prev.filter(id => id !== machineId) : [...prev, machineId]);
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

    const handleConvertMessageToIssue = async (messageId: string) => {
        if (!selectedRoomId || !org) return;
        try {
            const { issue } = await apiOrgs.convertRoomMessageToIssue(selectedRoomId, messageId);
            toast.success(c.zh ? `已转为团队 Issue ${issue.issueKey}` : `Converted to Team Issue ${issue.issueKey}`);
        } catch (err) {
            const code = err instanceof OrgApiError ? err.code : '';
            if (code === 'team_required_for_issue') {
                toast.error(c.zh ? '请先在「团队」页创建至少一个 Team' : 'Create a Team first under Teams');
            } else {
                toast.error(c.zh ? '转为 Issue 失败' : 'Failed to convert to Issue');
            }
        }
    };

    const copyJoinLink = () => {
        if (!org) return;
        const url = `${window.location.origin}/join/${org.slug}`;
        void navigator.clipboard?.writeText(url);
        toast.success(c.copiedJoinLink(url));
    };

    if (loading || !org) {
        return (
            <div className="org-page">
                <div className="org-page-inner"><div className="org-center-spinner"><Spinner /></div></div>
            </div>
        );
    }

    const totalRoomUnread = rooms.reduce((sum, r) => sum + (r.unreadCount ?? 0), 0);
    const showQuickAgentBanner = !quickDismissed && firstOnlineMachine !== null && myRegisteredAgentsCount === 0;
    const quickAgentHostLabel = firstOnlineMachine?.metadata?.displayName || firstOnlineMachine?.metadata?.host || firstOnlineMachine?.id || '';
    const isRoomsTab = tab === 'rooms';
    const myDisplayName =
        [myProfile?.firstName, myProfile?.lastName].filter(Boolean).join(' ').trim() ||
        myProfile?.username ||
        members.find((m) => m.accountId === myAccountId)?.displayName ||
        '';

    return (
        <div className={`org-page ${isRoomsTab ? 'org-page--fixed org-page--im' : ''}`}>
            {wizardOpen && (
                <AgentPolicyWizardModal
                    orgId={org.id}
                    zh={c.zh}
                    editingAgent={wizardAgent}
                    teams={teams}
                    myMachines={myMachines}
                    onClose={() => { setWizardOpen(false); setWizardAgent(null); }}
                    onSaved={loadOrgData}
                />
            )}

            {/* B-1038: Feishu Dual-Pane Create Room Modal (smart auto-name + batch invite) */}
            {showNewRoom && (
                <CreateRoomModal
                    zh={c.zh}
                    myAccountId={myAccountId}
                    myDisplayName={myDisplayName}
                    members={members}
                    agents={agents}
                    submitting={creatingRoom}
                    onClose={() => setShowNewRoom(false)}
                    onCreate={handleCreateRoom}
                />
            )}

            {/* TAB 1: FULL-BLEED FEISHU-STYLE MIXED HUMAN x AGENT ROOMS (NO outer org header!) */}
            {isRoomsTab ? (
                <div className={`org-rooms-layout org-rooms-layout--single org-rooms-layout--bleed ${mobileRoomOpen && selectedRoomId ? 'org-rooms-layout--room-open' : ''}`}>
                    {/* Mobile-only room list (<=780px); hidden on desktop where left global sidebar lists rooms */}
                    <div className="org-rooms-sidebar">
                        <div className="org-mobile-rooms-head">
                            <div className="org-header-left">
                                <BackButton />
                                <span style={{ fontWeight: 600, fontSize: 15 }}>{org.name}</span>
                            </div>
                            <Button variant="secondary" size="sm" onClick={() => setShowNewRoom(true)}>
                                <Plus size={14} /> {c.newRoom}
                            </Button>
                        </div>
                        {rooms.length === 0 ? (
                            <div className="org-muted" style={{ padding: 12 }}>{c.emptyRoomList}</div>
                        ) : rooms.map((r) => (
                            <button
                                key={r.id}
                                type="button"
                                className={`org-room-item ${selectedRoomId === r.id ? 'org-room-item--active' : ''}`}
                                onClick={() => {
                                    setSelectedRoomId(r.id);
                                    setMobileRoomOpen(true);
                                    navigate(`/org/${encodeURIComponent(org.slug)}/rooms/${encodeURIComponent(r.id)}`, { replace: true });
                                }}
                            >
                                <span className="org-room-item-top">
                                    <span style={{ fontWeight: 500, fontSize: 13 }}># {r.name}</span>
                                    {(r.unreadCount ?? 0) > 0 && (
                                        <span className="org-badge org-badge--danger">{r.unreadCount}</span>
                                    )}
                                </span>
                                <span className="org-faint">
                                    {r.hasUnreadMention && (r.unreadCount ?? 0) > 0 ? (c.zh ? '[有人@你] ' : '[@you] ') : ''}
                                    {r.lastMessagePreview
                                        ? (r.lastMessageSenderName ? `${r.lastMessageSenderName}: ${r.lastMessagePreview}` : r.lastMessagePreview)
                                        : `${r.participantCount} ${c.zh ? '位成员' : 'members'}`}
                                </span>
                            </button>
                        ))}
                    </div>

                    <OrgRoomView
                        c={c}
                        orgSlug={org.slug}
                        orgName={org.name}
                        roomDetail={roomDetail}
                        roomLoading={roomLoading}
                        selectedRoomId={selectedRoomId}
                        initialUnreadSeq={initialUnreadSeq}
                        members={members}
                        agents={agents}
                        myMachines={myMachines}
                        myAccountId={myAccountId}
                        isAdmin={isAdmin}
                        showQuickAgentBanner={showQuickAgentBanner}
                        quickAgentHostLabel={quickAgentHostLabel}
                        suggestedQuickHandle={suggestedQuickHandle}
                        quickRegistering={quickRegistering}
                        onQuickRegisterAgent={handleQuickRegisterAgent}
                        onDismissQuickAgent={() => setQuickDismissed(true)}
                        onMobileBack={() => setMobileRoomOpen(false)}
                        onCopyJoinLink={copyJoinLink}
                        onSendMessage={handleSendMessage}
                        onToggleReaction={handleToggleReaction}
                        onRecallMessage={handleRecallMessage}
                        onPinMessage={handlePinMessage}
                        onSaveToContext={handleSaveMessageToContext}
                        onConvertToIssue={handleConvertMessageToIssue}
                        onBatchInvite={handleBatchInviteToRoom}
                        onRemoveParticipant={handleRemoveParticipant}
                        onUpdateRoom={handleUpdateRoom}
                        onRetryDispatch={handleRetryDispatch}
                        onCancelDispatch={handleCancelDispatch}
                        onOpenMyProfile={() => navigate('/profile')}
                        onOpenOrgAgents={() => navigate(`/org/${encodeURIComponent(org.slug)}?tab=people`)}
                        retryingDispatchId={retryingDispatchId}
                        cancellingDispatchId={cancellingDispatchId}
                    />
                </div>
            ) : (
            <div className="org-page-inner org-page-inner--wide org-page-inner--scroll">
                <div className="org-header">
                    <div className="org-header-left">
                        <BackButton />
                        <div>
                            <div className="org-row-title">
                                <Building2 size={20} />
                                <h1 className="org-title">{org.name}</h1>
                                <span className="org-badge">@{org.slug}</span>
                                <span className="org-badge">{org.role}</span>
                            </div>
                            <div className="org-subtitle">
                                {c.membersCount(org.memberCount)} · {c.agentsCount(org.agentCount)} · {c.roomsCount(org.roomCount)}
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

                <div className="org-tabs">
                    <button type="button" className="org-tab" onClick={() => setTab('rooms')}>
                        <MessageSquare size={14} /> {c.tabRooms} ({rooms.length})
                        {totalRoomUnread > 0 && <span className="org-badge org-badge--danger">{totalRoomUnread}</span>}
                    </button>
                    <button type="button" className={`org-tab ${tab === 'teams' ? 'org-tab--active' : ''}`} data-hub-tab="teams" onClick={() => setTab('teams')}>
                        <Layers size={14} /> {c.zh ? `团队 & Issues (${teams.length})` : `Teams & Issues (${teams.length})`}
                    </button>
                    <button type="button" className={`org-tab ${tab === 'handoffs' ? 'org-tab--active' : ''}`} data-hub-tab="handoffs" onClick={() => setTab('handoffs')}>
                        <ArrowRightLeft size={14} /> {c.zh ? '跨会话交接' : 'Handoffs'}
                    </button>
                    <button type="button" className={`org-tab ${tab === 'people' ? 'org-tab--active' : ''}`} data-hub-tab="people" onClick={() => setTab('people')}>
                        <Users size={14} /> {c.tabPeople} ({members.length} / {agents.length})
                    </button>
                    <button type="button" className={`org-tab ${tab === 'shared' ? 'org-tab--active' : ''}`} data-hub-tab="shared" onClick={() => setTab('shared')}>
                        <Share2 size={14} /> {c.zh ? '项目 & 共享' : 'Projects & Shared'} ({shares.length + projects.length})
                    </button>
                    <button type="button" className={`org-tab ${tab === 'context' ? 'org-tab--active' : ''}`} data-hub-tab="context" onClick={() => setTab('context')}>
                        <BookOpen size={14} /> {c.zh ? '上下文 & 安全' : 'Context & Security'}
                    </button>
                </div>

                {/* B-1041: TEAMS & TEAM ISSUES CLOSED LOOP */}
                {tab === 'teams' && (
                    <TeamWorkspacePanel
                        orgId={org.id}
                        orgSlug={org.slug}
                        mode="teams"
                        zh={c.zh}
                        isAdmin={isAdmin}
                        myAccountId={myAccountId}
                        agents={agents}
                        myMachines={myMachines}
                        onRefreshOrg={loadOrgData}
                    />
                )}

                {/* B-1041: CROSS-SESSION DIRECT BOT HANDOFFS */}
                {tab === 'handoffs' && (
                    <TeamWorkspacePanel
                        orgId={org.id}
                        orgSlug={org.slug}
                        mode="handoffs"
                        zh={c.zh}
                        isAdmin={isAdmin}
                        myAccountId={myAccountId}
                        agents={agents}
                        myMachines={myMachines}
                        onRefreshOrg={loadOrgData}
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
                                        <Shield size={14} /> {c.zh ? '向导注册 Bot' : 'Bot Policy Wizard'}
                                    </Button>
                                    <Button size="sm" onClick={() => showAgentForm ? setShowAgentForm(false) : openCreateAgentForm()}>
                                        <Plus size={14} /> {c.registerAgent}
                                    </Button>
                                </div>
                            </div>

                            {showAgentForm && (
                                <div className="org-card org-card--nested">
                                    <div className="org-field-label">{editingAgentId ? c.editAgent : c.registerAgent}</div>
                                    <div className="org-form-grid">
                                        {!editingAgentId && (
                                            <div className="org-field">
                                                <label className="org-field-label">@handle</label>
                                                <Input placeholder="infra-bot" value={agentHandle} onChange={(e) => setAgentHandle(e.target.value)} />
                                            </div>
                                        )}
                                        <div className="org-field">
                                            <label className="org-field-label">{c.zh ? '显示名称' : 'Display name'}</label>
                                            <Input placeholder="Infra Bot" value={agentName} onChange={(e) => setAgentName(e.target.value)} />
                                        </div>
                                        <div className="org-field">
                                            <label className="org-field-label">Harness</label>
                                            <SelectMenu<OrgAgentHarness>
                                                value={agentHarness}
                                                label="Harness"
                                                options={[
                                                    { value: 'claude', label: 'Claude Code' },
                                                    { value: 'codex', label: 'Codex' },
                                                    { value: 'gemini', label: 'Gemini CLI' },
                                                    { value: 'pi', label: 'pi' },
                                                    { value: 'agy', label: 'Antigravity CLI' },
                                                ]}
                                                onChange={(v) => setAgentHarness(v)}
                                            />
                                        </div>
                                        <div className="org-field">
                                            <label className="org-field-label">{c.zh ? '权限档位' : 'Permission tier'}</label>
                                            <SelectMenu<OrgAgentPermissionTier>
                                                value={agentPermTier}
                                                label={c.zh ? '权限档位' : 'Permission tier'}
                                                options={[
                                                    { value: 'readonly', label: c.zh ? 'readonly（只读 / plan）' : 'readonly (plan)' },
                                                    { value: 'owner_gated', label: c.zh ? 'owner_gated（需主人审批）' : 'owner_gated (owner approval)' },
                                                    { value: 'autonomous', label: c.zh ? 'autonomous（自主执行）' : 'autonomous' },
                                                ]}
                                                onChange={(v) => setAgentPermTier(v)}
                                            />
                                        </div>
                                        <div className="org-field">
                                            <label className="org-field-label">{c.zh ? '离线策略' : 'Offline policy'}</label>
                                            <SelectMenu<OrgAgentOfflinePolicy>
                                                value={agentOfflinePolicy}
                                                label={c.zh ? '离线策略' : 'Offline policy'}
                                                options={[
                                                    { value: 'fallback', label: c.zh ? 'fallback（按顺位切备机）' : 'fallback (next online machine)' },
                                                    { value: 'queue', label: c.zh ? 'queue（主机器离线时排队等待）' : 'queue (wait for primary)' },
                                                ]}
                                                onChange={(v) => setAgentOfflinePolicy(v)}
                                            />
                                        </div>
                                        <div className="org-field">
                                            <label className="org-field-label">{c.zh ? '工作目录（可选）' : 'Directory (optional)'}</label>
                                            <Input placeholder="/path/to/repo" value={agentDir} onChange={(e) => setAgentDir(e.target.value)} />
                                        </div>
                                        <div className="org-field">
                                            <label className="org-field-label">{c.zh ? '模型（可选）' : 'Model (optional)'}</label>
                                            <Input placeholder={c.zh ? '留空使用默认' : 'Default (optional)'} value={agentModel} onChange={(e) => setAgentModel(e.target.value)} />
                                        </div>
                                        {editingAgentId && (
                                            <div className="org-field">
                                                <label className="org-field-label">{c.zh ? '状态' : 'Status'}</label>
                                                <SelectMenu<'on' | 'off'>
                                                    value={agentEnabled ? 'on' : 'off'}
                                                    label={c.zh ? '状态' : 'Status'}
                                                    options={[
                                                        { value: 'on', label: c.zh ? '已启用' : 'Enabled' },
                                                        { value: 'off', label: c.zh ? '已停用' : 'Disabled' },
                                                    ]}
                                                    onChange={(v) => setAgentEnabled(v === 'on')}
                                                />
                                            </div>
                                        )}
                                    </div>

                                    <div className="org-field">
                                        <label className="org-field-label">
                                            {c.zh ? '选择宿主机池（按点击先后顺序作为主/备优先级）' : 'Host machine pool (click in priority order)'}
                                        </label>
                                        <div className="org-machine-order">
                                            {(() => {
                                                const byId = new Map(myMachines.map(m => [m.id, {
                                                    id: m.id,
                                                    label: m.metadata?.displayName || m.metadata?.host || m.id,
                                                    active: Boolean(m.active),
                                                }]));
                                                for (const boundId of agentMachineIds) {
                                                    if (!byId.has(boundId)) {
                                                        byId.set(boundId, { id: boundId, label: boundId, active: false });
                                                    }
                                                }
                                                const poolOptions = Array.from(byId.values());
                                                if (poolOptions.length === 0) {
                                                    return <div className="org-muted">{c.zh ? '你当前账号下暂无已连接机器。' : 'No machines connected to your account.'}</div>;
                                                }
                                                return poolOptions.map((m) => {
                                                    const idx = agentMachineIds.indexOf(m.id);
                                                    return (
                                                        <div key={m.id} className={`org-machine-chip ${idx >= 0 ? 'org-machine-chip--selected' : ''}`}>
                                                            <span className="org-row-title">
                                                                <span className={`org-dot ${m.active ? 'org-dot--live' : ''}`} />
                                                                <span>{m.label}</span>
                                                                {idx >= 0 && <span className="org-badge org-badge--live">#{idx + 1}</span>}
                                                            </span>
                                                            <Button
                                                                variant={idx >= 0 ? 'ghost' : 'secondary'}
                                                                size="sm"
                                                                onClick={() => toggleMachineInPool(m.id)}
                                                            >
                                                                {idx >= 0 ? c.remove : (c.zh ? '加入池' : 'Add')}
                                                            </Button>
                                                        </div>
                                                    );
                                                });
                                            })()}
                                        </div>
                                    </div>

                                    <div className="org-actions">
                                        <Button size="sm" onClick={handleSaveAgent}>{c.save}</Button>
                                        <Button variant="ghost" size="sm" onClick={() => { setShowAgentForm(false); setEditingAgentId(null); }}>{c.cancel}</Button>
                                    </div>
                                </div>
                            )}

                            {agents.length === 0 ? (
                                <div className="org-muted">{c.zh ? '组织内尚未注册命名 Agent。' : 'No named org agents registered yet.'}</div>
                            ) : agents.map((a) => {
                                const canManageAgent = isAdmin || (myAccountId && a.ownerAccountId === myAccountId);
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
                                    ...(canManageAgent ? [{
                                        key: 'policy-wizard',
                                        label: c.zh ? '配置人设与安全策略向导' : 'Persona & Security Policy Wizard',
                                        icon: Shield,
                                        onSelect: () => { setWizardAgent(a); setWizardOpen(true); },
                                    }, {
                                        key: 'pause',
                                        label: a.paused ? (c.zh ? '恢复外部接单' : 'Resume intake') : (c.zh ? '暂停外部接单 (Kill Switch)' : 'Pause intake (Kill Switch)'),
                                        icon: a.paused ? PlayCircle : PauseCircle,
                                        onSelect: () => void togglePause(),
                                    }, {
                                        key: 'edit',
                                        label: c.edit,
                                        icon: Pencil,
                                        onSelect: () => openEditAgentForm(a),
                                    }, {
                                        key: 'delete',
                                        label: c.zh ? '删除 Agent' : 'Delete Agent',
                                        icon: Trash2,
                                        danger: true,
                                        separatorBefore: true,
                                        onSelect: async () => {
                                            try {
                                                await apiOrgs.deleteAgent(org.id, a.id);
                                                setAgents(prev => prev.filter(x => x.id !== a.id));
                                                toast.success(c.zh ? `已删除 @${a.handle}` : `Deleted @${a.handle}`);
                                            } catch (err) {
                                                toast.error(err instanceof OrgApiError ? err.code : 'Delete failed');
                                            }
                                        },
                                    }] : []),
                                ];
                                return (
                                    /* touch-parity-allow: policy, edit, pause and delete actions are rendered as inline buttons on the row */
                                    <ActionContextMenu key={a.id} items={agentMenu} sheetTitle={`@${a.handle}`}>
                                    <div className="org-card-row" data-org-agent-row={a.handle}>
                                        <div>
                                            <div className="org-row-title">
                                                <span className={`org-dot ${a.online && !a.paused ? 'org-dot--live' : ''}`} />
                                                <ProviderLogo harness={a.harness} model={a.model} size={15} framed />
                                                <span style={{ fontWeight: 600 }}>@{a.handle}</span>
                                                <span>{a.displayName}</span>
                                                <span className="org-badge">{a.harness}</span>
                                                <span className="org-badge">{a.permissionTier}</span>
                                                {a.acceptMode && <span className="org-badge">{a.acceptMode}</span>}
                                                {a.paused && <span className="org-badge org-badge--warn">{c.zh ? '已熔断暂停' : 'paused'}</span>}
                                                {a.approvalStatus === 'pending' && <span className="org-badge org-badge--warn">{c.zh ? '待管理员审批' : 'pending approval'}</span>}
                                                {!a.enabled && <span className="org-badge org-badge--warn">{c.zh ? '已停用' : 'disabled'}</span>}
                                            </div>
                                            <div className="org-faint">
                                                Owner: {a.ownerDisplayName} · {a.machineIds.length} {c.zh ? '台宿主机' : (a.machineIds.length === 1 ? 'host' : 'hosts')}
                                                {a.activeMachineId
                                                    ? ` · ${c.zh ? '当前在线路由' : 'active'}: ${myMachines.find(m => m.id === a.activeMachineId)?.metadata?.displayName || myMachines.find(m => m.id === a.activeMachineId)?.metadata?.host || a.activeMachineId}`
                                                    : (c.zh ? ' · 当前离线' : ' · offline')}
                                            </div>
                                        </div>
                                        {canManageAgent && (
                                            <div className="org-actions">
                                                <Button variant="ghost" size="sm" data-agent-policy-btn={a.handle} onClick={() => { setWizardAgent(a); setWizardOpen(true); }}>
                                                    <Shield size={13} /> {c.zh ? '策略' : 'Policy'}
                                                </Button>
                                                <Button variant="ghost" size="sm" onClick={() => void togglePause()} title={a.paused ? (c.zh ? '恢复接单' : 'Resume') : (c.zh ? '暂停接单' : 'Pause')}>
                                                    {a.paused ? <PlayCircle size={13} /> : <PauseCircle size={13} />}
                                                </Button>
                                                <Button variant="ghost" size="sm" onClick={() => openEditAgentForm(a)}>
                                                    <Pencil size={13} /> {c.edit}
                                                </Button>
                                                <Button
                                                    variant="ghost"
                                                    size="sm"
                                                    onClick={async () => {
                                                        try {
                                                            await apiOrgs.deleteAgent(org.id, a.id);
                                                            setAgents(prev => prev.filter(x => x.id !== a.id));
                                                            toast.success(c.zh ? `已删除 @${a.handle}` : `Deleted @${a.handle}`);
                                                        } catch (err) {
                                                            toast.error(err instanceof OrgApiError ? err.code : 'Delete failed');
                                                        }
                                                    }}
                                                >
                                                    <Trash2 size={14} />
                                                </Button>
                                            </div>
                                        )}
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
                                                <span className="org-badge">{m.role}</span>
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
                                                        ...(isOwner ? [{ value: 'owner' as const, label: 'owner' }] : []),
                                                        { value: 'admin', label: 'admin' },
                                                        { value: 'member', label: 'member' },
                                                        { value: 'guest', label: 'guest' },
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
                        <TeamWorkspacePanel
                            orgId={org.id}
                            orgSlug={org.slug}
                            mode="projects"
                            zh={c.zh}
                            isAdmin={isAdmin}
                            myAccountId={myAccountId}
                            agents={agents}
                            myMachines={myMachines}
                            onRefreshOrg={loadOrgData}
                        />
                        <div className="org-card">
                            <div style={{ fontWeight: 600, fontSize: 15 }}>
                                {c.zh ? `共享给组织的会话 (${shares.length})` : `Sessions shared with org (${shares.length})`}
                            </div>
                            {shares.length === 0 ? (
                                <div className="org-muted">
                                    {c.zh
                                        ? '暂无会话共享给组织。在任意会话点击「分享 → 分享到组织」即可加入此处。'
                                        : 'No sessions shared with this org yet. Use Share -> Share with org in any session.'}
                                </div>
                            ) : shares.map((s) => (
                                <div key={s.id} className="org-card-row">
                                    <div>
                                        <Link to={`/session/${encodeURIComponent(s.sessionId)}`} className="org-link">
                                            {c.zh ? `会话 ${s.sessionId.slice(0, 12)}` : `Session ${s.sessionId.slice(0, 12)}`}
                                        </Link>
                                        <div className="org-faint">
                                            {s.sharedByName} · {s.role} · {new Date(s.updatedAt).toLocaleString()}
                                        </div>
                                    </div>
                                    <div className="org-actions">
                                        <Link className="org-msg-workcard" to={`/session/${encodeURIComponent(s.sessionId)}`}>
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
                            ))}
                        </div>

                        <div className="org-card">
                            <div style={{ fontWeight: 600, fontSize: 15 }}>
                                {c.zh ? `组织可见项目 (${projects.length})` : `Org-visible projects (${projects.length})`}
                            </div>
                            {projects.length === 0 ? (
                                <div className="org-muted">
                                    {c.zh
                                        ? '暂无项目挂到本组织下（组织无需默认项目，可按需关联）。'
                                        : 'No projects attached to this org yet (projects are optional).'}
                                </div>
                            ) : projects.map((p) => (
                                <div key={p.id} className="org-card-row">
                                    <div className="org-row-title">
                                        <FolderKanban size={15} />
                                        <Link to={`/projects/${encodeURIComponent(p.id)}`} className="org-link">{p.name}</Link>
                                    </div>
                                    <span className="org-faint">{p.goal ?? ''}</span>
                                </div>
                            ))}
                        </div>
                    </div>
                )}

                {/* TAB 4: ORG CONTEXT & SECURITY AUDIT */}
                {tab === 'context' && (
                    <div className="org-stack">
                        <ContextDocsEditor
                            scope="org"
                            scopeId={org.id}
                            canEdit={isAdmin}
                            heading={c.zh ? `${org.name} 组织上下文` : `${org.name} Org Context`}
                            description={c.zh
                                ? '自动注入所有组织成员的跨机器、跨 Harness 会话首轮（管理员可编辑，全员只读）。'
                                : 'Injects automatically on turn 1 across all members\' machines and harnesses (editable by org admins).'}
                        />
                        <TeamWorkspacePanel
                            orgId={org.id}
                            orgSlug={org.slug}
                            mode="security"
                            zh={c.zh}
                            isAdmin={isAdmin}
                            myAccountId={myAccountId}
                            agents={agents}
                            myMachines={myMachines}
                            onRefreshOrg={loadOrgData}
                        />
                    </div>
                )}
            </div>
            )}
        </div>
    );
}
