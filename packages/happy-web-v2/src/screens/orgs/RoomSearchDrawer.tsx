import { Fragment, useEffect, useMemo, useState } from 'react';
import { Bot, Search, X } from 'lucide-react';
import type { OrgRoomMessageView, OrgRoomParticipantView } from '@slopus/happy-wire';
import { apiOrgs } from '@/sync/apiOrgs';
import { Spinner } from '@/ui';

interface RoomSearchDrawerProps {
    zh: boolean;
    roomId: string;
    participants: readonly OrgRoomParticipantView[];
    onClose: () => void;
    onJumpToMessage: (messageId: string) => void;
}

function formatResultTime(ts: number): string {
    const d = new Date(ts);
    const now = new Date();
    const sameDay =
        d.getFullYear() === now.getFullYear() &&
        d.getMonth() === now.getMonth() &&
        d.getDate() === now.getDate();
    if (sameDay) {
        return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
    }
    return `${d.getMonth() + 1}/${d.getDate()} ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })}`;
}

function highlightMatch(text: string, query: string) {
    const q = query.trim();
    if (!q) return text;
    const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const parts = text.split(new RegExp(`(${escaped})`, 'gi'));
    return parts.map((part, i) =>
        part.toLowerCase() === q.toLowerCase()
            ? <mark key={i} className="org-search-hl">{part}</mark>
            : <Fragment key={i}>{part}</Fragment>,
    );
}

/**
 * B-1038: Feishu-style right-side docked in-room message search drawer.
 * Calls GET /v1/orgs/rooms/:id/messages/search with keyword & optional sender filter.
 */
export function RoomSearchDrawer({
    zh,
    roomId,
    participants,
    onClose,
    onJumpToMessage,
}: RoomSearchDrawerProps) {
    const [query, setQuery] = useState('');
    const [senderAccountId, setSenderAccountId] = useState<string>('');
    const [loading, setLoading] = useState(false);
    const [results, setResults] = useState<OrgRoomMessageView[]>([]);
    const [searched, setSearched] = useState(false);

    const humans = useMemo(
        () => participants.filter((p) => p.kind === 'human' && p.accountId),
        [participants],
    );

    useEffect(() => {
        const trimmed = query.trim();
        if (!trimmed && !senderAccountId) {
            setResults([]);
            setSearched(false);
            setLoading(false);
            return;
        }
        let cancelled = false;
        const timer = window.setTimeout(() => {
            setLoading(true);
            apiOrgs.searchRoomMessages(roomId, trimmed, senderAccountId || undefined, 40)
                .then((res) => {
                    if (cancelled) return;
                    setResults(res.messages ?? []);
                    setSearched(true);
                })
                .catch(() => {
                    if (!cancelled) {
                        setResults([]);
                        setSearched(true);
                    }
                })
                .finally(() => {
                    if (!cancelled) setLoading(false);
                });
        }, 200);
        return () => {
            cancelled = true;
            window.clearTimeout(timer);
        };
    }, [roomId, query, senderAccountId]);

    return (
        <aside className="org-room-drawer" data-room-search-drawer aria-label={zh ? '搜索聊天记录' : 'Search messages'}>
            <div className="org-room-drawer-head">
                <span className="org-room-drawer-title">{zh ? '搜索聊天记录' : 'Search messages'}</span>
                <button type="button" className="org-icon-btn" aria-label={zh ? '关闭' : 'Close'} onClick={onClose}>
                    <X size={15} />
                </button>
            </div>

            <div className="org-room-drawer-scroll">
                <div className="org-picker-search">
                    <Search size={14} className="org-picker-search-icon" />
                    <input
                        type="text"
                        autoFocus
                        className="org-picker-search-input"
                        data-room-search-input
                        value={query}
                        placeholder={zh ? '输入关键词搜索本群消息...' : 'Search messages in this room...'}
                        onChange={(e) => setQuery(e.target.value)}
                    />
                    {query && (
                        <button type="button" className="org-chip-remove" onClick={() => setQuery('')}>
                            <X size={12} />
                        </button>
                    )}
                </div>

                {humans.length > 0 && (
                    <div className="org-search-sender-chips">
                        <button
                            type="button"
                            className={`org-search-chip ${senderAccountId === '' ? 'is-on' : ''}`}
                            onClick={() => setSenderAccountId('')}
                        >
                            {zh ? '全部成员' : 'All'}
                        </button>
                        {humans.slice(0, 6).map((p) => (
                            <button
                                key={p.accountId!}
                                type="button"
                                className={`org-search-chip ${senderAccountId === p.accountId ? 'is-on' : ''}`}
                                onClick={() => setSenderAccountId((cur) => cur === p.accountId ? '' : p.accountId!)}
                            >
                                {p.displayName}
                            </button>
                        ))}
                    </div>
                )}

                {loading ? (
                    <div className="org-search-state"><Spinner size={16} /></div>
                ) : !searched ? (
                    <div className="org-search-state">
                        {zh ? '输入关键词或点击成员快速筛选聊天记录' : 'Type a keyword or pick a member to filter messages'}
                    </div>
                ) : results.length === 0 ? (
                    <div className="org-search-state" data-room-search-empty>
                        {zh ? '未找到匹配的消息' : 'No matching messages found'}
                    </div>
                ) : (
                    <div className="org-search-results" data-room-search-results>
                        <div className="org-drawer-section-head">
                            <span>{zh ? `找到 ${results.length} 条结果` : `${results.length} result(s)`}</span>
                        </div>
                        {results.map((m) => (
                            <button
                                key={m.id}
                                type="button"
                                className="org-search-result-card"
                                data-search-result-id={m.id}
                                onClick={event => {
                                    if (event.currentTarget.closest('.room-side-pane--overlay')) onClose();
                                    onJumpToMessage(m.id);
                                }}
                            >
                                <div className="org-search-result-head">
                                    <span className="org-search-result-sender">
                                        {m.senderKind === 'agent' && <Bot size={11} />}
                                        {m.senderKind === 'agent' ? `@${m.senderHandle ?? m.senderName}` : m.senderName}
                                    </span>
                                    <span className="org-search-result-time mono">{formatResultTime(m.createdAt)}</span>
                                </div>
                                <div className="org-search-result-body">
                                    {highlightMatch(m.body.replace(/\s+/g, ' ').trim().slice(0, 180), query)}
                                </div>
                            </button>
                        ))}
                    </div>
                )}
            </div>
        </aside>
    );
}
