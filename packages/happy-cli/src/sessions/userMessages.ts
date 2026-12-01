import { isOwnerTypedMessage, type SenderAuth } from '@slopus/happy-wire'
import { userPromptText, type LogEntry } from './turnState'

export const MAX_RECENT_USERS = 50
const MAX_SCANNED_MESSAGES = 1000
const MAX_TEXT_CHARS = 2000

export interface RecentUserMessage {
    seq: number
    at: number | null
    sentFrom: string | null
    localId: string | null
    ownerTyped: boolean
    /**
     * B-1009: server-recorded credential (`user` / `machine` / `shared`), null
     * when the server did not record or send it. Unlike sentFrom/ownerTyped the
     * client cannot set it: the owner typed it iff `ownerTyped && senderAuth === 'user'`.
     * Absent only on rows relayed by an older remote daemon.
     */
    senderAuth?: SenderAuth | null
    text: string
    truncated?: true
}

export function isRecentUsersCount(value: unknown): value is number {
    return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_RECENT_USERS
}

/** Reuse the transcript's first page, then scan older pages in descending seq order. */
export async function collectRecentUserMessages(
    count: number,
    firstPage: LogEntry[],
    pageSize: number,
    readOlder: (limit: number, beforeSeq: number) => Promise<LogEntry[]>,
): Promise<RecentUserMessage[]> {
    const users: RecentUserMessage[] = []
    let page = firstPage
    let limit = pageSize
    let scanned = 0
    while (page.length > 0) {
        for (let i = page.length - 1; i >= 0; i--) {
            const entry = page[i]
            const text = userPromptText(entry.body)
            if (text === null) continue
            const source = (entry.body as { meta?: { sentFrom?: unknown } }).meta?.sentFrom
            const sentFrom = typeof source === 'string' ? source : null
            const localId = entry.localId ?? null
            const chars = text.length > MAX_TEXT_CHARS ? Array.from(text) : null
            const truncated = chars !== null && chars.length > MAX_TEXT_CHARS
            users.push({
                seq: entry.seq,
                at: entry.createdAt ?? null,
                sentFrom,
                localId,
                ownerTyped: isOwnerTypedMessage(localId, sentFrom),
                senderAuth: entry.senderAuth ?? null,
                text: truncated ? chars.slice(0, MAX_TEXT_CHARS).join('') : text,
                ...(truncated ? { truncated: true } : {}),
            })
            if (users.length === count) return users.reverse()
        }
        scanned += page.length
        const beforeSeq = page[0].seq
        if (scanned >= MAX_SCANNED_MESSAGES || page.length < limit || beforeSeq <= 1) break
        limit = Math.min(pageSize, MAX_SCANNED_MESSAGES - scanned)
        page = await readOlder(limit, beforeSeq)
    }
    return users.reverse()
}
