import { useCodeLookup } from '@/screens/codeLookup/CodeLookup';
import { useStore } from 'zustand';
import { acknowledge, type Composer } from './roomDrafts';
import { Bot, MessageSquare, Send, X } from 'lucide-react';
import type { OrgRoomMessageView, OrgRoomParticipantView } from '@slopus/happy-wire';
import { Button } from '@/ui';
import { UserAvatar } from '@/ui/UserAvatar';
import { RoomMessageBody } from './RoomMessageBody';

interface RoomThreadDrawerProps {
    zh: boolean;
    rootMessage: OrgRoomMessageView;
    composer: Composer;
    replies: readonly OrgRoomMessageView[];
    participants: readonly OrgRoomParticipantView[];
    myAccountId: string | null;
    onClose: () => void;
    onSendReply: (body: string, replyToMessageId: string) => Promise<void>;
}

function formatClock(ts: number): string {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
}

/**
 * B-1039: Feishu-style right-side Thread Drawer for focused sub-discussions without flooding the main stream.
 */
export function RoomThreadDrawer({
    zh,
    rootMessage,
    composer,
    replies,
    participants,
    myAccountId,
    onClose,
    onSendReply,
}: RoomThreadDrawerProps) {
    const { draft, sending } = useStore(composer);
    const lookup = useCodeLookup(draft, zh, myAccountId, rootMessage.id, () => composer.setState({ draft: '' }));

    const metaByAccountId = new Map(
        participants
            .filter((p) => p.kind === 'human' && p.accountId)
            .map((p) => [p.accountId!, p.profileMeta ?? null]),
    );

    const handleSend = async () => {
        if (lookup.intercept) return lookup.lookup();
        const sent = composer.getState();
        const text = sent.draft.trim();
        if (!text || sent.sending) return;
        composer.setState({ sending: true });
        try {
            await onSendReply(text, rootMessage.id);
            acknowledge(composer, sent);
        } catch {
            // The room reports the error. Keep this thread's reply for retry.
        } finally {
            composer.setState({ sending: false });
        }
    };

    const renderEntry = (m: OrgRoomMessageView, isRoot: boolean) => {
        const meta = m.senderAccountId ? metaByAccountId.get(m.senderAccountId) ?? null : null;
        return (
            <div key={m.id} className={`org-thread-item ${isRoot ? 'is-root' : ''}`} data-thread-msg-id={m.id}>
                {m.senderKind === 'agent' ? (
                    <span className="org-avatar org-avatar--sm org-avatar--bot"><Bot size={13} /></span>
                ) : (
                    <UserAvatar
                        name={m.senderName}
                        avatarUrl={meta?.avatarUrl}
                        color={meta?.avatarColor}
                        size="sm"
                    />
                )}
                <div className="org-thread-item-body">
                    <div className="org-thread-item-head">
                        <strong>{m.senderName}</strong>
                        {m.senderKind === 'agent' && <span className="org-im-bot-tag">BOT</span>}
                        <span className="org-im-msg-time mono">{formatClock(m.createdAt)}</span>
                    </div>
                    <div className="org-im-msg-body">
                        <RoomMessageBody body={m.body} mentionTargets={m.mentionTargets} myAccountId={myAccountId} />
                    </div>
                </div>
            </div>
        );
    };

    return (
        <aside className="org-room-drawer org-thread-drawer" data-room-thread-drawer aria-label={zh ? '话题回复' : 'Thread'}>
            <div className="org-room-drawer-head">
                <span className="org-room-drawer-title">
                    <MessageSquare size={14} /> {zh ? `话题 (${replies.length} 条回复)` : `Thread (${replies.length})`}
                </span>
                <button type="button" className="org-icon-btn" aria-label={zh ? '关闭' : 'Close'} onClick={onClose}>
                    <X size={15} />
                </button>
            </div>

            <div className="org-room-drawer-scroll org-thread-scroll">
                {renderEntry(rootMessage, true)}
                <div className="org-thread-divider">
                    <span>{zh ? `${replies.length} 条回复` : `${replies.length} repl${replies.length === 1 ? 'y' : 'ies'}`}</span>
                </div>
                {replies.length === 0 ? (
                    <div className="org-search-state">{zh ? '在下方回复，开启这个话题串' : 'Reply below to start this thread'}</div>
                ) : (
                    <div className="org-thread-replies">
                        {replies.map((r) => renderEntry(r, false))}
                    </div>
                )}
            </div>

            <div className="org-thread-composer">
                {lookup.panel}
                <textarea
                    rows={2}
                    className="org-thread-input" data-vh-transient-draft={draft ? '' : undefined}
                    data-thread-composer-input
                    value={draft}
                    placeholder={zh ? '回复此话题（Enter 发送）…' : 'Reply in thread (Enter to send)…'}
                    onChange={(e) => composer.setState({ draft: e.target.value })}
                    onKeyDown={(e) => {
                        const composing = e.nativeEvent.isComposing || e.keyCode === 229;
                        if (composing) return;
                        if (e.key === 'Enter' && !e.shiftKey) {
                            e.preventDefault();
                            void handleSend();
                        }
                    }}
                />
                <div className="org-thread-composer-actions">
                    <Button size="sm" data-thread-send-btn disabled={sending || (lookup.intercept ? !lookup.canLookup : !draft.trim())} onClick={() => void handleSend()}>
                        {lookup.intercept ? (zh ? '查询' : 'Look up') : <><Send size={12} /> {zh ? '回复' : 'Reply'}</>}
                    </Button>
                </div>
            </div>
        </aside>
    );
}
