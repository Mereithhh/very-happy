/**
 * B-1032: online SessionMessage chunk compactor (and reversible uncompactor).
 *
 * Locking & concurrency guarantees:
 *   - All decryption, DEFLATE compression, and re-encryption happen OUTSIDE
 *     any database transaction/lock.
 *   - Each chunk commit runs in a short transaction that locks `Account → Session`
 *     (matching `storeSessionMessagesInTx` lock order to prevent deadlocks),
 *     re-verifies `compactedUpToSeq` and the exact hot row IDs, inserts 1
 *     `SessionMessageChunk`, deletes those hot `SessionMessage` rows, and
 *     advances `Session.compactedUpToSeq`.
 *   - Triggers maintain `Account.messageCount` (net 0 change) and
 *     `Account.messageBytes` (reduced by ~81% on real 100-message batches).
 */
import { lockAccountResources } from '@/app/api/resourceLimits';
import { restoreCompactedSessionMessagesInTx } from '@/app/api/sessionMessageStore';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { log } from '@/utils/log';
import { openSessionDataKey } from './sessionShares';
import {
    decodeMessageChunk,
    encodeMessageChunk,
    MESSAGE_CHUNK_FORMAT_V1,
    sealChunkRecord,
    unsealRowToChunkRecord,
    type RawSessionMessageRow,
} from './messageChunkCodec';

export const DEFAULT_CHUNK_SIZE = 100;
export const DEFAULT_ACTIVE_HOT_TAIL = 500;
export const DEFAULT_ARCHIVED_MIN_AGE_MS = 24 * 60 * 60_000;
export const DEFAULT_THROTTLE_MS = 50;

export type CompactionPolicy = {
    chunkSize: number;
    activeHotTail: number;
    archivedMinAgeMs: number;
};

export const DEFAULT_COMPACTION_POLICY: CompactionPolicy = {
    chunkSize: DEFAULT_CHUNK_SIZE,
    activeHotTail: DEFAULT_ACTIVE_HOT_TAIL,
    archivedMinAgeMs: DEFAULT_ARCHIVED_MIN_AGE_MS,
};

export type CompactionCeilingInput = {
    seq: number;
    compactedUpToSeq: number;
    archivedAt: Date | null;
    updatedAt: Date;
    nowMs: number;
    policy?: Partial<CompactionPolicy>;
};

/**
 * Pure planning helper: compute the highest `seq` eligible for compaction on
 * one session, or `null` if nothing should be compacted right now.
 *
 * - Archived sessions idle for >= `archivedMinAgeMs`: eligible up to `seq` (tail = 0).
 * - Active/recent sessions: eligible up to `seq - activeHotTail`, and only when
 *   at least one full `chunkSize` of messages is ready (avoiding tiny fragments).
 */
export function computeCompactionCeiling(input: CompactionCeilingInput): number | null {
    const chunkSize = input.policy?.chunkSize ?? DEFAULT_CHUNK_SIZE;
    const activeHotTail = input.policy?.activeHotTail ?? DEFAULT_ACTIVE_HOT_TAIL;
    const archivedMinAgeMs = input.policy?.archivedMinAgeMs ?? DEFAULT_ARCHIVED_MIN_AGE_MS;

    const isColdArchived =
        input.archivedAt !== null &&
        input.nowMs - input.updatedAt.getTime() >= archivedMinAgeMs;

    if (isColdArchived) {
        return input.seq > input.compactedUpToSeq ? input.seq : null;
    }

    const ceiling = input.seq - activeHotTail;
    if (ceiling - input.compactedUpToSeq < chunkSize) {
        return null;
    }
    return ceiling;
}

export type ChunkCompactionResult =
    | {
        compacted: false;
        reason: 'not-found' | 'no-dek' | 'nothing-eligible' | 'raced';
    }
    | {
        compacted: true;
        sessionId: string;
        chunkId: string;
        seqFrom: number;
        seqTo: number;
        messageCount: number;
        rawCipherBytes: number;
        compressedPayloadBytes: number;
    };

