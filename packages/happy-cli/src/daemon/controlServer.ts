import { MAIN_AGENT_ENGINES } from '@slopus/happy-wire';
/**
 * HTTP control server for daemon management
 * Provides endpoints for listing sessions, stopping sessions, and daemon shutdown
 */

import { AgentProfilesStateSchema, MachineSettingsWritableSchema, type AgentProfilesState } from '@slopus/happy-wire';
import fastify, { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { OwnerRestartResult } from './idleRestart';
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from 'fastify-type-provider-zod';
import { logger } from '@/ui/logger';
import { Metadata } from '@/api/types';
import { decodeBase64 } from '@/api/encryption';
import { TrackedSession, SessionEncryptionData, PeerSessionInfo } from './types';
import { SpawnSessionOptions, SpawnSessionResult } from '@/modules/common/registerCommonHandlers';
import { SPAWN_AGENTS } from '@/utils/spawnAgents';
import type { AssistantReportEvent } from './assistantReport';
import { isAuthorizedDaemonControlRequest } from './controlAuth';
import { isPluginApiRoute, registerPluginRoutes, type PluginControlHooks } from '@/plugins/daemonRoutes';
import { checkPreviewPath } from '@/claude/utils/previewPath';
import type { BackgroundTaskInfo } from '@/claude/backgroundTasks';
import { BACKGROUND_TASKS_MAX, BACKGROUND_TASK_DESCRIPTION_MAX } from '@/claude/backgroundTasks';
import type { BackgroundTasksReport } from '@/update/backgroundTaskActivity';
import type { AutoRestartSessionStatus } from '@/update/autoRestartPolicy';
import { sanitizeRateLimitReport, type RateLimitReport } from '@/rateLimits/rateLimitWindows';

// B-587: lenient on purpose — a newer wrapper may report more fields.
const WrapperIdleSnapshotSchema = z.object({
  flavor: z.string().max(64),
  resumable: z.boolean(),
  uiSession: z.boolean(),
  variant: z.string().max(64).optional(),
  spawnedBy: z.string().max(64).optional(),
  tags: z.array(z.string().max(128)).max(64).optional(),
  keepAwake: z.boolean(),
  keepAwakeSetting: z.boolean().optional(),
  noAutoUpdateOrArchive: z.boolean().optional(),
  noAutoUpdateOrArchiveSetting: z.boolean().optional(),
  thinking: z.boolean(),
  queuedInputs: z.number().int().nonnegative(),
  waitingForInput: z.boolean(),
  pendingRequests: z.number().int().nonnegative(),
  backgroundTasks: z.number().int().nonnegative(),
  scheduledWakeups: z.number().int().nonnegative().optional(),
  lastActivityAt: z.number(),
  exiting: z.boolean().optional(),
  agentVersion: z.string().max(64).optional(),
}).passthrough();
const HibernateCheckBodySchema = z.object({
  sessionId: z.string().min(1).max(200),
  pid: z.number().int().positive(),
  report: WrapperIdleSnapshotSchema,
});
export type HibernateCheckBody = z.infer<typeof HibernateCheckBodySchema>;
export interface HibernateCheckReply {
  hibernate: boolean;
  reason?: string;
  idleMs?: number;
  nextCheckMs?: number;
  keepAwake?: boolean;
  noAutoUpdateOrArchive?: boolean;
}

const BackgroundTaskInfoSchema = z.object({
  id: z.string().min(1).max(200),
  type: z.string().max(64),
  description: z.string().max(BACKGROUND_TASK_DESCRIPTION_MAX + 1),
  startedAt: z.number(),
});
const AutoRestartStatusSchema = z.object({
  state: z.string(),
  reason: z.string().optional(),
  since: z.number(),
  target: z.string(),
  offline: z.boolean().optional(),
  retryAt: z.number().optional(),
});

/** B-911: the answer to `/session-restart-request`. */
export type IdleRestartReply =
  | { ok: true; state: 'queued' | 'already-queued'; requestedAt: number }
  | { ok: false; code: string; retryAfterMs?: number };
/** B-919: the main agent's `session_restart` (`/session-restart-owner`). */
export type OwnerRestartReply = OwnerRestartResult;
const IdleRestartListStatusSchema = z.object({
  source: z.string(),
  requestedAt: z.number(),
  target: z.string().nullable().optional(),
  wait: z.string().optional(),
  restarting: z.boolean().optional(),
});
export type IdleRestartListStatus = z.infer<typeof IdleRestartListStatusSchema>;

/** B-856: daemon-wide facts `daemon list` prints above the sessions. */
export interface DaemonListInfo {
  version: string;
  /** The newer CLI this daemon is about to hand over to (auto-restarts wait for it). */
  upgradePending: string | null;
  autoRestartEnabled: boolean;
}
const DaemonListInfoSchema = z.object({
  version: z.string(),
  upgradePending: z.string().nullable(),
  autoRestartEnabled: z.boolean(),
});

const BackgroundTasksReportSchema = z.object({
  count: z.number().int().nonnegative(),
  tasks: z.array(BackgroundTaskInfoSchema),
  reportedAt: z.number().optional(),
  stale: z.boolean().optional(),
});

export function startDaemonControlServer({
  controlToken,
  getChildren,
  stopSession,
  spawnSession,
  resumeSession,
  restartSession,
  exitTeamMode,
  requestShutdown,
  onHappySessionWebhook,
  onSessionStateEvent,
  onClaudeAuthFailed,
  onSessionTurnEvent,
  onSessionBackgroundTasks,
  getBackgroundTasks,
  pushClipboard,
  pushFilePreview,
  onTerminalHook,
  onTerminalAgentHook,
  setTerminalTitle,
  onSessionEdit,
  listPeers,
  isTurnActive,
  getAutoRestartStatus,
  getDaemonInfo,
  onRateLimits,
  onHibernateCheck,
  requestIdleRestart,
  getIdleRestartStatus,
  requestOwnerRestart,
  getAgentProfiles,
  setMachineSetting,
  plugins
}: {
  /** Fresh per-process bearer token persisted in the private daemon state. */
  controlToken: string;
  getChildren: () => TrackedSession[];
  stopSession: (sessionId: string) => boolean;
  spawnSession: (options: SpawnSessionOptions) => Promise<SpawnSessionResult>;
  /** B-501: the same in-place resume the `resume-happy-session` machine RPC
   *  runs (`very-happy send --resume`). Optional so older wirings/tests keep
   *  working (→ 503). */
  resumeSession?: (sessionId: string, options?: { model?: string; permissionMode?: string; keepPublishedPermissionMode?: boolean }) => Promise<SpawnSessionResult>;
  /** B-850a: the daemon's own view of its accounts (`very-happy account list`: env-sourced keys are judged in the daemon's environment, not the caller's shell). */
  getAgentProfiles?: () => AgentProfilesState | null;
  /** B-794: stop + relaunch a live session in place (the `restart-session` machine RPC's local twin). */
  /** B-877: 「退出团队模式」 for a team lead session (`very-happy teams exit`). */
  exitTeamMode?: (sessionId: string) => Promise<{ teamId: string; managed: boolean; leadStopped: boolean; restarted: boolean; alreadyExited?: true }>;
  restartSession?: (sessionId: string, options?: { model?: string; permissionMode?: string; keepPublishedPermissionMode?: boolean; account?: true }) => Promise<SpawnSessionResult>;
  requestShutdown: () => void;
  onHappySessionWebhook: (sessionId: string, metadata: Metadata, encryption?: SessionEncryptionData) => void;
  /** B-069: a session reported a stable state transition (turn done /
   *  blocked on permission). Optional so older wirings/tests keep working. */
  onSessionStateEvent?: (sessionId: string, event: AssistantReportEvent, spawnedBy?: string) => void;
  /** B-276: a session's Claude Code turn ended with `authentication_failed`. */
  onClaudeAuthFailed?: (sessionId: string) => void;
  /** B-466: a wrapper's turn started (also a lease renewal) or ended — feeds
   *  the auto-update "no turn in flight" gate. Optional for older wirings. */
  onSessionTurnEvent?: (sessionId: string, event: 'turn_started' | 'turn_ended') => void;
  /** B-507: a wrapper published its full set of in-flight background tasks
   *  (empty = none; also sent as a 60s lease renewal). Optional for older wirings. */
  onSessionBackgroundTasks?: (sessionId: string, tasks: BackgroundTaskInfo[]) => void;
  /** B-507: what `/list` reports per child; absent = the daemon does not track it. */
  getBackgroundTasks?: (sessionId: string) => BackgroundTasksReport;
  pushClipboard: (text: string, terminalId?: string) => { delivered: boolean; truncated: boolean; totalBytes: number; error?: string };
  pushFilePreview?: (terminalId: string, path: string, mode: 'file' | 'diff', intent?: 'download') => { delivered: boolean; error?: string };
  /** B-105: a claude SessionStart/SessionEnd hook forwarded from inside a vh
   *  web terminal (scripts/terminal_mirror_forwarder.cjs). Payload is claude's
   *  hook JSON + terminalId; parsing/validation is the mirror manager's job.
   *  Optional so older wirings/tests keep working. */
  onTerminalHook?: (body: unknown) => void;
  /** B-547: a status hook from a `claude` the daemon launched inside a web
   *  terminal with `--settings` (scripts/terminal_status_forwarder.cjs).
   *  Parsing/validation is the web-terminal manager's job. Optional so
   *  older wirings/tests keep working. */
  onTerminalAgentHook?: (body: unknown) => void;
  /** Title a vh web terminal (tmux `@vh_title`) from a local process inside
   *  it (`very-happy mcp` change_title with VH_TERMINAL_ID). Same tmux result
   *  contract as the `set-terminal-title` machine RPC: false = not landed (409);
   *  `'starting'` = the machine client does not exist yet (503, retryable).
   *  Optional so older wirings/tests keep working (→ 503). */
  setTerminalTitle?: (terminalId: string, title: string, ifAbsent: boolean) => boolean | 'starting';
  /** B-497: a wrapper reports one edit call (path as the runner saw it, cwd
   *  for relative paths). The daemon normalises, records and notifies; the
   *  wrapper never waits on that. Optional so older wirings/tests keep working. */
  onSessionEdit?: (edit: { sessionId: string; path: string; tool: string; cwd?: string; at?: number }) => void;
  /** B-497: live sessions (managed + active mirrors) with their recent edits. */
  listPeers?: () => PeerSessionInfo[];
  /** B-505: whether this session has an agent turn in flight (B-466 tracker). */
  isTurnActive?: (sessionId: string) => boolean;
  /** B-856: the per-session auto-restart status the daemon publishes (encrypted on the server). */
  getAutoRestartStatus?: (sessionId: string) => AutoRestartSessionStatus | undefined;
  /** B-856: this daemon's version, the upgrade it waits for and the auto-restart switch, for `daemon list`. */
  getDaemonInfo?: () => DaemonListInfo;
  /** B-555: a wrapper observed subscription rate-limit windows (already
   *  sanitized). Optional so older wirings/tests keep working. */
  onRateLimits?: (report: RateLimitReport) => void;
  /** B-587: an idle wrapper asks whether it may hibernate. Absent → 404, the
   *  wrapper backs off (same as an old daemon). */
  onHibernateCheck?: (body: HibernateCheckBody) => Promise<HibernateCheckReply> | HibernateCheckReply;
  /**
   * B-911: a wrapper's `request_idle_restart` tool. `{ sessionId, pid }` must
   * name a wrapper this daemon tracks (the caller restarts only itself).
   * Absent → 404 (the tool says the daemon is too old).
   */
  requestIdleRestart?: (body: { sessionId: string; pid: number }) => Promise<IdleRestartReply>;
  /** B-911: the queued idle restart of a session, for `daemon list`. */
  getIdleRestartStatus?: (sessionId: string) => IdleRestartListStatus | undefined;
  /**
   * B-919: the main agent restarts a session the owner named — `idle` queues
   * it like the owner's 「本轮结束后重启」, `now` restarts only a session that
   * is idle right now. Absent → 404 (the tool says the daemon is too old;
   * a new route, so an old daemon can never take it as an immediate restart).
   */
  requestOwnerRestart?: (body: { sessionId: string; when: 'idle' | 'now' }) => Promise<OwnerRestartReply>;
  /** B-920: `very-happy settings set --scope machine` (validated against the wire schema here and in the daemon). Absent → 404, the CLI writes the file under the lock. */
  setMachineSetting?: (key: string, value: unknown) => Promise<void>;
  /**
   * B-974c: `/plugin/v1/*` (plugin-token auth, NOT the control token) and the
   * CLI's `/plugins/*` control routes. Absent → the routes do not exist (404).
   */
  plugins?: PluginControlHooks;
}): Promise<{ port: number; stop: () => Promise<void> }> {
  return new Promise((resolve) => {
    const app = fastify({
      logger: false // We use our own logger
    });

    // Set up Zod type provider
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    const typed = app.withTypeProvider<ZodTypeProvider>();

    // Loopback is not an authentication boundary: another local process (or a
    // browser coerced into talking to localhost) can reach this port. Apply one
    // fail-closed gate before every control route, including lifecycle hooks.
    app.addHook('onRequest', async (request, reply) => {
      // B-974c: only the matched `/plugin/v1/*` route skips the control token;
      // it authenticates the plugin token itself. Judged on the ROUTE fastify
      // matched, never on the raw URL.
      if (isPluginApiRoute(request.routeOptions?.url)) return;
      if (!isAuthorizedDaemonControlRequest(request.headers.authorization, controlToken)) {
        await reply
          .code(401)
          .header('WWW-Authenticate', 'Bearer')
          .send({ error: 'Unauthorized' });
      }
    });

    // Session reports itself after creation
    typed.post('/session-started', {
      schema: {
        body: z.object({
          sessionId: z.string(),
          metadata: z.any(),
          encryption: z.object({
            encryptionKey: z.string(),
            encryptionVariant: z.enum(['legacy', 'dataKey']),
            seq: z.number(),
            metadataVersion: z.number(),
            agentStateVersion: z.number(),
          }).optional()
        }),
        response: {
          200: z.object({
            status: z.literal('ok')
          })
        }
      }
    }, async (request) => {
      const { sessionId, metadata, encryption } = request.body;

      logger.debug(`[CONTROL SERVER] Session started: ${sessionId}`);

      let encryptionData: SessionEncryptionData | undefined;
      if (encryption) {
        encryptionData = {
          encryptionKey: decodeBase64(encryption.encryptionKey),
          encryptionVariant: encryption.encryptionVariant,
          seq: encryption.seq,
          metadataVersion: encryption.metadataVersion,
          agentStateVersion: encryption.agentStateVersion,
        };
      }

      onHappySessionWebhook(sessionId, metadata, encryptionData);

      return { status: 'ok' as const };
    });

    // B-069: a session reports a stable agent-state transition (turn finished
    // and idle → 'completed', blocked on a permission request → 'needs_input').
    // The session-side emitter only fires when HAPPY_SPAWNED_BY is set, and it
    // echoes that tag so the sink survives a daemon restart (which loses the
    // in-memory TrackedSession.spawnedBy). Best-effort: always 200.
    typed.post('/session-event', {
      schema: {
        body: z.object({
          sessionId: z.string(),
          event: z.enum(['completed', 'needs_input', 'auth_failed', 'turn_started', 'turn_ended', 'background_tasks']),
          spawnedBy: z.string().optional(),
          // B-507: only with event 'background_tasks' — the wrapper's full set.
          backgroundTasks: z.array(BackgroundTaskInfoSchema).max(BACKGROUND_TASKS_MAX).optional(),
        }),
        response: {
          200: z.object({
            status: z.literal('ok')
          })
        }
      }
    }, async (request) => {
      const { sessionId, event, spawnedBy } = request.body;
      logger.debug(`[CONTROL SERVER] Session event: ${sessionId} ${event} (spawnedBy=${spawnedBy ?? 'unset'})`);
      if (event === 'background_tasks') {
        // B-507: the daemon's own tracker is the only consumer.
        onSessionBackgroundTasks?.(sessionId, request.body.backgroundTasks ?? []);
        return { status: 'ok' as const };
      }
      if (event === 'auth_failed') {
        // B-276: never route into the assistant-report sink (its vocabulary is
        // completed/needs_input); this only re-arms the auth preflight.
        onClaudeAuthFailed?.(sessionId);
        return { status: 'ok' as const };
      }
      if (event === 'turn_started' || event === 'turn_ended') {
        // B-466: every wrapper reports these, assistant-dispatched or not — the
        // update gate is the only consumer.
        onSessionTurnEvent?.(sessionId, event);
        return { status: 'ok' as const };
      }
      onSessionStateEvent?.(sessionId, event, spawnedBy);
      return { status: 'ok' as const };
    });

    // B-587: idle hibernation check-in (spec 2026-10-idle-agent-hibernation §1).
    if (onHibernateCheck) {
      typed.post('/session-hibernate-check', {
        schema: {
          body: HibernateCheckBodySchema,
          response: {
            200: z.object({
              hibernate: z.boolean(),
              reason: z.string().optional(),
              idleMs: z.number().optional(),
              nextCheckMs: z.number().optional(),
              keepAwake: z.boolean().optional(),
              noAutoUpdateOrArchive: z.boolean().optional(),
            }),
          },
        },
      }, async (request) => {
        try {
          return await onHibernateCheck(request.body);
        } catch (error) {
          logger.debug('[CONTROL SERVER] hibernate check failed:', error);
          return { hibernate: false, reason: 'error' };
        }
      });
    }

    if (requestIdleRestart) {
      typed.post('/session-restart-request', {
        schema: {
          body: z.object({ sessionId: z.string().min(1).max(128), pid: z.number().int().positive() }),
          response: {
            200: z.object({ ok: z.boolean(), state: z.string().optional(), requestedAt: z.number().optional(), code: z.string().optional(), retryAfterMs: z.number().optional() }),
          },
        },
      }, async (request) => {
        try {
          return await requestIdleRestart(request.body);
        } catch (error) {
          logger.debug('[CONTROL SERVER] idle restart request failed:', error);
          return { ok: false, code: 'error' };
        }
      });
    }

    if (requestOwnerRestart) {
      typed.post('/session-restart-owner', {
        schema: {
          body: z.object({ sessionId: z.string().min(1).max(128), when: z.enum(['idle', 'now']) }),
          response: {
            200: z.object({ ok: z.boolean(), state: z.string().optional(), targetVersion: z.string().optional(), code: z.string().optional(), error: z.string().optional() }),
          },
        },
      }, async (request) => {
        try {
          return await requestOwnerRestart(request.body);
        } catch (error) {
          logger.debug('[CONTROL SERVER] owner restart request failed:', error);
          return { ok: false, code: 'error' };
        }
      });
    }

    // List all tracked sessions
    typed.post('/agent-profiles', {
      schema: { response: { 200: AgentProfilesStateSchema, 503: z.object({ error: z.string() }) } },
    }, async (_request, reply) => {
      const state = getAgentProfiles?.() ?? null;
      if (!state) {
        reply.code(503);
        return { error: 'accounts are not available in this daemon yet' };
      }
      return state;
    });

    typed.post('/list', {
      schema: {
        response: {
          200: z.object({
            children: z.array(z.object({
              startedBy: z.string(),
              happySessionId: z.string(),
              pid: z.number(),
              turnActive: z.boolean(),
              // B-507: in-flight background tasks per the wrapper's last report (lease-expired = count 0).
              backgroundTasks: BackgroundTasksReportSchema.optional(),
              // B-856: the wrapper's own CLI version and its auto-restart status (null = nothing pending).
              cliVersion: z.string().optional(),
              autoRestart: AutoRestartStatusSchema.nullable().optional(),
              // B-911: a queued 「空闲后重启」 (owner card or the agent's own request).
              idleRestart: IdleRestartListStatusSchema.optional(),
            })),
            daemon: DaemonListInfoSchema.optional(),
          })
        }
      }
    }, async () => {
      const children = getChildren();
      logger.debug(`[CONTROL SERVER] Listing ${children.length} sessions`);
      return {
        children: children
          .filter(child => child.happySessionId !== undefined)
          .map(child => ({
            startedBy: child.startedBy,
            happySessionId: child.happySessionId!,
            pid: child.pid,
            turnActive: isTurnActive ? isTurnActive(child.happySessionId!) : false,
            ...(getBackgroundTasks ? { backgroundTasks: getBackgroundTasks(child.happySessionId!) } : {}),
            ...(child.happySessionMetadataFromLocalWebhook?.version ? { cliVersion: child.happySessionMetadataFromLocalWebhook.version } : {}),
            ...(getAutoRestartStatus ? { autoRestart: getAutoRestartStatus(child.happySessionId!) ?? null } : {}),
            ...(getIdleRestartStatus?.(child.happySessionId!) ? { idleRestart: getIdleRestartStatus(child.happySessionId!) } : {}),
          })),
        ...(getDaemonInfo ? { daemon: getDaemonInfo() } : {}),
      }
    });

    // Stop specific session
    typed.post('/stop-session', {
      schema: {
        body: z.object({
          sessionId: z.string()
        }),
        response: {
          200: z.object({
            success: z.boolean()
          })
        }
      }
    }, async (request) => {
      const { sessionId } = request.body;

      logger.debug(`[CONTROL SERVER] Stop session request: ${sessionId}`);
      const success = stopSession(sessionId);
      return { success };
    });

    // Separate route: a pre-v2 daemon must never strip an unknown flag and launch a regular worker.
    typed.post('/main-agent/start', {
      schema: {
        body: z.object({
          agent: z.enum(MAIN_AGENT_ENGINES),
          forceNew: z.boolean().optional(),
          agentProfileId: z.string().min(1).max(64).nullable().optional(),
        }).strict(),
      },
    }, async (request, reply) => {
      const result = await spawnSession({
        ...request.body, directory: '', mainAgent: true, variant: 'assistant', permissionMode: 'default',
        approvedNewDirectoryCreation: true,
      });
      if (result.type !== 'success' || !result.sessionId) {
        return reply.code(409).send({ error: result.type === 'error' ? result.errorMessage : 'Main agent not ready' });
      }
      return { sessionId: result.sessionId };
    });

    // Spawn new session
    typed.post('/spawn-session', {
      schema: {
        body: z.object({
          // Optional-with-default (not plain optional): the assistant variant
          // ignores it and supplies its own home daemon-side.
          directory: z.string().default(''),
          sessionId: z.string().optional(),
          agent: z.enum(SPAWN_AGENTS).optional(),
          environmentVariables: z.record(z.string(), z.string()).optional(),
          variant: z.enum(['assistant']).optional(),
          // B-051: assistant only — stop the live assistant, purge its
          // persisted entry, and spawn brand-new instead of re-attaching.
          forceNew: z.boolean().optional(),
          // Forwarded to the spawned CLI as `--permission-mode <v>` after
          // daemon-side allowlist validation (invalid values are ignored).
          permissionMode: z.string().optional(),
          // B-069: spawn-origin tag ('assistant' = session_spawn). Recorded on
          // the TrackedSession; old clients never send it.
          spawnedBy: z.string().optional(),
          // B-492: `very-happy spawn --fork` — same fields the web's fork flow
          // sends over the machine RPC. Old CLIs never send them.
          resumeClaudeSessionId: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i).optional(),
          resumeCodexThreadId: z.string().min(1).max(200).optional(),
          resumeAgySessionId: z.string().min(1).max(200).optional(),
          parentSessionId: z.string().min(1).max(200).optional(),
          // B-850a: `very-happy spawn --account` (null = machine login; absent = machine default).
          agentProfileId: z.string().min(1).max(64).nullable().optional(),
          /** B-916b: the session's first title (metadata.summary, like an import's — the title generator then leaves it). */
          importTitle: z.string().max(1000).optional(),
        }),
        response: {
          200: z.object({
            success: z.boolean(),
            sessionId: z.string().optional(),
            approvedNewDirectoryCreation: z.boolean().optional(),
            // B-492: true when resumeClaudeSessionId / resumeCodexThreadId was
            // honoured. A caller that asked for a fork and does not get this
            // back is talking to an older daemon that spawned a fresh session.
            resumed: z.boolean().optional()
          }),
          409: z.object({
            success: z.boolean(),
            requiresUserApproval: z.boolean().optional(),
            actionRequired: z.string().optional(),
            directory: z.string().optional()
          }),
          500: z.object({
            success: z.boolean(),
            error: z.string().optional()
          })
        }
      }
    }, async (request, reply) => {
      const { directory, sessionId, agent, environmentVariables, variant, forceNew, permissionMode, spawnedBy, resumeClaudeSessionId, resumeCodexThreadId, resumeAgySessionId, parentSessionId, agentProfileId, importTitle } = request.body;

      if (!directory && variant !== 'assistant') {
        reply.code(500);
        return { success: false, error: 'directory is required' };
      }

      logger.debug(`[CONTROL SERVER] Spawn session request: dir=${directory}, sessionId=${sessionId || 'new'}, agent=${agent || 'default'}, variant=${variant || 'none'}, forceNew=${forceNew === true}, spawnedBy=${spawnedBy || 'unset'}`);
      let callerDisconnected = false;
      const onCallerClose = () => {
        if (!reply.sent && !reply.raw.writableEnded) callerDisconnected = true;
      };
      reply.raw.once('close', onCallerClose);
      const result = await spawnSession({ directory, sessionId, agent, environmentVariables, variant, forceNew, permissionMode, spawnedBy, resumeClaudeSessionId, resumeCodexThreadId, resumeAgySessionId, parentSessionId, ...(agentProfileId !== undefined ? { agentProfileId } : {}), ...(importTitle !== undefined ? { importTitle } : {}) });
      reply.raw.removeListener('close', onCallerClose);
      if ((callerDisconnected || reply.raw.destroyed) && result.type === 'success' && result.sessionId && !sessionId) {
        logger.debug(`[CONTROL SERVER] Caller disconnected before /spawn-session completed; stopping orphaned session ${result.sessionId}`);
        await Promise.resolve(stopSession(result.sessionId)).catch(() => false);
        reply.hijack();
        if (!reply.raw.writableEnded) reply.raw.destroy();
        return;
      }
      const resumed = Boolean(resumeClaudeSessionId || resumeCodexThreadId || resumeAgySessionId);

      switch (result.type) {
        case 'success':
          // Check if sessionId exists, if not return error
          if (!result.sessionId) {
            reply.code(500);
            return {
              success: false,
              error: 'Failed to spawn session: no session ID returned'
            };
          }
          return {
            success: true,
            sessionId: result.sessionId,
            approvedNewDirectoryCreation: true,
            ...(resumed ? { resumed: true } : {})
          };
        
        case 'requestToApproveDirectoryCreation':
          reply.code(409); // Conflict - user input needed
          return { 
            success: false,
            requiresUserApproval: true,
            actionRequired: 'CREATE_DIRECTORY',
            directory: result.directory
          };
        
        case 'error':
          reply.code(500);
          return { 
            success: false,
            error: result.errorMessage
          };
      }
    });

    // B-501: resume an archived / offline session on THIS machine — local IPC
    // twin of the `resume-happy-session` machine RPC, for `very-happy send
    // --resume` and the assistant's session_send { resume: true }. The daemon
    // handler already serialises per session (B-265 gate) and answers
    // `resume-precheck:<reason>` strings the caller passes through verbatim.
    typed.post('/resume-session', {
      schema: {
        body: z.object({
          sessionId: z.string().min(1).max(200),
          model: z.string().optional(),
          permissionMode: z.string().optional(),
        }),
        response: {
          200: z.object({
            success: z.boolean(),
            sessionId: z.string().optional(),
            error: z.string().optional()
          }),
          500: z.object({
            success: z.boolean(),
            error: z.string().optional()
          }),
          503: z.object({
            success: z.boolean(),
            error: z.string().optional()
          })
        }
      }
    }, async (request, reply) => {
      const { sessionId, model, permissionMode } = request.body;
      if (!resumeSession) {
        reply.code(503);
        return { success: false, error: 'daemon is still starting up' };
      }
      logger.debug(`[CONTROL SERVER] Resume session request: ${sessionId} (model=${model ?? 'unset'}, permissionMode=${permissionMode ?? 'unset'})`);
      // B-707: a caller without a mode (`send --resume`, session_send) keeps
      // the one the last wrapper published; an explicit one still wins.
      const result = await resumeSession(sessionId, { model, permissionMode, keepPublishedPermissionMode: true });
      switch (result.type) {
        case 'success':
          return { success: true, sessionId: result.sessionId };
        case 'requestToApproveDirectoryCreation':
          reply.code(500);
          return { success: false, error: `Cannot resume: working directory ${result.directory} needs to be created first` };
        case 'error':
          reply.code(500);
          return { success: false, error: result.errorMessage };
      }
    });

    // B-794: restart a session in place (history kept via --resume), keeping
    // its published permission mode — `very-happy session provider` uses it so
    // a new provider binding takes effect.
    typed.post('/restart-session', {
      schema: {
        body: z.object({ sessionId: z.string().min(1).max(200) }),
        response: {
          200: z.object({ success: z.boolean(), sessionId: z.string().optional(), error: z.string().optional() }),
          500: z.object({ success: z.boolean(), error: z.string().optional() }),
          503: z.object({ success: z.boolean(), error: z.string().optional() }),
        }
      }
    }, async (request, reply) => {
      const { sessionId } = request.body;
      if (!restartSession) {
        reply.code(503);
        return { success: false, error: 'daemon is still starting up' };
      }
      logger.debug(`[CONTROL SERVER] Restart session request: ${sessionId}`);
      // B-850a: only account switches use this route (`account bind`, `session provider`, `account rm --force`):
      // their own restart count, never the crash-loop breaker's 3.
      const result = await restartSession(sessionId, { keepPublishedPermissionMode: true, account: true });
      switch (result.type) {
        case 'success':
          return { success: true, sessionId: result.sessionId };
        case 'requestToApproveDirectoryCreation':
          reply.code(500);
          return { success: false, error: `Cannot restart: working directory ${result.directory} needs to be created first` };
        case 'error':
          reply.code(500);
          return { success: false, error: result.errorMessage };
      }
    });

    typed.post('/team-exit-session', {
      schema: {
        body: z.object({ sessionId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/) }),
        response: {
          200: z.object({ success: z.boolean(), teamId: z.string().optional(), managed: z.boolean().optional(), leadStopped: z.boolean().optional(), restarted: z.boolean().optional(), alreadyExited: z.boolean().optional(), error: z.string().optional() }),
          500: z.object({ success: z.boolean(), error: z.string().optional() }),
          503: z.object({ success: z.boolean(), error: z.string().optional() }),
        }
      }
    }, async (request, reply) => {
      if (!exitTeamMode) {
        reply.code(503);
        return { success: false, error: 'daemon is still starting up' };
      }
      try {
        return { success: true, ...await exitTeamMode(request.body.sessionId) };
      } catch (error) {
        reply.code(500);
        return { success: false, error: error instanceof Error ? error.message : 'Exit team mode failed' };
      }
    });

    // B-105: terminal mirror hook ingress. The forwarder script fires this for
    // claude SessionStart/SessionEnd inside vh web terminals; payload shape is
    // claude's (unversioned) hook JSON, so keep the schema loose and always
    // 200 — a hook must never observe an error it could surface into claude.
    typed.post('/terminal-hook', {
      schema: {
        body: z.any(),
        response: {
          200: z.object({
            status: z.literal('ok')
          })
        }
      }
    }, async (request) => {
      try {
        onTerminalHook?.(request.body);
      } catch (error) {
        logger.debug('[CONTROL SERVER] terminal-hook handler failed:', error);
      }
      return { status: 'ok' as const };
    });

    // B-547: web-terminal status hooks. Separate from /terminal-hook on
    // purpose — that route treats SessionStart as a mirror-binding signal.
    // Same loose schema and always-200 contract: a hook must never surface an
    // error into claude.
    typed.post('/terminal-agent-hook', {
      schema: {
        body: z.any(),
        response: {
          200: z.object({
            status: z.literal('ok')
          })
        }
      }
    }, async (request) => {
      try {
        onTerminalAgentHook?.(request.body);
      } catch (error) {
        logger.debug('[CONTROL SERVER] terminal-agent-hook handler failed:', error);
      }
      return { status: 'ok' as const };
    });

    // Push text to the clipboard of the user's open web clients.
    // Local IPC for the `very-happy mcp` stdio server (registered into the
    // real claude CLI running in a web terminal): the daemon relays the text
    // over its authenticated machine socket, encrypted with the machine key.
    typed.post('/clipboard', {
      schema: {
        body: z.object({
          text: z.string(),
          terminalId: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/).optional()
        }),
        response: {
          200: z.object({
            delivered: z.boolean(),
            truncated: z.boolean(),
            totalBytes: z.number(),
            error: z.string().optional()
          })
        }
      }
    }, async (request) => {
      const { text, terminalId } = request.body;
      logger.debug(`[CONTROL SERVER] Clipboard push request (${text.length} chars)`);
      return terminalId ? pushClipboard(text, terminalId) : pushClipboard(text);
    });

    typed.post('/file-preview', {
      schema: {
        body: z.object({
          terminalId: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
          path: z.string().min(1),
          mode: z.enum(['file', 'diff']).optional(),
          // B-562: an older daemon's schema strips this key, which degrades to a plain preview.
          // Lenient on purpose: a future intent value must not 400 the whole preview.
          intent: z.string().max(32).optional(),
        }),
        response: { 200: z.object({ delivered: z.boolean(), error: z.string().optional() }) },
      },
    }, async (request) => {
      const { terminalId, path, mode, intent } = request.body;
      const verdict = checkPreviewPath(path);
      if (verdict.deniedReason) return { delivered: false, error: verdict.deniedReason };
      if (!pushFilePreview) return { delivered: false, error: 'daemon is still starting up' };
      return pushFilePreview(terminalId, verdict.resolved, mode ?? 'file', intent === 'download' ? 'download' : undefined);
    });

    // Title a web terminal from a process running inside it. Local IPC for
    // `very-happy mcp` change_title (VH_TERMINAL_ID context): the daemon owns
    // the tmux session, so it is the only place the title can be persisted.
    typed.post('/terminal-title', {
      schema: {
        body: z.object({
          terminalId: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
          title: z.string().min(1).max(200),
          ifAbsent: z.boolean().optional()
        }),
        response: {
          200: z.object({ status: z.literal('ok') }),
          409: z.object({ error: z.string() }),
          503: z.object({ error: z.string() })
        }
      }
    }, async (request, reply) => {
      const { terminalId, title, ifAbsent } = request.body;
      const landed = setTerminalTitle ? setTerminalTitle(terminalId, title, !!ifAbsent) : 'starting';
      if (landed === 'starting') {
        return reply.code(503).send({ error: 'daemon is still starting up' });
      }
      if (!landed) {
        return reply.code(409).send({ error: 'Failed to set terminal title (tmux unavailable or terminal gone)' });
      }
      return { status: 'ok' as const };
    });

    // B-497: a wrapper saw an edit call. Best-effort, always 200 — the
    // conflict table is advisory and must never slow a runner down.
    typed.post('/session-edit', {
      schema: {
        body: z.object({
          sessionId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
          path: z.string().min(1).max(4096),
          tool: z.string().min(1).max(64),
          cwd: z.string().max(4096).optional(),
          /** When the runner saw the call (ms). Clamped to now by the daemon;
           *  older than the conflict window = ignored (replayed history). */
          at: z.number().int().nonnegative().optional(),
        }),
        response: { 200: z.object({ status: z.literal('ok') }) },
      },
    }, async (request) => {
      try {
        onSessionEdit?.(request.body);
      } catch (error) {
        logger.debug('[CONTROL SERVER] session-edit handler failed:', error);
      }
      return { status: 'ok' as const };
    });

    // B-555: a wrapper saw subscription rate-limit windows (Claude SDK
    // `rate_limit_event`, Codex `account/rateLimits/*`). The body is parsed
    // loosely and sanitized here so a newer wrapper's extra fields never 400;
    // an unusable body is a 400 the wrapper ignores. Best-effort otherwise.
    typed.post('/rate-limits', {
      schema: {
        body: z.object({}).passthrough(),
        response: {
          200: z.object({ status: z.literal('ok') }),
          400: z.object({ error: z.string() }),
        },
      },
    }, async (request, reply) => {
      const report = sanitizeRateLimitReport(request.body);
      if (!report) {
        reply.code(400);
        return { error: 'invalid rate-limit report' };
      }
      try {
        onRateLimits?.(report);
      } catch (error) {
        logger.debug('[CONTROL SERVER] rate-limits handler failed:', error);
      }
      return { status: 'ok' as const };
    });

    // B-920: one machine setting through the daemon (serialized with its own writes).
    if (setMachineSetting) {
      typed.post('/machine-setting', {
        schema: {
          body: z.object({ key: z.string().min(1).max(64), value: z.unknown() }),
          response: { 200: z.object({ ok: z.literal(true) }), 400: z.object({ error: z.string() }), 500: z.object({ error: z.string() }) },
        },
      }, async (request, reply) => {
        const parsed = MachineSettingsWritableSchema.strict().safeParse({ [request.body.key]: request.body.value });
        if (!parsed.success) { reply.code(400); return { error: 'invalid_value' }; }
        try {
          await setMachineSetting(request.body.key, (parsed.data as Record<string, unknown>)[request.body.key]);
          return { ok: true as const };
        } catch (error) {
          reply.code(500);
          return { error: error instanceof Error ? error.message.slice(0, 200) : 'machine_setting_failed' };
        }
      });
    }

    // B-497: who else is running here, and what they touched lately. Feeds
    // `session_peers` / `sessions peers` and the liveness check before a
    // `session_message` is sent.
    typed.post('/peers', {
      schema: {
        response: {
          200: z.object({
            sessions: z.array(z.object({
              sessionId: z.string(),
              kind: z.enum(['managed', 'mirror']),
              pid: z.number().optional(),
              cwd: z.string().optional(),
              flavor: z.string().optional(),
              title: z.string().optional(),
              variant: z.string().optional(),
              edits: z.array(z.object({ path: z.string(), tool: z.string(), at: z.number() })),
            })),
          }),
        },
      },
    }, async () => ({ sessions: listPeers ? listPeers() : [] }));

    if (plugins) registerPluginRoutes(app, plugins);

    // Stop daemon
    typed.post('/stop', {
      schema: {
        response: {
          200: z.object({
            status: z.string()
          })
        }
      }
    }, async () => {
      logger.debug('[CONTROL SERVER] Stop daemon request received');

      // Give time for response to arrive
      setTimeout(() => {
        logger.debug('[CONTROL SERVER] Triggering daemon shutdown');
        requestShutdown();
      }, 50);

      return { status: 'stopping' };
    });

    app.listen({ port: 0, host: '127.0.0.1' }, (err, address) => {
      if (err) {
        logger.debug('[CONTROL SERVER] Failed to start:', err);
        throw err;
      }

      const port = parseInt(address.split(':').pop()!);
      logger.debug(`[CONTROL SERVER] Started on port ${port}`);

      resolve({
        port,
        stop: async () => {
          logger.debug('[CONTROL SERVER] Stopping server');
          await app.close();
          logger.debug('[CONTROL SERVER] Server stopped');
        }
      });
    });
  });
}
