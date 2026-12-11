import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
    Bot,
    Building2,
    Camera,
    Check,
    Copy,
    ExternalLink,
    Globe,
    Laptop,
    Mail,
    Shield,
} from 'lucide-react';
import type { ProfileStatusKind } from '@slopus/happy-wire';
import { BackButton } from '@/app/BackButton';
import { useAuth } from '@/auth/AuthContext';
import { useTranslation } from '@/i18n/useTranslation';
import { ProfileApiError, updateProfile } from '@/sync/apiAccount';
import { useProfileMetaStore } from '@/sync/profileMetaStore';
import { useAllMachines, useProfile } from '@/sync/storage';
import { sync } from '@/sync/sync';
import { useWorkspaceStore } from '@/sync/workspaceStore';
import { Button, Input, Spinner, toast } from '@/ui';
import { UserAvatar, type AvatarColorTone } from '@/ui/UserAvatar';
import { handleIssue } from '@/screens/settings/profileHandle';
import './profile.css';

const AVATAR_TONES: readonly AvatarColorTone[] = ['teal', 'blue', 'violet', 'amber', 'rose', 'slate'];

const STATUS_ITEMS: Array<{ kind: ProfileStatusKind; zh: string; en: string }> = [
    { kind: 'online', zh: '在线', en: 'Online' },
    { kind: 'focus', zh: '专注中', en: 'Focus' },
    { kind: 'away', zh: '离开', en: 'Away' },
    { kind: 'ooo', zh: '休假', en: 'Out of office' },
];

function fileToDataUrl(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
        reader.onerror = () => reject(new Error('read_failed'));
        reader.readAsDataURL(file);
    });
}

/**
 * B-1039: Full Personal Profile Page (/profile) — CDS design.
 * Unifies personal identity (avatar, name, @handle, title, bio, status, timezone),
 * joined organizations, connected machines, and owned org @agents in one CDS surface.
 */
