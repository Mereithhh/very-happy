import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
    BookOpen,
    Bot,
    Building2,
    Copy,
    ExternalLink,
    FolderKanban,
    MessageSquare,
    Plus,
    RefreshCw,
    Send,
    Share2,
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
    OrgMemberView,
    OrgRoomDetailView,
    OrgRoomSummaryView,
    OrgSessionShareView,
    OrgSummaryView,
} from '@slopus/happy-wire';
import { BackButton } from '@/app/BackButton';
import { useAllMachines } from '@/sync/storage';
import {
    apiOrgs,
    extractActiveMentionQuery,
    insertMentionHandle,
    OrgApiError,
    reduceOrgRoomEvent,
    subscribeOrgRoomEvents,
} from '@/sync/apiOrgs';
import { Button, EmptyState, Input, Spinner, toast } from '@/ui';
import { SelectMenu } from '@/ui/SelectMenu';
import { ContextDocsEditor } from './ContextDocsEditor';
import './orgs.css';

type HubTab = 'rooms' | 'people' | 'shared' | 'context';

export function OrgHubScreen() {
    const { slug = '', roomId: routeRoomId } = useParams();
    const navigate = useNavigate();
    const myMachines = useAllMachines();

    const [org, setOrg] = useState<OrgSummaryView | null>(null);
    const [loading, setLoading] = useState(true);
    const [tab, setTab] = useState<HubTab>(routeRoomId ? 'rooms' : 'rooms');

    const [members, setMembers] = useState<OrgMemberView[]>([]);
    const [agents, setAgents] = useState<OrgAgentView[]>([]);
    const [rooms, setRooms] = useState<OrgRoomSummaryView[]>([]);
    const [shares, setShares] = useState<OrgSessionShareView[]>([]);
    const [projects, setProjects] = useState<Array<{ id: string; name: string; goal: string | null; updatedAt: number }>>([]);
    const [invites, setInvites] = useState<OrgInviteView[]>([]);

    const [selectedRoomId, setSelectedRoomId] = useState<string | null>(routeRoomId ?? null);
    const [roomDetail, setRoomDetail] = useState<OrgRoomDetailView | null>(null);
    const [roomLoading, setRoomLoading] = useState(false);

    // Room composer state + @mention autocomplete
    const [draft, setDraft] = useState('');
    const [cursorPos, setCursorPos] = useState(0);
    const [sending, setSending] = useState(false);
    const composerRef = useRef<HTMLTextAreaElement | null>(null);
    const messagesEndRef = useRef<HTMLDivElement | null>(null);

    // Create Room form
    const [showNewRoom, setShowNewRoom] = useState(false);
    const [newRoomName, setNewRoomName] = useState('');
    const [newRoomDesc, setNewRoomDesc] = useState('');
    const [newRoomVisibility, setNewRoomVisibility] = useState<'org' | 'private'>('org');
    const [newRoomAgentIds, setNewRoomAgentIds] = useState<string[]>([]);

    // Register OrgAgent form
    const [showNewAgent, setShowNewAgent] = useState(false);
    const [agentHandle, setAgentHandle] = useState('');
    const [agentName, setAgentName] = useState('');
    const [agentHarness, setAgentHarness] = useState<OrgAgentHarness>('claude');
    const [agentModel, setAgentModel] = useState('');
    const [agentDir, setAgentDir] = useState('');
    const [agentMachineIds, setAgentMachineIds] = useState<string[]>([]);
    const [agentOfflinePolicy, setAgentOfflinePolicy] = useState<OrgAgentOfflinePolicy>('fallback');
    const [agentPermTier, setAgentPermTier] = useState<OrgAgentPermissionTier>('readonly');

    // Admin service member & invite forms
    const [svcAccountId, setSvcAccountId] = useState('');
    const [svcEmail, setSvcEmail] = useState('');
    const [backfilling, setBackfilling] = useState(false);

    const isAdmin = org?.role === 'owner' || org?.role === 'admin';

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
            if (!routeRoomId && rRes.rooms.length > 0) {
                setSelectedRoomId((prev) => prev ?? rRes.rooms[0].id);
            }
            if (loaded.role === 'owner' || loaded.role === 'admin') {
                const iRes = await apiOrgs.listInvites(loaded.id);
                setInvites(iRes.invites);
            }
        } catch (err) {
            toast.error(err instanceof OrgApiError ? `加载组织失败：${err.code}` : '加载组织失败');
        } finally {
            setLoading(false);
        }
    }, [slug, routeRoomId]);

    useEffect(() => {
        void loadOrgData();
    }, [loadOrgData]);

    useEffect(() => {
        if (routeRoomId) {
            setSelectedRoomId(routeRoomId);
            setTab('rooms');
        }
    }, [routeRoomId]);

    const loadRoomDetail = useCallback(async (rid: string) => {
        setRoomLoading(true);
        try {
            const detail = await apiOrgs.getRoom(rid, 100);
            setRoomDetail(detail);
        } catch {
            toast.error('加载群聊失败');
        } finally {
            setRoomLoading(false);
        }
    }, []);

    useEffect(() => {
        if (tab === 'rooms' && selectedRoomId) {
            void loadRoomDetail(selectedRoomId);
        }
    }, [tab, selectedRoomId, loadRoomDetail]);

    // Real-time room updates from WS ephemeral events
    useEffect(() => {
        return subscribeOrgRoomEvents((evt) => {
            if (evt.roomId !== selectedRoomId) return;
            if (evt.event === 'participant') {
                void loadRoomDetail(evt.roomId);
                return;
            }
            setRoomDetail((prev) => reduceOrgRoomEvent(prev, evt));
        });
    }, [selectedRoomId, loadRoomDetail]);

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

    const pickMention = (handle: string) => {
        if (!mentionQuery) return;
        const { nextText, nextCursor } = insertMentionHandle(draft, mentionQuery.start, cursorPos, handle);
        setDraft(nextText);
        setCursorPos(nextCursor);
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
            const res = await apiOrgs.postRoomMessage(selectedRoomId, body);
            setDraft('');
            setCursorPos(0);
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
            toast.error(err instanceof OrgApiError ? `发送失败：${err.code}` : '发送失败');
        } finally {
            setSending(false);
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
            setRooms(prev => [room, ...prev]);
            setSelectedRoomId(room.id);
            setShowNewRoom(false);
            setNewRoomName('');
            setNewRoomDesc('');
            setNewRoomAgentIds([]);
            navigate(`/org/${encodeURIComponent(org.slug)}/rooms/${encodeURIComponent(room.id)}`);
            toast.success(`已创建群聊 ${room.name}`);
        } catch (err) {
            toast.error(err instanceof OrgApiError ? `创建失败：${err.code}` : '创建群聊失败');
        }
    };

    const handleAddAgentToRoom = async (agentId: string) => {
        if (!selectedRoomId || !agentId) return;
        try {
            await apiOrgs.addRoomParticipant(selectedRoomId, { kind: 'agent', agentId });
            await loadRoomDetail(selectedRoomId);
            toast.success('已拉入 Agent');
        } catch (err) {
            toast.error(err instanceof OrgApiError ? `拉入失败：${err.code}` : '拉入失败');
        }
    };

    const handleCreateAgent = async () => {
        if (!org || !agentHandle.trim() || !agentName.trim() || agentMachineIds.length === 0) {
            toast.error('请填写 handle、名称，并至少选择 1 台宿主机');
            return;
        }
        try {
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
            setAgents(prev => [...prev, agent]);
            setShowNewAgent(false);
            setAgentHandle('');
            setAgentName('');
            setAgentModel('');
            setAgentDir('');
            setAgentMachineIds([]);
            toast.success(`已注册 @${agent.handle}`);
        } catch (err) {
            toast.error(err instanceof OrgApiError ? `注册失败：${err.code}` : '注册 Agent 失败');
        }
    };

    const toggleMachineInPool = (machineId: string) => {
        setAgentMachineIds(prev => prev.includes(machineId) ? prev.filter(id => id !== machineId) : [...prev, machineId]);
    };

    const handleBackfill = async () => {
        if (!org || backfilling) return;
        setBackfilling(true);
        try {
            const res = await apiOrgs.backfillDomains(org.id);
            toast.success(`按域名补录完成：新增 ${res.added} 人，跳过 ${res.skipped} 人`);
            await loadOrgData();
        } catch (err) {
            toast.error(err instanceof OrgApiError ? `补录失败：${err.code}` : '补录失败');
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
            toast.success('已生成邀请链接并复制到剪贴板');
        } catch (err) {
            toast.error(err instanceof OrgApiError ? `创建邀请失败：${err.code}` : '创建邀请失败');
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
            toast.success('已添加服务账号成员');
        } catch (err) {
            toast.error(err instanceof OrgApiError ? `添加失败：${err.code}` : '添加失败');
        }
    };

    const copyJoinLink = () => {
        if (!org) return;
        const url = `${window.location.origin}/join/${org.slug}`;
        void navigator.clipboard?.writeText(url);
        toast.success(`已复制加入链接：${url}`);
    };

    if (loading || !org) {
        return (
            <div className="org-page">
                <div className="org-page-inner" style={{ alignItems: 'center', paddingTop: 64 }}>
                    <Spinner />
                </div>
            </div>
        );
    }

    const availableAgentsToAdd = agents.filter(
        a => a.enabled && !(roomDetail?.participants ?? []).some(p => p.agentId === a.id),
    );

    return (
        <div className="org-page">
            <div className="org-page-inner org-page-inner--wide">
                <div className="org-header">
                    <div className="org-header-left">
                        <BackButton />
                        <div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                <Building2 size={20} />
                                <h1 className="org-title">{org.name}</h1>
                                <span className="org-badge">@{org.slug}</span>
                                <span className="org-badge">{org.role}</span>
                            </div>
                            <div className="org-subtitle">
                                {org.memberCount} 成员 · {org.agentCount} Agent · {org.roomCount} 群聊
                                {org.domains.length > 0 ? ` · ${org.domains.map(d => `@${d}`).join(', ')}` : ''}
                            </div>
                        </div>
                    </div>
                    <div className="org-actions">
                        <Button variant="secondary" size="sm" onClick={copyJoinLink}>
                            <Copy size={13} /> 复制加入链接
                        </Button>
                        <Button variant="ghost" size="sm" onClick={() => void loadOrgData()}>
                            <RefreshCw size={13} /> 刷新
                        </Button>
                    </div>
                </div>

                <div className="org-tabs">
                    <button type="button" className={`org-tab ${tab === 'rooms' ? 'org-tab--active' : ''}`} onClick={() => setTab('rooms')}>
                        <MessageSquare size={14} /> 协作群 ({rooms.length})
                    </button>
                    <button type="button" className={`org-tab ${tab === 'people' ? 'org-tab--active' : ''}`} onClick={() => setTab('people')}>
                        <Users size={14} /> 成员与 Agent ({members.length} / {agents.length})
                    </button>
                    <button type="button" className={`org-tab ${tab === 'shared' ? 'org-tab--active' : ''}`} onClick={() => setTab('shared')}>
                        <Share2 size={14} /> 共享内容 ({shares.length + projects.length})
                    </button>
                    <button type="button" className={`org-tab ${tab === 'context' ? 'org-tab--active' : ''}`} onClick={() => setTab('context')}>
                        <BookOpen size={14} /> 组织上下文
                    </button>
                </div>

                {/* TAB 1: MIXED HUMAN x AGENT ROOMS */}
                {tab === 'rooms' && (
                    <>
                        {showNewRoom && (
                            <div className="org-card">
                                <div className="org-field-label">新建人 × Agent 混合协作群</div>
                                <div className="org-form-grid">
                                    <div className="org-field">
                                        <label className="org-field-label">群名称</label>
                                        <Input placeholder="例如：发布值班群 / 产品评审" value={newRoomName} onChange={(e) => setNewRoomName(e.target.value)} />
                                    </div>
                                    <div className="org-field">
                                        <label className="org-field-label">可见性</label>
                                        <SelectMenu<'org' | 'private'>
                                            value={newRoomVisibility}
                                            label="可见性"
                                            options={[
                                                { value: 'org', label: '组织内可见' },
                                                { value: 'private', label: '私密（仅受邀成员）' },
                                            ]}
                                            onChange={(v) => setNewRoomVisibility(v)}
                                        />
                                    </div>
                                    <div className="org-field">
                                        <label className="org-field-label">简介（可选）</label>
                                        <Input placeholder="群聊目标或规则" value={newRoomDesc} onChange={(e) => setNewRoomDesc(e.target.value)} />
                                    </div>
                                </div>
                                {agents.length > 0 && (
                                    <div className="org-field">
                                        <label className="org-field-label">初始拉入的组织 Agent</label>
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
                                    <Button size="sm" onClick={handleCreateRoom} disabled={!newRoomName.trim()}>创建群聊</Button>
                                    <Button variant="ghost" size="sm" onClick={() => setShowNewRoom(false)}>取消</Button>
                                </div>
                            </div>
                        )}

                        <div className="org-rooms-layout">
                            <div className="org-rooms-sidebar">
                                <Button variant="secondary" size="sm" onClick={() => setShowNewRoom(v => !v)}>
                                    <Plus size={14} /> 新建群聊
                                </Button>
                                {rooms.length === 0 ? (
                                    <div className="org-muted" style={{ padding: 12 }}>还没有群聊，点击上方创建第一个人 × Agent 混合群。</div>
                                ) : rooms.map((r) => (
                                    <button
                                        key={r.id}
                                        type="button"
                                        className={`org-room-item ${selectedRoomId === r.id ? 'org-room-item--active' : ''}`}
                                        onClick={() => {
                                            setSelectedRoomId(r.id);
                                            navigate(`/org/${encodeURIComponent(org.slug)}/rooms/${encodeURIComponent(r.id)}`, { replace: true });
                                        }}
                                    >
                                        <span style={{ fontWeight: 500, fontSize: 13 }}># {r.name}</span>
                                        <span className="org-faint">
                                            {r.visibility === 'private' ? '私密 · ' : ''}
                                            {r.participantCount} 参与者{r.agentHandles.length > 0 ? ` · ${r.agentHandles.length} Agent` : ''}
                                        </span>
                                    </button>
                                ))}
                            </div>

                            <div className="org-room-main">
                                {!selectedRoomId ? (
                                    <EmptyState
                                        icon={<MessageSquare size={26} />}
                                        title="选择一个协作群"
                                        description="在群里输入 @handle 即可唤醒对应成员机器上的 Agent 协作处理。"
                                    />
                                ) : roomLoading && !roomDetail ? (
                                    <div style={{ padding: 48, display: 'flex', justifyContent: 'center' }}><Spinner /></div>
                                ) : roomDetail && (
                                    <>
                                        <div className="org-room-header">
                                            <div>
                                                <div style={{ fontWeight: 600, fontSize: 15 }}># {roomDetail.room.name}</div>
                                                {roomDetail.room.description && <div className="org-faint">{roomDetail.room.description}</div>}
                                            </div>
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
                                                        label="拉入 Agent"
                                                        placeholder="+ 拉入 Agent"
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
                                        </div>

                                        <div className="org-room-messages">
                                            {roomDetail.messages.length === 0 ? (
                                                <div className="org-muted" style={{ padding: 24, textAlign: 'center' }}>
                                                    还没有消息。输入 <code>@agent-handle</code> 即可派发任务给群里的 Agent。
                                                </div>
                                            ) : roomDetail.messages.map((m) => (
                                                <div
                                                    key={m.id}
                                                    className={`org-msg ${m.senderKind === 'agent' ? 'org-msg--agent' : m.senderKind === 'system' ? 'org-msg--system' : ''}`}
                                                >
                                                    <div className="org-msg-meta">
                                                        <span className="org-msg-author">
                                                            {m.senderKind === 'agent'
                                                                ? `@${m.senderHandle ?? 'agent'} · ${m.senderName}`
                                                                : m.senderKind === 'system'
                                                                    ? '系统提示'
                                                                    : m.senderName}
                                                        </span>
                                                        <span>#{m.seq}</span>
                                                        <span>{new Date(m.createdAt).toLocaleTimeString()}</span>
                                                    </div>
                                                    <div className="org-msg-body">{m.body}</div>
                                                    {m.linkedSessionId && (
                                                        <Link className="org-msg-workcard" to={`/session/${encodeURIComponent(m.linkedSessionId)}`}>
                                                            <ExternalLink size={12} /> 查看 Agent 工作会话（只读）
                                                        </Link>
                                                    )}
                                                </div>
                                            ))}

                                            {roomDetail.activeDispatches.length > 0 && (
                                                <div className="org-actions">
                                                    {roomDetail.activeDispatches.map((d) => (
                                                        <span
                                                            key={d.id}
                                                            className={`org-badge ${d.status === 'running' ? 'org-badge--live' : d.status === 'offline_queued' ? 'org-badge--warn' : ''}`}
                                                        >
                                                            <Bot size={12} /> @{d.agentHandle} · {d.status === 'offline_queued' ? '机器离线排队中' : d.status === 'running' ? '执行中…' : '等待派发…'}
                                                        </span>
                                                    ))}
                                                </div>
                                            )}
                                            <div ref={messagesEndRef} />
                                        </div>

                                        <div className="org-room-composer">
                                            {mentionSuggestions.length > 0 && (
                                                <div className="org-mention-popover">
                                                    {mentionSuggestions.map((a) => (
                                                        <button
                                                            key={a.id}
                                                            type="button"
                                                            className="org-mention-option"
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
                                                    placeholder="输入消息，使用 @handle 呼叫群内 Agent（⌘/Ctrl + Enter 发送）"
                                                    value={draft}
                                                    onChange={(e) => {
                                                        setDraft(e.target.value);
                                                        setCursorPos(e.target.selectionStart ?? e.target.value.length);
                                                    }}
                                                    onClick={(e) => setCursorPos((e.target as HTMLTextAreaElement).selectionStart ?? 0)}
                                                    onKeyDown={(e) => {
                                                        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                                                            e.preventDefault();
                                                            void handleSendMessage();
                                                        }
                                                    }}
                                                />
                                                <Button onClick={handleSendMessage} disabled={sending || !draft.trim()}>
                                                    <Send size={14} /> 发送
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
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                        <div className="org-card">
                            <div className="org-header">
                                <div>
                                    <div style={{ fontWeight: 600, fontSize: 15 }}>组织命名 Agent（多机宿主机池）</div>
                                    <div className="org-subtitle">注册后可在群聊中通过 @handle 唤醒，自动路由到优先级最高的在线机器</div>
                                </div>
                                <Button size="sm" onClick={() => setShowNewAgent(v => !v)}>
                                    <Plus size={14} /> 注册我的 Agent
                                </Button>
                            </div>

                            {showNewAgent && (
                                <div className="org-card" style={{ background: 'var(--bg-0)' }}>
                                    <div className="org-form-grid">
                                        <div className="org-field">
                                            <label className="org-field-label">@handle（唯一，小写字母/数字/连字符）</label>
                                            <Input placeholder="infra-bot" value={agentHandle} onChange={(e) => setAgentHandle(e.target.value)} />
                                        </div>
                                        <div className="org-field">
                                            <label className="org-field-label">显示名称</label>
                                            <Input placeholder="Infra 值班助手" value={agentName} onChange={(e) => setAgentName(e.target.value)} />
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
                                            <label className="org-field-label">权限档位</label>
                                            <SelectMenu<OrgAgentPermissionTier>
                                                value={agentPermTier}
                                                label="权限档位"
                                                options={[
                                                    { value: 'readonly', label: 'readonly（只读 / plan）' },
                                                    { value: 'owner_gated', label: 'owner_gated（需主人审批）' },
                                                    { value: 'autonomous', label: 'autonomous（自主执行）' },
                                                ]}
                                                onChange={(v) => setAgentPermTier(v)}
                                            />
                                        </div>
                                        <div className="org-field">
                                            <label className="org-field-label">离线策略</label>
                                            <SelectMenu<OrgAgentOfflinePolicy>
                                                value={agentOfflinePolicy}
                                                label="离线策略"
                                                options={[
                                                    { value: 'fallback', label: 'fallback（按顺位切备机）' },
                                                    { value: 'queue', label: 'queue（主机器离线时排队等待）' },
                                                ]}
                                                onChange={(v) => setAgentOfflinePolicy(v)}
                                            />
                                        </div>
                                        <div className="org-field">
                                            <label className="org-field-label">工作目录（可选）</label>
                                            <Input placeholder="/path/to/repo" value={agentDir} onChange={(e) => setAgentDir(e.target.value)} />
                                        </div>
                                        <div className="org-field">
                                            <label className="org-field-label">模型（可选）</label>
                                            <Input placeholder="留空使用机器默认模型" value={agentModel} onChange={(e) => setAgentModel(e.target.value)} />
                                        </div>
                                    </div>

                                    <div className="org-field">
                                        <label className="org-field-label">选择宿主机池（按点击先后顺序作为主/备优先级）</label>
                                        <div className="org-machine-order">
                                            {myMachines.length === 0 ? (
                                                <div className="org-muted">你当前账号下暂无已连接机器。</div>
                                            ) : myMachines.map((m) => {
                                                const idx = agentMachineIds.indexOf(m.id);
                                                return (
                                                    <div key={m.id} className="org-machine-chip">
                                                        <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                                            <span className={`org-dot ${m.active ? 'org-dot--live' : ''}`} />
                                                            <span>{m.metadata?.displayName || m.metadata?.host || m.id}</span>
                                                            {idx >= 0 && <span className="org-badge org-badge--live">顺位 #{idx + 1}</span>}
                                                        </span>
                                                        <Button
                                                            variant={idx >= 0 ? 'primary' : 'secondary'}
                                                            size="sm"
                                                            onClick={() => toggleMachineInPool(m.id)}
                                                        >
                                                            {idx >= 0 ? '移除' : '加入池'}
                                                        </Button>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    </div>

                                    <div className="org-actions">
                                        <Button size="sm" onClick={handleCreateAgent}>保存 Agent</Button>
                                        <Button variant="ghost" size="sm" onClick={() => setShowNewAgent(false)}>取消</Button>
                                    </div>
                                </div>
                            )}

                            {agents.length === 0 ? (
                                <div className="org-muted">组织内尚未注册命名 Agent。</div>
                            ) : agents.map((a) => (
                                <div key={a.id} className="org-card-row">
                                    <div>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                            <span className={`org-dot ${a.online ? 'org-dot--live' : ''}`} />
                                            <span style={{ fontWeight: 600 }}>@{a.handle}</span>
                                            <span>{a.displayName}</span>
                                            <span className="org-badge">{a.harness}</span>
                                            <span className="org-badge">{a.permissionTier}</span>
                                            <span className="org-badge">{a.offlinePolicy}</span>
                                        </div>
                                        <div className="org-faint">
                                            Owner: {a.ownerDisplayName} · 宿主机池 {a.machineIds.length} 台
                                            {a.activeMachineId ? ` · 当前在线路由: ${a.activeMachineId.slice(0, 12)}` : ' · 当前离线'}
                                        </div>
                                    </div>
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        onClick={async () => {
                                            try {
                                                await apiOrgs.deleteAgent(org.id, a.id);
                                                setAgents(prev => prev.filter(x => x.id !== a.id));
                                                toast.success(`已删除 @${a.handle}`);
                                            } catch (err) {
                                                toast.error(err instanceof OrgApiError ? err.code : '删除失败');
                                            }
                                        }}
                                    >
                                        <Trash2 size={14} />
                                    </Button>
                                </div>
                            ))}
                        </div>

                        <div className="org-card">
                            <div className="org-header">
                                <div>
                                    <div style={{ fontWeight: 600, fontSize: 15 }}>组织成员 ({members.length})</div>
                                    <div className="org-subtitle">已原地认领加入 {org.name} 的同事与服务账号</div>
                                </div>
                                {isAdmin && (
                                    <div className="org-actions">
                                        {org.domains.length > 0 && (
                                            <Button variant="secondary" size="sm" onClick={handleBackfill} disabled={backfilling}>
                                                <UserPlus size={13} /> {backfilling ? '补录中…' : '按域名补录已有同事'}
                                            </Button>
                                        )}
                                        <Button variant="secondary" size="sm" onClick={handleCreateInvite}>
                                            <Plus size={13} /> 生成邀请链接
                                        </Button>
                                    </div>
                                )}
                            </div>

                            {members.map((m) => (
                                <div key={m.id} className="org-card-row">
                                    <div>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                            <span style={{ fontWeight: 500 }}>{m.displayName}</span>
                                            <span className="org-badge">{m.role}</span>
                                            {m.kind === 'service' && <span className="org-badge org-badge--warn">service</span>}
                                            {m.onlineMachines > 0 && (
                                                <span className="org-badge org-badge--live">{m.onlineMachines} 台在线</span>
                                            )}
                                        </div>
                                        <div className="org-faint">
                                            {m.verifiedEmail ?? '无企业邮箱'} · 验证方式：{m.verifiedVia}
                                        </div>
                                    </div>
                                </div>
                            ))}

                            {isAdmin && (
                                <div className="org-card" style={{ background: 'var(--bg-0)' }}>
                                    <div className="org-field-label">管理员工具：添加服务账号（如 ai.cto）</div>
                                    <div className="org-composer-row">
                                        <Input placeholder="Account ID" value={svcAccountId} onChange={(e) => setSvcAccountId(e.target.value)} />
                                        <Input placeholder="标注邮箱（可选，如 ai.cto@acme.com）" value={svcEmail} onChange={(e) => setSvcEmail(e.target.value)} />
                                        <Button size="sm" onClick={handleAddServiceMember} disabled={!svcAccountId.trim()}>添加</Button>
                                    </div>
                                    {invites.length > 0 && (
                                        <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
                                            <div className="org-field-label">邀请链接 ({invites.length})</div>
                                            {invites.slice(0, 6).map((inv) => (
                                                <div key={inv.id} className="org-card-row">
                                                    <span className="org-muted">
                                                        code: <code>{inv.code}</code> · 已用 {inv.usedCount}{inv.maxUses ? `/${inv.maxUses}` : ''}
                                                        {inv.revokedAt ? ' · 已撤销' : ''}
                                                    </span>
                                                    <div className="org-actions">
                                                        {!inv.revokedAt && (
                                                            <>
                                                                <Button
                                                                    variant="ghost"
                                                                    size="sm"
                                                                    onClick={() => {
                                                                        void navigator.clipboard?.writeText(`${window.location.origin}/join/${org.slug}?invite=${inv.code}`);
                                                                        toast.success('已复制邀请链接');
                                                                    }}
                                                                >
                                                                    复制
                                                                </Button>
                                                                <Button
                                                                    variant="ghost"
                                                                    size="sm"
                                                                    onClick={async () => {
                                                                        await apiOrgs.revokeInvite(org.id, inv.id);
                                                                        setInvites(prev => prev.map(x => x.id === inv.id ? { ...x, revokedAt: Date.now() } : x));
                                                                    }}
                                                                >
                                                                    撤销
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
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                        <div className="org-card">
                            <div style={{ fontWeight: 600, fontSize: 15 }}>共享给组织的会话 ({shares.length})</div>
                            {shares.length === 0 ? (
                                <div className="org-muted">暂无会话共享给组织。在任意会话点击「分享 → 分享到组织」即可加入此处。</div>
                            ) : shares.map((s) => (
                                <div key={s.id} className="org-card-row">
                                    <div>
                                        <Link to={`/session/${encodeURIComponent(s.sessionId)}`} style={{ color: 'var(--text)', fontWeight: 500, textDecoration: 'none' }}>
                                            会话 {s.sessionId.slice(0, 12)}
                                        </Link>
                                        <div className="org-faint">
                                            由 {s.sharedByName} 分享 · 权限 {s.role} · {new Date(s.updatedAt).toLocaleString()}
                                        </div>
                                    </div>
                                    <div className="org-actions">
                                        <Link className="org-msg-workcard" to={`/session/${encodeURIComponent(s.sessionId)}`}>
                                            <ExternalLink size={12} /> 打开
                                        </Link>
                                        <Button
                                            variant="ghost"
                                            size="sm"
                                            onClick={async () => {
                                                try {
                                                    await apiOrgs.revokeOrgSessionShare(org.id, s.sessionId);
                                                    setShares(prev => prev.filter(x => x.id !== s.id));
                                                    toast.success('已取消共享');
                                                } catch {
                                                    toast.error('无权限取消该共享');
                                                }
                                            }}
                                        >
                                            取消共享
                                        </Button>
                                    </div>
                                </div>
                            ))}
                        </div>

                        <div className="org-card">
                            <div style={{ fontWeight: 600, fontSize: 15 }}>组织可见项目 ({projects.length})</div>
                            {projects.length === 0 ? (
                                <div className="org-muted">暂无项目挂到本组织下（组织无需默认项目，可按需关联）。</div>
                            ) : projects.map((p) => (
                                <div key={p.id} className="org-card-row">
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                        <FolderKanban size={15} />
                                        <Link to={`/projects/${encodeURIComponent(p.id)}`} style={{ color: 'var(--text)', fontWeight: 500, textDecoration: 'none' }}>
                                            {p.name}
                                        </Link>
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
                        heading={`${org.name} 组织上下文`}
                        description="自动注入所有组织成员的跨机器、跨 Harness 会话首轮（管理员可编辑，全员只读）。"
                    />
                )}
            </div>
        </div>
    );
}
