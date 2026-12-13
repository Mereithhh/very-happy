// @vitest-environment happy-dom
import { it, expect } from 'vitest';
import { takeNewChatDraft, saveNewChatDraft, lastNewChatDraftId } from './persistence';

it('B-1057: scopes text, retains multiple sources and consumes each matching draft once', () => {
    saveNewChatDraft('a', 'pending-a', 'original');
    saveNewChatDraft('b', 'pending-b', 'unrelated');
    saveNewChatDraft('a', 'pending-c', 'explicit prefill');
    expect(lastNewChatDraftId('a')).toBe('pending-c');
    expect(takeNewChatDraft('b', { id: 'pending-a' })).toBeUndefined();
    expect(takeNewChatDraft('a', { id: 'pending-a' })?.text).toBe('original');
    expect(takeNewChatDraft('a', { id: 'pending-a' })).toBeUndefined();
    expect(takeNewChatDraft('b')?.text).toBe('unrelated');
    expect(takeNewChatDraft('a')?.text).toBe('explicit prefill');
    expect(takeNewChatDraft('a')).toBeUndefined();
});
