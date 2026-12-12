import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Building2, CheckCircle2, Mail, ShieldCheck } from 'lucide-react';
import type { OrgJoinPreviewView } from '@slopus/happy-wire';
import { useTranslation } from '@/i18n/useTranslation';
import { apiOrgs, OrgApiError } from '@/sync/apiOrgs';
import { Button, Input, Spinner, toast } from '@/ui';
import { useWorkspaceStore } from '@/sync/workspaceStore';
import { orgCopy } from './orgCopy';
import './orgs.css';

export function OrgJoinScreen() {
    const { slug = '' } = useParams();
    const [searchParams] = useSearchParams();
    const inviteCode = searchParams.get('invite') ?? undefined;
    const navigate = useNavigate();
    const { lang } = useTranslation();
    const c = orgCopy(lang);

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
            setLoadError(err instanceof OrgApiError && err.status === 404 ? c.joinNotFound : c.joinLoadFailed);
        } finally {
            setLoading(false);
        }
    }, [slug, inviteCode, c.joinNotFound, c.joinLoadFailed]);

    useEffect(() => {
        void loadPreview();
    }, [loadPreview]);

    const doJoin = async (payload: Parameters<typeof apiOrgs.joinOrg>[1]) => {
        if (!slug || busy) return;
        setBusy(true);
        setErrorMsg(null);
        try {
            const { org } = await apiOrgs.joinOrg(slug, payload);
            // Membership changed even if the workspace list was loaded before the invitation.
            const workspace = useWorkspaceStore.getState();
            void workspace.loadOrgs();
            workspace.selectOrg(org.slug);
            navigate(`/org/${encodeURIComponent(org.slug)}`, { replace: true, state: { joinedOrgId: org.id } });
        } catch (err) {
            if (err instanceof OrgApiError) {
                if (err.code === 'email_owned_by_empty_account') {
                    setReclaimPrompt(true);
                    setErrorMsg(c.joinEmptyConflict);
                } else if (err.code === 'email_owned_by_active_account' || err.code === 'email_already_claimed') {
                    setErrorMsg(c.joinActiveConflict);
                } else if (err.code === 'email_domain_not_allowed') {
                    setErrorMsg(c.zh
                        ? `请使用允许的企业邮箱域名（${preview?.org.domains.map(d => `@${d}`).join(' / ') || ''}）。`
                        : `Use an allowed company email domain (${preview?.org.domains.map(d => `@${d}`).join(' / ') || ''}).`);
                } else if (err.code === 'invalid_verification_code') {
                    setErrorMsg(c.zh ? '验证码错误或已过期，请重新获取。' : 'Invalid or expired verification code.');
                } else {
                    setErrorMsg(c.zh ? `加入失败：${err.code}` : `Join failed: ${err.code}`);
                }
            } else {
                setErrorMsg(c.zh ? '加入失败，请稍后重试。' : 'Join failed. Please try again.');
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
            toast.success(c.zh ? `验证码已发送至 ${trimmed}` : `Verification code sent to ${trimmed}`);
        } catch (err) {
            setErrorMsg(err instanceof OrgApiError ? err.code : (c.zh ? '发送验证码失败' : 'Failed to send code'));
        } finally {
            setBusy(false);
        }
    };

    if (loading) {
        return (
            <div className="org-page">
                <div className="org-page-inner"><div className="org-center-spinner"><Spinner /></div></div>
            </div>
        );
    }

    if (loadError || !preview) {
        return (
            <div className="org-page">
                <div className="org-page-inner">
                    <div className="org-card org-join-card">
                        <div className="org-title">{c.zh ? '无法加入组织' : 'Cannot join organization'}</div>
                        <div className="org-muted">{loadError ?? c.joinNotFound}</div>
                        <Button variant="secondary" onClick={() => navigate('/orgs')}>{c.orgsTitle}</Button>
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
                            <h1 className="org-title">{c.joinTitle(org.name)}</h1>
                            <div className="org-subtitle">
                                @{org.slug} · {c.membersCount(org.memberCount)}
                                {org.domains.length > 0 ? ` · ${org.domains.map(d => `@${d}`).join(', ')}` : ''}
                            </div>
                        </div>
                    </div>

                    {org.description && <div className="org-muted">{org.description}</div>}

                    <div className="org-banner">
                        <div className="org-row-title" style={{ fontWeight: 600, marginBottom: 4 }}>
                            <ShieldCheck size={15} /> {c.joinPrivacyTitle}
                        </div>
                        {c.joinPrivacyBody}
                    </div>

                    {errorMsg && <div className="org-banner org-banner--danger">{errorMsg}</div>}

                    {preview.alreadyMember ? (
                        <div className="org-stack">
                            <div className="org-card-row">
                                <span className="org-row-title">
                                    <CheckCircle2 size={16} /> {c.joinAlreadyMember(org.name, preview.memberRole ?? 'member')}
                                </span>
                            </div>
                            <Button onClick={() => navigate(`/org/${encodeURIComponent(org.slug)}`)}>{c.joinEnterHub}</Button>
                        </div>
                    ) : preview.inviteValid && inviteCode ? (
                        <Button onClick={() => doJoin({ inviteCode })} disabled={busy}>
                            {busy ? c.joinJoining : c.joinViaInvite(org.name)}
                        </Button>
                    ) : preview.eligibleVerifiedEmail && !preview.verifiedEmailConflict ? (
                        <Button onClick={() => doJoin({})} disabled={busy}>
                            {busy ? c.joinJoining : c.joinOneClick(preview.eligibleVerifiedEmail)}
                        </Button>
                    ) : (
                        <div className="org-stack">
                            <div className="org-field">
                                <label className="org-field-label">{c.joinVerifyEmailLabel(org.domains)}</label>
                                <div className="org-composer-row">
                                    <Input
                                        type="email"
                                        placeholder={org.domains[0] ? `name@${org.domains[0]}` : 'name@company.com'}
                                        value={email}
                                        onChange={(e) => setEmail(e.target.value)}
                                        disabled={busy}
                                    />
                                    <Button variant="secondary" onClick={sendOtp} disabled={busy || !email.trim()}>
                                        <Mail size={14} /> {challengeId ? c.joinResendCode : c.joinSendCode}
                                    </Button>
                                </div>
                            </div>

                            {challengeId && (
                                <div className="org-field">
                                    <label className="org-field-label">{c.joinCodeLabel}</label>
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
                                            {c.joinVerifyBtn}
                                        </Button>
                                    </div>
                                </div>
                            )}

                            {reclaimPrompt && challengeId && (
                                <Button
                                    onClick={() => doJoin({ email: email.trim(), challengeId, code: code.trim(), reclaimEmpty: true })}
                                    disabled={busy}
                                >
                                    {c.joinReclaimBtn(org.name)}
                                </Button>
                            )}
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}
