import { useEffect, useState } from 'react';
import { Hash, Layers, Lock } from 'lucide-react';
import type { OrgRoomSummaryView } from '@slopus/happy-wire';
import { apiOrgs } from '@/sync/apiOrgs';

export const ROOM_AVATAR_COLORS = [
    { key: 'default', labelZh: '默认', labelEn: 'Default', bg: 'var(--fill-soft)', fg: 'var(--text)' },
    { key: 'teal', labelZh: '青碧', labelEn: 'Teal', bg: 'var(--accent-dim)', fg: 'var(--accent)' },
    { key: 'blue', labelZh: '海蓝', labelEn: 'Blue', bg: 'var(--annotation-dim)', fg: 'var(--annotation)' },
    { key: 'indigo', labelZh: '靛紫', labelEn: 'Indigo', bg: 'var(--major-dim)', fg: 'var(--major)' },
    { key: 'amber', labelZh: '琥珀', labelEn: 'Amber', bg: 'var(--warn-dim)', fg: 'var(--warn)' },
    { key: 'rose', labelZh: '绯红', labelEn: 'Rose', bg: 'var(--danger-dim)', fg: 'var(--danger)' },
] as const;

export const ROOM_AVATAR_EMOJIS = [
    '🚀', '🛠️', '💻', '🐛', '📦', '🎯',
    '📊', '🔒', '⚡', '🧠', '🌐', '🔥',
] as const;

type RoomAvatarInput = Pick<
    OrgRoomSummaryView,
    'id' | 'name' | 'visibility' | 'teamId' | 'avatarUrl' | 'avatarEmoji' | 'avatarColor'
>;

function colorVars(colorKey?: string | null): { background?: string; color?: string } {
    if (!colorKey || colorKey === 'default') return {};
    const found = ROOM_AVATAR_COLORS.find((c) => c.key === colorKey);
    if (found) return { background: found.bg, color: found.fg };
    return {};
}

export function RoomAvatar({
    room,
    size = 'md',
    className = '',
}: {
    room: RoomAvatarInput;
    size?: 'sm' | 'md' | 'lg';
    className?: string;
}) {
    const [blobUrl, setBlobUrl] = useState<string | null>(null);
    const [loadFailed, setLoadFailed] = useState(false);
    const rawUrl = room.avatarUrl?.trim() || null;

    useEffect(() => {
        setLoadFailed(false);
        if (!rawUrl) {
            setBlobUrl(null);
            return;
        }
        if (rawUrl.startsWith('https://') || rawUrl.startsWith('data:')) {
            setBlobUrl(rawUrl);
            return;
        }
        let alive = true;
        apiOrgs.fetchRoomImageBlobUrl(rawUrl)
            .then((url) => { if (alive) setBlobUrl(url); })
            .catch(() => { if (alive) setLoadFailed(true); });
        return () => { alive = false; };
    }, [rawUrl]);

    const iconSize = size === 'sm' ? 13 : size === 'lg' ? 22 : 15;
    const isPrivate = room.visibility === 'private' || room.visibility === 'team' || Boolean(room.teamId);
    const palette = colorVars(room.avatarColor);

    return (
        <span
            className={`room-avatar room-avatar--${size}${isPrivate ? ' is-private' : ''}${className ? ` ${className}` : ''}`}
            style={blobUrl && !loadFailed ? undefined : palette}
            aria-hidden
        >
            {blobUrl && !loadFailed ? (
                <img
                    src={blobUrl}
                    alt=""
                    className="room-avatar-img"
                    onError={() => setLoadFailed(true)}
                />
            ) : room.avatarEmoji ? (
                <span className="room-avatar-emoji">{room.avatarEmoji}</span>
            ) : room.visibility === 'private' ? (
                <Lock size={iconSize} />
            ) : (room.visibility === 'team' || room.teamId) ? (
                <Layers size={iconSize} />
            ) : (
                <Hash size={iconSize} />
            )}
        </span>
    );
}
