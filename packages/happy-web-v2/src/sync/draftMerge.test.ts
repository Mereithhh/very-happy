import { expect, it } from 'vitest';
import { installBrowserTestGlobals } from '@/testing/browserTestGlobals';

it('a pending composer flush preserves drafts saved and removed by other tabs', async () => {
    installBrowserTestGlobals();
    const { storage } = await import('./storage');
    const { loadSessionDrafts, saveSessionDrafts } = await import('./persistence');
    storage.getState().updateSessionDraft('old', 'sent in a different tab');
    saveSessionDrafts({ other: 'unsent' });
    storage.getState().updateSessionDraft('pending', 'last keystroke');
    expect(loadSessionDrafts()).toEqual({ pending: 'last keystroke', other: 'unsent' });
    storage.getState().updateSessionDraft('pending', null);
    expect(loadSessionDrafts()).toEqual({ other: 'unsent' });
});
