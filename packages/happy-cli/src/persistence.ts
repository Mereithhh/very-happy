/**
 * Minimal persistence functions for happy CLI
 * 
 * Handles settings and private key storage in ~/.happy/ or local .happy/
 */

import { FileHandle } from 'node:fs/promises'
import { readFile, open, unlink, rename, stat } from 'node:fs/promises'
import { closeSync, existsSync, openSync, readFileSync, renameSync, statSync, unlinkSync } from 'node:fs'
import { constants } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { configuration } from '@/configuration'
import * as z from 'zod';
import { encodeBase64, decodeBase64 } from '@/api/encryption';
import type { CliUpdateState, Metadata } from '@/api/types';
import { logger } from '@/ui/logger';
import { HIBERNATED_RECORD_MAX_AGE_MS } from '@/hibernation/hibernationPolicy';
import { credentialRelayProblem } from '@/ui/authRelay';
import {
  ensurePrivateDirectory,
  hardenPrivateFile,
  hardenPrivateFileSync,
  PRIVATE_FILE_MODE,
  writePrivateFile,
  writePrivateFileSync,
} from '@/utils/secureFiles';

export const SandboxConfigSchema = z.object({
  enabled: z.boolean().default(false),
  workspaceRoot: z.string().optional(),
  sessionIsolation: z.enum(['strict', 'workspace', 'custom']).default('workspace'),
  customWritePaths: z.array(z.string()).default([]),
  denyReadPaths: z.array(z.string()).default(['~/.ssh', '~/.aws', '~/.gnupg']),
  extraWritePaths: z.array(z.string()).default(['/tmp']),
  denyWritePaths: z.array(z.string()).default(['.env']),
  networkMode: z.enum(['blocked', 'allowed', 'custom']).default('allowed'),
  allowedDomains: z.array(z.string()).default([]),
  deniedDomains: z.array(z.string()).default([]),
  allowLocalBinding: z.boolean().default(true),
});

export type SandboxConfig = z.infer<typeof SandboxConfigSchema>;

// Settings schema version: Integer for overall Settings structure compatibility
// Incremented when Settings structure changes (e.g., adding profiles array was v1→v2)
// Used for migration logic in readSettings()
export const SUPPORTED_SCHEMA_VERSION = 2;

