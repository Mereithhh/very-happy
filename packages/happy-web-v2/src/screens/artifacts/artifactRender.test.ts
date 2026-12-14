import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
    ARTIFACT_FRAME_SANDBOX,
    artifactFrameHtml,
    artifactMetaLine,
    contentOfPublicView,
    readArtifactFrameMessage,
    withViewportMeta,
} from './artifactRender';
import { renderArtifactMarkdown } from './artifactMarkdown';

const md = (s: string) => `<p>${s}</p>`;

describe('B-994 artifact frame document', () => {
    it('adds a viewport meta inside <head>, after the doctype, never before it', () => {
        expect(withViewportMeta('<!doctype html><html><head><title>t</title></head></html>')).toMatch(/^<!doctype html><html><head><meta name="viewport"/);
        expect(withViewportMeta('<!DOCTYPE html><h1>x</h1>')).toMatch(/^<!DOCTYPE html><meta name="viewport"/);
        const has = '<head><meta name=viewport content="width=500"></head>';
        expect(withViewportMeta(has)).toBe(has);
    });

    it('SVG is never inlined (its scripts must not run): it becomes a data: image', () => {
        const html = artifactFrameHtml({ kind: 'svg', content: '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>' }, 'x', 'light', md);
        expect(html).not.toContain('<svg');
        expect(html).not.toContain('<script');
        expect(html).toMatch(/<img alt="x" src="data:image\/svg\+xml;base64,/);
    });

    it('images become data: URLs; titles are attribute-escaped', () => {
        const html = artifactFrameHtml({ kind: 'image', mime: 'image/png', content: 'iVBORw0KGgo=' }, '"><script>', 'dark', md);
        expect(html).toContain('src="data:image/png;base64,iVBORw0KGgo="');
        expect(html).toContain('alt="&quot;&gt;&lt;script&gt;"');
        expect(html).toContain('data-theme="dark"');
    });

    it('Markdown goes through the injected renderer into the frame page', () => {
        expect(artifactFrameHtml({ kind: 'markdown', content: 'hi' }, 't', 'light', md)).toContain('<main><p>hi</p></main>');
    });

    it('Markdown artifact renderer keeps external links and strips local/blocked navigating anchors', () => {
        const html = renderArtifactMarkdown('[ext](https://example.com) [local](/mnt/a.py) [line](a.py:12) [bad](javascript:alert(1)) [sec](#top)');
        expect(html).toContain('href="https://example.com"');
        expect(html).toContain('href="#top" target="_self"');
        expect(html).not.toContain('href="/mnt/a.py"');
        expect(html).not.toContain('href="a.py:12"');
        expect(html).not.toContain('href=""');
    });

    it('public views: unknown kinds / mimes / encodings render nothing', () => {
        expect(contentOfPublicView({ kind: 'image', encoding: 'base64', mime: 'image/png', content: 'x' })).toEqual({ kind: 'image', mime: 'image/png', content: 'x' });
        expect(contentOfPublicView({ kind: 'image', encoding: 'base64', mime: 'text/html', content: 'x' })).toBeNull();
        expect(contentOfPublicView({ kind: 'html', encoding: 'base64', mime: null, content: 'x' })).toBeNull();
        expect(contentOfPublicView({ kind: 'pdf', encoding: 'utf8', mime: null, content: 'x' })).toBeNull();
    });

    it('meta line matches the card format', () => {
        expect(artifactMetaLine(3, 'html', 48_128)).toBe('v3 · HTML · 47 KB');
    });
});

describe('B-994 sandbox contract (spec §6)', () => {
    it('the iframe sandbox never grants same-origin, top navigation or popup escape', () => {
        const tokens = ARTIFACT_FRAME_SANDBOX.split(/\s+/);
        expect(tokens).toContain('allow-scripts');
        for (const banned of ['allow-same-origin', 'allow-top-navigation', 'allow-top-navigation-by-user-activation', 'allow-popups-to-escape-sandbox']) {
            expect(tokens).not.toContain(banned);
        }
    });

    it('the host only accepts ready / resize from its own frame', () => {
        const frame = {} as Window;
        expect(readArtifactFrameMessage({ source: frame, data: { type: 'vh-artifact-ready' } }, frame)).toEqual({ type: 'vh-artifact-ready' });
        expect(readArtifactFrameMessage({ source: frame, data: { type: 'vh-artifact-resize', height: 300 } }, frame)).toEqual({ type: 'vh-artifact-resize', height: 300 });
        expect(readArtifactFrameMessage({ source: {} as Window, data: { type: 'vh-artifact-ready' } }, frame)).toBeNull();
        expect(readArtifactFrameMessage({ source: frame, data: { type: 'vh-navigate', url: '/settings' } }, frame)).toBeNull();
        expect(readArtifactFrameMessage({ source: frame, data: { type: 'vh-artifact-resize', height: 'x' } }, frame)).toBeNull();
    });

    it('public/artifact-frame.html boots inline (its CSP has no self) and only listens to its parent', () => {
        const html = readFileSync(resolve(__dirname, '../../../public/artifact-frame.html'), 'utf8');
        expect(html).not.toMatch(/<script[^>]+src=/);
        expect(html).toContain("event.source !== window.parent");
        expect(html).toContain("'vh-artifact-ready'");
    });
});
