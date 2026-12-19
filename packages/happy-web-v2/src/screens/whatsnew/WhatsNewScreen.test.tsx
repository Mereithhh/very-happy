// @vitest-environment happy-dom
import { BROWSER_STORE_URL } from '@slopus/happy-wire';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { WhatsNewScreen } from './WhatsNewScreen';

vi.mock('@/screens/public/PublicShell', () => ({ PublicHeader: () => null, PublicFooter: () => null }));
vi.mock('@/sync/serverFeatures', () => ({ useServerFeatures: () => [] }));
vi.mock('@/app/ChangelogHighlights', () => ({ ChangelogShotImage: () => null, ChangelogTopics: () => null }));
vi.mock('@/app/changelogRelease', async (importOriginal) => {
  const releases = await importOriginal<typeof import('@/app/changelogRelease')>();
  return { ...releases, visibleChangelogReleases: () => releases.CHANGELOG_RELEASES.filter(r => r.id === '2026-12-19-browser-workspace') };
});

it('links directly to the store and settings from the shareable browser release', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () => root.render(<MemoryRouter><WhatsNewScreen /></MemoryRouter>));
    const install = host.querySelector('.pub-actions a.is-primary');
    expect(install?.getAttribute('href')).toBe(BROWSER_STORE_URL);
    expect(install?.getAttribute('rel')).toContain('noopener');
    expect(host.querySelector('.pub-actions a[href="/settings/browser"]')).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
