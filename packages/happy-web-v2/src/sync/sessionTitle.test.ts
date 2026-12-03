import { describe, expect, it } from 'vitest';
import { applyTitleTagsChanges } from './sessionTitle';
import { MetadataSchema, type Metadata } from './storageTypes';

const base: Metadata = { path: '/w', host: 'h', summary: { text: 'agent title', updatedAt: 1 }, tags: ['a'] };

describe('B-1022 manual title lock', () => {
    it('a manual rename stamps source "user"', () => {
        const next = applyTitleTagsChanges(base, { title: '  主线任务 ' }, 5);
        expect(next.summary).toEqual({ text: '主线任务', updatedAt: 5, source: 'user' });
        expect(next.tags).toEqual(['a']);
    });

    it('clearing the title deletes the summary, which lifts the lock', () => {
        const locked = applyTitleTagsChanges(base, { title: 'x' }, 5);
        expect('summary' in applyTitleTagsChanges(locked, { title: '   ' }, 6)).toBe(false);
    });

    it('a tags-only edit keeps the existing lock', () => {
        const locked = applyTitleTagsChanges(base, { title: 'x' }, 5);
        expect(applyTitleTagsChanges(locked, { tags: ['b'] }, 6).summary?.source).toBe('user');
    });

    it('a title written on the user\'s behalf (history import) is not locked', () => {
        expect(applyTitleTagsChanges(base, { title: 'imported', lockTitle: false }, 5).summary).toEqual({ text: 'imported', updatedAt: 5 });
    });

    it('MetadataSchema keeps summary.source through a parse, so later Web metadata writes do not drop it', () => {
        const parsed = MetadataSchema.parse({ path: '/w', host: 'h', summary: { text: 't', updatedAt: 1, source: 'user' } });
        expect(parsed.summary?.source).toBe('user');
        expect(MetadataSchema.safeParse({ path: '/w', host: 'h', summary: { text: 't', updatedAt: 1, source: 'future' } }).success).toBe(true);
    });
});