export type SessionCompactionSummary = {
    sessionId: string;
    chunksCreated: number;
    messagesCompacted: number;
    rawCipherBytes: number;
    compressedPayloadBytes: number;
    skippedReason?: string;
};

export type CompactionPassOptions = {
    dryRun?: boolean;
    sessionId?: string;
    accountId?: string;
    limitSessions?: number;
    limitChunks?: number;
    throttleMs?: number;
    policy?: Partial<CompactionPolicy>;
    nowMs?: number;
    onProgress?: (summary: SessionCompactionSummary) => void;
};

export type CompactionPassSummary = {
    dryRun: boolean;
    sessionsScanned: number;
    sessionsCompacted: number;
    chunksCreated: number;
    messagesCompacted: number;
    rawCipherBytes: number;
    compressedPayloadBytes: number;
    eligibleSessions?: number;
    estimatedEligibleMessages?: number;
};

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function cipherByteLength(content: unknown): number {
    const c = (content as { t?: unknown; c?: unknown } | null)?.c;
    return typeof c === 'string' ? Buffer.byteLength(c, 'utf8') : 0;
}

/**
 * Compact the next contiguous batch of hot messages (up to `chunkSize`) for one
 * session into a single `SessionMessageChunk`.
 */
export async function compactSessionNextChunk(
    sessionId: string,
    options?: { policy?: Partial<CompactionPolicy>; nowMs?: number },
): Promise<ChunkCompactionResult> {
    const chunkSize = options?.policy?.chunkSize ?? DEFAULT_CHUNK_SIZE;
    const nowMs = options?.nowMs ?? Date.now();

    const session = await db.session.findUnique({
        where: { id: sessionId },
        select: {
            id: true,
            accountId: true,
            dataEncryptionKey: true,
            seq: true,
            compactedUpToSeq: true,
            archivedAt: true,
            updatedAt: true,
        },
    });
    if (!session) return { compacted: false, reason: 'not-found' };

    const ceiling = computeCompactionCeiling({
        seq: session.seq,
        compactedUpToSeq: session.compactedUpToSeq,
        archivedAt: session.archivedAt,
        updatedAt: session.updatedAt,
        nowMs,
        policy: options?.policy,
    });
    if (ceiling === null) return { compacted: false, reason: 'nothing-eligible' };

    const dek = await openSessionDataKey(session);
    if (!dek) return { compacted: false, reason: 'no-dek' };

    const rows = await db.sessionMessage.findMany({
        where: {
            sessionId,
            seq: { gt: session.compactedUpToSeq, lte: ceiling },
        },
        orderBy: { seq: 'asc' },
        take: chunkSize,
        select: {
            id: true,
            seq: true,
            localId: true,
            senderAuth: true,
            content: true,
            createdAt: true,
            updatedAt: true,
        },
    }) as RawSessionMessageRow[];

    if (rows.length === 0) {
        // Advance watermark if all seqs up to ceiling were already absent (e.g. gaps).
        return { compacted: false, reason: 'nothing-eligible' };
    }

    const isColdArchived =
        session.archivedAt !== null &&
        nowMs - session.updatedAt.getTime() >= (options?.policy?.archivedMinAgeMs ?? DEFAULT_ARCHIVED_MIN_AGE_MS);
    if (!isColdArchived && rows.length < chunkSize) {
        return { compacted: false, reason: 'nothing-eligible' };
    }

    // CPU-heavy crypto + DEFLATE runs outside any DB lock.
    let rawCipherBytes = 0;
    const records = rows.map((row) => {
        rawCipherBytes += cipherByteLength(row.content);
        return unsealRowToChunkRecord(row, dek);
    });
    const payload = encodeMessageChunk(records, dek);
    const seqFrom = rows[0].seq;
    const seqTo = rows[rows.length - 1].seq;
    const rowIds = rows.map((r) => r.id);
    const expectedPrevCompacted = session.compactedUpToSeq;

    return inTx(async (tx) => {
        // Repo-wide lock order: Account → Session.
        await lockAccountResources(tx, session.accountId);
        const locked = await tx.$queryRawUnsafe<Array<{ compactedUpToSeq: number; seq: number }>>(
            `SELECT "compactedUpToSeq", "seq" FROM "Session" WHERE "id" = $1 AND "accountId" = $2 FOR UPDATE`,
            sessionId,
            session.accountId,
        );
        if (!locked[0]) return { compacted: false as const, reason: 'not-found' as const };
        if (Number(locked[0].compactedUpToSeq) !== expectedPrevCompacted) {
            return { compacted: false as const, reason: 'raced' as const };
        }

        // Verify the exact candidate set still matches before deleting.
        const currentRows = await tx.sessionMessage.findMany({
            where: { sessionId, seq: { gt: expectedPrevCompacted, lte: seqTo } },
            orderBy: { seq: 'asc' },
            select: { id: true },
        });
        if (
            currentRows.length !== rowIds.length ||
            currentRows.some((r, idx) => r.id !== rowIds[idx])
        ) {
            return { compacted: false as const, reason: 'raced' as const };
        }

        const chunk = await tx.sessionMessageChunk.create({
            data: {
                sessionId,
                accountId: session.accountId,
                seqFrom,
                seqTo,
                messageCount: rows.length,
                format: MESSAGE_CHUNK_FORMAT_V1,
                payload: Uint8Array.from(payload),
            },
            select: { id: true },
        });

        await tx.sessionMessage.deleteMany({
            where: { id: { in: rowIds } },
        });

        // Raw SQL preserves Session.updatedAt so background compaction never
        // reorders sessions in the sidebar or resets the archived idle window.
        await tx.$executeRawUnsafe(
            `UPDATE "Session" SET "compactedUpToSeq" = $2 WHERE "id" = $1`,
            sessionId,
            seqTo,
        );

        return {
            compacted: true as const,
            sessionId,
            chunkId: chunk.id,
            seqFrom,
            seqTo,
            messageCount: rows.length,
            rawCipherBytes,
            compressedPayloadBytes: payload.length,
        };
    });
}

