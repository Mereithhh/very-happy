import axios from 'axios'
import { logger } from '@/ui/logger'
import type { AgentState, CreateSessionResponse, Metadata, Session, Machine, MachineMetadata, DaemonState } from '@/api/types'
import { ApiSessionClient } from './apiSession';
// B-512: type-only — the machine client drags node-pty/xterm/sandbox-runtime/codex
// and is only used by the daemon, so it is loaded on demand (machineSyncClient).
import type { ApiMachineClient } from './apiMachine';
import { decodeBase64, encodeBase64, getRandomBytes, encrypt, decrypt, libsodiumEncryptForPublicKey } from './encryption';
import { PushNotificationClient } from './pushNotifications';
import { configuration } from '@/configuration';
import chalk from 'chalk';
import { Credentials } from '@/persistence';
import { connectionState, isNetworkError } from '@/utils/serverConnectionErrors';
import { NotificationProducer } from '@/claude/notificationProducer';
import { redactLogValue } from '@/utils/logRedaction';
import type { ReplayRedelivery, ServerSessionSnapshot } from '@/utils/reconnectSession';

/**
 * Human-readable reason a POST /v1/sessions failed (B-305).
 *
 * Axios' own message is only "Request failed with status code 429", which does
 * not say whether the account hit its session CAP (permanent until sessions are
 * removed) or the shared session-state WRITE-RATE bucket (clears within the
 * minute). Only the documented `error` field is copied out — never the whole
 * body, which can echo request state back.
 */
export function describeSessionCreateError(error: unknown): string {
    const base = error instanceof Error ? error.message : 'Unknown error';
    if (!axios.isAxiosError(error) || !error.response) return base;
    const data = error.response.data as unknown;
    const code = data && typeof data === 'object' && typeof (data as { error?: unknown }).error === 'string'
        ? (data as { error: string }).error
        : null;
    return code ? `${base} (${code})` : base;
}

export class ApiClient {

  static async create(credential: Credentials) {
    return new ApiClient(credential);
  }

  private readonly credential: Credentials;
  // Session creation can be retried by the startup loop after a lost
  // response. The tag on that loop is stable, so its data key must be too.
  private readonly forkKeys = new WeakMap<Metadata, { tag: string; key: Uint8Array }>();
  private readonly pushClient: PushNotificationClient;

  private constructor(credential: Credentials) {
    this.credential = credential
    this.pushClient = new PushNotificationClient(credential.token, configuration.serverUrl)
  }

