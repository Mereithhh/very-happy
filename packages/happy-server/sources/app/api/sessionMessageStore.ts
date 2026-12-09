import { businessAuditEnabled } from '@/app/audit/producer';
import { auditStoredMessages } from '@/app/audit/sessionAudit';
import { enforceAccountWriteRate, lockAccountResources, reserveAccountMessages } from '@/app/api/resourceLimits';
import { utf8StringSchema } from '@/app/api/resourceSchemas';
import { inTx, afterTx, type Tx } from '@/storage/inTx';
import { allocateSessionSeqBatch } from '@/storage/seq';
import { chargeSessionBackfill } from '@/app/api/sessionBackfill';
import { z } from 'zod';
import type { SenderAuth } from '@/app/auth/senderAuth';

// Align with the default Socket.IO transport ceiling. The envelope is also
// counted by Socket.IO, so transport validation may reject slightly earlier.
export const SESSION_MESSAGE_CONTENT_MAX_BYTES = 1024 * 1024;
export const SESSION_MESSAGE_LOCAL_ID_MAX_BYTES = 256;

export type SessionMessageWrite = {
    content: string;
    localId: string | null;
};

const sessionMessageWritesSchema = z.array(z.object({
    content: utf8StringSchema({ maxBytes: SESSION_MESSAGE_CONTENT_MAX_BYTES }),
    localId: utf8StringSchema({ maxBytes: SESSION_MESSAGE_LOCAL_ID_MAX_BYTES }).nullable(),
})).min(1).max(100);

export type StoredSessionMessage = {
    id: string;
    sessionId: string;
    seq: number;
    content: PrismaJson.SessionMessageContent;
    localId: string | null;
    /** B-1009: null only on rows written before the column existed. */
    senderAuth: string | null;
    createdAt: Date;
    updatedAt: Date;
};

export type StoredSessionMessageWithUpdate = StoredSessionMessage & { updateSeq: number };

/**
 * The one persistent message writer for HTTP and Socket.IO ingress.
 * Duplicate localIds are idempotent and do not consume storage quota.
 */
export type StoreSessionMessagesOptions = {
    accountId: string;
    sessionId: string;
    messages: SessionMessageWrite[];
    /**
     * B-1009: the credential behind this write, derived by the caller from the
     * request's own authentication (senderAuth.ts), never from client input.
     * Required so a new writer has to decide. `null` only where the source is
     * itself unknown (a prompt queued before the column existed).
     */
    senderAuth: SenderAuth | null;
    /** B-880: tagged as a history replay (`x-happy-message-origin: backfill`); counts only within a declared quota (sessionBackfill.ts). */
    backfill?: boolean;
};

/**
 * B-880: which per-minute write budget a batch is charged to. A declared
 * backfill (sessionBackfill.ts) has its own bucket: on the shared 600/min one a
 * 12,934-message import took 20 minutes and starved every live session of the
 * account. 10k/min was measured on an isolated Postgres: 12,934 messages in
 * 65 s from one wrapper, at most 7 active connections (spec PR-2).
 */
export function messageWriteBudget(backfill: boolean): { resource: 'message' | 'message_backfill'; envName: string; fallback: number } {
    // One `envName` / `fallback` pair per line: scripts/ops/resource-budget.mjs reads them from here.
    return backfill
        ? {
            resource: 'message_backfill',
            envName: 'MAX_BACKFILL_MESSAGES_PER_ACCOUNT_PER_MINUTE',
            fallback: 10_000,
        }
        : {
            resource: 'message',
            envName: 'MAX_MESSAGES_PER_ACCOUNT_PER_MINUTE',
            fallback: 600,
        };
}

export type StoreSessionMessagesResult = {
    messages: StoredSessionMessage[];
    createdMessages: StoredSessionMessageWithUpdate[];
};

export async function storeSessionMessages(options: StoreSessionMessagesOptions): Promise<StoreSessionMessagesResult> {
    return inTx((tx) => storeSessionMessagesInTx(tx, options));
}

/**
 * B-509: the same writer, callable from a caller-owned `inTx` so a composite
 * write (prompt-queue dispatch = pop the head item + create its message) is
 * one serializable transaction. `inTx` does not nest; everything the outer
 * transaction needs after commit goes through `afterTx` on the same `tx`.
 */
