import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
    CONTEXT_INDEX_SLUG,
    isPublicEmailDomain,
    type OrgCreate,
    type OrgDomainUpsert,
    type OrgInviteCreate,
    type OrgInviteView,
    type OrgJoin,
    type OrgJoinPreviewView,
    type OrgMemberRole,
    type OrgMemberUpdate,
    type OrgMemberView,
    type OrgServiceMemberAdd,
    type OrgSessionShareCreate,
    type OrgSessionShareView,
    type OrgSummaryView,
} from '@slopus/happy-wire';
import { db } from '@/storage/db';
import { inTx, type Tx } from '@/storage/inTx';
import { consumeEmailLoginChallengeWithClient, normalizeEmail } from '@/app/auth/emailLoginSecurity';
import { displayNameOf, identitiesOf } from '@/app/social/accountDirectory';
import { isFeedbackAdmin } from '@/app/feedback/rules';
import { instanceConfig } from '@/app/instance/instanceConfig';
import { OrgError, requireOrg } from './errors';

const ADMIN_ROLES: ReadonlySet<string> = new Set(['owner', 'admin']);

export function isInstanceAdmin(accountId: string): boolean {
    return isFeedbackAdmin(accountId) || instanceConfig().admins.includes(accountId);
}

/**
 * B-1034 org creation policy:
 * - Default (`admin`): only instance admins (`VH_FEEDBACK_ADMIN_ACCOUNT_IDS` or `instanceConfig().admins`)
 *   may create new organizations or claim email domains.
 * - `VH_ORG_CREATION_MODE=all`: any signed-in user may create an organization (public consumer domains still blocked).
 */
export function canCreateOrg(accountId: string): boolean {
    if (process.env.VH_ORG_CREATION_MODE === 'all') return true;
    return isInstanceAdmin(accountId);
}

export function isOrgAdminRole(role: string): boolean {
    return ADMIN_ROLES.has(role);
}

function emailDomain(email: string): string {
    const idx = email.lastIndexOf('@');
    return idx >= 0 ? email.slice(idx + 1).toLowerCase() : '';
}

export async function requireActiveOrgMember(accountId: string, orgId: string, tx: Pick<typeof db, 'organizationMember'> = db) {
    const member = await tx.organizationMember.findUnique({
        where: { orgId_accountId: { orgId, accountId } },
    });
    requireOrg(member && member.status === 'active', 'org_access_denied', 403);
    return member;
}

export async function requireOrgAdmin(accountId: string, orgId: string, tx: Pick<typeof db, 'organizationMember'> = db) {
    const member = await requireActiveOrgMember(accountId, orgId, tx);
    requireOrg(isOrgAdminRole(member.role), 'org_admin_required', 403);
    return member;
}

async function verifiedEmailsForAccount(accountId: string, tx: Pick<typeof db, 'accountIdentity'> = db): Promise<string[]> {
    const rows = await tx.accountIdentity.findMany({
        where: { accountId, provider: { in: ['email', 'google'] }, email: { not: null } },
        select: { email: true },
        orderBy: { createdAt: 'asc' },
    });
    const out: string[] = [];
    for (const r of rows) {
        if (r.email) out.push(normalizeEmail(r.email));
    }
    return [...new Set(out)];
}

export async function createOrg(accountId: string, input: OrgCreate): Promise<OrgSummaryView> {
    requireOrg(canCreateOrg(accountId), 'org_creation_admin_only', 403);
    const existing = await db.organization.findUnique({ where: { slug: input.slug }, select: { id: true } });
    requireOrg(!existing, 'org_slug_taken', 409);

    const emails = await verifiedEmailsForAccount(accountId);
    const domainSet = new Set((input.domains ?? []).map(d => d.toLowerCase()));
    for (const d of domainSet) {
        requireOrg(!isPublicEmailDomain(d), 'public_email_domain_not_allowed', 400, { domain: d });
    }
    const matchedEmail = emails.find(e => domainSet.has(emailDomain(e))) ?? emails[0] ?? null;

    const org = await inTx(async (tx) => {
        const created = await tx.organization.create({
            data: {
                slug: input.slug,
                name: input.name,
                description: input.description ?? null,
                createdByAccountId: accountId,
            },
        });
        await tx.organizationMember.create({
            data: {
                orgId: created.id,
                accountId,
                role: 'owner',
                kind: 'human',
                status: 'active',
                verifiedEmail: matchedEmail,
                verifiedVia: 'admin',
            },
        });
        for (const domain of domainSet) {
            await tx.organizationDomain.create({
                data: { orgId: created.id, domain, claimMode: 'verified_email' },
            });
        }
        await tx.contextDocument.create({
            data: {
                scope: 'org',
                scopeId: created.id,
                slug: CONTEXT_INDEX_SLUG,
                title: `${created.name} Context`,
                content: '',
                version: 1,
                updatedByAccountId: accountId,
            },
        });
        return created;
    });

    return {
        id: org.id,
        slug: org.slug,
        name: org.name,
        description: org.description,
        role: 'owner',
        memberCount: 1,
        roomCount: 0,
        agentCount: 0,
        domains: [...domainSet],
        createdAt: org.createdAt.getTime(),
    };
}

