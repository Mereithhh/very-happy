import { createHash } from 'node:crypto';
import {
    CONTEXT_DOC_MAX_BYTES,
    CONTEXT_INDEX_SLUG,
    CONTEXT_SLUG_PATTERN,
    EFFECTIVE_CONTEXT_ORG_EACH_BYTES,
    EFFECTIVE_CONTEXT_ORG_TOTAL_BYTES,
    EFFECTIVE_CONTEXT_PERSONAL_BYTES,
    EFFECTIVE_CONTEXT_ROOM_BYTES,
    truncateUtf8,
    type ContextDocPut,
    type ContextDocRevisionView,
    type ContextDocSummaryView,
    type ContextDocView,
    type ContextScope,
    type EffectiveContextResponse,
} from '@slopus/happy-wire';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { OrgError, requireOrg } from '@/app/orgs/errors';
import { requireActiveOrgMember, requireOrgAdmin } from '@/app/orgs/orgStore';

function assertValidSlug(slug: string): string {
    const normalized = slug.trim().toLowerCase();
    requireOrg(CONTEXT_SLUG_PATTERN.test(normalized), 'invalid_context_slug', 400);
    return normalized;
}

function toView(row: {
    id: string;
    scope: string;
    scopeId: string;
    slug: string;
    title: string;
    content: string;
    version: number;
    updatedByAccountId: string;
    updatedAt: Date;
}): ContextDocView {
    return {
        id: row.id,
        scope: row.scope as ContextScope,
        scopeId: row.scopeId,
        slug: row.slug,
        title: row.title,
        content: row.content,
        version: row.version,
        updatedByAccountId: row.updatedByAccountId,
        updatedAt: row.updatedAt.getTime(),
    };
}

export async function listContextDocs(accountId: string): Promise<ContextDocSummaryView[]> {
    const memberships = await db.organizationMember.findMany({
        where: { accountId, status: 'active' },
        include: { org: { select: { id: true, slug: true, name: true } } },
        orderBy: { joinedAt: 'asc' },
    });
    const orgMap = new Map(memberships.map(m => [m.orgId, m.org]));
    const orgIds = memberships.map(m => m.orgId);

    const [personalDocs, orgDocs] = await Promise.all([
        db.contextDocument.findMany({
            where: { scope: 'personal', scopeId: accountId },
            orderBy: [{ slug: 'asc' }],
        }),
        orgIds.length > 0
            ? db.contextDocument.findMany({
                where: { scope: 'org', scopeId: { in: orgIds } },
                orderBy: [{ scopeId: 'asc' }, { slug: 'asc' }],
            })
            : Promise.resolve([]),
    ]);

    const out: ContextDocSummaryView[] = [];
    for (const doc of personalDocs) {
        out.push({
            scope: 'personal',
            scopeId: doc.scopeId,
            slug: doc.slug,
            title: doc.title,
            version: doc.version,
            sizeBytes: Buffer.byteLength(doc.content, 'utf8'),
            updatedAt: doc.updatedAt.getTime(),
        });
    }
    for (const doc of orgDocs) {
        const org = orgMap.get(doc.scopeId);
        out.push({
            scope: 'org',
            scopeId: doc.scopeId,
            orgSlug: org?.slug,
            orgName: org?.name,
            slug: doc.slug,
            title: doc.title,
            version: doc.version,
            sizeBytes: Buffer.byteLength(doc.content, 'utf8'),
            updatedAt: doc.updatedAt.getTime(),
        });
    }
    return out;
}

export async function getContextDoc(
    accountId: string,
    scope: ContextScope,
    scopeId: string,
    rawSlug = CONTEXT_INDEX_SLUG,
): Promise<ContextDocView> {
    const slug = assertValidSlug(rawSlug);
    const resolvedScopeId = scope === 'personal' ? accountId : scopeId;
    if (scope === 'org') {
        await requireActiveOrgMember(accountId, resolvedScopeId);
    } else {
        requireOrg(resolvedScopeId === accountId, 'forbidden', 403);
    }
    const row = await db.contextDocument.findUnique({
        where: { scope_scopeId_slug: { scope, scopeId: resolvedScopeId, slug } },
    });
    if (!row) {
        if (slug === CONTEXT_INDEX_SLUG) {
            return {
                id: '',
                scope,
                scopeId: resolvedScopeId,
                slug: CONTEXT_INDEX_SLUG,
                title: scope === 'personal' ? 'Personal Global Context' : 'Organization Context',
                content: '',
                version: 0,
                updatedByAccountId: accountId,
                updatedAt: 0,
            };
        }
        throw new OrgError('context_doc_not_found', 404);
    }
    return toView(row);
}