export async function storeSessionMessagesInTx(tx: Tx, options: StoreSessionMessagesOptions): Promise<StoreSessionMessagesResult> {
    const parsedMessages = sessionMessageWritesSchema.parse(options.messages);
    const auditEnabled = businessAuditEnabled();
    const firstByLocalId = new Map<string, SessionMessageWrite>();
    const messagesWithoutLocalId: SessionMessageWrite[] = [];
    for (const message of parsedMessages) {
        if (message.localId === null) messagesWithoutLocalId.push(message);
        else if (!firstByLocalId.has(message.localId)) firstByLocalId.set(message.localId, message);
    }
    const uniqueMessages = [...firstByLocalId.values(), ...messagesWithoutLocalId];

    {
        // Use the repository-wide Account → child-row lock order. The Account
        // lock is O(1): quota reads counters maintained by a database trigger,
        // never an aggregate scan of the account's message history.
        await lockAccountResources(tx, options.accountId);
        // The disabled path retains the original lightweight lock query.
        const columns = auditEnabled ? '"id", "metadata", "dataEncryptionKey"' : '"id"';
        const auditSnapshots = await tx.$queryRawUnsafe<Array<{ metadata: string; dataEncryptionKey: Uint8Array | null }>>(
            `SELECT ${columns} FROM "Session"
             WHERE "id" = $1 AND "accountId" = $2
             FOR UPDATE`,
            options.sessionId,
            options.accountId,
        );
        const localIds = [...firstByLocalId.keys()];
        const existing = localIds.length > 0
            ? await tx.sessionMessage.findMany({
                where: { sessionId: options.sessionId, localId: { in: localIds } },
            })
            : [];
        const existingLocalIds = new Set(existing.flatMap((message) => message.localId !== null ? [message.localId] : []));
        const newMessages = uniqueMessages.filter((message) => (
            message.localId === null || !existingLocalIds.has(message.localId)
        ));
        // Daemons replay pending localIds after reconnect/restart. Charge only
        // rows that will actually be inserted; charging idempotent retries can
        // turn a normal multi-session replay into a permanent 429 retry storm.
        if (newMessages.length > 0) {
            // B-880: the backfill budget only within the session's declared quota; a header alone earns nothing.
            const backfill = options.backfill === true && await chargeSessionBackfill(tx, options.sessionId, newMessages.length);
            await enforceAccountWriteRate({
                accountId: options.accountId,
                units: newMessages.length,
                ...messageWriteBudget(backfill),
            }, tx);
        }
        const encoded = newMessages.map((message) => ({
            input: message,
            content: { t: 'encrypted' as const, c: message.content },
        }));
        const incomingBytes = encoded.reduce(
            (total, message) => total + Buffer.byteLength(message.input.content, 'utf8'),
            0,
        );
        const updateSeqs = await reserveAccountMessages(tx, options.accountId, {
            count: newMessages.length,
            bytes: incomingBytes,
        });
        // Invariant (B-813, pinned by sessionMessageStore.seqOrder.spec.ts): a session's seqs are
        // allocated in this transaction AFTER the Session row's FOR UPDATE lock above, so writers to
        // one session commit in seq order — an `after_seq` read never misses a lower seq that commits
        // later. The Web message cache depends on it: a range result counts as complete coverage and
        // a point push at or below the cached lastSeq is ignored. Allocating outside the lock (as
        // upstream 86af26d4 did) would leave rows the cache never fetches, with no check to notice.
        const seqs = await allocateSessionSeqBatch(options.sessionId, newMessages.length, tx);
        const createdMessagesWithoutUpdates: StoredSessionMessage[] = [];
        for (let index = 0; index < encoded.length; index += 1) {
            const message = encoded[index];
            const created = await tx.sessionMessage.create({
                data: {
                    sessionId: options.sessionId,
                    seq: seqs[index],
                    content: message.content,
                    localId: message.input.localId,
                    senderAuth: options.senderAuth,
                },
            });
            createdMessagesWithoutUpdates.push(created as StoredSessionMessage);
        }
        const createdMessages = createdMessagesWithoutUpdates.map((message, index) => ({
            ...message,
            updateSeq: updateSeqs[index],
        }));

        if (auditEnabled && auditSnapshots[0] && createdMessages.length > 0) {
            const snapshot = auditSnapshots[0];
            afterTx(tx, () => auditStoredMessages(options.accountId, options.sessionId, snapshot, createdMessages));
        }
        return {
            messages: [...existing, ...createdMessages].sort((left, right) => left.seq - right.seq) as StoredSessionMessage[],
            createdMessages,
        };
    }
}

export type RestorableSessionMessageRow = {
    id: string;
    sessionId: string;
    seq: number;
    localId: string | null;
    senderAuth: string | null;
    content: PrismaJson.SessionMessageContent;
    createdAt: Date;
    updatedAt: Date;
};

/**
 * B-1032: restore historical rows unpacked from a SessionMessageChunk back into
 * `SessionMessage` with their original `seq`s (never allocates new seqs). Caller
 * must hold the `Account → Session FOR UPDATE` lock in `tx`.
 */
export async function restoreCompactedSessionMessagesInTx(
    tx: Tx,
    rows: readonly RestorableSessionMessageRow[],
): Promise<void> {
    for (const row of rows) {
        await tx.sessionMessage.create({ data: row });
    }
}
