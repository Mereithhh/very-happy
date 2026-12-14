import { useEffect, useRef, useState, useId } from 'react';
import { useBlocker } from 'react-router-dom';
import { AtSign, Camera, Check, ChevronDown, Clock3, Globe2, Mail, Search, Text, X } from 'lucide-react';
import { useAuth } from '@/auth/AuthContext';
import { useProfile } from '@/sync/storage';
import { useProfileMetaStore } from '@/sync/profileMetaStore';
import { ProfileApiError, updateProfile } from '@/sync/apiAccount';
import { sync } from '@/sync/sync';
import { Button } from '@/ui/Button';
import { Input } from '@/ui/Input';
import { UserAvatar } from '@/ui/UserAvatar';
import { AvatarUpload, CopyValue, EditSheet, blockDestructiveEnter } from '@/ui/IdentityControls';
import { handleIssue } from '@/screens/settings/profileHandle';
import { identityPatch, localTime, makeIdentity, type Identity } from './draft';
import './identity.css';

const statuses = [
    ['online', '在线', 'Online'],
    ['focus', '专注中', 'Focus'],
    ['away', '离开', 'Away'],
    ['ooo', '休假', 'On leave'],
] as const;
const palette = [
    ['teal', '青碧', 'accent'],
    ['blue', '海蓝', 'annotation'],
    ['violet', '紫罗兰', 'major'],
    ['amber', '琥珀', 'warn'],
    ['rose', '绯红', 'danger'],
    ['slate', '岩灰', 'text-dim'],
] as const;
const commonZones: Record<string, string> = {
    'Asia/Singapore': '新加坡',
    'Asia/Shanghai': '北京 上海 广州 深圳 中国',
    'Asia/Tokyo': '东京 日本',
    'Asia/Hong_Kong': '香港',
    'Asia/Taipei': '台北',
    'Asia/Seoul': '首尔',
    'Asia/Bangkok': '曼谷',
    'Asia/Dubai': '迪拜',
    'Australia/Sydney': '悉尼',
    'Europe/London': '伦敦 英国',
    'Europe/Paris': '巴黎',
    'Europe/Berlin': '柏林',
    'America/Los_Angeles': '洛杉矶 旧金山 西雅图',
    'America/New_York': '纽约 波士顿',
    'America/Chicago': '芝加哥',
    'America/Toronto': '多伦多',
    'Asia/Kolkata': '印度 加尔各答',
};
function ZonePicker({
    current,
    device,
    onChange,
    zh,
    now,
    close,
}: {
    current: string;
    device: string;
    onChange: (z: string) => void;
    zh: boolean;
    now: Date;
    close: () => void;
}) {
    const [q, setQ] = useState('');
    const [zones] = useState(() =>
        Array.from(
            new Set([
                device,
                current,
                'UTC',
                ...Object.keys(commonZones),
                ...(Intl.supportedValuesOf?.('timeZone') ?? []),
            ]),
        ).filter(Boolean),
    );
    const list = zones.filter((z) =>
        (z + ' ' + (commonZones[z] ?? ''))
            .replaceAll('_', ' ')
            .toLowerCase()
            .includes(q.trim().toLowerCase().replaceAll('_', ' ')),
    );
    if (q.trim() && q.trim().length <= 64 && !list.includes(q.trim()) && localTime(q.trim(), now))
        list.unshift(q.trim());
    const search = useRef<HTMLInputElement>(null);
    useEffect(() => {
        if (matchMedia('(pointer:fine)').matches) search.current?.focus();
    }, []);
    return (
        <EditSheet zh={zh} onClose={close} busy={false} dirty={false} title={zh ? '选择时区' : 'Choose time zone'}>
            <div className="pf-zone">
                <Input
                    ref={search}
                    leftIcon={<Search size={16} />}
                    placeholder={zh ? '搜索城市或时区' : 'Search cities or time zones'}
                    aria-label={zh ? '搜索城市或时区' : 'Search cities or time zones'}
                    value={q}
                    onChange={(e) => setQ(e.target.value)}
                    onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.nativeEvent.isComposing && list[0]) {
                            e.preventDefault();
                            onChange(list[0]);
                        }
                    }}
                />
                <div className="pf-zone-list" key={q}>
                    {list.map((z) => (
                        <button
                            key={z}
                            type="button"
                            className="id-ghost"
                            onClick={() => onChange(z)}
                            aria-pressed={z === current}
                        >
                            <span>
                                {z.replaceAll('_', ' ')} {z === device && <small>{zh ? '本机' : 'Device'}</small>}
                            </span>
                            <time>{localTime(z, now)}</time>
                            {z === current ? <Check size={15} /> : <i />}
                        </button>
                    ))}
                    {!list.length && (
                        <p className="id-hint">
                            {zh ? '未找到时区，请试试城市英文名。' : 'No results. Try another city.'}
                        </p>
                    )}
                </div>
                <Button type="button" variant="ghost" onClick={() => onChange('')}>
                    {zh ? '清除时区' : 'Clear time zone'}
                </Button>
            </div>
        </EditSheet>
    );
}

