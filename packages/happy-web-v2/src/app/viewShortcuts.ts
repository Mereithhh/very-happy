/**
 * ⌘W (installed) / ⌥W (browser) closes a view, preserving the running
 * session or terminal. The explicit Shift variant runs the guarded archive
 * or terminal stop action. Automatic landings must not wake sessions.
 *
 * Two layers, covering different scenarios:
 *
 *  layer 1 (useCloseViewShortcuts) — the in-app flow above. The confirm
 *    dialog is gated by the `closeViewConfirm` local setting: ON (default) =
 *    ask on the first press, OFF = act without a dialog. With confirmation off,
 *    the first press just after switching chats names the new session (B-933).
 *    Reachable wherever the page receives the chord: ⌘W in the installed PWA,
 *    ⌥W as the normal-tab fallback.
 *  layer 2 (useUnloadGuard) — the browser's own leave-site dialog. In a normal
 *    Chrome tab ⌘W is browser-reserved: preventDefault is ignored and the TAB
 *    closes before the page sees anything, so layer 1 never runs. `beforeunload`
 *    is the ONLY hook that exists there — its wording and styling belong to the
 *    browser, we can only ask for it. (Closing the tab does NOT archive
 *    anything — the session keeps running without a viewer.)
 *
 * Platform reality (same story as ⌘N in ./newTerminal.ts): only the installed
 * PWA window delivers ⌘W to the page. So ⌘W is the PWA chord, ⌥W the normal-tab
 * fallback.
 *
 * ⌥W and editable targets: in ordinary inputs macOS ⌥W types "∑" — don't steal
 * that. The xterm helper textarea is the exception: focus practically lives
 * there whenever a terminal is open (the very view you want to close), and
 * Meta-W has no shell/claude-TUI binding worth preserving, so ⌥W IS intercepted
 * inside the terminal.
 *
 * Pure decisions live in ./closeGuard.ts (this module can't be imported from a
 * node test — see that file's header).
 */
import { navigateAfterTabClose } from './closeLanding';
import { useEffect, useRef } from 'react';
import { useLocation, useNavigate, type NavigateFunction } from 'react-router-dom';
import { isImeGuardedEvent } from '@/utils/ime';
import { TERM_INPUT_SELECTOR } from '@/screens/terminal/termInputElement';
import { Modal } from '@/modal';
import { t } from '@/i18n/useTranslation';
import { storage, useLocalSetting } from '@/sync/storage';
import { pendingSessions } from '@/sync/pendingSessionsRuntime';
import { flushPendingDrafts } from './draftFlush';
import { toast } from '@/ui/Toast';
import { getSessionName } from '@/utils/sessionUtils';
import {
  closeViewAction,
  closeViewTarget,
  closeViewTargetKey,
  matchArchiveSessionChord,
  matchCloseViewChord,
  matchReopenTabChord,
  pickRefocusTarget,
  shouldWarnOnUnload,
  type CloseViewTarget,
} from '@/app/closeGuard';
import { DESKTOP_SHELL_MQ } from '@/app/useMediaQuery';
import { parseTrackableRoute, tabBelongsToWorkspace, useWorkbenchTabsStore, workbenchTabsEnabled, workspaceHome } from '@/sync/workbenchTabsStore';
import { useWorkspaceStore } from '@/sync/workspaceStore';
import { isProgrammaticReloadPending } from '@/app/programmaticReload';
import {
  archiveSessionNow,
  closeTerminalNow,
  confirmArchiveSession,
  nextSessionPathAfterClose,
  confirmCloseTerminal,
} from '@/app/rowActions';

// NOTE: deliberately NO re-exports of the closeGuard helpers. Importing this
// module drags in Modal + i18n, which cannot be imported in the node test
// environment — appBack.ts (and its test) import `isEditableTarget` straight
// from ./closeGuard for exactly that reason.

/**
 * Hand focus back after a CANCELLED close.
 *
 * Post-unmount and twice on purpose — the lesson from TermPresetsMenu's
 * onCloseAutoFocus: a focus() issued while the dialog is still mounted loses to
 * whatever the dialog does with focus, and the user is left typing into <body>
 * (the terminal LOOKS focused but Enter goes nowhere). A macrotask puts us after
 * React's commit that unmounts the modal; the rAF pass covers a late layout/
 * focus settle. focus() is idempotent, so running twice costs nothing.
 */
function restoreFocusAfterCancel(captured: HTMLElement | null): void {
  const run = () => {
    // Input-element coupling point 9/11 (spec 现状表): either terminal input
    // element (xterm's helper textarea, or our own overlay under
    // input-ownership) — exactly one of them exists on the page.
    const fallback = document.querySelector<HTMLElement>(TERM_INPUT_SELECTOR);
    pickRefocusTarget<HTMLElement>(captured, fallback, document.body)?.focus?.();
  };
  setTimeout(run, 0);
  requestAnimationFrame(() => run());
}

