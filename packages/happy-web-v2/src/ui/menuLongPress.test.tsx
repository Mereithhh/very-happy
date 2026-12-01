// @vitest-environment happy-dom
/**
 * B-774 (QA5 O6): a touch long-press on a sidebar row opened 「重命名」 instead
 * of the menu — lifting the finger fired the browser's compat click on the
 * bottom-sheet item now under it. Measured in Chromium (390 px, touch):
 * tmp/vh-team-B-774/o6.mjs — before: row 11 → rename dialog; after: menu on
 * every row and a later tap on 重命名 still renames.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Pencil } from 'lucide-react';
import { ActionContextMenu, ActionDropdownMenu, MENU_SHEET_MQ, RELEASE_CLICK_MS, createLongPressReleaseGuard } from './Menu';

describe('createLongPressReleaseGuard', () => {
  it('a press that opened the menu reports a long-press release, once', () => {
    const g = createLongPressReleaseGuard();
    g.press(); g.opened();
    expect(g.release()).toBe(true);
    expect(g.release()).toBe(false);
  });

  it('a menu opened without a press in progress (mouse right-click, keyboard) or after it ended is not one', () => {
    const g = createLongPressReleaseGuard();
    g.opened();
    expect(g.release()).toBe(false);
    g.press(); expect(g.release()).toBe(false); g.opened();
    expect(g.release()).toBe(false);
  });

  it('closing before the release clears it', () => {
    const g = createLongPressReleaseGuard();
    g.press(); g.opened(); g.closed();
    expect(g.release()).toBe(false);
  });
});

let root: Root | null = null;
beforeEach(() => { Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }); });
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  document.body.innerHTML = '';
});

describe('ActionContextMenu long press (wiring)', () => {
  it('the release click after a touch long press does not select; a tap afterwards does', async () => {
    const onRename = vi.fn();
    const host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root!.render(
      <ActionContextMenu items={[{ key: 'rename', label: 'Rename', icon: Pencil, onSelect: onRename }]} sheetTitle="Row">
        <div className="row">row</div>
      </ActionContextMenu>,
    ));
    const row = document.querySelector('.row')!;
    const pointer = (type: string, target: EventTarget) => target.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true }), { pointerType: 'touch', pointerId: 1 }));
    await act(async () => { pointer('pointerdown', row); });
    // Radix opens on the long-press timer or on contextmenu; contextmenu is the same open path.
    await act(async () => { row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })); });
    const item = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent?.includes('Rename'))!;
    expect(item()).toBeTruthy();
    await act(async () => { pointer('pointerup', document.body); });
    await act(async () => { item().click(); });
    expect(onRename).not.toHaveBeenCalled();
    expect(item()).toBeTruthy(); // menu still open
    await act(async () => { item().click(); });
    expect(onRename).toHaveBeenCalledTimes(1);
  });

  it('a release click outside the menu ends the watch: a quick tap on an item right after still selects', async () => {
    const onRename = vi.fn();
    const host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root!.render(
      <ActionContextMenu items={[{ key: 'rename', label: 'Rename', icon: Pencil, onSelect: onRename }]} sheetTitle="Row">
        <div className="row">row</div>
      </ActionContextMenu>,
    ));
    const row = document.querySelector('.row')!;
    const pointer = (type: string, target: EventTarget) => target.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true }), { pointerType: 'touch', pointerId: 1 }));
    await act(async () => { pointer('pointerdown', row); });
    await act(async () => { row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })); });
    await act(async () => { pointer('pointerup', document.body); });
    const item = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent?.includes('Rename'))!;
    // the compat click hit the page outside the sheet (finger was high up)
    await act(async () => { document.body.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
    await act(async () => { item().click(); });
    expect(onRename).toHaveBeenCalledTimes(1);
  });

  it('no click at all after the release (the platform sent none): the watch times out', async () => {
    vi.useFakeTimers();
    try {
      const onRename = vi.fn();
      const host = document.createElement('div');
      document.body.append(host);
      root = createRoot(host);
      await act(async () => root!.render(
        <ActionContextMenu items={[{ key: 'rename', label: 'Rename', icon: Pencil, onSelect: onRename }]} sheetTitle="Row">
          <div className="row">row</div>
        </ActionContextMenu>,
      ));
      const row = document.querySelector('.row')!;
      const pointer = (type: string, target: EventTarget) => target.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true }), { pointerType: 'touch', pointerId: 1 }));
      await act(async () => { pointer('pointerdown', row); });
      await act(async () => { row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })); });
      await act(async () => { pointer('pointerup', document.body); });
      await act(async () => { vi.advanceTimersByTime(RELEASE_CLICK_MS + 1); });
      const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent?.includes('Rename'))!;
      await act(async () => { item.click(); });
      expect(onRename).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('B-950: ⋯ dropdown as a bottom sheet, clicked with a mouse', () => {
  const stubMedia = (sheet: boolean) => vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
    matches: sheet && (query === MENU_SHEET_MQ || query === '(pointer: coarse)'), media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  }) as MediaQueryList);
  afterEach(() => { vi.restoreAllMocks(); });

  const mount = async (onShare: () => void) => {
    const host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root!.render(
      <ActionDropdownMenu items={[{ key: 'share', label: 'Share…', icon: Pencil, onSelect: onShare }]} sheetTitle="Row">
        <button type="button" className="more">more</button>
      </ActionDropdownMenu>,
    ));
    const mouse = (type: string, target: EventTarget) => target.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0 }), { pointerType: 'mouse', pointerId: 1 }));
    const more = document.querySelector('.more')!;
    await act(async () => { mouse('pointerdown', more); });
    const item = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent?.includes('Share'))!;
    return { mouse, item };
  };

  it('the mouseup over the sheet that just covered ⋯ does not select 「分享…」; a click afterwards does', async () => {
    stubMedia(true);
    const onShare = vi.fn();
    const { mouse, item } = await mount(onShare);
    expect(item()).toBeTruthy();
    expect(document.querySelector('.vh-menu--sheet')).toBeTruthy();
    // Radix MenuItem turns a pointerup it saw no pointerdown for into click().
    await act(async () => { mouse('pointerup', item()); });
    expect(onShare).not.toHaveBeenCalled();
    expect(item()).toBeTruthy();
    await act(async () => { item().click(); });
    expect(onShare).toHaveBeenCalledTimes(1);
  });

  it('an anchored dropdown (not a sheet) keeps mouse press-drag-release', async () => {
    stubMedia(false);
    const onShare = vi.fn();
    const { mouse, item } = await mount(onShare);
    expect(document.querySelector('.vh-menu--sheet')).toBeNull();
    await act(async () => { mouse('pointerup', item()); });
    expect(onShare).toHaveBeenCalledTimes(1);
  });
});

describe('B-1010: dropdown trigger by input type', () => {
  async function mount(disabled = false) {
    const host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    const onRename = vi.fn();
    await act(async () => root!.render(
      <ActionDropdownMenu items={[{ key: 'rename', label: 'Rename', icon: Pencil, onSelect: onRename }]}>
        <button type="button" disabled={disabled} onClick={(e) => e.stopPropagation()}>More</button>
      </ActionDropdownMenu>,
    ));
    return { trigger: host.querySelector('button')!, onRename };
  }

  async function pointer(trigger: HTMLElement, type: string, pointerType: string, clientY = 20) {
    await act(async () => {
      trigger.dispatchEvent(new PointerEvent(type, {
        bubbles: true, cancelable: true, button: 0, pointerType, pointerId: 1, isPrimary: true, clientY,
      }));
    });
  }

  async function click(trigger: HTMLElement, detail = 0) {
    // Chromium's emulated touch can report detail=0, and WebKit can use MouseEvent.
    await act(async () => {
      trigger.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail }));
    });
  }

  it.each(['touch', 'pen'])('opens for %s on click even with detail=0', async (pointerType) => {
    const { trigger, onRename } = await mount();
    await pointer(trigger, 'pointerdown', pointerType);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    await pointer(trigger, 'pointerup', pointerType);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    await click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    await click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(onRename).not.toHaveBeenCalled();
    const item = document.querySelector<HTMLElement>('[role=menuitem]')!;
    await act(async () => { item.click(); });
    expect(onRename).toHaveBeenCalledOnce();
  });

  it.each(['pointermove', 'pointercancel'])('a touch %s discards the tap even if a click follows', async (type) => {
    const { trigger } = await mount();
    await pointer(trigger, 'pointerdown', 'touch');
    await pointer(trigger, type, 'touch', 40);
    await pointer(trigger, 'pointerup', 'touch');
    await click(trigger, 1);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('a disabled child button cannot open on touch', async () => {
    const { trigger } = await mount(true);
    await pointer(trigger, 'pointerdown', 'touch');
    await pointer(trigger, 'pointerup', 'touch');
    await click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('opens on mouse down and ignores its subsequent click', async () => {
    const { trigger } = await mount();
    await pointer(trigger, 'pointerdown', 'mouse');
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    await pointer(trigger, 'pointerup', 'mouse');
    await click(trigger, 1);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
  });

  it.each(['Enter', ' ', 'ArrowDown'])('opens once with the %j key even if a click follows', async (key) => {
    const { trigger } = await mount();
    // A previous touch may have ended without delivering a click.
    await pointer(trigger, 'pointerdown', 'touch');
    await pointer(trigger, 'pointerup', 'touch');
    await act(async () => {
      trigger.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    });
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    await click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
  });
});