export async function listUserOrgs(accountId: string): Promise<OrgSummaryView[]> {
    const memberships = await db.organizationMember.findMany({
        where: { accountId, status: 'active' },
        include: {
            org: {
                include: {
                    domains: { select: { domain: true }, orderBy: { domain: 'asc' } },
                    _count: {
                        select: {
                            members: { where: { status: 'active' } },
                            rooms: { where: { archivedAt: null } },
                            agents: { where: { enabled: true } },
                        },
                    },
                },
            },
        },
        orderBy: { joinedAt: 'asc' },
    });
    const orgIds = memberships.map(m => m.orgId);
    const unreadByOrg = new Map<string, number>();
    if (orgIds.length > 0) {
        const myParts = await db.orgRoomParticipant.findMany({
            where: {
                kind: 'human',
                accountId,
                room: { orgId: { in: orgIds }, archivedAt: null },
            },
            select: {
                lastReadSeq: true,
                room: { select: { orgId: true, lastMessageSeq: true } },
            },
        });
        for (const p of myParts) {
            const diff = Math.max(0, p.room.lastMessageSeq - p.lastReadSeq);
            if (diff > 0) {
                unreadByOrg.set(p.room.orgId, (unreadByOrg.get(p.room.orgId) ?? 0) + diff);
            }
        }
    }
    return memberships.map(m => ({
        id: m.org.id,
        slug: m.org.slug,
        name: m.org.name,
        description: m.org.description,
        role: m.role as OrgMemberRole,
        memberCount: m.org._count.members,
        roomCount: m.org._count.rooms,
        agentCount: m.org._count.agents,
        unreadCount: unreadByOrg.get(m.org.id) ?? 0,
        domains: m.org.domains.map(d => d.domain),
        createdAt: m.org.createdAt.getTime(),
    }));
}

export async function resolveOrgBySlugOrId(accountId: string, slugOrId: string): Promise<OrgSummaryView> {
    const org = await db.organization.findFirst({
        where: { OR: [{ id: slugOrId }, { slug: slugOrId.toLowerCase() }] },
        include: {
            domains: { select: { domain: true }, orderBy: { domain: 'asc' } },
            _count: {
                select: {
                    members: { where: { status: 'active' } },
                    rooms: { where: { archivedAt: null } },
                    agents: { where: { enabled: true } },
                },
            },
        },
    });
    requireOrg(org, 'org_not_found', 404);
    const member = await requireActiveOrgMember(accountId, org.id);
    return {
        id: org.id,
        slug: org.slug,
        name: org.name,
        description: org.description,
        role: member.role as OrgMemberRole,
        memberCount: org._count.members,
        roomCount: org._count.rooms,
        agentCount: org._count.agents,
        domains: org.domains.map(d => d.domain),
        createdAt: org.createdAt.getTime(),
    };
}

export async function previewOrgJoin(accountId: string, slug: string, inviteCode?: string): Promise<OrgJoinPreviewView> {
    const org = await db.organization.findUnique({
        where: { slug: slug.toLowerCase() },
        include: {
            domains: { select: { domain: true } },
            _count: { select: { members: { where: { status: 'active' } } } },
        },
    });
    requireOrg(org, 'org_not_found', 404);

    const existingMember = await db.organizationMember.findUnique({
        where: { orgId_accountId: { orgId: org.id, accountId } },
    });
    const alreadyMember = existingMember?.status === 'active';

    const allowedDomains = new Set(org.domains.map(d => d.domain.toLowerCase()));
    const userEmails = await verifiedEmailsForAccount(accountId);
    const eligibleVerifiedEmail = userEmails.find(e => allowedDomains.has(emailDomain(e))) ?? null;

    let verifiedEmailConflict = false;
    if (eligibleVerifiedEmail && !alreadyMember) {
        const owner = await db.organizationMember.findFirst({
            where: { orgId: org.id, verifiedEmail: eligibleVerifiedEmail, status: 'active' },
            select: { accountId: true },
        });
        verifiedEmailConflict = !!owner && owner.accountId !== accountId;
    }

    let inviteValid = false;
    if (inviteCode) {
        const invite = await db.organizationInvite.findUnique({ where: { code: inviteCode } });
        if (
            invite &&
            invite.orgId === org.id &&
            !invite.revokedAt &&
            (!invite.expiresAt || invite.expiresAt.getTime() > Date.now()) &&
            (invite.maxUses === null || invite.usedCount < invite.maxUses)
        ) {
            inviteValid = true;
        }
    }

    return {
        org: {
            id: org.id,
            slug: org.slug,
            name: org.name,
            description: org.description,
            domains: org.domains.map(d => d.domain),
            memberCount: org._count.members,
        },
        alreadyMember,
        memberRole: alreadyMember ? (existingMember!.role as OrgMemberRole) : null,
        eligibleVerifiedEmail,
        verifiedEmailConflict,
        inviteValid,
    };
}

