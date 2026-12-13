import { useEffect, useRef, useState } from 'react';
import { Bell, StickyNote, Check, ChevronUp, CircleHelp, Copy, Settings, Shield, User } from 'lucide-react';
import type { ProfileStatusKind } from '@slopus/happy-wire';
import { useTranslation } from '@/i18n/useTranslation';
import { useProfile } from '@/sync/storage';
import { useProfileMetaStore } from '@/sync/profileMetaStore';
import { UserAvatar } from '@/ui/UserAvatar';
import { toast } from '@/ui';

interface SidebarMeBarProps {
    onOpenProfile: () => void;
    onOpenAccountSettings: () => void;
    onOpenSettings?: () => void;
    onOpenHelp?: () => void;
    onToggleNotes?: () => void;
    onNotifications?: () => void;
    compact?: boolean;
}

const STATUS_OPTIONS: Array<{ kind: ProfileStatusKind; zh: string; en: string }> = [
    { kind: 'online', zh: '在线', en: 'Online' },
    { kind: 'focus', zh: '专注中', en: 'Focus' },
    { kind: 'away', zh: '离开', en: 'Away' },
    { kind: 'ooo', zh: '休假', en: 'OOO' },
];

/**
 * B-1039: Left-bottom "Me" identity bar with quick status switching.
 * Displays avatar, live status dot, display name & custom status phrase,
 * with a clean CDS popover for instant status switching and jumping to /profile.
 */