interface Settings {
  schemaVersion: number
  onboardingCompleted: boolean
  machineId?: string
  machineIdConfirmedByServer?: boolean
  daemonAutoStartWhenRunningHappy?: boolean
  chromeMode?: boolean
  sandboxConfig?: SandboxConfig
  serverUrl?: string
  webappUrl?: string
  /**
   * Task Board V2 opt-in: let sessions on this machine run the boardAnalyzer
   * LLM bypass (one-shot `claude -p --model haiku` per session, throttled).
   * Machine-local ON PURPOSE: the synced web settings blob is client-side
   * encrypted and the CLI cannot read it — the web settings page tells users
   * to flip this here. Absent/false = disabled (never burn tokens silently).
   */
  boardLlm?: boolean
  /**
   * B-276: which credential store the Claude Code processes spawned by this
   * daemon may use. `file` prepends the keychain-off `security` shim to their
   * PATH so they behave like an ssh/tmux shell (only ~/.claude/.credentials.json);
   * absent/`auto` = Claude Code's own keychain-first behaviour.
   */
  claudeCredentialStore?: 'auto' | 'file'
  /**
   * B-587: idle agent hibernation threshold for UI sessions on this machine
   * (ms). Absent = default (6h), 0 = off. Machine-local for the same reason as
   * boardLlm; set from the web machine page via `agent-hibernation-set`.
   */
  agentHibernationIdleMs?: number
  /**
   * B-852: restart a session whose wrapper a CLI upgrade left on old code,
   * automatically once it is provably idle. Absent/true = on, false = off.
   * Machine-local; set from the web machine page via `auto-restart-set`.
   */
  autoRestartSessions?: boolean
  /** B-894: machine-local「自动更新 agent」 (Codex CLI via the harness installer). Absent = off. */
  agentAutoUpdate?: boolean
  /**
   * B-327: install a newly recommended CLI by itself while the machine is idle.
   * `idle` (the default) upgrades only with no session wrapper and no live web
   * terminal; `off` never does. Only ever installs the version the relay
   * recommends, so nothing lands that an operator has not promoted.
   */
  cliAutoUpdate?: 'off' | 'idle'
  /**
   * B-506: answer `sessions.*` RPCs from the account's OTHER machines (a CLI
   * there reading / messaging a session this daemon spawned, with this
   * machine's keys). Absent/`on` = answer; `off` = refuse with a clear error.
   * Machine-local: it is this machine's own exposure decision.
   */
  remoteSessionOps?: 'on' | 'off'
  /**
   * B-766 D5: a team lead's turn that asks the owner to decide (「需要你决定」,
   * "please decide") without posting a board decision gets an inferred draft
   * on the briefing board. Absent/true = on; false = off.
   */
  ownerBoardAutoDetect?: boolean
  /**
   * B-007: external todo provider — a user-supplied command that speaks the
   * contract in docs/channels.md (`<command> list|complete <id>|create <title>`).
   *
   * Machine-local AND deliberately NOT settable from the web: this command runs
   * as arbitrary code on this machine, so letting a (potentially hijacked) web
   * session set it would be an RCE. Absent = the web Todo panel stays disabled.
   */
  /**
   * B-510: local web pages shown as panels on the web (noVNC, dashboards…).
   * Raw as written by the user; webPanels/webPanels.ts validates. Like
   * todoProvider, the web has NO write path to this field.
   */
  webPanels?: unknown;
  todoProvider?: {
    command: string
    args?: string[]
    cwd?: string
    timeoutMs?: number
  }
  /**
   * B-150 terminal auto-restore: after a daemon/machine restart, bring the last
   * working set back by itself (same cwd, `claude --resume` into the same
   * conversation) so logging in and opening the web shows the terminals already
   * running — no clicking.
   *
   * Machine-local for two reasons: the CLI cannot read the client-encrypted
   * synced settings blob (same constraint as `boardLlm`), AND a memory budget
   * is a property of THIS machine — 6 restored claude TUIs is ~2.5GB, which is
   * fine on a 24GB laptop and not on a small VM. Syncing it would be wrong.
   *
   * Absent → enabled with the conservative defaults in terminal/autoRestore.ts
   * (max 6, 24h recency window). `terminalAutoRestoreMax: 0` also means off.
   */
  terminalAutoRestore?: boolean
  terminalAutoRestoreMax?: number
  terminalAutoRestoreWindowHours?: number
  /**
   * B-550: checkpoint each web terminal's scrollback to
   * `<HAPPY_HOME_DIR>/terminal-scrollback/` (0600, ≤512KB each, 7-day TTL) and
   * replay it above the terminal when it is rebuilt (auto-restore / ↻).
   * Absent → on (terminal/scrollbackArchive.ts SCROLLBACK_PERSIST_DEFAULT).
   * `false` stops checkpointing and DELETES the directory. Machine-local, read
   * synchronously by terminal/scrollbackCheckpoint.ts (re-read every 60s).
   */
  terminalScrollbackPersist?: boolean
  /**
   * B-478: where Claude Code / Codex keep their conversations on this machine
   * when the daemon must not trust its own environment or the login shell
   * (`~` allowed). Normally unset: the daemon asks the user's login shell for
   * `CLAUDE_CONFIG_DIR` / `CODEX_HOME` before every spawn, which is what makes
   * `claude --resume` in a terminal and a resume from the web look in the
   * same place. Machine-local because a path is a property of this disk.
   */
  claudeConfigDir?: string
  codexHome?: string
  /**
   * B-515: start the Claude process of a fresh web session before its first
   * message (one extra idle `claude` per unsent new session, closed after
   * 15 min). Absent/`on` = enabled; `off` = never. Env `HAPPY_CLAUDE_PREWARM=0`
   * also disables it. Machine-local: a memory trade-off of THIS machine.
   */
  claudePrewarm?: 'on' | 'off'
}

const defaultSettings: Settings = {
  schemaVersion: SUPPORTED_SCHEMA_VERSION,
  onboardingCompleted: false,
  sandboxConfig: undefined,
}

/**
 * Migrate settings from old schema versions to current
 * Always backwards compatible - preserves all data
 */
function migrateSettings(raw: any, fromVersion: number): any {
  let migrated = { ...raw };

  // Future migrations go here:
  // if (fromVersion < 3) { ... }

  return migrated;
}

/**
 * Daemon state persisted locally (different from API DaemonState)
 * This is written to disk by the daemon to track its local process state
 */
