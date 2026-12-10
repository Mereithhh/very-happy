import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
    ArrowLeft,
    BookOpen,
    Bot,
    Building2,
    Copy,
    CornerUpLeft,
    ExternalLink,
    FolderKanban,
    Lock,
    MessageSquare,
    Pencil,
    Plus,
    RefreshCw,
    RotateCw,
    Send,
    Share2,
    Sparkles,
    Trash2,
    UserPlus,
    Users,
    X,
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
    OrgRoomMessageView,
    OrgRoomSummaryView,
    OrgSessionShareView,
    OrgSummaryView,
} from '@slopus/happy-wire';
import { BackButton } from '@/app/BackButton';
import { useTranslation } from '@/i18n/useTranslation';
import { Markdown } from '@/screens/session/Markdown';
import { useAllMachines, storage } from '@/sync/storage';
import { useWorkspaceStore } from '@/sync/workspaceStore';
import {
    apiOrgs,
    bumpOrgUnreadTotal,
    extractActiveMentionQuery,
    insertMentionHandle,
    OrgApiError,
    reduceOrgRoomEvent,
    setActiveOrgRoomId,
    subscribeOrgRoomEvents,
} from '@/sync/apiOrgs';
import { Button, EmptyState, Input, Spinner, toast } from '@/ui';
import { SelectMenu } from '@/ui/SelectMenu';
import { ContextDocsEditor } from './ContextDocsEditor';
import { orgCopy } from './orgCopy';
import './orgs.css';