export function SidebarMeBar({ onOpenProfile, onOpenAccountSettings, onOpenSettings, onOpenHelp, onToggleNotes, onNotifications, compact = false }: SidebarMeBarProps) {
    const { lang } = useTranslation();
    const zh = lang.toLowerCase().startsWith('zh');
    const profile = useProfile();
    const meta = useProfileMetaStore((s) => s.meta);
    const loaded = useProfileMetaStore((s) => s.loaded);
    const load = useProfileMetaStore((s) => s.load);
    const patchMeta = useProfileMetaStore((s) => s.patchMeta);

    const [open, setOpen] = useState(false);
    const [statusDraft, setStatusDraft] = useState('');
    const [saving, setSaving] = useState(false);
    const rootRef = useRef<HTMLDivElement | null>(null);

    useEffect(() => {
        if (!loaded) void load();
    }, [loaded, load]);

    useEffect(() => {
        if (open) setStatusDraft(meta?.statusText ?? '');
    }, [open, meta?.statusText]);

    useEffect(() => {
        if (!open) return;
        const onDoc = (e: MouseEvent) => {
            if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
                setOpen(false);
            }
        };
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setOpen(false);
        };
        window.addEventListener('mousedown', onDoc);
        window.addEventListener('keydown', onKey);
        return () => {
            window.removeEventListener('mousedown', onDoc);
            window.removeEventListener('keydown', onKey);
        };
    }, [open]);

    const displayName =
        [profile.firstName, profile.lastName].filter(Boolean).join(' ').trim() ||
        profile.username ||
        (zh ? '我的账号' : 'My account');
    const currentStatus: ProfileStatusKind = meta?.statusKind ?? 'online';
    const currentStatusLabel = STATUS_OPTIONS.find((s) => s.kind === currentStatus);
    const subtitle = meta?.statusText?.trim() || (profile.username ? `@${profile.username}` : (zh ? currentStatusLabel?.zh : currentStatusLabel?.en));

    const handlePickStatus = async (kind: ProfileStatusKind) => {
        setSaving(true);
        try {
            await patchMeta({ statusKind: kind });
        } catch {
            toast.error(zh ? '更新状态失败' : 'Failed to update status');
        } finally {
            setSaving(false);
        }
    };

    const handleSaveStatusText = async () => {
        const trimmed = statusDraft.trim();
        if (trimmed === (meta?.statusText ?? '')) return;
        setSaving(true);
        try {
            await patchMeta({ statusText: trimmed || null });
            toast.success(zh ? '已更新状态' : 'Status updated');
        } catch {
            toast.error(zh ? '更新状态失败' : 'Failed to update status');
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className={`sb-me-wrap${compact ? ' sb-me-wrap--compact' : ''}`} ref={rootRef} data-sidebar-me-bar>
            {open && (
                <div className={`sb-me-popover${compact ? ' sb-me-popover--compact' : ''}`} role="dialog" data-sidebar-me-popover>
                    <div className="sb-me-pop-head">
                        <UserAvatar
                            name={displayName}
                            avatarUrl={meta?.avatarUrl}
                            color={meta?.avatarColor}
                            status={currentStatus}
                            showStatusDot
                            size="md"
                        />
                        <div className="sb-me-pop-identity">
                            <div className="sb-me-pop-name">{displayName}</div>
                            <div className="sb-me-pop-sub">
                                {meta?.title || (profile.username ? `@${profile.username}` : (zh ? '点击编辑个人资料' : 'Edit profile'))}
                            </div>
                        </div>
                    </div>

                    <div className="sb-me-status-pills" role="group" aria-label={zh ? '切换在线状态' : 'Switch status'}>
                        {STATUS_OPTIONS.map((opt) => (
                            <button
                                key={opt.kind}
                                type="button"
                                disabled={saving}
                                data-me-status-opt={opt.kind}
                                className={`sb-me-status-pill ${currentStatus === opt.kind ? 'is-on' : ''}`}
                                onClick={() => void handlePickStatus(opt.kind)}
                            >
                                <span className={`vh-uav-dot-inline vh-uav-dot--${opt.kind}`} aria-hidden />
                                <span>{zh ? opt.zh : opt.en}</span>
                            </button>
                        ))}
                    </div>

                    <div className="sb-me-status-input-row">
                        <input
                            type="text"
                            maxLength={80}
                            className="sb-me-status-input"
                            data-me-status-input
                            value={statusDraft}
                            placeholder={zh ? '写一句当前状态（回车保存）…' : 'Set a status phrase (Enter)…'}
                            onChange={(e) => setStatusDraft(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                    e.preventDefault();
                                    void handleSaveStatusText();
                                }
                            }}
                        />
                        {statusDraft.trim() !== (meta?.statusText ?? '') && (
                            <button
                                type="button"
                                className="sb-me-status-save"
                                disabled={saving}
                                aria-label={zh ? '保存状态' : 'Save status'}
                                onClick={() => void handleSaveStatusText()}
                            >
                                <Check size={13} />
                            </button>
                        )}
                    </div>

                    <div className="sb-me-pop-actions">
                        <button
                            type="button"
                            className="sb-me-pop-item"
                            data-me-open-profile
                            onClick={() => { setOpen(false); onOpenProfile(); }}
                        >
                            <User size={14} />
                            <span>{zh ? '个人资料主页' : 'My profile'}</span>
                        </button>
                        {profile.username && (
                            <button
                                type="button"
                                className="sb-me-pop-item"
                                onClick={() => {
                                    void navigator.clipboard?.writeText(`@${profile.username}`);
                                    toast.success(zh ? `已复制 @${profile.username}` : `Copied @${profile.username}`);
                                    setOpen(false);
                                }}
                            >
                                <Copy size={14} />
                                <span>{zh ? `复制 @${profile.username}` : `Copy @${profile.username}`}</span>
                            </button>
                        )}
                        <button
                            type="button"
                            className="sb-me-pop-item"
                            onClick={() => { setOpen(false); onOpenAccountSettings(); }}
                        >
                            <Shield size={14} />
                            <span>{zh ? '账号与安全' : 'Account & security'}</span>
                        </button>
                        {onOpenSettings && (
                            <button
                                type="button"
                                className="sb-me-pop-item"
                                onClick={() => { setOpen(false); onOpenSettings(); }}
                            >
                                <Settings size={14} />
                                <span>{zh ? '全部设置' : 'All settings'}</span>
                            </button>
                        )}
                        {onToggleNotes && <button type="button" className="sb-me-pop-item" onClick={() => { setOpen(false); onToggleNotes(); }}>
                            <StickyNote size={14} /><span>{zh ? '笔记' : 'Notes'} · ⌘J</span>
                        </button>}
                        {onNotifications && <button type="button" className="sb-me-pop-item" onClick={() => { setOpen(false); onNotifications(); }}>
                            <Bell size={14} /><span>{zh ? '通知中心' : 'Notifications'}</span>
                        </button>}
                        {onOpenHelp && (
                            <button
                                type="button"
                                className="sb-me-pop-item"
                                onClick={() => { setOpen(false); onOpenHelp(); }}
                            >
                                <CircleHelp size={14} />
                                <span>{zh ? '帮助与文档' : 'Help & docs'}</span>
                            </button>
                        )}
                    </div>
                </div>
            )}

            <button
                type="button"
                className={`sb-me-trigger${compact ? ' sb-me-trigger--compact' : ''} ${open ? 'is-open' : ''}`}
                data-sidebar-me-trigger
                aria-expanded={open}
                title={`${displayName} · ${subtitle}`}
                onClick={() => setOpen((v) => !v)}
            >
                <UserAvatar
                    name={displayName}
                    avatarUrl={meta?.avatarUrl}
                    color={meta?.avatarColor}
                    status={currentStatus}
                    showStatusDot
                    size="sm"
                />
                <span className="sb-me-info">
                    <span className="sb-me-name">{displayName}</span>
                    {!compact && <span className="sb-me-sub">{subtitle}</span>}
                </span>
                {!compact && <ChevronUp size={13} className="sb-me-caret" aria-hidden />}
            </button>
        </div>
    );
}