async function isAccountEmpty(tx: Tx, accountId: string): Promise<boolean> {
    const [machines, sessions] = await Promise.all([
        tx.machine.count({ where: { accountId } }),
        tx.session.count({ where: { accountId } }),
    ]);
    return machines === 0 && sessions === 0;
}

export async function joinOrgBySlug(accountId: string, slug: string, input: OrgJoin, nowMs = Date.now()): Promise<OrgSummaryView> {
    const org = await db.organization.findUnique({
        where: { slug: slug.toLowerCase() },
        include: { domains: true },
    });
    requireOrg(org, 'org_not_found', 404);

    await inTx(async (tx) => {
        const existing = await tx.organizationMember.findUnique({
            where: { orgId_accountId: { orgId: org.id, accountId } },
        });
        if (existing?.status === 'active') return;
        requireOrg(existing?.status !== 'suspended', 'org_member_suspended', 403);

        const allowedDomains = new Set(org.domains.map(d => d.domain.toLowerCase()));
        let role: OrgMemberRole = 'member';
        let verifiedEmail: string | null = null;
        let verifiedVia: 'email_otp' | 'invite' = 'email_otp';

        // Path 1: Explicit invite code
        if (input.inviteCode) {
            const invite = await tx.organizationInvite.findUnique({ where: { code: input.inviteCode } });
            requireOrg(invite && invite.orgId === org.id, 'invite_invalid', 404);
            requireOrg(!invite.revokedAt, 'invite_revoked', 410);
            requireOrg(!invite.expiresAt || invite.expiresAt.getTime() > nowMs, 'invite_expired', 410);
            requireOrg(invite.maxUses === null || invite.usedCount < invite.maxUses, 'invite_exhausted', 410);
            const userEmails = await verifiedEmailsForAccount(accountId, tx);
            if (invite.email) {
                const target = normalizeEmail(invite.email);
                requireOrg(userEmails.includes(target), 'invite_email_mismatch', 403);
                verifiedEmail = target;
            } else {
                verifiedEmail = userEmails.find(e => allowedDomains.has(emailDomain(e))) ?? userEmails[0] ?? null;
            }
            role = (invite.role === 'guest' ? 'guest' : 'member');
            verifiedVia = 'invite';
            await tx.organizationInvite.update({
                where: { id: invite.id },
                data: { usedCount: { increment: 1 } },
            });
        } else if (input.email && input.challengeId && input.code) {
            // Path 2: Verify company email via OTP and link to current account
            const email = normalizeEmail(input.email);
            requireOrg(allowedDomains.has(emailDomain(email)), 'email_domain_not_allowed', 403, {
                allowedDomains: [...allowedDomains],
            });
            const valid = await consumeEmailLoginChallengeWithClient(tx, input.challengeId, email, input.code, nowMs);
            requireOrg(valid, 'invalid_verification_code', 400);

            // Check if another account already holds this email identity
            const existingIdentity = await tx.accountIdentity.findFirst({
                where: { provider: 'email', providerSubject: email },
                select: { id: true, accountId: true },
            });
            if (existingIdentity && existingIdentity.accountId !== accountId) {
                const empty = await isAccountEmpty(tx, existingIdentity.accountId);
                if (!empty) {
                    throw new OrgError('email_owned_by_active_account', 409, {
                        message: 'This work email is already linked to another active account with machines or sessions.',
                    });
                }
                if (!input.reclaimEmpty) {
                    throw new OrgError('email_owned_by_empty_account', 409, {
                        canReclaimEmpty: true,
                    });
                }
                // Reclaim email from empty account safely: detach from empty account & deactivate its empty membership if any
                await tx.organizationMember.deleteMany({
                    where: { orgId: org.id, accountId: existingIdentity.accountId },
                });
                await tx.accountIdentity.delete({ where: { id: existingIdentity.id } });
            }

            // Link email identity to current account if not already linked
            const ownEmailIdentity = await tx.accountIdentity.findFirst({
                where: { provider: 'email', accountId },
                select: { id: true, providerSubject: true },
            });
            if (!ownEmailIdentity) {
                await tx.accountIdentity.create({
                    data: {
                        id: randomUUID(),
                        accountId,
                        provider: 'email',
                        providerSubject: email,
                        email,
                    },
                });
            }
            verifiedEmail = email;
            verifiedVia = 'email_otp';
        } else {
            // Path 3: One-click claim using already-verified domain email on this account
            const userEmails = await verifiedEmailsForAccount(accountId, tx);
            const matched = userEmails.find(e => allowedDomains.has(emailDomain(e))) ?? null;
            requireOrg(matched, 'company_email_verification_required', 400, {
                allowedDomains: [...allowedDomains],
            });
            verifiedEmail = matched;
            verifiedVia = 'email_otp';
        }

        // Enforce 1 workEmail = 1 active account per Org
        if (verifiedEmail) {
            const emailOwner = await tx.organizationMember.findFirst({
                where: { orgId: org.id, verifiedEmail, status: 'active' },
                select: { id: true, accountId: true },
            });
            if (emailOwner && emailOwner.accountId !== accountId) {
                const empty = await isAccountEmpty(tx, emailOwner.accountId);
                if (empty && input.reclaimEmpty) {
                    await tx.organizationMember.delete({ where: { id: emailOwner.id } });
                } else {
                    throw new OrgError(empty ? 'email_owned_by_empty_account' : 'email_already_claimed', 409, {
                        canReclaimEmpty: empty,
                    });
                }
            }
        }

        if (existing) {
            await tx.organizationMember.update({
                where: { id: existing.id },
                data: { status: 'active', role, verifiedEmail, verifiedVia, removedAt: null, joinedAt: new Date(nowMs) },
            });
        } else {
            await tx.organizationMember.create({
                data: { orgId: org.id, accountId, role, kind: 'human', status: 'active', verifiedEmail, verifiedVia },
            });
        }
    });

    return resolveOrgBySlugOrId(accountId, org.id);
}

