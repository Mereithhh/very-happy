// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listenForPullReconnect, PULL_RECONNECT_DISTANCE, type PullReconnectStatus } from './pullReconnect.ts';
import type { ManualReconnectResult } from '@/sync/apiSocket';

let surface: HTMLDivElement;
let status: PullReconnectStatus | null;
let dispose: (() => void) | undefined;

function bind(scrollable = true) {
  const reconnect = vi.fn<() => Promise<ManualReconnectResult>>();
  reconnect.mockResolvedValue('connected');
  dispose = listenForPullReconnect(surface, { scrollable, reconnect, show: (next) => { status = next; } });
  return reconnect;
}

function touch(type: 'start' | 'move' | 'end' | 'cancel', y: number, x = 100, target: HTMLElement = surface) {
  const point = { identifier: 1, clientX: x, clientY: y };
  const event = Object.assign(new Event(`touch${type}`, { bubbles: true, cancelable: true }), {
    touches: type === 'start' || type === 'move' ? [point] : [],
    changedTouches: [point],
  });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

beforeEach(() => {
  surface = document.body.appendChild(document.createElement('div'));
  status = null;
});
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
});

describe('mobile pull reconnect', () => {
  it('shows the threshold, cancels when pulled back, and fires once on release', async () => {
    const reconnect = bind();
    touch('start', 0);
    expect(touch('move', 5)).toBe(false);
    expect(status).toBe(null);
    expect(touch('move', PULL_RECONNECT_DISTANCE - 1)).toBe(true);
    expect(status).toBe('pull');
    touch('move', PULL_RECONNECT_DISTANCE);
    expect(status).toBe('release');
    touch('move', PULL_RECONNECT_DISTANCE - 1);
    touch('end', PULL_RECONNECT_DISTANCE - 1);
    expect(status).toBe(null);
    expect(reconnect).not.toHaveBeenCalled();

    touch('start', 0);
    touch('move', PULL_RECONNECT_DISTANCE);
    expect(touch('end', PULL_RECONNECT_DISTANCE)).toBe(true);
    expect(status).toBe('connecting');
    touch('end', PULL_RECONNECT_DISTANCE);
    touch('start', 0);
    touch('move', PULL_RECONNECT_DISTANCE);
    touch('end', PULL_RECONNECT_DISTANCE);
    expect(reconnect).toHaveBeenCalledTimes(1);
    await Promise.resolve();
    expect(status).toBe('connected');
  });

  it.each([['horizontal', 8, 130], ['upward', -20, 100]])('gives up a %s stroke even if it later turns down', (_name, y, x) => {
    const reconnect = bind();
    touch('start', 0);
    expect(touch('move', y, x)).toBe(false);
    expect(touch('move', PULL_RECONNECT_DISTANCE + 20)).toBe(false);
    touch('end', PULL_RECONNECT_DISTANCE + 20);
    expect(reconnect).not.toHaveBeenCalled();
  });

  it('leaves the stroke to native scrolling when the list began away from the top', () => {
    const reconnect = bind();
    surface.scrollTop = 20;
    touch('start', 0);
    surface.scrollTop = 0;
    expect(touch('move', PULL_RECONNECT_DISTANCE)).toBe(false);
    touch('end', PULL_RECONNECT_DISTANCE);
    expect(reconnect).not.toHaveBeenCalled();
  });

  it('keeps a tap, a horizontal scroller and a cancelled touch available for their own actions', () => {
    const reconnect = bind();
    expect(touch('start', 0)).toBe(false);
    expect(touch('end', 0)).toBe(false);

    const table = surface.appendChild(document.createElement('table'));
    touch('start', 0, 100, table);
    expect(touch('move', PULL_RECONNECT_DISTANCE, 100, table)).toBe(false);
    touch('end', PULL_RECONNECT_DISTANCE, 100, table);

    touch('start', 0);
    touch('move', PULL_RECONNECT_DISTANCE);
    touch('cancel', PULL_RECONNECT_DISTANCE);
    expect(status).toBe(null);
    touch('end', PULL_RECONNECT_DISTANCE);
    expect(reconnect).not.toHaveBeenCalled();
  });

  it('reserves an opened long-press menu and reports failure from the header', async () => {
    const reconnect = bind(false);
    reconnect.mockResolvedValue('offline');
    const menu = document.body.appendChild(document.createElement('div'));
    menu.className = 'vh-menu';
    menu.dataset.state = 'open';
    touch('start', 0);
    expect(touch('move', PULL_RECONNECT_DISTANCE)).toBe(false);
    touch('end', PULL_RECONNECT_DISTANCE);
    expect(reconnect).not.toHaveBeenCalled();
    menu.remove();

    surface.scrollTop = 20;
    touch('start', 0);
    touch('move', PULL_RECONNECT_DISTANCE);
    touch('end', PULL_RECONNECT_DISTANCE);
    await Promise.resolve();
    expect(status).toBe('offline');
  });
});
