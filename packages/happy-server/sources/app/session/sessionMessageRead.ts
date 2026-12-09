/**
 * B-1032: transparent unified read layer across hot `SessionMessage` rows and
 * cold `SessionMessageChunk` rows.
 *
 * Invariant: for any session with `compactedUpToSeq = C`:
 *   - seq <= C live in `SessionMessageChunk`
 *   - seq >  C live in `SessionMessage`
 *
 * Hot reads that do not overlap `seq <= C` never touch `SessionMessageChunk`.
 */
import type { SyncMessage } from '@slopus/happy-wire';
import { db } from '@/storage/db';
import { log } from '@/utils/log';
import { decryptWithDataKey } from './sessionCrypto';
import { openSessionDataKey } from './sessionShares';
import { decodeMessageChunk, sealChunkRecord, type ChunkMessageRecord } from './messageChunkCodec';

const CHUNK_FETCH_BATCH = 6;

export type SelectedSessionMessage = {
    id: string;
    seq: number;
    content: unknown;
    localId: string | null;
    senderAuth: string | null;
    createdAt: Date;
    updatedAt: Date;
};

export type DecodedSessionMessage = {
    id: string;
    seq: number;
    createdAt: Date;
    /** Approximate or actual wire base64 length (used by oversize guards in shareLinks / sessionTurns). */
    cipherLength: number;
    body: unknown | null;
};

type SessionChunkMeta = {
    id: string;
    accountId: string;
    dataEncryptionKey: Uint8Array | Buffer | null;
    compactedUpToSeq: number;
};

const HOT_MESSAGE_SELECT = {
    id: true,
    seq: true,
    content: true,
    localId: true,
    senderAuth: true,
    createdAt: true,
    updatedAt: true,
} as const;

function hasChunkModel(client: unknown): boolean {
    return typeof (client as { sessionMessageChunk?: { findMany?: unknown } } | null)?.sessionMessageChunk?.findMany === 'function';
}

async function loadSessionChunkMeta(sessionId: string): Promise<SessionChunkMeta | null> {
    if (!hasChunkModel(db)) return null;
    const row = await db.session.findFirst({
        where: { id: sessionId },
        select: {
            id: true,
            accountId: true,
            dataEncryptionKey: true,
            compactedUpToSeq: true,
        },
    });
    if (!row) return null;
    return {
        id: row.id,
        accountId: row.accountId,
        dataEncryptionKey: row.dataEncryptionKey,
        compactedUpToSeq: Number(row.compactedUpToSeq ?? 0),
    };
}

function recordToSelectedMessage(record: ChunkMessageRecord, dek: Uint8Array): SelectedSessionMessage {
    return {
        id: record.id,
        seq: record.seq,
        content: sealChunkRecord(record, dek),
        localId: record.localId,
        senderAuth: record.senderAuth,
        createdAt: new Date(record.createdAt),
        updatedAt: new Date(record.updatedAt),
    };
}

function recordToSyncMessage(record: ChunkMessageRecord, dek: Uint8Array): SyncMessage {
    return {
        id: record.id,
        seq: record.seq,
        content: sealChunkRecord(record, dek),
        localId: record.localId,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
    };
}

function approxWireCipherLength(record: ChunkMessageRecord): number {
    if (record.rawContent) {
        const c = (record.rawContent as { t?: unknown; c?: unknown } | null)?.c;
        return typeof c === 'string' ? c.length : 0;
    }
    const jsonBytes = Buffer.byteLength(JSON.stringify(record.body ?? null), 'utf8');
    return Math.ceil((jsonBytes + 29) / 3) * 4;
}

/**
 * Read up to `need` compacted records in ascending `seq` order matching
 * `seq > afterSeq` (and optional `seq <= maxSeq`).
 */
