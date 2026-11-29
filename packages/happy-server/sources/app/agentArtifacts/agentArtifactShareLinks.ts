/**
 * B-994 Artifacts v2 public links (specs/2026-11-artifacts-v2.md §5).
 *
 * `/a/<linkId>#<secret>`: 32 random bytes, only sha256 stored, returned once.
 * Owner routes are human-only (the route adds `humanOnly`). The public read
 * opens the artifact DEK with the owner's server-held content key (the
 * server-trusted model, docs/encryption.md) and serves plaintext. Every
 * public request re-reads the row, so revoke / expiry / delete apply on the
 * next poll. Opens are anonymous (salted ipHash + bot flag), deduped per 10
 * minutes, kept 90 days.
 */
import { timingSafeEqual } from 'node:crypto';
import type { AgentArtifactShareLink } from '@prisma/client';
import {
    AGENT_ARTIFACT_LIMITS,
    AgentArtifactBodySchema,
    AgentArtifactHeaderSchema,
    agentArtifactSharePath,
    type AgentArtifactPublicView,
    type AgentArtifactShareLinkView,
} from '@slopus/happy-wire';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { log } from '@/utils/log';
import { forever } from '@/utils/forever';
import { delay } from '@/utils/delay';
import { shutdownSignal } from '@/utils/shutdown';
import { lockAccountResources } from '@/app/api/resourceLimits';
import { displayNameOf, identityOf } from '@/app/social/accountDirectory';
import { generateShareSecret, hashShareSecret, hashViewerIp, isBotUserAgent } from '@/app/session/shareLinks';
import { loadMasterSecret } from '@/app/session/sessionShares';
import { contentKeyPairFromSecret, decryptWithDataKey, unwrapDataEncryptionKey } from '@/app/session/sessionCrypto';
import { AgentArtifactError } from './agentArtifactErrors';
import { activeShareLinkWhere, enforceAgentArtifactWriteRate } from './agentArtifactStore';

const DAY_MS = 24 * 60 * 60_000;
const DEFAULT_EXPIRY_DAYS = 30;
const ACCESS_DEDUPE_MS = 10 * 60_000;
const ACCESS_RETENTION_MS = 90 * DAY_MS;

export function toAgentArtifactShareLinkView(link: AgentArtifactShareLink): AgentArtifactShareLinkView {
    return {
        id: link.id,
        artifactId: link.artifactId,
        pinnedVersion: link.pinnedVersion,
        expiresAt: link.expiresAt ? link.expiresAt.getTime() : null,
        revokedAt: link.revokedAt ? link.revokedAt.getTime() : null,
        accessCount: link.accessCount,
        lastAccessedAt: link.lastAccessedAt ? link.lastAccessedAt.getTime() : null,
        createdAt: link.createdAt.getTime(),
    };
}

function audit(kind: string, accountId: string, payload: Record<string, unknown>): void {
    log({ module: 'agent-artifact-share-link', accountId, ...payload }, kind);
}

// ---------------------------------------------------------------- owner (human-only routes)

