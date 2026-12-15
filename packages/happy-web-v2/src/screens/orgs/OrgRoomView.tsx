import { useCodeLookup } from '@/screens/codeLookup/CodeLookup';
import { useStore } from 'zustand';
import { acknowledge, hasPickedMention, newComposer, roomComposer, type RoomDrafts } from './roomDrafts';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
    ArrowDown,
    ArrowLeft,
    AtSign,
    BookmarkPlus,
    Bot,
    CheckCircle2,
    Circle,
    CircleDot,
    Columns2,
    Copy,
    CornerUpLeft,
    ExternalLink,
    Eye,
    Hash,
    ImagePlus,
    Layers,
    Lock,
    MessageSquare,
    MoreHorizontal,
    PanelLeftOpen,
    PanelRight,
    Pin,
    Search,
    Send,
    Smile,
    SmilePlus,
    Sparkles,
    Undo2,
    UserPlus,
    Users,
    X,
} from 'lucide-react';
import type {
    OrgAgentView,
    OrgMemberView,
    OrgRoomBotReplyMode,
    OrgRoomDetailView,
    OrgRoomMentionTarget,
    OrgRoomMessageView,
    OrgRoomParticipantView,
    OrgTeamIssueView,
} from '@slopus/happy-wire';
import {
    apiOrgs,
    computeMessageReadStatus,
    extractActiveMentionQuery,
    insertMentionHandle,
    OrgApiError,
} from '@/sync/apiOrgs';
import { indexRoomDispatches } from '@/sync/orgRoomHelpers';
import { RoomSidePane } from '@/app/RoomSidePane';
import { useIsDesktop } from '@/app/useMediaQuery';
import { orgSessionPath, useWorkbenchTabsStore } from '@/sync/workbenchTabsStore';
import { ActionContextMenu, ActionDropdownMenu, Button, EmptyState, Spinner, toast, type MenuItemDef } from '@/ui';
import { ProviderLogo } from '@/ui/ProviderLogo';
import { UserAvatar } from '@/ui/UserAvatar';
import { useRoomHistory } from './useRoomHistory';
import { ChangelogHintSlot } from '@/app/ChangelogHintSlot';
import { useRoomRead } from './useRoomRead';
import { roomSystemText } from './roomSystemText';
import { useRoomScroll } from './useRoomScroll';
import { AgentWorkCard } from './AgentWorkCard';
import { MemberProfileCard, type ProfileCardTarget } from './MemberProfileCard';
import { QUICK_REACTIONS, RoomEmojiPicker } from './RoomEmojiPicker';
import { roomPath } from './orgWorkflow';
import { RoomInfoDrawer } from './RoomInfoDrawer';
import { RoomAvatar } from './RoomAvatar';
import { RoomMemberPickerModal } from './RoomMemberPickerModal';
import { RoomMessageBody } from './RoomMessageBody';
import { RoomSearchDrawer } from './RoomSearchDrawer';
import { RoomThreadDrawer } from './RoomThreadDrawer';
import type { orgCopy } from './orgCopy';

interface MentionCandidate {
    key: string;
    group: 'agent' | 'human' | 'all';
    insertText: string; // without leading '@'
    title: string;
    subtitle: string;
    online?: boolean;
    autoJoin?: boolean;
    target: OrgRoomMentionTarget;
}

function AttachmentPreview({ file }: { file: File }) {
    const [url, setUrl] = useState<string>();
    useEffect(() => {
        const preview = URL.createObjectURL(file);
        setUrl(preview);
        return () => URL.revokeObjectURL(preview);
    }, [file]);
    return <img src={url} alt={file.name} />;
}

interface OrgRoomViewProps {
    drafts: RoomDrafts;
    canEditReplyMode: boolean;
    roomError: 'access' | 'load' | null;
    onRetryRoom: () => void;
    c: ReturnType<typeof orgCopy>;
    orgSlug: string;
    orgName: string;
    roomDetail: OrgRoomDetailView | null;
    readingSeq: { current: number | null };
    onReadThrough?: (rid: string, seq: number) => Promise<void>;
    focusMessageId: string | null;
    onLoadHistory: (page: OrgRoomDetailView) => void;
    roomLoading: boolean;
    selectedRoomId: string | null;
    initialUnreadSeq: number | null;
    members: readonly OrgMemberView[];
    agents: readonly OrgAgentView[];
    myMachines: ReadonlyArray<{ id: string; active?: boolean; metadata?: { displayName?: string; host?: string } | null }>;
    myAccountId: string | null;
    isAdmin: boolean;
    showQuickAgentBanner: boolean;
    quickAgentHostLabel: string;
    suggestedQuickHandle: string;
    quickRegistering: boolean;
    onQuickRegisterAgent: () => Promise<void>;
    onDismissQuickAgent: () => void;
    onMobileBack: () => void;
    standalone: boolean;
    onShowRooms?: () => void;
    singleColumn: boolean;
    onSendMessage: (body: string, replyToMessageId?: string, mentionTargets?: OrgRoomMentionTarget[]) => Promise<void>;
    onToggleReaction: (messageId: string, emoji: string) => Promise<void>;
    onRecallMessage: (messageId: string) => Promise<void>;
    onPinMessage: (messageId: string | null) => Promise<void>;
    onSaveToContext: (messageId: string) => Promise<void>;
    onConvertToIssue?: (messageId: string, body: string) => void;
    linkedIssue?: OrgTeamIssueView | null;
    onReviewLinkedIssue?: (decision: 'approve' | 'request_changes') => Promise<void>;
    onOpenLinkedIssue?: () => void;
    onBatchInvite: (selection: { accountIds: string[]; agentIds: string[] }) => Promise<void>;
    onRemoveParticipant: (participantId: string) => Promise<void>;
    onUpdateRoom: (input: {
        name?: string;
        description?: string | null;
        avatarUrl?: string | null;
        avatarEmoji?: string | null;
        avatarColor?: string | null;
        botReplyMode?: OrgRoomBotReplyMode;
    }) => Promise<void>;
    onRetryDispatch: (dispatchId: string, handle: string) => Promise<void>;
    onCancelDispatch: (dispatchId: string, handle: string) => Promise<void>;
    onOpenMyProfile: () => void;
    onOpenOrgAgents: () => void;
    retryingDispatchId: string | null;
    cancellingDispatchId: string | null;
}

function initialsOf(name: string): string {
    const clean = name.trim();
    if (!clean) return '?';
    const parts = clean.split(/\s+/);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return clean.slice(0, 2).toUpperCase();
}

function formatClock(ts: number): string {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
}

