import { describe, expect, it } from 'vitest';
import { didOpenSessionWorkspace, isHistoryPanel, isSessionWorkspaceVisible, readSessionPanel, readSubagentTarget, toggleHistoryPanel, withSessionPanel, withSubagentPanel } from './sessionPanelState';

describe('session panel URL state (B-208)', () => {
  it('accepts the public panel names', () => {
    expect(readSessionPanel(withSessionPanel(new URLSearchParams(), 'issue').get('panel'))).toBe('issue');
    expect(readSessionPanel('changes')).toBe('changed');
    expect(readSessionPanel('files')).toBe('all');
    expect(readSessionPanel('browse')).toBe('browse');
    expect(readSessionPanel('btw')).toBe('btw');
    expect(readSessionPanel('agent')).toBe('subagent');
    expect(readSessionPanel('notes')).toBe('notes');
    expect(readSessionPanel('web')).toBe('web');
    expect(readSessionPanel('board')).toBe('board');
    expect(readSessionPanel('changed')).toBeNull();
    expect(readSessionPanel(null)).toBeNull();
  });

  it('updates only panel and preserves unrelated query state', () => {
    const start = new URLSearchParams('foo=1&panel=changes');
    expect(withSessionPanel(start, 'browse').toString()).toBe('foo=1&panel=browse');
    expect(withSessionPanel(start, null).toString()).toBe('foo=1');
    expect(withSessionPanel(start, 'btw').toString()).toBe('foo=1&panel=btw');
    expect(start.toString()).toBe('foo=1&panel=changes');
  });

  it('carries the sub-agent target and drops it when the drawer closes (B-317)', () => {
    const opened = withSubagentPanel(new URLSearchParams('foo=1'), 'msg-7');
    expect(opened.toString()).toBe('foo=1&panel=agent&sub=msg-7');
    expect(readSubagentTarget(opened)).toBe('msg-7');
    // A stale target would resurrect the wrong card the next time the drawer
    // opens, so every other tab clears it.
    expect(withSessionPanel(opened, null).toString()).toBe('foo=1');
    expect(withSessionPanel(opened, 'changed').toString()).toBe('foo=1&panel=changes');
    expect(withSessionPanel(opened, 'notes').toString()).toBe('foo=1&panel=notes');
    expect(withSessionPanel(opened, 'web').toString()).toBe('foo=1&panel=web');
    expect(readSubagentTarget(new URLSearchParams('panel=agent'))).toBeNull();
  });
});

describe('preview / clipboard history panel (B-602)', () => {
  it('round-trips through ?panel= and clears a stale sub-agent target', () => {
    expect(readSessionPanel('previews')).toBe('previews');
    expect(readSessionPanel('clipboard')).toBe('clipboard');
    const opened = withSubagentPanel(new URLSearchParams('foo=1'), 'msg-7');
    expect(withSessionPanel(opened, 'previews').toString()).toBe('foo=1&panel=previews');
    expect(withSessionPanel(opened, 'clipboard').toString()).toBe('foo=1&panel=clipboard');
  });

  it('only the two history tabs count as history', () => {
    expect(isHistoryPanel('previews')).toBe(true);
    expect(isHistoryPanel('clipboard')).toBe(true);
    for (const tab of ['changed', 'all', 'browse', 'btw', 'subagent', 'notes', 'web', null] as const) {
      expect(isHistoryPanel(tab)).toBe(false);
    }
  });

  it('a dock chip toggles its own tab and switches from any other', () => {
    expect(toggleHistoryPanel(null, 'previews')).toBe('previews');
    expect(toggleHistoryPanel('previews', 'previews')).toBeNull();
    expect(toggleHistoryPanel('previews', 'clipboard')).toBe('clipboard');
    expect(toggleHistoryPanel('browse', 'clipboard')).toBe('clipboard');
  });
});

describe('session workspace and main agent dock (B-1000)', () => {
  const sessionLocation = (search: string, key = '1') => ({ pathname: '/session/s1', search, hash: '', key });

  it('hides an open workspace on dock open, restores it on dock close, and gives a newly opened workspace priority', () => {
    const board = sessionLocation('?panel=board');
    const files = sessionLocation('?panel=browse', '2');
    let dockOpen = false;
    const visible = () => isSessionWorkspaceVisible(true, dockOpen, true);
    expect(visible()).toBe(true);

    dockOpen = true;
    expect(didOpenSessionWorkspace(board, board)).toBe(false);
    expect(visible()).toBe(false);
    expect(readSessionPanel(new URLSearchParams(board.search).get('panel'))).toBe('board');

    dockOpen = false;
    expect(visible()).toBe(true);

    dockOpen = true;
    expect(visible()).toBe(false);
    if (didOpenSessionWorkspace(board, files)) dockOpen = false;
    expect(dockOpen).toBe(false);
    expect(visible()).toBe(true);
  });

  it.each([
    ['?panel=changes', '&review=1'],
    ['?panel=browse', '&pinFile=%2Frepo%2FREADME.md'],
  ])('reopens the workspace for a request on %s and ignores consumption', (search, intent) => {
    const previous = sessionLocation(search);
    const requested = sessionLocation(search + intent, '2');
    expect(didOpenSessionWorkspace(previous, requested)).toBe(true);
    expect(didOpenSessionWorkspace(requested, previous)).toBe(false);
  });

  it('handles changes to the target or re-opening the same tab and ignores unrelated query changes', () => {
    const previous = sessionLocation('?panel=artifacts&art=one');
    expect(didOpenSessionWorkspace(previous, sessionLocation('?panel=artifacts&art=two', '2'))).toBe(true);
    expect(didOpenSessionWorkspace(previous, sessionLocation(previous.search, '2'))).toBe(true);
    expect(didOpenSessionWorkspace(previous, sessionLocation(previous.search + '&other=1', '2'))).toBe(false);
    expect(didOpenSessionWorkspace(previous, { ...previous, hash: '#anchor', key: '2' })).toBe(false);
    expect(didOpenSessionWorkspace(previous, sessionLocation('', '2'))).toBe(false);
    expect(isSessionWorkspaceVisible(true, true, false)).toBe(true);
  });
});
