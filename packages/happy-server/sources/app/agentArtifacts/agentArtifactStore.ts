/**
 * B-994 Artifacts v2 store (specs/2026-11-artifacts-v2.md §2, §8).
 *
 * New tables only (`AgentArtifact*`); the v1 `Artifact` table and its quota
 * resource `artifact` are never read or written here. Every publish writes a
 * version row and prunes the oldest beyond `AGENT_ARTIFACT_VERSIONS_KEPT`
 * (default 20) in the same transaction. Quota is the separate resource
 * `agent_artifact`: artifact count, and bytes of every header, wrapped DEK
 * and retained version body.
 */
import type { AgentArtifact, AgentArtifactVersion, Prisma } from '@prisma/client';
import {
    AGENT_ARTIFACT_LIMITS,
    AGENT_ARTIFACT_QUOTA,
    agentArtifactVersionsToPrune,
    resolveAgentArtifactVersionsKept,
    splitAgentArtifactBundle,
    splitAgentArtifactWrappedDek,
    type AgentArtifactCreateRequest,
    type AgentArtifactHeaderUpdateRequest,
    type AgentArtifactPublishRequest,
    type AgentArtifactSummary,
    type AgentArtifactVersionMeta,
} from '@slopus/happy-wire';
import {
    assertAccountResourceQuota,
    configuredResourceLimit,
    enforceAccountWriteRate,
    lockAccountResources,
} from '@/app/api/resourceLimits';
import { db } from '@/storage/db';
import { inTx, type Tx } from '@/storage/inTx';
import { AgentArtifactError } from './agentArtifactErrors';

const RESOURCE = 'agent_artifact' as const;

// ---------------------------------------------------------------- views

const encode = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');

type ArtifactWithLinkCount = AgentArtifact & { _count?: { shareLinks: number } };

/** Links that still open: not revoked, not expired. */
export function activeShareLinkWhere(now = new Date()): Prisma.AgentArtifactShareLinkWhereInput {
    return { revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] };
}

function withLinkCount(now = new Date()) {
    return { _count: { select: { shareLinks: { where: activeShareLinkWhere(now) } } } } as const;
}

export function toAgentArtifactSummary(row: ArtifactWithLinkCount): AgentArtifactSummary {
    return {
        id: row.id,
        sessionId: row.sessionId,
        kind: row.kind,
        sizeBytes: row.sizeBytes,
        latestVersion: row.latestVersion,
        header: encode(row.header),
        headerVersion: row.headerVersion,
        dataEncryptionKey: encode(row.dataEncryptionKey),
        activeShareLinks: row._count?.shareLinks ?? 0,
        seq: row.seq,
        createdAt: row.createdAt.getTime(),
        updatedAt: row.updatedAt.getTime(),
    };
}

export function toAgentArtifactVersionMeta(row: Pick<AgentArtifactVersion, 'version' | 'kind' | 'sizeBytes' | 'sessionId' | 'createdAt'>): AgentArtifactVersionMeta {
    return { version: row.version, kind: row.kind, sizeBytes: row.sizeBytes, sessionId: row.sessionId, createdAt: row.createdAt.getTime() };
}

// ---------------------------------------------------------------- input checks

const BASE64_CHARS = /^[A-Za-z0-9+/]*={0,2}$/;

/**
 * Canonical standard base64 → Buffer (Prisma's Bytes input shape, see prismaBytes.ts).
 * Not `decodePrismaBytes`: its grouped regex overflows the stack on inputs of a few MB,
 * and a body bundle may be 8 MB. Size is checked before decoding.
 */
export function decodeAgentArtifactBase64(value: string, maxBytes: number): Uint8Array<ArrayBuffer> | 'too-large' | null {
    if (value.length % 4 !== 0 || !BASE64_CHARS.test(value)) return null;
    const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
    if ((value.length / 4) * 3 - padding > maxBytes) return 'too-large';
    const bytes = Buffer.from(value, 'base64');
    if (bytes.toString('base64') !== value) return null;
    return bytes as unknown as Uint8Array<ArrayBuffer>;
}

function decodeField(value: string, maxBytes: number, tooLarge: 'invalid' | 'tooLarge' = 'invalid'): Uint8Array<ArrayBuffer> {
    const bytes = decodeAgentArtifactBase64(value, maxBytes);
    if (bytes === 'too-large') {
        throw new AgentArtifactError(tooLarge === 'tooLarge' ? 'agent_artifact_too_large' : 'agent_artifact_invalid');
    }
    if (!bytes) throw new AgentArtifactError('agent_artifact_invalid');
    return bytes;
}