function formatDividerTime(ts: number, zh: boolean): string {
    const d = new Date(ts);
    const now = new Date();
    const sameDay =
        d.getFullYear() === now.getFullYear() &&
        d.getMonth() === now.getMonth() &&
        d.getDate() === now.getDate();
    const clock = formatClock(ts);
    if (sameDay) return zh ? `今天 ${clock}` : `Today ${clock}`;
    const yest = new Date(now);
    yest.setDate(now.getDate() - 1);
    if (d.getFullYear() === yest.getFullYear() && d.getMonth() === yest.getMonth() && d.getDate() === yest.getDate()) {
        return zh ? `昨天 ${clock}` : `Yesterday ${clock}`;
    }
    return zh
        ? `${d.getMonth() + 1}月${d.getDate()}日 ${clock}`
        : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${clock}`;
}

function formatElapsed(startMs: number, nowMs: number): string {
    const secs = Math.max(0, Math.floor((nowMs - startMs) / 1000));
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function fileToDataUrl(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
        reader.onerror = () => reject(new Error('read_failed'));
        reader.readAsDataURL(file);
    });
}

function isSameSender(a: OrgRoomMessageView, b: OrgRoomMessageView): boolean {
    if (a.senderKind !== b.senderKind) return false;
    if (a.senderKind === 'system') return false;
    if (a.senderKind === 'agent') return a.senderAgentId === b.senderAgentId;
    return a.senderAccountId === b.senderAccountId;
}

export function OrgRoomView({
    drafts,
    canEditReplyMode,
    roomError,
    onRetryRoom,
    c,
    orgSlug,
    orgName,
    roomDetail, focusMessageId, onLoadHistory, readingSeq, onReadThrough,
    roomLoading,
    selectedRoomId,
    initialUnreadSeq,
    members,
    agents,
    myMachines,
    myAccountId,
    isAdmin,
    showQuickAgentBanner,
    quickAgentHostLabel,
    suggestedQuickHandle,
    quickRegistering,
    onQuickRegisterAgent,
    onDismissQuickAgent,
    onMobileBack,
    standalone, onShowRooms, singleColumn,
    onSendMessage,
    onToggleReaction,
    onRecallMessage,
    onPinMessage,
    onSaveToContext,
    onConvertToIssue,
    linkedIssue,
    onReviewLinkedIssue,
    onOpenLinkedIssue,
    onBatchInvite,
    onRemoveParticipant,
    onUpdateRoom,
    onRetryDispatch,
    onCancelDispatch,
    onOpenMyProfile,
    onOpenOrgAgents,
    retryingDispatchId,
    cancellingDispatchId,
}: OrgRoomViewProps) {
    const zh = c.zh;
    const isDesktop = useIsDesktop();
    const navigate = useNavigate();
    const openSplitPeek = useWorkbenchTabsStore((s) => s.openSplitPeek);
    const hasSplitPeek = useWorkbenchTabsStore((s) => Boolean(s.splitPeek));
    const [composer] = useState(() => selectedRoomId ? roomComposer(drafts, selectedRoomId) : newComposer());
    const { draft, sending, replyToMsg, pickedMentions, pendingImages, uploads } = useStore(composer);
    const uploadingImage = uploads > 0;
    const setDraft = (value: string) => composer.setState({ draft: value });
    const explicitTarget = (draft.match(/@git(?:hub|lab)\b/gi) ?? []).length === 1 &&
        !/@git(?:hub|lab)\s+[\w.-]+(?:\/[\w.-]+)+[#!]\d+\b/i.test(draft) && pickedMentions.some(t => t.id && /^(github|gitlab)$/i.test(t.kind === 'human' ? t.displayName : t.handle ?? '')
        && hasPickedMention(draft, t)) && !/https?:\/\//i.test(draft);
    const lookup = useCodeLookup(explicitTarget ? '' : draft, zh, myAccountId, selectedRoomId ?? '', () => {
        composer.setState({ draft: '', pickedMentions: [] });
        setCursorPos(0);
    });
    const setSending = (value: boolean) => composer.setState({ sending: value });
    const [cursorPos, setCursorPos] = useState(0);
    const [mentionIndex, setMentionIndex] = useState(0);
    const setPickedMentions = (fn: (current: OrgRoomMentionTarget[]) => OrgRoomMentionTarget[]) =>
        composer.setState(s => ({ pickedMentions: fn(s.pickedMentions) }));
    const setReplyToMsg = (value: OrgRoomMessageView | null) => composer.setState({ replyToMsg: value });
    const [rightDrawer, setRightDrawer] = useState<'info' | 'search' | 'thread' | null>(null);
    const [threadRootId, setThreadRootId] = useState<string | null>(null);
    const [profileTarget, setProfileTarget] = useState<ProfileCardTarget | null>(null);
    const [showBatchPicker, setShowBatchPicker] = useState(false);
    const [batchSubmitting, setBatchSubmitting] = useState(false);
    const [showComposerEmoji, setShowComposerEmoji] = useState(false);
    const [reactionPickerMsgId, setReactionPickerMsgId] = useState<string | null>(null);
    const [readPopoverMsgId, setReadPopoverMsgId] = useState<string | null>(null);
    const [nowMs, setNowMs] = useState(() => Date.now());

    const composerRef = useRef<HTMLTextAreaElement | null>(null);
    const fileInputRef = useRef<HTMLInputElement | null>(null);
    const { loadingHistory, scrollContainerRef, contentRef, handleScroll, scrollToBottom, isNearBottom, unseenCount } =
        useRoomScroll(roomDetail?.messages, readingSeq);
    const workByMessage = useMemo(
        () => indexRoomDispatches(roomDetail?.messages ?? [], roomDetail?.activeDispatches ?? []),
        [roomDetail?.messages, roomDetail?.activeDispatches],
    );

    const hasLiveDispatch = useMemo(
        () => (roomDetail?.activeDispatches ?? []).some(
            (d) => d.status === 'running' || d.status === 'claimed' || d.status === 'queued' || d.status === 'awaiting_input' || d.status === 'offline_queued',
        ),
        [roomDetail?.activeDispatches],
    );

    useEffect(() => {
        if (!hasLiveDispatch) return;
        setNowMs(Date.now());
        const iv = window.setInterval(() => setNowMs(Date.now()), 1000);
        return () => window.clearInterval(iv);
    }, [hasLiveDispatch]);

    // Close floating emoji & read receipt popovers on outside click
    useEffect(() => {
        if (!showComposerEmoji && !reactionPickerMsgId && !readPopoverMsgId) return;
        const onDocClick = () => {
            setShowComposerEmoji(false);
            setReactionPickerMsgId(null);
            setReadPopoverMsgId(null);
        };
        window.addEventListener('click', onDocClick);
        return () => window.removeEventListener('click', onDocClick);
    }, [showComposerEmoji, reactionPickerMsgId, readPopoverMsgId]);

    const roomAgents = useMemo(
        () => (roomDetail?.participants ?? []).filter((p) => p.kind === 'agent' && p.handle),
        [roomDetail],
    );
    const existingHumanIds = useMemo(
        () => new Set((roomDetail?.participants ?? []).filter((p) => p.kind === 'human' && p.accountId).map((p) => p.accountId!)),
        [roomDetail],
    );
    const existingAgentIds = useMemo(
        () => new Set((roomDetail?.participants ?? []).filter((p) => p.kind === 'agent' && p.agentId).map((p) => p.agentId!)),
        [roomDetail],
    );

    // Build complete Feishu-style @mention candidates: Agents + Humans + @all
    const mentionQuery = useMemo(() => extractActiveMentionQuery(draft, cursorPos), [draft, cursorPos]);
    const mentionCandidates = useMemo((): MentionCandidate[] => {
        if (!mentionQuery || !roomDetail) return [];
        const q = mentionQuery.query;
        const isPublic = roomDetail.room.visibility === 'org';
        const out: MentionCandidate[] = [];

        // 1. Agents (room agents first, then other enabled org agents in public rooms)
        const seenAgents = new Set<string>();
        for (const p of roomAgents) {
            if (!p.agentId || !p.handle) continue;
            seenAgents.add(p.agentId);
            const match = !q || p.handle.toLowerCase().includes(q) || p.displayName.toLowerCase().includes(q);
            if (!match) continue;
            out.push({
                key: `agent:${p.agentId}`,
                group: 'agent',
                insertText: p.handle,
                title: `@${p.handle}`,
                subtitle: `${p.displayName}${p.harness ? ` · ${p.harness}` : ''}`,
                online: p.online,
                target: { kind: 'agent', id: p.agentId, handle: p.handle, displayName: p.displayName },
            });
        }
        if (isPublic) {
            for (const a of agents) {
                if (!a.enabled || seenAgents.has(a.id)) continue;
                const match = !q || a.handle.toLowerCase().includes(q) || a.displayName.toLowerCase().includes(q);
                if (!match) continue;
                out.push({
                    key: `agent:${a.id}`,
                    group: 'agent',
                    insertText: a.handle,
                    title: `@${a.handle}`,
                    subtitle: `${a.displayName} · ${a.harness}`,
                    online: a.online,
                    autoJoin: true,
                    target: { kind: 'agent', id: a.id, handle: a.handle, displayName: a.displayName },
                });
            }
        }

        // 2. Humans (room members first, then other org members in public rooms)
        const seenHumans = new Set<string>();
        const roomHumans = roomDetail.participants.filter((p) => p.kind === 'human' && p.accountId);
        for (const p of roomHumans) {
            if (!p.accountId || p.accountId === myAccountId) continue;
            seenHumans.add(p.accountId);
            const memberRow = members.find((m) => m.accountId === p.accountId);
            const email = memberRow?.verifiedEmail ?? '';
            const match = !q ||
                p.displayName.toLowerCase().includes(q) ||
                (p.handle ?? '').toLowerCase().includes(q) ||
                email.toLowerCase().includes(q);
            if (!match) continue;
            const insertText = p.displayName;
            out.push({
                key: `human:${p.accountId}`,
                group: 'human',
                insertText,
                title: p.displayName,
                subtitle: email || (p.handle ? `@${p.handle}` : (zh ? '本群成员' : 'In room')),
                target: {
                    kind: 'human',
                    id: p.accountId,
                    ...(p.handle ? { handle: p.handle } : {}),
                    displayName: p.displayName,
                },
            });
        }
        if (isPublic) {
            for (const m of members) {
                if (m.status !== 'active' || m.accountId === myAccountId || seenHumans.has(m.accountId)) continue;
                const match = !q ||
                    m.displayName.toLowerCase().includes(q) ||
                    (m.username ?? '').toLowerCase().includes(q) ||
                    (m.verifiedEmail ?? '').toLowerCase().includes(q);
                if (!match) continue;
                out.push({
                    key: `human:${m.accountId}`,
                    group: 'human',
                    insertText: m.displayName,
                    title: m.displayName,
                    subtitle: m.verifiedEmail || (m.username ? `@${m.username}` : (zh ? '组织成员' : 'Org member')),
                    autoJoin: true,
                    target: {
                        kind: 'human',
                        id: m.accountId,
                        ...(m.username ? { handle: m.username } : {}),
                        displayName: m.displayName,
                    },
                });
            }
        }

        // 3. @all / @所有人
        const allLabel = zh ? '所有人' : 'all';
        const matchAll = !q || 'all'.includes(q) || '所有人'.includes(q) || 'everyone'.includes(q);
        if (matchAll) {
            out.push({
                key: 'all',
                group: 'all',
                insertText: allLabel,
                title: `@${allLabel}`,
                subtitle: zh ? '提醒群内所有成员' : 'Notify everyone in this room',
                target: { kind: 'all', handle: 'all', displayName: allLabel },
            });
        }

        return out;
    }, [mentionQuery, roomDetail, roomAgents, agents, members, myAccountId, zh]);

    useEffect(() => {
        setMentionIndex(0);
    }, [mentionQuery?.query, mentionCandidates.length]);

    const pickMentionCandidate = (cand: MentionCandidate) => {
        if (!mentionQuery) return;
        const { nextText, nextCursor } = insertMentionHandle(draft, mentionQuery.start, cursorPos, cand.insertText);
        setDraft(nextText);
        setCursorPos(nextCursor);
        setMentionIndex(0);
        setPickedMentions((prev) => {
            const exists = prev.some((t) =>
                t.kind === cand.target.kind &&
                (t.kind === 'all' || (t.id && t.id === cand.target.id)),
            );
            return exists ? prev : [...prev, cand.target];
        });
        requestAnimationFrame(() => {
            composerRef.current?.focus();
            composerRef.current?.setSelectionRange(nextCursor, nextCursor);
        });
    };

    const insertAtDirect = (target: OrgRoomMentionTarget, label: string) => {
        const prefix = draft.length > 0 && !/\s$/.test(draft) ? `${draft} ` : draft;
        const nextText = `${prefix}@${label} `;
        const nextCursor = nextText.length;
        setDraft(nextText);
        setCursorPos(nextCursor);
        setPickedMentions((prev) => {
            const exists = prev.some((t) => t.kind === target.kind && t.id === target.id);
            return exists ? prev : [...prev, target];
        });
        requestAnimationFrame(() => {
            composerRef.current?.focus();
            composerRef.current?.setSelectionRange(nextCursor, nextCursor);
        });
    };

    const triggerMentionAtButton = () => {
        const el = composerRef.current;
        const pos = el?.selectionStart ?? draft.length;
        const before = draft.slice(0, pos);
        const needSpace = before.length > 0 && !/[\s(（[【]$/.test(before);
        const ins = needSpace ? ' @' : '@';
        const nextText = `${before}${ins}${draft.slice(pos)}`;
        const nextCursor = before.length + ins.length;
        setDraft(nextText);
        setCursorPos(nextCursor);
        requestAnimationFrame(() => {
            composerRef.current?.focus();
            composerRef.current?.setSelectionRange(nextCursor, nextCursor);
        });
    };

    const insertEmojiInComposer = (emoji: string) => {
        const el = composerRef.current;
        const pos = el?.selectionStart ?? draft.length;
        const nextText = `${draft.slice(0, pos)}${emoji}${draft.slice(pos)}`;
        const nextCursor = pos + emoji.length;
        setDraft(nextText);
        setCursorPos(nextCursor);
        setShowComposerEmoji(false);
        requestAnimationFrame(() => {
            composerRef.current?.focus();
            composerRef.current?.setSelectionRange(nextCursor, nextCursor);
        });
    };

    const uploadImageFile = async (file: File) => {
        if (!selectedRoomId) return;
        if (!file.type.startsWith('image/')) {
            toast.error(zh ? '仅支持 PNG / JPEG / WebP / GIF 图片' : 'Only PNG / JPEG / WebP / GIF images are supported');
            return;
        }
        if (file.size > 8 * 1024 * 1024) {
            toast.error(zh ? '单张图片不能超过 8MB' : 'Images must be 8MB or smaller');
            return;
        }
        composer.setState(s => ({ uploads: s.uploads + 1 }));
        try {
            const dataUrl = await fileToDataUrl(file);
            const res = await apiOrgs.uploadRoomImage(selectedRoomId, dataUrl, file.name || 'image.png');
            composer.setState(s => ({
                pendingImages: [...s.pendingImages, { url: res.url, file, filename: file.name || 'image.png' }],
            }));
        } catch (err) {
            toast.error(err instanceof OrgApiError ? err.code : (zh ? '图片上传失败' : 'Image upload failed'));
        } finally {
            composer.setState(s => ({ uploads: s.uploads - 1 }));
        }
    };

    const removePendingImage = (idx: number) => {
        composer.setState(s => ({ pendingImages: s.pendingImages.filter((_, i) => i !== idx) }));
    };

    const handleSend = async () => {
        if (lookup.intercept) return lookup.lookup();
        const sent = composer.getState();
        const textBody = draft.trim();
        if ((!textBody && pendingImages.length === 0) || !selectedRoomId || sending || uploadingImage) return;
        const imgLines = pendingImages.map((img) => `![${img.filename.replace(/[\[\]()]/g, '') || 'image'}](${img.url})`);
        const body = [textBody, ...imgLines].filter(Boolean).join('\n');
        // Keep only pickedMentions still present in body
        const activeTargets = pickedMentions.filter(t => hasPickedMention(body, t));
        setSending(true);
        try {
            await onSendMessage(body, replyToMsg?.id, activeTargets);
            acknowledge(composer, sent);
            if (!composer.getState().draft) setCursorPos(0);
        } catch {
            // The parent reports the failure. Keep the text and attachments for retry.
        } finally {
            setSending(false);
        }
    };

    const [covered, setCovered] = useState(false);
    const { highlightedMsgId, jumpToMessage, loadGap, busy, positioning } = useRoomHistory({
        roomId: roomDetail?.room.id, focusMessageId, scrollContainerRef, handleScroll,
        messages: roomDetail?.messages, loadingHistory, onLoadHistory, zh,
    });
    useRoomRead({
        roomId: roomDetail?.room.id, seq: roomDetail?.messages.at(-1)?.seq,
        following: isNearBottom && !covered && !positioning && !roomLoading && !roomError,
        stream: scrollContainerRef, onReadThrough,
    });
    const linksByMessage = useMemo(() => {
        const map = new Map<string, NonNullable<OrgRoomDetailView['issueLinks']>>();
        for (const link of roomDetail?.issueLinks ?? []) {
            const links = map.get(link.sourceMessageId) ?? [];
            links.push(link);
            map.set(link.sourceMessageId, links);
        }
        return map;
    }, [roomDetail?.issueLinks]);

    // Smart placeholder: reflect room's botReplyMode & never show fake "@agent-handle"
    const firstSuggestedAgent = roomAgents[0]?.handle ?? agents.find((a) => a.enabled && a.online)?.handle ?? agents.find((a) => a.enabled)?.handle ?? null;
    const roomReplyMode: OrgRoomBotReplyMode = roomDetail?.room.botReplyMode ?? 'smart';
    const smartPlaceholder = roomAgents.length > 0 && roomReplyMode !== 'mention_only'
        ? (roomAgents.length === 1
            ? (zh
                ? `直接发消息与 @${roomAgents[0].handle} 对话，或输入 @ 提及同事…`
                : `Message directly to chat with @${roomAgents[0].handle}, or type @ to mention…`)
            : (zh
                ? `发消息，群内 Bot 会智能响应（或输入 @ 指定成员）…`
                : `Message room — bots listen & reply smartly (or type @ to target)…`))
        : firstSuggestedAgent
            ? (zh
                ? `发消息，输入 @ 提及同事，或 @${firstSuggestedAgent} 唤醒 Agent…`
                : `Message room, type @ to mention teammates or @${firstSuggestedAgent}…`)
            : (zh
                ? '发消息，输入 @ 提及同事或唤醒组织 Agent…'
                : 'Message room, type @ to mention teammates or agents…');

    const messagesById = useMemo(
        () => new Map((roomDetail?.messages ?? []).map((m) => [m.id, m])),
        [roomDetail?.messages],
    );

    const repliesByRootId = useMemo(() => {
        const map = new Map<string, OrgRoomMessageView[]>();
        for (const m of roomDetail?.messages ?? []) {
            if (!m.replyToMessageId || m.deletedAt) continue;
            const list = map.get(m.replyToMessageId) ?? [];
            list.push(m);
            map.set(m.replyToMessageId, list);
        }
        return map;
    }, [roomDetail?.messages]);

    const profileMetaByAccountId = useMemo(() => {
        const map = new Map<string, OrgMemberView['profileMeta']>();
        for (const m of members) {
            if (m.profileMeta) map.set(m.accountId, m.profileMeta);
        }
        for (const p of roomDetail?.participants ?? []) {
            if (p.kind === 'human' && p.accountId && p.profileMeta) {
                map.set(p.accountId, p.profileMeta);
            }
        }
        return map;
    }, [members, roomDetail?.participants]);

    const firstOnlineAgent = useMemo(() => {
        const roomOnline = roomAgents.find((p) => p.online && p.handle && p.agentId);
        if (roomOnline) return { id: roomOnline.agentId!, handle: roomOnline.handle!, displayName: roomOnline.displayName };
        const orgOnline = agents.find((a) => a.enabled && a.online);
        if (orgOnline) return { id: orgOnline.id, handle: orgOnline.handle, displayName: orgOnline.displayName };
        return null;
    }, [roomAgents, agents]);

    const handleAiCatchUpSummary = async () => {
        if (!firstOnlineAgent || sending) return;
        const prompt = zh
            ? `@${firstOnlineAgent.handle} 请用 3 条简洁要点总结本群刚才的未读消息、关键结论与待办。`
            : `@${firstOnlineAgent.handle} Please summarize the recent unread messages in 3 concise bullet points (key takeaways & action items).`;
        setSending(true);
        try {
            await onSendMessage(prompt, undefined, [{
                kind: 'agent',
                id: firstOnlineAgent.id,
                handle: firstOnlineAgent.handle,
                displayName: firstOnlineAgent.displayName,
            }]);
        } catch {
            // The parent reports the failure. Keep the text and attachments for retry.
        } finally {
            setSending(false);
        }
    };

    const roomName = roomDetail?.room.name;
    useEffect(() => {
        if (!standalone || !roomName) return;
        const previous = document.title;
        document.title = `${roomName} · ${orgName} · Very Happy`;
        return () => { document.title = previous; };
    }, [standalone, roomName, orgName]);

    const threadRootMsg = threadRootId ? messagesById.get(threadRootId) ?? null : null;

    // Group mention candidates for clean section headers in popover
    const agentCands = mentionCandidates.filter((x) => x.group === 'agent');
    const humanCands = mentionCandidates.filter((x) => x.group === 'human');
    const allCands = mentionCandidates.filter((x) => x.group === 'all');

    if (!selectedRoomId) {
        return (
            <div className="org-room-shell">
                <div className="org-room-empty-center">
                    <EmptyState icon={<MessageSquare size={28} />} title={c.selectRoomTitle} description={c.selectRoomDesc} />
                </div>
            </div>
        );
    }

    if (roomError && !roomDetail) {
        return <div className="org-room-shell"><EmptyState
            title={zh ? '无法打开群聊' : 'Cannot open room'}
            description={roomError === 'access'
                ? (zh ? '群聊不存在或你没有访问权限。可联系群成员把你加入群聊。' : 'This room is unavailable or restricted. Ask a room member to add you.')
                : undefined}
            actions={<>
                <Button onClick={onRetryRoom}>{zh ? '重试' : 'Retry'}</Button>
                <Button onClick={onMobileBack}>{zh ? '返回群列表' : 'Back to rooms'}</Button>
            </>}
        /></div>;
    }
    if (roomLoading && !roomDetail) {
        return (
            <div className="org-room-shell">
                <div className="org-center-spinner"><Spinner /></div>
            </div>
        );
    }

    if (!roomDetail) return null;
    const path = roomPath(orgSlug, roomDetail.room.id);
    const renderWork = (anchor: string | null) => {
        const cards = workByMessage.get(anchor);
        if (!cards?.length) return null;
        return (
            <div className="org-dispatch-strip" data-org-work-cards>
                {cards.map((d) => {
                    const matchedAgentPart = roomDetail.participants.find(
                        (p) => p.kind === 'agent' && p.agentId === d.agentId,
                    );
                    const resolvedSessionId = d.sessionId || matchedAgentPart?.boundSessionId || null;
                    const hostName = d.targetMachineId
                        ? (myMachines.find((m) => m.id === d.targetMachineId)?.metadata?.displayName
                            || myMachines.find((m) => m.id === d.targetMachineId)?.metadata?.host
                            || d.targetMachineId)
                        : null;
                    const matchedAgent = agents.find((a) => a.id === d.agentId);
                    return (
                        <AgentWorkCard
                            orgSlug={orgSlug}
                            key={d.id}
                            dispatch={d}
                            agentHarness={matchedAgent?.harness}
                            agentModel={matchedAgent?.model}
                            resolvedSessionId={resolvedSessionId}
                            hostName={hostName}
                            elapsed={formatElapsed(d.createdAt, nowMs)}
                            zh={zh}
                            isDesktop={isDesktop}
                            retrying={retryingDispatchId === d.id}
                            cancelling={cancellingDispatchId === d.id}
                            onSplitPeek={(sid, handle) => openSplitPeek({ sessionId: sid, agentHandle: handle })}
                            onCancel={(id, handle) => void onCancelDispatch(id, handle)}
                            onRetry={(id, handle) => void onRetryDispatch(id, handle)}
                        />
                    );
                })}
            </div>
        );
    };

    return (
        <div className="org-room-shell" data-org-room-view={roomDetail.room.id}>
            {/* Full-bleed slim 52px Feishu-style Room Top Bar (NO duplicate org header!) */}
            <header className="org-im-topbar">
                <div className="org-im-topbar-left">
                    {(!standalone || singleColumn || onShowRooms) && (
                        <Button variant="ghost" size="sm"
                            className={standalone ? 'org-room-list-toggle' : 'org-room-mobile-back'}
                            aria-label={zh ? '返回群列表' : 'Back to rooms'}
                            title={zh ? '显示群列表' : 'Show rooms'}
                            onClick={onShowRooms ?? onMobileBack}>
                            {onShowRooms ? <PanelLeftOpen size={16} /> : <ArrowLeft size={15} />}
                        </Button>
                    )}
                    <button
                        type="button"
                        className="org-im-room-identity-btn"
                        data-room-header-info-trigger
                        title={zh ? '点击查看群聊信息与群头像设置' : 'View group info & avatar settings'}
                        onClick={() => setRightDrawer((v) => (v === 'info' ? null : 'info'))}
                    >
                        <RoomAvatar room={roomDetail.room} size="md" />
                        <div className="org-im-title-wrap">
                            <div className="org-im-title-row">
                                <h1 className="org-im-title">{roomDetail.room.name}</h1>
                                {(roomDetail.room.visibility === 'team' || roomDetail.room.teamId) && (
                                    <span className="org-badge org-badge--subtle" data-room-team-isolated title={zh ? '仅所属团队成员可见' : 'Visible only to team members'}>
                                        <Lock size={10} /> <span>{zh ? '仅团队可见' : 'Team only'}</span>
                                    </span>
                                )}
                                {linkedIssue && (
                                    <span className="org-warroom-issue-meta" data-warroom-issue-badge={linkedIssue.issueKey}>
                                        <span className="org-issue-key">{linkedIssue.issueKey}</span>
                                        <span className={`org-status-pill is-${linkedIssue.status}`}>
                                            {linkedIssue.status === 'in_review' ? (zh ? '待验收' : 'Review')
                                                : linkedIssue.status === 'awaiting_input' ? (zh ? '待拍板' : 'Needs input')
                                                    : linkedIssue.status === 'in_progress' ? (zh ? '执行中' : 'In progress')
                                                        : linkedIssue.status === 'done' ? (zh ? '已完成' : 'Done')
                                                            : linkedIssue.status === 'cancelled' ? (zh ? '已取消' : 'Cancelled')
                                                                : linkedIssue.status === 'triage' ? (zh ? '待分拣' : 'Triage')
                                                                    : linkedIssue.status === 'open' ? (zh ? '待认领' : 'Open')
                                                                        : (zh ? '已认领' : 'Claimed')}
                                        </span>
                                    </span>
                                )}
                                <span className="org-im-count-chip" title={zh ? '群参与者总数' : 'Participants'}>
                                    <Users size={11} /> {roomDetail.participants.length}
                                </span>
                            </div>
                            {roomDetail.room.description && (
                                <div className="org-im-subtitle">{roomDetail.room.description}</div>
                            )}
                        </div>
                    </button>
                </div>

                <div className="org-im-topbar-right">
                    {linkedIssue && (
                        <>
                            {onOpenLinkedIssue && (
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    data-warroom-open-issue
                                    onClick={onOpenLinkedIssue}
                                >
                                    <span className="org-hide-xs">{zh ? 'Issue 详情' : 'Issue'}</span>
                                    <ExternalLink size={13} />
                                </Button>
                            )}
                            {onReviewLinkedIssue && linkedIssue.status === 'in_review' && (
                                <Button
                                    variant={linkedIssue.status === 'in_review' ? 'primary' : 'secondary'}
                                    size="sm"
                                    data-warroom-approve-issue
                                    onClick={() => void onReviewLinkedIssue('approve')}
                                >
                                    <CheckCircle2 size={13} />
                                    <span className="org-hide-xs">{zh ? '验收通过' : 'Approve'}</span>
                                </Button>
                            )}
                        </>
                    )}
                    {/* Always-on Agent pills in room header: @mention + live status + persistent Watch / Split Peek */}
                    {!hasSplitPeek && (
                    <div className="org-im-agent-pills">
                        {roomAgents.slice(0, 3).map((p) => {
                            const activeD = (roomDetail.activeDispatches ?? []).find(
                                (d) => d.agentId === p.agentId && (d.status === 'queued' || d.status === 'claimed' || d.status === 'running' || d.status === 'awaiting_input'),
                            );
                            const watchSid = activeD?.sessionId || p.boundSessionId || null;
                            const isAwaiting = activeD?.status === 'awaiting_input' || activeD?.phase === 'awaiting_input';
                            const isWorking = Boolean(activeD && !isAwaiting);
                            return (
                                <div
                                    key={p.id}
                                    className={`org-im-agent-pill-group ${isAwaiting ? 'is-awaiting' : isWorking ? 'is-working' : p.online ? 'is-live' : ''}`}
                                >
                                    <button
                                        type="button"
                                        className="org-im-agent-pill-main"
                                        title={zh ? `点击在输入框 @${p.handle}` : `Click to @${p.handle}`}
                                        onClick={() => insertAtDirect(
                                            { kind: 'agent', id: p.agentId ?? undefined, handle: p.handle ?? undefined, displayName: p.displayName },
                                            p.handle ?? p.displayName,
                                        )}
                                    >
                                        {isAwaiting ? (
                                            <span className="org-pill-needs" aria-hidden>?</span>
                                        ) : isWorking ? (
                                            <span className="org-pulse" aria-hidden />
                                        ) : (
                                            <span className={`org-dot ${p.online ? 'org-dot--live' : ''}`} />
                                        )}
                                        <span>@{p.handle}</span>
                                    </button>
                                    {watchSid && (
                                        <button
                                            type="button"
                                            className="org-im-agent-pill-watch"
                                            data-header-watch-agent={p.handle ?? p.agentId ?? p.id}
                                            title={
                                                isDesktop
                                                    ? (zh ? `右侧分屏旁观 @${p.handle} 的会话` : `Split-watch @${p.handle} session`)
                                                    : (zh ? `旁观 @${p.handle} 的会话` : `Watch @${p.handle} session`)
                                            }
                                            aria-label={zh ? `旁观 @${p.handle} 的会话` : `Watch @${p.handle} session`}
                                            onClick={() => {
                                                if (isDesktop) {
                                                    openSplitPeek({
                                                        sessionId: watchSid,
                                                        agentHandle: p.handle ?? undefined,
                                                        title: p.displayName,
                                                    });
                                                } else {
                                                    navigate(orgSessionPath(orgSlug, watchSid));
                                                }
                                            }}
                                        >
                                            <Eye size={12} />
                                        </button>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                    )}
                    <Button
                        variant="secondary"
                        size="sm"
                        data-room-batch-invite-btn
                        aria-label={zh ? '拉人' : 'Add members'}
                        onClick={() => setShowBatchPicker(true)}
                    >
                        <UserPlus size={14} />
                        <span className="org-hide-xs">{zh ? '拉人' : 'Add'}</span>
                    </Button>
                    {!standalone && (
                        <Link className="org-icon-btn org-room-popout" to={`${path}/standalone`} target="_blank" rel="noopener"
                            title={zh ? '在新标签页打开群聊' : 'Open room in new tab'}
                            aria-label={zh ? '在新标签页打开群聊' : 'Open room in new tab'}>
                            <ExternalLink size={15} />
                        </Link>
                    )}
                    <button
                        type="button"
                        className={`org-icon-btn ${rightDrawer === 'search' ? 'is-active' : ''}`}
                        data-room-search-toggle
                        title={zh ? '搜索群消息' : 'Search room messages'}
                        aria-label={zh ? '搜索群消息' : 'Search room messages'}
                        aria-pressed={rightDrawer === 'search'}
                        onClick={() => setRightDrawer((v) => (v === 'search' ? null : 'search'))}
                    >
                        <Search size={15} />
                    </button>
                    <Button
                        variant={rightDrawer === 'info' ? 'secondary' : 'ghost'}
                        size="sm"
                        data-room-drawer-toggle
                        title={zh ? '群聊信息、群头像与成员' : 'Group info, avatar & members'}
                        aria-label={zh ? '群聊信息' : 'Group info'}
                        aria-pressed={rightDrawer === 'info'}
                        onClick={() => setRightDrawer((v) => (v === 'info' ? null : 'info'))}
                    >
                        <PanelRight size={14} />
                        <span className="org-hide-xs">{zh ? '群信息' : 'Info'}</span>
                    </Button>
                </div>
            </header>

            <ChangelogHintSlot kind="room" />
            {/* B-1039: Feishu Pinned Message Banner */}
            {roomDetail.pinnedMessage && (
                <div className="org-im-pinned-banner" data-room-pinned-banner>
                    <button
                        type="button"
                        className="org-im-pinned-main"
                        onClick={() => jumpToMessage(roomDetail.pinnedMessage!.id)}
                    >
                        <Pin size={12} className="org-im-pinned-icon" aria-hidden />
                        <span className="org-im-pinned-tag">{zh ? '置顶' : 'Pinned'}</span>
                        <span className="org-im-pinned-sender">
                            {roomDetail.pinnedMessage.senderKind === 'agent'
                                ? `@${roomDetail.pinnedMessage.senderHandle ?? 'agent'}`
                                : roomDetail.pinnedMessage.senderName}:
                        </span>
                        <span className="org-im-pinned-text">
                            {roomDetail.pinnedMessage.body.replace(/\s+/g, ' ').trim()}
                        </span>
                    </button>
                    <button
                        type="button"
                        className="org-icon-btn org-im-pinned-close"
                        data-unpin-banner-btn
                        aria-label={zh ? '取消置顶' : 'Unpin message'}
                        title={zh ? '取消置顶' : 'Unpin message'}
                        onClick={() => void onPinMessage(null)}
                    >
                        <X size={13} />
                    </button>
                </div>
            )}

            {showQuickAgentBanner && (
                <div className="org-im-quick-strip" data-quick-agent-banner>
                    <span className="org-im-quick-strip-text">
                        <Sparkles size={13} />
                        <span>
                            {zh
                                ? `将本机 ${quickAgentHostLabel} 一键注册为 ${orgName} 的 @${suggestedQuickHandle}，马上可在群里 @ 协作`
                                : `Register ${quickAgentHostLabel} as @${suggestedQuickHandle} in ${orgName} in 1 click`}
                        </span>
                    </span>
                    <div className="org-actions">
                        <Button size="sm" onClick={() => void onQuickRegisterAgent()} disabled={quickRegistering}>
                            <Bot size={12} /> {quickRegistering ? c.saving : c.quickAgentBtn(suggestedQuickHandle)}
                        </Button>
                        <button type="button" className="org-icon-btn" onClick={onDismissQuickAgent} aria-label={c.dismiss}>
                            <X size={13} />
                        </button>
                    </div>
                </div>
            )}

            {/* Split workspace: full-height Chat Stream + optional Feishu right-side Group Info Drawer */}
            <div className="org-im-body">
                <div className="org-im-chat-col">
                    <div className="org-im-stream-wrap">
                        <div
                            ref={scrollContainerRef}
                            className="org-im-messages"
                            onScroll={handleScroll}
                        >
                            <div ref={contentRef} className="org-im-timeline">
                            {renderWork(null)}
                            {roomDetail.messages.length === 0 ? (
                                <div className="org-im-empty-chat">
                                    <div className="org-im-empty-icon">
                                        {roomDetail.room.visibility === 'private' ? <Lock size={22} /> : roomDetail.room.visibility === 'team' ? <Layers size={22} /> : <Hash size={22} />}
                                    </div>
                                    <div className="org-im-empty-title">
                                        {zh ? `欢迎来到 #${roomDetail.room.name}` : `Welcome to #${roomDetail.room.name}`}
                                    </div>
                                    <div className="org-im-empty-desc">
                                        {zh
                                            ? '点击右上角「拉人」批量邀请同事与 Agent；在输入框打 @ 即可提醒同事或唤醒组织 Agent 干活。'
                                            : 'Use Add in the top bar to batch-invite teammates & agents, or type @ below to mention colleagues or summon an agent.'}
                                    </div>
                                    <div className="org-actions">
                                        <Button size="sm" variant="secondary" onClick={() => setShowBatchPicker(true)}>
                                            <UserPlus size={13} /> {zh ? '添加成员与 Agent' : 'Batch add members & agents'}
                                        </Button>
                                    </div>
                                </div>
                            ) : (
                                roomDetail.messages.map((m, idx) => {
                                    const prev = idx > 0 ? roomDetail.messages[idx - 1] : null;
                                    const showTimeDivider = !prev || (m.createdAt - prev.createdAt > 10 * 60_000) ||
                                        (new Date(m.createdAt).toDateString() !== new Date(prev.createdAt).toDateString());
                                    const showUnreadLine = initialUnreadSeq !== null &&
                                        m.seq > initialUnreadSeq &&
                                        (!prev || prev.seq <= initialUnreadSeq);
                                    const isRecalled = Boolean(m.deletedAt);
                                    const isSystem = m.senderKind === 'system';
                                    const isMine = m.senderKind === 'human' && myAccountId !== null && m.senderAccountId === myAccountId;
                                    const canRecall = !isRecalled && !isSystem && (isMine || isAdmin);
                                    const grouped = !isSystem && !isRecalled && !showTimeDivider && !showUnreadLine &&
                                        !m.replyToMessageId &&
                                        prev !== null && !prev.deletedAt && !workByMessage.has(prev.id) &&
                                        isSameSender(prev, m) &&
                                        (m.createdAt - prev.createdAt <= 3 * 60_000);
                                    const quoted = m.replyToMessageId ? messagesById.get(m.replyToMessageId) ?? null : null;
                                    const reactions = m.reactions ?? [];
                                    const readStatus = isMine && !isRecalled && !isSystem
                                        ? computeMessageReadStatus(m.seq, roomDetail.participants, myAccountId)
                                        : null;

                                    return (
                                        <div key={m.id} className="org-im-item-block" data-room-row={m.id} data-room-seq={m.seq}>
                                            {(prev?.seq ?? 0) + 1 < m.seq && (
                                                <div className="org-history-gap">
                                                    <button type="button" disabled={busy} onClick={() => loadGap(m.seq, prev?.seq ?? 0)}>
                                                        {prev ? (zh ? '展开中间的消息' : 'Show intervening messages')
                                                            : (zh ? '加载更早的消息' : 'Load earlier messages')}
                                                    </button>
                                                </div>
                                            )}
                                            {showTimeDivider && (
                                                <div className="org-im-time-divider">
                                                    <span>{formatDividerTime(m.createdAt, zh)}</span>
                                                </div>
                                            )}
                                            {showUnreadLine && (
                                                <div className="org-im-unread-divider" data-unread-divider>
                                                    <span>{zh ? '以下为新消息' : 'New messages'}</span>
                                                    {firstOnlineAgent && (
                                                        <button
                                                            type="button"
                                                            className="org-im-ai-catchup-btn"
                                                            data-ai-catchup-btn
                                                            disabled={sending}
                                                            onClick={() => void handleAiCatchUpSummary()}
                                                        >
                                                            <Sparkles size={11} />
                                                            <span>{zh ? `请 @${firstOnlineAgent.handle} 总结未读` : `Summarize with @${firstOnlineAgent.handle}`}</span>
                                                        </button>
                                                    )}
                                                </div>
                                            )}

                                            {isSystem ? (
                                                <div className="org-im-system-pill" data-room-msg-id={m.id}>
                                                    <span>{roomSystemText(m, zh)}</span>
                                                </div>
                                            ) : isRecalled ? (
                                                <div className="org-im-system-pill org-im-system-pill--recalled" data-room-msg-id={m.id}>
                                                    <span>
                                                        {zh ? `${m.senderName} 撤回了一条消息` : `${m.senderName} recalled a message`}
                                                    </span>
                                                </div>
                                            ) : (() => {
                                                const senderAgent = m.senderAgentId ? agents.find((a) => a.id === m.senderAgentId) : undefined;
                                                const msgCtxMenu: MenuItemDef[] = [
                                                    {
                                                        key: 'reply',
                                                        label: c.reply,
                                                        icon: CornerUpLeft,
                                                        onSelect: () => { setReplyToMsg(m); composerRef.current?.focus(); },
                                                    },
                                                    {
                                                        key: 'thread',
                                                        label: zh ? '在话题抽屉回复' : 'Reply in thread',
                                                        icon: MessageSquare,
                                                        onSelect: () => { setThreadRootId(m.id); setRightDrawer('thread'); },
                                                    },
                                                    {
                                                        key: 'react-up',
                                                        label: zh ? '点赞 👍' : 'React 👍',
                                                        icon: SmilePlus,
                                                        onSelect: () => void onToggleReaction(m.id, '👍'),
                                                    },
                                                    {
                                                        key: 'copy',
                                                        label: c.copyText,
                                                        icon: Copy,
                                                        separatorBefore: true,
                                                        onSelect: () => { void navigator.clipboard?.writeText(m.body); toast.success(c.copiedText); },
                                                    },
                                                    {
                                                        key: 'pin',
                                                        label: roomDetail.pinnedMessage?.id === m.id ? (zh ? '取消置顶' : 'Unpin message') : (zh ? '置顶到群顶' : 'Pin message'),
                                                        icon: Pin,
                                                        onSelect: () => void onPinMessage(roomDetail.pinnedMessage?.id === m.id ? null : m.id),
                                                    },
                                                    {
                                                        key: 'save-ctx',
                                                        label: zh ? '沉淀到组织上下文' : 'Save to Org Context',
                                                        icon: BookmarkPlus,
                                                        onSelect: () => void onSaveToContext(m.id),
                                                    },
                                                    ...(onConvertToIssue ? [{
                                                        key: 'to-issue',
                                                        label: zh ? '转为团队 Issue' : 'Convert to Team Issue',
                                                        icon: Sparkles,
                                                        onSelect: () => onConvertToIssue(m.id, m.body),
                                                    }] : []),
                                                    ...(canRecall ? [{
                                                        key: 'recall',
                                                        label: zh ? '撤回消息' : 'Recall message',
                                                        icon: Undo2,
                                                        danger: true,
                                                        separatorBefore: true,
                                                        onSelect: () => void onRecallMessage(m.id),
                                                    }] : []),
                                                ];
                                                return (
                                                /* touch-parity-allow: all actions are also rendered on the message hover/action bar */
                                                <ActionContextMenu items={msgCtxMenu} sheetTitle={m.senderName}>
                                                <div
                                                    data-room-msg-id={m.id}
                                                    className={`org-im-msg ${grouped ? 'org-im-msg--grouped' : ''} ${m.senderKind === 'agent' ? 'org-im-msg--agent' : ''} ${highlightedMsgId === m.id ? 'org-im-msg--flash' : ''} ${reactionPickerMsgId === m.id ? 'is-menu-open' : ''}`}
                                                >
                                                    {/* Left gutter: Clickable Avatar -> Human/Agent Profile Card, or grouped timestamp */}
                                                    <div className="org-im-msg-gutter">
                                                        {grouped ? (
                                                            <span className="org-im-gutter-time mono">{formatClock(m.createdAt)}</span>
                                                        ) : m.senderKind === 'agent' ? (
                                                            <button
                                                                type="button"
                                                                className="org-avatar-btn"
                                                                data-open-profile-agent={m.senderAgentId ?? ''}
                                                                aria-label={zh ? `查看 @${m.senderHandle ?? 'agent'} 资料` : `View @${m.senderHandle ?? 'agent'} profile`}
                                                                onClick={() => m.senderAgentId && setProfileTarget({
                                                                    kind: 'agent',
                                                                    agentId: m.senderAgentId,
                                                                    displayName: m.senderName,
                                                                    handle: m.senderHandle,
                                                                })}
                                                            >
                                                                <span className="org-avatar org-avatar--bot">
                                                                    <Bot size={16} />
                                                                    <span className="org-avatar-corner">
                                                                        <ProviderLogo harness={senderAgent?.harness} model={senderAgent?.model} size={10} />
                                                                    </span>
                                                                </span>
                                                            </button>
                                                        ) : (
                                                            <button
                                                                type="button"
                                                                className="org-avatar-btn"
                                                                data-open-profile-human={m.senderAccountId ?? ''}
                                                                aria-label={zh ? `查看 ${m.senderName} 资料` : `View ${m.senderName} profile`}
                                                                onClick={() => m.senderAccountId && setProfileTarget({
                                                                    kind: 'human',
                                                                    accountId: m.senderAccountId,
                                                                    displayName: m.senderName,
                                                                    handle: m.senderHandle,
                                                                })}
                                                            >
                                                                <UserAvatar
                                                                    name={m.senderName}
                                                                    avatarUrl={m.senderAccountId ? profileMetaByAccountId.get(m.senderAccountId)?.avatarUrl : null}
                                                                    color={m.senderAccountId ? profileMetaByAccountId.get(m.senderAccountId)?.avatarColor : null}
                                                                    size="md"
                                                                />
                                                            </button>
                                                        )}
                                                    </div>

                                                    {/* Message body column */}
                                                    <div className="org-im-msg-content">
                                                        {!grouped && (
                                                            <div className="org-im-msg-head">
                                                                <button
                                                                    type="button"
                                                                    className="org-im-msg-author org-im-msg-author-btn"
                                                                    onClick={() => {
                                                                        if (m.senderKind === 'agent' && m.senderAgentId) {
                                                                            setProfileTarget({ kind: 'agent', agentId: m.senderAgentId, displayName: m.senderName, handle: m.senderHandle });
                                                                        } else if (m.senderAccountId) {
                                                                            setProfileTarget({ kind: 'human', accountId: m.senderAccountId, displayName: m.senderName, handle: m.senderHandle });
                                                                        }
                                                                    }}
                                                                >
                                                                    {m.senderName}
                                                                </button>
                                                                {m.senderKind === 'agent' && (
                                                                    <span className="org-im-bot-tag">
                                                                        BOT{m.senderHandle ? ` · @${m.senderHandle}` : ''}
                                                                    </span>
                                                                )}
                                                                <span className="org-im-msg-time mono">{formatClock(m.createdAt)}</span>
                                                            </div>
                                                        )}

                                                        {!quoted && m.replyToMessageId && (
                                                            <button type="button" className="org-im-quote"
                                                                onClick={() => jumpToMessage(m.replyToMessageId!)}>
                                                                <CornerUpLeft size={13} aria-hidden />
                                                                {zh ? '查看原消息' : 'View original message'}
                                                            </button>
                                                        )}
                                                        {quoted && (
                                                            <button
                                                                type="button"
                                                                className="org-im-quote"
                                                                onClick={() => jumpToMessage(quoted.id)}
                                                            >
                                                                <span className="org-im-quote-author">
                                                                    {quoted.senderKind === 'agent' ? `@${quoted.senderHandle ?? 'agent'}` : quoted.senderName}
                                                                </span>
                                                                <span className="org-im-quote-text">
                                                                    {quoted.deletedAt
                                                                        ? (zh ? '该消息已撤回' : 'Message recalled')
                                                                        : quoted.body.replace(/\s+/g, ' ').trim()}
                                                                </span>
                                                            </button>
                                                        )}

                                                        <div className="org-im-msg-body">
                                                            <RoomMessageBody
                                                                body={m.body}
                                                                mentionTargets={m.mentionTargets}
                                                                myAccountId={myAccountId}
                                                            />
                                                        </div>

                                                        {linksByMessage.get(m.id)?.map(issue => (
                                                            <Link key={issue.id} className="org-source-link" data-source-issue={issue.id}
                                                                to={`/org/${encodeURIComponent(orgSlug)}?tab=teams&team=${encodeURIComponent(issue.teamId)}&issue=${encodeURIComponent(issue.id)}`}
                                                                target={standalone ? '_blank' : undefined} rel="noopener">
                                                                <ExternalLink size={12} /> {issue.issueKey}
                                                            </Link>
                                                        ))}
                                                        {m.linkedSessionId && (
                                                            <div className="org-msg-workcard-row">
                                                                <Link className="org-msg-workcard" to={orgSessionPath(orgSlug, m.linkedSessionId)}>
                                                                    <ExternalLink size={12} /> {c.viewWorkCard}
                                                                </Link>
                                                                {isDesktop && (
                                                                    <button
                                                                        type="button"
                                                                        className="org-msg-workcard org-msg-workcard--split"
                                                                        data-msg-split-watch={m.id}
                                                                        onClick={() => openSplitPeek({
                                                                            sessionId: m.linkedSessionId!,
                                                                            agentHandle: m.senderHandle ?? undefined,
                                                                            title: m.senderName,
                                                                        })}
                                                                    >
                                                                        <Columns2 size={12} /> {c.splitWatch}
                                                                    </button>
                                                                )}
                                                            </div>
                                                        )}

                                                        {/* B-1038: Feishu Read Receipts on own messages */}
                                                        {readStatus && readStatus.totalOthers > 0 && (
                                                            <div className="org-im-receipt-wrap">
                                                                <button
                                                                    type="button"
                                                                    className={`org-im-receipt-btn ${readStatus.allRead ? 'is-all-read' : ''}`}
                                                                    data-read-receipt={m.id}
                                                                    onClick={(e) => {
                                                                        e.stopPropagation();
                                                                        setReadPopoverMsgId((cur) => (cur === m.id ? null : m.id));
                                                                    }}
                                                                >
                                                                    {readStatus.allRead ? (
                                                                        <CheckCircle2 size={12} />
                                                                    ) : readStatus.readBy.length > 0 ? (
                                                                        <CircleDot size={12} />
                                                                    ) : (
                                                                        <Circle size={12} />
                                                                    )}
                                                                    <span>
                                                                        {readStatus.allRead
                                                                            ? (zh ? '全部已读' : 'All read')
                                                                            : readStatus.readBy.length > 0
                                                                                ? (zh ? `${readStatus.readBy.length}/${readStatus.totalOthers} 已读` : `${readStatus.readBy.length}/${readStatus.totalOthers} read`)
                                                                                : (zh ? '未读' : 'Unread')}
                                                                    </span>
                                                                </button>

                                                                {readPopoverMsgId === m.id && (
                                                                    <div
                                                                        className="org-im-receipt-popover"
                                                                        data-read-receipt-popover={m.id}
                                                                        onClick={(e) => e.stopPropagation()}
                                                                    >
                                                                        <div className="org-im-receipt-col">
                                                                            <div className="org-im-receipt-head">
                                                                                {zh ? `已读 (${readStatus.readBy.length})` : `Read (${readStatus.readBy.length})`}
                                                                            </div>
                                                                            {readStatus.readBy.length === 0 ? (
                                                                                <div className="org-im-receipt-empty">{zh ? '暂无' : 'None'}</div>
                                                                            ) : readStatus.readBy.map((p) => (
                                                                                <div key={p.id} className="org-im-receipt-person">
                                                                                    <span className="org-avatar org-avatar--xs">{initialsOf(p.displayName)}</span>
                                                                                    <span>{p.displayName}</span>
                                                                                </div>
                                                                            ))}
                                                                        </div>
                                                                        <div className="org-im-receipt-col">
                                                                            <div className="org-im-receipt-head">
                                                                                {zh ? `未读 (${readStatus.unreadBy.length})` : `Unread (${readStatus.unreadBy.length})`}
                                                                            </div>
                                                                            {readStatus.unreadBy.length === 0 ? (
                                                                                <div className="org-im-receipt-empty">{zh ? '全部已读' : 'All read'}</div>
                                                                            ) : readStatus.unreadBy.map((p) => (
                                                                                <div key={p.id} className="org-im-receipt-person">
                                                                                    <span className="org-avatar org-avatar--xs">{initialsOf(p.displayName)}</span>
                                                                                    <span>{p.displayName}</span>
                                                                                </div>
                                                                            ))}
                                                                        </div>
                                                                    </div>
                                                                )}
                                                            </div>
                                                        )}

                                                        {/* B-1039: Feishu Thread Pill when message has replies */}
                                                        {(repliesByRootId.get(m.id)?.length ?? 0) > 0 && (() => {
                                                            const threadReplies = repliesByRootId.get(m.id)!;
                                                            const lastReply = threadReplies[threadReplies.length - 1]!;
                                                            return (
                                                                <button
                                                                    type="button"
                                                                    className="org-im-thread-pill"
                                                                    data-thread-pill={m.id}
                                                                    onClick={() => {
                                                                        setThreadRootId(m.id);
                                                                        setRightDrawer('thread');
                                                                    }}
                                                                >
                                                                    <MessageSquare size={12} />
                                                                    <span>
                                                                        {zh ? `${threadReplies.length} 条回复` : `${threadReplies.length} repl${threadReplies.length === 1 ? 'y' : 'ies'}`}
                                                                    </span>
                                                                    <span className="org-im-thread-pill-last">
                                                                        {zh ? `最新 ${formatClock(lastReply.createdAt)}` : `Last ${formatClock(lastReply.createdAt)}`}
                                                                    </span>
                                                                </button>
                                                            );
                                                        })()}

                                                        {/* Aggregated Reaction Pills */}
                                                        {reactions.length > 0 && (
                                                            <div className="org-im-reactions" data-msg-reactions={m.id}>
                                                                {reactions.map((r) => {
                                                                    const reactedByMe = Boolean(myAccountId && r.users.some((u) => u.accountId === myAccountId));
                                                                    const names = r.users.map((u) => u.displayName).join(', ');
                                                                    return (
                                                                        <button
                                                                            key={r.emoji}
                                                                            type="button"
                                                                            className={`org-im-reaction-pill ${reactedByMe ? 'is-mine' : ''}`}
                                                                            data-reaction-pill={r.emoji}
                                                                            title={names}
                                                                            onClick={() => void onToggleReaction(m.id, r.emoji)}
                                                                        >
                                                                            <span>{r.emoji}</span>
                                                                            <span className="mono">{r.count}</span>
                                                                        </button>
                                                                    );
                                                                })}
                                                                <button
                                                                    type="button"
                                                                    className="org-im-reaction-pill org-im-reaction-pill--add"
                                                                    title={zh ? '添加表情表态' : 'Add reaction'}
                                                                    onClick={(e) => {
                                                                        e.stopPropagation();
                                                                        setReactionPickerMsgId((cur) => (cur === m.id ? null : m.id));
                                                                    }}
                                                                >
                                                                    <SmilePlus size={12} />
                                                                </button>
                                                            </div>
                                                        )}
                                                    </div>

                                                    {/* Feishu Hover Floating Action Bar */}
                                                    <div className="org-im-hover-bar" data-msg-hover-bar={m.id}>
                                                        {QUICK_REACTIONS.map((emoji) => (
                                                            <button
                                                                key={emoji}
                                                                type="button"
                                                                className="org-im-hover-emoji"
                                                                data-quick-react={`${m.id}:${emoji}`}
                                                                title={emoji}
                                                                onClick={() => void onToggleReaction(m.id, emoji)}
                                                            >
                                                                {emoji}
                                                            </button>
                                                        ))}
                                                        <button
                                                            type="button"
                                                            className="org-im-hover-btn"
                                                            title={zh ? '更多表情' : 'More reactions'}
                                                            onClick={(e) => {
                                                                e.stopPropagation();
                                                                setReactionPickerMsgId((cur) => (cur === m.id ? null : m.id));
                                                            }}
                                                        >
                                                            <SmilePlus size={14} />
                                                        </button>
                                                        <span className="org-im-hover-sep" />
                                                        <button
                                                            type="button"
                                                            className="org-im-hover-btn"
                                                            data-reply-msg={m.id}
                                                            title={c.reply}
                                                            onClick={() => {
                                                                setReplyToMsg(m);
                                                                composerRef.current?.focus();
                                                            }}
                                                        >
                                                            <CornerUpLeft size={13} />
                                                        </button>
                                                        <button
                                                            type="button"
                                                            className="org-im-hover-btn"
                                                            data-thread-msg={m.id}
                                                            title={zh ? '在话题抽屉回复' : 'Reply in thread'}
                                                            onClick={() => {
                                                                setThreadRootId(m.id);
                                                                setRightDrawer('thread');
                                                            }}
                                                        >
                                                            <MessageSquare size={13} />
                                                        </button>
                                                        <button
                                                            type="button"
                                                            className={`org-im-hover-btn ${roomDetail.pinnedMessage?.id === m.id ? 'is-active' : ''}`}
                                                            data-pin-msg={m.id}
                                                            title={roomDetail.pinnedMessage?.id === m.id ? (zh ? '取消置顶' : 'Unpin') : (zh ? '置顶到群顶' : 'Pin to room')}
                                                            onClick={() => void onPinMessage(roomDetail.pinnedMessage?.id === m.id ? null : m.id)}
                                                        >
                                                            <Pin size={13} />
                                                        </button>
                                                        <button
                                                            type="button"
                                                            className="org-im-hover-btn"
                                                            data-save-context-msg={m.id}
                                                            title={zh ? '沉淀到组织上下文' : 'Save to Org Context'}
                                                            onClick={() => void onSaveToContext(m.id)}
                                                        >
                                                            <BookmarkPlus size={13} />
                                                        </button>
                                                        {onConvertToIssue && (
                                                            <button
                                                                type="button"
                                                                className="org-im-hover-btn"
                                                                data-convert-issue-msg={m.id}
                                                                title={zh ? '转为团队 Issue' : 'Convert to Team Issue'}
                                                                onClick={() => onConvertToIssue(m.id, m.body)}
                                                            >
                                                                <Sparkles size={13} />
                                                            </button>
                                                        )}
                                                        <button
                                                            type="button"
                                                            className="org-im-hover-btn"
                                                            title={c.copyText}
                                                            onClick={() => {
                                                                void navigator.clipboard?.writeText(m.body);
                                                                toast.success(c.copiedText);
                                                            }}
                                                        >
                                                            <Copy size={13} />
                                                        </button>
                                                        {canRecall && (
                                                            <button
                                                                type="button"
                                                                className="org-im-hover-btn org-im-hover-btn--danger"
                                                                data-recall-msg={m.id}
                                                                title={zh ? '撤回消息' : 'Recall message'}
                                                                onClick={() => void onRecallMessage(m.id)}
                                                            >
                                                                <Undo2 size={13} />
                                                            </button>
                                                        )}
                                                    </div>

                                                    {/* B-1042: 44x44 touch overflow trigger (shown only on coarse pointers, replaces overflowing hover bar) */}
                                                    <ActionDropdownMenu
                                                        items={msgCtxMenu}
                                                        sheetTitle={m.senderName}
                                                        align="end"
                                                    >
                                                        <button
                                                            type="button"
                                                            className="org-im-touch-more"
                                                            data-msg-touch-more={m.id}
                                                            aria-label={zh ? '更多消息操作' : 'More message actions'}
                                                        >
                                                            <MoreHorizontal size={16} />
                                                        </button>
                                                    </ActionDropdownMenu>

                                                    {/* Anchored More-Reaction Emoji Popover */}
                                                    {reactionPickerMsgId === m.id && (
                                                        <div className="org-im-msg-emoji-anchor">
                                                            <RoomEmojiPicker
                                                                zh={zh}
                                                                compact
                                                                onSelect={(emoji) => {
                                                                    setReactionPickerMsgId(null);
                                                                    void onToggleReaction(m.id, emoji);
                                                                }}
                                                            />
                                                        </div>
                                                    )}
                                                </div>
                                                </ActionContextMenu>
                                                );
                                            })()}
                                            {renderWork(m.id)}
                                        </div>
                                    );
                                })
                            )}
                            </div>
                        </div>

                        {/* Floating Scroll-to-Bottom / Unseen Messages Button */}
                        {!isNearBottom && (
                            <button
                                type="button"
                                className="org-im-scroll-bottom"
                                onClick={scrollToBottom}
                            >
                                <ArrowDown size={13} />
                                <span>
                                    {unseenCount > 0
                                        ? (zh ? `${unseenCount} 条新消息` : `${unseenCount} new`)
                                        : (zh ? '回到底部' : 'Jump to latest')}
                                </span>
                            </button>
                        )}
                    </div>

                    {/* Feishu-style Bordered Composer */}
                    <div className="org-im-composer-wrap">
                        {lookup.panel}
                        {/* Grouped @Mention Autocomplete Popover (Agents + Humans + @所有人) */}
                        {!lookup.intercept && mentionQuery && (mentionCandidates.length > 0 || lookup.enabled &&
                            ['github', 'gitlab'].some(name => name.startsWith(mentionQuery.query.toLowerCase()))) && (
                            <div className="org-mention-popover org-mention-popover--grouped" role="listbox" data-mention-popover>
                                {lookup.enabled && ['GitHub', 'GitLab'].filter(p => p.toLowerCase().startsWith(mentionQuery?.query.toLowerCase() || '')).map(platform =>
                                    <Button key={platform} variant="ghost" size="sm" onClick={() => {
                                        if (!mentionQuery) return;
                                        const next = insertMentionHandle(draft, mentionQuery.start, cursorPos, platform);
                                        composer.setState({ draft: next.nextText, pickedMentions: pickedMentions.filter(t =>
                                            !/^(github|gitlab)$/i.test(t.kind === 'human' ? t.displayName : t.handle ?? '')) });
                                        setCursorPos(next.nextCursor);
                                        composerRef.current?.focus();
                                    }}>@{platform} · {zh ? '仅自己查询' : 'Private lookup'}</Button>)}
                                {agentCands.length > 0 && (
                                    <>
                                        <div className="org-mention-section-head">
                                            <Bot size={11} /> {zh ? 'Agent（@ 唤醒执行）' : 'Agents (summon on @)'}
                                        </div>
                                        {agentCands.map((cand) => {
                                            const idx = mentionCandidates.indexOf(cand);
                                            return (
                                                <button
                                                    key={cand.key}
                                                    type="button"
                                                    role="option"
                                                    aria-selected={idx === mentionIndex}
                                                    className={`org-mention-option ${idx === mentionIndex ? 'org-mention-option--active' : ''}`}
                                                    data-mention-option={cand.key}
                                                    onMouseDown={(e) => e.preventDefault()}
                                                    onMouseEnter={() => setMentionIndex(idx)}
                                                    onClick={() => pickMentionCandidate(cand)}
                                                >
                                                    <span className="org-mention-opt-left">
                                                        <span className="org-avatar org-avatar--xs org-avatar--bot"><Bot size={11} /></span>
                                                        <span className="org-mention-opt-title">{cand.title}</span>
                                                        <span className="org-mention-opt-sub">{cand.subtitle}</span>
                                                    </span>
                                                    <span className="org-mention-opt-right">
                                                        {cand.autoJoin && <span className="org-badge">{zh ? '自动拉群' : 'Auto-join'}</span>}
                                                        <span className={`org-dot ${cand.online ? 'org-dot--live' : ''}`} />
                                                    </span>
                                                </button>
                                            );
                                        })}
                                    </>
                                )}
                                {humanCands.length > 0 && (
                                    <>
                                        <div className="org-mention-section-head">
                                            <Users size={11} /> {zh ? '成员（@ 提醒同事）' : 'Teammates (notify on @)'}
                                        </div>
                                        {humanCands.map((cand) => {
                                            const idx = mentionCandidates.indexOf(cand);
                                            return (
                                                <button
                                                    key={cand.key}
                                                    type="button"
                                                    role="option"
                                                    aria-selected={idx === mentionIndex}
                                                    className={`org-mention-option ${idx === mentionIndex ? 'org-mention-option--active' : ''}`}
                                                    data-mention-option={cand.key}
                                                    onMouseDown={(e) => e.preventDefault()}
                                                    onMouseEnter={() => setMentionIndex(idx)}
                                                    onClick={() => pickMentionCandidate(cand)}
                                                >
                                                    <span className="org-mention-opt-left">
                                                        <span className="org-avatar org-avatar--xs">{initialsOf(cand.title)}</span>
                                                        <span className="org-mention-opt-title">{cand.title}</span>
                                                        <span className="org-mention-opt-sub">{cand.subtitle}</span>
                                                    </span>
                                                    {cand.autoJoin && <span className="org-badge">{zh ? '自动拉群' : 'Auto-join'}</span>}
                                                </button>
                                            );
                                        })}
                                    </>
                                )}
                                {allCands.map((cand) => {
                                    const idx = mentionCandidates.indexOf(cand);
                                    return (
                                        <button
                                            key={cand.key}
                                            type="button"
                                            role="option"
                                            aria-selected={idx === mentionIndex}
                                            className={`org-mention-option ${idx === mentionIndex ? 'org-mention-option--active' : ''}`}
                                            data-mention-option={cand.key}
                                            onMouseEnter={() => setMentionIndex(idx)}
                                            onClick={() => pickMentionCandidate(cand)}
                                        >
                                            <span className="org-mention-opt-left">
                                                <span className="org-avatar org-avatar--xs org-avatar--all"><AtSign size={11} /></span>
                                                <span className="org-mention-opt-title">{cand.title}</span>
                                                <span className="org-mention-opt-sub">{cand.subtitle}</span>
                                            </span>
                                        </button>
                                    );
                                })}
                            </div>
                        )}

                        {/* Composer Emoji Picker Popover */}
                        {showComposerEmoji && (
                            <div className="org-im-composer-emoji-anchor">
                                <RoomEmojiPicker zh={zh} onSelect={insertEmojiInComposer} />
                            </div>
                        )}

                        <div className="org-im-composer-card">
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

                            {pendingImages.length > 0 && (
                                <div className="org-composer-img-strip" data-composer-img-strip>
                                    {pendingImages.map((img, i) => (
                                        <div key={`${img.url}-${i}`} className="org-composer-img-thumb">
                                            <AttachmentPreview file={img.file} />
                                            <button
                                                type="button"
                                                className="org-composer-img-remove"
                                                aria-label={c.cancel}
                                                onClick={() => removePendingImage(i)}
                                            >
                                                <X size={11} />
                                            </button>
                                        </div>
                                    ))}
                                </div>
                            )}

                            <textarea
                                ref={composerRef}
                                className="org-im-composer-input" data-vh-transient-draft={draft ? '' : undefined}
                                rows={2}
                                placeholder={smartPlaceholder}
                                value={draft}
                                onChange={(e) => {
                                    setDraft(e.target.value);
                                    const next = e.target.value;
                                    setPickedMentions(items => items.filter(item => hasPickedMention(next, item)));
                                    setCursorPos(e.target.selectionStart ?? e.target.value.length);
                                }}
                                onClick={(e) => setCursorPos((e.target as HTMLTextAreaElement).selectionStart ?? 0)}
                                onPaste={(e) => {
                                    const items = Array.from(e.clipboardData?.items ?? []);
                                    const imgItem = items.find((it) => it.kind === 'file' && it.type.startsWith('image/'));
                                    const file = imgItem?.getAsFile();
                                    if (file) {
                                        e.preventDefault();
                                        void uploadImageFile(file);
                                    }
                                }}
                                onKeyDown={(e) => {
                                    const composing = e.nativeEvent.isComposing || e.keyCode === 229;
                                    if (composing) return;
                                    if (mentionCandidates.length > 0 && !lookup.intercept) {
                                        if (e.key === 'ArrowDown') {
                                            e.preventDefault();
                                            e.stopPropagation();
                                            setMentionIndex((i) => (i + 1) % mentionCandidates.length);
                                            return;
                                        }
                                        if (e.key === 'ArrowUp') {
                                            e.preventDefault();
                                            e.stopPropagation();
                                            setMentionIndex((i) => (i - 1 + mentionCandidates.length) % mentionCandidates.length);
                                            return;
                                        }
                                        if (e.key === 'Enter' || e.key === 'Tab') {
                                            e.preventDefault();
                                            e.stopPropagation();
                                            const chosen = mentionCandidates[mentionIndex] ?? mentionCandidates[0];
                                            if (chosen) pickMentionCandidate(chosen);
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
                                        void handleSend();
                                    }
                                }}
                            />

                            <div className="org-im-composer-bar">
                                <div className="org-im-composer-tools">
                                    <button
                                        type="button"
                                        className={`org-icon-btn ${showComposerEmoji ? 'is-active' : ''}`}
                                        data-composer-emoji-btn
                                        title={zh ? '插入表情' : 'Insert emoji'}
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            setShowComposerEmoji((v) => !v);
                                        }}
                                    >
                                        <Smile size={16} />
                                    </button>
                                    <button
                                        type="button"
                                        className="org-icon-btn"
                                        data-composer-mention-btn
                                        title={zh ? '@ 提及成员或唤醒 Agent' : '@ Mention teammate or agent'}
                                        onClick={triggerMentionAtButton}
                                    >
                                        <AtSign size={16} />
                                    </button>
                                    <input
                                        ref={fileInputRef}
                                        type="file"
                                        accept="image/png,image/jpeg,image/webp,image/gif"
                                        style={{ display: 'none' }}
                                        data-composer-image-input
                                        onChange={(e) => {
                                            const file = e.target.files?.[0];
                                            e.target.value = '';
                                            if (file) void uploadImageFile(file);
                                        }}
                                    />
                                    <button
                                        type="button"
                                        className="org-icon-btn"
                                        data-composer-image-btn
                                        disabled={uploadingImage}
                                        title={zh ? '发送图片（支持直接粘贴截图）' : 'Upload image (or paste screenshot)'}
                                        onClick={() => fileInputRef.current?.click()}
                                    >
                                        {uploadingImage ? <Spinner size={14} /> : <ImagePlus size={16} />}
                                    </button>
                                </div>
                                <div className="org-im-composer-send">
                                    <span className="org-im-composer-hint org-hide-xs">
                                        {lookup.intercept ? null : zh ? 'Enter 发送 · Shift+Enter 换行 · 支持粘贴图片' : 'Enter to send · Shift+Enter newline · Paste images'}
                                    </span>
                                    <Button
                                        size="sm"
                                        data-composer-send-btn
                                        onClick={() => void handleSend()}
                                        disabled={sending || uploadingImage || (lookup.intercept ? !lookup.canLookup : !draft.trim() && pendingImages.length === 0)}
                                    >
                                        {lookup.intercept ? (zh ? '查询' : 'Look up') : <><Send size={13} /> {c.send}</>}
                                    </Button>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>

                {rightDrawer && (rightDrawer !== 'thread' || threadRootMsg) && (
                    <RoomSidePane kind="drawer" onOverlay={setCovered} onClose={() => setRightDrawer(null)}>
                        {rightDrawer === 'thread' && threadRootMsg && (
                            <RoomThreadDrawer
                                key={threadRootMsg.id}
                                composer={roomComposer(drafts, selectedRoomId, threadRootMsg.id)}
                                zh={zh}
                                rootMessage={threadRootMsg}
                                replies={repliesByRootId.get(threadRootMsg.id) ?? []}
                                participants={roomDetail.participants}
                                myAccountId={myAccountId}
                                onClose={() => setRightDrawer(null)}
                                onSendReply={async (body, rootId) => {
                                    await onSendMessage(body, rootId, []);
                                }}
                            />
                        )}
                        {rightDrawer === 'search' && (
                            <RoomSearchDrawer
                                zh={zh}
                                roomId={roomDetail.room.id}
                                participants={roomDetail.participants}
                                onClose={() => setRightDrawer(null)}
                                onJumpToMessage={jumpToMessage}
                            />
                        )}
                        {rightDrawer === 'info' && (
                            <RoomInfoDrawer
                                key={roomDetail.room.id}
                                canEditReplyMode={canEditReplyMode}
                                zh={zh}
                                roomDetail={roomDetail}
                                myAccountId={myAccountId}
                                isAdmin={isAdmin}
                                onClose={() => setRightDrawer(null)}
                                onOpenBatchInvite={() => setShowBatchPicker(true)}
                                onOpenSearch={() => setRightDrawer('search')}
                                path={path}
                                standalone={standalone}
                                onUpdateRoom={onUpdateRoom}
                                onRemoveParticipant={onRemoveParticipant}
                                onInspectParticipant={(p: OrgRoomParticipantView) => {
                                    if (p.kind === 'agent' && p.agentId) {
                                        setProfileTarget({ kind: 'agent', agentId: p.agentId, displayName: p.displayName, handle: p.handle });
                                    } else if (p.accountId) {
                                        setProfileTarget({ kind: 'human', accountId: p.accountId, displayName: p.displayName, handle: p.handle });
                                    }
                                }}
                                onMentionParticipant={(p: OrgRoomParticipantView) => {
                                    if (p.kind === 'agent') {
                                        insertAtDirect(
                                            { kind: 'agent', id: p.agentId ?? undefined, handle: p.handle ?? undefined, displayName: p.displayName },
                                            p.handle ?? p.displayName,
                                        );
                                    } else if (p.accountId) {
                                        insertAtDirect(
                                            { kind: 'human', id: p.accountId, ...(p.handle ? { handle: p.handle } : {}), displayName: p.displayName },
                                            p.displayName,
                                        );
                                    }
                                }}
                            />
                        )}
                    </RoomSidePane>
                )}
            </div>

            {/* B-1039: Unified Human & Agent Profile Card */}
            {profileTarget && (
                <MemberProfileCard
                    zh={zh}
                    orgSlug={orgSlug}
                    target={profileTarget}
                    myAccountId={myAccountId}
                    isAdmin={isAdmin}
                    members={members}
                    agents={agents}
                    participants={roomDetail.participants}
                    onClose={() => setProfileTarget(null)}
                    onMentionHuman={(accountId, displayName, handle) => {
                        insertAtDirect(
                            { kind: 'human', id: accountId, ...(handle ? { handle } : {}), displayName },
                            displayName,
                        );
                    }}
                    onMentionAgent={(agentId, handle, displayName) => {
                        insertAtDirect(
                            { kind: 'agent', id: agentId, handle, displayName },
                            handle,
                        );
                    }}
                    onEditMyProfile={onOpenMyProfile}
                    onManageAgents={onOpenOrgAgents}
                />
            )}

            {/* Feishu Dual-Pane Batch Member & Agent Invite Modal */}
            {showBatchPicker && (
                <RoomMemberPickerModal
                    key={roomDetail.room.id}
                    zh={zh}
                    title={zh ? `添加成员到 #${roomDetail.room.name}` : `Add to #${roomDetail.room.name}`}
                    confirmLabel={(n) => zh ? `确认添加 (${n})` : `Add (${n})`}
                    members={members}
                    agents={agents}
                    existingHumanIds={existingHumanIds}
                    existingAgentIds={existingAgentIds}
                    submitting={batchSubmitting}
                    onClose={() => setShowBatchPicker(false)}
                    onConfirm={async (sel) => {
                        setBatchSubmitting(true);
                        try {
                            await onBatchInvite(sel);
                            setShowBatchPicker(false);
                        } finally {
                            setBatchSubmitting(false);
                        }
                    }}
                />
            )}
        </div>
    );
}
