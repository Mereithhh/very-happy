import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { getPublicCopy } from '../../i18n/publicI18n';
import { getPublicDocs } from './publicContent';
import { docSectionIds } from './docSectionIds';
import { WhyVeryHappy } from './WhyVeryHappy';

describe('WhyVeryHappy', () => {
  it('links each promise to the corresponding task in the guide', () => {
    const html = renderToStaticMarkup(<MemoryRouter><WhyVeryHappy /></MemoryRouter>);
    const guide = getPublicDocs('en').find(d => d.slug === 'context')!;
    const ids = docSectionIds(guide.sections);
    expect(html).toContain('role="list"');
    expect(html.match(/role="listitem"/g)).toHaveLength(4);
    expect([...html.matchAll(/href="\/docs\/context#([^"]+)"/g)].map(m => m[1])).toEqual(ids);
    expect(html).not.toContain('better than');
    expect(html).not.toContain('trusted by');
  });

  it('keeps the website, READMEs, preview and roadmap aligned', () => {
    const { heroTitleA, heroTitleB, heroTitleC, heroTitleD } = getPublicCopy('en').landing;
    const promise = [heroTitleA, heroTitleB, heroTitleC, heroTitleD].join(' ');
    expect(promise).toBe('Work anywhere. Any harness. Same context. Easy to migrate.');
    for (const file of ['docs/roadmap.md', 'README.md', 'README.zh-CN.md', '.github/readme-hero.svg',
      'packages/happy-web-v2/index.html', 'packages/happy-web-v2/public/llms.txt', 'scripts/brand/textOutlines.json']) {
      const source = readFileSync(new URL(`../../../../../${file}`, import.meta.url), 'utf8');
      if (file.startsWith('README')) expect(source).toContain(`<strong>${promise}</strong>`);
      else if (file.endsWith('index.html')) expect(source).toContain(`property="og:title" content="Very Happy — ${promise}"`);
      else expect(source, file).toContain(promise);
    }
  });

  it.each(['en', 'zh-Hans'])('offers a personal settings path and describes migration limits in %s', language => {
    const guide = getPublicDocs(language).find(d => d.slug === 'context')!;
    expect(guide.sections).toHaveLength(4);
    expect(guide.sections[2].blocks).toContainEqual(expect.objectContaining({ type: 'link', href: '/settings/context' }));
    expect(JSON.stringify(guide.sections[2])).toMatch(/4 KiB/);
    expect(JSON.stringify(guide.sections[3])).toMatch(/forks|分叉/);
    expect(JSON.stringify(guide.sections[3])).toMatch(/same files|同一批文件/);
  });
});
