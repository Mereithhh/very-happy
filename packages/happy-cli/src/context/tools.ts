import { z } from 'zod';
import type { AssistantToolRegistrar } from '@/assistant/assistantTools';
import { ContextRequestError, ContextUnsupportedError, sharedContextClient, type ContextClient } from './client';

/**
 * B-1034 / B-1040 Global Context & Org Room MCP tools:
 * - context_list: list accessible Personal & Org context docs
 * - context_read: read a specific context doc by scope/scopeId/slug
 * - context_write: update a Personal or Org context doc (refused inside OrgRoom turns)
 * - org_room_post: post an agent reply into the OrgRoom bound to this session
 * - org_room_status: update live work-card status without spamming room chat
 * - org_room_handoff: structured handoff to a peer @agent in the OrgRoom
 */
export const CONTEXT_TOOL_NAMES = [
    'context_list',
    'context_read',
    'context_write',
    'org_room_post',
    'org_room_status',
    'org_room_handoff',
    'team_agents_discover',
    'agent_handoff',
] as const;

export type ContextToolResult = { text: string; isError?: boolean };
export type ContextToolExecutor = (name: (typeof CONTEXT_TOOL_NAMES)[number], args: Record<string, unknown>) => Promise<ContextToolResult>;

const CONTEXT_TOOLS = {
    context_list: {
        title: 'List Global Context Docs',
        description: 'List your Personal global context documents and your Organizations\' shared context documents (cross-machine, cross-harness).',
        inputSchema: {
            scope: z.enum(['all', 'personal', 'org', 'team']).optional().describe('Filter by scope (default: all).'),
        },
    },
    context_read: {
        title: 'Read Global Context Doc',
        description: 'Read a Personal, Organization, or Team global context Markdown document by scope, scopeId ("me" for personal, or orgId/teamId), and slug (e.g. "index").',
        inputSchema: {
            scope: z.enum(['personal', 'org', 'team']).describe('Document scope: "personal", "org", or "team".'),
            scopeId: z.string().min(1).describe('For personal use "me"; for org/team use the orgId or teamId.'),
            slug: z.string().min(1).describe('Document slug, e.g. "index" or a sub-doc slug from context_list.'),
        },
    },
    context_write: {
        title: 'Write Global Context Doc',
        description: 'Create or update a Personal, Organization, or Team context document. Only allowed in direct owner sessions (refused in delegated/Org Room turns).',
        inputSchema: {
            scope: z.enum(['personal', 'org', 'team']).describe('Document scope: "personal", "org", or "team".'),
            scopeId: z.string().min(1).describe('For personal use "me"; for org/team use orgId or teamId.'),
            slug: z.string().min(1).describe('Document slug, e.g. "index" or "coding-style".'),
            title: z.string().max(120).optional().describe('Optional human-readable document title.'),
            content: z.string().describe('Full Markdown content of the document.'),
            expectedVersion: z.number().int().min(0).optional().describe('Optional optimistic concurrency version from context_read.'),
            summary: z.string().max(240).optional().describe('Optional short edit summary recorded in revision history.'),
        },
    },
    org_room_post: {
        title: 'Post to Org Room',
        description: 'Post a reply from this bound Org Agent session into its Org Room. Mention another agent with @handle only if you need them to take a follow-up step.',
        inputSchema: {
            body: z.string().min(1).max(8000).describe('Message Markdown text to post to the Org Room.'),
            roomId: z.string().optional().describe('Optional roomId if this session is bound to a specific Org Room.'),
            replyToMessageId: z.string().optional().describe('Optional messageId to reply in-thread inside the Org Room.'),
        },
    },
    org_room_status: {
        title: 'Update Org Room Work Status',
        description: 'Update this agent\'s live work-card progress in the Org Room (e.g. "Reading logs", "Running tests") without posting a chat message.',
        inputSchema: {
            statusText: z.string().min(1).max(240).describe('Concise live status text shown on the room work card.'),
            phase: z.enum(['thinking', 'tool', 'awaiting_input', 'writing']).optional().describe('Optional work phase (default: thinking).'),
            roomId: z.string().optional().describe('Optional roomId if bound to a specific Org Room.'),
        },
    },
    org_room_handoff: {
        title: 'Hand Off Task to Peer Org Agent',
        description: 'Hand off a concrete follow-up task to another @agent in the Org Room with structured context and expected output.',
        inputSchema: {
            toHandle: z.string().min(1).max(64).describe('Target peer agent handle (with or without leading @).'),
            task: z.string().min(1).max(2000).describe('Clear, actionable task for the peer agent to take over.'),
            context: z.string().max(4000).optional().describe('Key findings, file paths, or state already verified.'),
            expectedOutput: z.string().max(1000).optional().describe('What done looks like / expected deliverable.'),
            mode: z.enum(['handoff', 'supervised']).optional().describe('"handoff" transfers ownership; "supervised" asks the peer to report back.'),
            replyToMessageId: z.string().optional().describe('Optional thread parent messageId to keep the handoff in-thread.'),
            roomId: z.string().optional().describe('Optional roomId if bound to a specific Org Room.'),
        },
    },
    team_agents_discover: {
        title: 'Discover Org & Team Agents',
        description: 'List discoverable @agents across your Organizations and Teams (with online status, capabilities, permission tier, and whether owner approval is required).',
        inputSchema: {
            orgId: z.string().optional().describe('Optional organization ID filter.'),
            teamId: z.string().optional().describe('Optional team ID filter.'),
            query: z.string().max(120).optional().describe('Optional keyword filter across handle, name, description, capabilities.'),
            capability: z.string().max(64).optional().describe('Optional capability tag filter (e.g. "k8s", "frontend").'),
        },
    },
    agent_handoff: {
        title: 'Direct Cross-Session Agent Handoff',
        description: 'Directly hand off a structured task from ANY session to a colleague\'s @agent in your Organization/Team without manually opening a room. Respects owner approval gates and privilege attenuation.',
        inputSchema: {
            orgId: z.string().min(1).describe('Organization ID (from team_agents_discover).'),
            toHandle: z.string().min(1).max(64).describe('Target peer @agent handle.'),
            teamId: z.string().optional().describe('Optional Team ID context for the handoff.'),
            mode: z.enum(['ask', 'delegate', 'room']).optional().describe('"ask" for lightweight Q&A/investigation, "delegate" for implementation, "room" to collaborate in a room.'),
            intent: z.string().min(1).max(2000).describe('Clear goal and acceptance criteria for the peer agent.'),
            verifiedFacts: z.string().max(4000).optional().describe('Already verified facts/logs (avoid dumping noisy transcripts).'),
            expectedOutput: z.string().max(1000).optional().describe('Exact deliverable expected back.'),
            boundaries: z.string().max(1000).optional().describe('Explicit out-of-scope boundaries / what NOT to modify.'),
        },
    },
} as const;

