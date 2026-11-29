/**
 * B-994c where an artifact DEK comes from (spec §3「密钥来源」).
 *
 * Verified first (B-994c): a `dataKey` login holds only the account content
 * PUBLIC key plus a random per-machine key (`persistence.ts` Credentials,
 * `ui/auth.ts`), so it can wrap a new DEK but cannot open a DEK wrapped on
 * another machine or in the Web. Order of sources:
 *   1. this machine's cache `$HAPPY_HOME_DIR/artifacts/keys.json` (0600),
 *      written before every create, so retries and later versions work;
 *   2. the account content secret key, when this machine has one: a legacy
 *      login (`access.key` secret) or `agent.key` of the same account
 *      (`resume/localHappyAgentAuth.ts`), which opens any wrapped DEK.
 * Neither → the caller publishes a new artifact instead (publish) or reports
 * it cannot decrypt (get). No server-side plaintext entry point is added.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { configuration } from '@/configuration';
import { decodeBase64, encodeBase64 } from '@/api/encryption';
import type { Credentials } from '@/persistence';
import { deriveContentKeyPair, readLocalHappyAgentCredentials } from '@/resume/localHappyAgentAuth';
import { unwrapArtifactDek } from './crypto';

export type ArtifactKeyMaterial = {
    /** Wraps a new DEK. */
    contentPublicKey: Uint8Array;
    /** Opens any DEK of the account; null on a dataKey login without agent.key. */
    contentSecretKey: Uint8Array | null;
};

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
    return a.length === b.length && a.every((value, index) => value === b[index]);
}

export function artifactKeyMaterial(credentials: Credentials, readAgentKey: () => { contentKeyPair: { publicKey: Uint8Array; secretKey: Uint8Array } } | null = () => readLocalHappyAgentCredentials()): ArtifactKeyMaterial {
    if (credentials.encryption.type === 'legacy') {
        const pair = deriveContentKeyPair(credentials.encryption.secret);
        return { contentPublicKey: pair.publicKey, contentSecretKey: pair.secretKey };
    }
    const publicKey = credentials.encryption.publicKey;
    // agent.key may belong to another account: use it only when its content public key is ours.
    const agent = readAgentKey();
    const secretKey = agent && sameBytes(agent.contentKeyPair.publicKey, publicKey) ? agent.contentKeyPair.secretKey : null;
    return { contentPublicKey: publicKey, contentSecretKey: secretKey };
}

type CacheFile = { v: 1; keys: Record<string, { dek: string; at: number }> };

export function artifactKeyCachePath(happyHomeDir: string = configuration.happyHomeDir): string {
    return join(happyHomeDir, 'artifacts', 'keys.json');
}

function readCache(path: string): CacheFile {
    try {
        if (!existsSync(path)) return { v: 1, keys: {} };
        const parsed = JSON.parse(readFileSync(path, 'utf8'));
        return parsed && parsed.v === 1 && parsed.keys && typeof parsed.keys === 'object' ? parsed : { v: 1, keys: {} };
    } catch {
        return { v: 1, keys: {} };
    }
}

export function readCachedArtifactDek(artifactId: string, path: string = artifactKeyCachePath()): Uint8Array | null {
    const entry = readCache(path).keys[artifactId];
    if (!entry || typeof entry.dek !== 'string') return null;
    try {
        const dek = decodeBase64(entry.dek);
        return dek.length === 32 ? dek : null;
    } catch {
        return null;
    }
}

/** Atomic write, directory 0700, file 0600. */
export function writeCachedArtifactDek(artifactId: string, dek: Uint8Array, path: string = artifactKeyCachePath()): void {
    const dir = join(path, '..');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const cache = readCache(path);
    cache.keys[artifactId] = { dek: encodeBase64(dek), at: Date.now() };
    const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, JSON.stringify(cache), { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, path);
}

export function forgetCachedArtifactDek(artifactId: string, path: string = artifactKeyCachePath()): void {
    const cache = readCache(path);
    if (!cache.keys[artifactId]) return;
    delete cache.keys[artifactId];
    const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, JSON.stringify(cache), { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, path);
}

/** The DEK of an existing artifact: local cache first, then the content secret key; null = this machine cannot open it. */
export function resolveArtifactDek(artifactId: string, wrapped: Uint8Array, keys: ArtifactKeyMaterial, cachePath: string = artifactKeyCachePath()): Uint8Array | null {
    const cached = readCachedArtifactDek(artifactId, cachePath);
    if (cached) return cached;
    return keys.contentSecretKey ? unwrapArtifactDek(wrapped, keys.contentSecretKey) : null;
}