export interface DaemonLocallyPersistedState {
  pid: number;
  httpPort: number;
  /**
   * Per-process credential for the loopback HTTP control plane. Optional only
   * so a new CLI can still stop/query an old daemon state written before auth.
   */
  controlToken?: string;
  startTime: string;
  startedWithCliVersion: string;
  serverUrl?: string;
  webappUrl?: string;
  lastHeartbeat?: string;
  daemonLogPath?: string;
  /** Non-secret category captured from the daemon's own startup environment. */
  claudeCredentialSource?: string;
  /** Last successful relay update-policy check; safe to show in doctor output. */
  cliUpdate?: CliUpdateState;
  /**
   * B-505: who restarts this daemon. `systemd` = a unit owns it, so a CLI
   * upgrade must go through the unit (`systemctl --user restart`), never a
   * shell `daemon start` that would leave the replacement unsupervised.
   * B-770: `launchd` = the mac LaunchAgent job owns it, same rule.
   */
  supervisor?: 'launchd' | 'systemd' | 'none';
}

/**
 * What a settings read actually found (B-360).
 *
 * `readSettings()` collapses "the file is not there" and "the file is there but
 * I could not read it" into the same defaults object, and that cost a user
 * their machine identity: `authAndSetupMachineIfNeeded` mints a new
 * `randomUUID()` whenever the settings it gets back have no `machineId`, so one
 * unreadable read replaces the id permanently — the server then carries a
 * second Machine row for the same host, and the web renders that host's
 * terminals twice, forever (2026-09-04, a 0.2.118→0.2.119 handover).
 * `updateSettings` had the same shape: it would write defaults + the update
 * over a file it had just failed to parse, silently resetting every setting.
 *
 * So the two cases are separated here, and callers that must not guess use
 * this instead of the tolerant wrapper.
 */
export type SettingsReadOutcome =
  | { kind: 'absent' }
  | { kind: 'ok'; settings: Settings }
  | { kind: 'unreadable'; error: string }

export async function readSettingsOutcome(): Promise<SettingsReadOutcome> {
  if (!existsSync(configuration.settingsFile)) {
    return { kind: 'absent' }
  }
  try {
    return { kind: 'ok', settings: await parseSettingsFile() }
  } catch (error: any) {
    return { kind: 'unreadable', error: error?.message ?? String(error) }
  }
}

/** Tolerant read: defaults for both "absent" and "unreadable". Callers that
 *  cannot tell those apart safely must use `readSettingsOutcome`. */
export async function readSettings(): Promise<Settings> {
  const outcome = await readSettingsOutcome()
  if (outcome.kind === 'ok') return outcome.settings
  if (outcome.kind === 'unreadable') {
    logger.warn(`Failed to read settings: ${outcome.error}`)
  }
  return { ...defaultSettings }
}

/** Read + migrate the settings file. Throws when it cannot be read or parsed —
 *  the caller decides what an unreadable file means. */
async function parseSettingsFile(): Promise<Settings> {
    // Read raw settings
    const content = await readFile(configuration.settingsFile, 'utf8')
    const raw = JSON.parse(content)

    // Check schema version (default to 1 if missing)
    const schemaVersion = raw.schemaVersion ?? 1;

    // Warn if schema version is newer than supported
    if (schemaVersion > SUPPORTED_SCHEMA_VERSION) {
      logger.warn(
        `⚠️ Settings schema v${schemaVersion} > supported v${SUPPORTED_SCHEMA_VERSION}. ` +
        'Update happy-cli for full functionality.'
      );
    }

    // Migrate if needed
    const migrated = migrateSettings(raw, schemaVersion);

    if (migrated.sandboxConfig !== undefined) {
      try {
        migrated.sandboxConfig = SandboxConfigSchema.parse(migrated.sandboxConfig);
      } catch (error: any) {
        logger.warn(`⚠️ Invalid sandbox config - skipping. Error: ${error.message}`);
        migrated.sandboxConfig = undefined;
      }
    }

    // Merge with defaults to ensure all required fields exist
    return { ...defaultSettings, ...migrated };
}

export async function writeSettings(settings: Settings): Promise<void> {
  await ensurePrivateDirectory(configuration.happyHomeDir)

  // Ensure schema version is set before writing
  const settingsWithVersion = {
    ...settings,
    schemaVersion: settings.schemaVersion ?? SUPPORTED_SCHEMA_VERSION
  };

  await writePrivateFile(configuration.settingsFile, JSON.stringify(settingsWithVersion, null, 2))
}

