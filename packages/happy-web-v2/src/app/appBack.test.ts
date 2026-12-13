import { describe, it, expect } from 'vitest';
import {
  backParentPath,
  resolveBackTarget,
  backNavigation,
  isListDetail,
  nextNavDepth,
  matchBackChord,
  navHubFor,
  type BackOrigin,
} from './appBack';

// ---------------------------------------------------------------------------
// the parent table — one case per route the app can be standing on
// ---------------------------------------------------------------------------

describe('backParentPath', () => {
  const cases: Array<[string, string, BackOrigin | null, string | null]> = [
    // route,                    search,        origin,   parent
    ['/', '', null, null],
    ['', '', null, null],
    ['/login', '', null, null],
    ['/signup', '', null, null],
    ['/board', '', null, '/'],
    ['/teams', '', '/teams', '/'],
    ['/teams/demo', '', '/teams/demo', '/teams'],
    ['/session/abc', '', '/teams/demo', '/teams/demo'],
    ['/board', '', 'board', '/'], // never points at itself
    ['/session/abc', '', null, '/'],
    ['/session/abc', '?org=alpha&panel=files', 'board', '/org/alpha'],
    ['/org/alpha/rooms/r/standalone', '', null, '/org/alpha/rooms'],
    ['/org/alpha/rooms', '', null, '/org/alpha'],
    ['/session/abc', '?org=../alpha', null, '/'],
    ['/session/abc', '', 'home', '/'],
    ['/session/abc', '', 'board', '/board'],
    ['/terminal', '', null, '/'],
    ['/terminal', '', 'board', '/'], // the picker is a chooser, not a board child
    ['/terminal/m1', '', null, '/'],
    ['/terminal/m1', '?tid=t1', null, '/'],
    ['/terminal/m1', '?tid=t1', 'board', '/board'],
    ['/machine/m1', '', null, '/settings/machines'],
    // B-796: secondary pages walk up their own hierarchy
    ['/projects', '', null, '/'],
    ['/projects/p1', '', 'board', '/projects'],
    ['/projects/p1/settings', '', null, '/projects/p1'],
    ['/automations', '', null, '/'],
    ['/automations/new', '', null, '/automations'],
    ['/automations/a1', '', null, '/automations'],
    ['/automations/a1/edit', '', null, '/automations/a1'],
    ['/machine/m1/panel/x', '', null, '/machine/m1'],
    ['/todos', '', null, '/'],
    ['/people', '', null, '/'],
    ['/notes', '', null, '/'],
    ['/machine/m1', '', 'board', '/settings/machines'], // IA wins over origin
    ['/settings', '', null, '/'],
    ['/settings/', '', null, '/'],
    ['/settings/appearance', '', null, '/settings'],
    ['/settings/diagnostics', '', null, '/settings'],
    ['/assistant', '', null, '/'],
    ['/whatever-unknown', '', null, '/'],
  ];
  for (const [pathname, search, origin, expected] of cases) {
    it(`${pathname || '(empty)'}${search}${origin ? ` from ${origin}` : ''} → ${expected}`, () => {
      expect(backParentPath(pathname, search, origin)).toBe(expected);
    });
  }
});

describe('navHubFor', () => {
  it('recognises the two list surfaces and nothing else', () => {
    expect(navHubFor('/')).toBe('home');
    expect(navHubFor('/teams')).toBe('/teams');
    expect(navHubFor('/teams/demo')).toBe('/teams/demo');
    expect(navHubFor('/teams/demo/nested')).toBe(null);
    expect(navHubFor('/board')).toBe('board');
    expect(navHubFor('/board/')).toBe('board');
    expect(navHubFor('/session/a')).toBe(null);
    expect(navHubFor('/settings')).toBe(null);
  });
});

// ---------------------------------------------------------------------------
// history vs hierarchy
// ---------------------------------------------------------------------------