/** Body bundle: base64, ≤ 8 MB, `0x00 || nonce || ct || tag`. Over the size is 413 `too_large`. */
function decodeBody(value: string): Uint8Array<ArrayBuffer> {
    const bytes = decodeField(value, AGENT_ARTIFACT_LIMITS.bodyCipherBytes, 'tooLarge');
    if (!splitAgentArtifactBundle(bytes)) throw new AgentArtifactError('agent_artifact_invalid');
    return bytes;
}

function decodeHeader(value: string): Uint8Array<ArrayBuffer> {
    const bytes = decodeField(value, AGENT_ARTIFACT_LIMITS.headerCipherBytes);
    if (!splitAgentArtifactBundle(bytes)) throw new AgentArtifactError('agent_artifact_invalid');
    return bytes;
}

function decodeDataKey(value: string): Uint8Array<ArrayBuffer> {
    const bytes = decodeField(value, AGENT_ARTIFACT_LIMITS.dataKeyBytes);
    if (!splitAgentArtifactWrappedDek(bytes)) throw new AgentArtifactError('agent_artifact_invalid');
    return bytes;
}

/** A session id the caller does not own (or that does not exist) is dropped, never stored or linked. */
async function ownedSessionId(tx: Tx, accountId: string, sessionId: string | undefined): Promise<string | null> {
    if (!sessionId) return null;
    const session = await tx.session.findFirst({ where: { id: sessionId, accountId }, select: { id: true } });
    return session?.id ?? null;
}

// ---------------------------------------------------------------- quota

async function usage(tx: Tx, accountId: string): Promise<{ count: number; bytes: number }> {
    const rows = await tx.$queryRawUnsafe<Array<{ count: bigint; bytes: bigint }>>(
        `SELECT
            (SELECT COUNT(*) FROM "AgentArtifact" WHERE "accountId" = $1)::bigint AS "count",
            (COALESCE((SELECT SUM(octet_length("header") + octet_length("dataEncryptionKey"))
                       FROM "AgentArtifact" WHERE "accountId" = $1), 0)
             + COALESCE((SELECT SUM(octet_length(v."body"))
                         FROM "AgentArtifactVersion" v JOIN "AgentArtifact" a ON a."id" = v."artifactId"
                         WHERE a."accountId" = $1), 0))::bigint AS "bytes"`,
        accountId,
    );
    return { count: Number(rows[0]?.count ?? 0), bytes: Number(rows[0]?.bytes ?? 0) };
}

async function assertQuota(tx: Tx, accountId: string, delta: { count: number; bytes: number }): Promise<void> {
    assertAccountResourceQuota({
        resource: RESOURCE,
        current: await usage(tx, accountId),
        delta,
        limits: {
            count: configuredResourceLimit(AGENT_ARTIFACT_QUOTA.count.env, AGENT_ARTIFACT_QUOTA.count.fallback),
            bytes: configuredResourceLimit(AGENT_ARTIFACT_QUOTA.bytes.env, AGENT_ARTIFACT_QUOTA.bytes.fallback),
        },
    });
}

export async function enforceAgentArtifactWriteRate(accountId: string): Promise<void> {
    await enforceAccountWriteRate({
        accountId,
        resource: RESOURCE,
        envName: AGENT_ARTIFACT_QUOTA.writesPerMinute.env,
        fallback: AGENT_ARTIFACT_QUOTA.writesPerMinute.fallback,
    });
}

export function agentArtifactVersionsKept(): number {
    return resolveAgentArtifactVersionsKept(process.env[AGENT_ARTIFACT_QUOTA.versionsKeptEnv]);
}

// ---------------------------------------------------------------- reads

async function requireOwned(client: Tx | typeof db, accountId: string, id: string): Promise<ArtifactWithLinkCount> {
    const row = await client.agentArtifact.findFirst({ where: { id, accountId }, include: withLinkCount() });
    if (!row) throw new AgentArtifactError('agent_artifact_not_found');
    return row;
}

export async function getAgentArtifact(accountId: string, id: string): Promise<AgentArtifactSummary> {
    return toAgentArtifactSummary(await requireOwned(db, accountId, id));
}

type ListCursor = { u: number; id: string };

function encodeCursor(row: { updatedAt: Date; id: string }): string {
    return Buffer.from(JSON.stringify({ u: row.updatedAt.getTime(), id: row.id } satisfies ListCursor)).toString('base64url');
}

function decodeCursor(cursor: string): ListCursor {
    try {
        const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as Partial<ListCursor>;
        if (typeof value.u === 'number' && Number.isFinite(value.u) && typeof value.id === 'string' && value.id.length <= 64) {
            return { u: value.u, id: value.id };
        }
    } catch { /* fall through */ }
    throw new AgentArtifactError('agent_artifact_invalid');
}

