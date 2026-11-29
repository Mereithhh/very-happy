/**
 * B-994c Artifacts v2 crypto (spec §2「加密」). Same layout as sessions:
 * a per-artifact 32-byte DEK wrapped for the account content public key
 * (`0x00 || ephPub(32) || nonce(24) || box`), header and body as AES-256-GCM
 * bundles (`0x00 || nonce(12) || ct || tag(16)`) of `JSON.stringify(value)`.
 * The wire package fixes the layout; `AGENT_ARTIFACT_TEST_VECTORS` lock it.
 */
import { createDecipheriv } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import {
    AGENT_ARTIFACT_DEK_BYTES, AGENT_ARTIFACT_WRAPPED_DEK, splitAgentArtifactBundle, splitAgentArtifactWrappedDek,
    parseAgentArtifactBody, parseAgentArtifactHeader, type AgentArtifactBody, type AgentArtifactHeader,
} from '@slopus/happy-wire';
import { encryptWithDataKey, getRandomBytes, libsodiumEncryptForPublicKey } from '@/api/encryption';

export function generateArtifactDek(): Uint8Array {
    return getRandomBytes(AGENT_ARTIFACT_DEK_BYTES);
}

/** `0x00 || ephemeralPublicKey || nonce || box(dek)` for the account content public key (105 bytes). */
export function wrapArtifactDek(dek: Uint8Array, contentPublicKey: Uint8Array): Uint8Array {
    const boxed = libsodiumEncryptForPublicKey(dek, contentPublicKey);
    const out = new Uint8Array(1 + boxed.length);
    out[0] = AGENT_ARTIFACT_WRAPPED_DEK.version;
    out.set(boxed, 1);
    return out;
}

/** Opens a wrapped DEK with the account content secret key; null when it is not ours or malformed. */
export function unwrapArtifactDek(wrapped: Uint8Array, contentSecretKey: Uint8Array): Uint8Array | null {
    const parts = splitAgentArtifactWrappedDek(wrapped);
    if (!parts) return null;
    const opened = tweetnacl.box.open(parts.box, parts.nonce, parts.ephemeralPublicKey, contentSecretKey);
    return opened && opened.length === AGENT_ARTIFACT_DEK_BYTES ? new Uint8Array(opened) : null;
}

export function encryptArtifactJson(dek: Uint8Array, value: AgentArtifactHeader | AgentArtifactBody): Uint8Array {
    return encryptWithDataKey(value, dek);
}

/** AES-256-GCM bundle → plaintext bytes; null on any failure (wrong key, tampered, not a v0 bundle). */
export function openArtifactBundle(dek: Uint8Array, bundle: Uint8Array): Uint8Array | null {
    const parts = splitAgentArtifactBundle(bundle);
    if (!parts) return null;
    try {
        const decipher = createDecipheriv('aes-256-gcm', dek, parts.nonce);
        decipher.setAuthTag(parts.tag);
        return new Uint8Array(Buffer.concat([decipher.update(parts.ciphertext), decipher.final()]));
    } catch {
        return null;
    }
}

export function decryptArtifactHeader(dek: Uint8Array, bundle: Uint8Array): AgentArtifactHeader | null {
    const bytes = openArtifactBundle(dek, bundle);
    return bytes ? parseAgentArtifactHeader(bytes) : null;
}

export function decryptArtifactBody(dek: Uint8Array, bundle: Uint8Array): AgentArtifactBody | null {
    const bytes = openArtifactBundle(dek, bundle);
    return bytes ? parseAgentArtifactBody(bytes) : null;
}

/** Content key pair from a legacy account secret (same derivation as the Web / `localHappyAgentAuth.ts`). */
export { deriveContentKeyPair } from '@/resume/localHappyAgentAuth';