export async function upsertOrgDomain(accountId: string, orgId: string, input: OrgDomainUpsert) {
    await requireOrgAdmin(accountId, orgId);
    requireOrg(canCreateOrg(accountId), 'org_creation_admin_only', 403);
    const domain = input.domain.toLowerCase();
    requireOrg(!isPublicEmailDomain(domain), 'public_email_domain_not_allowed', 400, { domain });
    return db.organizationDomain.upsert({
        where: { orgId_domain: { orgId, domain } },
        create: { orgId, domain, claimMode: input.claimMode ?? 'verified_email', oidcProvider: input.oidcProvider ?? null },
        update: { claimMode: input.claimMode ?? 'verified_email', oidcProvider: input.oidcProvider ?? null },
    });
}

export async function createOrgInvite(accountId: string, orgId: string, input: OrgInviteCreate): Promise<OrgInviteView> {
    await requireOrgAdmin(accountId, orgId);
    const code = randomBytes(12).toString('base64url');
    const expiresAt = input.expiresInHours ? new Date(Date.now() + input.expiresInHours * 3600_000) : null;
    const invite = await db.organizationInvite.create({
        data: {
            orgId,
            code,
            role: input.role ?? 'member',
            email: input.email ? normalizeEmail(input.email) : null,
            maxUses: input.maxUses ?? null,
            expiresAt,
            createdByAccountId: accountId,
        },
    });
    return {
        id: invite.id,
        orgId: invite.orgId,
        code: invite.code,
        role: invite.role as 'member' | 'guest',
        email: invite.email,
        maxUses: invite.maxUses,
        usedCount: invite.usedCount,
        expiresAt: invite.expiresAt ? invite.expiresAt.getTime() : null,
        revokedAt: invite.revokedAt ? invite.revokedAt.getTime() : null,
        createdAt: invite.createdAt.getTime(),
    };
}

export async function listOrgInvites(accountId: string, orgId: string): Promise<OrgInviteView[]> {
    await requireOrgAdmin(accountId, orgId);
    const rows = await db.organizationInvite.findMany({
        where: { orgId },
        orderBy: { createdAt: 'desc' },
        take: 50,
    });
    return rows.map(invite => ({
        id: invite.id,
        orgId: invite.orgId,
        code: invite.code,
        role: invite.role as 'member' | 'guest',
        email: invite.email,
        maxUses: invite.maxUses,
        usedCount: invite.usedCount,
        expiresAt: invite.expiresAt ? invite.expiresAt.getTime() : null,
        revokedAt: invite.revokedAt ? invite.revokedAt.getTime() : null,
        createdAt: invite.createdAt.getTime(),
    }));
}