describe('resolveBackTarget', () => {
  it('B-1057 goes back to the issue that opened a session, keeping org navigation scoped', () => {
    const ctx = { pathname: '/session/s1', search: '', pinnedSidebar: false, origin: null, depth: 2,
      trail: ['/issues', '/issues/VH-3', '/session/s1'] };
    expect(resolveBackTarget(ctx)).toEqual({ kind: 'history' });
    expect(resolveBackTarget({ ...ctx, search: '?org=example' }).kind).not.toBe('history');
  });
  it('prefers real in-app history — this is what returns you to the previous chat', () => {
    expect(
      resolveBackTarget({ pathname: '/session/a', search: '', depth: 1, origin: 'home' }),
    ).toEqual({ kind: 'history' });
    expect(
      resolveBackTarget({ pathname: '/settings/appearance', search: '', depth: 3, origin: null }),
    ).toEqual({ kind: 'history' });
  });

  it('falls back to the hierarchical parent with an empty stack (deep link / cold start / reload)', () => {
    expect(
      resolveBackTarget({ pathname: '/session/a', search: '', depth: 0, origin: null }),
    ).toEqual({ kind: 'path', to: '/' });
    expect(
      resolveBackTarget({ pathname: '/session/a', search: '', depth: 0, origin: 'board' }),
    ).toEqual({ kind: 'path', to: '/board' });
    expect(
      resolveBackTarget({ pathname: '/terminal/m1', search: '?tid=t1', depth: 0, origin: 'board' }),
    ).toEqual({ kind: 'path', to: '/board' });
    expect(
      resolveBackTarget({ pathname: '/settings/appearance', search: '', depth: 0, origin: null }),
    ).toEqual({ kind: 'path', to: '/settings' });
    expect(
      resolveBackTarget({ pathname: '/settings', search: '', depth: 0, origin: null }),
    ).toEqual({ kind: 'path', to: '/' });
    expect(
      resolveBackTarget({ pathname: '/machine/m1', search: '', depth: 0, origin: null }),
    ).toEqual({ kind: 'path', to: '/settings/machines' });
    expect(
      resolveBackTarget({ pathname: '/board', search: '', depth: 0, origin: 'board' }),
    ).toEqual({ kind: 'path', to: '/' });
  });

  it('shows nothing at the root, even with history behind it', () => {
    expect(resolveBackTarget({ pathname: '/', search: '', depth: 0, origin: null })).toEqual({
      kind: 'none',
    });
    expect(resolveBackTarget({ pathname: '/', search: '', depth: 5, origin: 'board' })).toEqual({
      kind: 'none',
    });
    expect(resolveBackTarget({ pathname: '/login', search: '', depth: 2, origin: null })).toEqual({
      kind: 'none',
    });
  });
});

// ---------------------------------------------------------------------------
// B-946: no sidebar on screen → the LIST is the level above a conversation
// (Owner 11-21: on a phone the back arrow returned to the previous session)
// ---------------------------------------------------------------------------

