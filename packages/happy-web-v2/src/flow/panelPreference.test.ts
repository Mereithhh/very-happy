// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { panelKey, preferredPanel, readDefaultPanel, saveDefaultPanel } from './panelPreference';

afterEach(() => localStorage.clear());
const a = { key: panelKey('first', 'main'), ready: true };
const b = { key: panelKey('other', 'main'), ready: true };
it('stores an explicit panel per account and clears it without touching another account', () => {
    expect(saveDefaultPanel('', a.key)).toBe(false);
    expect(saveDefaultPanel('alice', a.key)).toBe(true);
    expect(readDefaultPanel('bob')).toBe('');
    saveDefaultPanel('bob', b.key);
    expect(readDefaultPanel('alice')).toBe(a.key);
    expect(saveDefaultPanel('alice', '')).toBe(true);
    expect(readDefaultPanel('alice')).toBe('');
    expect(readDefaultPanel('bob')).toBe(b.key);
});
it('falls back to the picker instead of opening a replacement or offline default', () => {
    expect(preferredPanel([b, a], a.key, null)).toBe(a);
    expect(preferredPanel([b], a.key, null)).toBeUndefined();
    expect(preferredPanel([{ ...a, ready: false }, b], a.key, null)).toBeUndefined();
    expect(preferredPanel([b], '', null)).toBeUndefined();
    expect(preferredPanel([a, b], a.key, '')).toBeUndefined();
    expect(preferredPanel([a, b], a.key, b.key)).toBe(b);
});
it('ignores a malformed preference', () => {
    localStorage.setItem('mmkv:default:flow-default-panel:alice', '["first",1]');
    expect(readDefaultPanel('alice')).toBe('');
});

it('reports storage errors without breaking the picker', () => {
    vi.stubGlobal('localStorage', {
        removeItem() { throw new Error('blocked'); },
        setItem() { throw new Error('blocked'); },
        getItem() { throw new Error('blocked'); },
    });
    try {
        expect(readDefaultPanel('alice')).toBe('');
        expect(saveDefaultPanel('alice', a.key)).toBe(false);
        expect(saveDefaultPanel('alice', '')).toBe(false);
    } finally {
        vi.unstubAllGlobals();
    }
});