async function readChunkRecordsForward(
    sessionId: string,
    dek: Uint8Array,
    afterSeq: number,
    need: number,
    maxSeq?: number,
): Promise<ChunkMessageRecord[]> {
    if (need <= 0) return [];
    const collected: ChunkMessageRecord[] = [];
    let nextSeqFromGt = -1;

    while (collected.length < need) {
        const chunks = await db.sessionMessageChunk.findMany({
            where: {
                sessionId,
                seqTo: { gt: afterSeq },
                ...(nextSeqFromGt >= 0
                    ? { seqFrom: maxSeq !== undefined ? { gt: nextSeqFromGt, lte: maxSeq } : { gt: nextSeqFromGt } }
                    : maxSeq !== undefined
                        ? { seqFrom: { lte: maxSeq } }
                        : {}),
            },
            orderBy: { seqFrom: 'asc' },
            take: CHUNK_FETCH_BATCH,
            select: { id: true, seqFrom: true, seqTo: true, payload: true },
        });
        if (chunks.length === 0) break;

        for (const chunk of chunks) {
            nextSeqFromGt = chunk.seqFrom;
            const records = decodeMessageChunk(chunk.payload, dek);
            if (!records) {
                log({ module: 'message-chunks', level: 'error', sessionId, chunkId: chunk.id }, 'Failed to decode SessionMessageChunk');
                continue;
            }
            for (const rec of records) {
                if (rec.seq <= afterSeq) continue;
                if (maxSeq !== undefined && rec.seq > maxSeq) break;
                collected.push(rec);
                if (collected.length >= need) return collected;
            }
            if (maxSeq !== undefined && chunk.seqTo >= maxSeq) {
                return collected;
            }
        }
        if (chunks.length < CHUNK_FETCH_BATCH) break;
    }
    return collected;
}

/**
 * Read up to `need` compacted records in descending `seq` order matching
 * `seq < beforeSeq` (when provided).
 */
async function readChunkRecordsBackward(
    sessionId: string,
    dek: Uint8Array,
    need: number,
    beforeSeq?: number,
): Promise<ChunkMessageRecord[]> {
    if (need <= 0) return [];
    const collected: ChunkMessageRecord[] = [];
    let nextSeqToLt: number | undefined;

    while (collected.length < need) {
        const chunks = await db.sessionMessageChunk.findMany({
            where: {
                sessionId,
                ...(beforeSeq !== undefined ? { seqFrom: { lt: beforeSeq } } : {}),
                ...(nextSeqToLt !== undefined ? { seqTo: { lt: nextSeqToLt } } : {}),
            },
            orderBy: { seqTo: 'desc' },
            take: CHUNK_FETCH_BATCH,
            select: { id: true, seqFrom: true, seqTo: true, payload: true },
        });
        if (chunks.length === 0) break;

        for (const chunk of chunks) {
            nextSeqToLt = chunk.seqTo;
            const records = decodeMessageChunk(chunk.payload, dek);
            if (!records) {
                log({ module: 'message-chunks', level: 'error', sessionId, chunkId: chunk.id }, 'Failed to decode SessionMessageChunk');
                continue;
            }
            for (let i = records.length - 1; i >= 0; i -= 1) {
                const rec = records[i];
                if (beforeSeq !== undefined && rec.seq >= beforeSeq) continue;
                collected.push(rec);
                if (collected.length >= need) return collected;
            }
        }
        if (chunks.length < CHUNK_FETCH_BATCH) break;
    }
    return collected;
}

export type ReadSessionMessagesPageOptions = {
    sessionId: string;
    afterSeq?: number;
    beforeSeq?: number;
    /** When true with neither afterSeq nor beforeSeq, read newest `limit` rows descending (v1 route). */
    latest?: boolean;
    limit: number;
};

/**
 * Unified paginated read for `/v3/sessions/:id/messages` and `/v1/sessions/:id/messages`.
 * Returns rows in ascending `seq` order for forward reads and descending `seq` order
 * for backward (`beforeSeq`) or `latest` reads.
 */