/** Newest first (`updatedAt desc, id desc`), keyset paginated. */
export async function listAgentArtifacts(accountId: string, query: { sessionId?: string; limit?: number; cursor?: string }): Promise<{ items: AgentArtifactSummary[]; nextCursor: string | null }> {
    const limit = query.limit ?? AGENT_ARTIFACT_LIMITS.listPageDefault;
    const after = query.cursor ? decodeCursor(query.cursor) : null;
    const where: Prisma.AgentArtifactWhereInput = {
        accountId,
        ...(query.sessionId ? { sessionId: query.sessionId } : {}),
        ...(after ? {
            OR: [
                { updatedAt: { lt: new Date(after.u) } },
                { updatedAt: new Date(after.u), id: { lt: after.id } },
            ],
        } : {}),
    };
    const rows = await db.agentArtifact.findMany({
        where,
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
        take: limit + 1,
        include: withLinkCount(),
    });
    const page = rows.slice(0, limit);
    return {
        items: page.map(toAgentArtifactSummary),
        nextCursor: rows.length > limit ? encodeCursor(page[page.length - 1]) : null,
    };
}

export async function listAgentArtifactVersions(accountId: string, id: string): Promise<AgentArtifactVersionMeta[]> {
    await requireOwned(db, accountId, id);
    const rows = await db.agentArtifactVersion.findMany({
        where: { artifactId: id },
        orderBy: { version: 'desc' },
        select: { version: true, kind: true, sizeBytes: true, sessionId: true, createdAt: true },
    });
    return rows.map(toAgentArtifactVersionMeta);
}

export async function getAgentArtifactVersion(accountId: string, id: string, version: number): Promise<AgentArtifactVersionMeta & { body: string }> {
    await requireOwned(db, accountId, id);
    const row = await db.agentArtifactVersion.findUnique({ where: { artifactId_version: { artifactId: id, version } } });
    if (!row) throw new AgentArtifactError('agent_artifact_version_not_found');
    return { ...toAgentArtifactVersionMeta(row), body: encode(row.body) };
}

// ---------------------------------------------------------------- writes

export type AgentArtifactWriteResult = {
    artifact: AgentArtifactSummary;
    version: AgentArtifactVersionMeta;
    created: boolean;
    prunedVersions: number[];
};

/** POST /v2/artifacts. Idempotent per (account, id): a replay returns the stored artifact with `created: false`. */
export async function createAgentArtifact(accountId: string, input: AgentArtifactCreateRequest): Promise<AgentArtifactWriteResult> {
    const header = decodeHeader(input.header);
    const body = decodeBody(input.body);
    const dataEncryptionKey = decodeDataKey(input.dataEncryptionKey);
    await enforceAgentArtifactWriteRate(accountId);

    return inTx(async (tx) => {
        await lockAccountResources(tx, accountId);
        const existing = await tx.agentArtifact.findUnique({ where: { id: input.id }, include: withLinkCount() });
        if (existing) {
            if (existing.accountId !== accountId) throw new AgentArtifactError('agent_artifact_id_conflict');
            const latest = await tx.agentArtifactVersion.findUnique({
                where: { artifactId_version: { artifactId: existing.id, version: existing.latestVersion } },
                select: { version: true, kind: true, sizeBytes: true, sessionId: true, createdAt: true },
            });
            return {
                artifact: toAgentArtifactSummary(existing),
                version: latest ? toAgentArtifactVersionMeta(latest) : { version: existing.latestVersion, kind: existing.kind, sizeBytes: existing.sizeBytes, sessionId: null, createdAt: existing.updatedAt.getTime() },
                created: false,
                prunedVersions: [],
            };
        }

        await assertQuota(tx, accountId, { count: 1, bytes: header.byteLength + dataEncryptionKey.byteLength + body.byteLength });
        const sessionId = await ownedSessionId(tx, accountId, input.sessionId);
        const now = new Date();
        const artifact = await tx.agentArtifact.create({
            data: {
                id: input.id,
                accountId,
                sessionId,
                kind: input.kind,
                sizeBytes: input.sizeBytes,
                latestVersion: 1,
                header,
                headerVersion: 1,
                dataEncryptionKey,
                seq: 0,
                createdAt: now,
                updatedAt: now,
            },
            include: withLinkCount(),
        });
        const version = await tx.agentArtifactVersion.create({
            data: { artifactId: artifact.id, version: 1, kind: input.kind, sizeBytes: input.sizeBytes, body, sessionId, createdAt: now },
            select: { version: true, kind: true, sizeBytes: true, sessionId: true, createdAt: true },
        });
        return { artifact: toAgentArtifactSummary(artifact), version: toAgentArtifactVersionMeta(version), created: true, prunedVersions: [] };
    });
}

