import { Fragment, type MouseEventHandler, type ReactNode } from 'react';
import type { AppShellMode } from '@/app/appShellMode';
import { ChangelogHintSlot } from '@/app/ChangelogHintSlot';
import { useSplitPaneMark } from '@/app/viewportVars';

export type { AppShellMode };

/** Keep the routed view and notes at stable React positions across layout changes. */
/** B-896: the drawer is touch-only — six 44px icon cells + the sidebar's side padding need 280px, whatever the saved desktop width. */
export const DRAWER_MIN_WIDTH = 280;

export function AppShell({ mode, width, sidebar, rail, notes, aside, children, onResizeStart, parked = false, drawerOpen = false, onDrawerClose }: {
  mode: AppShellMode;
  width: number;
  sidebar: ReactNode;
  rail: ReactNode;
  notes: ReactNode;
  /** B-923: the main agent column — last in the main row, so it squeezes the detail instead of covering it */
  aside?: ReactNode;
  children: ReactNode;
  onResizeStart: MouseEventHandler<HTMLDivElement>;
  /** B-795: keep the sidebar mounted but hidden (a fold dropped it; see nextSidebarParked). */
  parked?: boolean;
  drawerOpen?: boolean;
  onDrawerClose?: () => void;
}) {
  const expanded = mode === 'expanded';
  const list = mode === 'list';
  const drawer = mode === 'drawer';
  const railed = mode === 'collapsed' || drawer;
  // B-936: with the sidebar pinned beside the content, only the content pane avoids the iOS keyboard.
  useSplitPaneMark(expanded);
  const columns = expanded ? `${width}px 1px minmax(0, 1fr)` : railed ? 'var(--app-rail-w) minmax(0, 1fr)' : 'minmax(0, 1fr)';
  const showSidebar = expanded || list || drawer || parked;
  const sidebarClass = list ? ' app-sidebar--full'
    : drawer ? ` app-sidebar--drawer${drawerOpen ? ' is-open' : ''}`
    : !expanded ? ' app-sidebar--parked' : '';
  return (
    <div className={`app-shell${railed ? ' app-shell--collapsed' : !expanded ? ' app-shell--mobile' : ''}`} style={{ gridTemplateColumns: columns }}>
      {showSidebar && (
        // Hidden states use size + visibility, never display:none / transform / inert: the
        // sidebar's dialogs render inline (position: fixed) and must stay usable (layout.css).
        <aside key="sidebar" className={`app-sidebar${sidebarClass}`}
          style={drawer ? { width: `calc(min(max(${width}px, ${DRAWER_MIN_WIDTH}px), 100vw - var(--app-rail-w) - 24px - var(--sa-l) - var(--sa-r)) + var(--sa-l))` } : undefined}>
          {sidebar}
        </aside>
      )}
      {railed && <div key="rail" className="app-rail">{rail}</div>}
      {expanded && <div key="resize" className="app-resize-handle" onMouseDown={onResizeStart} role="separator" aria-orientation="vertical" />}
      {/* Always mounted in drawer mode: the edge swipe (drawerSwipe.ts) fades it in with the finger. */}
      {drawer && <div key="scrim" className={`app-drawer-scrim${drawerOpen ? ' is-open' : ''}`} onClick={onDrawerClose} aria-hidden />}
      <div key="content" className="app-main-row" style={list ? { display: 'contents' } : undefined}>
        {!list && <main key="detail" className="app-detail">
          {children}
          {mode === 'single' && <ChangelogHintSlot kind="page" />}
        </main>}
        <Fragment key="notes">{notes}</Fragment>
        <Fragment key="aside">{aside}</Fragment>
      </div>
    </div>
  );
}
