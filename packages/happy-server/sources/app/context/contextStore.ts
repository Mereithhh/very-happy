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

    const [personalDocs, orgDocs, myTeamMemberships] = await Promise.all([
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
        orgIds.length > 0
            ? db.orgTeamMember.findMany({
                where: { accountId, orgId: { in: orgIds }, status: 'active' },
                include: { team: { select: { id: true, orgId: true, slug: true, name: true, archivedAt: true } } },
            })
            : Promise.resolve([]),
    ]);
    // B-1044: Strict Team isolation — only list Team Context for teams where caller is an active member.
    const teamMemberships = myTeamMemberships.map(m => m.team).filter(t => !t.archivedAt);
    const teamIds = teamMemberships.map(t => t.id);
    const teamMap = new Map(teamMemberships.map(t => [t.id, t]));
    const teamDocs = teamIds.length > 0
        ? await db.contextDocument.findMany({
            where: { scope: 'team', scopeId: { in: teamIds } },
            orderBy: [{ scopeId: 'asc' }, { slug: 'asc' }],
        })
        : [];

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
    for (const doc of teamDocs) {
        const team = teamMap.get(doc.scopeId);
        const org = team ? orgMap.get(team.orgId) : undefined;
        out.push({
            scope: 'team',
            scopeId: doc.scopeId,
            orgSlug: org?.slug,
            orgName: team ? `${org?.name ?? ''} / ${team.name}` : org?.name,
            slug: doc.slug,
            title: doc.title,
            version: doc.version,
            sizeBytes: Buffer.byteLength(doc.content, 'utf8'),
            updatedAt: doc.updatedAt.getTime(),
        });
    }
    return out;
}

async function assertContextReadAccess(accountId: string, scope: ContextScope, scopeId: string) {
    if (scope === 'org') {
        await requireActiveOrgMember(accountId, scopeId);
        return;
    }
    if (scope === 'team') {
        const team = await db.orgTeam.findUnique({ where: { id: scopeId }, select: { id: true, orgId: true, archivedAt: true } });
        requireOrg(team && !team.archivedAt, 'team_not_found', 404);
        await requireActiveOrgMember(accountId, team.orgId);
        // B-1044: Strict Team isolation — non-members cannot read Team Context.
        const tm = await db.orgTeamMember.findUnique({ where: { teamId_accountId: { teamId: team.id, accountId } } });
        requireOrg(tm && tm.status === 'active', 'team_access_denied', 403);
        return;
    }
    if (scope === 'agent') {
        throw new OrgError('unsupported_context_scope', 400);
    }
    requireOrg(scopeId === accountId, 'forbidden', 403);
}

async function assertContextWriteAccess(accountId: string, scope: ContextScope, scopeId: string) {
    if (scope === 'org') {
        await requireOrgAdmin(accountId, scopeId);
        return;
    }
    if (scope === 'team') {
        const team = await db.orgTeam.findUnique({ where: { id: scopeId }, select: { id: true, orgId: true } });
        requireOrg(team, 'team_not_found', 404);
        const member = await requireActiveOrgMember(accountId, team.orgId);
        if (member.role === 'owner' || member.role === 'admin') return;
        const tm = await db.orgTeamMember.findUnique({ where: { teamId_accountId: { teamId: team.id, accountId } } });
        requireOrg(tm && tm.status === 'active' && tm.role === 'lead', 'team_lead_required', 403);
        return;
    }
    if (scope === 'agent') {
        throw new OrgError('unsupported_context_scope', 400);
    }
    requireOrg(scopeId === accountId, 'forbidden', 403);
}

export async function getContextDoc(
    accountId: string,
    scope: ContextScope,
    scopeId: string,
    rawSlug = CONTEXT_INDEX_SLUG,
): Promise<ContextDocView> {
    const slug = assertValidSlug(rawSlug);
    const resolvedScopeId = scope === 'personal' ? accountId : scopeId;
    await assertContextReadAccess(accountId, scope, resolvedScopeId);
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
                title: scope === 'personal'
                    ? 'Personal Global Context'
                    : scope === 'team'
                        ? 'Team Context'
                        : 'Organization Context',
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
    await assertContextWriteAccess(accountId, scope, resolvedScopeId);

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
            ? (scope === 'personal' ? 'Personal Global Context' : scope === 'team' ? 'Team Context' : 'Organization Context')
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
    await assertContextReadAccess(accountId, scope, resolvedScopeId);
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
    await assertContextWriteAccess(accountId, scope, resolvedScopeId);
    const deleted = await db.contextDocument.deleteMany({
        where: { scope, scopeId: resolvedScopeId, slug },
    });
    requireOrg(deleted.count > 0, 'context_doc_not_found', 404);
}