/** The archive/close round-trip — the row-menu flows from rowActions, wired
 *  for the keyboard: cancel restores focus, success navigates home.
 *
 *  `openRef` dedupes for the WHOLE flow: key-repeat or a second ⌘W while the
 *  dialog is up (or the archive/close is still in flight) must not stack
 *  dialogs or double-fire (the flag is cleared in `finally`, and a
 *  backdrop/Esc dismissal resolves the confirm as "cancel", see
 *  ModalProvider). */
async function archiveOrCloseTarget(
  target: CloseViewTarget,
  navigate: NavigateFunction,
  confirmFirst: boolean,
  openRef: { current: boolean },
): Promise<void> {
  const captured = (document.activeElement as HTMLElement | null) ?? null;
  openRef.current = true;
  try {
    if (target.kind === 'session' && pendingSessions.get(target.sessionId)) {
      // B-516: ⌘W on an optimistic pending page = cancel it. Once the spawn
      // succeeded (real id known) there is nothing to cancel — its outbox is
      // being delivered; the chord waits for the real session page.
      const record = pendingSessions.get(target.sessionId)!;
      if (record.realId) return;
      // B-801: a draft has started nothing — close it like leaving its page (text stashed).
      if (record.state === 'draft') {
        flushPendingDrafts();
        pendingSessions.setViewing(null);
        if (pendingSessions.leaveDraft(target.sessionId)) navigate('/');
        return;
      }
      if (confirmFirst) {
        const ok = await Modal.confirm(t('pendingSession.discardTitle'), t('pendingSession.discardMessage'), {
          confirmText: t('common.discard'),
          destructive: true,
        });
        if (!ok) {
          restoreFocusAfterCancel(captured);
          return;
        }
      }
      if (pendingSessions.discard(target.sessionId)) navigate('/');
      return;
    }
    if (target.kind === 'session') {
      const session = storage.getState().sessions[target.sessionId];
      if (!session) return; // stale route / not loaded yet — nothing to archive
      const activeWorkspace = useWorkspaceStore.getState().activeWorkspace;
      const current = parseTrackableRoute(window.location.pathname, window.location.search);
      // B-591: ⌘⇧W is the easiest archive to hit by accident — ask first
      // (closeViewConfirm ON, the default); OFF archives at once.
      if (confirmFirst) {
        const archived = await confirmArchiveSession(session);
        if (!archived) {
          restoreFocusAfterCancel(captured);
          return;
        }
      } else {
        await archiveSessionNow(session);
      }
      // B-111: land on the next session (most recently active other visible
      // one) — same rule as the command palette's archive action.
      if (current?.kind === 'session' && current.orgSlug) {
        useWorkbenchTabsStore.getState().closeTab(current.id);
        navigateAfterTabClose(navigate, workspaceHome(activeWorkspace));
      } else {
        navigate(nextSessionPathAfterClose(target.sessionId));
      }
    } else {
      // Navigate BEFORE the kill: a still-mounted terminal screen would
      // re-open the id and recreate the killed tmux session (see
      // rowActions.confirmCloseTerminal — same ordering as the sidebar row).
      const leave = () => navigate('/');
      if (confirmFirst) {
        const confirmed = await confirmCloseTerminal(target.machineId, target.terminalId, leave);
        if (!confirmed) restoreFocusAfterCancel(captured);
      } else {
        await closeTerminalNow(target.machineId, target.terminalId, leave);
      }
    }
  } catch (error) {
    // archiveSessionNow rolled back the optimistic flip; surface, don't vanish.
    console.error('[closeView] archive/close failed', error);
    Modal.alert(
      t('common.error'),
      target.kind === 'session'
        ? t('sessionInfo.failedToArchiveSession')
        : t('sessionInfo.failedToKillSession'),
    );
  } finally {
    openRef.current = false;
  }
}

