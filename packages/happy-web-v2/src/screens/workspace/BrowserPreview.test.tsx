// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BrowserPreview } from './BrowserPreview';
import { previewChatLink } from './browserAddress';
import { SettingsSchema, settingsParse, settingsToSyncPayload } from '@/sync/settings';

vi.mock('@/i18n/useTranslation', () => ({ useTranslation: () => ({ lang: 'en' }) }));

const host = document.createElement('div');
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

it('keeps defaults out of pending patches while saving each user preference', () => {
  const pending = SettingsSchema.partial().parse({});
  expect(pending).not.toHaveProperty('browserOpenByDefault');
  expect(pending).not.toHaveProperty('previewChatLinks');
  expect(settingsParse({})).toMatchObject({ browserOpenByDefault: false, previewChatLinks: false });
  for (const key of ['browserOpenByDefault', 'previewChatLinks']) {
    expect(settingsToSyncPayload(settingsParse({ [key]: true }))).toMatchObject({ [key]: true });
  }
});

it('only intercepts ordinary web clicks in transcript Markdown', () => {
  const link = document.createElement('a');
  link.className = 'md-link';
  link.innerHTML = '<strong>preview</strong>';
  const click = (href: string, patch = {}) => {
    link.setAttribute('href', href);
    return previewChatLink({ target: link.firstChild, button: 0, defaultPrevented: false, metaKey: false,
      ctrlKey: false, altKey: false, shiftKey: false, ...patch });
  };
  const url = 'https://example.org/hello';
  expect(click(url)).toBe(url);
  for (const href of ['/docs', '#example', 'mailto:a@example.com', 'javascript:alert(1)',
    'https://a:b@example.org', 'https://chromewebstore.google.com/detail/foo']) expect(click(href)).toBeNull();
  for (const key of ['defaultPrevented', 'metaKey', 'ctrlKey', 'shiftKey', 'altKey']) expect(click(url, { [key]: true })).toBeNull();
  expect(click(url, { button: 1 })).toBeNull();
  link.setAttribute('download', '');
  expect(click(url)).toBeNull();
});

it('keeps preview requests local to a workspace, supports history and leaves access explicit', () => {
  const onBrowser = vi.fn();
  const onHandled = vi.fn();
  const render = (identity: string, url?: string) => act(() => root.render(<BrowserPreview identity={identity}
    request={url ? { sessionId: 's', url } : undefined} onHandled={onHandled} onBrowser={onBrowser} />));
  const frame = () => host.querySelector('iframe');
  const click = (label: string) => act(() => host.querySelector<HTMLButtonElement>('button[aria-label="' + label + '"]')!.click());
  render('s:a', 'https://example.org/a');
  expect(onHandled).toHaveBeenCalledOnce();
  expect(frame()?.getAttribute('referrerpolicy')).toBe('no-referrer');
  expect(frame()?.getAttribute('sandbox')).not.toContain('allow-top-navigation');
  render('s:a', 'https://example.org/b');
  click('Previous preview');
  expect(frame()?.src).toBe('https://example.org/a');
  click('Next preview');
  expect(frame()?.src).toBe('https://example.org/b');
  const previous = frame();
  click('Phone width');
  expect(frame()).toBe(previous);
  expect(frame()?.dataset.phone).toBe('true');
  render('s:a', 'javascript:alert(1)');
  expect(frame()).toBe(previous);
  expect(host.querySelector('[role="alert"]')).toBeTruthy();
  expect(onBrowser).not.toHaveBeenCalled();
  render('s:b');
  expect(frame()).toBeNull();
  render('s:a');
  expect(frame()?.src).toBe('https://example.org/b');
  act(() => host.querySelector<HTMLButtonElement>('.browser-preview-actions button')!.click());
  expect(onBrowser).toHaveBeenCalledOnce();
});