/** POST /v2/artifacts/:id/versions: optimistic on `latestVersion` (and `headerVersion` when renaming), then prune. */
export async function publishAgentArtifactVersion(accountId: string, id: string, input: AgentArtifactPublishRequest): Promise<AgentArtifactWriteResult> {
    const body = decodeBody(input.body);
    const header = input.header === undefined ? undefined : decodeHeader(input.header);
    await enforceAgentArtifactWriteRate(accountId);
    const keep = agentArtifactVersionsKept();

    return inTx(async (tx) => {
        await lockAccountResources(tx, accountId);
        const current = await requireOwned(tx, accountId, id);
        if (current.latestVersion !== input.expectedVersion) {
            throw new AgentArtifactError('agent_artifact_version_mismatch', { currentVersion: current.latestVersion });
        }
        if (header && current.headerVersion !== input.expectedHeaderVersion) {
            throw new AgentArtifactError('agent_artifact_header_version_mismatch', { currentHeaderVersion: current.headerVersion });
        }

        const nextVersion = current.latestVersion + 1;
        const retained = await tx.agentArtifactVersion.findMany({ where: { artifactId: id }, select: { version: true } });
        const pruned = agentArtifactVersionsToPrune([...retained.map((row) => row.version), nextVersion], keep);
        const prunedBytes = pruned.length === 0 ? 0 : Number((await tx.$queryRawUnsafe<Array<{ bytes: bigint }>>(
            `SELECT COALESCE(SUM(octet_length("body")), 0)::bigint AS "bytes"
             FROM "AgentArtifactVersion" WHERE "artifactId" = $1 AND "version" = ANY($2::int[])`,
            id,
            pruned,
        ))[0]?.bytes ?? 0);
        const headerDelta = header ? header.byteLength - current.header.byteLength : 0;
        await assertQuota(tx, accountId, { count: 0, bytes: body.byteLength + headerDelta - prunedBytes });

        const sessionId = await ownedSessionId(tx, accountId, input.sessionId);
        const now = new Date();
        const version = await tx.agentArtifactVersion.create({
            data: { artifactId: id, version: nextVersion, kind: input.kind, sizeBytes: input.sizeBytes, body, sessionId, createdAt: now },
            select: { version: true, kind: true, sizeBytes: true, sessionId: true, createdAt: true },
        });
        if (pruned.length > 0) {
            await tx.agentArtifactVersion.deleteMany({ where: { artifactId: id, version: { in: pruned } } });
        }
        const artifact = await tx.agentArtifact.update({
            where: { id },
            data: {
                kind: input.kind,
                sizeBytes: input.sizeBytes,
                latestVersion: nextVersion,
                ...(header ? { header, headerVersion: current.headerVersion + 1 } : {}),
                seq: current.seq + 1,
                updatedAt: now,
            },
            include: withLinkCount(now),
        });
        return { artifact: toAgentArtifactSummary(artifact), version: toAgentArtifactVersionMeta(version), created: false, prunedVersions: pruned };
    });
}

/** PATCH /v2/artifacts/:id: rename (header rewrite), optimistic on `headerVersion`. */
export async function updateAgentArtifactHeader(accountId: string, id: string, input: AgentArtifactHeaderUpdateRequest): Promise<AgentArtifactSummary> {
    const header = decodeHeader(input.header);
    await enforceAgentArtifactWriteRate(accountId);
    return inTx(async (tx) => {
        await lockAccountResources(tx, accountId);
        const current = await requireOwned(tx, accountId, id);
        if (current.headerVersion !== input.expectedHeaderVersion) {
            throw new AgentArtifactError('agent_artifact_header_version_mismatch', { currentHeaderVersion: current.headerVersion });
        }
        await assertQuota(tx, accountId, { count: 0, bytes: header.byteLength - current.header.byteLength });
        const artifact = await tx.agentArtifact.update({
            where: { id },
            data: { header, headerVersion: current.headerVersion + 1, seq: current.seq + 1, updatedAt: new Date() },
            include: withLinkCount(),
        });
        return toAgentArtifactSummary(artifact);
    });
}

/** DELETE /v2/artifacts/:id: versions, links and opens go with it (FK cascade). */
export async function deleteAgentArtifact(accountId: string, id: string): Promise<void> {
    const result = await db.agentArtifact.deleteMany({ where: { id, accountId } });
    if (result.count === 0) throw new AgentArtifactError('agent_artifact_not_found');
}