export async function putContextDoc(
    accountId: string,
    scope: ContextScope,
    scopeId: string,
    rawSlug: string,
    input: ContextDocPut,
): Promise<ContextDocView> {
    const slug = assertValidSlug(rawSlug || CONTEXT_INDEX_SLUG);
    requireOrg(Buffer.byteLength(input.content, 'utf8') <= CONTEXT_DOC_MAX_BYTES, 'context_doc_too_large', 413);
    const resolvedScopeId = scope === 'personal' ? accountId : scopeId;
    if (scope === 'org') {
        await requireOrgAdmin(accountId, resolvedScopeId);
    } else {
        requireOrg(resolvedScopeId === accountId, 'forbidden', 403);
    }

    const saved = await inTx(async (tx) => {
        const existing = await tx.contextDocument.findUnique({
            where: { scope_scopeId_slug: { scope, scopeId: resolvedScopeId, slug } },
        });
        const currentVersion = existing?.version ?? 0;
        if (input.expectedVersion !== undefined && input.expectedVersion !== currentVersion) {
            throw new OrgError('context_version_conflict', 409, { currentVersion });
        }
        const nextVersion = currentVersion + 1;
        const title = input.title ?? existing?.title ?? (slug === CONTEXT_INDEX_SLUG
            ? (scope === 'personal' ? 'Personal Global Context' : 'Organization Context')
            : slug);
        const doc = existing
            ? await tx.contextDocument.update({
                where: { id: existing.id },
                data: { title, content: input.content, version: nextVersion, updatedByAccountId: accountId },
            })
            : await tx.contextDocument.create({
                data: {
                    scope,
                    scopeId: resolvedScopeId,
                    slug,
                    title,
                    content: input.content,
                    version: nextVersion,
                    updatedByAccountId: accountId,
                },
            });
        await tx.contextDocumentRevision.create({
            data: {
                documentId: doc.id,
                version: nextVersion,
                content: input.content,
                summary: input.summary ?? null,
                updatedByAccountId: accountId,
            },
        });
        return doc;
    });
    return toView(saved);
}

export async function listContextRevisions(
    accountId: string,
    scope: ContextScope,
    scopeId: string,
    rawSlug = CONTEXT_INDEX_SLUG,
): Promise<ContextDocRevisionView[]> {
    const slug = assertValidSlug(rawSlug);
    const resolvedScopeId = scope === 'personal' ? accountId : scopeId;
    if (scope === 'org') await requireActiveOrgMember(accountId, resolvedScopeId);
    else requireOrg(resolvedScopeId === accountId, 'forbidden', 403);
    const doc = await db.contextDocument.findUnique({
        where: { scope_scopeId_slug: { scope, scopeId: resolvedScopeId, slug } },
        select: { id: true },
    });
    if (!doc) return [];
    const rows = await db.contextDocumentRevision.findMany({
        where: { documentId: doc.id },
        orderBy: { version: 'desc' },
        take: 50,
    });
    return rows.map(r => ({
        version: r.version,
        content: r.content,
        summary: r.summary,
        updatedByAccountId: r.updatedByAccountId,
        createdAt: r.createdAt.getTime(),
    }));
}

export async function deleteContextDoc(
    accountId: string,
    scope: ContextScope,
    scopeId: string,
    rawSlug: string,
): Promise<void> {
    const slug = assertValidSlug(rawSlug);
    requireOrg(slug !== CONTEXT_INDEX_SLUG, 'cannot_delete_index_doc', 400);
    const resolvedScopeId = scope === 'personal' ? accountId : scopeId;
    if (scope === 'org') await requireOrgAdmin(accountId, resolvedScopeId);
    else requireOrg(resolvedScopeId === accountId, 'forbidden', 403);
    const deleted = await db.contextDocument.deleteMany({
        where: { scope, scopeId: resolvedScopeId, slug },
    });
    requireOrg(deleted.count > 0, 'context_doc_not_found', 404);
}

/**
 * Aggregates Layer 1 (Org Context) + Layer 2 (Personal Global Context) + optional Layer 3 (Room)
 * into a strictly byte-budgeted payload with a deterministic `versionHash` for cross-harness
 * daemon injection.
 */
