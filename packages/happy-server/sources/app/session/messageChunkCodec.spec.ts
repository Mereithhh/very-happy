import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { decryptWithDataKey, encryptWithDataKey } from './sessionCrypto';
import {
    decodeMessageChunk,
    encodeMessageChunk,
    sealChunkRecord,
    unsealRowToChunkRecord,
    type RawSessionMessageRow,
} from './messageChunkCodec';
import { computeCompactionCeiling } from './sessionMessageCompactor';

describe('B-1032 messageChunkCodec & compaction policy', () => {
    const dek = new Uint8Array(randomBytes(32));

    it('compresses and round-trips 100 realistic messages with >60% storage reduction vs raw base64 v0', () => {
        const rows: RawSessionMessageRow[] = [];
        let rawB64Bytes = 0;
        const t0 = 1_765_000_000_000;

        for (let i = 1; i <= 100; i += 1) {
            const body = {
                role: 'agent',
                content: {
                    type: 'output',
                    data: {
                        type: 'assistant',
                        message: {
                            role: 'assistant',
                            model: 'apodex-a7b-mv8aw-fp8',
                            content: [
                                {
                                    type: 'tool_use',
                                    id: `toolu_${i}`,
                                    name: 'Bash',
                                    input: {
                                        command: `git status --short && pnpm -C packages/happy-server exec vitest run --step=${i}`,
                                        description: 'Run verification step for session message chunk compaction',
                                    },
                                },
                                {
                                    type: 'text',
                                    text: `Step ${i}: checked SessionMessageChunk codec and trigger accounting.`,
                                },
                            ],
                        },
                    },
                },
            };
            const cipher = Buffer.from(encryptWithDataKey(body, dek)).toString('base64');
            rawB64Bytes += Buffer.byteLength(cipher, 'utf8');
            rows.push({
                id: `msg_${i}`,
                seq: i,
                localId: `lid_${i}`,
                senderAuth: i % 2 === 0 ? 'machine' : 'user',
                content: { t: 'encrypted', c: cipher },
                createdAt: new Date(t0 + i * 1000),
                updatedAt: new Date(t0 + i * 1000 + 50),
            });
        }

        const records = rows.map((row) => unsealRowToChunkRecord(row, dek));
        const payload = encodeMessageChunk(records, dek);

        // Expect dramatic compression (>60% smaller than raw Base64 v0 strings).
        expect(payload.length).toBeLessThan(rawB64Bytes * 0.4);
        expect(payload[0]).toBe(1);

        const decoded = decodeMessageChunk(payload, dek);
        expect(decoded).not.toBeNull();
        expect(decoded).toHaveLength(100);

        for (let i = 0; i < 100; i += 1) {
            const rec = decoded![i];
            expect(rec.id).toBe(rows[i].id);
            expect(rec.seq).toBe(rows[i].seq);
            expect(rec.localId).toBe(rows[i].localId);
            expect(rec.senderAuth).toBe(rows[i].senderAuth);
            expect(rec.createdAt).toBe(rows[i].createdAt.getTime());
            expect(rec.updatedAt).toBe(rows[i].updatedAt.getTime());

            const resealed = sealChunkRecord(rec, dek);
            expect(resealed.t).toBe('encrypted');
            const opened = decryptWithDataKey(new Uint8Array(Buffer.from(resealed.c, 'base64')), dek);
            const origOpened = decryptWithDataKey(new Uint8Array(Buffer.from(rows[i].content.c, 'base64')), dek);
            expect(opened).toEqual(origOpened);
        }
    });

    it('preserves undecryptable rows verbatim via rawContent fallback', () => {
        const otherKey = new Uint8Array(randomBytes(32));
        const foreignCipher = Buffer.from(encryptWithDataKey({ secret: 'foreign' }, otherKey)).toString('base64');
        const row: RawSessionMessageRow = {
            id: 'legacy_1',
            seq: 1,
            localId: null,
            senderAuth: null,
            content: { t: 'encrypted', c: foreignCipher },
            createdAt: new Date(1_765_000_000_000),
            updatedAt: new Date(1_765_000_000_000),
        };

        const rec = unsealRowToChunkRecord(row, dek);
        expect(rec.body).toBeUndefined();
        expect(rec.rawContent).toEqual(row.content);

        const payload = encodeMessageChunk([rec], dek);
        const decoded = decodeMessageChunk(payload, dek)!;
        expect(decoded).toHaveLength(1);
        expect(sealChunkRecord(decoded[0], dek)).toEqual(row.content);
    });

    it('rejects wrong key, tampered bytes, unknown version, and empty batches', () => {
        const payload = encodeMessageChunk(
            [{ id: 'm1', seq: 1, localId: null, senderAuth: null, createdAt: 1, updatedAt: 1, body: { hi: true } }],
            dek,
        );
        const wrongKey = new Uint8Array(randomBytes(32));
        expect(decodeMessageChunk(payload, wrongKey)).toBeNull();

        const tampered = Buffer.from(payload);
        tampered[tampered.length - 1] ^= 0xff;
        expect(decodeMessageChunk(tampered, dek)).toBeNull();

        const badVersion = Buffer.from(payload);
        badVersion[0] = 2;
        expect(decodeMessageChunk(badVersion, dek)).toBeNull();

        expect(decodeMessageChunk(Buffer.alloc(10), dek)).toBeNull();
        expect(() => encodeMessageChunk([], dek)).toThrow(/empty/i);
    });

    it('computeCompactionCeiling enforces hot tail for active sessions and compacts cold archived sessions to 0', () => {
        const now = 1_765_100_000_000;
        const policy = { chunkSize: 100, activeHotTail: 500, archivedMinAgeMs: 24 * 3600_000 };

        // Active with 599 msgs: 599 - 500 = 99 < chunkSize(100) -> not eligible.
        expect(computeCompactionCeiling({
            seq: 599, compactedUpToSeq: 0, archivedAt: null, updatedAt: new Date(now), nowMs: now, policy,
        })).toBeNull();

        // Active with 600 msgs: 600 - 500 = 100 >= chunkSize -> ceiling 100.
        expect(computeCompactionCeiling({
            seq: 600, compactedUpToSeq: 0, archivedAt: null, updatedAt: new Date(now), nowMs: now, policy,
        })).toBe(100);

        // Active already compacted to 100 with 650 msgs: 150 - 100 = 50 < 100 -> wait for full chunk.
        expect(computeCompactionCeiling({
            seq: 650, compactedUpToSeq: 100, archivedAt: null, updatedAt: new Date(now), nowMs: now, policy,
        })).toBeNull();

        // Recently archived (<24h): still obeys active hot tail.
        expect(computeCompactionCeiling({
            seq: 50, compactedUpToSeq: 0, archivedAt: new Date(now - 3600_000), updatedAt: new Date(now - 3600_000), nowMs: now, policy,
        })).toBeNull();

        // Cold archived (>=24h): compacts all the way to seq (0 hot tail).
        expect(computeCompactionCeiling({
            seq: 50, compactedUpToSeq: 0, archivedAt: new Date(now - 25 * 3600_000), updatedAt: new Date(now - 25 * 3600_000), nowMs: now, policy,
        })).toBe(50);

        // Cold archived already fully compacted -> null.
        expect(computeCompactionCeiling({
            seq: 50, compactedUpToSeq: 50, archivedAt: new Date(now - 25 * 3600_000), updatedAt: new Date(now - 25 * 3600_000), nowMs: now, policy,
        })).toBeNull();
    });
});