/**
 * Atomically update settings with multi-process safety via file locking
 * @param updater Function that takes current settings and returns updated settings
 * @returns The updated settings
 */
export async function updateSettings(
  updater: (current: Settings) => Settings | Promise<Settings>
): Promise<Settings> {
  // Timing constants
  const LOCK_RETRY_INTERVAL_MS = 100;  // How long to wait between lock attempts
  const MAX_LOCK_ATTEMPTS = 50;        // Maximum number of attempts (5 seconds total)
  const STALE_LOCK_TIMEOUT_MS = 10000; // Consider lock stale after 10 seconds

  const lockFile = configuration.settingsFile + '.lock';
  const tmpFile = configuration.settingsFile + '.tmp';
  let fileHandle;
  let attempts = 0;

  // Acquire exclusive lock with retries
  while (attempts < MAX_LOCK_ATTEMPTS) {
    try {
      // O_CREAT | O_EXCL | O_WRONLY = create exclusively, fail if exists
      fileHandle = await open(lockFile, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, PRIVATE_FILE_MODE);
      break;
    } catch (err: any) {
      if (err.code === 'EEXIST') {
        // Lock file exists, wait and retry
        attempts++;
        await new Promise(resolve => setTimeout(resolve, LOCK_RETRY_INTERVAL_MS));

        // Check for stale lock
        try {
          const stats = await stat(lockFile);
          if (Date.now() - stats.mtimeMs > STALE_LOCK_TIMEOUT_MS) {
            await unlink(lockFile).catch(() => { });
          }
        } catch { }
      } else {
        throw err;
      }
    }
  }

  if (!fileHandle) {
    throw new Error(`Failed to acquire settings lock after ${MAX_LOCK_ATTEMPTS * LOCK_RETRY_INTERVAL_MS / 1000} seconds`);
  }

  try {
    // Read current settings. B-360: an existing file we cannot parse must NOT
    // read as defaults here — the write below would replace every setting the
    // user has (machine identity included) with whatever the updater returns
    // on top of an empty object. Refuse instead; a corrupt file is a thing a
    // person can fix or delete, silent data loss is not.
    const outcome = await readSettingsOutcome();
    if (outcome.kind === 'unreadable') {
      throw new Error(
        `Settings file ${configuration.settingsFile} exists but could not be read (${outcome.error}). ` +
        'Refusing to overwrite it — fix or remove the file (a removed file is recreated with defaults).'
      );
    }
    const current = outcome.kind === 'ok' ? outcome.settings : { ...defaultSettings };

    // Apply update
    const updated = await updater(current);

    // Ensure directory exists
    await ensurePrivateDirectory(configuration.happyHomeDir);

    // Write atomically using rename
    await writePrivateFile(tmpFile, JSON.stringify(updated, null, 2));
    await rename(tmpFile, configuration.settingsFile); // Atomic on POSIX
    await hardenPrivateFile(configuration.settingsFile);

    return updated;
  } finally {
    // Release lock
    await fileHandle.close();
    await unlink(lockFile).catch(() => { }); // Remove lock file
  }
}

//
// Authentication
//

const credentialsSchema = z.object({
  token: z.string(),
  authServerUrl: z.string().optional(),
  secret: z.string().base64().nullish(), // Legacy
  encryption: z.object({
    publicKey: z.string().base64(),
    machineKey: z.string().base64()
  }).nullish()
})

export type Credentials = {
  token: string,
  /** Relay that issued this token. Absent only on credentials written by older CLIs. */
  authServerUrl?: string,
  encryption: {
    type: 'legacy', secret: Uint8Array
  } | {
    type: 'dataKey', publicKey: Uint8Array, machineKey: Uint8Array
  }
}

