import { z } from 'zod';
import type { AssistantToolRegistrar } from '@/assistant/assistantTools';
import { ContextRequestError, ContextUnsupportedError, sharedContextClient, type ContextClient } from './client';

/**
 * B-1034 Global Context & Org Room MCP tools:
 * - context_list: list accessible Personal & Org context docs
 * - context_read: read a specific context doc by scope/scopeId/slug
 * - context_write: update a Personal or Org context doc (refused inside OrgRoom turns)
 * - org_room_post: post an agent reply into the OrgRoom bound to this session
 */
export const CONTEXT_TOOL_NAMES = ['context_list', 'context_read', 'context_write', 'org_room_post'] as const;

export type ContextToolResult = { text: string; isError?: boolean };
export type ContextToolExecutor = (name: (typeof CONTEXT_TOOL_NAMES)[number], args: Record<string, unknown>) => Promise<ContextToolResult>;

const CONTEXT_TOOLS = {
    context_list: {
        title: 'List Global Context Docs',
        description: 'List your Personal global context documents and your Organizations\' shared context documents (cross-machine, cross-harness).',
        inputSchema: {
            scope: z.enum(['all', 'personal', 'org']).optional().describe('Filter by scope (default: all).'),
        },
    },
    context_read: {
        title: 'Read Global Context Doc',
        description: 'Read a Personal or Organization global context Markdown document by scope, scopeId ("me" for personal, or orgId/orgSlug for org), and slug (e.g. "index").',
        inputSchema: {
            scope: z.enum(['personal', 'org']).describe('Document scope: "personal" or "org".'),
            scopeId: z.string().min(1).describe('For personal use "me"; for org use the orgId or org slug.'),
            slug: z.string().min(1).describe('Document slug, e.g. "index" or a sub-doc slug from context_list.'),
        },
    },
    context_write: {
        title: 'Write Global Context Doc',
        description: 'Create or update a Personal or Organization global context document. Only allowed in direct owner sessions (refused in Org Room turns).',
        inputSchema: {
            scope: z.enum(['personal', 'org']).describe('Document scope: "personal" or "org".'),
            scopeId: z.string().min(1).describe('For personal use "me"; for org use the orgId or org slug (requires org admin).'),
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
            if (name === 'context_list') {
                const { docs } = await client.list();
                const filter = typeof args.scope === 'string' && args.scope !== 'all' ? args.scope : null;
                const filtered = filter ? docs.filter(d => d.scope === filter) : docs;
                if (filtered.length === 0) {
                    return { text: 'No global context documents found. Use context_write or Settings -> Global Context to add one.' };
                }
                const lines = filtered.map(d =>
                    `- [${d.scope}:${d.scopeId}] ${d.slug} — "${d.title}" (v${d.version}, ${d.sizeBytes}B)`,
                );
                return { text: `Global context documents (${filtered.length}):\n${lines.join('\n')}` };
            }

            if (name === 'context_read') {
                const scope = args.scope === 'org' ? 'org' : 'personal';
                const scopeId = String(args.scopeId ?? 'me');
                const slug = String(args.slug ?? 'index');
                const { doc } = await client.read(scope, scopeId, slug);
                return {
                    text: `# ${doc.title} (${doc.scope}:${doc.scopeId}/${doc.slug}, v${doc.version})\n\n${doc.content || '(empty)'}`,
                };
            }

            if (name === 'context_write') {
                if (isOrgRoomSession()) {
                    return {
                        text: 'context_write_refused: Global context cannot be modified from an Org Room session turn.',
                        isError: true,
                    };
                }
                const scope = args.scope === 'org' ? 'org' : 'personal';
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
                const { message } = await client.postOrgRoomMessage(sid, { roomId, body });
                return {
                    text: `Posted to Org Room (seq #${message.seq}, id=${message.id}).`,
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
