/**
 * OpenClaw Session Runner
 *
 * Entry point for OpenClaw agent sessions, following the runAcp.ts pattern.
 * The daemon spawns this as: `node dist/index.mjs openclaw --happy-starting-mode remote --started-by daemon`
 *
 * Connects to an OpenClaw gateway via WebSocket, translates the gateway protocol
 * to Happy's AgentMessage format, and forwards everything through the session pipeline.
 */

import { COMPACT_UNSUPPORTED_NOTICE, compactCommandText } from '@/parsers/specialCommands';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ApiClient } from '@/api/api';
import type { ApiSessionClient } from '@/api/apiSession';
import { AcpSessionManager } from '@/agent/acp/AcpSessionManager';
import type { SessionEnvelope } from '@slopus/happy-wire';
import { logger } from '@/ui/logger';
import { MessageQueue2 } from '@/utils/MessageQueue2';
import { Credentials, readSettings } from '@/persistence';
import { getInitialMachineMetadata } from '@/daemon/machineMetadata';
import { createSessionMetadata } from '@/utils/createSessionMetadata';
import { createSessionForStartup } from '@/utils/startupSessionCreate';
import { claimSessionOrExit } from '@/utils/sessionLock';
import { setupOfflineReconnection } from '@/utils/setupOfflineReconnection';
import { notifyDaemonSessionStarted } from '@/daemon/controlClient';
import { encodeBase64 } from '@/api/encryption';
import { registerKillSessionHandler } from '@/claude/registerKillSessionHandler';
import { connectionState } from '@/utils/serverConnectionErrors';
import { OpenClawBackend } from './OpenClawBackend';
import type { OpenClawGatewayConfig } from './openclawTypes';
import type { AgentMessage } from '@/agent/core';
import { contentLogMetadata, errorLogMetadata } from '@/utils/contentLogMetadata';
import { configuration } from '@/configuration';
import { migrateLegacyOpenClawAuth } from './openclawAuth';

const TURN_TIMEOUT_MS = 5 * 60 * 1000;

class CancelledTurn extends Error {}
const STOP_UNCONFIRMED = 'OpenClaw did not confirm the stop. Check this run in the gateway before sending again.';

type PendingTurn = {
  stopping?: Promise<void>;
  resolve: () => void;
  reject: (err: Error) => void;
  timeout: NodeJS.Timeout;
};

export interface RunOpenClawOptions {
  credentials: Credentials;
  startedBy?: 'daemon' | 'terminal';
  gatewayUrl?: string;
  gatewayToken?: string;
  gatewayPassword?: string;
  verbose?: boolean;
}

/**
 * Query the openclaw CLI binary for a value. Returns trimmed stdout or null on failure.
 */
function openclawExec(...args: string[]): string | null {
  try {
    return execFileSync('openclaw', args, { timeout: 10_000, encoding: 'utf-8', windowsHide: true }).trim();
  } catch {
    return null;
  }
}

/**
 * Get the gateway URL from the openclaw binary via `openclaw status --json`.
 * Falls back to constructing from config get gateway.port.
 */
function queryGatewayUrl(): string | null {
  const statusJson = openclawExec('status', '--json');
  if (statusJson) {
    try {
      const parsed = JSON.parse(statusJson);
      const url = parsed?.gateway?.url;
      if (typeof url === 'string' && url.length > 0) return url;
    } catch { /* fall through */ }
  }

  // Fallback: query port directly
  const port = openclawExec('config', 'get', 'gateway.port');
  if (port && /^\d+$/.test(port)) return `ws://127.0.0.1:${port}`;

  return null;
}

/**
 * Resolve the openclaw config file path.
 * Priority: OPENCLAW_CONFIG_PATH > OPENCLAW_STATE_DIR/openclaw.json > ~/.openclaw/openclaw.json
 */
function resolveConfigPath(): string {
  if (process.env.OPENCLAW_CONFIG_PATH) return process.env.OPENCLAW_CONFIG_PATH;
  const stateDir = process.env.OPENCLAW_STATE_DIR ?? join(os.homedir(), '.openclaw');
  return join(stateDir, 'openclaw.json');
}

/**
 * Get the gateway auth token by reading the openclaw config file directly.
 * The CLI redacts secrets so there's no way to query the token through the binary.
 */
function queryGatewayToken(): string | null {
  try {
    const raw = JSON.parse(readFileSync(resolveConfigPath(), 'utf-8'));
    const token = raw?.gateway?.auth?.token;
    return typeof token === 'string' ? token : null;
  } catch {
    return null;
  }
}