  /**
   * Create a new session or load existing one with the given tag
   */
  async getOrCreateSession(opts: {
    tag: string,
    metadata: Metadata,
    state: AgentState | null
  }): Promise<Session | null> {

    const fork = opts.metadata.startedBy === 'daemon' && !!opts.metadata.parentSessionId && (opts.metadata.flavor === 'claude' || opts.metadata.flavor === 'codex');
    // Resolve encryption key
    let dataEncryptionKey: Uint8Array | null = null;
    let encryptionKey: Uint8Array;
    let encryptionVariant: 'legacy' | 'dataKey';
    if (this.credential.encryption.type === 'dataKey') {

      // Generate new encryption key
      const prior = fork ? this.forkKeys.get(opts.metadata) : undefined;
      encryptionKey = prior?.tag === opts.tag ? prior.key : getRandomBytes(32);
      if (fork) this.forkKeys.set(opts.metadata, { tag: opts.tag, key: encryptionKey });
      encryptionVariant = 'dataKey';

      // Derive and encrypt data encryption key
      // const contentDataKey = await deriveKey(this.secret, 'Happy EnCoder', ['content']);
      // const publicKey = libsodiumPublicKeyFromSecretKey(contentDataKey);
      let encryptedDataKey = libsodiumEncryptForPublicKey(encryptionKey, this.credential.encryption.publicKey);
      dataEncryptionKey = new Uint8Array(encryptedDataKey.length + 1);
      dataEncryptionKey.set([0], 0); // Version byte
      dataEncryptionKey.set(encryptedDataKey, 1); // Data key
    } else {
      encryptionKey = this.credential.encryption.secret;
      encryptionVariant = 'legacy';
    }

    // Create session
    try {
      // Forks have 25s (15s under tmux) to report to the daemon. A 60s
      // request can consume that entire window. Retry a stalled connection
      // inside this call: the server loads by tag, keeping the FIRST key.
      const body = {
        tag: opts.tag,
        metadata: encodeBase64(encrypt(encryptionKey, encryptionVariant, opts.metadata)),
        agentState: opts.state ? encodeBase64(encrypt(encryptionKey, encryptionVariant, opts.state)) : null,
        dataEncryptionKey: dataEncryptionKey ? encodeBase64(dataEncryptionKey) : null,
      };
      const post = (timeout: number) => axios.post<CreateSessionResponse>(
        `${configuration.serverUrl}/v1/sessions`, body, {
          headers: {
            'Authorization': `Bearer ${this.credential.token}`,
            'Content-Type': 'application/json',
            'X-Happy-Client': `cli-coding-session/${configuration.currentCliVersion}`
          },
          timeout,
          ...(fork ? { signal: AbortSignal.timeout(timeout) } : {}),
        }
      );
      const response = await post(fork ? 4000 : 60000).catch(error => {
        if (!fork || !['ECONNABORTED', 'ERR_CANCELED', 'ETIMEDOUT', 'ECONNRESET'].includes(error?.code)) throw error;
        return post(7000).catch(retryError => {
          if (['ECONNABORTED', 'ERR_CANCELED', 'ETIMEDOUT'].includes(retryError?.code)) {
            throw new Error('Session registration timed out');
          }
          throw retryError;
        });
      });

      logger.debug(`Session created/loaded: ${response.data.session.id} (tag: ${opts.tag})`)
      let raw = response.data.session;
      let session: Session = {
        id: raw.id,
        seq: raw.seq,
        metadata: decrypt(encryptionKey, encryptionVariant, decodeBase64(raw.metadata)),
        metadataVersion: raw.metadataVersion,
        agentState: raw.agentState ? decrypt(encryptionKey, encryptionVariant, decodeBase64(raw.agentState)) : null,
        agentStateVersion: raw.agentStateVersion,
        encryptionKey: encryptionKey,
        encryptionVariant: encryptionVariant
      }
      return session;
    } catch (error) {
      logger.debug('[API] [ERROR] Failed to get or create session:', error);

      // Check if it's a connection error
      if (error && typeof error === 'object' && 'code' in error) {
        const errorCode = (error as any).code;
        if (isNetworkError(errorCode)) {
          connectionState.fail({
            operation: 'Session creation',
            caller: 'api.getOrCreateSession',
            errorCode,
            url: `${configuration.serverUrl}/v1/sessions`
          });
          return null;
        }
      }

      // Handle 404 gracefully - server endpoint may not be available yet
      const is404Error = (
        (axios.isAxiosError(error) && error.response?.status === 404) ||
        (error && typeof error === 'object' && 'response' in error && (error as any).response?.status === 404)
      );
      if (is404Error) {
        connectionState.fail({
          operation: 'Session creation',
          errorCode: '404',
          url: `${configuration.serverUrl}/v1/sessions`
        });
        return null;
      }

      // Handle 5xx server errors - use offline mode with auto-reconnect
      if (axios.isAxiosError(error) && error.response?.status) {
        const status = error.response.status;
        if (status >= 500) {
          connectionState.fail({
            operation: 'Session creation',
            errorCode: String(status),
            url: `${configuration.serverUrl}/v1/sessions`,
            details: ['Server encountered an error, will retry automatically']
          });
          return null;
        }
      }

      // B-305: "Request failed with status code 429" alone cost an evening —
      // the server distinguishes `limit-reached` (the account is at its session
      // cap) from `session_state_rate_quota_exceeded` (a transient account-wide
      // write-rate bucket) and only the body says which. Carry it into the
      // message so the daemon log answers the question on its own.
      throw new Error(`Failed to get or create session: ${describeSessionCreateError(error)}`);
    }
  }

