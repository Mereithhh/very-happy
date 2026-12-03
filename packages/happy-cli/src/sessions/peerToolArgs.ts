import { z } from 'zod'
import { isValidSessionId } from '@/assistant/ids'
import { readAliasedArg } from '@/utils/mcpToolArgs'

const EXAMPLE = 'session_message {"to":"<session id>","body":"hello"}'
const TO_ALIASES = ['sessionId', 'session_id'] as const
const BODY_ALIASES = ['message', 'text'] as const
const targetError = `Pass "to" as the target session id from session_peers or a peer message header. Example: ${EXAMPLE}`
const bodyError = `Pass "body" as non-empty message text (up to 16000 characters). Example: ${EXAMPLE}`
const target = z.string({ error: targetError }).min(1, targetError).max(128, targetError).optional()
const body = z.string({ error: bodyError }).min(1, bodyError).max(16_000, bodyError).optional()

export const SESSION_MESSAGE_FIELDS = {
    to: target.describe('Target session id (required; from session_peers or a peer message header)'),
    body: body.describe('The message text (required)'),
    sessionId: target.describe('Alias of to'),
    session_id: target.describe('Alias of to'),
    message: body.describe('Alias of body'),
    text: body.describe('Alias of body'),
}

export function sessionMessageTarget(args: Record<string, unknown>): string {
    const to = readAliasedArg(args, 'to', TO_ALIASES, EXAMPLE)
    if (to === undefined) throw new Error(`Missing "to": pass the target session id (from session_peers). Example: ${EXAMPLE}`)
    if (!isValidSessionId(to)) throw new Error(targetError)
    return to
}

export function normalizeSessionMessageArgs(args: Record<string, unknown>): Record<string, unknown> & { to: string; body: string } {
    const to = sessionMessageTarget(args)
    const body = readAliasedArg(args, 'body', BODY_ALIASES, EXAMPLE)
    if (body === undefined) throw new Error(`Missing "body": pass the message text. Example: ${EXAMPLE}`)
    if (typeof body !== 'string' || !body.trim() || body.length > 16_000) throw new Error(bodyError)
    const { sessionId, session_id, message, text, ...rest } = args
    return { ...rest, to, body }
}