describe('resolveBackTarget — pinned sidebar × in-app history × origin', () => {
  const origins: Array<[string, BackOrigin | null, string]> = [
    ['home', 'home', '/'],
    ['board', 'board', '/board'],
    ['teams', '/teams/demo', '/teams/demo'],
  ];

  for (const [name, origin, hub] of origins) {
    it(`no sidebar, history: a session opened from ${name} goes back to ${hub}, not the session behind`, () => {
      const trail = [hub, '/session/a', '/session/b'];
      expect(
        resolveBackTarget({ pathname: '/session/b', search: '', depth: 2, origin, pinnedSidebar: false, trail }),
      ).toEqual({ kind: 'pop', index: 0, to: hub, delta: -2 });
    });

    it(`no sidebar, no history (deep link / cold start): ${name} → ${hub} by replacing`, () => {
      expect(
        resolveBackTarget({ pathname: '/session/a', search: '', depth: 0, origin, pinnedSidebar: false, trail: ['/session/a'] }),
      ).toEqual({ kind: 'path', to: hub });
    });

    it(`sidebar on screen, history: ${name} keeps "go back to the previous page" (desktop unchanged)`, () => {
      const trail = [hub, '/session/a', '/session/b'];
      expect(
        resolveBackTarget({ pathname: '/session/b', search: '', depth: 2, origin, pinnedSidebar: true, trail }),
      ).toEqual({ kind: 'history' });
    });

    it(`sidebar on screen, no history: ${name} → ${hub} by replacing`, () => {
      expect(
        resolveBackTarget({ pathname: '/session/a', search: '', depth: 0, origin, pinnedSidebar: true, trail: [] }),
      ).toEqual({ kind: 'path', to: hub });
    });
  }

  it('no sidebar: an open terminal also returns to its list (edge swipe / arrow share this)', () => {
    expect(
      resolveBackTarget({
        pathname: '/terminal/m1',
        search: '?tid=t1',
        depth: 1,
        origin: 'board',
        pinnedSidebar: false,
        trail: ['/board', '/terminal/m1'],
      }),
    ).toEqual({ kind: 'pop', index: 0, to: '/board', delta: -1 });
  });

  it('no sidebar: the list is gone from the stack → replace (never walk into a conversation)', () => {
    expect(
      resolveBackTarget({
        pathname: '/session/b',
        search: '',
        depth: 2,
        origin: 'home',
        pinnedSidebar: false,
        trail: ['/settings', '/session/a', '/session/b'],
      }),
    ).toEqual({ kind: 'path', to: '/' });
  });

  it('no sidebar: only conversations are re-routed — settings still walk up in history', () => {
    expect(
      resolveBackTarget({
        pathname: '/settings/appearance',
        search: '',
        depth: 2,
        origin: null,
        pinnedSidebar: false,
        trail: ['/', '/settings', '/settings/appearance'],
      }),
    ).toEqual({ kind: 'history' });
  });

  it('no sidebar: the root still hides the control', () => {
    expect(
      resolveBackTarget({ pathname: '/', search: '', depth: 2, origin: 'board', pinnedSidebar: false, trail: ['/', '/board', '/'] }),
    ).toEqual({ kind: 'none' });
  });
});