  /**
   * Register or update machine with the server
   * Returns the current machine state from the server with decrypted metadata and daemonState
   */
  async getOrCreateMachine(opts: {
    machineId: string,
    metadata: MachineMetadata,
    daemonState?: DaemonState,
  }): Promise<Machine> {

    // Resolve encryption key
    let dataEncryptionKey: Uint8Array | null = null;
    let encryptionKey: Uint8Array;
    let encryptionVariant: 'legacy' | 'dataKey';
    if (this.credential.encryption.type === 'dataKey') {
      // Encrypt data encryption key
      encryptionVariant = 'dataKey';
      encryptionKey = this.credential.encryption.machineKey;
      let encryptedDataKey = libsodiumEncryptForPublicKey(this.credential.encryption.machineKey, this.credential.encryption.publicKey);
      dataEncryptionKey = new Uint8Array(encryptedDataKey.length + 1);
      dataEncryptionKey.set([0], 0); // Version byte
      dataEncryptionKey.set(encryptedDataKey, 1); // Data key
    } else {
      // Legacy encryption
      encryptionKey = this.credential.encryption.secret;
      encryptionVariant = 'legacy';
    }

    // Helper to create minimal machine object for offline mode (DRY)
    const createMinimalMachine = (): Machine => ({
      id: opts.machineId,
      encryptionKey: encryptionKey,
      encryptionVariant: encryptionVariant,
      metadata: opts.metadata,
      metadataVersion: 0,
      daemonState: opts.daemonState || null,
      daemonStateVersion: 0,
    });

    // Create machine
    try {
      const response = await axios.post(
        `${configuration.serverUrl}/v1/machines`,
        {
          id: opts.machineId,
          metadata: encodeBase64(encrypt(encryptionKey, encryptionVariant, opts.metadata)),
          daemonState: opts.daemonState ? encodeBase64(encrypt(encryptionKey, encryptionVariant, opts.daemonState)) : undefined,
          dataEncryptionKey: dataEncryptionKey ? encodeBase64(dataEncryptionKey) : undefined
        },
        {
          headers: {
            'Authorization': `Bearer ${this.credential.token}`,
            'Content-Type': 'application/json',
            'X-Happy-Client': `cli-coding-session/${configuration.currentCliVersion}`
          },
          timeout: 60000 // 1 minute timeout for very bad network connections
        }
      );


      const raw = response.data.machine;
      logger.debug(`[API] Machine ${opts.machineId} registered/updated with server`);

      // Return decrypted machine like we do for sessions
      const machine: Machine = {
        id: raw.id,
        encryptionKey: encryptionKey,
        encryptionVariant: encryptionVariant,
        metadata: raw.metadata ? decrypt(encryptionKey, encryptionVariant, decodeBase64(raw.metadata)) : null,
        metadataVersion: raw.metadataVersion || 0,
        daemonState: raw.daemonState ? decrypt(encryptionKey, encryptionVariant, decodeBase64(raw.daemonState)) : null,
        daemonStateVersion: raw.daemonStateVersion || 0,
      };
      return machine;
    } catch (error) {
      // Handle connection errors gracefully
      if (axios.isAxiosError(error) && error.code && isNetworkError(error.code)) {
        connectionState.fail({
          operation: 'Machine registration',
          caller: 'api.getOrCreateMachine',
          errorCode: error.code,
          url: `${configuration.serverUrl}/v1/machines`
        });
        return createMinimalMachine();
      }

      // Handle 403/409 - server rejected request due to authorization conflict
      // This is NOT "server unreachable" - server responded, so don't use connectionState
      if (axios.isAxiosError(error) && error.response?.status) {
        const status = error.response.status;

        if (status === 403 || status === 409) {
          // Re-auth conflict: machine registered to old account, re-association not allowed
          console.log(chalk.yellow(
            `⚠️  Machine registration rejected by the server with status ${status}`
          ));
          console.log(chalk.yellow(
            `   → This machine ID is already registered to another account on the server`
          ));
          console.log(chalk.yellow(
            `   → This usually happens after re-authenticating with a different account`
          ));
          console.log(chalk.yellow(
            // B-297: `doctor clean` only kills processes — it has never reset local
            // state or minted a machine id. `auth login --force` is the command
            // that does (it regenerates machineId, src/ui/auth.ts).
            `   → Run 'very-happy auth login --force' to re-authenticate and generate a new machine ID`
          ));
          console.log(chalk.yellow(
            `   → Open a GitHub issue if this problem persists`
          ));
          return createMinimalMachine();
        }

        // Idempotent machine registration can be rate-limited after a relay
        // restart or several quick daemon restarts. The machine already exists
        // in the normal case, so keep the daemon alive with its local key and
        // let the realtime connection recover instead of treating a temporary
        // 429 as a fatal startup error. Count-limit 429s remain fatal because a
        // new, unregistered machine cannot recover without operator action.
        if (status === 429 && error.response?.data?.error === 'machine_state_rate_quota_exceeded') {
          connectionState.fail({
            operation: 'Machine registration',
            errorCode: '429',
            url: `${configuration.serverUrl}/v1/machines`,
            details: ['Relay write quota is cooling down; realtime connection will retry automatically']
          });
          return createMinimalMachine();
        }

        // Handle 5xx - server error, use offline mode with auto-reconnect
        if (status >= 500) {
          connectionState.fail({
            operation: 'Machine registration',
            errorCode: String(status),
            url: `${configuration.serverUrl}/v1/machines`,
            details: ['Server encountered an error, will retry automatically']
          });
          return createMinimalMachine();
        }

        // Handle 404 - endpoint may not be available yet
        if (status === 404) {
          connectionState.fail({
            operation: 'Machine registration',
            errorCode: '404',
            url: `${configuration.serverUrl}/v1/machines`
          });
          return createMinimalMachine();
        }
      }

      // For other errors, rethrow
      throw error;
    }
  }