function PortraitSheet({
    zh,
    identity,
    onApply,
    close,
}: {
    zh: boolean;
    identity: Identity;
    onApply: (patch: Partial<Identity>) => void;
    close: () => void;
}) {
    const [url, setUrl] = useState(identity.avatarUrl);
    const [color, setColor] = useState(identity.avatarColor);
    const dirty = url !== identity.avatarUrl || color !== identity.avatarColor;
    return (
        <EditSheet title={zh ? '编辑头像' : 'Edit photo'} zh={zh} dirty={dirty} busy={false} onClose={close}>
            <div className="id-content">
                <div className="id-portrait">
                    <UserAvatar name={nameOf(identity, zh)} avatarUrl={url} size="xl" color={color} />
                    <AvatarUpload zh={zh} disabled={false} personal onPick={(img) => setUrl(img.data)} />
                </div>
                {url ? (
                    <Button leftIcon={<Text size={16} />} onClick={() => setUrl(null)}>
                        {zh ? '改用文字头像' : 'Use initials'}
                    </Button>
                ) : (
                    <div className="id-colors" role="group" aria-label={zh ? '头像底色' : 'Avatar color'}>
                        {palette.map(([tone, label, token]) => (
                            <button
                                type="button"
                                key={tone}
                                aria-pressed={tone === color}
                                aria-label={zh ? label : tone}
                                onClick={() => setColor(tone)}
                            >
                                <span style={{ color: 'var(--' + token + ')' }}>
                                    {tone === color && <Check size={15} />}
                                </span>
                            </button>
                        ))}
                    </div>
                )}
                <span className="id-hint">
                    {zh ? '先预览，保存个人资料后才会对外更新。' : 'Preview only until you save your profile.'}
                </span>
            </div>
            <div className="id-actions">
                <Button variant="ghost" onClick={close}>
                    {zh ? '取消' : 'Cancel'}
                </Button>
                <Button
                    variant="primary"
                    disabled={!dirty}
                    onClick={() =>
                        onApply({
                            ...(url !== identity.avatarUrl ? { avatarUrl: url } : {}),
                            ...(color !== identity.avatarColor ? { avatarColor: color } : {}),
                        })
                    }
                >
                    {zh ? '使用此头像' : 'Use avatar'}
                </Button>
            </div>
        </EditSheet>
    );
}
function nameOf(p: Identity, zh: boolean) {
    return (
        [p.firstName.trim(), p.lastName.trim()].filter(Boolean).join(' ') ||
        p.username ||
        (zh ? '未设置名称' : 'Unnamed')
    );
}
export function IdentityEditor({ zh }: { zh: boolean }) {
    const { credentials } = useAuth();
    const account = useProfile();
    const meta = useProfileMetaStore((s) => s.meta);
    const email = useProfileMetaStore((s) => s.email);
    const load = useProfileMetaStore((s) => s.load);
    const upload = useProfileMetaStore((s) => s.uploadAvatar);
    const [device] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
    const base = makeIdentity(account, meta, device);
    const [draft, setDraft] = useState<Partial<Identity>>({});
    const value = { ...base, ...draft };
    const patch = identityPatch(base, draft);
    const pending = draft.avatarUrl?.startsWith('data:') ? draft.avatarUrl : null;
    const dirty = !!pending || Object.keys(patch).length > 0;
    const [sheet, setSheet] = useState<'photo' | 'zone' | null>(null);
    const [saving, setSaving] = useState(false);
    const [saved, setSaved] = useState(false);
    const [error, setError] = useState('');
    const [taken, setTaken] = useState<string | null>(null);
    const [now, setNow] = useState(() => new Date());
    const form = useRef<HTMLFormElement>(null);
    const blocker = useBlocker(
        ({ currentLocation, nextLocation }) =>
            (saving || dirty) && currentLocation.pathname !== nextLocation.pathname,
    );
    const handleError =
        handleIssue(value.username) === 'invalid'
            ? zh
                ? '请输入 3–64 位，以字母或数字开头，可用 _ . -'
                : 'Use 3–64 characters starting with a letter or digit. Use a–z, 0–9, _ . -'
            : taken === value.username
              ? zh
                  ? '用户名已被占用，请换一个。'
                  : 'This handle is taken. Try another.'
              : '';
    useEffect(() => {
        if (blocker.state === 'blocked' && !saving && !dirty && saved) blocker.proceed();
    }, [blocker, saving, dirty, saved]);
    useEffect(() => {
        void load();
    }, [load]);
    useEffect(() => {
        const timer = setInterval(() => setNow(new Date()), 30000);
        return () => clearInterval(timer);
    }, []);
    useEffect(() => {
        if (!dirty && !saving) return;
        const prevent = (e: BeforeUnloadEvent) => {
            e.preventDefault();
            e.returnValue = true;
        };
        window.addEventListener('beforeunload', prevent);
        return () => window.removeEventListener('beforeunload', prevent);
    }, [dirty, saving]);
    useEffect(() => {
        if (!saved) return;
        const timer = setTimeout(() => setSaved(false), 2400);
        return () => clearTimeout(timer);
    }, [saved]);
    const change = (next: Partial<Identity>) => {
        setDraft((prev) => {
            const copy = { ...prev, ...next };
            for (const k of Object.keys(next) as (keyof Identity)[]) if (next[k] === base[k]) delete copy[k];
            return copy;
        });
        setSaved(false);
        setError('');
        setSheet(null);
        if ('username' in next) setTaken(null);
    };
    const save = async (e: React.FormEvent) => {
        e.preventDefault();
        if (saving || !credentials || !dirty || handleError) return;
        setSaving(true);
        setError('');
        let fieldsSaved = false;
        try {
            if (Object.keys(patch).length) {
                const res = await updateProfile(credentials, patch);
                if (res.profileMeta !== undefined) useProfileMetaStore.setState({ meta: res.profileMeta });
                fieldsSaved = true;
                setDraft(pending ? { avatarUrl: pending } : {});
                await sync.refreshProfile();
            }
            if (pending) await upload(pending);
            setDraft({});
            setSaved(true);
        } catch (err) {
            if (err instanceof ProfileApiError && err.code === 'username_taken') setTaken(value.username);
            else if (err instanceof ProfileApiError && err.code === 'too_many_requests')
                setError(zh ? '请求过于频繁，请稍后重试。' : 'Too many requests. Try again later.');
            else if (fieldsSaved)
                setError(
                    pending
                        ? zh
                            ? '文字已保存，头像还未确认，请重试。'
                            : 'Profile saved. Retry the photo.'
                        : zh
                          ? '已保存，刷新资料失败。'
                          : 'Saved, but could not refresh.',
                );
            else
                setError(
                    zh ? '保存失败，修改已保留，请重试。' : 'Could not save. Your changes are here. Try again.',
                );
        } finally {
            setSaving(false);
        }
    };
    const status = statuses.find((s) => s[0] === value.statusKind)!;
    const id = useId();
    const tone = palette.find((p) => p[0] === value.avatarColor) || palette[0];
    return (
        <div className="pf-layout" data-identity-editor="">
            <aside className="pf-preview">
                <div className="pf-art" style={{ color: 'var(--' + tone[2] + ')' }} aria-hidden>
                    <svg viewBox="0 0 320 116" preserveAspectRatio="none">
                        {Array.from({ length: 29 }, (_, i) => (
                            <path
                                key={i}
                                d={
                                    'M-20 ' +
                                    (38 + i * 3.2) +
                                    ' C 120 ' +
                                    (-50 + i * 6.8) +
                                    ' 142 ' +
                                    (220 - i * 5) +
                                    ' 350 ' +
                                    (24 + i * 3.1)
                                }
                            />
                        ))}
                    </svg>
                </div>
                <div className="pf-preview-body">
                    <button
                        type="button"
                        className="pf-photo"
                        disabled={saving}
                        data-profile-avatar-btn
                        aria-label={zh ? '编辑头像' : 'Edit avatar'}
                        onClick={() => setSheet('photo')}
                    >
                        <UserAvatar
                            name={nameOf(value, zh)}
                            color={value.avatarColor}
                            avatarUrl={value.avatarUrl}
                            size="xl"
                        />
                        <span>
                            <Camera size={15} />
                        </span>
                    </button>
                    <h2>{nameOf(value, zh)}</h2>
                    {value.username && (
                        <div className="pf-handle">
                            <span>@{value.username}</span>
                            {!handleError && (
                                <CopyValue
                                    value={'@' + value.username}
                                    label={zh ? '复制用户名' : 'Copy handle'}
                                    zh={zh}
                                />
                            )}
                        </div>
                    )}
                    {value.title && <p>{value.title}</p>}
                    <div className="pf-state">
                        <i className={'vh-uav-dot--' + value.statusKind} />
                        {value.statusText || status[zh ? 1 : 2]}
                    </div>
                    {value.bio && <p className="pf-summary">{value.bio}</p>}
                    <div className="pf-lines">
                        {email && (
                            <div>
                                <Mail size={15} />
                                <span>{email}</span>
                            </div>
                        )}
                        {value.timezone && (
                            <div>
                                <Clock3 size={15} />
                                <span>
                                    {localTime(value.timezone, now)} · {value.timezone.replaceAll('_', ' ')}
                                </span>
                            </div>
                        )}
                    </div>
                </div>
            </aside>
            <form
                ref={form}
                className="pf-edit"
                onSubmit={save}
                onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing && (e.ctrlKey || e.metaKey)) {
                        e.preventDefault();
                        form.current?.requestSubmit();
                    }
                }}
            >
                <fieldset disabled={saving}>
                    <legend>{zh ? '基本信息' : 'Basics'}</legend>
                    <div className="pf-row">
                        <Input
                            label={zh ? '显示名' : 'Display name'}
                            autoComplete="given-name"
                            data-profile-first-name
                            maxLength={80}
                            value={value.firstName}
                            onChange={(e) => change({ firstName: e.target.value })}
                        />
                        <Input
                            label={zh ? '姓氏（选填）' : 'Last name (optional)'}
                            autoComplete="family-name"
                            maxLength={80}
                            value={value.lastName}
                            onChange={(e) => change({ lastName: e.target.value })}
                        />
                    </div>
                    <div className="pf-row">
                        <Input
                            label={zh ? '公开用户名' : 'Public handle'}
                            leftIcon={<AtSign size={15} />}
                            maxLength={64}
                            autoCapitalize="none"
                            autoComplete="off"
                            spellCheck={false}
                            hint={zh ? '用于搜索和提及，不影响登录。' : 'For mentions, separate from your login.'}
                            error={handleError}
                            value={value.username}
                            onChange={(e) => change({ username: e.target.value.replace(/^@/, '').toLowerCase() })}
                        />
                        <Input
                            label={zh ? '职位' : 'Title'}
                            data-profile-title
                            maxLength={64}
                            value={value.title}
                            onChange={(e) => change({ title: e.target.value })}
                        />
                    </div>
                    <label className="id-bio">
                        <span>
                            {zh ? '个人简介' : 'Bio'} <small>{value.bio.length} / 280</small>
                        </span>
                        <textarea
                            rows={3}
                            data-profile-bio
                            maxLength={280}
                            value={value.bio}
                            onChange={(e) => change({ bio: e.target.value })}
                        />
                    </label>
                </fieldset>
                <fieldset disabled={saving}>
                    <legend>{zh ? '状态与时区' : 'Status & time zone'}</legend>
                    <div className="pf-presence" role="group" aria-label={zh ? '当前状态' : 'Status'}>
                        {statuses.map(([kind, cn, en]) => (
                            <button
                                type="button"
                                key={kind}
                                aria-pressed={value.statusKind === kind}
                                data-profile-status={kind}
                                onClick={() => change({ statusKind: kind })}
                            >
                                <i className={'vh-uav-dot--' + kind} />
                                {zh ? cn : en}
                            </button>
                        ))}
                    </div>
                    <div className="pf-row">
                        <Input
                            label={zh ? '状态说明' : 'Status message'}
                            value={value.statusText}
                            maxLength={80}
                            data-profile-status-text
                            placeholder={zh ? '例如，下午两点后回复' : 'e.g. Back after 2pm'}
                            onChange={(e) => change({ statusText: e.target.value })}
                            rightSlot={
                                value.statusText && (
                                    <button
                                        type="button"
                                        className="id-ghost"
                                        aria-label={zh ? '清空状态说明' : 'Clear message'}
                                        onClick={() => change({ statusText: '' })}
                                    >
                                        <X size={13} />
                                    </button>
                                )
                            }
                        />
                        <div className="vh-field">
                            <span className="vh-field__label" id={id}>
                                {zh ? '时区' : 'Time zone'}
                            </span>
                            <button
                                type="button"
                                className="pf-zone-btn"
                                aria-labelledby={id + ' ' + id + '-zone'}
                                onClick={() => setSheet('zone')}
                            >
                                <Globe2 size={15} />
                                <span id={id + '-zone'}>
                                    {value.timezone || (zh ? '选择时区' : 'Choose time zone')}
                                </span>
                                <ChevronDown size={15} />
                            </button>
                        </div>
                    </div>
                </fieldset>
                <footer className="pf-commit">
                    {error && (
                        <span className="id-error" role="alert">
                            {error}
                        </span>
                    )}
                    <span role="status">
                        {saved ? (
                            <>
                                <Check size={16} className="id-tick" />
                                {zh ? '已保存' : 'Saved'}
                            </>
                        ) : dirty ? (
                            zh ? (
                                '有未保存的修改'
                            ) : (
                                'Unsaved changes'
                            )
                        ) : null}
                    </span>
                    {dirty && (
                        <Button
                            type="button"
                            variant="ghost"
                            disabled={saving}
                            onClick={() => {
                                setDraft({});
                                setError('');
                                setTaken(null);
                            }}
                        >
                            {zh ? '还原' : 'Revert'}
                        </Button>
                    )}
                    <Button
                        type="submit"
                        variant="primary"
                        loading={saving}
                        disabled={!dirty || !!handleError || !credentials}
                        data-profile-save
                    >
                        {zh ? '保存修改' : 'Save changes'}
                    </Button>
                </footer>
            </form>
            {sheet === 'photo' && (
                <PortraitSheet zh={zh} identity={value} onApply={change} close={() => setSheet(null)} />
            )}
            {sheet === 'zone' && (
                <ZonePicker
                    zh={zh}
                    current={value.timezone}
                    device={device}
                    now={now}
                    onChange={(timezone) => change({ timezone })}
                    close={() => setSheet(null)}
                />
            )}
            {blocker.state === 'blocked' && (
                <EditSheet
                    zh={zh}
                    title={
                        saving
                            ? zh
                                ? '正在保存'
                                : 'Saving'
                            : zh
                              ? '放弃尚未保存的修改？'
                              : 'Discard unsaved changes?'
                    }
                    busy={false}
                    dirty={false}
                    onClose={blocker.reset}
                >
                    <div className="id-actions">
                        <Button onClick={blocker.reset}>{zh ? '继续编辑' : 'Keep editing'}</Button>
                        <Button
                            variant="danger"
                            disabled={saving}
                            onKeyDown={blockDestructiveEnter}
                            onClick={blocker.proceed}
                        >
                            {zh ? '放弃并离开' : 'Discard and leave'}
                        </Button>
                    </div>
                </EditSheet>
            )}
        </div>
    );
}