export async function readSessionMessagesPage(
    options: ReadSessionMessagesPageOptions,
): Promise<{ messages: SelectedSessionMessage[]; hasMore: boolean }> {
    const { sessionId, afterSeq, beforeSeq, latest, limit } = options;
    const isBackward = beforeSeq !== undefined || latest === true;
    const need = limit + 1;

    const meta = await loadSessionChunkMeta(sessionId);
    const compacted = meta?.compactedUpToSeq ?? 0;

    if (!isBackward) {
        const cursor = afterSeq ?? 0;
        if (compacted === 0 || cursor >= compacted) {
            const rows = await db.sessionMessage.findMany({
                where: { sessionId, seq: { gt: cursor } },
                orderBy: { seq: 'asc' },
                take: need,
                select: HOT_MESSAGE_SELECT,
            });
            const hasMore = rows.length > limit;
            return { messages: hasMore ? rows.slice(0, limit) : rows, hasMore };
        }

        const dek = meta ? await openSessionDataKey(meta) : null;
        const coldRecords = dek ? await readChunkRecordsForward(sessionId, dek, cursor, need, compacted) : [];
        const combined: SelectedSessionMessage[] = dek
            ? coldRecords.map((rec) => recordToSelectedMessage(rec, dek))
            : [];

        if (combined.length < need) {
            const hotRows = await db.sessionMessage.findMany({
                where: { sessionId, seq: { gt: Math.max(cursor, compacted) } },
                orderBy: { seq: 'asc' },
                take: need - combined.length,
                select: HOT_MESSAGE_SELECT,
            });
            combined.push(...hotRows);
        }

        const hasMore = combined.length > limit;
        return { messages: hasMore ? combined.slice(0, limit) : combined, hasMore };
    }

    // Backward (`beforeSeq`) or `latest` (descending seq).
    if (compacted === 0) {
        const rows = await db.sessionMessage.findMany({
            where: beforeSeq !== undefined ? { sessionId, seq: { lt: beforeSeq } } : { sessionId },
            orderBy: { seq: 'desc' },
            take: need,
            select: HOT_MESSAGE_SELECT,
        });
        const hasMore = rows.length > limit;
        return { messages: hasMore ? rows.slice(0, limit) : rows, hasMore };
    }

    const combined: SelectedSessionMessage[] = [];
    if (beforeSeq === undefined || beforeSeq > compacted) {
        const hotRows = await db.sessionMessage.findMany({
            where: beforeSeq !== undefined
                ? { sessionId, seq: { lt: beforeSeq, gt: compacted } }
                : { sessionId, seq: { gt: compacted } },
            orderBy: { seq: 'desc' },
            take: need,
            select: HOT_MESSAGE_SELECT,
        });
        combined.push(...hotRows);
        if (combined.length >= need) {
            return { messages: combined.slice(0, limit), hasMore: true };
        }
    }

    const dek = meta ? await openSessionDataKey(meta) : null;
    if (dek) {
        const coldBefore = beforeSeq !== undefined ? Math.min(beforeSeq, compacted + 1) : compacted + 1;
        const coldRecords = await readChunkRecordsBackward(sessionId, dek, need - combined.length, coldBefore);
        for (const rec of coldRecords) {
            combined.push(recordToSelectedMessage(rec, dek));
        }
    }

    const hasMore = combined.length > limit;
    return { messages: hasMore ? combined.slice(0, limit) : combined, hasMore };
}

/**
 * Unified forward batch reader returning already-decoded message bodies (no
 * unnecessary re-encryption), for `shareLinks.ts` and `modelFeedback/sessionTurns.ts`.
 */
export async function readSessionMessagesDecodedBatch(options: {
    sessionId: string;
    compactedUpToSeq: number;
    dek: Uint8Array;
    afterSeq: number;
    maxSeq?: number;
    limit: number;
    /** Rows whose wire ciphertext exceeds this limit skip JSON decryption (body = null). */
    maxCipherChars?: number;
}): Promise<DecodedSessionMessage[]> {
    const { sessionId, compactedUpToSeq, dek, afterSeq, maxSeq, limit, maxCipherChars } = options;
    if (limit <= 0) return [];
    const results: DecodedSessionMessage[] = [];

    if (compactedUpToSeq > 0 && afterSeq < compactedUpToSeq && hasChunkModel(db)) {
        const coldCeiling = maxSeq !== undefined ? Math.min(maxSeq, compactedUpToSeq) : compactedUpToSeq;
        if (coldCeiling > afterSeq) {
            const records = await readChunkRecordsForward(sessionId, dek, afterSeq, limit, coldCeiling);
            for (const rec of records) {
                const cipherLength = approxWireCipherLength(rec);
                const body = maxCipherChars !== undefined && cipherLength > maxCipherChars
                    ? null
                    : rec.rawContent
                        ? (() => {
                            const c = (rec.rawContent as { t?: unknown; c?: unknown } | null)?.c;
                            return typeof c === 'string'
                                ? decryptWithDataKey(new Uint8Array(Buffer.from(c, 'base64')), dek)
                                : null;
                        })()
                        : (rec.body ?? null);
                results.push({
                    id: rec.id,
                    seq: rec.seq,
                    createdAt: new Date(rec.createdAt),
                    cipherLength,
                    body,
                });
            }
        }
    }

    if (results.length < limit) {
        const hotAfter = Math.max(afterSeq, compactedUpToSeq);
        if (maxSeq === undefined || hotAfter < maxSeq) {
            const hotRows = await db.sessionMessage.findMany({
                where: {
                    sessionId,
                    seq: maxSeq === undefined ? { gt: hotAfter } : { gt: hotAfter, lte: maxSeq },
                },
                orderBy: { seq: 'asc' },
                take: limit - results.length,
                select: { id: true, seq: true, content: true, createdAt: true },
            });
            for (const row of hotRows) {
                const content = row.content as { t?: unknown; c?: unknown } | null;
                const cipher = content?.t === 'encrypted' && typeof content.c === 'string' ? content.c : null;
                const cipherLength = cipher?.length ?? 0;
                const body = cipher && (maxCipherChars === undefined || cipherLength <= maxCipherChars)
                    ? decryptWithDataKey(new Uint8Array(Buffer.from(cipher, 'base64')), dek)
                    : null;
                results.push({
                    id: row.id,
                    seq: row.seq,
                    createdAt: row.createdAt,
                    cipherLength,
                    body,
                });
            }
        }
    }

    return results;
}

