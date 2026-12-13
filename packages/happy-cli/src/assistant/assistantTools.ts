import { WORK_AGENT_ENGINES } from '@slopus/happy-wire';
/**
 * Assistant (meta-agent) MCP tool surface — B-051.
 *
 * Registered into the per-session Happy MCP server ONLY when the session
 * runs with HAPPY_SESSION_VARIANT=assistant (see startHappyServer.ts).
 * Normal sessions keep the stock two tools.
 *
 * The six session tools are also what a NON-Claude meta-agent (pi over ACP,
 * codex, …) gets from the standalone `very-happy mcp` stdio server when it
 * runs inside an assistant-variant session (see commands/mcpToolSurface.ts).
 * That is why they live behind their own `registerAssistantSessionTools`:
 * one implementation, two hosts. The terminal / memory / journal tools stay
 * Claude-assistant-only — they assume the ~/.happy/assistant home and its
 * CLAUDE.md conventions.
 *
 * Design rules:
 *  - Everything executes locally and returns fast. Dispatch-style tools
 *    (session_spawn / session_send) return as soon as the work is handed
 *    off — they NEVER wait for the downstream task to finish.
 *  - Replies echo identifying info (title / cwd / url) so the assistant can
 *    confirm it acted on the right object.
 *  - Every sessionId / terminalId is regex-validated before use
 *    (open/setTitle precedent).
 *  - NO console.log anywhere near tool implementations — logger.debug only.
 */