/** `expiresInDays` absent → 30 days; null → never; `pinnedVersion` absent/null → always latest. */
export async function createAgentArtifactShareLink(
    accountId: string,
    artifactId: string,
    input: { pinnedVersion?: number | null; expiresInDays?: 1 | 7 | 30 | null },
): Promise<{ link: AgentArtifactShareLinkView; secret: string; path: string }> {
    const owned = await db.agentArtifact.findFirst({ where: { id: artifactId, accountId }, select: { id: true } });
    if (!owned) throw new AgentArtifactError('agent_artifact_not_found');
    await enforceAgentArtifactWriteRate(accountId);
    const secret = generateShareSecret();
    const now = new Date();
    const days = input.expiresInDays === undefined ? DEFAULT_EXPIRY_DAYS : input.expiresInDays;
    const pinnedVersion = input.pinnedVersion ?? null;

    const link = await inTx(async (tx) => {
        // The account lock serializes link creation with publishes (pruning) and other creates, so the cap holds.
        await lockAccountResources(tx, accountId);
        const artifact = await tx.agentArtifact.findFirst({ where: { id: artifactId, accountId }, select: { id: true } });
        if (!artifact) throw new AgentArtifactError('agent_artifact_not_found');
        if (pinnedVersion !== null) {
            const version = await tx.agentArtifactVersion.findUnique({ where: { artifactId_version: { artifactId, version: pinnedVersion } }, select: { version: true } });
            if (!version) throw new AgentArtifactError('agent_artifact_version_not_found');
        }
        const active = await tx.agentArtifactShareLink.count({ where: { artifactId, ...activeShareLinkWhere(now) } });
        if (active >= AGENT_ARTIFACT_LIMITS.activeShareLinksPerArtifact) throw new AgentArtifactError('agent_artifact_share_link_limit');
        return tx.agentArtifactShareLink.create({
            data: {
                artifactId,
                createdByAccountId: accountId,
                tokenHash: hashShareSecret(secret),
                pinnedVersion,
                expiresAt: days === null ? null : new Date(now.getTime() + days * DAY_MS),
            },
        });
    });
    audit('agent_artifact.share_link.created', accountId, { linkId: link.id, artifactId, pinned: pinnedVersion !== null, expiresAt: link.expiresAt?.toISOString() ?? null });
    return { link: toAgentArtifactShareLinkView(link), secret, path: agentArtifactSharePath(link.id, secret) };
}

/** One artifact's links, newest first, revoked / expired included. */
export async function listAgentArtifactShareLinks(accountId: string, artifactId: string): Promise<AgentArtifactShareLinkView[]> {
    const owned = await db.agentArtifact.findFirst({ where: { id: artifactId, accountId }, select: { id: true } });
    if (!owned) throw new AgentArtifactError('agent_artifact_not_found');
    const links = await db.agentArtifactShareLink.findMany({ where: { artifactId }, orderBy: { createdAt: 'desc' }, take: 50 });
    return links.map(toAgentArtifactShareLinkView);
}

/** Every live link of the account (settings "Shared"). */
export async function listAccountAgentArtifactShareLinks(accountId: string): Promise<AgentArtifactShareLinkView[]> {
    const links = await db.agentArtifactShareLink.findMany({
        where: { artifact: { accountId }, ...activeShareLinkWhere() },
        orderBy: { createdAt: 'desc' },
        take: 500,
    });
    return links.map(toAgentArtifactShareLinkView);
}

/** Revoke (idempotent). Unknown link or another account's → 404 `share_link_not_found`. */
export async function revokeAgentArtifactShareLink(accountId: string, artifactId: string, linkId: string): Promise<AgentArtifactShareLinkView> {
    const link = await db.agentArtifactShareLink.findFirst({ where: { id: linkId, artifactId, artifact: { accountId } } });
    if (!link) throw new AgentArtifactError('agent_artifact_share_link_not_found');
    if (link.revokedAt) return toAgentArtifactShareLinkView(link);
    const updated = await db.agentArtifactShareLink.update({ where: { id: link.id }, data: { revokedAt: new Date() } });
    audit('agent_artifact.share_link.revoked', accountId, { linkId, artifactId });
    return toAgentArtifactShareLinkView(updated);
}

// ---------------------------------------------------------------- public (link holder)

type ResolvedLink = AgentArtifactShareLink & { artifact: { id: string; accountId: string; latestVersion: number; dataEncryptionKey: Uint8Array; header: Uint8Array } };

/**
 * Unknown id or wrong secret → 404 (indistinguishable). Correct secret on a
 * revoked / expired link, or one whose pinned version was pruned → 410.
 * Returns the link and the version it serves.
 */
