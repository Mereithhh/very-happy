import { isInHorizontalScroller, lockAxis } from './edgeGesture';
import type { ManualReconnectResult } from '@/sync/apiSocket';

export const PULL_RECONNECT_DISTANCE = 72;

export type PullReconnectStatus = 'pull' | 'release' | 'connecting' | ManualReconnectResult;

export function listenForPullReconnect(
  surface: HTMLElement,
  { scrollable, show, reconnect }: {
    scrollable: boolean;
    show: (status: PullReconnectStatus | null) => void;
    reconnect: () => Promise<ManualReconnectResult>;
  },
): () => void {
  let stroke: { id: number; x: number; y: number; locked: boolean; ready: boolean } | null = null;
  let running = false;
  let disposed = false;
  let resetTimer: ReturnType<typeof setTimeout> | undefined;
  const atTop = () => !scrollable || surface.scrollTop <= 0;
  const menuOpen = () => surface.ownerDocument.querySelector('.vh-menu[data-state="open"]') !== null;

  const cancel = () => {
    if (!stroke) return;
    const wasLocked = stroke.locked;
    stroke = null;
    if (wasLocked) show(null);
  };

  const start = (event: TouchEvent) => {
    if (running || stroke || event.touches.length !== 1) { cancel(); return; }
    const target = event.target;
    if (!atTop() || !(target instanceof Element) || !surface.contains(target)
      || target.closest('input, textarea, [contenteditable="true"], [role="menu"], [role="dialog"]')
      || isInHorizontalScroller(target)) return;

    const touch = event.touches[0];
    stroke = { id: touch.identifier, x: touch.clientX, y: touch.clientY, locked: false, ready: false };
  };

  const move = (event: TouchEvent) => {
    if (!stroke) return;
    const touch = event.touches[0];
    if (event.touches.length !== 1 || touch.identifier !== stroke.id || !atTop() || !event.cancelable || event.defaultPrevented) {
      cancel();
      return;
    }

    const dy = touch.clientY - stroke.y;
    if (!stroke.locked) {
      // Measure the dominant axis with the same slop as the edge gestures.
      const axis = lockAxis(dy, touch.clientX - stroke.x, 1, 0.9);
      if (axis === 'pending') return;
      if (axis !== 'horizontal' || menuOpen()) { cancel(); return; }
      stroke.locked = true;
      clearTimeout(resetTimer);
    }
    event.preventDefault();
    stroke.ready = dy >= PULL_RECONNECT_DISTANCE;
    show(dy <= 0 ? null : stroke.ready ? 'release' : 'pull');
  };

  const end = (event: TouchEvent) => {
    if (!stroke) return;
    const touch = Array.from(event.changedTouches).find((point) => point.identifier === stroke?.id);
    if (!touch) return;

    const commit = stroke.ready && touch.clientY - stroke.y >= PULL_RECONNECT_DISTANCE
      && atTop() && event.touches.length === 0 && !event.defaultPrevented && !menuOpen();
    if (!commit) { cancel(); return; }

    event.preventDefault();
    stroke = null;
    running = true;
    show('connecting');
    void reconnect().then((result) => {
      if (disposed) return;
      running = false;
      show(result);
      resetTimer = setTimeout(() => show(null), result === 'connected' ? 2_000 : 5_000);
    });
  };

  surface.addEventListener('touchstart', start, { passive: true });
  surface.addEventListener('touchmove', move, { passive: false });
  surface.addEventListener('touchend', end, { passive: false });
  surface.addEventListener('touchcancel', cancel);
  surface.addEventListener('contextmenu', cancel);
  return () => {
    disposed = true;
    clearTimeout(resetTimer);
    surface.removeEventListener('touchstart', start);
    surface.removeEventListener('touchmove', move);
    surface.removeEventListener('touchend', end);
    surface.removeEventListener('touchcancel', cancel);
    surface.removeEventListener('contextmenu', cancel);
  };
}