export function useCloseViewShortcuts(): void {
  const navigate = useNavigate();
  const confirmEnabled = useLocalSetting('closeViewConfirm');
  // Mirrored into a ref: the capture handler below is registered ONCE, so it
  // must never close over a stale setting value (same reason it reads
  // window.location instead of a captured route).
  const confirmEnabledRef = useRef(confirmEnabled);
  useEffect(() => {
    confirmEnabledRef.current = confirmEnabled;
  }, [confirmEnabled]);
  const confirmOpenRef = useRef(false);
  // B-933: track target changes for the extra press required just after
  // switching chats with confirmation off.
  const location = useLocation();
  const currentKey = closeViewTargetKey(closeViewTarget(location.pathname, location.search));
  const targetRef = useRef<{ key: string | null; changedAt: number; held: boolean }>({ key: null, changedAt: 0, held: false });
  useEffect(() => {
    if (targetRef.current.key !== currentKey) targetRef.current = { key: currentKey, changedAt: Date.now(), held: false };
  }, [currentKey]);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeGuardedEvent(e)) return;

      if (confirmOpenRef.current && (matchCloseViewChord(e) || matchArchiveSessionChord(e) || matchReopenTabChord(e))) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }

      // B-1043: ⌘⇧T (PWA) / ⌥⇧T (normal tab) reopens the most recently closed Workbench Tab
      if (matchReopenTabChord(e)) {
        const desktop = typeof window !== 'undefined' && window.matchMedia?.(DESKTOP_SHELL_MQ).matches;
        const ws = useWorkspaceStore.getState().activeWorkspace;
        if (desktop && workbenchTabsEnabled(ws, storage.getState().localSettings)) {
          const restored = useWorkbenchTabsStore.getState().reopenClosedTab(ws);
          if (restored) {
            e.preventDefault();
            e.stopPropagation();
            navigate(restored.path);
          }
          return;
        }
      }

      // B-1043: ⌘W (PWA) / ⌥W (normal tab) closes the current Desktop Workbench Tab by default
      // (non-destructive, matching Chrome/VS Code expectations). Explicit ⌘⇧W / ⌥⇧W archives the session / kills terminal.
      const isCloseChord = matchCloseViewChord(e);
      const isExplicitArchiveChord = !isCloseChord && matchArchiveSessionChord(e);
      if (!isCloseChord && !isExplicitArchiveChord) return;

      if (isCloseChord) {
        const desktop = typeof window !== 'undefined' && window.matchMedia?.(DESKTOP_SHELL_MQ).matches;
        const ws = useWorkspaceStore.getState().activeWorkspace;
        if (desktop && workbenchTabsEnabled(ws, storage.getState().localSettings)) {
          const tabState = useWorkbenchTabsStore.getState();
          const activeTab = tabState.activeTabId
            ? tabState.tabs.find((tb) => tb.id === tabState.activeTabId) ?? null
            : null;
          const route = parseTrackableRoute(window.location.pathname, window.location.search);
          if (activeTab && activeTab.id === route?.id && tabBelongsToWorkspace(activeTab, ws)) {
            e.preventDefault();
            e.stopPropagation();
            if (activeTab.pinned) {
              const zh = (document.documentElement.lang || '').toLowerCase().startsWith('zh');
              toast.show(zh ? '该标签已固定，右键取消固定后再关闭' : 'Tab is pinned — unpin to close', 'info');
              return;
            }
            const fallback = tabState.closeTab(activeTab.id);
            navigateAfterTabClose(navigate, fallback?.path ?? workspaceHome(ws));
            return;
          }
        }
        // A plain close must never fall through to archive/kill, including on a
        // tablet keyboard or before the tab bar has finished tracking a route.
        if (closeViewTarget(window.location.pathname, window.location.search)) {
          e.preventDefault();
          e.stopPropagation();
          navigateAfterTabClose(navigate, workspaceHome(useWorkspaceStore.getState().activeWorkspace));
        }
        return;
      }

      const target = closeViewTarget(window.location.pathname, window.location.search);
      const key = closeViewTargetKey(target);
      const now = Date.now();
      // The route may have changed before the effect above ran: same rule.
      if (targetRef.current.key !== key) targetRef.current = { key, changedAt: now, held: false };
      const action = closeViewAction({
        closable: target !== null,
        confirmEnabled: confirmEnabledRef.current,
        confirmOpen: confirmOpenRef.current,
        targetAgeMs: target?.kind === 'session' ? now - targetRef.current.changedAt : undefined,
        settleHeld: targetRef.current.held,
      });
      if (action === 'none') return;
      e.preventDefault(); // effective in the PWA; a normal tab ignores it for ⌘W
      e.stopPropagation();
      if (action === 'swallow') return;
      if (action === 'settle') {
        targetRef.current.held = true;
        const session = target?.kind === 'session' ? storage.getState().sessions[target.sessionId] : undefined;
        if (session) toast.show(t('sidebar.closeViewSettle', { name: getSessionName(session) }));
        return;
      }
      // 'confirm' = ask first; 'close' = closeViewConfirm off, act immediately.
      void archiveOrCloseTarget(target!, navigate, action === 'confirm', confirmOpenRef);
    };
    // CAPTURE phase — beat xterm's textarea keydown handler.
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [navigate]);
}

/**
 * Layer 2: arm the browser's native leave-site dialog while a session/terminal
 * view is open — the only thing that can interrupt ⌘W closing a real browser
 * TAB (and, as a side effect, an accidental ⌘R / window close).
 *
 * Precision matters more than coverage here, or it degenerates into a nag:
 *  - armed ONLY on a closable view (idle home screen = no listener at all,
 *    which also keeps the page bfcache-eligible when there's nothing to guard);
 *  - re-checked at FIRE time against the programmatic-reload flag, so our own
 *    auto-update / logout reloads are never second-guessed;
 *  - governed by its own local setting, separate from the in-app confirm.
 */
export function useUnloadGuard(): void {
  const enabled = useLocalSetting('closeTabWarning');
  const location = useLocation();
  useEffect(() => {
    const armed = shouldWarnOnUnload({
      enabled,
      pathname: location.pathname,
      search: location.search,
      programmaticReload: false, // registration-time: only route + setting decide
    });
    if (!armed) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (
        !shouldWarnOnUnload({
          enabled: true,
          pathname: window.location.pathname,
          search: window.location.search,
          programmaticReload: isProgrammaticReloadPending(),
        })
      ) {
        return;
      }
      e.preventDefault();
      // Legacy but still required by Chrome/Safari to actually show the dialog.
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [enabled, location.pathname, location.search]);
}