export async function readCredentials(): Promise<Credentials | null> {
  if (!existsSync(configuration.privateKeyFile)) {
    return null
  }
  try {
    const keyBase64 = (await readFile(configuration.privateKeyFile, 'utf8'));
    const credentials = credentialsSchema.parse(JSON.parse(keyBase64));
    if (credentials.secret) {
      return {
        token: credentials.token,
        authServerUrl: credentials.authServerUrl,
        encryption: {
          type: 'legacy',
          secret: new Uint8Array(Buffer.from(credentials.secret, 'base64'))
        }
      };
    } else if (credentials.encryption) {
      return {
        token: credentials.token,
        authServerUrl: credentials.authServerUrl,
        encryption: {
          type: 'dataKey',
          publicKey: new Uint8Array(Buffer.from(credentials.encryption.publicKey, 'base64')),
          machineKey: new Uint8Array(Buffer.from(credentials.encryption.machineKey, 'base64'))
        }
      }
    }
  } catch {
    return null
  }
  return null
}

/** Read credentials only when they are known to belong to the configured relay. */
export async function readCredentialsForConfiguredRelay(): Promise<Credentials | null> {
  const credentials = await readCredentials();
  if (!credentials) return null;
  const relayProblem = credentialRelayProblem(credentials.authServerUrl, configuration.serverUrl);
  if (relayProblem) {
    throw new Error(
      `${relayProblem} Use a separate HAPPY_HOME_DIR for this relay, ` +
      'or run `very-happy auth login --force` before making relay requests.'
    );
  }
  return credentials;
}

export async function writeCredentialsLegacy(credentials: { secret: Uint8Array, token: string }): Promise<void> {
  await ensurePrivateDirectory(configuration.happyHomeDir)
  await writePrivateFile(configuration.privateKeyFile, JSON.stringify({
    secret: encodeBase64(credentials.secret),
    token: credentials.token,
    authServerUrl: configuration.serverUrl
  }, null, 2));
}

export async function writeCredentialsDataKey(credentials: { publicKey: Uint8Array, machineKey: Uint8Array, token: string }): Promise<void> {
  await ensurePrivateDirectory(configuration.happyHomeDir)
  await writePrivateFile(configuration.privateKeyFile, JSON.stringify({
    encryption: { publicKey: encodeBase64(credentials.publicKey), machineKey: encodeBase64(credentials.machineKey) },
    token: credentials.token,
    authServerUrl: configuration.serverUrl
  }, null, 2));
}

/**
 * B-635: the relay moved. Keep this machine's key material exactly as it is
 * (the account's content keys are the same on the new relay — its database is
 * a copy) and swap only the token and the relay the token belongs to.
 */
export async function rewriteCredentialsForRelay(credentials: Credentials, next: { token: string; authServerUrl: string }): Promise<void> {
  await ensurePrivateDirectory(configuration.happyHomeDir)
  const body = credentials.encryption.type === 'legacy'
    ? { secret: encodeBase64(credentials.encryption.secret), token: next.token, authServerUrl: next.authServerUrl }
    : {
      encryption: { publicKey: encodeBase64(credentials.encryption.publicKey), machineKey: encodeBase64(credentials.encryption.machineKey) },
      token: next.token,
      authServerUrl: next.authServerUrl,
    };
  await writePrivateFile(configuration.privateKeyFile, JSON.stringify(body, null, 2));
}

export async function clearCredentials(): Promise<void> {
  if (existsSync(configuration.privateKeyFile)) {
    await unlink(configuration.privateKeyFile);
  }
}

export async function clearMachineId(): Promise<void> {
  await updateSettings(settings => ({
    ...settings,
    machineId: undefined
  }));
}

/** B-876b: the pid in daemon.state.json, read synchronously; null when absent or unreadable. */
export function readDaemonStatePidSync(): number | null {
  try {
    const pid = (JSON.parse(readFileSync(configuration.daemonStateFile, 'utf-8')) as { pid?: unknown }).pid;
    return typeof pid === 'number' && Number.isInteger(pid) ? pid : null;
  } catch {
    return null;
  }
}

/**
 * Read daemon state from local file
 */
export async function readDaemonState(): Promise<DaemonLocallyPersistedState | null> {
  try {
    if (!existsSync(configuration.daemonStateFile)) {
      return null;
    }
    const content = await readFile(configuration.daemonStateFile, 'utf-8');
    return JSON.parse(content) as DaemonLocallyPersistedState;
  } catch (error) {
    // State corrupted somehow :(
    console.error(`[PERSISTENCE] Daemon state file corrupted: ${configuration.daemonStateFile}`, error);
    return null;
  }
}

/**
 * Write daemon state to local file (synchronously for atomic operation)
 */
