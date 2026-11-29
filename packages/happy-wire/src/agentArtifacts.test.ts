import { createCipheriv, createDecipheriv } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
    AGENT_ARTIFACT_ERROR_STATUS,
    AGENT_ARTIFACT_ERRORS,
    AGENT_ARTIFACT_LIMITS,
    AGENT_ARTIFACT_TOOL_NAMES,
    AGENT_ARTIFACT_TOOL_SCHEMAS,
    AGENT_ARTIFACT_WRAPPED_DEK,
    AgentArtifactCreateRequestSchema,
    AgentArtifactPublishReceiptSchema,
    AgentArtifactPublishRequestSchema,
    AgentArtifactShareLinkCreateRequestSchema,
    agentArtifactPlaintextBytes,
    agentArtifactSharePath,
    agentArtifactVersionsToPrune,
    formatAgentArtifactCliReceipt,
    inferAgentArtifactKind,
    joinAgentArtifactBundle,
    parseAgentArtifactBody,
    parseAgentArtifactCliReceipt,
    parseAgentArtifactHeader,
    parseAgentArtifactUpdate,
    resolveAgentArtifactVersionsKept,
    splitAgentArtifactBundle,
    splitAgentArtifactWrappedDek,
} from './agentArtifacts';
import { AGENT_ARTIFACT_TEST_VECTORS as V, agentArtifactTestPattern } from './agentArtifactTestVectors';

const pattern = (p: { length: number; start: number }) => agentArtifactTestPattern(p.length, p.start);
const b64 = (s: string) => new Uint8Array(Buffer.from(s, 'base64'));
const ID = '0b6f3c1e-2a4d-4e8f-9a1b-3c5d7e9f1a2b';

function encrypt(plaintext: Uint8Array, dek: Uint8Array, nonce: Uint8Array): Uint8Array {
    const cipher = createCipheriv('aes-256-gcm', dek, nonce);
    const ciphertext = new Uint8Array(Buffer.concat([cipher.update(plaintext), cipher.final()]));
    return joinAgentArtifactBundle({ nonce, ciphertext, tag: new Uint8Array(cipher.getAuthTag()) });
}

