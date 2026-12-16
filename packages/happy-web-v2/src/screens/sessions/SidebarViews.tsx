import { SlidersHorizontal, Columns3 } from 'lucide-react';
import { ActionDropdownMenu, type MenuItemDef } from '@/ui';
import { useTranslation } from '@/i18n/useTranslation';
import { useLocalSettingMutable } from '@/sync/storage';

export function SidebarViews({ label, views, tools }: {
  label: string;
  views: (MenuItemDef & { short: string })[];
  tools: MenuItemDef[];
}) {
  const { t } = useTranslation();
  const [pinned, setPinned] = useLocalSettingMutable('sidebarViewButtons');
  const title = t('sidebar.groupMenu');
  return <div className={pinned ? 'sb-views' : 'sb-views-compact'} role="group" aria-label={title}>
    {pinned && views.map(({ key, label, short, checked, icon: Icon, onSelect }) => (
      <button key={key} className="sb-view" type="button" aria-label={label} aria-pressed={checked}
        title={label} onClick={onSelect}>
        {short.length <= 2 ? short : <Icon size={16} aria-hidden />}
      </button>
    ))}
    <ActionDropdownMenu align="end" sideOffset={6} items={[
      ...views,
      { key: 'view-buttons', label: t('sidebar.viewButtons'), checked: pinned, icon: Columns3,
        separatorBefore: true, onSelect: () => setPinned(!pinned) },
      ...tools,
    ]}>
      <button type="button" className={pinned ? 'sb-view' : 'sb-lens-btn'} title={title} aria-label={title + ' · ' + label}>
        {!pinned && <span>{label}</span>}<SlidersHorizontal size={14} aria-hidden />
      </button>
    </ActionDropdownMenu>
  </div>;
}
