import { automationPermissionModes, editDraft, simpleSchedule, nextSimpleRun, scheduleCron } from './automationForm';
import { describe, expect, it } from 'vitest';
import type { Automation } from '@slopus/happy-wire';
import {
  buildCreate,
  buildUpdate,
  cronLooksValid,
  cronPreview,
  draftFromAutomation,
  emptyDraft,
  epochToLocalInput,
  fireSnippets,
  formatDuration,
  isValidTimeZone,
  joinArgv,
  localInputToEpoch,
  parseDuration,
  precheckFromDraft,
  splitArgv,
  validateDraft,
} from './automationForm';

const base = (over: Partial<Automation> = {}): Automation => ({
  id: 'a1',
  name: 'daily',
  description: 'desc',
  machineId: 'm1',
  status: 'active',
  trigger: { kind: 'cron', expr: '0 9 * * 1-5', tz: 'Asia/Singapore' },
  action: { kind: 'spawn', agent: 'claude', directory: '~/p', prompt: 'hi', model: 'opus', permissionMode: 'yolo', worktree: true, sticky: { key: 'k-{{payload.id}}' } },
  concurrency: 'queue',
  maxRuntimeMs: 2 * 3_600_000,
  nextRunAt: null,
  version: 4,
  lastRunAt: null,
  lastRunStatus: null,
  createdAt: 0,
  updatedAt: 0,
  ...over,
});

describe('durations', () => {
  it('parses the CLI vocabulary and bare minutes', () => {
    expect(parseDuration('5m')).toBe(300_000);
    expect(parseDuration('1h30m')).toBe(5_400_000);
    expect(parseDuration('2d')).toBe(2 * 86_400_000);
    expect(parseDuration(' 90 ')).toBe(90 * 60_000);
    expect(parseDuration('45s')).toBe(45_000);
    expect(parseDuration('')).toBeNull();
    expect(parseDuration('5x')).toBeNull();
    expect(parseDuration('0m')).toBeNull();
  });
  it('formats back to the shortest form that parses again', () => {
    for (const ms of [60_000, 5_400_000, 86_400_000 + 3_600_000, 6 * 3_600_000, 45_000]) {
      expect(parseDuration(formatDuration(ms))).toBe(ms);
    }
    expect(formatDuration(6 * 3_600_000)).toBe('6h');
    expect(formatDuration(0)).toBe('');
  });
});

describe('argv', () => {
  it('splits like a shell would tokenise, without expansion', () => {
    expect(splitArgv('python3 sync.py --since "15 min" \'a b\'')).toEqual(['python3', 'sync.py', '--since', '15 min', 'a b']);
    expect(splitArgv('echo "say \\"hi\\""')).toEqual(['echo', 'say "hi"']);
    expect(splitArgv('  rclone   sync  ')).toEqual(['rclone', 'sync']);
    expect(splitArgv('echo ""')).toEqual(['echo', '']);
    expect(splitArgv('echo $HOME')).toEqual(['echo', '$HOME']);
    expect(splitArgv('bad "quote')).toBeNull();
    expect(splitArgv('')).toEqual([]);
  });
  it('joinArgv round-trips through splitArgv', () => {
    for (const argv of [['a', 'b c', ''], ['echo', 'say "hi"'], ['x\\y']]) {
      expect(splitArgv(joinArgv(argv))).toEqual(argv);
    }
  });
});

describe('cron / tz / datetime helpers', () => {
  it('cronLooksValid accepts five fields and aliases only', () => {
    expect(cronLooksValid('0 9 * * 1-5')).toBe(true);
    expect(cronLooksValid('@daily')).toBe(true);
    expect(cronLooksValid('0 9 * *')).toBe(false);
    expect(cronLooksValid('0 9 * * * *')).toBe(false);
    expect(cronLooksValid('0 9 * * ?')).toBe(false);
  });
  it('isValidTimeZone uses Intl', () => {
    expect(isValidTimeZone('Asia/Singapore')).toBe(true);
    expect(isValidTimeZone('UTC')).toBe(true);
    expect(isValidTimeZone('Mars/Olympus')).toBe(false);
    expect(isValidTimeZone('')).toBe(false);
  });
  it('cronPreview words a valid expression and stays quiet otherwise', () => {
    expect(cronPreview('0 9 * * 1-5', 'UTC', 'en')).toBe('09:00 on weekdays · UTC');
    expect(cronPreview('17 3 */2 * *', 'UTC', 'en')).toBeNull();
    expect(cronPreview('nope', 'UTC', 'zh')).toBeNull();
  });
  it('datetime-local round-trips in the browser zone', () => {
    const at = new Date(2026, 8, 30, 13, 45).getTime();
    expect(epochToLocalInput(at)).toBe('2026-09-30T13:45');
    expect(localInputToEpoch('2026-09-30T13:45')).toBe(at);
    expect(localInputToEpoch('')).toBeNull();
    expect(localInputToEpoch('garbage')).toBeNull();
  });
});