  sessionSyncClient(session: Session, opts?: { initialSeq?: number; redeliver?: ReplayRedelivery }): ApiSessionClient {
    return new ApiSessionClient(this.credential.token, session, opts);
  }

  async machineSyncClient(machine: Machine): Promise<ApiMachineClient> {
    const { ApiMachineClient } = await import('./apiMachine');
    return new ApiMachineClient(this.credential.token, machine);
  }

  push(): PushNotificationClient {
    return this.pushClient;
  }

  /**
   * Create an account-encrypted notification producer bound to a session.
   * The producer derives the account box public key from the stored
   * credentials (no raw secret seed needed for the dataKey credential shape)
   * and posts encrypted notifications to the server feed. Best-effort:
   * failures never propagate into the session loop.
   */
  notificationProducer(sessionId: string, getMetadata: () => Metadata | null): NotificationProducer {
    return new NotificationProducer({
      credential: this.credential,
      sessionId,
      getMetadata,
    });
  }

  /**
   * Read a single value from the account KV store (same HTTP endpoint the
   * web app uses). Returns null when the key does not exist or on ANY
   * failure — callers (boardAnalyzer) treat KV as best-effort context.
   */
  async kvGet(key: string): Promise<{ key: string; value: string; version: number } | null> {
    try {
      const response = await axios.get(
        `${configuration.serverUrl}/v1/kv/${encodeURIComponent(key)}`,
        {
          headers: {
            'Authorization': `Bearer ${this.credential.token}`,
            'X-Happy-Client': `cli-coding-session/${configuration.currentCliVersion}`
          },
          timeout: 5000,
          validateStatus: (s) => s === 200 || s === 404
        }
      );
      if (response.status === 404) return null;
      return response.data as { key: string; value: string; version: number };
    } catch (error) {
      logger.debug(`[API] kvGet(${key}) failed:`, error);
      return null;
    }
  }

