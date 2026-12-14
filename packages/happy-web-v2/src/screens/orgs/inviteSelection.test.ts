import { expect, it } from 'vitest';
import { toggleVisibleMembers } from './inviteSelection';

it('selects and clears only current search results, preserving earlier selections', () => {
    const picked = ['alice', 'bea'];
    const visible = ['bea', 'cal'];
    const all = toggleVisibleMembers(picked, visible);
    expect(all).toEqual(['alice', 'bea', 'cal']);
    expect(toggleVisibleMembers(all, visible)).toEqual(['alice']);
    expect(toggleVisibleMembers(picked, [])).toEqual(['alice', 'bea']);
    expect(picked).toEqual(['alice', 'bea']);
});
