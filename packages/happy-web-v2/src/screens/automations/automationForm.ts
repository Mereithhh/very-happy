/**
 * B-498: the create / edit form as data — a flat `AutomationDraft` the inputs
 * bind to, `draftFromAutomation` to open an existing one, `buildCreate` /
 * `buildUpdate` to turn a draft into the wire body (validated with the wire
 * zod schemas so the server never sees a shape the CLI would refuse), and the
 * field-level validation the form shows before submit. Pure, unit-tested.
 */
import {
  AGY_NATIVE_PARITY_CAPABILITY,
  AUTOMATION_MAX_INTERVAL_MS,
  AUTOMATION_MIN_INTERVAL_MS,
  AUTOMATION_NAME_PATTERN,
  AUTOMATION_PRECHECK_MAX_TIMEOUT_MS,
  AutomationCreateSchema,
  AutomationUpdateSchema,
  type Automation,
  type AutomationAction,
  type AutomationCreate,
  type AutomationPrecheck,
  type AutomationTrigger,
  type AutomationUpdate,
} from '@slopus/happy-wire';
import { getHardcodedPermissionModes } from '@/components/modelModeOptions';
import { describeCron } from './automationPresentation';
import type { AgentProfileRef } from '@slopus/happy-wire';

export const TRIGGER_KINDS = ['cron', 'interval', 'once', 'manual'] as const;
export const ACTION_KINDS = ['spawn', 'send', 'script'] as const;
/** mirrors the CLI's SPAWN_AGENTS / ALLOWED_SPAWN_PERMISSION_MODES (the daemon is the enforcer) */
// B-970b: dsh (DeepSeek Harness) — the daemon has spawned it since B-952; its runs take a DeepSeek account.
export const SPAWN_AGENTS = ['claude', 'codex', 'pi', 'dsh', 'agy', 'gemini', 'openclaw'] as const;
/** B-728 (UI-P1-10): product names for the agent select — the value stays the CLI id. */
export const SPAWN_AGENT_LABELS: Record<(typeof SPAWN_AGENTS)[number], string> = {
    claude: 'Claude Code', codex: 'Codex', pi: 'pi', dsh: 'DeepSeek Harness', agy: 'Antigravity', gemini: 'Gemini', openclaw: 'OpenClaw',
};
// Only modes that the remote spawn allowlist can carry. A saved Claude
// 'yolo' is a supported alias and must survive unrelated edits.
const spawnModes = new Set(['default', 'acceptEdits', 'plan', 'yolo', 'bypassPermissions', 'read-only', 'safe-yolo']);
export function automationPermissionModes(agent: string, translate: Parameters<typeof getHardcodedPermissionModes>[1] = key => key) {
  return getHardcodedPermissionModes(agent, translate, agent === 'agy' ? [AGY_NATIVE_PARITY_CAPABILITY] : [])
    .filter(mode => spawnModes.has(mode.key));
}
export function canonicalAutomationMode(agent: string, mode: string): string {
  return mode === 'yolo' && ['claude', 'pi', 'dsh', 'agy'].includes(agent) ? 'bypassPermissions' : mode;
}
/** B-548: a precheck is one shell line or an argv (split like the script command) */
export const PRECHECK_MODES = ['shell', 'argv'] as const;
/** B-924: a send goes to one session, or to the account's main agent (resolved by the server at run time). */
export const SEND_TARGETS = ['session', 'main-agent'] as const;