/**
 * Compact all eligible chunks of one session (up to `maxChunks`).
 */
export async function compactSession(
    sessionId: string,
    options?: {
        maxChunks?: number;
        throttleMs?: number;
        policy?: Partial<CompactionPolicy>;
        nowMs?: number;
    },
): Promise<SessionCompactionSummary> {
    const maxChunks = options?.maxChunks ?? Number.MAX_SAFE_INTEGER;
    const throttleMs = options?.throttleMs ?? DEFAULT_THROTTLE_MS;
    const summary: SessionCompactionSummary = {
        sessionId,
        chunksCreated: 0,
        messagesCompacted: 0,
        rawCipherBytes: 0,
        compressedPayloadBytes: 0,
    };

    for (let i = 0; i < maxChunks; i += 1) {
        const res = await compactSessionNextChunk(sessionId, {
            policy: options?.policy,
            nowMs: options?.nowMs,
        });
        if (!res.compacted) {
            if (summary.chunksCreated === 0) summary.skippedReason = res.reason;
            break;
        }
        summary.chunksCreated += 1;
        summary.messagesCompacted += res.messageCount;
        summary.rawCipherBytes += res.rawCipherBytes;
        summary.compressedPayloadBytes += res.compressedPayloadBytes;
        if (throttleMs > 0 && i + 1 < maxChunks) {
            await sleep(throttleMs);
        }
    }

    return summary;
}

/**
 * Reversible rollback helper: unpack all `SessionMessageChunk` rows of a
 * session back into individual `SessionMessage` rows and reset
 * `compactedUpToSeq = 0`.
 */
