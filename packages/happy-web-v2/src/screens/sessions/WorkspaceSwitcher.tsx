import { Building2, Check, ChevronDown, Plus, User } from 'lucide-react';
import type { OrgSummaryView } from '@slopus/happy-wire';
import { ActionDropdownMenu, type MenuItemDef } from '@/ui';
import { BrandEnvBadge, BrandIcon } from '@/ui/BrandMark';
import { BRAND } from '@/app/brand';
import { useTranslation } from '@/i18n/useTranslation';
import type { ActiveWorkspace } from '@/sync/workspaceStore';

interface WorkspaceSwitcherProps {
    activeWorkspace: ActiveWorkspace;
    orgs: readonly OrgSummaryView[];
    orgsSupported: boolean;
    canCreateOrg: boolean;
    orgAttention: number;
    onSelectPersonal: () => void;
    onSelectOrg: (slug: string) => void;
    onOpenOrgsList: () => void;
    onCreateOrg: () => void;
    onOpenHelp: () => void;
}

/**
 * B-1036: Top-left Workspace Switcher replacing the static brand button when
 * Organizations are enabled (at least one joined org or instance admin).
 * Solo users on personal-only instances keep the clean classic brand header.
 */
export function WorkspaceSwitcher({
    activeWorkspace,
    orgs,
    orgsSupported,
    canCreateOrg,
    orgAttention,
    onSelectPersonal,
    onSelectOrg,
    onOpenOrgsList,
    onCreateOrg,
    onOpenHelp,
}: WorkspaceSwitcherProps) {
    const { t, lang } = useTranslation();
    const zh = lang.toLowerCase().startsWith('zh');

    const showSwitcher = orgsSupported && (orgs.length > 0 || canCreateOrg);
    if (!showSwitcher) {
        return (
            <button
                className="sb-brand sb-brand--button"
                type="button"
                onClick={onOpenHelp}
                title={`${BRAND.name} · ${t('sidebar.openHelp')}`}
                aria-label={t('sidebar.openHelp')}
            >
                <BrandIcon size={18} />
                <span>{activeWorkspace.kind === 'org' ? (zh ? '组织空间' : 'Organization') : (zh ? '个人空间' : 'Personal')}</span>
                <BrandEnvBadge />
            </button>
        );
    }

    const activeOrg = activeWorkspace.kind === 'org'
        ? orgs.find((o) => o.slug === activeWorkspace.slug) ?? null
        : null;

    const triggerLabel = activeOrg
        ? activeOrg.name
        : activeWorkspace.kind === 'org' ? (zh ? '组织空间' : 'Organization') : (zh ? '个人空间' : 'Personal');

    const items: MenuItemDef[] = [
        {
            key: 'ws-personal',
            label: zh ? '个人空间' : 'Personal space',
            icon: activeWorkspace.kind === 'personal' ? Check : User,
            onSelect: onSelectPersonal,
        },
        ...orgs.map((org, idx) => {
            const isCurrent = activeWorkspace.kind === 'org' && activeWorkspace.slug === org.slug;
            const unread = org.unreadCount ?? 0;
            const label = unread > 0 ? `${org.name} · ${unread}` : org.name;
            return {
                key: `ws-org-${org.id}`,
                label,
                icon: isCurrent ? Check : Building2,
                separatorBefore: idx === 0,
                onSelect: () => onSelectOrg(org.slug),
            } satisfies MenuItemDef;
        }),
        {
            key: 'ws-all-orgs',
            label: zh ? '全部组织 / 加入链接' : 'All organizations',
            icon: Building2,
            separatorBefore: true,
            onSelect: onOpenOrgsList,
        },
        ...(canCreateOrg ? [{
            key: 'ws-create-org',
            label: zh ? '创建新组织' : 'Create organization',
            icon: Plus,
            onSelect: onCreateOrg,
        } satisfies MenuItemDef] : []),
    ];

    const showUnreadOnTrigger = activeWorkspace.kind === 'personal' && orgAttention > 0;

    return (
        <ActionDropdownMenu align="start" sideOffset={4} contentMinWidth={228} items={items}>
            <button
                type="button"
                className={`sb-ws-trigger${activeOrg ? ' is-org' : ' is-personal'}`}
                data-workspace={activeOrg ? `org:${activeOrg.slug}` : 'personal'}
                aria-label={zh ? `切换空间：当前 ${triggerLabel}` : `Switch workspace: ${triggerLabel}`}
                title={zh ? '切换个人空间 / 组织空间' : 'Switch personal or organization workspace'}
            >
                {activeOrg ? (
                    <span className="sb-ws-avatar" aria-hidden>{activeOrg.name.slice(0, 1).toUpperCase()}</span>
                ) : (
                    <BrandIcon size={18} />
                )}
                <span className="sb-ws-name">{triggerLabel}</span>
                {activeOrg && (
                    <span className="sb-ws-org-tag">{zh ? '组织' : 'ORG'}</span>
                )}
                {showUnreadOnTrigger && (
                    <span className="sb-nav-attn mono" aria-hidden>{orgAttention}</span>
                )}
                <ChevronDown size={14} className="sb-ws-caret" aria-hidden />
            </button>
        </ActionDropdownMenu>
    );
}
