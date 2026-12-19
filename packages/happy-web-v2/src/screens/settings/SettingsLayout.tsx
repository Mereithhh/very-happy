import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ArrowLeft, Settings, Palette, User, Bot, Cpu, BookMarked, Bookmark, Bell, Cable, Volume2, HardDrive, BarChart3, Stethoscope, KeyRound, Mail, Link2, Search, ChevronRight, Share2, Info, MessageSquareHeart, Globe, Puzzle } from 'lucide-react';
import { BackButton } from '@/app/BackButton';
import { useTranslation } from '@/i18n/useTranslation';
import type { SimpleTranslationKey } from '@/text';
import { isWebPushSupported } from '@/sync/webPush';
import { getNotificationPermission } from '@/sync/webNotifications';
import { displayText, searchSettings, sectionTitle, settingHref, SETTING_QUERY_PARAM } from './settingsIndex';
import { revealSettingWhenReady } from './settingsReveal';
import { AsciiField } from '@/ui/asciiField/AsciiField';
import { usePluginStore } from '@/sync/pluginStore';
import './settings.css';

export type SettingsNavGroup = 'general' | 'agents' | 'integrations' | 'system';

export interface SettingsSectionDef {
  path: string;
  key: SimpleTranslationKey;
  icon: typeof Settings;
  group?: SettingsNavGroup;
  /** Account child flows stay indexed/routable without cluttering the top-level sidebar. */
  navHidden?: boolean;
}

export const settingsSections: SettingsSectionDef[] = [
  { path: '', key: 'settings.title', icon: Settings, group: 'general' },
  { path: 'appearance', key: 'settings.appearance', icon: Palette, group: 'general' },
  { path: 'account', key: 'settings.account', icon: User, group: 'general' },
  { path: 'notifications', key: 'notifications.title', icon: Bell, group: 'general' },
  { path: 'voice', key: 'settingsVoice.title', icon: Volume2, group: 'general' },
  { path: 'models-accounts', key: 'accounts.pageTitle', icon: Cpu, group: 'agents' },
  { path: 'main-agent', key: 'settingsMainAgent.title', icon: Bot, group: 'agents' },
  { path: 'context', key: 'settings.globalContext', icon: BookMarked, group: 'agents' },
  { path: 'snippets', key: 'settingsSnippets.navTitle', icon: Bookmark, group: 'agents' },
  { path: 'machines', key: 'settingsMachines.title', icon: HardDrive, group: 'integrations' },
  { path: 'channels', key: 'settingsChannels.title', icon: Cable, group: 'integrations' },
  { path: 'browser', key: 'settings.browser', icon: Globe, group: 'integrations' },
  { path: 'plugins', key: 'plugins.title', icon: Puzzle, group: 'integrations' },
  { path: 'shared', key: 'share.settings.title', icon: Share2, group: 'integrations' },
  { path: 'usage', key: 'settings.usage', icon: BarChart3, group: 'system' },
  { path: 'diagnostics', key: 'diagnostics.title', icon: Stethoscope, group: 'system' },
  { path: 'feedback', key: 'feedback.title', icon: MessageSquareHeart, group: 'system' },
  { path: 'about', key: 'settings.about', icon: Info, group: 'system' },
  { path: 'password', key: 'settingsAccount.password', icon: KeyRound, navHidden: true },
  { path: 'email', key: 'emailAuth.email', icon: Mail, navHidden: true },
  { path: 'google', key: 'settings.account', icon: Link2, navHidden: true },
];

const NAV_GROUPS: readonly { id: SettingsNavGroup; labelKey: SimpleTranslationKey }[] = [
  { id: 'general', labelKey: 'settings.groupGeneral' },
  { id: 'agents', labelKey: 'settings.groupAgents' },
  { id: 'integrations', labelKey: 'settings.groupIntegrations' },
  { id: 'system', labelKey: 'settings.groupSystem' },
];

const ACCOUNT_CHILD_PATHS = new Set(['password', 'email', 'google', 'profile']);

/** Same predicate the Notifications page uses to decide which groups render. */
export function settingsWebPushAvailable(): boolean {
  try {
    return isWebPushSupported() && getNotificationPermission() !== 'unsupported';
  } catch {
    return false;
  }
}

export function SettingsPage({children}:{children:ReactNode}) {
  return <div className="set-scroll"><div className="set-page">{children}</div></div>;
}
export function SettingsHeader({title,subtitle,right}:{title:string;subtitle?:string;right?:ReactNode}) {
  return <div className="set-header"><AsciiField preset="faint" className="set-header__ascii"/><BackButton/><div className="set-header__titles"><h1 className="set-header__title">{title}</h1>{subtitle&&<span className="set-header__subtitle">{subtitle}</span>}</div>{right&&<div className="set-header__right">{right}</div>}</div>;
}