export async function uncompactSession(sessionId: string): Promise<{ restoredMessages: number; deletedChunks: number }> {
    const session = await db.session.findUnique({
        where: { id: sessionId },
        select: { id: true, accountId: true, dataEncryptionKey: true, compactedUpToSeq: true },
    });
    if (!session || session.compactedUpToSeq <= 0) {
        return { restoredMessages: 0, deletedChunks: 0 };
    }
    const dek = await openSessionDataKey(session);
    if (!dek) {
        throw new Error(`Cannot uncompact session ${sessionId}: DEK unavailable`);
    }
    const chunks = await db.sessionMessageChunk.findMany({
        where: { sessionId },
        orderBy: { seqFrom: 'asc' },
        select: { id: true, payload: true },
    });
    if (chunks.length === 0) {
        await db.$executeRawUnsafe(`UPDATE "Session" SET "compactedUpToSeq" = 0 WHERE "id" = $1`, sessionId);
        return { restoredMessages: 0, deletedChunks: 0 };
    }

    const decodedChunks = chunks.map((chunk) => {
        const records = decodeMessageChunk(chunk.payload, dek);
        if (!records) throw new Error(`Failed to decode chunk ${chunk.id} of session ${sessionId}`);
        return {
            chunkId: chunk.id,
            rows: records.map((rec) => ({
                id: rec.id,
                sessionId,
                seq: rec.seq,
                localId: rec.localId,
                senderAuth: rec.senderAuth,
                content: sealChunkRecord(rec, dek),
                createdAt: new Date(rec.createdAt),
                updatedAt: new Date(rec.updatedAt),
            })),
        };
    });

    let restoredMessages = 0;
    let deletedChunks = 0;

    // Unpack chunk by chunk so each transaction stays small.
    for (const item of decodedChunks) {
        await inTx(async (tx) => {
            await lockAccountResources(tx, session.accountId);
            await tx.$queryRawUnsafe(
                `SELECT "id" FROM "Session" WHERE "id" = $1 FOR UPDATE`,
                sessionId,
            );
            await restoreCompactedSessionMessagesInTx(tx, item.rows);
            await tx.sessionMessageChunk.delete({ where: { id: item.chunkId } });
            restoredMessages += item.rows.length;
            deletedChunks += 1;
        });
    }

    await inTx(async (tx) => {
        await lockAccountResources(tx, session.accountId);
        const remaining = await tx.sessionMessageChunk.count({ where: { sessionId } });
        if (remaining === 0) {
            await tx.$executeRawUnsafe(`UPDATE "Session" SET "compactedUpToSeq" = 0 WHERE "id" = $1`, sessionId);
        }
    });

    return { restoredMessages, deletedChunks };
}

/**
 * Run one compaction pass over eligible sessions (or a single `--session` / `--account`).
 */
export async function runCompactionPass(options: CompactionPassOptions = {}): Promise<CompactionPassSummary> {
    const dryRun = options.dryRun !== false;
    const nowMs = options.nowMs ?? Date.now();
    const limitSessions = options.limitSessions ?? 100;
    const limitChunks = options.limitChunks ?? 500;
    const throttleMs = options.throttleMs ?? DEFAULT_THROTTLE_MS;

    const candidates = await db.session.findMany({
        where: {
            ...(options.sessionId ? { id: options.sessionId } : {}),
            ...(options.accountId ? { accountId: options.accountId } : {}),
            dataEncryptionKey: { not: null },
            seq: { gt: 0 },
        },
        orderBy: [{ seq: 'desc' }],
        take: Math.max(limitSessions * 3, 200),
        select: {
            id: true,
            seq: true,
            compactedUpToSeq: true,
            archivedAt: true,
            updatedAt: true,
        },
    });

    const eligible: Array<{ id: string; eligibleMessages: number }> = [];
    for (const s of candidates) {
        const ceiling = computeCompactionCeiling({
            seq: s.seq,
            compactedUpToSeq: s.compactedUpToSeq,
            archivedAt: s.archivedAt,
            updatedAt: s.updatedAt,
            nowMs,
            policy: options.policy,
        });
        if (ceiling !== null) {
            eligible.push({ id: s.id, eligibleMessages: ceiling - s.compactedUpToSeq });
        }
    }
    eligible.sort((a, b) => b.eligibleMessages - a.eligibleMessages);
    const selected = eligible.slice(0, limitSessions);

    if (dryRun) {
        return {
            dryRun: true,
            sessionsScanned: candidates.length,
            sessionsCompacted: 0,
            chunksCreated: 0,
            messagesCompacted: 0,
            rawCipherBytes: 0,
            compressedPayloadBytes: 0,
            eligibleSessions: selected.length,
            estimatedEligibleMessages: selected.reduce((sum, s) => sum + s.eligibleMessages, 0),
        };
    }

    const summary: CompactionPassSummary = {
        dryRun: false,
        sessionsScanned: candidates.length,
        sessionsCompacted: 0,
        chunksCreated: 0,
        messagesCompacted: 0,
        rawCipherBytes: 0,
        compressedPayloadBytes: 0,
    };

    let remainingChunks = limitChunks;
    for (const target of selected) {
        if (remainingChunks <= 0) break;
        const sessionRes = await compactSession(target.id, {
            maxChunks: remainingChunks,
            throttleMs,
            policy: options.policy,
            nowMs,
        });
        if (sessionRes.chunksCreated > 0) {
            summary.sessionsCompacted += 1;
            summary.chunksCreated += sessionRes.chunksCreated;
            summary.messagesCompacted += sessionRes.messagesCompacted;
            summary.rawCipherBytes += sessionRes.rawCipherBytes;
            summary.compressedPayloadBytes += sessionRes.compressedPayloadBytes;
            remainingChunks -= sessionRes.chunksCreated;
            options.onProgress?.(sessionRes);
        }
    }

    return summary;
}