export function writeDaemonState(state: DaemonLocallyPersistedState): void {
  writePrivateFileSync(configuration.daemonStateFile, JSON.stringify(state, null, 2));
}

/** The pid written into the daemon lock file, or null when absent / unreadable. */
function daemonLockPid(): number | null {
  try {
    const pid = Number.parseInt(readFileSync(configuration.daemonLockFile, 'utf-8').trim(), 10);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

/**
 * Clean up daemon state file and lock file.
 *
 * B-864: `ownerPid` = a daemon cleaning up after ITSELF. It removes the files
 * only while they are still its own: when another daemon has taken over in
 * the meantime, the old one's shutdown used to delete the new one's state and
 * lock, so the new daemon then shut itself down too ("a different daemon was
 * started") — or the next `daemon start` ran a third one. Without `ownerPid`
 * (stale cleanup of a dead PID) the files are removed unconditionally.
 */
export async function clearDaemonState(ownerPid?: number): Promise<void> {
  if (existsSync(configuration.daemonStateFile)) {
    const owner = ownerPid === undefined ? null : (await readDaemonState())?.pid ?? null;
    if (ownerPid === undefined || owner === null || owner === ownerPid) await unlink(configuration.daemonStateFile);
  }
  // Also clean up lock file if it exists (for stale cleanup)
  if (existsSync(configuration.daemonLockFile)) {
    if (ownerPid !== undefined && daemonLockPid() !== ownerPid) return;
    try {
      await unlink(configuration.daemonLockFile);
    } catch {
      // Lock file might be held by running daemon, ignore error
    }
  }
}

/**
 * Acquire an exclusive lock file for the daemon.
 * The lock file proves the daemon is running and prevents multiple instances.
 * Returns the file handle to hold for the daemon's lifetime, or null if locked.
 */
export async function acquireDaemonLock(
  maxAttempts: number = 5,
  delayIncrementMs: number = 200
): Promise<FileHandle | null> {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      // O_EXCL ensures we only create if it doesn't exist (atomic lock acquisition)
      const fileHandle = await open(
        configuration.daemonLockFile,
        constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY,
        PRIVATE_FILE_MODE,
      );
      // Write PID to lock file for debugging
      await fileHandle.writeFile(String(process.pid));
      return fileHandle;
    } catch (error: any) {
      if (error.code === 'EEXIST') {
        // Lock file exists, check if process is still running
        try {
          const lockPid = readFileSync(configuration.daemonLockFile, 'utf-8').trim();
          if (lockPid && !isNaN(Number(lockPid))) {
            try {
              process.kill(Number(lockPid), 0); // Check if process exists
            } catch {
              // Process doesn't exist, remove stale lock
              unlinkSync(configuration.daemonLockFile);
              continue; // Retry acquisition
            }
          }
        } catch {
          // Can't read lock file, might be corrupted
        }
      }

      if (attempt === maxAttempts) {
        return null;
      }
      const delayMs = attempt * delayIncrementMs;
      await new Promise(resolve => setTimeout(resolve, delayMs));
    }
  }
  return null;
}

/**
 * Release daemon lock by closing handle and deleting lock file
 */
export async function releaseDaemonLock(lockHandle: FileHandle): Promise<void> {
  try {
    await lockHandle.close();
  } catch { }

  try {
    // B-864: never unlink a lock another daemon has taken since (see clearDaemonState).
    if (existsSync(configuration.daemonLockFile) && daemonLockPid() === process.pid) {
      unlinkSync(configuration.daemonLockFile);
    }
  } catch { }
}

// ─── Session persistence (survives daemon restarts) ───

export type PersistedSession = {
  encryptionKey: string;
  encryptionVariant: 'legacy' | 'dataKey';
  seq: number;
  metadataVersion: number;
  agentStateVersion: number;
  metadata: Metadata;
  savedAt: number;
  /** B-587: set when the wrapper exited by hibernating — kept 90 days, not 14. */
  hibernatedAt?: number;
  /** B-587: daemon-side keep-awake latch (survives an old web stripping metadata.keepAwake). */
  keepAwake?: boolean;
  /** B-1092: daemon-side protection latch (survives an old web stripping metadata.noAutoUpdateOrArchive). */
  noAutoUpdateOrArchive?: boolean;
  /** B-1046: persisted VH_ORG_* security/room bindings so resume & daemon restart never drop guardrails. */
  orgEnv?: Record<string, string>;
  /** Spawn-time `--permission-mode` fallback when a wrapper exits before publishing `metadata.permissionMode`. */
  requestedPermissionMode?: string;
};

