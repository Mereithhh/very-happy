import { isReservedCardKey } from './ownerApproval';
import {
    ATTENTION_LIMITS, OWNER_BOARD_POST_KINDS, OWNER_BOARD_RESOLVE_OUTCOMES,
    OwnerBoardListInputSchema, OwnerBoardPostInputSchema, OwnerBoardResolveInputSchema, OwnerBoardUpdateInputSchema,
} from '@slopus/happy-wire';
import { z } from 'zod';
import { readAliasedArg } from '@/utils/mcpToolArgs';
import type { AssistantToolRegistrar } from '@/assistant/assistantTools';
import { AttentionRequestError, AttentionUnsupportedError } from './client';
import type { LeadBoard } from './leadBoard';

/**
 * B-766 `owner_board_*` MCP tools (W0 contract `OwnerBoard*InputSchema`).
 * Registered only for a team lead on a server that serves the board
 * (`LeadBoard.toolsExposed`). Inputs are validated against the full W0 schema
 * (cross-field rules like "decision needs 2–4 options") before any request.
 */

export const OWNER_BOARD_TOOL_NAMES = ['owner_board_post', 'owner_board_update', 'owner_board_resolve', 'owner_board_list'] as const;

const POST_DESCRIPTION = 'Post to the owner\'s briefing board (汇报板 / Briefing), the one place the user checks for what needs them. '
    + 'kind: decision (they must choose; 2-4 options, mark the recommended one), todo (something only they can do offline: log in, authorize, look at a device), '
    + 'report (a milestone: accepted, merged, released, incident conclusion), answer (reply_to = the owner question item id). '
    + 'Use a stable key per topic: posting the same key again updates that item instead of adding one. anchor defaults to this turn\'s reply. '
    + 'Do not also paste open decisions into chat or member replies.';
const UPDATE_DESCRIPTION = 'Edit one of this session\'s briefing board items, or set state in_progress ("on it, the result will come to the board") / open. '
    + 'Use it to refresh a reminder instead of repeating it in chat; an owner question can be reclassified only by the board itself.';
const RESOLVE_DESCRIPTION = 'Close one of this session\'s briefing board items: done, answered, dropped or superseded (say why in note).';
const LIST_DESCRIPTION = 'List this session\'s briefing board items with the owner\'s choice and note. state: open (default) or all; since: ISO-8601 or epoch ms.';

const POST_EXAMPLE = 'owner_board_post {"kind":"report","title":"Tests passed","request_id":"report-1"}';
const RESOLVE_EXAMPLE = 'owner_board_resolve {"id":"<id from owner_board_list>","outcome":"done","request_id":"resolve-1"}';
const boardId = (hint: string) => z.string({ error: hint }).min(1, hint).max(128, hint);
const requestIdField = (example: string) => boardId(`Pass "request_id" as a unique operation id, reused only for the same call on retry. Example: ${example}`);
const postRequestId = requestIdField(POST_EXAMPLE).optional();
const postTitleHint = `Pass "title" as a non-empty heading up to ${ATTENTION_LIMITS.titleChars} characters. Example: ${POST_EXAMPLE}`;
const postFields = {
    ...OwnerBoardPostInputSchema.shape,
    kind: z.enum(OWNER_BOARD_POST_KINDS, { error: `Pass "kind" as decision, todo, report, or answer. Example: ${POST_EXAMPLE}` }),
    title: z.string({ error: postTitleHint }).trim().min(1, postTitleHint).max(ATTENTION_LIMITS.titleChars, postTitleHint),
    request_id: postRequestId.describe('Required operation id; requestId is also accepted'),
    requestId: postRequestId.describe('Alias of request_id'),
};
const resolveFields = {
    ...OwnerBoardResolveInputSchema.shape,
    id: boardId(`Pass "id" from owner_board_list. Example: ${RESOLVE_EXAMPLE}`),
    outcome: z.enum(OWNER_BOARD_RESOLVE_OUTCOMES, { error: `Pass "outcome" as done, answered, dropped, or superseded. Example: ${RESOLVE_EXAMPLE}` }),
    request_id: requestIdField(RESOLVE_EXAMPLE),
};

function normalizeBoardPostArgs(args: Record<string, unknown>) {
    const requestId = readAliasedArg(args, 'request_id', ['requestId'], POST_EXAMPLE);
    if (requestId === undefined) throw new Error(`Missing "request_id": provide a unique operation id. Example: ${POST_EXAMPLE}`);
    return { ...args, request_id: requestId };
}

type Executor = (args: unknown) => Promise<unknown>;

function errorText(error: unknown): string {
    if (error instanceof AttentionUnsupportedError) return 'The briefing board is not available on this server right now.';
    if (error instanceof AttentionRequestError) return error.message;
    return error instanceof Error ? error.message : 'Briefing board request failed';
}

export function registerOwnerBoardTools(server: AssistantToolRegistrar, board: LeadBoard): void {
    const register = (name: typeof OWNER_BOARD_TOOL_NAMES[number], description: string, schema: z.ZodObject<z.ZodRawShape>, execute: Executor) => {
        const example = name === 'owner_board_post' ? POST_EXAMPLE : name === 'owner_board_resolve' ? RESOLVE_EXAMPLE : undefined;
        const inputSchema = name === 'owner_board_post' ? postFields : name === 'owner_board_resolve' ? resolveFields : schema.shape;
        server.registerTool(name, {
            description,
            inputSchema,
            annotations: { readOnlyHint: name === 'owner_board_list', idempotentHint: true, openWorldHint: false, destructiveHint: false },
        }, async (args: Record<string, unknown>) => {
            try {
                const parsed = schema.safeParse(name === 'owner_board_post' ? normalizeBoardPostArgs(args ?? {}) : args);
                if (!parsed.success) {
                    const detail = parsed.error.issues.map(i => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ');
                    throw new Error(`Invalid input: ${detail}${example ? `. Example: ${example}` : ''}`);
                }
                return { content: [{ type: 'text' as const, text: JSON.stringify(await execute(parsed.data)) }], isError: false };
            } catch (error) {
                return { content: [{ type: 'text' as const, text: errorText(error) }], isError: true };
            }
        });
    };
    // B-920: approval cards (dispatch gate, `very-happy settings`) are posted by those gates only; an agent's own
    // board tools never post, edit or close one. The binding check (owner-only choice + card face hash) is what
    // actually protects an approval; this keeps an agent from muddling its own cards by accident.
    const reservedById = async (id: string): Promise<boolean> => {
        const { items } = await board.list({ state: 'all' } as never) as { items?: Array<{ id: string; key?: string | null }> };
        return isReservedCardKey(items?.find((item) => item.id === id)?.key);
    };
    const refuseReserved = (): never => { throw new Error('reserved_card: approval cards are managed by Very Happy itself and cannot be posted, edited or closed with owner_board_* tools'); };
    register('owner_board_post', POST_DESCRIPTION, OwnerBoardPostInputSchema, (args) => isReservedCardKey((args as { key?: unknown }).key) ? refuseReserved() : board.post(args as never));
    register('owner_board_update', UPDATE_DESCRIPTION, OwnerBoardUpdateInputSchema, async (args) => await reservedById((args as { id: string }).id) ? refuseReserved() : board.update(args as never));
    register('owner_board_resolve', RESOLVE_DESCRIPTION, OwnerBoardResolveInputSchema, async (args) => await reservedById((args as { id: string }).id) ? refuseReserved() : board.resolve(args as never));
    register('owner_board_list', LIST_DESCRIPTION, OwnerBoardListInputSchema, (args) => board.list(args as never));
}