export function createContextToolExecutor(
    sessionId: () => string | null | undefined,
    client: ContextClient = sharedContextClient(),
    isOrgRoomSession: () => boolean = () => Boolean(process.env.VH_ORG_ROOM_ID),
): ContextToolExecutor {
    return async (name, args) => {
        try {
            // B-1041: Code-layer delegated tool allowlist enforcement (cannot be bypassed by prompt injection)
            const rawAllowlist = process.env.VH_ORG_ALLOWED_TOOLS?.trim();
            if (rawAllowlist && process.env.VH_ORG_DELEGATED === '1') {
                const allowed = new Set(rawAllowlist.split(',').map((s) => s.trim()).filter(Boolean));
                if (allowed.size > 0 && !allowed.has(name) && !allowed.has(`mcp__happy__${name}`)) {
                    return { text: `tool_not_allowed_in_delegated_mode: "${name}" is blocked by this agent's allowedTools policy.`, isError: true };
                }
            }
            const inScope = (scope: string, id: string) => process.env.VH_ORG_DELEGATED !== '1'
                || scope === 'org' && id === process.env.VH_ORG_ID
                || scope === 'team' && id === process.env.VH_ORG_TEAM_ID;
            if (name === 'context_list') {
                const { docs } = await client.list();
                const filter = typeof args.scope === 'string' && args.scope !== 'all' ? args.scope : null;
                const filtered = docs.filter(d => (!filter || d.scope === filter) && inScope(d.scope, d.scopeId));
                if (filtered.length === 0) {
                    return { text: 'No global context documents found. Use context_write or Settings -> Global Context to add one.' };
                }
                const lines = filtered.map(d =>
                    `- [${d.scope}:${d.scopeId}] ${d.slug} — "${d.title}" (v${d.version}, ${d.sizeBytes}B)`,
                );
                return { text: `Global context documents (${filtered.length}):\n${lines.join('\n')}` };
            }

            if (name === 'context_read') {
                const scope = args.scope === 'org' ? 'org' : args.scope === 'team' ? 'team' : 'personal';
                if (scope === 'personal' && process.env.VH_ORG_DELEGATED === '1') {
                    return {
                        text: 'context_read_refused: Personal global context cannot be read during delegated colleague/external turns.',
                        isError: true,
                    };
                }
                const scopeId = String(args.scopeId ?? 'me');
                const slug = String(args.slug ?? 'index');
                if (!inScope(scope, scopeId)) return { text: 'context_read_refused: outside delegated scope', isError: true };
                const { doc } = await client.read(scope, scopeId, slug);
                return {
                    text: `# ${doc.title} (${doc.scope}:${doc.scopeId}/${doc.slug}, v${doc.version})\n\n${doc.content || '(empty)'}`,
                };
            }

            if (name === 'context_write') {
                if (isOrgRoomSession() || process.env.VH_ORG_DELEGATED === '1') {
                    return {
                        text: 'context_write_refused: Global context cannot be modified from an Org Room or delegated turn.',
                        isError: true,
                    };
                }
                const scope = args.scope === 'org' ? 'org' : args.scope === 'team' ? 'team' : 'personal';
                const scopeId = String(args.scopeId ?? 'me');
                const slug = String(args.slug ?? 'index');
                const content = String(args.content ?? '');
                const title = typeof args.title === 'string' ? args.title : undefined;
                const expectedVersion = typeof args.expectedVersion === 'number' ? args.expectedVersion : undefined;
                const summary = typeof args.summary === 'string' ? args.summary : undefined;
                const { doc } = await client.write(scope, scopeId, slug, { title, content, expectedVersion, summary });
                return {
                    text: `Saved ${doc.scope}:${doc.scopeId}/${doc.slug} ("${doc.title}") -> v${doc.version} (${Buffer.byteLength(doc.content, 'utf8')}B).`,
                };
            }

            if (name === 'org_room_post') {
                const sid = sessionId();
                if (!sid) {
                    return { text: 'org_room_post_unavailable: This session has no active server session ID.', isError: true };
                }
                const body = String(args.body ?? '').trim();
                if (!body) {
                    return { text: 'Message body cannot be empty.', isError: true };
                }
                const roomId = typeof args.roomId === 'string' && args.roomId ? args.roomId : process.env.VH_ORG_ROOM_ID || undefined;
                const replyToMessageId = typeof args.replyToMessageId === 'string' && args.replyToMessageId ? args.replyToMessageId : undefined;
                const { message } = await client.postOrgRoomMessage(sid, { roomId, body, ...(replyToMessageId ? { replyToMessageId } : {}) });
                return {
                    text: `Posted to Org Room (seq #${message.seq}, id=${message.id}).`,
                };
            }

            if (name === 'org_room_status') {
                const sid = sessionId();
                if (!sid) {
                    return { text: 'org_room_status_unavailable: This session has no active server session ID.', isError: true };
                }
                const statusText = String(args.statusText ?? '').trim();
                if (!statusText) {
                    return { text: 'statusText cannot be empty.', isError: true };
                }
                const roomId = typeof args.roomId === 'string' && args.roomId ? args.roomId : process.env.VH_ORG_ROOM_ID || undefined;
                const phase = typeof args.phase === 'string' ? args.phase as 'thinking' | 'tool' | 'awaiting_input' | 'writing' : undefined;
                await client.postOrgRoomStatus(sid, { roomId, statusText, ...(phase ? { phase } : {}) });
                return { text: `Updated room work status: ${statusText}` };
            }

            if (name === 'org_room_handoff') {
                const sid = sessionId();
                if (!sid) {
                    return { text: 'org_room_handoff_unavailable: This session has no active server session ID.', isError: true };
                }
                const rawHandle = String(args.toHandle ?? '').trim().replace(/^@+/, '').toLowerCase();
                const task = String(args.task ?? '').trim();
                if (!rawHandle || !task) {
                    return { text: 'toHandle and task are required for org_room_handoff.', isError: true };
                }
                const modeLabel = args.mode === 'supervised' ? 'Supervised delegation' : 'Task handoff';
                const parts: string[] = [`@${rawHandle} **${modeLabel}**: ${task}`];
                if (typeof args.context === 'string' && args.context.trim()) {
                    parts.push(`**Context**: ${args.context.trim()}`);
                }
                if (typeof args.expectedOutput === 'string' && args.expectedOutput.trim()) {
                    parts.push(`**Expected output**: ${args.expectedOutput.trim()}`);
                }
                const roomId = typeof args.roomId === 'string' && args.roomId ? args.roomId : process.env.VH_ORG_ROOM_ID || undefined;
                const replyToMessageId = typeof args.replyToMessageId === 'string' && args.replyToMessageId ? args.replyToMessageId : undefined;
                const { message } = await client.postOrgRoomMessage(sid, {
                    roomId,
                    body: parts.join('\n\n'),
                    ...(replyToMessageId ? { replyToMessageId } : {}),
                });
                return { text: `Handed off to @${rawHandle} in Org Room (seq #${message.seq}, id=${message.id}).` };
            }

            const delegated = process.env.VH_ORG_DELEGATED === '1';
            const orgScope = process.env.VH_ORG_ID;
            const teamScope = process.env.VH_ORG_TEAM_ID;
            if (delegated && (name === 'team_agents_discover' || name === 'agent_handoff')) {
                if (!orgScope || (args.orgId && args.orgId !== orgScope) || (args.teamId && args.teamId !== teamScope)) {
                    return { text: 'Outside delegated organization or team', isError: true };
                }
            }
            if (name === 'team_agents_discover') {
                const { agents } = await client.discoverAgents({
                    orgId: delegated ? orgScope : typeof args.orgId === 'string' ? args.orgId : undefined,
                    teamId: delegated ? teamScope : typeof args.teamId === 'string' ? args.teamId : undefined,
                    q: typeof args.query === 'string' ? args.query : undefined,
                    capability: typeof args.capability === 'string' ? args.capability : undefined,
                });
                if (agents.length === 0) {
                    return { text: 'No discoverable Org/Team agents matched your filter.' };
                }
                const lines = agents.map((a) => {
                    const status = a.paused ? 'paused' : a.online ? 'online' : 'offline';
                    const teams = a.teamNames.length > 0 ? ` teams=[${a.teamNames.join(', ')}]` : '';
                    const caps = a.capabilities.length > 0 ? ` caps=[${a.capabilities.join(', ')}]` : '';
                    const approval = a.requiresApprovalForMe ? ' (owner approval required)' : ' (direct)';
                    return `- @${a.handle} (${a.displayName}, orgId=${a.orgId}, ${a.harness}, ${status}, tier=${a.permissionTier}${approval})${teams}${caps}${a.description ? ` — ${a.description}` : ''}`;
                });
                return { text: `Discoverable Org/Team agents (${agents.length}):\n${lines.join('\n')}` };
            }

            if (name === 'agent_handoff') {
                const orgId = String(args.orgId ?? '').trim();
                const toHandle = String(args.toHandle ?? '').trim().replace(/^@+/, '').toLowerCase();
                const intent = String(args.intent ?? '').trim();
                if (!orgId || !toHandle || !intent) {
                    return { text: 'orgId, toHandle, and intent are required for agent_handoff.', isError: true };
                }
                const originActorId = process.env.VH_ORG_ORIGIN_ACTOR || undefined;
                const { handoff } = await client.createAgentHandoff(orgId, {
                    toHandle,
                    teamId: delegated ? teamScope : typeof args.teamId === 'string' && args.teamId ? args.teamId : undefined,
                    fromSessionId: sessionId() ?? undefined,
                    originActorId,
                    mode: !delegated && (args.mode === 'delegate' || args.mode === 'room') ? args.mode : 'ask',
                    intent,
                    verifiedFacts: typeof args.verifiedFacts === 'string' ? args.verifiedFacts : undefined,
                    expectedOutput: typeof args.expectedOutput === 'string' ? args.expectedOutput : undefined,
                    boundaries: typeof args.boundaries === 'string' ? args.boundaries : undefined,
                });
                return {
                    text: `Handoff ${handoff.id} to @${handoff.toAgentHandle} created (status=${handoff.status}, effectiveTier=${handoff.effectiveTier}).${handoff.status === 'pending_approval' ? ' Waiting for the agent owner to approve.' : ' Queued for the target agent.'}`,
                };
            }

            return { text: `Unknown context tool: ${String(name)}`, isError: true };
        } catch (error) {
            if (error instanceof ContextUnsupportedError) {
                return { text: 'Global context / Org rooms are not enabled on this Very Happy server yet.', isError: true };
            }
            if (error instanceof ContextRequestError) {
                return { text: `${error.code ?? `http_${error.status}`}: ${error.message}`, isError: true };
            }
            return { text: error instanceof Error ? error.message : String(error), isError: true };
        }
    };
}

export function registerContextTools(
    server: AssistantToolRegistrar,
    executor: ContextToolExecutor,
    skip: readonly string[] = [],
) {
    for (const name of CONTEXT_TOOL_NAMES) {
        if (skip.includes(name)) continue;
        const spec = CONTEXT_TOOLS[name];
        server.registerTool(name, {
            title: spec.title,
            description: spec.description,
            inputSchema: spec.inputSchema,
        }, async (args: Record<string, unknown>) => {
            const result = await executor(name, args ?? {});
            return {
                content: [{ type: 'text' as const, text: result.text }],
                isError: Boolean(result.isError),
            };
        });
    }
}