type SessionsFile = {
  sessions: Record<string, PersistedSession>;
};

const SESSION_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
const SESSIONS_LOCK_STALE_MS = 15_000;

function withSessionsFileLock<T>(fn: () => T): T {
  const lockPath = configuration.sessionsFile + '.lock';
  let acquired = false;
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    try {
      const fd = openSync(lockPath, 'wx', PRIVATE_FILE_MODE);
      closeSync(fd);
      acquired = true;
      break;
    } catch (error: any) {
      if (error?.code !== 'EEXIST') break;
      try {
        const st = statSync(lockPath);
        if (Date.now() - st.mtimeMs > SESSIONS_LOCK_STALE_MS) {
          unlinkSync(lockPath);
          continue;
        }
      } catch {
        // Lock removed by owner between checks — retry immediately
        continue;
      }
      // Short spin yield (sync API) without burning CPU
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15);
    }
  }
  try {
    return fn();
  } finally {
    if (acquired) {
      try { unlinkSync(lockPath); } catch {}
    }
  }
}

function readSessionsFileStrict(): { ok: true; sessions: Record<string, PersistedSession> } | { ok: false } {
  if (!existsSync(configuration.sessionsFile)) {
    return { ok: true, sessions: {} };
  }
  try {
    const data = JSON.parse(readFileSync(configuration.sessionsFile, 'utf-8')) as SessionsFile;
    if (!data?.sessions || typeof data.sessions !== 'object') return { ok: false };
    const now = Date.now();
    const sessions: Record<string, PersistedSession> = {};
    for (const [id, session] of Object.entries(data.sessions)) {
      const maxAge = typeof session.hibernatedAt === 'number' && session.hibernatedAt >= session.savedAt ? HIBERNATED_RECORD_MAX_AGE_MS : SESSION_MAX_AGE_MS;
      if (now - session.savedAt < maxAge) {
        sessions[id] = session;
      }
    }
    return { ok: true, sessions };
  } catch {
    return { ok: false };
  }
}