function resolveGatewayConfig(opts: RunOpenClawOptions): OpenClawGatewayConfig {
  // Priority: CLI args > env vars > openclaw binary auto-detection
  const url = opts.gatewayUrl
    ?? process.env.OPENCLAW_GATEWAY_URL
    ?? queryGatewayUrl();

  if (!url) {
    throw new Error(
      'OpenClaw gateway not found. Either:\n'
      + '  - Install and run openclaw locally\n'
      + '  - Set OPENCLAW_GATEWAY_URL env var\n'
      + '  - Pass --gateway-url',
    );
  }

  const token = opts.gatewayToken
    ?? process.env.OPENCLAW_GATEWAY_TOKEN
    ?? queryGatewayToken()
    ?? undefined;

  return {
    url,
    token,
    password: opts.gatewayPassword ?? process.env.OPENCLAW_GATEWAY_PASSWORD ?? undefined,
  };
}

export async function runOpenClaw(opts: RunOpenClawOptions): Promise<void> {
  const verbose = opts.verbose === true;
  const sessionTag = randomUUID();
  connectionState.setBackend('openclaw');

  const gatewayConfig = resolveGatewayConfig(opts);
  const log = (msg: string) => {
    logger.debug(`[openclaw] ${msg}`);
    if (verbose) {
      console.log(`[openclaw] ${msg}`);
    }
  };

  log('Resolved configured gateway');

  const api = await ApiClient.create(opts.credentials);
  const settings = await readSettings();
  if (!settings?.machineId) {
    throw new Error('No machine ID found in settings');
  }

  await api.getOrCreateMachine({
    machineId: settings.machineId,
    metadata: getInitialMachineMetadata(),
  });

  const { state, metadata } = createSessionMetadata({
    flavor: 'openclaw',
    machineId: settings.machineId,
    startedBy: opts.startedBy,
  });
  const response = await createSessionForStartup(() => api.getOrCreateSession({ tag: sessionTag, metadata, state }), { startedBy: opts.startedBy, waitForConnection: true });
  if (response) await claimSessionOrExit(response.id, { takeover: false, flavor: 'openclaw' });
  if (response) {
    log(`Happy Session ID: ${response.id}`);
  }

  let session: ApiSessionClient;
  const { session: initialSession, reconnectionHandle } = setupOfflineReconnection({
    api,
    sessionTag,
    metadata,
    state,
    response,
    onSessionSwap: (newSession) => {
      session = newSession;
    },
  });
  session = initialSession;

  if (response) {
    try {
      await notifyDaemonSessionStarted(response.id, metadata, {
        encryptionKey: encodeBase64(response.encryptionKey),
        encryptionVariant: response.encryptionVariant,
        seq: response.seq,
        metadataVersion: response.metadataVersion,
        agentStateVersion: response.agentStateVersion,
      });
    } catch (error) {
      logger.debug('[openclaw] Failed to report session to daemon:', error);
    }
  }

  const sessionManager = new AcpSessionManager();
  const messageQueue = new MessageQueue2<Record<string, never>>(() => '');
  let shouldExit = false;
  let abortController = new AbortController();
  let pendingTurn: PendingTurn | null = null;
  let thinking = false;
  let inTurn = false;

  const clearPendingTurn = (error?: Error) => {
    if (!pendingTurn) return;
    clearTimeout(pendingTurn.timeout);
    const current = pendingTurn;
    pendingTurn = null;
    if (error) {
      current.reject(error);
    } else {
      current.resolve();
    }
  };

  const waitForTurnEnd = () =>
    new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        pendingTurn = null;
        reject(new Error('Timed out waiting for OpenClaw to finish the turn'));
      }, TURN_TIMEOUT_MS);
      pendingTurn = { resolve, reject, timeout };
    });

  const sendEnvelopes = (envelopes: SessionEnvelope[]) => {
    for (const envelope of envelopes) {
      session.sendSessionProtocolMessage(envelope);
    }
  };

  migrateLegacyOpenClawAuth(os.homedir(), configuration.happyHomeDir);
  const backend = new OpenClawBackend({
    homeDir: configuration.happyHomeDir,
    gatewayConfig,
    log,
  });

  const onBackendMessage = (msg: AgentMessage) => {
    if (verbose) {
      log(`Backend message: ${JSON.stringify(contentLogMetadata(msg))}`);
    }

    // Still forward all messages as envelopes so frontend history matches gateway,
    // but don't let stale post-abort events flip the thinking/turn state.
    if (msg.type === 'event' && msg.name === 'openclaw-cancelled') clearPendingTurn(new CancelledTurn());
    if (msg.type === 'status' && inTurn) {
      const nextThinking = msg.status === 'running';
      if (thinking !== nextThinking) {
        thinking = nextThinking;
        session.keepAlive(thinking, 'remote');
      }
      if (msg.status === 'idle') {
        clearPendingTurn();
      }
    }
    if (msg.type === 'status' && (msg.status === 'error' || msg.status === 'stopped')) {
      log(`Backend ${msg.status}: ${JSON.stringify(contentLogMetadata(msg.detail))}`);
      shouldExit = true;
      messageQueue.close();
      clearPendingTurn(new Error(`OpenClaw backend ${msg.status}`));
    }

    if (msg.type === 'event' && msg.name === 'openclaw-pairing-required') {
      log(`Device pairing required. Approve device via: openclaw devices list`);
    }

    sendEnvelopes(sessionManager.mapMessage(msg));
  };

  backend.onMessage(onBackendMessage);

  session.onUserMessage((message) => {
    if (!message.content.text) return;
    // Owner 10-30: OpenClaw has no /compact; Very Happy says so instead of the model.
    if (compactCommandText(message.content.text) !== null) {
      session.sendSessionEvent({ type: 'message', message: COMPACT_UNSUPPORTED_NOTICE });
      return;
    }
    messageQueue.push(message.content.text, {});
  });
  session.keepAlive(thinking, 'remote');

  const keepAliveInterval = setInterval(() => {
    session.keepAlive(thinking, 'remote');
  }, 2000);

  async function handleAbort() {
    const turn = pendingTurn;
    if (!turn || turn.stopping) return turn?.stopping;
    // Mark stopping before cancel() can synchronously emit idle. A late reply
    // must never settle the following turn or trigger a resend.
    turn.stopping = Promise.resolve().then(async () => {
      if (turn !== pendingTurn) return;
      try {
        const sessionKey = backend['sessionKey'];
        if (!sessionKey) throw new Error('Missing gateway session');
        await backend.cancel(sessionKey);
        if (turn === pendingTurn) clearPendingTurn(new CancelledTurn());
      } catch (error) {
        if (turn !== pendingTurn) return;
        logger.debug('[openclaw] Abort failed:', errorLogMetadata(error));
        session.sendSessionEvent({ type: 'message', message: STOP_UNCONFIRMED });
        // Keep the gateway run in flight. A fresh stop can retry, but no
        // queued prompt may take its place before a genuine terminal event.
        turn.stopping = undefined;
        if (shouldExit) clearPendingTurn(new Error(STOP_UNCONFIRMED));
        throw new Error(STOP_UNCONFIRMED);
      }
    });
    await turn.stopping;
  }

  session.rpcHandlerManager.registerHandler('abort', handleAbort);
  session.rpcHandlerManager.registerHandler('openclaw-retry-pairing', async () => {
    backend.retryConnect();
  });
  registerKillSessionHandler(session.rpcHandlerManager, async () => {
    shouldExit = true;
    messageQueue.close();
    await handleAbort().catch(() => clearPendingTurn(new Error('Session terminated')));
  }, session);
  // B-864: the server handed the session to a newer wrapper process.
  session.on('superseded', () => {
    shouldExit = true;
    messageQueue.close();
    void handleAbort().catch(() => clearPendingTurn(new Error('Session superseded')));
  });

  try {
    const started = await backend.startSession();
    log(`Connected. Session key: ${started.sessionId}`);

    while (!shouldExit) {
      const waitSignal = abortController.signal;
      const batch = await messageQueue.waitForMessagesAndGetAsString(waitSignal);
      if (!batch) {
        if (shouldExit) break;
        if (waitSignal.aborted) continue;
        break;
      }

      log(`Incoming prompt: ${JSON.stringify(contentLogMetadata(batch.message))}`);
      inTurn = true;
      sendEnvelopes(sessionManager.startTurn());
      const turnEnded = waitForTurnEnd();
      try {
        await Promise.all([backend.sendPrompt(started.sessionId, batch.message), turnEnded]);
        sendEnvelopes(sessionManager.endTurn('completed'));
      } catch (error) {
        log(`Turn ended: ${JSON.stringify(errorLogMetadata(error))}`);
        clearPendingTurn();
        sendEnvelopes(error instanceof CancelledTurn
          ? sessionManager.endTurn('cancelled')
          : sessionManager.endTurn('failed', error instanceof Error ? error.message : 'OpenClaw failed'));
      }
      try {
        const usage = await backend.getUsageSnapshot();
        if (usage) session.sendAgentUsageSnapshot('openclaw', usage);
      } catch (error) {
        logger.debug('[openclaw] Failed to report usage:', errorLogMetadata(error));
      }
      inTurn = false;
      thinking = false;
      session.keepAlive(false, 'remote');
      session.sendSessionEvent({ type: 'ready' });
    }
  } finally {
    clearInterval(keepAliveInterval);
    reconnectionHandle?.cancel();
    clearPendingTurn(new Error('OpenClaw runner shutting down'));

    backend.offMessage(onBackendMessage);
    await backend.dispose();

    try {
      // B-864: a superseded runner leaves the successor's session untouched.
      if (session.superseded) {
        await session.close();
        return;
      }
      session.updateMetadata((currentMetadata) => ({
        ...currentMetadata,
        lifecycleState: 'archived',
        lifecycleStateSince: Date.now(),
        archivedBy: 'cli',
        archiveReason: 'Session ended',
      }));
      session.sendSessionDeath();
      await session.flush();
      await session.close();
    } catch (error) {
      logger.debug('[openclaw] Session close failed:', error);
    }
  }
}