import { appendFile, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { logger } from '@/ui/logger'
import { readPersistedSessions, type PersistedSession } from '@/persistence'
import { spawnDaemonSession } from '@/daemon/controlClient'
import { sendUserMessage, sessionWebUrl, waitForSessionKey } from '@/commands/sessionMessage'
import { deliverToSession } from '@/commands/sessionDelivery'
import { readRemoteTranscript, sendRemoteMessage, RemoteSessionOpsError } from '@/sessions/remoteSessionClient'
import {
    archiveSession,
    listSessions,
    readSessionTranscript,
    stopSession,
    type SessionSummary,
} from '@/sessions/sessionOps'
import { isValidSessionId, isValidTerminalId } from './ids'
import { listVhTerminals, readVhTerminal, sendToVhTerminal } from './terminals'
import { applyMemorySectionUpdate, journalPathForDate, PERSONAL_MEMORY_SOFT_LIMIT_CHARS } from './memory'
import { assistantPersonalMemoryPath, bootstrapAssistantHome } from './bootstrap'
import { normalizeSpawnDirectory } from './spawnDirectory'
import { withToolOutputCaps } from './toolCaps'
import { sanitizeImportTitle } from '@/daemon/importTitle'
import { chooseProject, joinProject } from '@/projects/attribution'
import { sharedProjectsClient } from '@/projects/client'
import { readSettings } from '@/persistence'
import { resolveLaunchAgentProfile } from '@slopus/happy-wire'

/** Session tools: shared by the Claude assistant and `very-happy mcp` (runner-agnostic). */
export const ASSISTANT_SESSION_TOOL_NAMES = [
    'sessions_list',
    'session_read',
    'session_send',
    'session_spawn',
    'session_kill',
    'session_archive',
] as const

export const ASSISTANT_TOOL_NAMES = [
    ...ASSISTANT_SESSION_TOOL_NAMES,
    'terminals_list',
    'terminal_read',
    'terminal_send',
    'memory_update',
    'journal_append',
] as const

const MCP_CLIENT_TAG = 'assistant-mcp'

/**
 * The subset of McpServer both hosts need. Typed structurally so a test can
 * hand in a recorder and assert exactly which tools each surface registers.
 */
export type AssistantToolRegistrar = Pick<McpServer, 'registerTool'>

type ToolResult = { content: Array<{ type: 'text'; text: string }>; isError: boolean }

function ok(text: string): ToolResult {
    return { content: [{ type: 'text' as const, text }], isError: false }
}

function fail(text: string): ToolResult {
    return { content: [{ type: 'text' as const, text }], isError: true }
}

/** One-line summary of a session for lists / confirmations. */
function describeSession(id: string, persisted: PersistedSession | undefined, extra?: { pid?: number; live?: boolean }): string {
    const meta = persisted?.metadata
    const parts = [id]
    if (extra?.live !== undefined) parts.push(extra.live ? '[running]' : '[not running]')
    if (meta?.summary?.text) parts.push(`title="${meta.summary.text}"`)
    if (meta?.path) parts.push(`cwd=${meta.path}`)
    if (meta?.flavor) parts.push(`agent=${meta.flavor}`)
    if (meta?.tags?.length) parts.push(`tags=${meta.tags.join(',')}`)
    if ((meta as any)?.variant === 'assistant') parts.push('(assistant)')
    if (extra?.pid) parts.push(`pid=${extra.pid}`)
    parts.push(sessionWebUrl(id))
    return parts.join(' ')
}

/** Same line, rendered from the shared listing shape (B-304). */
function describeSummary(summary: SessionSummary): string {
    const parts = [summary.id, summary.live ? '[running]' : '[not running]']
    if (summary.title) parts.push(`title="${summary.title}"`)
    if (summary.cwd) parts.push(`cwd=${summary.cwd}`)
    if (summary.flavor) parts.push(`agent=${summary.flavor}`)
    if (summary.tags?.length) parts.push(`tags=${summary.tags.join(',')}`)
    if (summary.variant === 'assistant') parts.push('(assistant)')
    if (summary.pid !== undefined) parts.push(`pid=${summary.pid}`)
    parts.push(summary.url)
    return parts.join(' ')
}

/**
 * B-850d parity with `very-happy spawn --project`: the project's account for
 * this agent on this machine, when it names one. Best effort — a project the
 * server cannot answer for spawns on the machine default.
 */
async function projectAccount(projectId: string, agent: string | undefined): Promise<string | null | undefined> {
    try {
        const defaults = await sharedProjectsClient().defaults(projectId)
        const machineId = (await readSettings()).machineId
        return machineId ? resolveLaunchAgentProfile({ project: defaults.agentProfiles, agent: agent ?? 'claude', machineId }).agentProfileId : undefined
    } catch (error) {
        logger.debug(`[assistant] project ${projectId} defaults unavailable: ${error instanceof Error ? error.message : String(error)}`)
        return undefined
    }
}

/**
 * B-916b: deliver one user message into a session (this machine's or, B-506,
 * another machine's through its daemon) without waiting for an answer — the
 * same path as session_send, for tools that dispatch on the owner's behalf.
 */
export async function deliverAssistantMessage(sessionId: string, text: string): Promise<{ delivered: boolean; error?: string }> {
    if (!isValidSessionId(sessionId)) return { delivered: false, error: 'Invalid sessionId' }
    try {
        if (!readPersistedSessions()[sessionId]) {
            const remote = await sendRemoteMessage(sessionId, text, { resume: false, sentFrom: 'assistant' })
            return remote.delivered ? { delivered: true } : { delivered: false, error: remote.error ?? `session is ${remote.status}` }
        }
        const persisted = await waitForSessionKey(sessionId, 0)
        const result = await deliverToSession(sessionId, persisted, text, MCP_CLIENT_TAG, { resume: false, resumeHint: '' })
        return result.delivered ? { delivered: true } : { delivered: false, error: result.error ?? `session is ${result.status}` }
    } catch (error) {
        return { delivered: false, error: error instanceof Error ? error.message : String(error) }
    }
}

export function registerAssistantTools(mcp: AssistantToolRegistrar): void {
    registerAssistantSessionTools(mcp)
    registerAssistantMachineTools(mcp)
}

/** Default and ceiling of `sessions_list` (B-916b, main agent spec §3.2; the answer is capped at 4K anyway). */
export const SESSIONS_LIST_DEFAULT_LIMIT = 20
export const SESSIONS_LIST_MAX_LIMIT = 50
/** `session_read` ceiling (spec §3.2: ≤ 20 messages; the body is capped at 8K). */
export const SESSION_READ_MAX_LIMIT = 20
/** Backends `session_spawn` offers (spec §3.2). */
export const SESSION_SPAWN_AGENTS = WORK_AGENT_ENGINES

/**
 * sessions_list / session_read / session_send / session_spawn / session_kill / session_archive.
 * B-916b: answers are capped (toolCaps) on both hosts — both are a meta-agent's surface.
 */
export function registerAssistantSessionTools(host: AssistantToolRegistrar): void {
    const mcp = withToolOutputCaps(host)
    // ── sessions_list ────────────────────────────────────────────────────────
    mcp.registerTool('sessions_list', {
        description: `List Claude Code sessions on this machine: sessions currently tracked by the local daemon (running) plus recently seen ones. Returns id, title, working directory, agent flavor and web URL for each (default ${SESSIONS_LIST_DEFAULT_LIMIT}).`,
        title: 'List Sessions',
        inputSchema: {
            filter: z.object({
                machineId: z.string().min(1).max(128).optional().describe('Only sessions of this machine (this list covers this machine)'),
                projectId: z.string().min(1).max(128).optional().describe('Only members of this project (from project_list)'),
                state: z.enum(['running', 'stopped']).optional(),
            }).optional(),
            limit: z.number().int().min(1).max(SESSIONS_LIST_MAX_LIMIT).optional().describe(`How many sessions (default ${SESSIONS_LIST_DEFAULT_LIMIT}, max ${SESSIONS_LIST_MAX_LIMIT})`),
        },
        annotations: { readOnlyHint: true },
    }, async (args) => {
        try {
            // Shared with `very-happy sessions list` (B-304): live children +
            // recently seen, terminal-mirror shadows excluded (B-105 — they are
            // read-only mirrors of what the user is already doing in a
            // terminal, and narrating them as tasks is wrong).
            let sessions = await listSessions()
            if (sessions.length === 0) return ok('No sessions found on this machine.')
            const filter = args?.filter ?? {}
            if (filter.machineId) {
                const local = (await readSettings())?.machineId
                if (filter.machineId !== local) return ok(`This list covers this machine (${local ?? 'unregistered'}) only; session_read / session_send reach another machine's sessions by id.`)
            }
            if (filter.state) sessions = sessions.filter(s => s.live === (filter.state === 'running'))
            if (filter.projectId) {
                const { members } = await sharedProjectsClient().get(filter.projectId)
                const ids = new Set(members.map(m => m.sessionId))
                sessions = sessions.filter(s => ids.has(s.id))
            }
            if (sessions.length === 0) return ok('No sessions match the filter.')
            const limit = typeof args?.limit === 'number' ? args.limit : SESSIONS_LIST_DEFAULT_LIMIT
            const shown = sessions.slice(0, limit)
            const more = sessions.length > shown.length ? ` (showing ${shown.length}; pass limit up to ${SESSIONS_LIST_MAX_LIMIT} for more)` : ''
            return ok(`${sessions.length} session(s)${more}:\n${shown.map(describeSummary).join('\n')}`)
        } catch (error) {
            return fail(`Failed to list sessions: ${error instanceof Error ? error.message : String(error)}`)
        }
    })

    // ── session_read ─────────────────────────────────────────────────────────
    mcp.registerTool('session_read', {
        description: 'Read the latest messages of a session as a compact role-tagged transcript (user / assistant / tool summaries; large payloads truncated). Sessions spawned by this machine are read directly; a session spawned by another machine of this account is read through that machine\'s daemon (it must be online).',
        title: 'Read Session Transcript',
        inputSchema: {
            sessionId: z.string().describe('The Happy session id to read'),
            limit: z.number().int().min(1).max(SESSION_READ_MAX_LIMIT).optional().describe(`How many recent messages to fetch (default 20, max ${SESSION_READ_MAX_LIMIT})`),
            machineId: z.string().optional().describe('Machine id the session runs on, when known (skips the lookup across the account\'s machines)'),
        },
    }, async (args) => {
        if (!isValidSessionId(args.sessionId)) return fail('Invalid sessionId')
        try {
            const local = readPersistedSessions()[args.sessionId]
            if (local && !args.machineId) {
                const result = await readSessionTranscript(args.sessionId, args.limit ?? 20)
                const body = result.transcript.length > 0
                    ? result.transcript
                    : '(no readable conversation content in this range)'
                return ok(`${describeSummary(result.summary)}\n--- last ${result.messageCount} message(s) ---\n${body}`)
            }
            // B-506: not ours — the owning machine's daemon reads it for us.
            const result = await readRemoteTranscript(args.sessionId, { limit: args.limit ?? 20, ...(args.machineId ? { machineId: args.machineId } : {}) })
            const body = result.transcript.length > 0
                ? result.transcript
                : '(no readable conversation content in this range)'
            return ok(`${describeSummary(result.summary)} machine=${result.host} (${result.machineId})\n--- last ${result.messageCount} message(s)${result.truncated ? ', truncated to fit' : ''} ---\n${body}`)
        } catch (error) {
            return fail(`Failed to read session: ${error instanceof Error ? error.message : String(error)}`)
        }
    })

    // ── session_send ─────────────────────────────────────────────────────────
    mcp.registerTool('session_send', {
        description: 'Send a user message into an existing session. Only delivers when a live wrapper will read it: an archived / offline session is refused (the server would store the message unread) unless resume:true brings it back on its machine first. A session spawned by another machine of this account is delivered through that machine\'s daemon (it must be online). Returns immediately after delivery — it does NOT wait for the session to respond; use session_read later to check progress.',
        title: 'Send Message to Session',
        inputSchema: {
            sessionId: z.string().describe('The Happy session id to message'),
            text: z.string().describe('The message text to send'),
            resume: z.boolean().optional().describe('If the session is archived or offline, resume it on its machine (like the web Restore button) and wait until it is live before sending'),
            machineId: z.string().optional().describe('Machine id the session runs on, when known (skips the lookup across the account\'s machines)'),
        },
    }, async (args) => {
        if (!isValidSessionId(args.sessionId)) return fail('Invalid sessionId')
        if (typeof args.text !== 'string' || args.text.trim().length === 0) return fail('text must be non-empty')
        try {
            if (!readPersistedSessions()[args.sessionId] || args.machineId) {
                // B-506: the owning machine's daemon classifies, (resumes,) sends and re-checks.
                const remote = await sendRemoteMessage(args.sessionId, args.text, { resume: args.resume === true, sentFrom: 'assistant', ...(args.machineId ? { machineId: args.machineId } : {}) })
                if (!remote.delivered) {
                    const detail = remote.error ?? `session is ${remote.status}`
                    return fail(remote.stored ? `Not delivered (via ${remote.machine.host}): ${detail}` : `Session ${args.sessionId} on ${remote.machine.host} is ${remote.status}: ${detail}`)
                }
                return ok(`Message delivered${remote.resumed ? ` (session resumed on ${remote.machine.host})` : ''} to ${args.sessionId} on machine ${remote.machine.host} (${remote.machine.id}) ${sessionWebUrl(args.sessionId)}`)
            }
            const persisted = await waitForSessionKey(args.sessionId, 0)
            // B-501: shared with `very-happy send` — classify, (resume,) send, re-check.
            const result = await deliverToSession(args.sessionId, persisted, args.text, MCP_CLIENT_TAG, {
                resume: args.resume === true,
                resumeHint: 'Pass resume:true to bring it back on this machine, or spawn a new session.',
            })
            if (!result.delivered) {
                const detail = result.error ?? `session is ${result.status}`
                return fail(result.stored
                    ? `Not delivered: ${detail}`
                    : `Session ${args.sessionId} is ${result.status}: ${detail}`)
            }
            return ok(`Message delivered${result.resumed ? ' (session resumed on this machine)' : ''} to ${describeSession(args.sessionId, persisted, { live: true })}`)
        } catch (error) {
            if (error instanceof RemoteSessionOpsError) return fail(`Failed to send (${error.code}): ${error.message}`)
            return fail(`Failed to send: ${error instanceof Error ? error.message : String(error)}`)
        }
    })

    // ── session_spawn ────────────────────────────────────────────────────────
    mcp.registerTool('session_spawn', {
        description: 'Spawn a NEW session in a directory via the local daemon, optionally sending its first prompt. Give it a short title (what it is for) and, when the work belongs to a Very Happy project, its projectId — it then starts with that project\'s instructions and decisions. Returns the session id and web URL immediately after dispatch — it does NOT wait for the task to run or finish.',
        title: 'Spawn Session',
        inputSchema: {
            directory: z.string().describe('Absolute working directory for the new session (a leading ~ is expanded)'),
            prompt: z.string().optional().describe('Optional first message to send once the session is up'),
            title: z.string().max(1000).optional().describe('The new session\'s title, one line (≤200 chars). Without it the title is generated from the first prompt.'),
            agent: z.enum(SESSION_SPAWN_AGENTS).optional().describe(`Backend to run: ${SESSION_SPAWN_AGENTS.join(' | ')} (default claude)`),
            projectId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/).optional().describe('Very Happy project to put the session in before its first prompt (from project_list)'),
        },
    }, async (args) => {
        // C4: expand "~" and refuse non-absolute paths BEFORE the daemon sees
        // them — the daemon mkdir -p's whatever it gets.
        const normalized = normalizeSpawnDirectory(typeof args.directory === 'string' ? args.directory : '', os.homedir())
        if (!normalized.ok) return fail(normalized.error)
        const directory = normalized.directory
        if (args.title !== undefined && sanitizeImportTitle(args.title) === null) return fail('title must contain visible text')
        try {
            const agentProfileId = args.projectId ? await projectAccount(args.projectId, args.agent) : undefined
            // B-069: tag the spawn origin so the daemon can proactively report
            // this session's completion back into the assistant session.
            const result = await spawnDaemonSession(directory, undefined, {
                spawnedBy: 'assistant',
                ...(args.agent ? { agent: args.agent } : {}),
                ...(args.title !== undefined ? { title: args.title } : {}),
                ...(agentProfileId !== undefined ? { agentProfileId } : {}),
            })
            if (result?.error || !result?.sessionId) {
                return fail(`Failed to spawn session: ${result?.error ?? 'daemon returned no session id'}`)
            }
            const sessionId = result.sessionId as string
            const url = sessionWebUrl(sessionId)
            // B-649: attribution before the first prompt, so its first turn carries the project prefix.
            // Explicit only: the main agent is not in the project it dispatches into (no lineage).
            const project = args.projectId
                ? await joinProject(sharedProjectsClient(), sessionId, chooseProject({ project: args.projectId }))
                : null
            const projectNote = project === null ? '' : project.joined ? ` project=${project.projectId}` : ` (NOT added to project ${args.projectId}: ${project.reason})`
            const titleNote = args.title !== undefined ? ` title="${sanitizeImportTitle(args.title)}"` : ''
            if (args.prompt && args.prompt.trim().length > 0) {
                try {
                    const persisted = await waitForSessionKey(sessionId, 15_000)
                    await sendUserMessage(sessionId, persisted, args.prompt, MCP_CLIENT_TAG)
                    return ok(`Spawned ${sessionId}${titleNote}${projectNote}; first prompt sent, working in the background (session_read later). ${url}`)
                } catch (error) {
                    return ok(`Spawned ${sessionId}${titleNote}${projectNote}, but sending the first prompt failed (${error instanceof Error ? error.message : String(error)}); retry with session_send. ${url}`)
                }
            }
            return ok(`Spawned idle session ${sessionId}${titleNote}${projectNote} in ${directory}. ${url}`)
        } catch (error) {
            return fail(`Failed to spawn session: ${error instanceof Error ? error.message : String(error)}`)
        }
    })

    // ── session_kill ─────────────────────────────────────────────────────────
    mcp.registerTool('session_kill', {
        description: 'Stop a running session process on this machine (SIGTERM via the local daemon). Destructive — confirm with the user (repeat the session title/cwd) before calling.',
        title: 'Kill Session',
        inputSchema: {
            sessionId: z.string().describe('The Happy session id to stop'),
        },
    }, async (args) => {
        if (!isValidSessionId(args.sessionId)) return fail('Invalid sessionId')
        try {
            const persisted = readPersistedSessions()[args.sessionId]
            const success = await stopSession(args.sessionId)
            if (!success) return fail(`Session ${args.sessionId} was not found among the daemon's running sessions.`)
            return ok(`Stopped ${describeSession(args.sessionId, persisted)}`)
        } catch (error) {
            return fail(`Failed to stop session: ${error instanceof Error ? error.message : String(error)}`)
        }
    })

    // ── session_archive ──────────────────────────────────────────────────────
    mcp.registerTool('session_archive', {
        description: 'Mark a session inactive on the server (it disappears from the active list but stays resumable). Confirm with the user before calling.',
        title: 'Archive Session',
        inputSchema: {
            sessionId: z.string().describe('The Happy session id to archive'),
        },
    }, async (args) => {
        if (!isValidSessionId(args.sessionId)) return fail('Invalid sessionId')
        try {
            await archiveSession(args.sessionId, { source: 'main-agent' })
            const persisted = readPersistedSessions()[args.sessionId]
            return ok(`Archived ${describeSession(args.sessionId, persisted)}`)
        } catch (error) {
            return fail(`Failed to archive session: ${error instanceof Error ? error.message : String(error)}`)
        }
    })
}

