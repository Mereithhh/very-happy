/**
 * B-994 Artifacts v2 — Web crypto (spec `2026-11-artifacts-v2.md` §2 加密).
 *
 * The wrapped DEK uses the session DEK layout (`0x00 ‖ ephPub ‖ nonce ‖
 * box`), opened with the account content key (tweetnacl box). Header and
 * body are AES-256-GCM bundles `0x00 ‖ nonce(12) ‖ ct ‖ tag(16)` whose
 * plaintext is `JSON.stringify(value)` as UTF-8. Kept separate from the v1
 * `artifactEncryption.ts` (guarded, never touched).
 */
import nacl from 'tweetnacl';
import {
    AGENT_ARTIFACT_BUNDLE,
    agentArtifactPlaintextBytes,
    parseAgentArtifactBody,
    parseAgentArtifactHeader,
    splitAgentArtifactBundle,
    splitAgentArtifactWrappedDek,
    type AgentArtifactBody,
    type AgentArtifactHeader,
} from '@slopus/happy-wire';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';

/** Opens a wrapped DEK with the account content secret key; null on any mismatch. */
export function openAgentArtifactDek(wrapped: Uint8Array, contentSecretKey: Uint8Array): Uint8Array | null {
    const parts = splitAgentArtifactWrappedDek(wrapped);
    if (!parts) return null;
    try {
        return nacl.box.open(parts.box, parts.nonce, parts.ephemeralPublicKey, contentSecretKey) ?? null;
    } catch {
        return null;
    }
}

async function importDek(dek: Uint8Array, usage: 'encrypt' | 'decrypt'): Promise<CryptoKey> {
    return crypto.subtle.importKey('raw', dek as BufferSource, { name: 'AES-GCM' }, false, [usage]);
}

/** Decrypts one bundle to its plaintext bytes; null when the layout or tag is wrong. */
export async function decryptAgentArtifactBundle(bundle: Uint8Array, dek: Uint8Array): Promise<Uint8Array | null> {
    const parts = splitAgentArtifactBundle(bundle);
    if (!parts) return null;
    const sealed = new Uint8Array(parts.ciphertext.length + parts.tag.length);
    sealed.set(parts.ciphertext);
    sealed.set(parts.tag, parts.ciphertext.length);
    try {
        const key = await importDek(dek, 'decrypt');
        return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: parts.nonce as BufferSource }, key, sealed as BufferSource));
    } catch {
        return null;
    }
}

/** Encrypts a header (rename) into a bundle. `nonce` is only for tests. */
export async function encryptAgentArtifactValue(value: AgentArtifactHeader | AgentArtifactBody, dek: Uint8Array, nonce?: Uint8Array): Promise<Uint8Array> {
    const iv = nonce ?? crypto.getRandomValues(new Uint8Array(AGENT_ARTIFACT_BUNDLE.nonceBytes));
    const key = await importDek(dek, 'encrypt');
    const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv as BufferSource }, key, agentArtifactPlaintextBytes(value) as BufferSource));
    const out = new Uint8Array(1 + iv.length + sealed.length);
    out[0] = AGENT_ARTIFACT_BUNDLE.version;
    out.set(iv, 1);
    out.set(sealed, 1 + iv.length);
    return out;
}

export async function decryptAgentArtifactHeader(headerB64: string, dek: Uint8Array): Promise<AgentArtifactHeader | null> {
    const bytes = await decryptB64(headerB64, dek);
    return bytes ? parseAgentArtifactHeader(bytes) : null;
}

export async function decryptAgentArtifactBody(bodyB64: string, dek: Uint8Array): Promise<AgentArtifactBody | null> {
    const bytes = await decryptB64(bodyB64, dek);
    return bytes ? parseAgentArtifactBody(bytes) : null;
}

async function decryptB64(value: string, dek: Uint8Array): Promise<Uint8Array | null> {
    let bundle: Uint8Array;
    try { bundle = decodeBase64(value); } catch { return null; }
    return decryptAgentArtifactBundle(bundle, dek);
}

export async function encryptAgentArtifactHeaderB64(header: AgentArtifactHeader, dek: Uint8Array): Promise<string> {
    return encodeBase64(await encryptAgentArtifactValue(header, dek));
}