describe('isListDetail', () => {
  it('sessions and open terminals are list details; the picker and the rest are not', () => {
    expect(isListDetail('/session/abc')).toBe(true);
    expect(isListDetail('/terminal/m1')).toBe(true);
    expect(isListDetail('/terminal')).toBe(false);
    expect(isListDetail('/board')).toBe(false);
    expect(isListDetail('/teams/demo')).toBe(false);
    expect(isListDetail('/')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// chord
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// deep link → repeated back must reach home (B-798 P0-2)
// ---------------------------------------------------------------------------

/** A browser history stack driven by the real resolver + navigation mapping +
 *  depth tracker: what pressing the in-app back control N times does. */
function pressBackRepeatedly(deepLink: string, presses: number): string[] {
  const stack = [deepLink];
  let index = 0;
  let depth = 0; // fresh document — the deep-link / cold-start case
  const visited = [deepLink];
  for (let i = 0; i < presses; i++) {
    const [pathname, search = ''] = stack[index].split(/(?=\?)/);
    const target = resolveBackTarget({ pathname, search, depth, origin: null });
    const nav = backNavigation(target);
    if (!nav) break;
    if ('delta' in nav) {
      index += nav.delta;
      depth = nextNavDepth(depth, 'POP');
    } else if (nav.replace) {
      stack[index] = nav.to;
      depth = nextNavDepth(depth, 'REPLACE');
    } else {
      stack.splice(index + 1, stack.length, nav.to);
      index += 1;
      depth = nextNavDepth(depth, 'PUSH');
    }
    visited.push(stack[index]);
  }
  return visited;
}

describe('backNavigation', () => {
  it('maps history to -1 and the parent fallback to a REPLACE', () => {
    expect(backNavigation({ kind: 'history' })).toEqual({ delta: -1 });
    expect(backNavigation({ kind: 'path', to: '/settings' })).toEqual({ to: '/settings', replace: true });
    expect(backNavigation({ kind: 'none' })).toBe(null);
  });

  it('depth: PUSH +1, POP −1 (floored), REPLACE unchanged', () => {
    expect(nextNavDepth(0, 'PUSH')).toBe(1);
    expect(nextNavDepth(2, 'POP')).toBe(1);
    expect(nextNavDepth(0, 'POP')).toBe(0);
    expect(nextNavDepth(3, 'REPLACE')).toBe(3);
  });

  const deepLinks: Array<[string, string[]]> = [
    ['/settings/account', ['/settings/account', '/settings', '/']],
    ['/teams/demo', ['/teams/demo', '/teams', '/']],
    ['/projects/p1/settings', ['/projects/p1/settings', '/projects/p1', '/projects', '/']],
    ['/machine/m1', ['/machine/m1', '/settings/machines', '/settings', '/']],
    ['/session/abc', ['/session/abc', '/']],
  ];
  for (const [link, path] of deepLinks) {
    it(`deep link ${link}: repeated back climbs to / and stops — no child ↔ parent loop`, () => {
      expect(pressBackRepeatedly(link, 10)).toEqual(path);
    });
  }
});

describe('matchBackChord', () => {
  function ev(over: Partial<Parameters<typeof matchBackChord>[0]> = {}) {
    return {
      metaKey: false, ctrlKey: false, altKey: false, shiftKey: false,
      key: '', code: '', target: null,
      ...over,
    };
  }

  const fakeInput = { tagName: 'INPUT', classList: { contains: () => false } } as unknown as EventTarget;
  const fakeXtermTa = {
    tagName: 'TEXTAREA',
    classList: { contains: (n: string) => n === 'xterm-helper-textarea' },
  } as unknown as EventTarget;

  it('matches ⌘[ (by key and by code, for non-US layouts)', () => {
    expect(matchBackChord(ev({ metaKey: true, key: '[', code: 'BracketLeft' }))).toBe(true);
    expect(matchBackChord(ev({ metaKey: true, key: '“', code: 'BracketLeft' }))).toBe(true);
  });

  it('matches Alt+←', () => {
    expect(matchBackChord(ev({ altKey: true, key: 'ArrowLeft', code: 'ArrowLeft' }))).toBe(true);
  });

  it('rejects other combos and bare keys', () => {
    expect(matchBackChord(ev({ key: '[', code: 'BracketLeft' }))).toBe(false);
    expect(matchBackChord(ev({ key: 'ArrowLeft', code: 'ArrowLeft' }))).toBe(false);
    expect(matchBackChord(ev({ metaKey: true, shiftKey: true, key: '[', code: 'BracketLeft' }))).toBe(false);
    expect(matchBackChord(ev({ ctrlKey: true, key: '[', code: 'BracketLeft' }))).toBe(false);
    expect(matchBackChord(ev({ metaKey: true, altKey: true, key: 'ArrowLeft' }))).toBe(false);
    expect(matchBackChord(ev({ metaKey: true, key: ']', code: 'BracketRight' }))).toBe(false);
  });

  it('Alt+← never fires in an editable target — it is word-left there, and in the shell', () => {
    expect(matchBackChord(ev({ altKey: true, key: 'ArrowLeft', target: fakeInput }))).toBe(false);
    // Unlike ⌥W in viewShortcuts.ts, the xterm textarea is NOT an exception:
    // Alt+← is a real readline binding inside the terminal.
    expect(matchBackChord(ev({ altKey: true, key: 'ArrowLeft', target: fakeXtermTa }))).toBe(false);
  });

  it('⌘[ fires on every target — including the terminal, which is the point', () => {
    expect(matchBackChord(ev({ metaKey: true, key: '[', code: 'BracketLeft', target: fakeInput }))).toBe(true);
    expect(matchBackChord(ev({ metaKey: true, key: '[', code: 'BracketLeft', target: fakeXtermTa }))).toBe(true);
  });
});