describe('draft ↔ wire', () => {
  it('draftFromAutomation then buildUpdate yields an unchanged diff', () => {
    const a = base();
    const d = draftFromAutomation(a);
    expect(d.triggerKind).toBe('cron');
    expect(d.cronExpr).toBe('0 9 * * 1-5');
    expect(d.stickyKey).toBe('k-{{payload.id}}');
    expect(d.maxRuntime).toBe('2h');
    const r = buildUpdate(d, a);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.body).toEqual({ version: 4 });
      expect(r.changed).toBe(false);
    }
  });
  it('buildUpdate sends only what changed, with the version CAS', () => {
    const a = base();
    const d = draftFromAutomation(a);
    d.description = '';
    d.triggerKind = 'manual';
    d.concurrency = 'skip';
    d.model = '';
    const r = buildUpdate(d, a);
    expect(r.ok && r.body).toEqual({
      version: 4,
      description: null,
      trigger: { kind: 'manual' },
      concurrency: 'skip',
      action: { kind: 'spawn', agent: 'claude', directory: '~/p', prompt: 'hi', permissionMode: 'yolo', worktree: true, sticky: { key: 'k-{{payload.id}}' } },
    });
  });
  it('script and send drafts round-trip', () => {
    const script = base({ action: { kind: 'script', command: ['python3', 'sync.py', '--since', '15 min'], cwd: '/srv' }, trigger: { kind: 'interval', everyMs: 900_000, anchorAt: 5 } });
    const d = draftFromAutomation(script);
    expect(d.scriptCommand).toBe('python3 sync.py --since "15 min"');
    expect(d.intervalEvery).toBe('15m');
    const r = buildUpdate(d, script);
    expect(r.ok && r.body).toEqual({ version: 4 });
    const send = base({ action: { kind: 'send', sessionId: 's1', prompt: 'ping' }, trigger: { kind: 'once', at: new Date(2030, 0, 1, 8, 0).getTime() } });
    const d2 = draftFromAutomation(send);
    expect(d2.sendSessionId).toBe('s1');
    expect(d2.onceAt).toBe('2030-01-01T08:00');
    const r2 = buildUpdate(d2, send);
    expect(r2.ok && r2.body).toEqual({ version: 4 });
  });
  it('B-924: a send to the main agent needs no session id, round-trips, and old sessionId sends stay as they were', () => {
    const d = emptyDraft({ name: 'brief', machineId: 'm1', triggerKind: 'manual', actionKind: 'send', sendTarget: 'main-agent', sendSessionId: '', prompt: 'brief me' });
    expect(validateDraft(d)).toEqual({});
    const r = buildCreate(d);
    expect(r.ok && r.body.action).toEqual({ kind: 'send', target: 'main-agent', prompt: 'brief me' });
    // a stale session id typed before switching is not sent
    const r1 = buildCreate({ ...d, sendSessionId: 's-old' });
    expect(r1.ok && r1.body.action).toEqual({ kind: 'send', target: 'main-agent', prompt: 'brief me' });

    const stored = base({ action: { kind: 'send', target: 'main-agent', prompt: 'brief me' } });
    const d2 = draftFromAutomation(stored);
    expect(d2.sendTarget).toBe('main-agent');
    expect(d2.sendSessionId).toBe('');
    const r2 = buildUpdate(d2, stored);
    expect(r2.ok && r2.body).toEqual({ version: 4 });
    // switching back to a session needs the id, then sends it instead of the target
    const back = { ...d2, sendTarget: 'session' as const };
    expect(validateDraft(back)).toEqual({ sendSessionId: 'session' });
    const r3 = buildUpdate({ ...back, sendSessionId: 's9' }, stored);
    expect(r3.ok && r3.body.action).toEqual({ kind: 'send', sessionId: 's9', prompt: 'brief me' });

    const legacy = draftFromAutomation(base({ action: { kind: 'send', sessionId: 's1', prompt: 'ping' } }));
    expect(legacy.sendTarget).toBe('session');
    expect(legacy.sendSessionId).toBe('s1');
  });
  it('buildCreate produces a wire-valid body and omits blanks', () => {
    const d = emptyDraft({ name: 'nightly', machineId: 'm1', triggerKind: 'interval', intervalEvery: '1h', actionKind: 'script', scriptCommand: 'rclone sync a b:c', maxRuntime: '30m' });
    const r = buildCreate(d);
    expect(r.ok && r.body).toEqual({
      name: 'nightly',
      machineId: 'm1',
      trigger: { kind: 'interval', everyMs: 3_600_000 },
      action: { kind: 'script', command: ['rclone', 'sync', 'a', 'b:c'] },
      concurrency: 'skip',
      maxRuntimeMs: 1_800_000,
    });
  });
  it('validateDraft reports every bad field by key', () => {
    const d = emptyDraft({ name: 'Bad Name', machineId: '', cronExpr: '0 9', cronTz: 'Nowhere/Land', actionKind: 'spawn', directory: '', prompt: '', maxRuntime: '10s' });
    expect(validateDraft(d)).toEqual({ name: 'name', machineId: 'machine', cronExpr: 'cron', cronTz: 'tz', directory: 'directory', prompt: 'prompt', maxRuntime: 'maxRuntime' });
    expect(validateDraft(emptyDraft({ name: 'x', machineId: 'm', triggerKind: 'interval', intervalEvery: '30s', actionKind: 'script', scriptCommand: 'bad "q' }))).toEqual({ intervalEvery: 'interval', scriptCommand: 'script' });
    expect(validateDraft(emptyDraft({ name: 'x', machineId: 'm', triggerKind: 'once', onceAt: '', actionKind: 'send', sendSessionId: '', prompt: 'p' }))).toEqual({ onceAt: 'once', sendSessionId: 'session' });
    expect(buildCreate(d).ok).toBe(false);
  });
});