type HubTab = 'rooms' | 'people' | 'shared' | 'context';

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
        return (t === 'people' || t === 'shared' || t === 'context') ? t : 'rooms';
    });

    const [members, setMembers] = useState<OrgMemberView[]>([]);
    const [agents, setAgents] = useState<OrgAgentView[]>([]);
    const [rooms, setRooms] = useState<OrgRoomSummaryView[]>([]);
    const [shares, setShares] = useState<OrgSessionShareView[]>([]);
    const [projects, setProjects] = useState<Array<{ id: string; name: string; goal: string | null; updatedAt: number }>>([]);
    const [invites, setInvites] = useState<OrgInviteView[]>([]);

    const [selectedRoomId, setSelectedRoomId] = useState<string | null>(routeRoomId ?? null);
    const [mobileRoomOpen, setMobileRoomOpen] = useState(Boolean(routeRoomId));
    const [roomDetail, setRoomDetail] = useState<OrgRoomDetailView | null>(null);
    const [roomLoading, setRoomLoading] = useState(false);

    // Room composer state + @mention keyboard autocomplete + quote reply + participants drawer
    const [draft, setDraft] = useState('');
    const [cursorPos, setCursorPos] = useState(0);
    const [mentionIndex, setMentionIndex] = useState(0);
    const [replyToMsg, setReplyToMsg] = useState<OrgRoomMessageView | null>(null);
    const [showParticipants, setShowParticipants] = useState(false);
    const [retryingDispatchId, setRetryingDispatchId] = useState<string | null>(null);
    const [quickRegistering, setQuickRegistering] = useState(false);
    const [quickDismissed, setQuickDismissed] = useState(false);
    const [sending, setSending] = useState(false);
    const composerRef = useRef<HTMLTextAreaElement | null>(null);
    const messagesEndRef = useRef<HTMLDivElement | null>(null);
    const roomsRef = useRef<OrgRoomSummaryView[]>([]);
    roomsRef.current = rooms;

    // Create Room form
    const [showNewRoom, setShowNewRoom] = useState(false);
    const [newRoomName, setNewRoomName] = useState('');
    const [newRoomDesc, setNewRoomDesc] = useState('');
    const [newRoomVisibility, setNewRoomVisibility] = useState<'org' | 'private'>('org');
    const [newRoomAgentIds, setNewRoomAgentIds] = useState<string[]>([]);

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
            const [mRes, aRes, rRes, sRes, pRes] = await Promise.all([
                apiOrgs.listMembers(loaded.id, loaded.role === 'owner' || loaded.role === 'admin'),
                apiOrgs.listAgents(loaded.id),
                apiOrgs.listRooms(loaded.id),
                apiOrgs.listSharedSessions(loaded.id),
                apiOrgs.listOrgProjects(loaded.id),
            ]);
            setMembers(mRes.members);
            setAgents(aRes.agents);
            setRooms(rRes.rooms);
            setShares(sRes.shares);
            setProjects(pRes.projects);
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
        setShowParticipants(false);
        setReplyToMsg(null);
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
            setShowParticipants(false);
            setReplyToMsg(null);
        }
    }, [routeRoomId]);

    // Sync ?tab=, ?newRoom=1, ?newAgent=1 shortcuts from OrgSidebarBody
    useEffect(() => {
        const qTab = searchParams.get('tab');
        if (qTab === 'people' || qTab === 'shared' || qTab === 'context' || qTab === 'rooms') {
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
            setRooms((prev) => prev.map(r => r.id === rid ? { ...r, unreadCount: 0 } : r));
            if (org) useWorkspaceStore.getState().markRoomReadLocal(org.id, rid);
            if (cleared > 0) bumpOrgUnreadTotal(-cleared);
        } catch { /* best effort */ }
    }, [org]);

    const loadRoomDetail = useCallback(async (rid: string) => {
        setRoomLoading(true);
        try {
            const detail = await apiOrgs.getRoom(rid, 100);
            setRoomDetail(detail);
            const lastSeq = detail.messages[detail.messages.length - 1]?.seq ?? detail.room.lastMessageSeq;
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

    // Real-time room updates from WS ephemeral events (canonical `evt.kind`)
    useEffect(() => {
        return subscribeOrgRoomEvents((evt) => {
            if (org && evt.orgId !== org.id) return;
            if (evt.roomId === selectedRoomId && tab === 'rooms') {
                if (evt.kind === 'participant') {
                    void loadRoomDetail(evt.roomId);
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

    useEffect(() => {
        messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }, [roomDetail?.messages.length]);

    const mentionQuery = useMemo(() => extractActiveMentionQuery(draft, cursorPos), [draft, cursorPos]);
    const roomAgents = useMemo(
        () => (roomDetail?.participants ?? []).filter(p => p.kind === 'agent' && p.handle),
        [roomDetail],
    );
    const mentionSuggestions = useMemo(() => {
        if (!mentionQuery) return [];
        return roomAgents.filter(a =>
            (a.handle ?? '').toLowerCase().includes(mentionQuery.query) ||
            a.displayName.toLowerCase().includes(mentionQuery.query),
        );
    }, [mentionQuery, roomAgents]);

    useEffect(() => {
        setMentionIndex(0);
    }, [mentionQuery?.query, mentionSuggestions.length]);

    const pickMention = (handle: string) => {
        if (!mentionQuery) return;
        const { nextText, nextCursor } = insertMentionHandle(draft, mentionQuery.start, cursorPos, handle);
        setDraft(nextText);
        setCursorPos(nextCursor);
        setMentionIndex(0);
        requestAnimationFrame(() => {
            composerRef.current?.focus();
            composerRef.current?.setSelectionRange(nextCursor, nextCursor);
        });
    };

    const handleSendMessage = async () => {
        const body = draft.trim();
        if (!body || !selectedRoomId || sending) return;
        setSending(true);
        try {
            const res = await apiOrgs.postRoomMessage(selectedRoomId, body, replyToMsg?.id);
            setDraft('');
            setCursorPos(0);
            setReplyToMsg(null);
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
        } catch (err) {
            toast.error(err instanceof OrgApiError ? err.code : (c.zh ? '发送失败' : 'Failed to send'));
        } finally {
            setSending(false);
        }
    };

    const handleAddHumanToRoom = async (accountId: string) => {
        if (!selectedRoomId || !accountId) return;
        try {
            await apiOrgs.addRoomParticipant(selectedRoomId, { kind: 'human', accountId });
            await loadRoomDetail(selectedRoomId);
            toast.success(c.addedColleague);
        } catch (err) {
            toast.error(err instanceof OrgApiError ? err.code : (c.zh ? '添加失败' : 'Failed to add member'));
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

    const handleCreateRoom = async () => {
        if (!org || !newRoomName.trim()) return;
        try {
            const { room } = await apiOrgs.createRoom(org.id, {
                name: newRoomName.trim(),
                description: newRoomDesc.trim() || undefined,
                visibility: newRoomVisibility,
                agentIds: newRoomAgentIds,
            });
            const nextRooms = [room, ...rooms];
            setRooms(nextRooms);
            useWorkspaceStore.getState().setOrgRooms(org.id, nextRooms);
            setSelectedRoomId(room.id);
            setMobileRoomOpen(true);
            setShowNewRoom(false);
            setNewRoomName('');
            setNewRoomDesc('');
            setNewRoomAgentIds([]);
            navigate(`/org/${encodeURIComponent(org.slug)}/rooms/${encodeURIComponent(room.id)}`);
            toast.success(c.zh ? `已创建群聊 ${room.name}` : `Created #${room.name}`);
        } catch (err) {
            toast.error(err instanceof OrgApiError ? err.code : (c.zh ? '创建群聊失败' : 'Failed to create room'));
        }
    };

    const handleAddAgentToRoom = async (agentId: string) => {
        if (!selectedRoomId || !agentId) return;
        try {
            await apiOrgs.addRoomParticipant(selectedRoomId, { kind: 'agent', agentId });
            await loadRoomDetail(selectedRoomId);
            toast.success(c.zh ? '已拉入 Agent' : 'Agent added to room');
        } catch (err) {
            toast.error(err instanceof OrgApiError ? err.code : (c.zh ? '拉入失败' : 'Failed to add agent'));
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

    const availableAgentsToAdd = agents.filter(
        a => a.enabled && !(roomDetail?.participants ?? []).some(p => p.agentId === a.id),
    );
    const availableMembersToAdd = members.filter(
        m => m.status === 'active' && !(roomDetail?.participants ?? []).some(p => p.kind === 'human' && p.accountId === m.accountId),
    );
    const messagesById = new Map((roomDetail?.messages ?? []).map((m) => [m.id, m]));
    const totalRoomUnread = rooms.reduce((sum, r) => sum + (r.unreadCount ?? 0), 0);
    const showGettingStarted = rooms.length === 0 || agents.length === 0;
    const showQuickAgentBanner = !quickDismissed && firstOnlineMachine !== null && myRegisteredAgentsCount === 0;
    const isFixedRoomsTab = tab === 'rooms' && !showNewRoom && !showGettingStarted;

    return (
        <div className={`org-page ${isFixedRoomsTab ? 'org-page--fixed' : ''}`}>
            <div className={`org-page-inner org-page-inner--wide ${isFixedRoomsTab ? '' : 'org-page-inner--scroll'}`}>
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
                                {org.domains.length > 0 ? ` · ${org.domains.map(d => `@${d}`).join(', ')}` : ''}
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
                    <button type="button" className={`org-tab ${tab === 'rooms' ? 'org-tab--active' : ''}`} onClick={() => setTab('rooms')}>
                        <MessageSquare size={14} /> {c.tabRooms} ({rooms.length})
                        {totalRoomUnread > 0 && <span className="org-badge org-badge--danger">{totalRoomUnread}</span>}
                    </button>
                    <button type="button" className={`org-tab ${tab === 'people' ? 'org-tab--active' : ''}`} onClick={() => setTab('people')}>
                        <Users size={14} /> {c.tabPeople} ({members.length} / {agents.length})
                    </button>
                    <button type="button" className={`org-tab ${tab === 'shared' ? 'org-tab--active' : ''}`} onClick={() => setTab('shared')}>
                        <Share2 size={14} /> {c.tabShared} ({shares.length + projects.length})
                    </button>
                    <button type="button" className={`org-tab ${tab === 'context' ? 'org-tab--active' : ''}`} onClick={() => setTab('context')}>
                        <BookOpen size={14} /> {c.tabContext}
                    </button>
                </div>

                {showQuickAgentBanner && (
                    <div className="org-quick-agent-banner" data-quick-agent-banner>
                        <div style={{ minWidth: 0 }}>
                            <div className="org-row-title" style={{ fontSize: 13, fontWeight: 600 }}>
                                <Sparkles size={14} /> {c.quickAgentTitle(org.name)}
                            </div>
                            <div className="org-subtitle" style={{ marginTop: 2 }}>
                                {c.quickAgentDesc(
                                    firstOnlineMachine!.metadata?.displayName || firstOnlineMachine!.metadata?.host || firstOnlineMachine!.id,
                                    suggestedQuickHandle,
                                )}
                            </div>
                        </div>
                        <div className="org-actions">
                            <Button size="sm" onClick={() => void handleQuickRegisterAgent()} disabled={quickRegistering}>
                                <Bot size={13} /> {quickRegistering ? c.saving : c.quickAgentBtn(suggestedQuickHandle)}
                            </Button>
                            <Button variant="ghost" size="sm" onClick={() => setQuickDismissed(true)}>
                                {c.dismiss}
                            </Button>
                        </div>
                    </div>
                )}

                {showGettingStarted && tab === 'rooms' && (
                    <div className="org-card">
                        <div className="org-field-label">{c.gsTitle}</div>
                        <div className="org-gs-grid">
                            <div className="org-gs-step">
                                <div className="org-gs-step-title">{c.gsStep1Title}</div>
                                <div className="org-faint">{c.gsStep1Desc}</div>
                                {agents.length === 0 && (
                                    <Button variant="secondary" size="sm" onClick={() => { setTab('people'); openCreateAgentForm(); }}>
                                        {c.registerAgent}
                                    </Button>
                                )}
                            </div>
                            <div className="org-gs-step">
                                <div className="org-gs-step-title">{c.gsStep2Title}</div>
                                <div className="org-faint">{c.gsStep2Desc}</div>
                                {rooms.length === 0 && (
                                    <Button variant="secondary" size="sm" onClick={() => setShowNewRoom(true)}>
                                        {c.newRoom}
                                    </Button>
                                )}
                            </div>
                            <div className="org-gs-step">
                                <div className="org-gs-step-title">{c.gsStep3Title}</div>
                                <div className="org-faint">{c.gsStep3Desc}</div>
                                <Button variant="ghost" size="sm" onClick={() => setTab('context')}>
                                    {c.tabContext}
                                </Button>
                            </div>
                        </div>
                    </div>
                )}

                {/* TAB 1: MIXED HUMAN x AGENT ROOMS */}
                {tab === 'rooms' && (
                    <>
                        {showNewRoom && (
                            <div className="org-card">
                                <div className="org-field-label">{c.newRoom}</div>
                                <div className="org-form-grid">
                                    <div className="org-field">
                                        <label className="org-field-label">{c.roomName}</label>
                                        <Input placeholder={c.zh ? '例如：发布值班群 / 产品评审' : 'e.g. release-war-room'} value={newRoomName} onChange={(e) => setNewRoomName(e.target.value)} />
                                    </div>
                                    <div className="org-field">
                                        <label className="org-field-label">{c.roomVisibility}</label>
                                        <SelectMenu<'org' | 'private'>
                                            value={newRoomVisibility}
                                            label={c.roomVisibility}
                                            options={[
                                                { value: 'org', label: c.visOrg },
                                                { value: 'private', label: c.visPrivate },
                                            ]}
                                            onChange={(v) => setNewRoomVisibility(v)}
                                        />
                                    </div>
                                    <div className="org-field">
                                        <label className="org-field-label">{c.orgDescLabel}</label>
                                        <Input placeholder={c.zh ? '群聊目标或规则' : 'Room topic or rules'} value={newRoomDesc} onChange={(e) => setNewRoomDesc(e.target.value)} />
                                    </div>
                                </div>
                                {agents.length > 0 && (
                                    <div className="org-field">
                                        <label className="org-field-label">{c.initialAgents}</label>
                                        <div className="org-actions">
                                            {agents.map((a) => {
                                                const picked = newRoomAgentIds.includes(a.id);
                                                return (
                                                    <Button
                                                        key={a.id}
                                                        variant={picked ? 'primary' : 'secondary'}
                                                        size="sm"
                                                        onClick={() => setNewRoomAgentIds(prev => picked ? prev.filter(id => id !== a.id) : [...prev, a.id])}
                                                    >
                                                        @{a.handle}
                                                    </Button>
                                                );
                                            })}
                                        </div>
                                    </div>
                                )}
                                <div className="org-actions">
                                    <Button size="sm" onClick={handleCreateRoom} disabled={!newRoomName.trim()}>{c.confirmCreate}</Button>
                                    <Button variant="ghost" size="sm" onClick={() => setShowNewRoom(false)}>{c.cancel}</Button>
                                </div>
                            </div>
                        )}

                        <div className={`org-rooms-layout org-rooms-layout--single ${mobileRoomOpen && selectedRoomId ? 'org-rooms-layout--room-open' : ''}`}>
                            <div className="org-rooms-sidebar">
                                <Button variant="secondary" size="sm" onClick={() => setShowNewRoom(v => !v)}>
                                    <Plus size={14} /> {c.newRoom}
                                </Button>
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
                                            {r.visibility === 'private' ? (c.zh ? '私密 · ' : 'Private · ') : ''}
                                            {r.participantCount} {c.zh ? '参与者' : (r.participantCount === 1 ? 'participant' : 'participants')}
                                            {r.agentHandles.length > 0 ? ` · ${r.agentHandles.length} ${c.zh ? '个 Agent' : (r.agentHandles.length === 1 ? 'Agent' : 'Agents')}` : ''}
                                        </span>
                                    </button>
                                ))}
                            </div>

                            <div className="org-room-main">
                                {!selectedRoomId ? (
                                    <EmptyState icon={<MessageSquare size={26} />} title={c.selectRoomTitle} description={c.selectRoomDesc} />
                                ) : roomLoading && !roomDetail ? (
                                    <div className="org-center-spinner"><Spinner /></div>
                                ) : roomDetail && (
                                    <>
                                        <div className="org-room-header">
                                            <div className="org-header-left">
                                                <Button
                                                    variant="ghost"
                                                    size="sm"
                                                    className="org-room-mobile-back"
                                                    onClick={() => setMobileRoomOpen(false)}
                                                >
                                                    <ArrowLeft size={14} /> {c.backToRooms}
                                                </Button>
                                                <div>
                                                    <div className="org-row-title" style={{ fontWeight: 600, fontSize: 15, gap: 6 }}>
                                                        {roomDetail.room.visibility === 'private' ? <Lock size={14} /> : <span>#</span>}
                                                        <span>{roomDetail.room.name}</span>
                                                    </div>
                                                    {roomDetail.room.description && <div className="org-faint">{roomDetail.room.description}</div>}
                                                </div>
                                            </div>
                                            <div className="org-room-header-right">
                                                <div className="org-room-participants">
                                                    {roomAgents.map((p) => (
                                                        <span key={p.id} className={`org-badge ${p.online ? 'org-badge--live' : ''}`}>
                                                            <span className={`org-dot ${p.online ? 'org-dot--live' : ''}`} />
                                                            @{p.handle}
                                                        </span>
                                                    ))}
                                                    {availableAgentsToAdd.length > 0 && (
                                                        <SelectMenu<string>
                                                            value=""
                                                            label={c.addAgentPlaceholder}
                                                            placeholder={c.addAgentPlaceholder}
                                                            align="end"
                                                            options={availableAgentsToAdd.map((a) => ({
                                                                value: a.id,
                                                                label: `@${a.handle} (${a.displayName})`,
                                                            }))}
                                                            onChange={(val) => {
                                                                if (val) void handleAddAgentToRoom(val);
                                                            }}
                                                        />
                                                    )}
                                                </div>
                                                <Button
                                                    variant="ghost"
                                                    size="sm"
                                                    data-room-participants-toggle
                                                    onClick={() => setShowParticipants((v) => !v)}
                                                >
                                                    <Users size={13} /> {c.participantsBtn(roomDetail.participants.length)}
                                                </Button>
                                            </div>
                                        </div>

                                        {showParticipants && (
                                            <div className="org-participants-panel" data-room-participants-panel>
                                                <div className="org-header" style={{ alignItems: 'center' }}>
                                                    <span className="org-field-label">{c.participantsBtn(roomDetail.participants.length)}</span>
                                                    <div className="org-actions">
                                                        {availableMembersToAdd.length > 0 && (
                                                            <SelectMenu<string>
                                                                value=""
                                                                label={c.addColleaguePlaceholder}
                                                                placeholder={c.addColleaguePlaceholder}
                                                                align="end"
                                                                options={availableMembersToAdd.map((m) => ({
                                                                    value: m.accountId,
                                                                    label: `${m.displayName}${m.verifiedEmail ? ` (${m.verifiedEmail})` : ''}`,
                                                                }))}
                                                                onChange={(val) => {
                                                                    if (val) void handleAddHumanToRoom(val);
                                                                }}
                                                            />
                                                        )}
                                                        <Button variant="ghost" size="sm" onClick={() => setShowParticipants(false)}>
                                                            <X size={13} />
                                                        </Button>
                                                    </div>
                                                </div>
                                                <div className="org-participants-list">
                                                    {roomDetail.participants.map((p) => {
                                                        const canRemove = isAdmin && !(p.kind === 'human' && p.accountId === myAccountId);
                                                        return (
                                                            <span key={p.id} className="org-participant-chip">
                                                                <span className={`org-dot ${p.online ? 'org-dot--live' : ''}`} />
                                                                <span>{p.kind === 'agent' ? `@${p.handle}` : p.displayName}</span>
                                                                {canRemove && (
                                                                    <button
                                                                        type="button"
                                                                        className="org-chip-remove"
                                                                        aria-label={c.remove}
                                                                        onClick={() => void handleRemoveParticipant(p.id)}
                                                                    >
                                                                        <X size={11} />
                                                                    </button>
                                                                )}
                                                            </span>
                                                        );
                                                    })}
                                                </div>
                                            </div>
                                        )}

                                        <div className="org-room-messages">
                                            {roomDetail.messages.length === 0 ? (
                                                <div className="org-muted" style={{ padding: 24, justifyContent: 'center' }}>{c.emptyMessages}</div>
                                            ) : roomDetail.messages.map((m) => {
                                                const quoted = m.replyToMessageId ? messagesById.get(m.replyToMessageId) ?? null : null;
                                                return (
                                                    <div
                                                        key={m.id}
                                                        className={`org-msg ${m.senderKind === 'agent' ? 'org-msg--agent' : m.senderKind === 'system' ? 'org-msg--system' : ''}`}
                                                    >
                                                        <div className="org-msg-head">
                                                            <div className="org-msg-meta">
                                                                <span className="org-msg-author">
                                                                    {m.senderKind === 'agent'
                                                                        ? `@${m.senderHandle ?? 'agent'} · ${m.senderName}`
                                                                        : m.senderKind === 'system'
                                                                            ? c.systemLabel
                                                                            : m.senderName}
                                                                </span>
                                                                <span>#{m.seq}</span>
                                                                <span>{new Date(m.createdAt).toLocaleTimeString()}</span>
                                                            </div>
                                                            {m.senderKind !== 'system' && (
                                                                <div className="org-msg-actions">
                                                                    <button
                                                                        type="button"
                                                                        className="org-msg-action-btn"
                                                                        data-reply-msg={m.id}
                                                                        onClick={() => {
                                                                            setReplyToMsg(m);
                                                                            composerRef.current?.focus();
                                                                        }}
                                                                    >
                                                                        <CornerUpLeft size={12} /> {c.reply}
                                                                    </button>
                                                                    <button
                                                                        type="button"
                                                                        className="org-msg-action-btn"
                                                                        onClick={() => {
                                                                            void navigator.clipboard?.writeText(m.body);
                                                                            toast.success(c.copiedText);
                                                                        }}
                                                                    >
                                                                        <Copy size={12} /> {c.copyText}
                                                                    </button>
                                                                </div>
                                                            )}
                                                        </div>
                                                        {quoted && (
                                                            <div className="org-msg-quote">
                                                                <span style={{ fontWeight: 600, flexShrink: 0 }}>
                                                                    {quoted.senderKind === 'agent' ? `@${quoted.senderHandle ?? 'agent'}` : quoted.senderName}:
                                                                </span>
                                                                <span className="org-msg-quote-text">{quoted.body.replace(/\s+/g, ' ').trim()}</span>
                                                            </div>
                                                        )}
                                                        <div className="org-msg-body">
                                                            <Markdown text={m.body} hideOptions />
                                                        </div>
                                                        {m.linkedSessionId && (
                                                            <Link className="org-msg-workcard" to={`/session/${encodeURIComponent(m.linkedSessionId)}`}>
                                                                <ExternalLink size={12} /> {c.viewWorkCard}
                                                            </Link>
                                                        )}
                                                    </div>
                                                );
                                            })}

                                            {roomDetail.activeDispatches.length > 0 && (
                                                <div className="org-dispatch-strip">
                                                    {roomDetail.activeDispatches.map((d) => {
                                                        const isFailed = d.status === 'failed';
                                                        const isLive = d.status === 'running' || d.status === 'claimed' || d.status === 'queued';
                                                        const statusLabel = d.status === 'offline_queued'
                                                            ? c.dispatchOffline
                                                            : d.status === 'running' || d.status === 'claimed'
                                                                ? c.dispatchRunning
                                                                : d.status === 'failed'
                                                                    ? c.dispatchFailed
                                                                    : c.dispatchQueued;
                                                        const hostName = d.targetMachineId
                                                            ? (myMachines.find(m => m.id === d.targetMachineId)?.metadata?.displayName
                                                                || myMachines.find(m => m.id === d.targetMachineId)?.metadata?.host
                                                                || d.targetMachineId)
                                                            : null;
                                                        return (
                                                            <div
                                                                key={d.id}
                                                                className={`org-dispatch-row ${isLive ? 'org-dispatch-row--live' : isFailed ? 'org-dispatch-row--failed' : ''}`}
                                                            >
                                                                <span className="org-row-title" style={{ fontSize: 12 }}>
                                                                    {isLive ? <span className="org-pulse" /> : <Bot size={13} />}
                                                                    <strong>@{d.agentHandle}</strong>
                                                                    <span>· {statusLabel}{hostName ? ` (${hostName})` : ''}</span>
                                                                    {d.error && <span className="org-faint">— {d.error}</span>}
                                                                </span>
                                                                <div className="org-actions">
                                                                    {d.sessionId && (
                                                                        <Link className="org-msg-workcard" style={{ marginTop: 0 }} to={`/session/${encodeURIComponent(d.sessionId)}`}>
                                                                            <ExternalLink size={12} /> {c.watchLiveSession}
                                                                        </Link>
                                                                    )}
                                                                    {isFailed && (
                                                                        <Button
                                                                            variant="secondary"
                                                                            size="sm"
                                                                            data-retry-dispatch={d.id}
                                                                            disabled={retryingDispatchId === d.id}
                                                                            onClick={() => void handleRetryDispatch(d.id, d.agentHandle)}
                                                                        >
                                                                            <RotateCw size={12} /> {retryingDispatchId === d.id ? c.retryingDispatch : c.retryDispatch}
                                                                        </Button>
                                                                    )}
                                                                </div>
                                                            </div>
                                                        );
                                                    })}
                                                </div>
                                            )}
                                            <div ref={messagesEndRef} />
                                        </div>

                                        <div className="org-room-composer">
                                            {replyToMsg && (
                                                <div className="org-reply-bar" data-reply-bar>
                                                    <span className="org-msg-quote-text">
                                                        <strong>{c.replyingTo(replyToMsg.senderKind === 'agent' ? `@${replyToMsg.senderHandle ?? 'agent'}` : replyToMsg.senderName)}:</strong>{' '}
                                                        {replyToMsg.body.replace(/\s+/g, ' ').trim()}
                                                    </span>
                                                    <button
                                                        type="button"
                                                        className="org-chip-remove"
                                                        aria-label={c.cancel}
                                                        onClick={() => setReplyToMsg(null)}
                                                    >
                                                        <X size={13} />
                                                    </button>
                                                </div>
                                            )}
                                            {mentionSuggestions.length > 0 && (
                                                <div className="org-mention-popover" role="listbox">
                                                    {mentionSuggestions.map((a, idx) => (
                                                        <button
                                                            key={a.id}
                                                            type="button"
                                                            role="option"
                                                            aria-selected={idx === mentionIndex}
                                                            className={`org-mention-option ${idx === mentionIndex ? 'org-mention-option--active' : ''}`}
                                                            onClick={() => pickMention(a.handle!)}
                                                        >
                                                            <span>@{a.handle} · {a.displayName}</span>
                                                            <span className={`org-dot ${a.online ? 'org-dot--live' : ''}`} />
                                                        </button>
                                                    ))}
                                                </div>
                                            )}
                                            <div className="org-composer-row">
                                                <textarea
                                                    ref={composerRef}
                                                    className="org-composer-input"
                                                    rows={2}
                                                    placeholder={c.composerPlaceholder}
                                                    value={draft}
                                                    onChange={(e) => {
                                                        setDraft(e.target.value);
                                                        setCursorPos(e.target.selectionStart ?? e.target.value.length);
                                                    }}
                                                    onClick={(e) => setCursorPos((e.target as HTMLTextAreaElement).selectionStart ?? 0)}
                                                    onKeyDown={(e) => {
                                                        const composing = e.nativeEvent.isComposing || e.keyCode === 229;
                                                        if (composing) return;
                                                        if (mentionSuggestions.length > 0) {
                                                            if (e.key === 'ArrowDown') {
                                                                e.preventDefault();
                                                                e.stopPropagation();
                                                                setMentionIndex((i) => (i + 1) % mentionSuggestions.length);
                                                                return;
                                                            }
                                                            if (e.key === 'ArrowUp') {
                                                                e.preventDefault();
                                                                e.stopPropagation();
                                                                setMentionIndex((i) => (i - 1 + mentionSuggestions.length) % mentionSuggestions.length);
                                                                return;
                                                            }
                                                            if (e.key === 'Enter' || e.key === 'Tab') {
                                                                e.preventDefault();
                                                                e.stopPropagation();
                                                                const chosen = mentionSuggestions[mentionIndex] ?? mentionSuggestions[0];
                                                                if (chosen?.handle) pickMention(chosen.handle);
                                                                return;
                                                            }
                                                            if (e.key === 'Escape') {
                                                                e.preventDefault();
                                                                e.stopPropagation();
                                                                setCursorPos(0);
                                                                return;
                                                            }
                                                        }
                                                        if (e.key === 'Enter' && !e.shiftKey) {
                                                            e.preventDefault();
                                                            void handleSendMessage();
                                                        }
                                                    }}
                                                />
                                                <Button onClick={handleSendMessage} disabled={sending || !draft.trim()}>
                                                    <Send size={14} /> {c.send}
                                                </Button>
                                            </div>
                                        </div>
                                    </>
                                )}
                            </div>
                        </div>
                    </>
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
                                <Button size="sm" onClick={() => showAgentForm ? setShowAgentForm(false) : openCreateAgentForm()}>
                                    <Plus size={14} /> {c.registerAgent}
                                </Button>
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
                                return (
                                    <div key={a.id} className="org-card-row">
                                        <div>
                                            <div className="org-row-title">
                                                <span className={`org-dot ${a.online ? 'org-dot--live' : ''}`} />
                                                <span style={{ fontWeight: 600 }}>@{a.handle}</span>
                                                <span>{a.displayName}</span>
                                                <span className="org-badge">{a.harness}</span>
                                                <span className="org-badge">{a.permissionTier}</span>
                                                <span className="org-badge">{a.offlinePolicy}</span>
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

                {/* TAB 3: SHARED SESSIONS & ORG PROJECTS */}
                {tab === 'shared' && (
                    <div className="org-stack">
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

                {/* TAB 4: ORG CONTEXT */}
                {tab === 'context' && (
                    <ContextDocsEditor
                        scope="org"
                        scopeId={org.id}
                        canEdit={isAdmin}
                        heading={c.zh ? `${org.name} 组织上下文` : `${org.name} Org Context`}
                        description={c.zh
                            ? '自动注入所有组织成员的跨机器、跨 Harness 会话首轮（管理员可编辑，全员只读）。'
                            : 'Injects automatically on turn 1 across all members\' machines and harnesses (editable by org admins).'}
                    />
                )}
            </div>
        </div>
    );
}