/**
 * Aggregates Layer 1 (Org Context) + Layer 2 (Team Context) + Layer 3 (Personal or Bot Persona)
 * + optional Layer 4 (Room) into a strictly byte-budgeted payload with a deterministic `versionHash`.
 *
 * B-1041 Privacy Isolation:
 * When `delegated === true` (colleague/external room or handoff turn), Personal Global Context is
 * NEVER injected by default — only docs explicitly listed in `agent.mountedContextSlugs` are mounted.
 */
export async function getEffectiveContext(
    accountId: string,
    opts: { orgId?: string; roomId?: string; teamId?: string; agentId?: string; delegated?: boolean } = {},
): Promise<EffectiveContextResponse> {
    const agentRow = opts.agentId ? await db.orgAgent.findFirst({ where: { id: opts.agentId, ownerAccountId: accountId } }) : null;
    if (opts.delegated) {
        requireOrg(agentRow && (!opts.orgId || opts.orgId === agentRow.orgId), 'agent_not_found', 404);
        opts = { ...opts, orgId: agentRow.orgId };
        if (opts.teamId) {
            const linked = await db.orgTeamAgent.findFirst({ where: { teamId: opts.teamId, agentId: agentRow.id, approvalStatus: 'approved' } });
            if (!linked) opts.teamId = undefined;
        }
    }
    const memberships = await db.organizationMember.findMany({
        where: { accountId, status: 'active', ...(opts.orgId ? { orgId: opts.orgId } : {}) },
        include: { org: { select: { id: true, slug: true, name: true } } },
        orderBy: { joinedAt: 'asc' },
    });
    const orgIds = memberships.map(m => m.orgId);
    const orgSlugMap = new Map(memberships.map(m => [m.orgId, m.org.slug]));

    const delegated = Boolean(opts.delegated);

    const [personalDocs, orgDocs, teamMemberships] = await Promise.all([
        delegated
            ? Promise.resolve([])
            : db.contextDocument.findMany({
                where: { scope: 'personal', scopeId: accountId },
                orderBy: { slug: 'asc' },
            }),
        orgIds.length > 0
            ? db.contextDocument.findMany({
                where: { scope: 'org', scopeId: { in: orgIds } },
                orderBy: { slug: 'asc' },
            })
            : Promise.resolve([]),
        orgIds.length > 0 && (!delegated || opts.teamId)
            ? db.orgTeamMember.findMany({
                where: {
                    accountId,
                    orgId: { in: orgIds },
                    status: 'active',
                    ...(opts.teamId ? { teamId: opts.teamId } : {}),
                },
                include: { team: { select: { id: true, orgId: true, slug: true, name: true, archivedAt: true } } },
            })
            : Promise.resolve([]),
    ]);

    const activeTeams = teamMemberships.map(tm => tm.team).filter(t => !t.archivedAt);
    const activeTeamIds = activeTeams.map(t => t.id);
    const teamDocs = activeTeamIds.length > 0
        ? await db.contextDocument.findMany({
            where: { scope: 'team', scopeId: { in: activeTeamIds } },
            orderBy: { slug: 'asc' },
        })
        : [];

    const docsByOrg = new Map<string, Array<(typeof orgDocs)[number]>>();
    for (const d of orgDocs) {
        const list = docsByOrg.get(d.scopeId);
        if (list) list.push(d);
        else docsByOrg.set(d.scopeId, [d]);
    }
    const docsByTeam = new Map<string, Array<(typeof teamDocs)[number]>>();
    for (const d of teamDocs) {
        const list = docsByTeam.get(d.scopeId);
        if (list) list.push(d);
        else docsByTeam.set(d.scopeId, [d]);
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

    let remainingTeamBudget = EFFECTIVE_CONTEXT_ORG_TOTAL_BYTES;
    const teams: NonNullable<EffectiveContextResponse['teams']> = [];
    for (const t of activeTeams) {
        const docs = docsByTeam.get(t.id) ?? [];
        const indexDoc = docs.find(d => d.slug === CONTEXT_INDEX_SLUG);
        const subDocs = docs
            .filter(d => d.slug !== CONTEXT_INDEX_SLUG)
            .map(d => ({ slug: d.slug, title: d.title, version: d.version }));
        const rawIndex = indexDoc?.content.trim() ?? '';
        const allowedBytes = Math.min(EFFECTIVE_CONTEXT_ORG_EACH_BYTES, Math.max(0, remainingTeamBudget));
        const clipped = rawIndex ? truncateUtf8(rawIndex, allowedBytes) : { text: '', truncated: false };
        remainingTeamBudget = Math.max(0, remainingTeamBudget - Buffer.byteLength(clipped.text, 'utf8'));
        if (clipped.text || subDocs.length > 0) {
            teams.push({
                teamId: t.id,
                teamSlug: t.slug,
                teamName: t.name,
                orgSlug: orgSlugMap.get(t.orgId) ?? '',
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

    let agent: EffectiveContextResponse['agent'];
    if (agentRow) {
        const clippedInst = agentRow.systemInstructions.trim()
            ? truncateUtf8(agentRow.systemInstructions.trim(), EFFECTIVE_CONTEXT_PERSONAL_BYTES)
            : { text: '', truncated: false };
        const mountedRefs = Array.isArray(agentRow.mountedContextSlugs)
            ? (agentRow.mountedContextSlugs as Array<{ scope?: string; scopeId?: string; slug?: string }>)
            : [];
        const mountedDocs: NonNullable<EffectiveContextResponse['agent']>['mountedDocs'] = [];
        const orgIdSet = new Set(orgIds);
        const activeTeamIdSet = new Set(activeTeamIds);
        for (const ref of mountedRefs.slice(0, 12)) {
            if (!ref || !ref.scope || !ref.slug) continue;
            const resolvedScopeId = ref.scope === 'personal' ? accountId : String(ref.scopeId ?? '');
            if (!resolvedScopeId) continue;
            // B-1044: Never allow mountedContextSlugs to bypass Org/Team membership boundaries.
            if (ref.scope === 'org' && !orgIdSet.has(resolvedScopeId)) continue;
            if (ref.scope === 'team' && !activeTeamIdSet.has(resolvedScopeId)) continue;
            const doc = await db.contextDocument.findUnique({
                where: { scope_scopeId_slug: { scope: ref.scope, scopeId: resolvedScopeId, slug: ref.slug } },
            });
            if (doc && doc.content.trim()) {
                mountedDocs.push({
                    scope: doc.scope,
                    scopeId: doc.scopeId,
                    slug: doc.slug,
                    title: doc.title,
                    content: truncateUtf8(doc.content.trim(), 2048).text,
                });
            }
        }
        agent = {
            agentId: agentRow.id,
            handle: agentRow.handle,
            displayName: agentRow.displayName,
            systemInstructions: clippedInst.text,
            instructionsVersion: agentRow.instructionsVersion,
            truncated: clippedInst.truncated,
            delegated,
            mountedDocs,
        };
    }

    let room: EffectiveContextResponse['room'];
    if (opts.roomId) {
        const found = await db.orgRoom.findFirst({
            where: { id: opts.roomId, orgId: { in: orgIds }, archivedAt: null },
            include: { org: { select: { slug: true } } },
        });
        if (found) {
            // B-1046: Enforce strict team-room isolation (matching roomStore.resolveRoomAccess)
            const isTeamScoped = found.visibility === 'team' || found.teamId != null;
            const isExplicitParticipant = !!(await db.orgRoomParticipant.findUnique({
                where: { roomId_accountId: { roomId: found.id, accountId } },
                select: { id: true },
            }));
            const inOwningTeam = Boolean(
                found.teamId && found.visibility !== 'private' && activeTeamIds.includes(found.teamId),
            );
            const canSee = (!isTeamScoped && found.visibility === 'org') || inOwningTeam || isExplicitParticipant;
            if (canSee) {
                const desc = found.description ? truncateUtf8(found.description, EFFECTIVE_CONTEXT_ROOM_BYTES).text : null;
                room = { roomId: found.id, orgSlug: found.org.slug, name: found.name, description: desc };
            }
        }
    }

    const hashInput = JSON.stringify({
        delegated,
        orgs: orgs.map(o => [o.orgId, o.indexVersion, o.subDocs.map(s => [s.slug, s.version])]),
        teams: teams.map(t => [t.teamId, t.indexVersion, t.subDocs.map(s => [s.slug, s.version])]),
        personal: delegated ? null : [personalIndex?.version ?? 0, personalSubDocs.map(s => [s.slug, s.version])],
        agent: agent ? [agent.agentId, agent.instructionsVersion, agent.mountedDocs.map(d => `${d.scope}:${d.slug}`)] : null,
        room: room ? [room.roomId, room.name, room.description] : null,
    });
    const versionHash = createHash('sha256').update(hashInput).digest('hex').slice(0, 16);

    return {
        versionHash,
        orgs,
        ...(teams.length > 0 ? { teams } : {}),
        personal: {
            indexContent: clippedPersonal.text,
            indexVersion: delegated ? 0 : (personalIndex?.version ?? 0),
            truncated: clippedPersonal.truncated,
            subDocs: delegated ? [] : personalSubDocs,
        },
        ...(agent ? { agent } : {}),
        ...(room ? { room } : {}),
    };
}