export function ProfileScreen() {
    const { lang } = useTranslation();
    const zh = lang.toLowerCase().startsWith('zh');
    const navigate = useNavigate();
    const { credentials } = useAuth();
    const profile = useProfile();
    const machines = useAllMachines({ includeOffline: true });
    const orgs = useWorkspaceStore((s) => s.orgs);
    const agentsByOrgId = useWorkspaceStore((s) => s.agentsByOrgId);
    const loadOrgs = useWorkspaceStore((s) => s.loadOrgs);

    const meta = useProfileMetaStore((s) => s.meta);
    const email = useProfileMetaStore((s) => s.email);
    const loaded = useProfileMetaStore((s) => s.loaded);
    const loadProfileMeta = useProfileMetaStore((s) => s.load);
    const uploadAvatar = useProfileMetaStore((s) => s.uploadAvatar);

    const [firstName, setFirstName] = useState(profile.firstName ?? '');
    const [lastName, setLastName] = useState(profile.lastName ?? '');
    const [username, setUsername] = useState(profile.username ?? '');
    const [title, setTitle] = useState(meta?.title ?? '');
    const [bio, setBio] = useState(meta?.bio ?? '');
    const [statusKind, setStatusKind] = useState<ProfileStatusKind>(meta?.statusKind ?? 'online');
    const [statusText, setStatusText] = useState(meta?.statusText ?? '');
    const [timezone, setTimezone] = useState(
        meta?.timezone ?? (typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone : 'UTC'),
    );
    const [avatarColor, setAvatarColor] = useState<AvatarColorTone>(meta?.avatarColor ?? 'teal');
    const [saving, setSaving] = useState(false);
    const [uploadingAvatar, setUploadingAvatar] = useState(false);
    const [handleErr, setHandleErr] = useState<string | null>(null);
    const fileInputRef = useRef<HTMLInputElement | null>(null);

    useEffect(() => {
        void loadProfileMeta();
        if (orgs.length === 0) void loadOrgs();
    }, [loadProfileMeta, loadOrgs, orgs.length]);

    useEffect(() => {
        setFirstName(profile.firstName ?? '');
        setLastName(profile.lastName ?? '');
        setUsername(profile.username ?? '');
    }, [profile.firstName, profile.lastName, profile.username]);

    useEffect(() => {
        if (!meta) return;
        setTitle(meta.title ?? '');
        setBio(meta.bio ?? '');
        setStatusKind(meta.statusKind ?? 'online');
        setStatusText(meta.statusText ?? '');
        if (meta.timezone) setTimezone(meta.timezone);
        if (meta.avatarColor) setAvatarColor(meta.avatarColor);
    }, [meta]);

    const displayName = [firstName, lastName].filter(Boolean).join(' ').trim() || username || (zh ? '未设置名称' : 'Unnamed');
    const myAgents = useMemo(() => {
        const out: Array<{ orgSlug: string; orgName: string; id: string; handle: string; displayName: string; harness: string; online: boolean }> = [];
        for (const org of orgs) {
            const list = agentsByOrgId[org.id] ?? [];
            for (const a of list) {
                if (a.ownerAccountId === profile.id) {
                    out.push({
                        orgSlug: org.slug,
                        orgName: org.name,
                        id: a.id,
                        handle: a.handle,
                        displayName: a.displayName,
                        harness: a.harness,
                        online: a.online,
                    });
                }
            }
        }
        return out;
    }, [orgs, agentsByOrgId, profile.id]);

    const handleAvatarChange = async (file: File) => {
        if (!file.type.startsWith('image/')) {
            toast.error(zh ? '请选择 PNG / JPEG / WebP / GIF 图片' : 'Please choose a PNG / JPEG / WebP / GIF image');
            return;
        }
        if (file.size > 4 * 1024 * 1024) {
            toast.error(zh ? '头像图片不能超过 4MB' : 'Avatar must be 4MB or smaller');
            return;
        }
        setUploadingAvatar(true);
        try {
            const dataUrl = await fileToDataUrl(file);
            await uploadAvatar(dataUrl);
            toast.success(zh ? '头像已更新' : 'Avatar updated');
        } catch (err) {
            toast.error(err instanceof ProfileApiError ? err.code : (zh ? '头像上传失败' : 'Avatar upload failed'));
        } finally {
            setUploadingAvatar(false);
        }
    };

    const handleSave = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!credentials || saving) return;
        const issue = handleIssue(username);
        if (issue === 'invalid') {
            setHandleErr(zh ? '用户名需为 3–64 位小写字母、数字或 _ . -' : 'Handle must be 3–64 lowercase letters, digits, or _ . -');
            return;
        }
        setHandleErr(null);
        setSaving(true);
        try {
            const res = await updateProfile(credentials, {
                firstName: firstName.trim() || null,
                lastName: lastName.trim() || null,
                username: username.trim() ? username.trim().toLowerCase() : null,
                profileMeta: {
                    title: title.trim() || null,
                    bio: bio.trim() || null,
                    statusKind,
                    statusText: statusText.trim() || null,
                    timezone: timezone.trim() || null,
                    avatarColor,
                },
            });
            useProfileMetaStore.setState({ meta: res.profileMeta ?? meta });
            await sync.refreshProfile();
            toast.success(zh ? '个人资料已保存' : 'Profile saved');
        } catch (err) {
            if (err instanceof ProfileApiError && err.code === 'username_taken') {
                setHandleErr(zh ? '该 @handle 已被占用' : 'That @handle is already taken');
            } else {
                toast.error(zh ? '保存失败' : 'Failed to save profile');
            }
        } finally {
            setSaving(false);
        }
    };

    if (!loaded && !profile.id) {
        return (
            <div className="pf-page"><div className="pf-center"><Spinner /></div></div>
        );
    }

    return (
        <div className="pf-page" data-profile-screen>
            <div className="pf-inner">
                <header className="pf-header">
                    <div className="pf-header-left">
                        <BackButton />
                        <div>
                            <h1 className="pf-page-title">{zh ? '个人资料' : 'Profile'}</h1>
                            <div className="pf-page-sub">
                                {zh ? '你的跨组织名片、在线状态与算力资产' : 'Your cross-organization identity, live status, and connected machines'}
                            </div>
                        </div>
                    </div>
                    <Button variant="ghost" size="sm" onClick={() => navigate('/settings/account')}>
                        <Shield size={14} /> {zh ? '账号与安全' : 'Account'}
                    </Button>
                </header>

                {/* Hero Identity Card */}
                <section className="pf-card pf-hero-card">
                    <div className="pf-hero-avatar-col">
                        <div className="pf-avatar-uploader">
                            <UserAvatar
                                name={displayName}
                                avatarUrl={meta?.avatarUrl}
                                color={avatarColor}
                                status={statusKind}
                                showStatusDot
                                size="xl"
                            />
                            <input
                                ref={fileInputRef}
                                type="file"
                                accept="image/png,image/jpeg,image/webp,image/gif"
                                style={{ display: 'none' }}
                                data-profile-avatar-input
                                onChange={(e) => {
                                    const file = e.target.files?.[0];
                                    e.target.value = '';
                                    if (file) void handleAvatarChange(file);
                                }}
                            />
                            <button
                                type="button"
                                className="pf-avatar-cam-btn"
                                disabled={uploadingAvatar}
                                data-profile-avatar-btn
                                aria-label={zh ? '上传头像' : 'Upload avatar'}
                                title={zh ? '上传头像（≤4MB）' : 'Upload avatar (<=4MB)'}
                                onClick={() => fileInputRef.current?.click()}
                            >
                                {uploadingAvatar ? <Spinner size={12} /> : <Camera size={13} />}
                            </button>
                        </div>
                        <div className="pf-color-dots" role="radiogroup" aria-label={zh ? '头像底色' : 'Avatar tint'}>
                            {AVATAR_TONES.map((tone) => (
                                <button
                                    key={tone}
                                    type="button"
                                    role="radio"
                                    aria-checked={avatarColor === tone}
                                    aria-label={zh ? `头像色 ${tone}` : `Avatar color ${tone}`}
                                    className={`pf-color-dot pf-color-dot--${tone} ${avatarColor === tone ? 'is-on' : ''}`}
                                    onClick={() => setAvatarColor(tone)}
                                />
                            ))}
                        </div>
                    </div>

                    <div className="pf-hero-meta">
                        <div className="pf-hero-name-row">
                            <h2 className="pf-hero-name">{displayName}</h2>
                            {username && (
                                <button
                                    type="button"
                                    className="pf-handle-pill"
                                    onClick={() => {
                                        void navigator.clipboard?.writeText(`@${username}`);
                                        toast.success(zh ? `已复制 @${username}` : `Copied @${username}`);
                                    }}
                                >
                                    <span>@{username}</span>
                                    <Copy size={11} />
                                </button>
                            )}
                        </div>
                        {title && <div className="pf-hero-title">{title}</div>}
                        {statusText && (
                            <div className="pf-hero-status-line">
                                <span className={`vh-uav-dot-inline vh-uav-dot--${statusKind}`} aria-hidden />
                                <span>{statusText}</span>
                            </div>
                        )}
                        <div className="pf-hero-chips">
                            {email && (
                                <span className="pf-meta-chip"><Mail size={12} /> {email}</span>
                            )}
                            {timezone && (
                                <span className="pf-meta-chip"><Globe size={12} /> {timezone}</span>
                            )}
                            <span className="pf-meta-chip"><Building2 size={12} /> {zh ? `${orgs.length} 个组织` : `${orgs.length} org(s)`}</span>
                        </div>
                    </div>
                </section>

                {/* Editable Identity Form */}
                <form className="pf-card pf-form-card" onSubmit={handleSave}>
                    <div className="pf-section-title">{zh ? '基本资料与状态' : 'Identity & status'}</div>

                    <div className="pf-grid-2">
                        <Input
                            label={zh ? '名字 / 显示名' : 'First / display name'}
                            value={firstName}
                            maxLength={80}
                            data-profile-first-name
                            onChange={(e) => setFirstName(e.target.value)}
                        />
                        <Input
                            label={zh ? '姓氏（选填）' : 'Last name (optional)'}
                            value={lastName}
                            maxLength={80}
                            onChange={(e) => setLastName(e.target.value)}
                        />
                    </div>

                    <div className="pf-grid-2">
                        <Input
                            label={zh ? '公开 @handle' : 'Public @handle'}
                            value={username}
                            maxLength={64}
                            placeholder="alice"
                            error={handleErr ?? undefined}
                            onChange={(e) => setUsername(e.target.value.toLowerCase())}
                        />
                        <Input
                            label={zh ? '职位 / 头衔' : 'Role / title'}
                            value={title}
                            maxLength={64}
                            data-profile-title
                            placeholder={zh ? '例如：Staff Engineer · 基础设施' : 'e.g. Staff Engineer · Infra'}
                            onChange={(e) => setTitle(e.target.value)}
                        />
                    </div>

                    <div className="pf-field">
                        <label className="pf-field-label">{zh ? '当前状态' : 'Presence status'}</label>
                        <div className="pf-status-row">
                            <div className="pf-status-pills">
                                {STATUS_ITEMS.map((item) => (
                                    <button
                                        key={item.kind}
                                        type="button"
                                        data-profile-status={item.kind}
                                        className={`pf-status-pill ${statusKind === item.kind ? 'is-on' : ''}`}
                                        onClick={() => setStatusKind(item.kind)}
                                    >
                                        <span className={`vh-uav-dot-inline vh-uav-dot--${item.kind}`} aria-hidden />
                                        <span>{zh ? item.zh : item.en}</span>
                                    </button>
                                ))}
                            </div>
                            <Input
                                value={statusText}
                                maxLength={80}
                                data-profile-status-text
                                placeholder={zh ? '自定义状态语，例如：发版值班中' : 'Custom status, e.g. On release duty'}
                                onChange={(e) => setStatusText(e.target.value)}
                            />
                        </div>
                    </div>

                    <div className="pf-grid-2">
                        <div className="pf-field">
                            <label className="pf-field-label" htmlFor="pf-bio">{zh ? '个人简介' : 'Bio'}</label>
                            <textarea
                                id="pf-bio"
                                className="pf-textarea"
                                rows={3}
                                maxLength={280}
                                data-profile-bio
                                value={bio}
                                placeholder={zh ? '介绍一下你负责的模块或擅长的协作方向…' : 'What you work on or how teammates should reach you…'}
                                onChange={(e) => setBio(e.target.value)}
                            />
                        </div>
                        <Input
                            label={zh ? '时区' : 'Timezone'}
                            value={timezone}
                            maxLength={64}
                            placeholder="Asia/Singapore"
                            onChange={(e) => setTimezone(e.target.value)}
                        />
                    </div>

                    <div className="pf-form-footer">
                        <Button type="submit" variant="primary" size="md" loading={saving} data-profile-save>
                            <Check size={14} /> {zh ? '保存个人资料' : 'Save profile'}
                        </Button>
                    </div>
                </form>

                {/* Two-column Asset Summary: Organizations + Machines & Owned Agents */}
                <div className="pf-assets-grid">
                    <section className="pf-card">
                        <div className="pf-section-head">
                            <span className="pf-section-title"><Building2 size={14} /> {zh ? `我的组织 (${orgs.length})` : `Organizations (${orgs.length})`}</span>
                            <Button variant="ghost" size="xs" onClick={() => navigate('/orgs')}>
                                {zh ? '管理' : 'Manage'}
                            </Button>
                        </div>
                        {orgs.length === 0 ? (
                            <div className="pf-empty">{zh ? '暂未加入任何组织' : 'No organizations joined yet'}</div>
                        ) : (
                            <div className="pf-list">
                                {orgs.map((o) => (
                                    <button
                                        key={o.id}
                                        type="button"
                                        className="pf-list-row"
                                        onClick={() => navigate(`/org/${encodeURIComponent(o.slug)}`)}
                                    >
                                        <span className="pf-org-emblem">{o.name.slice(0, 1).toUpperCase()}</span>
                                        <span className="pf-list-main">
                                            <span className="pf-list-title">{o.name}</span>
                                            <span className="pf-list-sub">@{o.slug} · {o.role} · {zh ? `${o.memberCount} 人` : `${o.memberCount} members`}</span>
                                        </span>
                                        <ExternalLink size={13} className="pf-list-arrow" />
                                    </button>
                                ))}
                            </div>
                        )}
                    </section>

                    <section className="pf-card">
                        <div className="pf-section-head">
                            <span className="pf-section-title"><Laptop size={14} /> {zh ? `我的机器与 Agent (${machines.length} / ${myAgents.length})` : `Machines & Agents (${machines.length} / ${myAgents.length})`}</span>
                        </div>
                        <div className="pf-list">
                            {machines.slice(0, 5).map((m) => (
                                <button
                                    key={m.id}
                                    type="button"
                                    className="pf-list-row"
                                    onClick={() => navigate(`/machine/${encodeURIComponent(m.id)}`)}
                                >
                                    <span className={`pf-live-dot ${m.active ? 'is-live' : ''}`} />
                                    <span className="pf-list-main">
                                        <span className="pf-list-title">{m.metadata?.displayName || m.metadata?.host || m.id}</span>
                                        <span className="pf-list-sub">{m.active ? (zh ? '在线' : 'Online') : (zh ? '离线' : 'Offline')}</span>
                                    </span>
                                    <ExternalLink size={13} className="pf-list-arrow" />
                                </button>
                            ))}
                            {myAgents.map((a) => (
                                <button
                                    key={a.id}
                                    type="button"
                                    className="pf-list-row"
                                    onClick={() => navigate(`/org/${encodeURIComponent(a.orgSlug)}?tab=people`)}
                                >
                                    <span className="pf-bot-badge"><Bot size={13} /></span>
                                    <span className="pf-list-main">
                                        <span className="pf-list-title">@{a.handle}</span>
                                        <span className="pf-list-sub">{a.orgName} · {a.harness} · {a.online ? (zh ? '在线' : 'Online') : (zh ? '离线' : 'Offline')}</span>
                                    </span>
                                    <ExternalLink size={13} className="pf-list-arrow" />
                                </button>
                            ))}
                            {machines.length === 0 && myAgents.length === 0 && (
                                <div className="pf-empty">{zh ? '暂未连接机器或注册组织 Agent' : 'No machines or agents connected yet'}</div>
                            )}
                        </div>
                    </section>
                </div>
            </div>
        </div>
    );
}