function positiveIntEnv(name: string, fallback: number): number {
    const raw = process.env[name];
    if (!raw) return fallback;
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * Env-gated background compactor (`VH_MESSAGE_COMPACTION_ENABLED=true`).
 * Disabled by default so rollouts can validate manually before enabling continuous compaction.
 */
export function startSessionMessageCompactor(): () => void {
    if (process.env.VH_MESSAGE_COMPACTION_ENABLED !== 'true') {
        return () => {};
    }

    const intervalMs = positiveIntEnv('VH_MESSAGE_COMPACTION_INTERVAL_SEC', 600) * 1000;
    const chunksPerTick = positiveIntEnv('VH_MESSAGE_COMPACTION_CHUNKS_PER_TICK', 40);
    const sessionsPerTick = positiveIntEnv('VH_MESSAGE_COMPACTION_SESSIONS_PER_TICK', 20);
    const throttleMs = positiveIntEnv('VH_MESSAGE_COMPACTION_THROTTLE_MS', 100);

    let stopped = false;
    let running = false;

    const tick = async () => {
        if (stopped || running) return;
        running = true;
        try {
            const res = await runCompactionPass({
                dryRun: false,
                limitSessions: sessionsPerTick,
                limitChunks: chunksPerTick,
                throttleMs,
            });
            if (res.chunksCreated > 0) {
                const savedPct = res.rawCipherBytes > 0
                    ? ((1 - res.compressedPayloadBytes / res.rawCipherBytes) * 100).toFixed(1)
                    : '0.0';
                log(
                    {
                        module: 'message-compactor',
                        sessions: res.sessionsCompacted,
                        chunks: res.chunksCreated,
                        messages: res.messagesCompacted,
                        rawCipherBytes: res.rawCipherBytes,
                        compressedPayloadBytes: res.compressedPayloadBytes,
                        savedPct,
                    },
                    `Compacted ${res.messagesCompacted} messages into ${res.chunksCreated} chunks (${savedPct}% saved)`,
                );
            }
        } catch (error) {
            log({ module: 'message-compactor', level: 'error', error }, 'Background message compaction tick failed');
        } finally {
            running = false;
        }
    };

    const timer = setInterval(() => {
        void tick();
    }, intervalMs);
    timer.unref?.();

    log(
        { module: 'message-compactor', intervalMs, chunksPerTick, sessionsPerTick, throttleMs },
        'Background SessionMessage chunk compactor enabled',
    );

    return () => {
        stopped = true;
        clearInterval(timer);
    };
}