/** Navigation only: actual settings screens keep their own persistence and capability gates. */
export function SettingsWorkspace({children,basePath='/settings'}:{children:ReactNode;basePath?:string}) {
  const {t,lang}=useTranslation(); const navigate=useNavigate(); const location=useLocation();
  const [query,setQuery]=useState('');
  const contentRef=useRef<HTMLDivElement|null>(null);
  const rawCurrent=location.pathname.slice(basePath.length).replace(/^\//,'');
  const activeNav=ACCOUNT_CHILD_PATHS.has(rawCurrent)
    ? 'account'
    : rawCurrent.startsWith('plugins/')
      ? 'plugins'
      : rawCurrent.startsWith('feedback/')
        ? 'feedback'
        : rawCurrent;
  const label=(section:SettingsSectionDef)=>section.path==='google'?'Google':t(section.key);
  const trimmed=query.trim().toLocaleLowerCase();
  // B-974d: an older server (404 on /v1/plugins) hides the Plugins section entirely.
  const pluginsOff=usePluginStore(s=>s.availability==='unavailable');
  const visible=settingsSections.filter(s=>!s.navHidden&&!(pluginsOff&&s.path==='plugins')&&label(s).toLocaleLowerCase().includes(trimmed));
  // B-575: item-level results ("分类 › 设置项") under the matching sections.
  const hits=useMemo(()=>trimmed?searchSettings(trimmed,{webPush:settingsWebPushAvailable()}).slice(0,12):[],[trimmed]);
  // B-575: `?setting=<id>` (search result, ⌘K) → scroll the content's own
  // scroller to that row and highlight it. Keyed on location.key so picking
  // the same result twice still lands.
  const targetId=new URLSearchParams(location.search).get(SETTING_QUERY_PARAM);
  useEffect(()=>{
    if(!targetId||!contentRef.current) return;
    return revealSettingWhenReady(contentRef.current,targetId);
  },[location.key,targetId]);
  const openHit=(href:string)=>{setQuery('');navigate(href);};
  const renderLink=(s:SettingsSectionDef)=>(
    <Link key={s.path} to={`${basePath}${s.path?'/'+s.path:''}`} aria-current={activeNav===s.path?'page':undefined} onClick={()=>{if(trimmed)setQuery('');}}>
      <s.icon size={15} aria-hidden="true"/><span>{label(s)}</span>
    </Link>
  );
  return <div className="settings-workspace"><div className="settings-layout">
    {/* B-714 (UI-P1-02): ≤700px the aside is only the search on the root page —
        the root's own section list is the navigation and every page header's
        ‹ back already leads up (subpage → /settings → workspace). */}
    <aside className="settings-navigation vh-scroll-fade" data-root={rawCurrent===''} data-searching={Boolean(trimmed)}>
      <div className="settings-navigation-top"><Link className="settings-return" to="/"><ArrowLeft size={16} aria-hidden="true"/><span>{t('settings.backToWorkspace')}</span></Link></div>
      <label className="settings-search"><Search size={14} aria-hidden="true"/><input type="search" aria-label={t('settings.searchLabel')} placeholder={t('settings.searchPlaceholder')} value={query} onChange={e=>setQuery(e.target.value)} onKeyDown={e=>{ if(e.key==='Enter'&&hits[0]&&!e.nativeEvent.isComposing){e.preventDefault();openHit(settingHref(hits[0].entry,basePath));} }}/></label>
      <nav aria-label={t('settings.title')}>
        {trimmed ? visible.map(renderLink) : NAV_GROUPS.map((group) => {
          const items = visible.filter((s) => s.group === group.id);
          if (!items.length) return null;
          return (
            <div key={group.id} className="settings-nav-group">
              <div className="settings-nav-group__label">{t(group.labelKey)}</div>
              {items.map(renderLink)}
            </div>
          );
        })}
        {hits.length>0&&<div className="settings-search-results" role="group" aria-label={t('settings.searchItemsLabel')}>
          {visible.length>0&&<div className="settings-search-results__label">{t('settings.searchItemsLabel')}</div>}
          {hits.map(({entry})=>{
            const section=displayText(sectionTitle(entry.section),lang,t);
            const title=displayText(entry.title,lang,t);
            const href=settingHref(entry,basePath);
            return <a key={entry.id} href={href} className="settings-search-hit" data-setting-hit={entry.id} onClick={e=>{e.preventDefault();openHit(href);}}>
              <span className="settings-search-hit__section">{section}</span><ChevronRight size={12} aria-hidden="true"/><span className="settings-search-hit__title">{title}</span>
            </a>;
          })}
        </div>}
        {!visible.length&&!hits.length&&<p className="set-note">{t('settings.searchNoMatches')}</p>}
      </nav>
    </aside>
    <div className="settings-content" ref={contentRef}>{children}</div>
  </div></div>;
}
