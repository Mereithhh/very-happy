import { useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { Bot, Building2, ExternalLink, Laptop, Shield } from 'lucide-react';
import { BackButton } from '@/app/BackButton';
import { useTranslation } from '@/i18n/useTranslation';
import { useAllMachines, useProfile } from '@/sync/storage';
import { useWorkspaceStore } from '@/sync/workspaceStore';
import { Button } from '@/ui/Button';
import { IdentityEditor } from './IdentityEditor';
import './profile.css';

export function ProfileScreen() {
    const { lang } = useTranslation();
    const zh = lang.toLowerCase().startsWith('zh');
    const navigate = useNavigate();
    const profile = useProfile();
    const machines = useAllMachines({ includeOffline: true });
    const orgs = useWorkspaceStore((s) => s.orgs);
    const agentsByOrgId = useWorkspaceStore((s) => s.agentsByOrgId);
    const loadOrgs = useWorkspaceStore((s) => s.loadOrgs);

    useEffect(() => {
        if (orgs.length === 0) void loadOrgs();
    }, [orgs.length, loadOrgs]);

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

    return (
        <div className="pf-page" data-profile-screen>
            <div className="pf-inner">
                <header className="pf-header">
                    <div className="pf-header-left">
                        <BackButton />
                        <div>
                            <h1 className="pf-page-title">{zh ? '个人资料' : 'Profile'}</h1>
                            <div className="pf-page-sub">
                                {zh ? '管理你的名片、在线状态与工作设备' : 'Manage your profile, availability, and devices'}
                            </div>
                        </div>
                    </div>
                    <Button variant="ghost" size="sm" onClick={() => navigate('/settings/account')}>
                        <Shield size={14} /> {zh ? '账号与安全' : 'Account'}
                    </Button>
                </header>

                <IdentityEditor key={profile.id} zh={zh} />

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
