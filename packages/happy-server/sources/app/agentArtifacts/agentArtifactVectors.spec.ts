import { describe, expect, it } from 'vitest';
import tweetnacl from 'tweetnacl';
import {
    AGENT_ARTIFACT_TEST_VECTORS as V,
    AgentArtifactBodySchema,
    AgentArtifactHeaderSchema,
    agentArtifactTestPattern,
    splitAgentArtifactWrappedDek,
} from '@slopus/happy-wire';
import { decryptWithDataKey, encryptWithDataKey, unwrapDataEncryptionKey, wrapDataEncryptionKey } from '@/app/session/sessionCrypto';
import { decodeAgentArtifactBase64 } from './agentArtifactStore';

/**
 * B-994: the server opens the shared Artifacts v2 vectors with ITS OWN crypto
 * (sessionCrypto: tweetnacl box + node AES-256-GCM) — the same functions the
 * public link route uses to serve plaintext.
 */
describe('B-994 AGENT_ARTIFACT_TEST_VECTORS with the server crypto', () => {
    const recipientSecret = agentArtifactTestPattern(V.recipient.length, V.recipient.start);
    const recipient = tweetnacl.box.keyPair.fromSecretKey(recipientSecret);
    const dek = agentArtifactTestPattern(V.dek.length, V.dek.start);
    const bytes = (b64: string) => new Uint8Array(Buffer.from(b64, 'base64'));

    it('the recipient pattern has the published public key', () => {
        expect(Buffer.from(recipient.publicKey).toString('hex')).toBe(V.recipient.publicHex);
    });

    it('opens the wrapped DEK', () => {
        const wrapped = bytes(V.wrapped);
        expect(splitAgentArtifactWrappedDek(wrapped)).not.toBeNull();
        const opened = unwrapDataEncryptionKey(wrapped, recipient);
        expect(opened && Buffer.from(opened).equals(Buffer.from(dek))).toBe(true);
        // A wrong recipient cannot.
        expect(unwrapDataEncryptionKey(wrapped, tweetnacl.box.keyPair.fromSecretKey(agentArtifactTestPattern(32, 102)))).toBeNull();
    });

    it('decrypts the header and body bundles to the vector plaintext (wire schemas accept them)', () => {
        const opened = unwrapDataEncryptionKey(bytes(V.wrapped), recipient)!;
        const header = decryptWithDataKey(bytes(V.headerBundle), opened);
        const body = decryptWithDataKey(bytes(V.bodyBundle), opened);
        expect(header).toEqual(V.header);
        expect(body).toEqual(V.body);
        expect(AgentArtifactHeaderSchema.parse(header).title).toBe('Weekly board');
        expect(AgentArtifactBodySchema.parse(body)).toMatchObject({ kind: 'html', encoding: 'utf8' });
        // Tampering fails closed.
        const tampered = bytes(V.bodyBundle); tampered[20] ^= 1;
        expect(decryptWithDataKey(tampered, opened)).toBeNull();
    });

    it('round-trips its own wrap / encrypt through the same layout', () => {
        const wrapped = wrapDataEncryptionKey(dek, recipient.publicKey);
        expect(splitAgentArtifactWrappedDek(wrapped)).not.toBeNull();
        expect(Buffer.from(unwrapDataEncryptionKey(wrapped, recipient)!).equals(Buffer.from(dek))).toBe(true);
        expect(decryptWithDataKey(encryptWithDataKey(V.body, dek), dek)).toEqual(V.body);
    });

    it('decodes the vector base64 canonically and refuses non-canonical / oversized input without throwing', () => {
        expect(decodeAgentArtifactBase64(V.wrapped, 4096)).toHaveLength(105);
        expect(decodeAgentArtifactBase64('AB==', 10)).toBeNull();      // non-zero pad bits
        expect(decodeAgentArtifactBase64('AAA', 10)).toBeNull();       // not a multiple of 4
        expect(decodeAgentArtifactBase64('AA-_', 10)).toBeNull();      // base64url alphabet
        expect(decodeAgentArtifactBase64('AAAAAAAA', 5)).toBe('too-large');
        const big = Buffer.alloc(8 * 1024 * 1024, 1).toString('base64');
        expect(decodeAgentArtifactBase64(big, 8 * 1024 * 1024)).toHaveLength(8 * 1024 * 1024);
    });
});
