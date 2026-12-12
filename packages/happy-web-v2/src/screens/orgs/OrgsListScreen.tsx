import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Bot, Building2, Copy, MessageSquare, Plus, Users } from 'lucide-react';
import type { OrgSummaryView } from '@slopus/happy-wire';
import { BackButton } from '@/app/BackButton';
import { useTranslation } from '@/i18n/useTranslation';
import { apiOrgs, OrgApiError, setOrgUnreadTotal } from '@/sync/apiOrgs';
import { useWorkspaceStore } from '@/sync/workspaceStore';
import { Button, EmptyState, Input, Spinner, toast } from '@/ui';
import { orgCopy } from './orgCopy';
import './orgs.css';

export function OrgsListScreen() {
    const navigate = useNavigate();
    const [searchParams] = useSearchParams();
    const { lang } = useTranslation();
    const c = orgCopy(lang);

    const openingRooms = searchParams.get('open') === 'rooms';
    const [orgs, setOrgs] = useState<OrgSummaryView[]>([]);
    const [canCreate, setCanCreate] = useState(false);
    const [loading, setLoading] = useState(true);
    const [unsupported, setUnsupported] = useState(false);

    const [showCreate, setShowCreate] = useState(() => searchParams.get('new') === '1');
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
            setCanCreate(res.canCreateOrg === true);
            if (typeof res.unreadTotal === 'number') setOrgUnreadTotal(res.unreadTotal);
            setUnsupported(false);
        } catch (err) {
            if (err instanceof OrgApiError && err.status === 404) {
                setUnsupported(true);
            } else {
                toast.error(c.zh ? '加载组织列表失败' : 'Failed to load organizations');
            }
        } finally {
            setLoading(false);
        }
    }, [c.zh]);

    useEffect(() => {
        void load();
    }, [load]);

    useEffect(() => {
        if (openingRooms && orgs.length === 1) {
            navigate(`/org/${encodeURIComponent(orgs[0].slug)}/rooms`, { replace: true });
        }
    }, [openingRooms, orgs, navigate]);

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
            toast.success(c.zh ? `已创建组织 ${org.name}` : `Created ${org.name}`);
            setShowCreate(false);
            setName('');
            setSlug('');
            setDomain('');
            setDescription('');
            void useWorkspaceStore.getState().loadOrgs();
            useWorkspaceStore.getState().selectOrg(org.slug);
            navigate(`/org/${encodeURIComponent(org.slug)}`);
        } catch (err) {
            if (err instanceof OrgApiError && err.code === 'public_email_domain_not_allowed') {
                toast.error(c.zh ? '不能将公共邮箱域名（如 gmail.com）设为企业域名' : 'Public email domains cannot be registered as org domains');
            } else if (err instanceof OrgApiError && err.code === 'org_creation_admin_only') {
                toast.error(c.zh ? '当前仅实例管理员可创建组织' : 'Only instance admins can create organizations');
            } else {
                toast.error(err instanceof OrgApiError ? err.code : (c.zh ? '创建组织失败' : 'Failed to create organization'));
            }
        } finally {
            setCreating(false);
        }
    };

    const copyJoinLink = (orgSlug: string) => {
        const url = `${window.location.origin}/join/${orgSlug}`;
        void navigator.clipboard?.writeText(url);
        toast.success(c.copiedJoinLink(url));
    };

    return (
        <div className="org-page">
            <div className="org-page-inner">
                <div className="org-header">
                    <div className="org-header-left">
                        <BackButton />
                        <div>
                            <h1 className="org-title">{openingRooms ? (c.zh ? '选择组织打开群聊' : 'Choose a workspace for chat') : c.orgsTitle}</h1>
                            <div className="org-subtitle">{c.orgsSubtitle}</div>
                        </div>
                    </div>
                    {!unsupported && canCreate && (
                        <Button size="sm" onClick={() => setShowCreate(v => !v)}>
                            <Plus size={14} /> {c.createOrg}
                        </Button>
                    )}
                </div>

                {showCreate && canCreate && (
                    <div className="org-card">
                        <div className="org-field-label">{c.createOrgHeading}</div>
                        <div className="org-form-grid">
                            <div className="org-field">
                                <label className="org-field-label">{c.orgNameLabel}</label>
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
                                <label className="org-field-label">{c.orgSlugLabel}</label>
                                <Input placeholder="acme" value={slug} onChange={(e) => setSlug(e.target.value)} />
                            </div>
                            <div className="org-field">
                                <label className="org-field-label">{c.orgDomainsLabel}</label>
                                <Input placeholder="acme.example" value={domain} onChange={(e) => setDomain(e.target.value)} />
                            </div>
                            <div className="org-field">
                                <label className="org-field-label">{c.orgDescLabel}</label>
                                <Input placeholder={c.zh ? '工程与研发团队' : 'Engineering & R&D'} value={description} onChange={(e) => setDescription(e.target.value)} />
                            </div>
                        </div>
                        <div className="org-actions">
                            <Button onClick={handleCreate} disabled={creating || !name.trim() || !slug.trim()}>
                                {creating ? c.creating : c.confirmCreate}
                            </Button>
                            <Button variant="ghost" onClick={() => setShowCreate(false)}>{c.cancel}</Button>
                        </div>
                    </div>
                )}

                {loading ? (
                    <div className="org-center-spinner"><Spinner /></div>
                ) : unsupported ? (
                    <EmptyState icon={<Building2 size={28} />} title={c.unsupportedTitle} description={c.unsupportedDesc} />
                ) : orgs.length === 0 ? (
                    <EmptyState icon={<Building2 size={28} />} title={c.noOrgsTitle} description={c.noOrgsDesc} />
                ) : (
                    <div className="org-stack">
                        {orgs.map((org) => (
                            <div key={org.id} className="org-card">
                                <div className="org-header">
                                    <button
                                        type="button"
                                        className="org-card-row org-card-row--clickable"
                                        style={{ flex: '1 1 240px', minWidth: 0, background: 'transparent', padding: 0 }}
                                        onClick={() => navigate(`/org/${encodeURIComponent(org.slug)}${openingRooms ? '/rooms' : ''}`)}
                                    >
                                        <div>
                                            <div className="org-row-title">
                                                <Building2 size={18} />
                                                <span style={{ fontSize: 16, fontWeight: 600 }}>{org.name}</span>
                                                <span className="org-badge">@{org.slug}</span>
                                                <span className="org-badge">{org.role}</span>
                                                {(org.unreadCount ?? 0) > 0 && (
                                                    <span className="org-badge org-badge--danger">{c.unreadBadge(org.unreadCount!)}</span>
                                                )}
                                            </div>
                                            {org.description && <div className="org-subtitle">{org.description}</div>}
                                            <div className="org-actions" style={{ marginTop: 8 }}>
                                                <span className="org-muted"><Users size={12} /> {c.membersCount(org.memberCount)}</span>
                                                <span className="org-muted"><Bot size={12} /> {c.agentsCount(org.agentCount)}</span>
                                                <span className="org-muted"><MessageSquare size={12} /> {c.roomsCount(org.roomCount)}</span>
                                            </div>
                                        </div>
                                    </button>
                                    <div className="org-actions">
                                        <Button variant="secondary" size="sm" onClick={() => copyJoinLink(org.slug)}>
                                            <Copy size={13} /> {c.copyJoinLink}
                                        </Button>
                                        <Button size="sm" onClick={() => navigate(`/org/${encodeURIComponent(org.slug)}${openingRooms ? '/rooms' : ''}`)}>
                                            {openingRooms ? (c.zh ? '打开群聊' : 'Open rooms') : c.enter}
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
