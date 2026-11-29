import { describe, expect, it } from 'vitest';
import libsodium from 'libsodium-wrappers';
import { AGENT_ARTIFACT_TEST_VECTORS as V, agentArtifactTestPattern as pattern } from '@slopus/happy-wire';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import {
    decryptAgentArtifactBody,
    decryptAgentArtifactBundle,
    decryptAgentArtifactHeader,
    encryptAgentArtifactValue,
    openAgentArtifactDek,
} from './agentArtifactsCrypto';

const recipient = () => pattern(V.recipient.length, V.recipient.start);
const dek = () => pattern(V.dek.length, V.dek.start);

describe('B-994 Web crypto against AGENT_ARTIFACT_TEST_VECTORS', () => {
    it('opens the wrapped DEK with the recipient key (tweetnacl)', () => {
        expect(openAgentArtifactDek(decodeBase64(V.wrapped), recipient())).toEqual(dek());
    });

    it('opens it the way sync does (Encryption.decryptEncryptionKey = 0x00 + libsodium box)', async () => {
        await libsodium.ready;
        const wrapped = decodeBase64(V.wrapped);
        expect(wrapped[0]).toBe(0);
        const rest = wrapped.slice(1);
        const opened = libsodium.crypto_box_open_easy(rest.slice(56), rest.slice(32, 56), rest.slice(0, 32), recipient());
        expect(opened).toEqual(dek());
    });

    it('rejects a wrong key or a malformed wrap', () => {
        expect(openAgentArtifactDek(decodeBase64(V.wrapped), pattern(32, 9))).toBeNull();
        expect(openAgentArtifactDek(decodeBase64(V.wrapped).slice(1), recipient())).toBeNull();
    });

    it('decrypts the header and body bundles', async () => {
        expect(await decryptAgentArtifactHeader(V.headerBundle, dek())).toEqual(V.header);
        expect(await decryptAgentArtifactBody(V.bodyBundle, dek())).toEqual(V.body);
    });

    it('re-encrypts to the exact vector bytes with the vector nonce', async () => {
        const header = await encryptAgentArtifactValue(V.header as never, dek(), pattern(V.headerNonce.length, V.headerNonce.start));
        expect(encodeBase64(header)).toBe(V.headerBundle);
        const body = await encryptAgentArtifactValue(V.body as never, dek(), pattern(V.bodyNonce.length, V.bodyNonce.start));
        expect(encodeBase64(body)).toBe(V.bodyBundle);
    });

    it('fails closed on a tampered bundle or a wrong DEK', async () => {
        const bundle = decodeBase64(V.bodyBundle);
        bundle[20] ^= 1;
        expect(await decryptAgentArtifactBundle(bundle, dek())).toBeNull();
        expect(await decryptAgentArtifactBody(V.bodyBundle, pattern(32, 2))).toBeNull();
        expect(await decryptAgentArtifactHeader('not base64 !!', dek())).toBeNull();
    });
});