/**
 * True if any message (hot or compacted) exists with `seq > afterSeq`.
 */
export async function hasSessionMessagesAfter(sessionId: string, afterSeq: number, compactedUpToSeq: number): Promise<boolean> {
    if (compactedUpToSeq > afterSeq && hasChunkModel(db)) {
        const chunk = await db.sessionMessageChunk.findFirst({
            where: { sessionId, seqTo: { gt: afterSeq } },
            select: { id: true },
        });
        if (chunk) return true;
    }
    const hotCount = await db.sessionMessage.count({ where: { sessionId, seq: { gt: afterSeq } } });
    return hotCount > 0;
}

/**
 * Hydrate a `sessionSyncSnapshot` result when the requested window overlaps
 * `seq <= compactedUpToSeq` (e.g. reopening a fully compacted archived session
 * or catching up from an old `afterSeq`). Preserves the `head` ceiling.
 */
export async function hydrateSyncSnapshotFromChunks(options: {
    sessionId: string;
    head: number;
    compactedUpToSeq: number;
    kind: 'latest' | 'increment';
    limit: number;
    afterSeq?: number;
    hotMessages: SyncMessage[];
}): Promise<{ messages: SyncMessage[]; hasMore: boolean }> {
    const { sessionId, head, compactedUpToSeq, kind, limit, afterSeq, hotMessages } = options;
    if (compactedUpToSeq <= 0 || !hasChunkModel(db)) {
        if (kind === 'increment' && hotMessages.length > limit) {
            return { messages: hotMessages.slice(0, limit), hasMore: true };
        }
        return { messages: hotMessages, hasMore: false };
    }

    const meta = await loadSessionChunkMeta(sessionId);
    const dek = meta ? await openSessionDataKey(meta) : null;
    if (!dek) {
        if (kind === 'increment' && hotMessages.length > limit) {
            return { messages: hotMessages.slice(0, limit), hasMore: true };
        }
        return { messages: hotMessages, hasMore: false };
    }

    if (kind === 'latest') {
        const boundedHot = hotMessages.filter((m) => m.seq <= head);
        if (boundedHot.length >= limit) {
            return { messages: boundedHot.slice(-limit), hasMore: false };
        }
        const need = limit - boundedHot.length;
        const oldestHotSeq = boundedHot.length > 0 ? boundedHot[0].seq : head + 1;
        const beforeSeq = Math.min(oldestHotSeq, compactedUpToSeq + 1, head + 1);
        const coldRecords = await readChunkRecordsBackward(sessionId, dek, need, beforeSeq);
        const coldMessages = coldRecords.reverse().map((rec) => recordToSyncMessage(rec, dek));
        const merged = mergeUniqueBySeqAsc(coldMessages, boundedHot);
        return { messages: merged.slice(-limit), hasMore: false };
    }

    // Increment: messages with `afterSeq < seq <= head`, ascending.
    const startAfter = afterSeq ?? 0;
    const boundedHot = hotMessages.filter((m) => m.seq > startAfter && m.seq <= head);
    if (startAfter >= compactedUpToSeq) {
        const hasMore = boundedHot.length > limit;
        return { messages: hasMore ? boundedHot.slice(0, limit) : boundedHot, hasMore };
    }

    const coldCeiling = Math.min(compactedUpToSeq, head);
    const coldRecords = await readChunkRecordsForward(sessionId, dek, startAfter, limit + 1, coldCeiling);
    const coldMessages = coldRecords.map((rec) => recordToSyncMessage(rec, dek));
    const merged = mergeUniqueBySeqAsc(coldMessages, boundedHot);
    const hasMore = merged.length > limit;
    return { messages: hasMore ? merged.slice(0, limit) : merged, hasMore };
}

function mergeUniqueBySeqAsc(a: SyncMessage[], b: SyncMessage[]): SyncMessage[] {
    const bySeq = new Map<number, SyncMessage>();
    for (const m of a) bySeq.set(m.seq, m);
    for (const m of b) bySeq.set(m.seq, m);
    return [...bySeq.values()].sort((x, y) => x.seq - y.seq);
}