export async function revokeOrgInvite(accountId: string, orgId: string, inviteId: string): Promise<void> {
    await requireOrgAdmin(accountId, orgId);
    const updated = await db.organizationInvite.updateMany({
        where: { id: inviteId, orgId, revokedAt: null },
        data: { revokedAt: new Date() },
    });
    requireOrg(updated.count > 0, 'invite_not_found', 404);
}

export async function listOrgMembers(accountId: string, orgId: string, includeInactive = false): Promise<OrgMemberView[]> {
    const caller = await requireActiveOrgMember(accountId, orgId);
    const showAll = includeInactive && isOrgAdminRole(caller.role);
    const rows = await db.organizationMember.findMany({
        where: { orgId, ...(showAll ? {} : { status: 'active' }) },
        orderBy: [{ kind: 'asc' }, { joinedAt: 'asc' }],
    });
    if (rows.length === 0) return [];
    const accountIds = rows.map(r => r.accountId);
    const [accounts, identities, onlineMachines] = await Promise.all([
        db.account.findMany({
            where: { id: { in: accountIds } },
            select: { id: true, firstName: true, lastName: true, username: true, profileMeta: true },
        }),
        identitiesOf(accountIds),
        db.machine.groupBy({
            by: ['accountId'],
            where: { accountId: { in: accountIds }, active: true },
            _count: { id: true },
        }),
    ]);
    const accountMap = new Map(accounts.map(a => [a.id, a]));
    const onlineMap = new Map(onlineMachines.map(m => [m.accountId, m._count.id]));
    return rows.map(r => {
        const acct = accountMap.get(r.accountId) ?? { firstName: null, lastName: null, username: null, profileMeta: null };
        const ident = identities.get(r.accountId);
        const meta = (acct.profileMeta && typeof acct.profileMeta === 'object' && !Array.isArray(acct.profileMeta))
            ? (acct.profileMeta as OrgMemberView['profileMeta'])
            : null;
        return {
            id: r.id,
            orgId: r.orgId,
            accountId: r.accountId,
            displayName: displayNameOf(acct, ident),
            username: acct.username ?? ident?.handle ?? null,
            verifiedEmail: r.verifiedEmail,
            role: r.role as OrgMemberRole,
            kind: r.kind as 'human' | 'service',
            status: r.status as 'active' | 'suspended' | 'removed',
            verifiedVia: r.verifiedVia as 'email_otp' | 'oidc' | 'invite' | 'admin',
            onlineMachines: onlineMap.get(r.accountId) ?? 0,
            profileMeta: meta,
            joinedAt: r.joinedAt.getTime(),
        };
    });
}

export async function addOrgServiceMember(accountId: string, orgId: string, input: OrgServiceMemberAdd): Promise<OrgMemberView> {
    await requireOrgAdmin(accountId, orgId);
    const target = await db.account.findUnique({ where: { id: input.accountId }, select: { id: true } });
    requireOrg(target, 'account_not_found', 404);
    const verifiedEmail = input.verifiedEmail ? normalizeEmail(input.verifiedEmail) : null;
    await db.organizationMember.upsert({
        where: { orgId_accountId: { orgId, accountId: input.accountId } },
        create: {
            orgId,
            accountId: input.accountId,
            role: input.role ?? 'member',
            kind: 'service',
            status: 'active',
            verifiedEmail,
            verifiedVia: 'admin',
        },
        update: {
            role: input.role ?? 'member',
            kind: 'service',
            status: 'active',
            verifiedEmail,
            removedAt: null,
        },
    });
    const list = await listOrgMembers(accountId, orgId, true);
    const found = list.find(m => m.accountId === input.accountId);
    requireOrg(found, 'member_not_found', 404);
    return found;
}

export async function updateOrgMember(accountId: string, orgId: string, targetAccountId: string, input: OrgMemberUpdate): Promise<OrgMemberView> {
    const caller = await requireOrgAdmin(accountId, orgId);
    const target = await db.organizationMember.findUnique({
        where: { orgId_accountId: { orgId, accountId: targetAccountId } },
    });
    requireOrg(target, 'member_not_found', 404);
    // Only owners can promote to owner or modify another owner
    if ((target.role === 'owner' || input.role === 'owner') && caller.role !== 'owner') {
        throw new OrgError('org_owner_required', 403);
    }
    const demotingOwner = target.role === 'owner' && (
        (input.role && input.role !== 'owner') ||
        (input.status && input.status !== 'active')
    );
    if (demotingOwner) {
        const owners = await db.organizationMember.count({
            where: { orgId, role: 'owner', status: 'active' },
        });
        requireOrg(owners > 1, 'cannot_remove_last_owner', 409);
    }
    const nextStatus = input.status ?? target.status;
    await db.organizationMember.update({
        where: { id: target.id },
        data: {
            ...(input.role ? { role: input.role } : {}),
            ...(input.kind ? { kind: input.kind } : {}),
            ...(input.status ? { status: input.status, removedAt: nextStatus === 'active' ? null : new Date() } : {}),
        },
    });
    const list = await listOrgMembers(accountId, orgId, true);
    const found = list.find(m => m.accountId === targetAccountId);
    requireOrg(found, 'member_not_found', 404);
    return found;
}