export async function resolveAgentArtifactPublicLink(linkId: string, secret: string, now = Date.now()): Promise<{ link: ResolvedLink; version: number }> {
    const link = await db.agentArtifactShareLink.findUnique({
        where: { id: linkId },
        include: { artifact: { select: { id: true, accountId: true, latestVersion: true, dataEncryptionKey: true, header: true } } },
    });
    const presented = hashShareSecret(secret);
    if (!link || link.tokenHash.length !== presented.length || !timingSafeEqual(link.tokenHash, presented)) {
        throw new AgentArtifactError('agent_artifact_share_link_not_found');
    }
    if (link.revokedAt || (link.expiresAt && link.expiresAt.getTime() <= now)) {
        throw new AgentArtifactError('agent_artifact_share_link_gone');
    }
    if (link.pinnedVersion === null) return { link, version: link.artifact.latestVersion };
    const pinned = await db.agentArtifactVersion.findUnique({
        where: { artifactId_version: { artifactId: link.artifactId, version: link.pinnedVersion } },
        select: { version: true },
    });
    if (!pinned) throw new AgentArtifactError('agent_artifact_share_link_gone');
    return { link, version: pinned.version };
}

/** Decrypt and serve one version as plaintext. A key or body the server cannot open answers 410 (nothing to show). */
export async function agentArtifactPublicView(resolved: { link: ResolvedLink; version: number }): Promise<AgentArtifactPublicView> {
    const { link, version } = resolved;
    const row = await db.agentArtifactVersion.findUnique({ where: { artifactId_version: { artifactId: link.artifactId, version } } });
    if (!row) throw new AgentArtifactError('agent_artifact_share_link_gone');
    const master = await loadMasterSecret(link.artifact.accountId);
    const dek = master ? unwrapDataEncryptionKey(new Uint8Array(link.artifact.dataEncryptionKey), contentKeyPairFromSecret(master)) : null;
    const header = dek ? AgentArtifactHeaderSchema.safeParse(decryptWithDataKey(new Uint8Array(link.artifact.header), dek)) : null;
    const body = dek ? AgentArtifactBodySchema.safeParse(decryptWithDataKey(new Uint8Array(row.body), dek)) : null;
    if (!dek || !body?.success) {
        log({ module: 'agent-artifact-share-link', level: 'warn', linkId: link.id, opened: !!dek }, 'agent artifact link: content could not be opened');
        throw new AgentArtifactError('agent_artifact_share_link_gone');
    }
    const owner = await db.account.findUnique({ where: { id: link.artifact.accountId }, select: { id: true, firstName: true, lastName: true, username: true } });
    return {
        title: header?.success ? header.data.title : 'Untitled',
        kind: body.data.kind,
        version: row.version,
        sizeBytes: row.sizeBytes,
        encoding: body.data.encoding,
        mime: body.data.kind === 'image' ? body.data.mime : null,
        content: body.data.content,
        sharedBy: owner ? displayNameOf(owner, await identityOf(owner.id)) : null,
        updatedAt: row.createdAt.getTime(),
    };
}

/** Record an open: anonymous, deduped per viewer per 10 minutes; bot opens are stored, never counted. */
export async function recordAgentArtifactShareLinkAccess(linkId: string, viewer: { ip: string; userAgent: string | null }, now = new Date()): Promise<void> {
    const ipHash = hashViewerIp(viewer.ip);
    const bot = isBotUserAgent(viewer.userAgent);
    const recent = await db.agentArtifactShareLinkAccess.findFirst({
        where: { linkId, ipHash, bot, at: { gt: new Date(now.getTime() - ACCESS_DEDUPE_MS) } },
        select: { id: true },
    });
    if (recent) return;
    await db.agentArtifactShareLinkAccess.create({ data: { linkId, ipHash, bot, at: now } });
    if (!bot) await db.agentArtifactShareLink.update({ where: { id: linkId }, data: { accessCount: { increment: 1 }, lastAccessedAt: now } });
}

/** Delete opens older than the 90-day retention. Returns rows removed. */
export async function purgeExpiredAgentArtifactShareLinkAccesses(now = new Date()): Promise<number> {
    const result = await db.agentArtifactShareLinkAccess.deleteMany({ where: { at: { lt: new Date(now.getTime() - ACCESS_RETENTION_MS) } } });
    return result.count;
}

/** Hourly retention sweep, started with the API. */
export function startAgentArtifactShareLinkAccessRetention(): void {
    forever('agent-artifact-share-link-access-retention', async () => {
        while (true) {
            await purgeExpiredAgentArtifactShareLinkAccesses();
            await delay(60 * 60_000, shutdownSignal);
        }
    });
}
