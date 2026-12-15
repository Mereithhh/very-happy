import { describe, expect, it, vi } from 'vitest';
import type { Session } from '@/sync/storageTypes';
import { getSessionName, getSessionSidebarSubtitle } from './sessionUtils';

vi.mock('@/text', () => ({
  t: (key: string) => ({
    'session.newChat': 'New chat',
    'session.orgBotPrefix': 'Org Bot',
    'session.orgBotSession': 'Org Bot session',
  }[key] ?? 'unknown'),
}));

function session(metadata: Session['metadata']): Session {
  return {
    id: 'session-1',
    seq: 1,
    createdAt: 1,
    updatedAt: 1,
    active: true,
    activeAt: 1,
    metadata,
    metadataVersion: 1,
    agentState: null,
    agentStateVersion: 1,
    thinking: false,
    thinkingAt: 1,
    presence: 'online',
  };
}

describe('getSessionSidebarSubtitle', () => {
  it('identifies machine, agent, and project in the account-level sidebar', () => {
    expect(getSessionSidebarSubtitle(session({
      host: 'office',
      flavor: 'codex',
      path: '/Users/demo/very-happy',
      homeDir: '/Users/demo',
    }))).toBe('office · codex · ~/very-happy');
  });

  it('uses Claude for legacy sessions without a flavor', () => {
    expect(getSessionSidebarSubtitle(session({
      host: 'build',
      path: '/srv/app',
    }))).toBe('build · claude · /srv/app');
  });

  it('B-586: a worktree session also names its branch', () => {
    expect(getSessionSidebarSubtitle(session({
      host: 'office',
      flavor: 'claude',
      path: '/Users/demo/repo.worktrees/vh-swift-river',
      homeDir: '/Users/demo',
      worktree: { branch: 'vh/swift-river', root: '/Users/demo/repo.worktrees/vh-swift-river' },
    }))).toBe('office · claude · ~/repo.worktrees/vh-swift-river · ⎇ vh/swift-river');
  });
});

describe('getSessionName', () => {
  it('returns the summary text when present', () => {
    expect(getSessionName(session({
      host: 'devbox',
      path: '/tmp/vh-bot-abc',
      flavor: 'codex',
      tags: ['org-room'],
      summary: { text: 'Investigate build failure', updatedAt: 1 },
    }))).toBe('Investigate build failure');
  });

  it('never shows a Windows working path as the Bot title', () => {
    const name = (path: string) => getSessionName(session({ path, host: 'win', tags: ['org-room'] }));
    expect(name('C:\\Users\\agent\\Temp\\vh-bot-id')).toBe('Org Bot session');
    expect(name('C:\\work\\demo\\')).toBe('Org Bot · demo');
  });

  it('uses meaningful fallbacks for untitled org-room Bot sessions instead of New chat', () => {
    expect(getSessionName(session({
      host: 'devbox',
      path: '/home/dev/payments-api',
      flavor: 'claude',
      tags: ['org-room'],
    }))).toBe('Org Bot · payments-api');

    expect(getSessionName(session({
      host: 'devbox',
      path: '/tmp/vh-bot-a1b2c3',
      flavor: 'codex',
      tags: ['org-room'],
    }))).toBe('Org Bot · Codex');

    expect(getSessionName(session({
      host: 'devbox',
      path: '/tmp/vh-room-xyz',
      tags: ['org-room'],
    }))).toBe('Org Bot session');

    expect(getSessionName(session({
      host: 'devbox',
      path: '/home/dev/payments-api',
      flavor: 'claude',
    }))).toBe('New chat');
  });
});
