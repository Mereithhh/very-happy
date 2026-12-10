import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Building2, CheckCircle2, Mail, ShieldCheck } from 'lucide-react';
import type { OrgJoinPreviewView } from '@slopus/happy-wire';
import { apiOrgs, OrgApiError } from '@/sync/apiOrgs';
import { Button, Input, Spinner, toast } from '@/ui';
import './orgs.css';

export function OrgJoinScreen() {
    const { slug = '' } = useParams();
    const [searchParams] = useSearchParams();
    const inviteCode = searchParams.get('invite') ?? undefined;
    const navigate = useNavigate();

    const [preview, setPreview] = useState<OrgJoinPreviewView | null>(null);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState<string | null>(null);

    const [email, setEmail] = useState('');
    const [challengeId, setChallengeId] = useState<string | null>(null);
    const [code, setCode] = useState('');
    const [busy, setBusy] = useState(false);
    const [reclaimPrompt, setReclaimPrompt] = useState(false);
    const [errorMsg, setErrorMsg] = useState<string | null>(null);

    const loadPreview = useCallback(async () => {
        if (!slug) return;
        setLoading(true);
        setLoadError(null);
        try {
            const res = await apiOrgs.previewJoin(slug, inviteCode);
            setPreview(res);
        } catch (err) {
            setLoadError(err instanceof OrgApiError && err.status === 404 ? '未找到该组织，请检查链接。' : '加载组织信息失败。');
        } finally {
            setLoading(false);
        }
    }, [slug, inviteCode]);

    useEffect(() => {
        void loadPreview();
    }, [loadPreview]);

    const doJoin = async (payload: Parameters<typeof apiOrgs.joinOrg>[1]) => {
        if (!slug || busy) return;
        setBusy(true);
        setErrorMsg(null);
        try {
            const { org } = await apiOrgs.joinOrg(slug, payload);
            toast.success(`已加入 ${org.name}`);
            navigate(`/org/${encodeURIComponent(org.slug)}`, { replace: true });
        } catch (err) {
            if (err instanceof OrgApiError) {
                if (err.code === 'email_owned_by_empty_account') {
                    setReclaimPrompt(true);
                    setErrorMsg('该企业邮箱曾注册过一个空账号（0 台机器、0 条会话）。确认后会将该邮箱认领到你当前账号并加入组织。');
                } else if (err.code === 'email_owned_by_active_account' || err.code === 'email_already_claimed') {
                    setErrorMsg('该企业邮箱已绑定另一个有活跃数据的 Very Happy 账号。为防数据混淆不自动合并，请直接用该邮箱登录，或联系组织管理员处理。');
                } else if (err.code === 'email_domain_not_allowed') {
                    setErrorMsg(`请使用允许的企业邮箱域名（${preview?.org.domains.map(d => `@${d}`).join(' / ') || ''}）。`);
                } else if (err.code === 'invalid_verification_code') {
                    setErrorMsg('验证码错误或已过期，请重新获取。');
                } else {
                    setErrorMsg(`加入失败：${err.code}`);
                }
            } else {
                setErrorMsg('加入失败，请稍后重试。');
            }
        } finally {
            setBusy(false);
        }
    };

    const sendOtp = async () => {
        const trimmed = email.trim();
        if (!trimmed || busy) return;
        setBusy(true);
        setErrorMsg(null);
        setReclaimPrompt(false);
        try {
            const res = await apiOrgs.sendVerificationCode(trimmed);
            setChallengeId(res.challengeId);
            toast.success(`验证码已发送至 ${trimmed}`);
        } catch (err) {
            setErrorMsg(err instanceof OrgApiError ? `发送验证码失败：${err.code}` : '发送验证码失败');
        } finally {
            setBusy(false);
        }
    };

    if (loading) {
        return (
            <div className="org-page">
                <div className="org-page-inner" style={{ alignItems: 'center', paddingTop: 64 }}>
                    <Spinner />
                </div>
            </div>
        );
    }

    if (loadError || !preview) {
        return (
            <div className="org-page">
                <div className="org-page-inner">
                    <div className="org-card org-join-card">
                        <div className="org-title">无法加入组织</div>
                        <div className="org-muted">{loadError ?? '组织不存在'}</div>
                        <Button variant="secondary" onClick={() => navigate('/orgs')}>返回组织列表</Button>
                    </div>
                </div>
            </div>
        );
    }

    const { org } = preview;

    return (
        <div className="org-page">
            <div className="org-page-inner">
                <div className="org-card org-join-card">
                    <div className="org-header-left">
                        <Building2 size={24} />
                        <div>
                            <h1 className="org-title">加入 {org.name}</h1>
                            <div className="org-subtitle">
                                @{org.slug} · {org.memberCount} 位成员
                                {org.domains.length > 0 ? ` · ${org.domains.map(d => `@${d}`).join(', ')}` : ''}
                            </div>
                        </div>
                    </div>

                    {org.description && <div className="org-muted">{org.description}</div>}

                    <div className="org-banner">
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, marginBottom: 4 }}>
                            <ShieldCheck size={15} /> 个人账号原地认领，数据完全隔离
                        </div>
                        你的个人会话、已连接机器、私有项目和密钥不会自动共享给组织，运行中的 Agent 也不会中断。只有你主动分享的会话或注册到组织的 Agent 才会对同事可见。
                    </div>

                    {errorMsg && <div className="org-banner org-banner--danger">{errorMsg}</div>}

                    {preview.alreadyMember ? (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                            <div className="org-card-row">
                                <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                    <CheckCircle2 size={16} /> 你已经是 {org.name} 成员（{preview.memberRole}）
                                </span>
                            </div>
                            <Button onClick={() => navigate(`/org/${encodeURIComponent(org.slug)}`)}>进入组织协作空间</Button>
                        </div>
                    ) : preview.inviteValid && inviteCode ? (
                        <Button onClick={() => doJoin({ inviteCode })} disabled={busy}>
                            {busy ? '加入中…' : `使用邀请链接加入 ${org.name}`}
                        </Button>
                    ) : preview.eligibleVerifiedEmail && !preview.verifiedEmailConflict ? (
                        <Button onClick={() => doJoin({})} disabled={busy}>
                            {busy ? '加入中…' : `使用已验证邮箱 ${preview.eligibleVerifiedEmail} 一键加入`}
                        </Button>
                    ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                            <div className="org-field">
                                <label className="org-field-label">
                                    验证企业邮箱（{org.domains.length > 0 ? org.domains.map(d => `@${d}`).join(' / ') : '输入工作邮箱'}）
                                </label>
                                <div className="org-composer-row">
                                    <Input
                                        type="email"
                                        placeholder={org.domains[0] ? `name@${org.domains[0]}` : 'name@company.com'}
                                        value={email}
                                        onChange={(e) => setEmail(e.target.value)}
                                        disabled={busy}
                                    />
                                    <Button variant="secondary" onClick={sendOtp} disabled={busy || !email.trim()}>
                                        <Mail size={14} /> {challengeId ? '重发' : '发送验证码'}
                                    </Button>
                                </div>
                            </div>

                            {challengeId && (
                                <div className="org-field">
                                    <label className="org-field-label">输入 6 位邮箱验证码</label>
                                    <div className="org-composer-row">
                                        <Input
                                            placeholder="123456"
                                            value={code}
                                            onChange={(e) => setCode(e.target.value)}
                                            disabled={busy}
                                        />
                                        <Button
                                            onClick={() => doJoin({ email: email.trim(), challengeId, code: code.trim(), reclaimEmpty: false })}
                                            disabled={busy || code.trim().length < 4}
                                        >
                                            验证并加入
                                        </Button>
                                    </div>
                                </div>
                            )}

                            {reclaimPrompt && challengeId && (
                                <Button
                                    onClick={() => doJoin({ email: email.trim(), challengeId, code: code.trim(), reclaimEmpty: true })}
                                    disabled={busy}
                                >
                                    确认认领空账号邮箱并加入 {org.name}
                                </Button>
                            )}
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}