export interface AutomationDraft {
  /** B-649: sessions this automation spawns join this project ('' = none). */
  projectId: string;
  name: string;
  description: string;
  machineId: string;
  triggerKind: (typeof TRIGGER_KINDS)[number];
  cronExpr: string;
  cronTz: string;
  /** "5m", "1h30m", "2d" — see parseDuration */
  intervalEvery: string;
  /** datetime-local value in the browser's zone */
  onceAt: string;
  actionKind: (typeof ACTION_KINDS)[number];
  agent: string;
  directory: string;
  model: string;
  permissionMode: string;
  worktree: boolean;
  stickyKey: string;
  /** B-850d/e: the run's account (undefined = project default > machine default; null = machine login). */
  agentProfile?: AgentProfileRef | null;
  prompt: string;
  sendSessionId: string;
  /** B-924 `session` = `sendSessionId`; `main-agent` = `target: 'main-agent'` (no session id). */
  sendTarget: (typeof SEND_TARGETS)[number];
  /** one shell-ish line; see splitArgv */
  scriptCommand: string;
  scriptCwd: string;
  concurrency: 'skip' | 'queue';
  /** "6h", "30m" */
  maxRuntime: string;
  /** B-548 optional gate before the action */
  precheckEnabled: boolean;
  precheckMode: (typeof PRECHECK_MODES)[number];
  /** the shell line, or an argv line (see splitArgv) */
  precheckCommand: string;
  precheckCwd: string;
  /** "60s", "2m" — blank = daemon default (60s) */
  precheckTimeout: string;
  precheckIncludeOutput: boolean;
}

export function localTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

export function emptyDraft(over: Partial<AutomationDraft> = {}): AutomationDraft {
  return {
    projectId: '',
    name: '',
    description: '',
    machineId: '',
    triggerKind: 'cron',
    cronExpr: '0 9 * * 1-5',
    cronTz: localTimeZone(),
    intervalEvery: '15m',
    onceAt: '',
    actionKind: 'spawn',
    agent: 'claude',
    directory: '',
    model: '',
    permissionMode: '',
    worktree: false,
    stickyKey: '',
    prompt: '',
    sendSessionId: '',
    sendTarget: 'session',
    scriptCommand: '',
    scriptCwd: '',
    concurrency: 'skip',
    maxRuntime: '',
    precheckEnabled: false,
    precheckMode: 'shell',
    precheckCommand: '',
    precheckCwd: '',
    precheckTimeout: '',
    precheckIncludeOutput: false,
    ...over,
  };
}

// ---------------------------------------------------------------------------
// durations

const UNIT_MS: Record<string, number> = { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1_000 };

/** "5m" / "1h30m" / "2d" / "90" (minutes) → ms; null when unparseable */
export function parseDuration(input: string): number | null {
  const s = input.trim().toLowerCase().replace(/\s+/g, '');
  if (!s) return null;
  if (/^\d+$/.test(s)) return Number(s) * UNIT_MS.m;
  const re = /(\d+(?:\.\d+)?)([dhms])/g;
  let total = 0;
  let consumed = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    total += Number(m[1]) * UNIT_MS[m[2]];
    consumed += m[0].length;
  }
  if (consumed !== s.length || total <= 0) return null;
  return Math.round(total);
}

/** ms → the shortest "1h30m" form parseDuration accepts back */
export function formatDuration(ms: number): string {
  if (ms <= 0) return '';
  const parts: string[] = [];
  let rest = ms;
  for (const [u, size] of [['d', UNIT_MS.d], ['h', UNIT_MS.h], ['m', UNIT_MS.m], ['s', UNIT_MS.s]] as const) {
    const n = Math.floor(rest / size);
    if (n > 0) {
      parts.push(`${n}${u}`);
      rest -= n * size;
    }
  }
  return parts.join('') || '0s';
}

// ---------------------------------------------------------------------------
// datetime-local ↔ epoch (browser zone)

const pad = (n: number) => String(n).padStart(2, '0');

export function epochToLocalInput(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function localInputToEpoch(value: string): number | null {
  if (!value) return null;
  const at = new Date(value).getTime();
  return Number.isFinite(at) ? at : null;
}

// ---------------------------------------------------------------------------
// argv

/** Splits one line into argv the way a POSIX shell tokenises words: spaces
 *  separate, '…' and "…" group (with \" escapes inside double quotes). No
 *  expansion of any kind — the daemon runs argv without a shell. */
export function splitArgv(line: string): string[] | null {
  const out: string[] = [];
  let cur = '';
  let inWord = false;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else if (quote === '"' && ch === '\\' && i + 1 < line.length && '"\\'.includes(line[i + 1])) {
        cur += line[++i];
      } else {
        cur += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      inWord = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (inWord) {
        out.push(cur);
        cur = '';
        inWord = false;
      }
      continue;
    }
    if (ch === '\\' && i + 1 < line.length) {
      cur += line[++i];
      inWord = true;
      continue;
    }
    cur += ch;
    inWord = true;
  }
  if (quote) return null; // unterminated quote
  if (inWord) out.push(cur);
  return out;
}