export async function getEffectiveContext(
    accountId: string,
    opts: { orgId?: string; roomId?: string } = {},
): Promise<EffectiveContextResponse> {
    const memberships = await db.organizationMember.findMany({
        where: { accountId, status: 'active', ...(opts.orgId ? { orgId: opts.orgId } : {}) },
        include: { org: { select: { id: true, slug: true, name: true } } },
        orderBy: { joinedAt: 'asc' },
    });
    const orgIds = memberships.map(m => m.orgId);

    const [personalDocs, orgDocs] = await Promise.all([
        db.contextDocument.findMany({
            where: { scope: 'personal', scopeId: accountId },
            orderBy: { slug: 'asc' },
        }),
        orgIds.length > 0
            ? db.contextDocument.findMany({
                where: { scope: 'org', scopeId: { in: orgIds } },
                orderBy: { slug: 'asc' },
            })
            : Promise.resolve([]),
    ]);

    const docsByOrg = new Map<string, typeof personalDocs>();
    for (const d of orgDocs) {
        const list = docsByOrg.get(d.scopeId);
        if (list) list.push(d);
        else docsByOrg.set(d.scopeId, [d]);
    }

    let remainingOrgBudget = EFFECTIVE_CONTEXT_ORG_TOTAL_BYTES;
    const orgs: EffectiveContextResponse['orgs'] = [];
    for (const m of memberships) {
        const docs = docsByOrg.get(m.orgId) ?? [];
        const indexDoc = docs.find(d => d.slug === CONTEXT_INDEX_SLUG);
        const subDocs = docs
            .filter(d => d.slug !== CONTEXT_INDEX_SLUG)
            .map(d => ({ slug: d.slug, title: d.title, version: d.version }));
        const rawIndex = indexDoc?.content.trim() ?? '';
        const allowedBytes = Math.min(EFFECTIVE_CONTEXT_ORG_EACH_BYTES, Math.max(0, remainingOrgBudget));
        const clipped = rawIndex ? truncateUtf8(rawIndex, allowedBytes) : { text: '', truncated: false };
        remainingOrgBudget = Math.max(0, remainingOrgBudget - Buffer.byteLength(clipped.text, 'utf8'));
        if (clipped.text || subDocs.length > 0) {
            orgs.push({
                orgId: m.org.id,
                orgSlug: m.org.slug,
                orgName: m.org.name,
                indexContent: clipped.text,
                indexVersion: indexDoc?.version ?? 0,
                truncated: clipped.truncated,
                subDocs,
            });
        }
    }

    const personalIndex = personalDocs.find(d => d.slug === CONTEXT_INDEX_SLUG);
    const personalSubDocs = personalDocs
        .filter(d => d.slug !== CONTEXT_INDEX_SLUG)
        .map(d => ({ slug: d.slug, title: d.title, version: d.version }));
    const rawPersonal = personalIndex?.content.trim() ?? '';
    const clippedPersonal = rawPersonal ? truncateUtf8(rawPersonal, EFFECTIVE_CONTEXT_PERSONAL_BYTES) : { text: '', truncated: false };

    let room: EffectiveContextResponse['room'];
    if (opts.roomId) {
        const found = await db.orgRoom.findFirst({
            where: { id: opts.roomId, orgId: { in: orgIds }, archivedAt: null },
            include: { org: { select: { slug: true } } },
        });
        if (found) {
            const canSee = found.visibility === 'org' || !!(await db.orgRoomParticipant.findUnique({
                where: { roomId_accountId: { roomId: found.id, accountId } },
                select: { id: true },
            }));
            if (canSee) {
                const desc = found.description ? truncateUtf8(found.description, EFFECTIVE_CONTEXT_ROOM_BYTES).text : null;
                room = { roomId: found.id, orgSlug: found.org.slug, name: found.name, description: desc };
            }
        }
    }

    const hashInput = JSON.stringify({
        orgs: orgs.map(o => [o.orgId, o.indexVersion, o.subDocs.map(s => [s.slug, s.version])]),
        personal: [personalIndex?.version ?? 0, personalSubDocs.map(s => [s.slug, s.version])],
        room: room ? [room.roomId, room.name, room.description] : null,
    });
    const versionHash = createHash('sha256').update(hashInput).digest('hex').slice(0, 16);

    return {
        versionHash,
        orgs,
        personal: {
            indexContent: clippedPersonal.text,
            indexVersion: personalIndex?.version ?? 0,
            truncated: clippedPersonal.truncated,
            subDocs: personalSubDocs,
        },
        ...(room ? { room } : {}),
    };
}