describe('fireSnippets', () => {
  it('names the automation in every snippet', () => {
    const s = fireSnippets('tanka-dm');
    expect(s.cli).toBe('very-happy auto fire tanka-dm');
    expect(s.cliPayload).toContain('--payload-json');
    expect(s.cliPayload).toContain('--dedupe-key');
    expect(s.mcp.startsWith('automation_fire({ name: "tanka-dm"')).toBe(true);
  });
});

describe('B-548 precheck in the form', () => {
  it('builds a shell or argv precheck and leaves it out when off', () => {
    const d = emptyDraft({ name: 'n', machineId: 'm', directory: '/r', prompt: 'p' });
    expect(buildCreate(d)).toMatchObject({ ok: true });
    expect((buildCreate(d) as { body: object }).body).not.toHaveProperty('precheck');
    const shell = { ...d, precheckEnabled: true, precheckCommand: ' test -s x ', precheckTimeout: '30s', precheckIncludeOutput: true, precheckCwd: '~/c' };
    expect(precheckFromDraft(shell)).toEqual({ shell: 'test -s x', cwd: '~/c', timeoutMs: 30_000, includeOutput: true });
    expect((buildCreate(shell) as { body: { precheck: unknown } }).body.precheck).toEqual({ shell: 'test -s x', cwd: '~/c', timeoutMs: 30_000, includeOutput: true });
    expect(precheckFromDraft({ ...shell, precheckMode: 'argv', precheckCommand: './has-new "a b"', precheckTimeout: '', precheckIncludeOutput: false, precheckCwd: '' })).toEqual({ command: ['./has-new', 'a b'] });
  });
  it('validates the check command and timeout only when enabled', () => {
    const d = emptyDraft({ name: 'n', machineId: 'm', directory: '/r', prompt: 'p', precheckCommand: '', precheckTimeout: '99m' });
    expect(validateDraft(d)).toEqual({});
    expect(validateDraft({ ...d, precheckEnabled: true })).toEqual({ precheckCommand: 'precheckCommand', precheckTimeout: 'precheckTimeout' });
    expect(validateDraft({ ...d, precheckEnabled: true, precheckMode: 'argv', precheckCommand: '"open', precheckTimeout: '10m' })).toEqual({ precheckCommand: 'precheckCommand' });
  });
  it('round-trips an automation and sends only a changed precheck (null removes; older servers have none)', () => {
    const gated = base({ precheck: { command: ['./check', 'x y'], timeoutMs: 90_000, includeOutput: true } });
    const d = draftFromAutomation(gated);
    expect(d).toMatchObject({ precheckEnabled: true, precheckMode: 'argv', precheckCommand: './check "x y"', precheckTimeout: '1m30s', precheckIncludeOutput: true });
    expect(buildUpdate(d, gated)).toMatchObject({ ok: true, changed: false });
    const off = buildUpdate({ ...d, precheckEnabled: false }, gated) as { body: { precheck?: unknown } };
    expect(off.body.precheck).toBeNull();
    const fromOld = base();
    expect(buildUpdate(draftFromAutomation(fromOld), fromOld)).toMatchObject({ changed: false });
    const added = buildUpdate({ ...draftFromAutomation(fromOld), precheckEnabled: true, precheckCommand: 'true' }, fromOld) as { body: { precheck?: unknown } };
    expect(added.body.precheck).toEqual({ shell: 'true' });
  });
});


