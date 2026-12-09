import { decryptWithDataKey } from '@/app/session/sessionCrypto';
import { hasSessionMessagesAfter, readSessionMessagesDecodedBatch } from '@/app/session/sessionMessageRead';
import { openSessionDataKey } from '@/app/session/sessionShares';
import { db } from '@/storage/db';
import { isModelFeedbackAdmin, ModelFeedbackError, modelFeedbackEnabled } from './modelFeedbackStore';
import { SessionTurnIndex, type SessionTurn } from './sessionTurnIndex';

/**
 * C-143 R4: admin export of one rated session's turn index
 * (`GET /v1/model-feedback/session-turns`). Every turn's request ids, with the
 * feedback rows attached to the turn they rate. Only sessions that carry at
 * least one live rating are readable here — admins cannot dump arbitrary
 * sessions — and no message text leaves the server (see sessionTurnIndex.ts).
 */

/** Messages read per DB round trip. */
const BATCH = 200;
/** Turn markers are tiny; rows larger than this (tool output, files) are never decrypted. */
const MAX_MARKER_CIPHER_CHARS = 256 * 1024;
export const MAX_SESSION_TURNS = 5000;

export interface SessionTurnFeedback {
    id: string;
    rating: 'up' | 'down';
    comment: string | null;
    accountId: string;
    updatedAt: string;
}

export interface SessionTurnsExport {
    sessionId: string;
    accountId: string;
    flavor?: string;
    /** True when the session has more than `MAX_SESSION_TURNS` turns; the first ones are returned. */
    truncated: boolean;
    turns: Array<SessionTurn & { rated: boolean; feedback: SessionTurnFeedback[] }>;
    /** Ratings whose turn was not found in the log (no turn-end, or past the cap). */
    unmatchedFeedback: Array<SessionTurnFeedback & { turnId: string }>;
}

export async function exportSessionTurns(adminAccountId: string, sessionId: string): Promise<SessionTurnsExport> {
    if (!modelFeedbackEnabled() || !isModelFeedbackAdmin(adminAccountId)) throw new ModelFeedbackError('not_found', 404);
    const ratings = await db.modelFeedback.findMany({
        where: { sessionId, deletedAt: null },
        orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
        select: { id: true, turnId: true, rating: true, comment: true, accountId: true, updatedAt: true },
        take: 10_000,
    });
    if (ratings.length === 0) throw new ModelFeedbackError('not_found', 404);
    const session = await db.session.findUnique({ where: { id: sessionId }, select: { id: true, accountId: true, dataEncryptionKey: true, metadata: true, compactedUpToSeq: true } });
    if (!session) throw new ModelFeedbackError('not_found', 404);
    const dek = await openSessionDataKey(session);
    if (!dek) throw new ModelFeedbackError('session_key_unavailable', 409);

    const metadata = decryptWithDataKey(new Uint8Array(Buffer.from(session.metadata, 'base64')), dek) as Record<string, unknown> | null;
    const flavor = typeof metadata?.flavor === 'string' ? metadata.flavor : undefined;
    const compactedUpToSeq = Number(session.compactedUpToSeq ?? 0);

    const index = new SessionTurnIndex(MAX_SESSION_TURNS);
    let cursor = -1;
    let truncated = false;
    for (;;) {
        const batch = await readSessionMessagesDecodedBatch({
            sessionId,
            compactedUpToSeq,
            dek,
            afterSeq: cursor,
            limit: BATCH,
            maxCipherChars: MAX_MARKER_CIPHER_CHARS,
        });
        for (const row of batch) {
            if (row.body !== null) {
                index.add({ seq: row.seq, createdAt: row.createdAt.getTime(), body: row.body });
            }
            cursor = row.seq;
            if (index.full) break;
        }
        if (index.full) {
            truncated = await hasSessionMessagesAfter(sessionId, cursor, compactedUpToSeq);
            break;
        }
        if (batch.length < BATCH) break;
    }

    const byTurn = new Map<string, SessionTurnFeedback[]>();
    for (const r of ratings) {
        const list = byTurn.get(r.turnId) ?? [];
        list.push({ id: r.id, rating: r.rating >= 2 ? 'up' : 'down', comment: r.comment, accountId: r.accountId, updatedAt: r.updatedAt.toISOString() });
        byTurn.set(r.turnId, list);
    }
    const turns = index.turns().map(turn => {
        const feedback = byTurn.get(turn.turnId) ?? [];
        byTurn.delete(turn.turnId);
        return { ...turn, rated: feedback.length > 0, feedback };
    });
    const unmatchedFeedback = [...byTurn.entries()].flatMap(([turnId, list]) => list.map(f => ({ turnId, ...f })));
    return { sessionId, accountId: session.accountId, ...(flavor ? { flavor } : {}), truncated, turns, unmatchedFeedback };
}