function decrypt(bundle: Uint8Array, dek: Uint8Array): Uint8Array | null {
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

describe('crypto vectors (same layout as sessions)', () => {
    const dek = pattern(V.dek);

    it('re-derives the header and body bundles byte for byte', () => {
        expect(Buffer.from(encrypt(agentArtifactPlaintextBytes(V.header), dek, pattern(V.headerNonce))).toString('base64')).toBe(V.headerBundle);
        expect(Buffer.from(encrypt(agentArtifactPlaintextBytes(V.body), dek, pattern(V.bodyNonce))).toString('base64')).toBe(V.bodyBundle);
    });

    it('round-trips: decrypt the vectors and parse header/body', () => {
        const header = parseAgentArtifactHeader(decrypt(b64(V.headerBundle), dek)!);
        const body = parseAgentArtifactBody(decrypt(b64(V.bodyBundle), dek)!);
        expect(header).toEqual(V.header);
        expect(body).toEqual(V.body);
    });

    it('rejects a tampered bundle and a wrong key', () => {
        const tampered = b64(V.bodyBundle);
        tampered[20] ^= 1;
        expect(decrypt(tampered, dek)).toBeNull();
        const wrongKey = new Uint8Array(dek);
        wrongKey[0] ^= 1;
        expect(decrypt(b64(V.bodyBundle), wrongKey)).toBeNull();
    });

    it('bundle split refuses wrong version byte and short input', () => {
        const bundle = b64(V.headerBundle);
        expect(splitAgentArtifactBundle(bundle)?.nonce).toEqual(pattern(V.headerNonce));
        const v1 = new Uint8Array(bundle);
        v1[0] = 1;
        expect(splitAgentArtifactBundle(v1)).toBeNull();
        expect(splitAgentArtifactBundle(new Uint8Array(28))).toBeNull();
    });

    it('wrapped DEK has the session layout: 0x00 || ephPub(32) || nonce(24) || box(48)', () => {
        const wrapped = b64(V.wrapped);
        expect(wrapped.length).toBe(AGENT_ARTIFACT_WRAPPED_DEK.totalBytes);
        const parts = splitAgentArtifactWrappedDek(wrapped)!;
        expect(parts.nonce).toEqual(pattern(V.wrapNonce));
        expect(parts.box.length).toBe(48);
        expect(splitAgentArtifactWrappedDek(wrapped.slice(1))).toBeNull();
    });

    it('header parser keeps unknown fields and rejects non-v1', () => {
        const enc = (v: unknown) => new TextEncoder().encode(JSON.stringify(v));
        expect(parseAgentArtifactHeader(enc({ v: 1, title: 'x', future: 1 }))).toEqual({ v: 1, title: 'x', future: 1 });
        expect(parseAgentArtifactHeader(enc({ title: 'legacy v1 header' }))).toBeNull();
        expect(parseAgentArtifactHeader(new Uint8Array([0xff]))).toBeNull();
        expect(parseAgentArtifactBody(enc({ v: 1, kind: 'image', encoding: 'utf8', content: '' }))).toBeNull();
    });
});

describe('version pruning boundaries', () => {
    const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

    it('keeps exactly 20: 19 and 20 versions prune nothing, 21 prunes v1, 22 prunes v1-v2', () => {
        expect(agentArtifactVersionsToPrune(range(19))).toEqual([]);
        expect(agentArtifactVersionsToPrune(range(20))).toEqual([]);
        expect(agentArtifactVersionsToPrune(range(21))).toEqual([1]);
        expect(agentArtifactVersionsToPrune(range(22))).toEqual([1, 2]);
    });

    it('handles gaps, unsorted input and duplicates', () => {
        expect(agentArtifactVersionsToPrune([30, 5, 7, 5, 40, 41], 3)).toEqual([5, 7]);
        expect(agentArtifactVersionsToPrune([], 20)).toEqual([]);
    });

    it('never prunes the newest version', () => {
        expect(agentArtifactVersionsToPrune([1, 2, 3], 0)).toEqual([1, 2]);
        expect(agentArtifactVersionsToPrune([1, 2, 3], -5)).toEqual([1, 2]);
    });

    it('env override is clamped to 1..100', () => {
        expect(resolveAgentArtifactVersionsKept(undefined)).toBe(20);
        expect(resolveAgentArtifactVersionsKept('')).toBe(20);
        expect(resolveAgentArtifactVersionsKept('abc')).toBe(20);
        expect(resolveAgentArtifactVersionsKept('0')).toBe(1);
        expect(resolveAgentArtifactVersionsKept('5')).toBe(5);
        expect(resolveAgentArtifactVersionsKept('1000')).toBe(100);
    });
});

describe('kind inference', () => {
    it('maps supported extensions and refuses others', () => {
        expect(inferAgentArtifactKind('report.HTML')).toEqual({ kind: 'html' });
        expect(inferAgentArtifactKind('a/b/notes.md')).toEqual({ kind: 'markdown' });
        expect(inferAgentArtifactKind('chart.svg')).toEqual({ kind: 'svg' });
        expect(inferAgentArtifactKind('shot.jpg')).toEqual({ kind: 'image', mime: 'image/jpeg' });
        expect(inferAgentArtifactKind('data.csv')).toBeNull();
        expect(inferAgentArtifactKind('.env')).toBeNull();
        expect(inferAgentArtifactKind('Makefile')).toBeNull();
    });
});

describe('request schemas', () => {
    const create = { id: ID, dataEncryptionKey: 'AA==', header: 'AA==', kind: 'html', sizeBytes: 10, body: 'AA==' };

    it('create is strict and bounded', () => {
        expect(AgentArtifactCreateRequestSchema.safeParse(create).success).toBe(true);
        expect(AgentArtifactCreateRequestSchema.safeParse({ ...create, snapshot: true }).success).toBe(false);
        expect(AgentArtifactCreateRequestSchema.safeParse({ ...create, kind: 'pdf' }).success).toBe(false);
        expect(AgentArtifactCreateRequestSchema.safeParse({ ...create, sizeBytes: AGENT_ARTIFACT_LIMITS.sourceBytes + 1 }).success).toBe(false);
        expect(AgentArtifactCreateRequestSchema.safeParse({ ...create, id: 'not-a-uuid' }).success).toBe(false);
    });

    it('publish needs expectedVersion; header and expectedHeaderVersion go together', () => {
        const publish = { expectedVersion: 3, kind: 'markdown', sizeBytes: 1, body: 'AA==' };
        expect(AgentArtifactPublishRequestSchema.safeParse(publish).success).toBe(true);
        expect(AgentArtifactPublishRequestSchema.safeParse({ ...publish, expectedVersion: undefined }).success).toBe(false);
        expect(AgentArtifactPublishRequestSchema.safeParse({ ...publish, header: 'AA==' }).success).toBe(false);
        expect(AgentArtifactPublishRequestSchema.safeParse({ ...publish, header: 'AA==', expectedHeaderVersion: 1 }).success).toBe(true);
    });

    it('share link expiry is one of 1/7/30 days or never', () => {
        expect(AgentArtifactShareLinkCreateRequestSchema.safeParse({}).success).toBe(true);
        expect(AgentArtifactShareLinkCreateRequestSchema.safeParse({ expiresInDays: null, pinnedVersion: 2 }).success).toBe(true);
        expect(AgentArtifactShareLinkCreateRequestSchema.safeParse({ expiresInDays: 14 }).success).toBe(false);
        expect(agentArtifactSharePath('lnk1', 'sec')).toBe('/a/lnk1#sec');
    });
});

describe('error codes', () => {
    it('every code has a status and quota codes match AccountResourceLimitError naming', () => {
        for (const code of Object.values(AGENT_ARTIFACT_ERRORS)) expect(AGENT_ARTIFACT_ERROR_STATUS[code]).toBeGreaterThanOrEqual(400);
        // `${resource}_${kind}_quota_exceeded` with resource `agent_artifact`; v1 uses `artifact_*`.
        expect(AGENT_ARTIFACT_ERRORS.bytesQuota).toBe('agent_artifact_bytes_quota_exceeded');
        expect(AGENT_ARTIFACT_ERROR_STATUS.agent_artifact_bytes_quota_exceeded).toBe(413);
        expect(AGENT_ARTIFACT_ERROR_STATUS.agent_artifact_count_quota_exceeded).toBe(429);
        expect(Object.values(AGENT_ARTIFACT_ERRORS).every(code => code.startsWith('agent_artifact_'))).toBe(true);
    });
});

describe('socket update bodies', () => {
    it('parses v2 bodies and ignores v1 / unknown ones', () => {
        expect(parseAgentArtifactUpdate({ t: 'agent-artifact-delete', artifactId: ID })).toEqual({ t: 'agent-artifact-delete', artifactId: ID });
        expect(parseAgentArtifactUpdate({ t: 'new-artifact', artifactId: ID })).toBeNull();
        expect(parseAgentArtifactUpdate({ t: 'update-artifact', artifactId: ID })).toBeNull();
        expect(parseAgentArtifactUpdate({ t: 'agent-artifact' })).toBeNull();
        expect(parseAgentArtifactUpdate(null)).toBeNull();
    });
});

describe('MCP tools and CLI receipt', () => {
    it('declares exactly publish/get/list with no delete or share tool', () => {
        expect(Object.keys(AGENT_ARTIFACT_TOOL_SCHEMAS).sort()).toEqual([...AGENT_ARTIFACT_TOOL_NAMES].sort());
        expect(AGENT_ARTIFACT_TOOL_NAMES).toEqual(['artifact_publish', 'artifact_get', 'artifact_list']);
        expect(Object.keys(AGENT_ARTIFACT_TOOL_SCHEMAS.artifact_publish.inputSchema)).toEqual(['path', 'title', 'artifact_id', 'kind']);
        expect(AGENT_ARTIFACT_TOOL_SCHEMAS.artifact_get.readOnly).toBe(true);
    });

    it('publish receipt round-trips through its schema', () => {
        const receipt = { artifactId: ID, version: 2, title: 'Board', kind: 'html', sizeBytes: 5, url: `/artifacts/${ID}`, created: false, prunedVersions: [] };
        expect(AgentArtifactPublishReceiptSchema.parse(receipt)).toEqual(receipt);
    });

    it('CLI receipt is recognised only on the last non-empty line', () => {
        const line = formatAgentArtifactCliReceipt(ID, 3);
        expect(line).toBe(`artifact: ${ID} v3`);
        expect(parseAgentArtifactCliReceipt(`uploading…\n${line}\n\n`)).toEqual({ artifactId: ID, version: 3 });
        expect(parseAgentArtifactCliReceipt(`${line}\nsomething else`)).toBeNull();
        expect(parseAgentArtifactCliReceipt(`artifact: ${ID} v0`)).toBeNull();
        expect(parseAgentArtifactCliReceipt('artifact: not-an-id v1')).toBeNull();
    });
});