export function joinArgv(argv: string[]): string {
  return argv.map((a) => (a === '' || /[\s"'\\]/.test(a) ? `"${a.replace(/(["\\])/g, '\\$1')}"` : a)).join(' ');
}

// ---------------------------------------------------------------------------
// time zones

export function isValidTimeZone(tz: string): boolean {
  if (!tz.trim()) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz.trim() });
    return true;
  } catch {
    return false;
  }
}

export function knownTimeZones(): string[] {
  try {
    const intl = Intl as unknown as { supportedValuesOf?: (key: string) => string[] };
    return intl.supportedValuesOf ? intl.supportedValuesOf('timeZone') : [];
  } catch {
    return [];
  }
}

/** five fields / @alias; the server is the authority (400 invalid_cron) but
 *  catching the obvious shapes before submit saves a round trip */
export function cronLooksValid(expr: string): boolean {
  const s = expr.trim();
  if (/^@(hourly|daily|midnight|weekly|monthly|yearly|annually)$/i.test(s)) return true;
  const fields = s.split(/\s+/);
  if (fields.length !== 5) return false;
  return fields.every((f) => /^[0-9a-z*,\-/]+$/i.test(f));
}

// ---------------------------------------------------------------------------
// draft ↔ wire

export function draftFromAutomation(a: Automation): AutomationDraft {
  const d = emptyDraft({
    name: a.name,
    description: a.description ?? '',
    machineId: a.machineId,
    concurrency: a.concurrency,
    maxRuntime: formatDuration(a.maxRuntimeMs),
    projectId: a.projectId ?? '',
  });
  const t = a.trigger;
  d.triggerKind = t.kind;
  if (t.kind === 'cron') {
    d.cronExpr = t.expr;
    d.cronTz = t.tz;
  } else if (t.kind === 'interval') {
    d.intervalEvery = formatDuration(t.everyMs);
  } else if (t.kind === 'once') {
    d.onceAt = epochToLocalInput(t.at);
  }
  const act = a.action;
  d.actionKind = act.kind;
  if (act.kind === 'spawn') {
    d.agent = act.agent;
    d.directory = act.directory;
    d.model = act.model ?? '';
    d.permissionMode = act.permissionMode ?? '';
    d.worktree = act.worktree === true;
    d.stickyKey = act.sticky?.key ?? '';
    if (act.agentProfile !== undefined) d.agentProfile = act.agentProfile;
    d.prompt = act.prompt;
  } else if (act.kind === 'send') {
    if (act.target === 'main-agent') d.sendTarget = 'main-agent';
    else d.sendSessionId = act.sessionId ?? '';
    d.prompt = act.prompt;
  } else {
    d.scriptCommand = joinArgv(act.command);
    d.scriptCwd = act.cwd ?? '';
  }
  const pc = a.precheck;
  if (pc) {
    d.precheckEnabled = true;
    d.precheckMode = pc.shell !== undefined ? 'shell' : 'argv';
    d.precheckCommand = pc.shell ?? joinArgv(pc.command ?? []);
    d.precheckCwd = pc.cwd ?? '';
    d.precheckTimeout = pc.timeoutMs ? formatDuration(pc.timeoutMs) : '';
    d.precheckIncludeOutput = pc.includeOutput === true;
  }
  return d;
}

export type DraftField = keyof AutomationDraft;

/**
 * One field edit. B-850e: an account belongs to one agent on one machine, so
 * changing either clears the account pick (the daemon would refuse a stale
 * ref as `agent-mismatch` / `missing`).
 */
export function editDraft<K extends DraftField>(d: AutomationDraft, key: K, value: AutomationDraft[K]): AutomationDraft {
  const next = { ...d, [key]: value };
  if ((key === 'agent' || key === 'machineId') && value !== d[key]) delete next.agentProfile;
  if (key === 'agent' && value !== d.agent) {
    next.permissionMode = '';
    next.model = '';
  }
  return next;
}
export type DraftErrors = Partial<Record<DraftField, string>>;

/** Field problems as error KEYS (the form maps them to `t()`), so the pure
 *  module stays language-free. */
export function validateDraft(d: AutomationDraft): DraftErrors {
  const e: DraftErrors = {};
  if (!AUTOMATION_NAME_PATTERN.test(d.name.trim())) e.name = 'name';
  if (!d.machineId) e.machineId = 'machine';
  if (d.triggerKind === 'cron') {
    if (!cronLooksValid(d.cronExpr)) e.cronExpr = 'cron';
    if (!isValidTimeZone(d.cronTz)) e.cronTz = 'tz';
  } else if (d.triggerKind === 'interval') {
    const ms = parseDuration(d.intervalEvery);
    if (ms === null || ms < AUTOMATION_MIN_INTERVAL_MS || ms > AUTOMATION_MAX_INTERVAL_MS) e.intervalEvery = 'interval';
  } else if (d.triggerKind === 'once') {
    if (localInputToEpoch(d.onceAt) === null) e.onceAt = 'once';
  }
  if (d.actionKind === 'spawn') {
    if (!d.agent.trim()) e.agent = 'agent';
    if (d.permissionMode && d.agent !== 'openclaw' && !automationPermissionModes(d.agent)
      .some(mode => mode.key === canonicalAutomationMode(d.agent, d.permissionMode))) e.permissionMode = 'permission';
    if (!d.directory.trim()) e.directory = 'directory';
    if (!d.prompt.trim()) e.prompt = 'prompt';
  } else if (d.actionKind === 'send') {
    if (d.sendTarget !== 'main-agent' && !d.sendSessionId.trim()) e.sendSessionId = 'session';
    if (!d.prompt.trim()) e.prompt = 'prompt';
  } else {
    const argv = splitArgv(d.scriptCommand);
    if (!argv || argv.length === 0) e.scriptCommand = 'script';
  }
  if (d.maxRuntime.trim()) {
    const ms = parseDuration(d.maxRuntime);
    if (ms === null || ms < 60_000 || ms > 7 * 86_400_000) e.maxRuntime = 'maxRuntime';
  }
  if (d.precheckEnabled) {
    if (d.precheckMode === 'shell' ? !d.precheckCommand.trim() : !splitArgv(d.precheckCommand)?.length) e.precheckCommand = 'precheckCommand';
    if (d.precheckTimeout.trim()) {
      const ms = parseDuration(d.precheckTimeout);
      if (ms === null || ms < 1_000 || ms > AUTOMATION_PRECHECK_MAX_TIMEOUT_MS) e.precheckTimeout = 'precheckTimeout';
    }
  }
  return e;
}

/** B-548: the precheck the draft describes, or null when the gate is off */
export function precheckFromDraft(d: AutomationDraft): AutomationPrecheck | null {
  if (!d.precheckEnabled) return null;
  const timeoutMs = d.precheckTimeout.trim() ? parseDuration(d.precheckTimeout) : null;
  return {
    ...(d.precheckMode === 'shell' ? { shell: d.precheckCommand.trim() } : { command: splitArgv(d.precheckCommand) ?? [] }),
    ...(d.precheckCwd.trim() ? { cwd: d.precheckCwd.trim() } : {}),
    ...(timeoutMs ? { timeoutMs } : {}),
    ...(d.precheckIncludeOutput ? { includeOutput: true } : {}),
  };
}

export function triggerFromDraft(d: AutomationDraft): AutomationTrigger {
  switch (d.triggerKind) {
    case 'cron':
      return { kind: 'cron', expr: d.cronExpr.trim(), tz: d.cronTz.trim() };
    case 'interval':
      return { kind: 'interval', everyMs: parseDuration(d.intervalEvery) ?? 0 };
    case 'once':
      return { kind: 'once', at: localInputToEpoch(d.onceAt) ?? 0 };
    case 'manual':
    default:
      return { kind: 'manual' };
  }
}

export function actionFromDraft(d: AutomationDraft): AutomationAction {
  switch (d.actionKind) {
    case 'spawn':
      return {
        kind: 'spawn',
        agent: d.agent.trim(),
        directory: d.directory.trim(),
        prompt: d.prompt,
        ...(d.agent !== 'openclaw' && d.model.trim() ? { model: d.model.trim() } : {}),
        ...(d.agent !== 'openclaw' && d.permissionMode ? { permissionMode: d.permissionMode } : {}),
        ...(d.worktree ? { worktree: true } : {}),
        ...(d.stickyKey.trim() ? { sticky: { key: d.stickyKey.trim() } } : {}),
        ...(d.agentProfile !== undefined ? { agentProfile: d.agentProfile } : {}),
      };
    case 'send':
      return d.sendTarget === 'main-agent'
        ? { kind: 'send', target: 'main-agent', prompt: d.prompt }
        : { kind: 'send', sessionId: d.sendSessionId.trim(), prompt: d.prompt };
    case 'script':
    default:
      return {
        kind: 'script',
        command: splitArgv(d.scriptCommand) ?? [],
        ...(d.scriptCwd.trim() ? { cwd: d.scriptCwd.trim() } : {}),
      };
  }
}

export type BuildResult<T> = { ok: true; body: T } | { ok: false; errors: DraftErrors };

export function buildCreate(d: AutomationDraft): BuildResult<AutomationCreate> {
  const errors = validateDraft(d);
  if (Object.keys(errors).length) return { ok: false, errors };
  const maxRuntimeMs = d.maxRuntime.trim() ? parseDuration(d.maxRuntime) : null;
  const body: AutomationCreate = {
    name: d.name.trim(),
    machineId: d.machineId,
    trigger: triggerFromDraft(d),
    action: actionFromDraft(d),
    concurrency: d.concurrency,
    ...(d.description.trim() ? { description: d.description.trim() } : {}),
    ...(maxRuntimeMs ? { maxRuntimeMs } : {}),
    ...(d.projectId ? { projectId: d.projectId } : {}),
  };
  const precheck = precheckFromDraft(d);
  if (precheck) body.precheck = precheck;
  const parsed = AutomationCreateSchema.safeParse(body);
  if (!parsed.success) return { ok: false, errors: { name: 'schema' } };
  return { ok: true, body: parsed.data };
}

/** Only the fields that differ from `current` go into the PATCH (plus the
 *  version CAS); an unchanged form yields an empty diff. */
export function buildUpdate(d: AutomationDraft, current: Automation): BuildResult<AutomationUpdate> & { changed?: boolean } {
  const errors = validateDraft(d);
  if (Object.keys(errors).length) return { ok: false, errors };
  const body: AutomationUpdate = { version: current.version };
  const name = d.name.trim();
  if (name !== current.name) body.name = name;
  const description = d.description.trim() || null;
  if (description !== (current.description ?? null)) body.description = description;
  if (d.machineId !== current.machineId) body.machineId = d.machineId;
  const trigger = triggerFromDraft(d);
  if (!sameTrigger(trigger, current.trigger)) body.trigger = trigger;
  const action = actionFromDraft(d);
  if (JSON.stringify(action) !== JSON.stringify(current.action)) body.action = action;
  if (d.concurrency !== current.concurrency) body.concurrency = d.concurrency;
  const maxRuntimeMs = d.maxRuntime.trim() ? parseDuration(d.maxRuntime) : null;
  if (maxRuntimeMs && maxRuntimeMs !== current.maxRuntimeMs) body.maxRuntimeMs = maxRuntimeMs;
  // B-548: only a changed precheck is sent (null removes it); `current.precheck` is absent on older servers = none.
  const precheck = precheckFromDraft(d);
  if (!samePrecheck(precheck, current.precheck ?? null)) body.precheck = precheck;
  // B-649: `current.projectId` is absent on older servers (= none); only a change is sent, '' detaches.
  if ((d.projectId || null) !== (current.projectId ?? null)) body.projectId = d.projectId || null;
  const parsed = AutomationUpdateSchema.safeParse(body);
  if (!parsed.success) return { ok: false, errors: { name: 'schema' } };
  return { ok: true, body: parsed.data, changed: Object.keys(body).length > 1 };
}

function samePrecheck(a: AutomationPrecheck | null, b: AutomationPrecheck | null): boolean {
  if (!a || !b) return a === b;
  return (
    a.shell === b.shell &&
    JSON.stringify(a.command ?? null) === JSON.stringify(b.command ?? null) &&
    (a.cwd ?? null) === (b.cwd ?? null) &&
    (a.timeoutMs ?? null) === (b.timeoutMs ?? null) &&
    (a.includeOutput === true) === (b.includeOutput === true)
  );
}

function sameTrigger(a: AutomationTrigger, b: AutomationTrigger): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'cron' && b.kind === 'cron') return a.expr === b.expr && a.tz === b.tz;
  if (a.kind === 'interval' && b.kind === 'interval') return a.everyMs === b.everyMs; // anchorAt is server-owned
  if (a.kind === 'once' && b.kind === 'once') return a.at === b.at;
  return true;
}

/** live preview under the cron field: worded, or null when not describable */
export function cronPreview(expr: string, tz: string, lang: 'zh' | 'en'): string | null {
  if (!cronLooksValid(expr)) return null;
  const worded = describeCron(expr, lang);
  return worded ? `${worded} · ${tz}` : null;
}

// ---------------------------------------------------------------------------
// how to fire a manual (event) automation — shown on the detail page

export function fireSnippets(name: string): { cli: string; cliPayload: string; mcp: string } {
  return {
    cli: `very-happy auto fire ${name}`,
    cliPayload: `very-happy auto fire ${name} --payload-json '{"key":"value"}' --dedupe-key <event-id>`,
    mcp: `automation_fire({ name: "${name}", payload: "{\\"key\\":\\"value\\"}", dedupeKey: "<event-id>" })`,
  };
}

/** Represent only exact daily or weekday schedules. Editing anything else
 * must keep the original cron (lists, steps, etc.) intact. */
export function simpleSchedule(expr: string) {
  const match = /^([0-5]?\d)\s+([01]?\d|2[0-3])\s+\*\s+\*\s+(\*|1-5)$/.exec(expr.trim());
  if (!match) return null;
  return { weekdays: match[3] === '1-5', time: match[2].padStart(2, '0') + ':' + match[1].padStart(2, '0') };
}

export function scheduleCron(weekdays: boolean, time: string): string {
  const [hour, minute] = time.split(':').map(Number);
  return [minute, hour, '*', '*', weekdays ? '1-5' : '*'].join(' ');
}

/** Match wall time in the chosen zone, skipping DST gaps. Sample offsets
 * on both sides of a transition so a repeated wall time can match twice. */
export function nextSimpleRun(expr: string, tz: string, now: number): number | null {
  const simple = simpleSchedule(expr);
  if (!simple || !isValidTimeZone(tz)) return null;
  const fmt = new Intl.DateTimeFormat('en-GB', { timeZone: tz.trim(), year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const wall = (epoch: number) => {
    const v = Object.fromEntries(fmt.formatToParts(epoch).map((p) => [p.type, Number(p.value)]));
    return Date.UTC(v.year, v.month - 1, v.day, v.hour, v.minute);
  };
  const day = 86400000;
  const local = new Date(wall(now));
  const [hour, minute] = simple.time.split(':').map(Number);
  local.setUTCHours(hour, minute, 0, 0);
  for (let i = 0; i < 8; i++) {
    const desired = local.getTime() + i * day;
    if (simple.weekdays && [0, 6].includes(new Date(desired).getUTCDay())) continue;
    const candidates = [desired - day, desired, desired + day]
      .map((sample) => desired - (wall(sample) - sample))
      .filter((instant) => instant > now && wall(instant) === desired);
    if (candidates.length) return Math.min(...candidates);
  }
  return null;
}
