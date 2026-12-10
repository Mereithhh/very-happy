import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Bot, Building2, Copy, MessageSquare, Plus, Users } from 'lucide-react';
import type { OrgSummaryView } from '@slopus/happy-wire';
import { BackButton } from '@/app/BackButton';
import { apiOrgs, OrgApiError } from '@/sync/apiOrgs';
import { Button, EmptyState, Input, Spinner, toast } from '@/ui';
import './orgs.css';

export function OrgsListScreen() {
    const navigate = useNavigate();
    const [orgs, setOrgs] = useState<OrgSummaryView[]>([]);
    const [loading, setLoading] = useState(true);
    const [unsupported, setUnsupported] = useState(false);

    const [showCreate, setShowCreate] = useState(false);
    const [name, setName] = useState('');
    const [slug, setSlug] = useState('');
    const [domain, setDomain] = useState('');
    const [description, setDescription] = useState('');
    const [creating, setCreating] = useState(false);

    const load = useCallback(async () => {
        setLoading(true);
        try {
            const res = await apiOrgs.listOrgs();
            setOrgs(res.orgs);
            setUnsupported(false);
        } catch (err) {
            if (err instanceof OrgApiError && err.status === 404) {
                setUnsupported(true);
            } else {
                toast.error('加载组织列表失败');
            }
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        void load();
    }, [load]);

    const handleCreate = async () => {
        const cleanSlug = slug.trim().toLowerCase().replace(/[^a-z0-9-]/g, '-');
        if (!name.trim() || !cleanSlug || creating) return;
        setCreating(true);
        try {
            const domains = domain.trim() ? domain.split(',').map(s => s.trim().toLowerCase()).filter(Boolean) : [];
            const { org } = await apiOrgs.createOrg({
                name: name.trim(),
                slug: cleanSlug,
                description: description.trim() || undefined,
                domains,
            });
            toast.success(`已创建组织 ${org.name}`);
            setShowCreate(false);
            setName('');
            setSlug('');
            setDomain('');
            setDescription('');
            navigate(`/org/${encodeURIComponent(org.slug)}`);
        } catch (err) {
            toast.error(err instanceof OrgApiError ? `创建失败：${err.code}` : '创建组织失败');
        } finally {
            setCreating(false);
        }
    };

    const copyJoinLink = (orgSlug: string) => {
        const url = `${window.location.origin}/join/${orgSlug}`;
        void navigator.clipboard?.writeText(url);
        toast.success(`已复制加入链接：${url}`);
    };

    return (
        <div className="org-page">
            <div className="org-page-inner">
                <div className="org-header">
                    <div className="org-header-left">
                        <BackButton />
                        <div>
                            <h1 className="org-title">组织协作</h1>
                            <div className="org-subtitle">组织成员通讯录、共享上下文、命名 Agent 与人 × Agent 混合群聊</div>
                        </div>
                    </div>
                    {!unsupported && (
                        <Button size="sm" onClick={() => setShowCreate(v => !v)}>
                            <Plus size={14} /> 创建组织
                        </Button>
                    )}
                </div>

                {showCreate && (
                    <div className="org-card">
                        <div className="org-field-label">创建新组织</div>
                        <div className="org-form-grid">
                            <div className="org-field">
                                <label className="org-field-label">组织名称</label>
                                <Input
                                    placeholder="Acme"
                                    value={name}
                                    onChange={(e) => {
                                        const v = e.target.value;
                                        setName(v);
                                        if (!slug) setSlug(v.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''));
                                    }}
                                />
                            </div>
                            <div className="org-field">
                                <label className="org-field-label">组织标识（加入链接 /join/slug）</label>
                                <Input placeholder="acme" value={slug} onChange={(e) => setSlug(e.target.value)} />
                            </div>
                            <div className="org-field">
                                <label className="org-field-label">企业邮箱域名（可选，逗号分隔）</label>
                                <Input placeholder="acme.com" value={domain} onChange={(e) => setDomain(e.target.value)} />
                            </div>
                            <div className="org-field">
                                <label className="org-field-label">简介（可选）</label>
                                <Input placeholder="Acme 工程与研发团队" value={description} onChange={(e) => setDescription(e.target.value)} />
                            </div>
                        </div>
                        <div className="org-actions">
                            <Button onClick={handleCreate} disabled={creating || !name.trim() || !slug.trim()}>
                                {creating ? '创建中…' : '确认创建'}
                            </Button>
                            <Button variant="ghost" onClick={() => setShowCreate(false)}>取消</Button>
                        </div>
                    </div>
                )}

                {loading ? (
                    <div style={{ padding: 48, display: 'flex', justifyContent: 'center' }}><Spinner /></div>
                ) : unsupported ? (
                    <EmptyState
                        icon={<Building2 size={28} />}
                        title="当前服务端尚未启用组织协作"
                        description="升级 Very Happy Server 后即可使用组织认领、全局上下文与混合协作群。"
                    />
                ) : orgs.length === 0 ? (
                    <EmptyState
                        icon={<Building2 size={28} />}
                        title="还没有加入任何组织"
                        description="创建一个组织，或打开同事分享的 /join/<slug> 链接原地认领加入。"
                    />
                ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                        {orgs.map((org) => (
                            <div key={org.id} className="org-card">
                                <div className="org-header">
                                    <button
                                        type="button"
                                        className="org-card-row org-card-row--clickable"
                                        style={{ flex: 1, background: 'transparent', padding: 0 }}
                                        onClick={() => navigate(`/org/${encodeURIComponent(org.slug)}`)}
                                    >
                                        <div>
                                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                                <Building2 size={18} />
                                                <span style={{ fontSize: 16, fontWeight: 600 }}>{org.name}</span>
                                                <span className="org-badge">@{org.slug}</span>
                                                <span className="org-badge">{org.role}</span>
                                            </div>
                                            {org.description && <div className="org-subtitle">{org.description}</div>}
                                            <div className="org-actions" style={{ marginTop: 8 }}>
                                                <span className="org-muted"><Users size={12} /> {org.memberCount} 成员</span>
                                                <span className="org-muted"><Bot size={12} /> {org.agentCount} Agent</span>
                                                <span className="org-muted"><MessageSquare size={12} /> {org.roomCount} 群聊</span>
                                            </div>
                                        </div>
                                    </button>
                                    <div className="org-actions">
                                        <Button variant="secondary" size="sm" onClick={() => copyJoinLink(org.slug)}>
                                            <Copy size={13} /> 复制加入链接
                                        </Button>
                                        <Button size="sm" onClick={() => navigate(`/org/${encodeURIComponent(org.slug)}`)}>
                                            进入
                                        </Button>
                                    </div>
                                </div>
                            </div>
                        ))}
                    </div>
                )}
            </div>
        </div>
    );
}
