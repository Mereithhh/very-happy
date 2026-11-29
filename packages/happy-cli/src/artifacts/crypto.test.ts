/**
 * B-994c: the CLI's own crypto opens the shared Artifacts v2 vectors
 * (spec 验收「server、CLI、Web 各自用 AGENT_ARTIFACT_TEST_VECTORS 解开向量」)
 * and round-trips what it writes.
 */
import { describe, expect, it } from 'vitest';
import tweetnacl from 'tweetnacl';
import { AGENT_ARTIFACT_TEST_VECTORS as V, agentArtifactTestPattern } from '@slopus/happy-wire';
import { decodeBase64 } from '@/api/encryption';
import { decryptArtifactBody, decryptArtifactHeader, encryptArtifactJson, generateArtifactDek, openArtifactBundle, unwrapArtifactDek, wrapArtifactDek } from './crypto';

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');

describe('B-994c artifact crypto', () => {
    const recipientSecret = agentArtifactTestPattern(V.recipient.length, V.recipient.start);
    const dek = agentArtifactTestPattern(V.dek.length, V.dek.start);

    it('opens the wrapped DEK of the shared vectors with the recipient secret', () => {
        expect(hex(tweetnacl.box.keyPair.fromSecretKey(recipientSecret).publicKey)).toBe(V.recipient.publicHex);
        expect(unwrapArtifactDek(decodeBase64(V.wrapped), recipientSecret)).toEqual(dek);
    });

    it('decrypts the vector header and body bundles', () => {
        expect(decryptArtifactHeader(dek, decodeBase64(V.headerBundle))).toEqual(V.header);
        expect(decryptArtifactBody(dek, decodeBase64(V.bodyBundle))).toEqual(V.body);
    });

    it('a wrong key or a tampered bundle yields null, never a throw', () => {
        const other = agentArtifactTestPattern(32, 9);
        expect(unwrapArtifactDek(decodeBase64(V.wrapped), other)).toBeNull();
        expect(decryptArtifactHeader(other, decodeBase64(V.headerBundle))).toBeNull();
        const tampered = decodeBase64(V.bodyBundle); tampered[20] ^= 1;
        expect(openArtifactBundle(dek, tampered)).toBeNull();
        expect(openArtifactBundle(dek, new Uint8Array([1, 2, 3]))).toBeNull();
        expect(unwrapArtifactDek(new Uint8Array(10), recipientSecret)).toBeNull();
    });

    it('round-trips its own wrap (105 bytes, version 0) and bundles', () => {
        const pair = tweetnacl.box.keyPair();
        const key = generateArtifactDek();
        const wrapped = wrapArtifactDek(key, pair.publicKey);
        expect(wrapped.length).toBe(105);
        expect(wrapped[0]).toBe(0);
        expect(unwrapArtifactDek(wrapped, pair.secretKey)).toEqual(key);
        const body = { v: 1 as const, kind: 'markdown' as const, encoding: 'utf8' as const, content: '# 你好' };
        const bundle = encryptArtifactJson(key, body);
        expect(bundle[0]).toBe(0);
        expect(decryptArtifactBody(key, bundle)).toEqual(body);
    });
});
