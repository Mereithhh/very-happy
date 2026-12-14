import { describe, expect, it } from 'vitest';
import { localPathFromHref } from './markdownHref';
import { safeUrlTransform } from './markdownPlugins';

// B-639: what `<Markdown>` sees is the href after safeUrlTransform.
const local = (href: string) => localPathFromHref(safeUrlTransform(href));

describe('localPathFromHref (B-639)', () => {
    it('treats bare, relative and absolute paths as files on the agent machine', () => {
        expect(local('web_v23_2_encoding_spans_20261020.jsonnet')).toBe('web_v23_2_encoding_spans_20261020.jsonnet');
        expect(local('./out/a.jsonnet')).toBe('./out/a.jsonnet');
        expect(local('/Users/me/repo/a.jsonnet')).toBe('/Users/me/repo/a.jsonnet');
        expect(local('~/notes/a.md')).toBe('~/notes/a.md');
    });

    it('drops editor positions (including line ranges and bare filename:line) and decodes escapes', () => {
        expect(local('src/a.ts#L42')).toBe('src/a.ts');
        expect(local('/repo/src/a.ts:42:7')).toBe('/repo/src/a.ts');
        expect(local('/repo/src/a.ts:42-50')).toBe('/repo/src/a.ts');
        expect(local('/repo/src/a.ts:42:1-50:10')).toBe('/repo/src/a.ts');
        expect(local('review.md:42')).toBe('review.md');
        expect(local('app.py:42:7')).toBe('app.py');
        expect(local('eval.py:10-20')).toBe('eval.py');
        expect(local('.env:3')).toBe('.env');
        expect(local('/repo/my%20file.md')).toBe('/repo/my file.md');
    });

    it('accepts file:, sandbox:, editor file URIs and Windows drive paths', () => {
        expect(local('file:///Users/me/a.jsonnet')).toBe('/Users/me/a.jsonnet');
        expect(local('file://localhost/Users/me/a.ts:10-20')).toBe('/Users/me/a.ts');
        expect(local('file://mnt/repo/a.py')).toBe('/mnt/repo/a.py');
        expect(local('file:///repo/100%_a.py')).toBe('/repo/100%_a.py');
        expect(local('file:///C:/work/a.txt')).toBe('C:/work/a.txt');
        expect(local('C:\\work\\a.txt')).toBe('C:\\work\\a.txt');
        expect(local('C:/work/a.txt#L42')).toBe('C:/work/a.txt');
        expect(local('sandbox:/mnt/DeepResearch/a.py')).toBe('/mnt/DeepResearch/a.py');
        expect(local('sandbox:///mnt/DeepResearch/a.py#L42')).toBe('/mnt/DeepResearch/a.py');
        expect(local('sandbox:/mnt/DeepResearch/a.py:10-20')).toBe('/mnt/DeepResearch/a.py');
        expect(local('sandbox:src/a.py')).toBe('src/a.py');
        expect(local('vscode://file/mnt/repo/a.py:42:7')).toBe('/mnt/repo/a.py');
        expect(local('vscode://file//mnt/repo/a.py:42')).toBe('/mnt/repo/a.py');
        expect(local('vscode://file/C:/work/a.ts:42')).toBe('C:/work/a.ts');
        expect(local('cursor://file/Users/me/a.ts#L10')).toBe('/Users/me/a.ts');
        expect(local('windsurf://file/Users/me/a.ts')).toBe('/Users/me/a.ts');
        expect(local('antigravity://file/Users/me/a.ts')).toBe('/Users/me/a.ts');
        expect(local('zed://file/Users/me/a.ts')).toBe('/Users/me/a.ts');
    });

    it('leaves real links, blocked schemes and in-page anchors alone', () => {
        expect(local('https://example.com/a.jsonnet')).toBeNull();
        expect(local('http://example.com')).toBeNull();
        expect(local('mailto:a@b.c')).toBeNull();
        expect(local('#section')).toBeNull();
        expect(local('javascript:alert(1)')).toBeNull();
        expect(local('javascript:1')).toBeNull();
        expect(local('tel:15551234')).toBeNull();
        expect(local('vscode://settings/foo')).toBeNull();
        expect(local('//evil.example/x')).toBeNull();
        expect(localPathFromHref(undefined)).toBeNull();
    });
});
