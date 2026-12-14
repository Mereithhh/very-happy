import { describe, expect, it } from 'vitest';
import { identityPatch, localTime, makeIdentity } from './draft';

describe('profile drafts', () => {
    const base = makeIdentity({firstName: 'Lin'}, {title: 'Engineer', avatarUrl: '/a.png'}, 'Asia/Singapore');
    it('does not overwrite metadata that arrived after typing started', () => {
        expect(identityPatch(base, {firstName: '  Ann '})).toEqual({firstName: 'Ann'});
        expect(identityPatch(base, {firstName: 'Lin ', title: 'Engineer'})).toEqual({});
    });
    it('clears only explicitly removed values, keeping local image previews out of PATCH', () => {
        expect(identityPatch(base, {avatarUrl: 'data:image/png;base64,AAAA', title: '  '}))
            .toEqual({profileMeta: {title: null}});
        expect(identityPatch(base, {avatarColor: 'blue'})).toEqual({profileMeta: {avatarColor: 'blue'}});
        expect(identityPatch(base, {avatarUrl: null})).toEqual({profileMeta: {avatarUrl: null}});
    });
    it('previews local time and handles stale time zone IDs', () => {
        const now = new Date('2026-12-14T17:05:00Z');
        expect(localTime('Asia/Singapore', now)).toBe('01:05');
        expect(localTime('Invalid/City', now)).toBe('');
    });
});