/** terminals_* / memory_update / journal_append — Claude assistant home only. */
function registerAssistantMachineTools(host: AssistantToolRegistrar): void {
    const mcp = withToolOutputCaps(host)
    // ── terminals_list ───────────────────────────────────────────────────────
    mcp.registerTool('terminals_list', {
        description: 'List the web terminals (tmux sessions) on this machine with their id, title and working directory.',
        title: 'List Terminals',
        inputSchema: {},
    }, async () => {
        const r = listVhTerminals()
        if (!r.ok) return fail(`Failed to list terminals: ${r.error}`)
        if (r.terminals.length === 0) return ok('No web terminals are open on this machine.')
        const lines = r.terminals.map((t) => {
            const parts = [t.id]
            if (t.title) parts.push(`title="${t.title}"`)
            if (t.cwd) parts.push(`cwd=${t.cwd}`)
            return parts.join(' ')
        })
        return ok(`${r.terminals.length} terminal(s):\n${lines.join('\n')}`)
    })

    // ── terminal_read ────────────────────────────────────────────────────────
    mcp.registerTool('terminal_read', {
        description: 'Read the last N lines of a web terminal\'s screen/history (tmux capture-pane).',
        title: 'Read Terminal',
        inputSchema: {
            terminalId: z.string().describe('The terminal id (from terminals_list)'),
            lines: z.number().optional().describe('How many history lines to read (default 80, max 2000)'),
        },
    }, async (args) => {
        if (!isValidTerminalId(args.terminalId)) return fail('Invalid terminalId')
        const r = readVhTerminal(args.terminalId, args.lines ?? 80)
        if (!r.ok) return fail(`Failed to read terminal ${args.terminalId}: ${r.error}`)
        return ok(`terminal ${args.terminalId} — last output:\n${r.text}`)
    })

    // ── terminal_send ────────────────────────────────────────────────────────
    mcp.registerTool('terminal_send', {
        description: 'Type text into a web terminal via tmux bracketed paste. By default the text is ONLY pasted (nothing executes); set submit=true to also press Enter — that actually runs it, so confirm with the user first.',
        title: 'Send to Terminal',
        inputSchema: {
            terminalId: z.string().describe('The terminal id (from terminals_list)'),
            text: z.string().describe('The text to paste into the terminal'),
            submit: z.boolean().optional().describe('Also press Enter after pasting (default false)'),
        },
    }, async (args) => {
        if (!isValidTerminalId(args.terminalId)) return fail('Invalid terminalId')
        if (typeof args.text !== 'string' || args.text.length === 0) return fail('text must be non-empty')
        const submit = args.submit === true
        const r = sendToVhTerminal(args.terminalId, args.text, submit)
        if (!r.ok) return fail(`Failed to send to terminal ${args.terminalId}: ${r.error}`)
        return ok(submit
            ? `Pasted and submitted (Enter sent) in terminal ${args.terminalId}.`
            : `Pasted into terminal ${args.terminalId} WITHOUT pressing Enter — the user (or a follow-up terminal_send with submit=true) decides whether it runs.`)
    })

    // ── memory_update ────────────────────────────────────────────────────────
    mcp.registerTool('memory_update', {
        description: `Update one "## <section>" block of your personal memory file (memory/personal.md): replaces the section body if the heading exists, otherwise appends a new section. Keep the whole file under ~${PERSONAL_MEMORY_SOFT_LIMIT_CHARS} characters; most conversations need NO memory write.`,
        title: 'Update Personal Memory',
        inputSchema: {
            section: z.string().describe('The level-2 heading title (without "## ") to replace or create'),
            content: z.string().describe('The new body for that section (replaces the old body entirely)'),
        },
    }, async (args) => {
        if (typeof args.section !== 'string' || args.section.trim().length === 0) return fail('section must be non-empty')
        try {
            await bootstrapAssistantHome()
            const path = assistantPersonalMemoryPath()
            const doc = await readFile(path, 'utf8')
            const { doc: updated, replaced } = applyMemorySectionUpdate(doc, args.section, args.content)
            await writeFile(path, updated, 'utf8')
            logger.debug(`[assistant] memory_update section="${args.section}" replaced=${replaced} size=${updated.length}`)
            const sizeNote = updated.length > PERSONAL_MEMORY_SOFT_LIMIT_CHARS
                ? ` WARNING: the file is now ${updated.length} chars (soft limit ~${PERSONAL_MEMORY_SOFT_LIMIT_CHARS}) — condense existing entries instead of adding more.`
                : ` File is now ${updated.length} chars.`
            return ok(`${replaced ? 'Replaced' : 'Appended'} section "${args.section.trim()}" in ${path}.${sizeNote}`)
        } catch (error) {
            return fail(`Failed to update memory: ${error instanceof Error ? error.message : String(error)}`)
        }
    })

    // ── journal_append ───────────────────────────────────────────────────────
    // The dispatcher denylist (B-063) removes Write/Edit, so this is the
    // sanctioned way to persist work notes: append-only, today's file.
    mcp.registerTool('journal_append', {
        description: 'Append a timestamped note to today\'s work journal (memory/journal/YYYY-MM-DD.md). Use before compaction to preserve important progress; append-only.',
        title: 'Append Work Journal',
        inputSchema: {
            content: z.string().describe('The note to append (plain text/markdown)'),
        },
    }, async (args) => {
        if (typeof args.content !== 'string' || args.content.trim().length === 0) return fail('content must be non-empty')
        try {
            const { home } = await bootstrapAssistantHome()
            const path = journalPathForDate(home, new Date())
            const stamp = new Date().toTimeString().slice(0, 5)
            await appendFile(path, `\n- [${stamp}] ${args.content.trim()}\n`, 'utf8')
            logger.debug(`[assistant] journal_append -> ${path}`)
            return ok(`Appended to ${path}.`)
        } catch (error) {
            return fail(`Failed to append journal: ${error instanceof Error ? error.message : String(error)}`)
        }
    })
}