  /**
   * Register a vendor API token with the server
   * The token is sent as a JSON string - server handles encryption
   */
  async registerVendorToken(vendor: 'openai' | 'anthropic' | 'gemini', apiKey: any): Promise<void> {
    try {
      const response = await axios.post(
        `${configuration.serverUrl}/v1/connect/${vendor}/register`,
        {
          token: JSON.stringify(apiKey)
        },
        {
          headers: {
            'Authorization': `Bearer ${this.credential.token}`,
            'Content-Type': 'application/json',
            'X-Happy-Client': `cli-coding-session/${configuration.currentCliVersion}`
          },
          timeout: 5000
        }
      );

      if (response.status !== 200 && response.status !== 201) {
        throw new Error(`Server returned status ${response.status}`);
      }

      logger.debug(`[API] Vendor token for ${vendor} registered successfully`);
    } catch (error) {
      logger.debug(`[API] [ERROR] Failed to register vendor token:`, redactLogValue(error));
      throw new Error(`Failed to register vendor token: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  /**
   * Get vendor API token from the server
   * Returns the token if it exists, null otherwise
   */
  async getVendorToken(vendor: 'openai' | 'anthropic' | 'gemini'): Promise<any | null> {
    try {
      const response = await axios.get(
        `${configuration.serverUrl}/v1/connect/${vendor}/token`,
        {
          headers: {
            'Authorization': `Bearer ${this.credential.token}`,
            'Content-Type': 'application/json',
            'X-Happy-Client': `cli-coding-session/${configuration.currentCliVersion}`
          },
          timeout: 5000
        }
      );

      if (response.status === 404) {
        logger.debug(`[API] No vendor token found for ${vendor}`);
        return null;
      }

      if (response.status !== 200) {
        throw new Error(`Server returned status ${response.status}`);
      }

      // Log raw response for debugging
      logger.debug(`[API] Raw vendor token response:`, {
        status: response.status,
        dataKeys: Object.keys(response.data || {}),
        hasToken: 'token' in (response.data || {}),
        tokenType: typeof response.data?.token,
      });

      // Token is returned as JSON string, parse it
      let tokenData: any = null;
      if (response.data?.token) {
        if (typeof response.data.token === 'string') {
          try {
            tokenData = JSON.parse(response.data.token);
          } catch (parseError) {
            logger.debug(`[API] Failed to parse token as JSON, using as string:`, parseError);
            tokenData = response.data.token;
          }
        } else if (response.data.token !== null) {
          // Token exists and is not null
          tokenData = response.data.token;
        } else {
          // Token is explicitly null - treat as not found
          logger.debug(`[API] Token is null for ${vendor}, treating as not found`);
          return null;
        }
      } else if (response.data && typeof response.data === 'object') {
        // Maybe the token is directly in response.data
        // But check if it's { token: null } - treat as not found
        if (response.data.token === null && Object.keys(response.data).length === 1) {
          logger.debug(`[API] Response contains only null token for ${vendor}, treating as not found`);
          return null;
        }
        tokenData = response.data;
      }
      
      // Final check: if tokenData is null or { token: null }, return null
      if (tokenData === null || (tokenData && typeof tokenData === 'object' && tokenData.token === null && Object.keys(tokenData).length === 1)) {
        logger.debug(`[API] Token data is null for ${vendor}`);
        return null;
      }
      
      logger.debug(`[API] Vendor token for ${vendor} retrieved successfully`, {
        tokenDataType: typeof tokenData,
        tokenDataKeys: tokenData && typeof tokenData === 'object' ? Object.keys(tokenData) : 'not an object',
      });
      return tokenData;
    } catch (error: any) {
      if (error.response?.status === 404) {
        logger.debug(`[API] No vendor token found for ${vendor}`);
        return null;
      }
      logger.debug(`[API] [ERROR] Failed to get vendor token:`, redactLogValue(error));
      return null;
    }
  }

  /**
   * B-505: mark a session OFFLINE on the server (active=false, `archivedAt`
   * untouched) — the same row state a missed keepalive produces, so the web
   * shows it offline and resumable instead of archived.
   *
   * Used when the wrapper exits for an infrastructure reason (SIGTERM /
   * SIGINT: daemon stop, supervisor restart, machine shutdown) as a
   * synchronous fallback for the socket `session-end` signal: even if the
   * socket emit doesn't drain before the process exits, the HTTP response
   * confirms the row went inactive.
   *
   * This MUST NOT hit `/archive`: since B-265 that route writes the
   * server-owned `archivedAt` tombstone (the only thing that distinguishes
   * "archived" from "offline"), and the server answers it with a
   * `session-archive` command that makes the wrapper archive itself. That is
   * exactly how every dev-sg upgrade archived the sessions mid-turn on
   * 2026-09-25. A server without `/deactivate` returns 404, which is a
   * compatible no-op: `session-end` already sets active=false there.
   */
  async deactivateSession(sessionId: string): Promise<boolean> {
    try {
      const response = await axios.post(
        `${configuration.serverUrl}/v1/sessions/${sessionId}/deactivate`,
        {},
        {
          headers: {
            'Authorization': `Bearer ${this.credential.token}`,
            'X-Happy-Client': `cli-coding-session/${configuration.currentCliVersion}`,
          },
          timeout: 3000,
          validateStatus: (status) => (status >= 200 && status < 300) || status === 404,
        },
      );
      if (response.status === 404) {
        logger.debug('[API] deactivateSession: server has no /deactivate route; relying on session-end');
        return false;
      }
      return true;
    } catch (error) {
      logger.debug('[API] deactivateSession failed:', error);
      return false;
    }
  }

  /**
   * Archive a session on the server: writes the `archivedAt` tombstone and
   * makes the server tell every wrapper of this session to exit. Only for an
   * intentional end of life — the user's Archive / kill, a crash the wrapper
   * cannot recover from, a terminal mirror whose pane went back to a shell.
   * Never call this from a signal handler; see `deactivateSession`.
   */
  async archiveSession(sessionId: string, source: string = 'wrapper-exit'): Promise<boolean> {
    try {
      const response = await axios.post(
        `${configuration.serverUrl}/v1/sessions/${sessionId}/archive`,
        {},
        {
          headers: {
            'Authorization': `Bearer ${this.credential.token}`,
            'X-Happy-Client': `cli-coding-session/${configuration.currentCliVersion}`,
            // B-933: server archive audit — wrapper exit with archive intent vs mirror teardown.
            'X-Happy-Archive-Source': source,
          },
          timeout: 3000,
        },
      );
      return response.status >= 200 && response.status < 300;
    } catch (error) {
      logger.debug('[API] archiveSession failed:', error);
      return false;
    }
  }

  /**
   * B-265: one session by id — the message cursor (`seq`), metadata and
   * agent state with their versions, decrypted with the session key the
   * reconnecting process already holds. `unsupported` = the server has no
   * such route (or the row is gone): callers fall back to the legacy
   * skip-all-history reconnect. Transient failures are retried a few times
   * first, because falling back silently discards the very message a restore
   * is meant to deliver.
   */
  async getSession(
    sessionId: string,
    encryptionKey: Uint8Array,
    encryptionVariant: 'legacy' | 'dataKey',
    opts?: { attempts?: number; delaysMs?: number[]; timeoutMs?: number },
  ): Promise<{ ok: true; session: ServerSessionSnapshot } | { ok: false; reason: 'unsupported' | 'unavailable' }> {
    const attempts = opts?.attempts ?? 3;
    const delays = opts?.delaysMs ?? [500, 1500];
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      try {
        const response = await axios.get(
          `${configuration.serverUrl}/v1/sessions/${encodeURIComponent(sessionId)}`,
          {
            headers: {
              'Authorization': `Bearer ${this.credential.token}`,
              'X-Happy-Client': `cli-coding-session/${configuration.currentCliVersion}`,
            },
            timeout: opts?.timeoutMs ?? 4000,
            validateStatus: () => true,
          },
        );
        if (response.status === 404 || response.status === 401 || response.status === 403) {
          return { ok: false, reason: 'unsupported' };
        }
        if (response.status >= 200 && response.status < 300) {
          const row = (response.data as { session?: { seq: number; metadata: string; metadataVersion: number; agentState: string | null; agentStateVersion: number } }).session;
          if (!row || typeof row.seq !== 'number' || typeof row.metadata !== 'string') {
            return { ok: false, reason: 'unsupported' };
          }
          const metadata = decrypt(encryptionKey, encryptionVariant, decodeBase64(row.metadata)) as Metadata | null;
          if (!metadata) return { ok: false, reason: 'unavailable' };
          const agentState = row.agentState
            ? (decrypt(encryptionKey, encryptionVariant, decodeBase64(row.agentState)) as AgentState | null)
            : null;
          return {
            ok: true,
            session: { seq: row.seq, metadata, metadataVersion: row.metadataVersion, agentState, agentStateVersion: row.agentStateVersion },
          };
        }
        logger.debug(`[API] getSession ${sessionId}: status ${response.status} (attempt ${attempt + 1}/${attempts})`);
      } catch (error) {
        logger.debug(`[API] getSession ${sessionId} failed (attempt ${attempt + 1}/${attempts}):`, error);
      }
      const delayMs = delays[Math.min(attempt, delays.length - 1)];
      if (attempt < attempts - 1 && delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
    }
    return { ok: false, reason: 'unavailable' };
  }

  /** Clear the server-owned archive tombstone before an intentional resume.
   * Older servers return 404 because the endpoint does not exist; that is a
   * compatible no-op because those servers also have no durable tombstone. */
  async reactivateSession(sessionId: string): Promise<boolean> {
    try {
      const response = await axios.post(
        `${configuration.serverUrl}/v1/sessions/${sessionId}/unarchive`,
        {},
        {
          headers: {
            'Authorization': `Bearer ${this.credential.token}`,
            'X-Happy-Client': `cli-coding-session/${configuration.currentCliVersion}`,
          },
          timeout: 3000,
          validateStatus: (status) => (status >= 200 && status < 300) || status === 404,
        },
      );
      return (response.status >= 200 && response.status < 300) || response.status === 404;
    } catch (error) {
      logger.debug('[API] reactivateSession failed:', error);
      return false;
    }
  }
}