/** Batch-enroll existing accounts holding verified emails matching the org's allowed domains. */
export async function backfillOrgDomainMembers(accountId: string, orgId: string): Promise<{ added: number; skipped: number }> {
    await requireOrgAdmin(accountId, orgId);
    const domains = await db.organizationDomain.findMany({ where: { orgId }, select: { domain: true } });
    requireOrg(domains.length > 0, 'org_has_no_domains', 400);
    const domainSet = new Set(domains.map(d => d.domain.toLowerCase()));

    const identities = await db.accountIdentity.findMany({
        where: { provider: { in: ['email', 'google'] }, email: { not: null } },
        select: { accountId: true, email: true },
        orderBy: { createdAt: 'asc' },
    });
    let added = 0;
    let skipped = 0;
    const seenEmails = new Set<string>();
    for (const ident of identities) {
        if (!ident.email) continue;
        const email = normalizeEmail(ident.email);
        if (!domainSet.has(emailDomain(email)) || seenEmails.has(email)) continue;
        seenEmails.add(email);
        const exists = await db.organizationMember.findFirst({
            where: { orgId, OR: [{ accountId: ident.accountId }, { verifiedEmail: email }] },
            select: { id: true },
        });
        if (exists) {
            skipped++;
            continue;
        }
        try {
            await db.organizationMember.create({
                data: {
                    orgId,
                    accountId: ident.accountId,
                    role: 'member',
                    kind: 'human',
                    status: 'active',
                    verifiedEmail: email,
                    verifiedVia: 'email_otp',
                },
            });
            added++;
        } catch {
            skipped++;
        }
    }
    return { added, skipped };
}

// ---- Org Session Shares & Org Projects ----

export async function shareSessionWithOrg(accountId: string, orgId: string, input: OrgSessionShareCreate): Promise<OrgSessionShareView> {
    await requireActiveOrgMember(accountId, orgId);
    const session = await db.session.findFirst({
        where: { id: input.sessionId, accountId },
        select: { id: true, active: true, updatedAt: true },
    });
    requireOrg(session, 'session_not_found', 404);
    const share = await db.orgSessionShare.upsert({
        where: { orgId_sessionId: { orgId, sessionId: input.sessionId } },
        create: {
            orgId,
            sessionId: input.sessionId,
            sharedByAccountId: accountId,
            role: input.role ?? 'viewer',
        },
        update: {
            role: input.role ?? 'viewer',
            revokedAt: null,
        },
    });
    const { invalidateGrantees } = await import('@/app/session/sessionShares');
    invalidateGrantees(input.sessionId);
    const [acct, identMap] = await Promise.all([
        db.account.findUnique({ where: { id: accountId }, select: { firstName: true, lastName: true, username: true } }),
        identitiesOf([accountId]),
    ]);
    return {
        id: share.id,
        orgId: share.orgId,
        sessionId: share.sessionId,
        sharedByAccountId: share.sharedByAccountId,
        sharedByName: displayNameOf(acct ?? { firstName: null, lastName: null, username: null }, identMap.get(accountId)),
        role: share.role as 'viewer' | 'driver',
        active: session.active,
        updatedAt: session.updatedAt.getTime(),
        createdAt: share.createdAt.getTime(),
    };
}

export async function revokeOrgSessionShare(accountId: string, orgId: string, sessionId: string): Promise<void> {
    const member = await requireActiveOrgMember(accountId, orgId);
    const share = await db.orgSessionShare.findUnique({ where: { orgId_sessionId: { orgId, sessionId } } });
    requireOrg(share && !share.revokedAt, 'share_not_found', 404);
    requireOrg(share.sharedByAccountId === accountId || isOrgAdminRole(member.role), 'forbidden', 403);
    await db.orgSessionShare.update({ where: { id: share.id }, data: { revokedAt: new Date() } });
    const { invalidateGrantees } = await import('@/app/session/sessionShares');
    invalidateGrantees(sessionId);
}