describe('B-649 project field', () => {
  it('create sends projectId only when chosen; an older server without projectId reads as none', () => {
    const d = draftFromAutomation(base());
    expect(d.projectId).toBe('');
    const plain = buildCreate({ ...d, name: 'x1' });
    expect(plain.ok && 'projectId' in plain.body).toBe(false);
    const withProject = buildCreate({ ...d, name: 'x2', projectId: 'p1' });
    expect(withProject.ok && withProject.body.projectId).toBe('p1');
  });
  it('update sends a changed project, null to detach, nothing when unchanged', () => {
    const a = { ...base(), projectId: 'p1' };
    const d = draftFromAutomation(a);
    expect(d.projectId).toBe('p1');
    const same = buildUpdate(d, a);
    expect(same.ok && same.changed).toBe(false);
    const moved = buildUpdate({ ...d, projectId: 'p2' }, a);
    expect(moved.ok && moved.body.projectId).toBe('p2');
    const detached = buildUpdate({ ...d, projectId: '' }, a);
    expect(detached.ok && detached.body.projectId).toBeNull();
  });
});

describe('B-1057 schedule shortcuts', () => {
  it('keeps custom cron distinct, and converts weekday wall time without using the device zone', () => {
    expect(simpleSchedule('*/20 1-5 * * MON')).toBeNull();
    expect(scheduleCron(true, '09:35')).toBe('35 9 * * 1-5');
    expect(simpleSchedule('35 9 * * 1-5')).toEqual({ weekdays: true, time: '09:35' });
    expect(nextSimpleRun('35 9 * * 1-5', ' Asia/Singapore ', Date.parse('2026-12-11T01:35Z'))).toBe(Date.parse('2026-12-14T01:35Z'));
    expect(nextSimpleRun('35 9 * * *', 'BAD/TZ', 0)).toBeNull();
  });
  it('skips nonexistent local time on the DST boundary', () => {
    expect(nextSimpleRun('30 2 * * *', 'America/New_York', Date.parse('2026-03-08T05:00Z'))).toBe(Date.parse('2026-03-09T06:30Z'));
  });
});

it('lists only valid automation policies, resets cross-agent selections and rejects invalid saved modes', () => {
  const keys = (agent: string) => automationPermissionModes(agent).map(mode => mode.key);
  expect(keys('codex')).toEqual(['default', 'read-only', 'safe-yolo', 'yolo']);
  expect(keys('openclaw')).toEqual([]);
  expect(keys('gemini')).not.toContain('acceptEdits');
  expect(keys('agy')).toContain('plan');
  const draft = emptyDraft({ actionKind: 'spawn', agent: 'codex', permissionMode: 'plan', model: 'test' });
  expect(validateDraft(draft).permissionMode).toBe('permission');
  expect(editDraft(draft, 'agent', 'claude')).toMatchObject({ permissionMode: '', model: '' });
});
