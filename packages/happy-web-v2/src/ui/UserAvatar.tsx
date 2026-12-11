import { useEffect, useState } from 'react';
import type { ProfileStatusKind } from '@slopus/happy-wire';
import { fetchAvatarBlobUrl } from '@/sync/apiAccount';
import './UserAvatar.css';

export type AvatarColorTone = 'teal' | 'blue' | 'violet' | 'amber' | 'rose' | 'slate';

const TONES: readonly AvatarColorTone[] = ['teal', 'blue', 'violet', 'amber', 'rose', 'slate'];

export function pickAvatarTone(seed: string, preferred?: AvatarColorTone | null): AvatarColorTone {
    if (preferred && TONES.includes(preferred)) return preferred;
    let h = 0;
    for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) | 0;
    return TONES[Math.abs(h) % TONES.length]!;
}

export function avatarInitials(name: string): string {
    const clean = name.trim();
    if (!clean) return '?';
    const parts = clean.split(/\s+/);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return clean.slice(0, 2).toUpperCase();
}

interface UserAvatarProps {
    name: string;
    avatarUrl?: string | null;
    color?: AvatarColorTone | null;
    size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
    status?: ProfileStatusKind | null;
    showStatusDot?: boolean;
    className?: string;
}

/**
 * B-1039: Canonical CDS circular human avatar supporting auth-gated uploaded avatars,
 * deterministic 6-hue CDS tint fallback, and optional live presence dot.
 */
export function UserAvatar({
    name,
    avatarUrl,
    color,
    size = 'md',
    status,
    showStatusDot = false,
    className = '',
}: UserAvatarProps) {
    const [blobSrc, setBlobSrc] = useState<string | null>(null);

    useEffect(() => {
        if (!avatarUrl) {
            setBlobSrc(null);
            return;
        }
        if (avatarUrl.startsWith('blob:') || avatarUrl.startsWith('data:')) {
            setBlobSrc(avatarUrl);
            return;
        }
        let alive = true;
        fetchAvatarBlobUrl(avatarUrl)
            .then((url) => { if (alive) setBlobSrc(url); })
            .catch(() => { if (alive) setBlobSrc(null); });
        return () => { alive = false; };
    }, [avatarUrl]);

    const tone = pickAvatarTone(name || 'u', color);
    const statusClass = status ?? 'online';

    return (
        <span className={`vh-uav vh-uav--${size} vh-uav--${tone} ${className}`.trim()}>
            {blobSrc ? (
                <img src={blobSrc} alt={name} className="vh-uav-img" />
            ) : (
                <span className="vh-uav-initials" aria-hidden>{avatarInitials(name)}</span>
            )}
            {showStatusDot && (
                <span className={`vh-uav-dot vh-uav-dot--${statusClass}`} aria-hidden />
            )}
        </span>
    );
}