export async function listOrgSharedSessions(accountId: string, orgId: string): Promise<OrgSessionShareView[]> {
    await requireActiveOrgMember(accountId, orgId);
    const shares = await db.orgSessionShare.findMany({
        where: { orgId, revokedAt: null },
        orderBy: { createdAt: 'desc' },
        take: 100,
    });
    if (shares.length === 0) return [];
    const sessionIds = shares.map(s => s.sessionId);
    const sharerIds = [...new Set(shares.map(s => s.sharedByAccountId))];
    const [sessions, accounts, identMap] = await Promise.all([
        db.session.findMany({ where: { id: { in: sessionIds } }, select: { id: true, active: true, updatedAt: true } }),
        db.account.findMany({ where: { id: { in: sharerIds } }, select: { id: true, firstName: true, lastName: true, username: true } }),
        identitiesOf(sharerIds),
    ]);
    const sessionMap = new Map(sessions.map(s => [s.id, s]));
    const accountMap = new Map(accounts.map(a => [a.id, a]));
    const out: OrgSessionShareView[] = [];
    for (const share of shares) {
        const s = sessionMap.get(share.sessionId);
        if (!s) continue;
        const acct = accountMap.get(share.sharedByAccountId) ?? { firstName: null, lastName: null, username: null };
        out.push({
            id: share.id,
            orgId: share.orgId,
            sessionId: share.sessionId,
            sharedByAccountId: share.sharedByAccountId,
            sharedByName: displayNameOf(acct, identMap.get(share.sharedByAccountId)),
            role: share.role as 'viewer' | 'driver',
            active: s.active,
            updatedAt: s.updatedAt.getTime(),
            createdAt: share.createdAt.getTime(),
        });
    }
    return out;
}

export async function listOrgProjects(accountId: string, orgId: string) {
    await requireActiveOrgMember(accountId, orgId);
    const rows = await db.project.findMany({
        where: { orgId, archivedAt: null, orgVisibility: 'org' },
        select: { id: true, name: true, goal: true, accountId: true, updatedAt: true, createdAt: true },
        orderBy: { updatedAt: 'desc' },
        take: 100,
    });
    return rows.map(r => ({
        id: r.id,
        name: r.name,
        goal: r.goal,
        ownerAccountId: r.accountId,
        updatedAt: r.updatedAt.getTime(),
        createdAt: r.createdAt.getTime(),
    }));
}

export async function attachProjectToOrg(accountId: string, orgId: string, projectId: string, visibility: 'org' | 'private' = 'org') {
    await requireActiveOrgMember(accountId, orgId);
    const project = await db.project.findFirst({ where: { id: projectId, accountId }, select: { id: true } });
    requireOrg(project, 'project_not_found', 404);
    await db.project.update({
        where: { id: project.id },
        data: { orgId, orgVisibility: visibility },
    });
    return { ok: true, projectId: project.id, orgId, orgVisibility: visibility };
}

/**
 * Resolve read-only (or driver) session access granted through:
 * 1) an active OrgSessionShare in an org the viewer belongs to, OR
 * 2) an OrgRoom linked/bound session in a room the viewer can access.
 * Used by sessionShares.ts `resolveSessionAccess` so colleagues can click work cards.
 */