function writeSessionsFileAtomic(sessions: Record<string, PersistedSession>): void {
  const tmpFile = `${configuration.sessionsFile}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  writePrivateFileSync(tmpFile, JSON.stringify({ sessions }, null, 2));
  renameSync(tmpFile, configuration.sessionsFile);
  hardenPrivateFileSync(configuration.sessionsFile);
}

export function readPersistedSessions(): Record<string, PersistedSession> {
  try {
    if (!existsSync(configuration.sessionsFile)) return {};
    const data = JSON.parse(readFileSync(configuration.sessionsFile, 'utf-8')) as SessionsFile;
    if (!data?.sessions || typeof data.sessions !== 'object') return {};

    const now = Date.now();
    const sessions: Record<string, PersistedSession> = {};
    for (const [id, session] of Object.entries(data.sessions)) {
      const maxAge = typeof session.hibernatedAt === 'number' && session.hibernatedAt >= session.savedAt ? HIBERNATED_RECORD_MAX_AGE_MS : SESSION_MAX_AGE_MS;
      if (now - session.savedAt < maxAge) {
        sessions[id] = session;
      }
    }
    return sessions;
  } catch {
    return {};
  }
}

/** Own conversation ids (`claudeSessionId` / `codexThreadId`) in sessions.json. */
function readOwnConversationIds(field: 'claudeSessionId' | 'codexThreadId'): string[] {
  try {
    if (!existsSync(configuration.sessionsFile)) return [];
    const data = JSON.parse(readFileSync(configuration.sessionsFile, 'utf-8')) as SessionsFile;
    if (!data?.sessions || typeof data.sessions !== 'object') return [];
    const ids = new Set<string>();
    for (const session of Object.values(data.sessions)) {
      const id = ((session ?? {}).metadata as Metadata | undefined)?.[field];
      if (typeof id === 'string' && id.length > 0) ids.add(id.toLowerCase());
    }
    return [...ids];
  } catch {
    return [];
  }
}

/**
 * Every Claude conversation id this machine has recorded as a Happy session's
 * OWN conversation (B-291) — for an import that is the copy, not the original.
 *
 * Deliberately ignores the 14-day prune `readPersistedSessions` applies: that
 * window is about which sessions are still live, while "is very-happy driving
 * this conversation?" stays true forever. The import picker uses this as its
 * exclusion set — the web's own view of that is incomplete (it hides mirror
 * sessions, and the store only holds what has been synced), which is why the
 * picker used to list conversations very-happy was already driving.
 *
 * B-600: `importedFromClaudeSessionId` (the original an import was copied
 * from) is NOT included any more. sessions.json only holds a session's birth
 * metadata, so it cannot tell a working import from one that failed and left
 * an empty shell — and excluding the original then locked the conversation out
 * of the picker for good. The web lists the original with an "imported
 * before" label instead; importing again only makes another copy.
 */
export function readTrackedClaudeSessionIds(): string[] {
  return readOwnConversationIds('claudeSessionId');
}

/**
 * Codex twin of `readTrackedClaudeSessionIds` (B-464): every Codex thread id
 * this machine has driven for a Happy session. Same no-prune rule; same B-600
 * rule — the original of an import (`importedFromCodexThreadId`, stamped at
 * birth even when the fork then fails) is not excluded. very-happy's own forks
 * are also dropped by the `happy-codex` originator filter.
 */
export function readTrackedCodexThreadIds(): string[] {
  return readOwnConversationIds('codexThreadId');
}

export function persistSession(sessionId: string, session: PersistedSession): void {
  try {
    withSessionsFileLock(() => {
      const read = readSessionsFileStrict();
      if (!read.ok) {
        // B-1046: Fail closed instead of clobbering every other session's E2EE key with a 1-entry file.
        logger.warn(`[PERSISTENCE] Refusing to overwrite unreadable sessions.json while persisting ${sessionId}`);
        return;
      }
      const existing = read.sessions;
      // B-587 / B-1046 / B-1092: carry forward keepAwake, noAutoUpdateOrArchive & orgEnv latches unless caller sets them explicitly.
      const prior = existing[sessionId];
      const merged: PersistedSession = {
        ...session,
        ...(!('keepAwake' in session) && prior?.keepAwake ? { keepAwake: true } : {}),
        ...(!('noAutoUpdateOrArchive' in session) && prior?.noAutoUpdateOrArchive ? { noAutoUpdateOrArchive: true } : {}),
        ...(!('orgEnv' in session) && prior?.orgEnv ? { orgEnv: prior.orgEnv } : {}),
      };
      existing[sessionId] = merged;
      writeSessionsFileAtomic(existing);
    });
  } catch (error) {
    logger.debug(`[PERSISTENCE] Failed to persist session ${sessionId}:`, error);
  }
}

/**
 * B-1046: Refresh `savedAt` for currently-live sessions so long-lived (>14 day)
 * sessions are never silently pruned from sessions.json while still running.
 */
export function touchPersistedSessions(liveSessionIds: ReadonlySet<string>, now = Date.now()): void {
  if (liveSessionIds.size === 0) return;
  try {
    withSessionsFileLock(() => {
      const read = readSessionsFileStrict();
      if (!read.ok) return;
      let changed = false;
      const STALE_TOUCH_MS = 24 * 60 * 60 * 1000;
      for (const id of liveSessionIds) {
        const entry = read.sessions[id];
        if (entry && now - entry.savedAt >= STALE_TOUCH_MS) {
          entry.savedAt = now;
          changed = true;
        }
      }
      if (changed) {
        writeSessionsFileAtomic(read.sessions);
      }
    });
  } catch (error) {
    logger.debug('[PERSISTENCE] Failed to touch live persisted sessions:', error);
  }
}

/**
 * Remove specific sessions from sessions.json. Used by the assistant
 * forceNew spawn path (B-051): the old assistant entry must be forgotten so
 * the daemon never re-attaches to it. Best-effort, same discipline as
 * persistSession.
 */
export function deletePersistedSessions(sessionIds: string[]): void {
  try {
    withSessionsFileLock(() => {
      const read = readSessionsFileStrict();
      if (!read.ok) return;
      const existing = read.sessions;
      let changed = false;
      for (const id of sessionIds) {
        if (id in existing) {
          delete existing[id];
          changed = true;
        }
      }
      if (!changed) return;
      writeSessionsFileAtomic(existing);
    });
  } catch (error) {
    logger.debug(`[PERSISTENCE] Failed to delete persisted sessions:`, error);
  }
}