export async function resolveOrgSessionAccess(
    viewerAccountId: string,
    sessionId: string,
): Promise<{ kind: 'org'; ownerId: string; role: 'viewer' | 'driver'; orgId: string } | null> {
    // Route unit tests that pass a partial db mock without Org delegates fall through cleanly.
    if (!db?.organizationMember?.findMany) return null;
    const memberships = await db.organizationMember.findMany({
        where: { accountId: viewerAccountId, status: 'active' },
        select: { orgId: true },
    });
    if (memberships.length === 0) return null;
    const orgIds = memberships.map(m => m.orgId);

    const orgShare = db.orgSessionShare?.findFirst
        ? await db.orgSessionShare.findFirst({
            where: { sessionId, orgId: { in: orgIds }, revokedAt: null },
            select: { orgId: true, role: true, sharedByAccountId: true },
        })
        : null;
    if (orgShare) {
        return {
            kind: 'org',
            ownerId: orgShare.sharedByAccountId,
            role: orgShare.role === 'driver' ? 'driver' : 'viewer',
            orgId: orgShare.orgId,
        };
    }

    // Check if session is a bound room session or linked in a room message visible to viewer
    const myTeams = db.orgTeamMember?.findMany
        ? await db.orgTeamMember.findMany({
            where: { orgId: { in: orgIds }, accountId: viewerAccountId, status: 'active' },
            select: { teamId: true },
        })
        : [];
    const myTeamSet = new Set(myTeams.map(t => t.teamId));

    const canSeeRoom = async (roomId: string, room: { visibility: string; teamId: string | null }): Promise<boolean> => {
        if (room.visibility === 'org' && !room.teamId) return true;
        if (room.teamId && room.visibility !== 'private' && myTeamSet.has(room.teamId)) return true;
        return !!(await db.orgRoomParticipant.findUnique({
            where: { roomId_accountId: { roomId, accountId: viewerAccountId } },
            select: { id: true },
        }));
    };

    const participant = await db.orgRoomParticipant.findFirst({
        where: { boundSessionId: sessionId, room: { orgId: { in: orgIds }, archivedAt: null } },
        select: { roomId: true, room: { select: { orgId: true, visibility: true, teamId: true } }, agent: { select: { ownerAccountId: true } } },
    });
    if (participant) {
        if (await canSeeRoom(participant.roomId, participant.room) && participant.agent?.ownerAccountId) {
            return { kind: 'org', ownerId: participant.agent.ownerAccountId, role: 'viewer', orgId: participant.room.orgId };
        }
    }

    const msg = await db.orgRoomMessage.findFirst({
        where: { linkedSessionId: sessionId, room: { orgId: { in: orgIds }, archivedAt: null } },
        select: { roomId: true, room: { select: { orgId: true, visibility: true, teamId: true } } },
    });
    if (msg) {
        if (await canSeeRoom(msg.roomId, msg.room)) {
            const sess = await db.session.findUnique({ where: { id: sessionId }, select: { accountId: true } });
            if (sess) return { kind: 'org', ownerId: sess.accountId, role: 'viewer', orgId: msg.room.orgId };
        }
    }
    return null;
}

/**
 * B-1046: Resolve active org/room viewer accountIds for a session so live WS fanout
 * (`new-message`, `update-session`, `activity`) reaches OrgSessionShare & OrgRoom viewers.
 */
export async function orgSessionGranteeIds(sessionId: string): Promise<string[]> {
    if (!db?.orgSessionShare?.findMany || !db?.organizationMember?.findMany) return [];
    const recipientIds = new Set<string>();
    const ownerRow = db.session?.findUnique
        ? await db.session.findUnique({ where: { id: sessionId }, select: { accountId: true } })
        : null;
    const ownerAccountId = ownerRow?.accountId ?? null;

    // 1. Explicit OrgSessionShare grants
    const orgShares = await db.orgSessionShare.findMany({
        where: { sessionId, revokedAt: null },
        select: { orgId: true },
    });
    if (orgShares.length > 0) {
        const members = await db.organizationMember.findMany({
            where: { orgId: { in: orgShares.map((s) => s.orgId) }, status: 'active' },
            select: { accountId: true },
        });
        for (const m of members) recipientIds.add(m.accountId);
    }

    // 2. Bound OrgRoom agent sessions (respecting strict team & private room isolation)
    if (db.orgRoomParticipant?.findMany) {
        const boundParts = await db.orgRoomParticipant.findMany({
            where: { boundSessionId: sessionId, room: { archivedAt: null } },
            select: { roomId: true, room: { select: { orgId: true, visibility: true, teamId: true } } },
        });
        for (const p of boundParts) {
            if (p.room.visibility === 'private') {
                const humans = await db.orgRoomParticipant.findMany({
                    where: { roomId: p.roomId, kind: 'human', accountId: { not: null } },
                    select: { accountId: true },
                });
                for (const h of humans) if (h.accountId) recipientIds.add(h.accountId);
            } else if (p.room.visibility === 'team' || p.room.teamId != null) {
                const [teamMembers, humans] = await Promise.all([
                    p.room.teamId && db.orgTeamMember?.findMany
                        ? db.orgTeamMember.findMany({
                            where: { teamId: p.room.teamId, orgId: p.room.orgId, status: 'active' },
                            select: { accountId: true },
                        })
                        : Promise.resolve([]),
                    db.orgRoomParticipant.findMany({
                        where: { roomId: p.roomId, kind: 'human', accountId: { not: null } },
                        select: { accountId: true },
                    }),
                ]);
                for (const tm of teamMembers) recipientIds.add(tm.accountId);
                for (const h of humans) if (h.accountId) recipientIds.add(h.accountId);
            } else {
                const members = await db.organizationMember.findMany({
                    where: { orgId: p.room.orgId, status: 'active' },
                    select: { accountId: true },
                });
                for (const m of members) recipientIds.add(m.accountId);
            }
        }
    }

    if (ownerAccountId) recipientIds.delete(ownerAccountId);
    return [...recipientIds];
}

export function stableHash(value: string): string {
    return createHash('sha256').update(value).digest('hex').slice(0, 16);
}
