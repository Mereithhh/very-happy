import { z } from 'zod';
import {
    CONTEXT_SLUG_PATTERN,
    ORG_SLUG_PATTERN,
    type OrgAgentHarness,
    type OrgAgentPermissionTier,
} from './orgs';

/**
 * B-1041: Two-level Org -> Team governance, Bot Persona/Context/Security Policy,
 * Team Projects & Per-Machine Local Mappings, Team Issues Closed Loop,
 * Cross-Session Direct Bot Handoffs, and Security Audit Trail.
 */

export const ORG_TEAM_KEY_PREFIX_PATTERN = /^[A-Z][A-Z0-9]{1,5}$/;

export const OrgTeamMemberRoleSchema = z.enum(['lead', 'member']);
export type OrgTeamMemberRole = z.infer<typeof OrgTeamMemberRoleSchema>;

export const OrgTeamMemberStatusSchema = z.enum(['active', 'pending', 'removed']);
export type OrgTeamMemberStatus = z.infer<typeof OrgTeamMemberStatusSchema>;

export const OrgApprovalStatusSchema = z.enum(['approved', 'pending', 'rejected']);
export type OrgApprovalStatus = z.infer<typeof OrgApprovalStatusSchema>;

export const OrgAgentCallerScopeSchema = z.enum(['owner_only', 'team_members', 'org_members', 'allowlist']);
export type OrgAgentCallerScope = z.infer<typeof OrgAgentCallerScopeSchema>;

export const OrgAgentAcceptModeSchema = z.enum(['auto', 'team_auto_cross_approve', 'owner_approve_first']);
export type OrgAgentAcceptMode = z.infer<typeof OrgAgentAcceptModeSchema>;

export const OrgAgentWorktreePolicySchema = z.enum(['auto', 'disabled']);
export type OrgAgentWorktreePolicy = z.infer<typeof OrgAgentWorktreePolicySchema>;

export const OrgRoomKindSchema = z.enum(['channel', 'issue', 'handoff']);
export type OrgRoomKind = z.infer<typeof OrgRoomKindSchema>;

export const MountedContextRefSchema = z.object({
    scope: z.enum(['personal', 'org', 'team']),
    scopeId: z.string().trim().min(1).max(128),
    slug: z.string().trim().toLowerCase().regex(CONTEXT_SLUG_PATTERN),
});
export type MountedContextRef = z.infer<typeof MountedContextRefSchema>;

export const OrgTeamSettingsSchema = z.object({
    /** When false (default), bot proposes claim and waits for human approval. When true, atomic CAS auto-claim runs directly. */
    autoClaimIssues: z.boolean().default(false),
    /** Automatically create a linked issue War Room when an issue enters in_progress. */
    autoCreateIssueRoom: z.boolean().default(true),
    /** Require human review before an issue moves from in_review to done. */
    requireIssueReview: z.boolean().default(true),
    /** Require Team Lead / Org Admin approval when adding an autonomous-tier bot to the team. */
    requireBotApproval: z.boolean().default(false),
    /** Allow cross-team members/sessions to discover & hand off to this team's agents. */
    allowCrossTeamHandoff: z.boolean().default(true),
    githubActivity: z.boolean().optional(),
});
export type OrgTeamSettings = z.infer<typeof OrgTeamSettingsSchema>;

export const DEFAULT_ORG_TEAM_SETTINGS: OrgTeamSettings = {
    autoClaimIssues: false,
    autoCreateIssueRoom: true,
    requireIssueReview: true,
    requireBotApproval: false,
    allowCrossTeamHandoff: true,
};

export function normalizeOrgTeamSettings(raw: unknown): OrgTeamSettings {
    const parsed = OrgTeamSettingsSchema.partial().safeParse(raw ?? {});
    return {
        ...DEFAULT_ORG_TEAM_SETTINGS,
        ...(parsed.success ? parsed.data : {}),
    };
}

// ---- Team Schemas ----

export const OrgTeamCreateSchema = z.object({
    slug: z.string().trim().toLowerCase().regex(ORG_SLUG_PATTERN),
    name: z.string().trim().min(1).max(80),
    description: z.string().trim().max(400).optional(),
    keyPrefix: z.string().trim().toUpperCase().regex(ORG_TEAM_KEY_PREFIX_PATTERN).optional(),
    settings: OrgTeamSettingsSchema.partial().optional(),
    memberAccountIds: z.array(z.string().trim().min(1).max(128)).max(100).optional(),
    agentIds: z.array(z.string().trim().min(1).max(128)).max(32).optional(),
});
export type OrgTeamCreate = z.infer<typeof OrgTeamCreateSchema>;

export const OrgTeamUpdateSchema = z.object({
    name: z.string().trim().min(1).max(80).optional(),
    description: z.string().trim().max(400).nullable().optional(),
    keyPrefix: z.string().trim().toUpperCase().regex(ORG_TEAM_KEY_PREFIX_PATTERN).optional(),
    settings: OrgTeamSettingsSchema.partial().optional(),
    archived: z.boolean().optional(),
});
export type OrgTeamUpdate = z.infer<typeof OrgTeamUpdateSchema>;

export const OrgTeamMemberUpsertSchema = z.object({
    accountId: z.string().trim().min(1).max(128),
    role: OrgTeamMemberRoleSchema.optional(),
});
export type OrgTeamMemberUpsert = z.infer<typeof OrgTeamMemberUpsertSchema>;

export const OrgTeamAgentAddSchema = z.object({
    agentId: z.string().trim().min(1).max(128),
});
export type OrgTeamAgentAdd = z.infer<typeof OrgTeamAgentAddSchema>;

export const OrgTeamApprovalDecisionSchema = z.object({
    decision: z.enum(['approve', 'reject']),
    note: z.string().trim().max(400).optional(),
});
export type OrgTeamApprovalDecision = z.infer<typeof OrgTeamApprovalDecisionSchema>;

// ---- Team Issue Schemas ----

export const OrgTeamIssueStatusSchema = z.enum([
    'triage',
    'open',
    'claimed',
    'in_progress',
    'awaiting_input',
    'in_review',
    'done',
    'cancelled',
]);
export type OrgTeamIssueStatus = z.infer<typeof OrgTeamIssueStatusSchema>;

export const OrgTeamIssuePrioritySchema = z.enum(['urgent', 'high', 'medium', 'low', 'none']);
export type OrgTeamIssuePriority = z.infer<typeof OrgTeamIssuePrioritySchema>;

export const OrgTeamIssueClaimStatusSchema = z.enum(['none', 'pending_approval', 'claimed']);
export type OrgTeamIssueClaimStatus = z.infer<typeof OrgTeamIssueClaimStatusSchema>;

export const OrgTeamIssueCreateSchema = z.object({
    title: z.string().trim().min(1).max(200),
    description: z.string().max(16_000).optional(),
    priority: OrgTeamIssuePrioritySchema.optional(),
    labels: z.array(z.string().trim().min(1).max(40)).max(16).optional(),
    projectId: z.string().trim().min(1).max(128).nullable().optional(),
    assigneeAccountId: z.string().trim().min(1).max(128).nullable().optional(),
    assigneeAgentId: z.string().trim().min(1).max(128).nullable().optional(),
    sourceRoomId: z.string().trim().min(1).max(128).optional(),
    sourceMessageId: z.string().trim().min(1).max(128).optional(),
});
export type OrgTeamIssueCreate = z.infer<typeof OrgTeamIssueCreateSchema>;

export const OrgTeamIssueUpdateSchema = z.object({
    title: z.string().trim().min(1).max(200).optional(),
    description: z.string().max(16_000).optional(),
    status: OrgTeamIssueStatusSchema.optional(),
    priority: OrgTeamIssuePrioritySchema.optional(),
    labels: z.array(z.string().trim().min(1).max(40)).max(16).optional(),
    projectId: z.string().trim().min(1).max(128).nullable().optional(),
    assigneeAccountId: z.string().trim().min(1).max(128).nullable().optional(),
    assigneeAgentId: z.string().trim().min(1).max(128).nullable().optional(),
    prUrl: z.string().trim().max(512).regex(/^https:\/\/[^\s/]+\/\S+$/i).nullable().optional(),
    githubIssueUrl: z.string().trim().max(512).regex(/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/issues\/[1-9]\d*$/).nullable().optional(),
    deliverySummary: z.string().max(4000).nullable().optional(),
});
export type OrgTeamIssueUpdate = z.infer<typeof OrgTeamIssueUpdateSchema>;

export const OrgTeamIssueClaimSchema = z.object({
    agentId: z.string().trim().min(1).max(128),
    note: z.string().trim().max(600).optional(),
});
export type OrgTeamIssueClaim = z.infer<typeof OrgTeamIssueClaimSchema>;

export const OrgTeamIssueReviewSchema = z.object({
    decision: z.enum(['approve', 'request_changes']),
    note: z.string().trim().max(1000).optional(),
    archiveRoom: z.boolean().optional(),
    /** Web binds a decision to the reviewed version. Older callers omit both. */
    expectedUpdatedAt: z.number().int().nonnegative().optional(),
    expectedRoomId: z.string().min(1).max(128).optional(),
});
export type OrgTeamIssueReview = z.infer<typeof OrgTeamIssueReviewSchema>;

export const OrgTeamIssueCommentCreateSchema = z.object({
    body: z.string().trim().min(1).max(8000),
    kind: z.enum(['comment', 'milestone', 'review_request']).optional(),
});
export type OrgTeamIssueCommentCreate = z.infer<typeof OrgTeamIssueCommentCreateSchema>;

// ---- Cross-Session Bot Handoff Schemas ----

export const OrgAgentHandoffModeSchema = z.enum(['ask', 'delegate', 'room']);
export type OrgAgentHandoffMode = z.infer<typeof OrgAgentHandoffModeSchema>;

export const OrgAgentHandoffStatusSchema = z.enum([
    'pending_approval',
    'queued',
    'running',
    'awaiting_input',
    'completed',
    'rejected',
    'failed',
    'cancelled',
]);
export type OrgAgentHandoffStatus = z.infer<typeof OrgAgentHandoffStatusSchema>;

export const OrgAgentHandoffArtifactSchema = z.object({
    kind: z.enum(['file', 'branch', 'commit', 'pr', 'issue', 'url', 'note']),
    label: z.string().trim().min(1).max(160),
    value: z.string().trim().min(1).max(1024),
});
export type OrgAgentHandoffArtifact = z.infer<typeof OrgAgentHandoffArtifactSchema>;

export const OrgAgentHandoffCreateSchema = z.object({
    toAgentId: z.string().trim().min(1).max(128).optional(),
    toHandle: z.string().trim().min(1).max(64).optional(),
    // Omitted selects a common team. Explicit null preserves a teamless request across follow-ups.
    teamId: z.string().trim().min(1).max(128).nullable().optional(),
    fromSessionId: z.string().trim().min(1).max(128).optional(),
    originActorId: z.string().trim().min(1).max(128).optional(),
    callerTier: z.enum(['readonly', 'owner_gated', 'autonomous']).optional(),
    mode: OrgAgentHandoffModeSchema.optional(),
    intent: z.string().trim().min(1).max(2000),
    verifiedFacts: z.string().max(4000).optional(),
    artifacts: z.array(OrgAgentHandoffArtifactSchema).max(20).optional(),
    expectedOutput: z.string().max(1000).optional(),
    boundaries: z.string().max(1000).optional(),
});
export type OrgAgentHandoffCreate = z.infer<typeof OrgAgentHandoffCreateSchema>;

export const OrgAgentHandoffApprovalSchema = z.object({
    decision: z.enum(['approve_once', 'trust_team', 'reject']),
    note: z.string().trim().max(400).optional(),
});
export type OrgAgentHandoffApproval = z.infer<typeof OrgAgentHandoffApprovalSchema>;

export const OrgAgentHandoffCompleteSchema = z.object({
    status: z.enum(['running', 'awaiting_input', 'completed', 'failed', 'cancelled']),
    resultSessionId: z.string().trim().min(1).max(128).optional(),
    resultSummary: z.string().max(8000).optional(),
    error: z.string().max(1000).optional(),
});
export type OrgAgentHandoffComplete = z.infer<typeof OrgAgentHandoffCompleteSchema>;

// ---- Project Org/Team + Local Mapping Schemas ----

export const ProjectLocalMappingUpsertSchema = z.object({
    machineId: z.string().trim().min(1).max(128),
    localPath: z.string().trim().min(1).max(512),
    expectedBranch: z.string().trim().min(1).max(255).nullable().optional(),
});
export type ProjectLocalMappingUpsert = z.infer<typeof ProjectLocalMappingUpsertSchema>;

export const OrgProjectCreateSchema = z.object({
    name: z.string().trim().min(1).max(100),
    goal: z.string().trim().max(500).optional(),
    instructions: z.string().max(16_000).optional(),
    teamId: z.string().trim().min(1).max(128).nullable().optional(),
    visibility: z.enum(['org', 'team']).optional(),
});
export type OrgProjectCreate = z.infer<typeof OrgProjectCreateSchema>;

export const OrgProjectPromoteSchema = z.object({
    teamId: z.string().trim().min(1).max(128).nullable().optional(),
    visibility: z.enum(['org', 'team']).optional(),
});
export type OrgProjectPromote = z.infer<typeof OrgProjectPromoteSchema>;

// ---- Org Security Settings / Kill Switch ----

export const OrgSecuritySettingsSchema = z.object({
    freezeExternalHandoffs: z.boolean().default(false),
    requireAdminMemberApproval: z.boolean().default(false),
    requireAutonomousBotApproval: z.boolean().default(false),
});
export type OrgSecuritySettings = z.infer<typeof OrgSecuritySettingsSchema>;

export const DEFAULT_ORG_SECURITY_SETTINGS: OrgSecuritySettings = {
    freezeExternalHandoffs: false,
    requireAdminMemberApproval: false,
    requireAutonomousBotApproval: false,
};

// ---- View Types ----

export interface OrgTeamMemberView {
    id: string;
    teamId: string;
    accountId: string;
    displayName: string;
    username: string | null;
    role: OrgTeamMemberRole;
    status: OrgTeamMemberStatus;
    joinedAt: number;
}

export interface OrgTeamAgentView {
    id: string;
    teamId: string;
    agentId: string;
    handle: string;
    displayName: string;
    harness: OrgAgentHarness;
    model: string | null;
    permissionTier: OrgAgentPermissionTier;
    approvalStatus: OrgApprovalStatus;
    online: boolean;
    paused: boolean;
    capabilities: string[];
    addedAt: number;
}

export interface OrgTeamSummaryView {
    id: string;
    orgId: string;
    slug: string;
    name: string;
    description: string | null;
    keyPrefix: string;
    settings: OrgTeamSettings;
    myRole: OrgTeamMemberRole | null;
    memberCount: number;
    agentCount: number;
    openIssueCount: number;
    attentionCount: number;
    roomCount: number;
    archivedAt: number | null;
    createdAt: number;
}

export interface OrgTeamIssueCommentView {
    id: string;
    issueId: string;
    kind: string;
    authorKind: 'human' | 'agent' | 'system';
    authorAccountId: string | null;
    authorAgentId: string | null;
    authorName: string;
    authorHandle: string | null;
    body: string;
    metadata: Record<string, unknown>;
    createdAt: number;
}

export interface OrgTeamIssueView {
    executionRequestId?: string | null;
    executionOwnerId?: string | null;
    executionOwnerName?: string | null;
    executionStatus?: string | null;
    githubIssueUrl?: string | null;
    id: string;
    orgId: string;
    teamId: string;
    teamSlug?: string;
    teamName?: string;
    projectId: string | null;
    projectName?: string | null;
    number: number;
    issueKey: string;
    title: string;
    description: string;
    status: OrgTeamIssueStatus;
    priority: OrgTeamIssuePriority;
    labels: string[];
    reporterAccountId: string;
    reporterName: string;
    assigneeAccountId: string | null;
    assigneeName: string | null;
    assigneeAgentId: string | null;
    assigneeAgentHandle: string | null;
    assigneeAgentHarness: OrgAgentHarness | null;
    claimStatus: OrgTeamIssueClaimStatus;
    pendingClaimAgentId: string | null;
    pendingClaimAgentHandle: string | null;
    pendingClaimNote: string | null;
    linkedRoomId: string | null;
    sourceRoomId: string | null;
    sourceMessageId: string | null;
    prUrl: string | null;
    deliverySummary: string | null;
    reviewRequestedAt: number | null;
    reviewedByAccountId: string | null;
    completedAt: number | null;
    commentCount?: number;
    createdAt: number;
    updatedAt: number;
}

export interface OrgAgentHandoffView {
    id: string;
    orgId: string;
    teamId: string | null;
    teamName?: string | null;
    fromAccountId: string;
    fromName: string;
    fromSessionId: string | null;
    originActorId: string;
    callerTier: OrgAgentPermissionTier;
    effectiveTier: OrgAgentPermissionTier;
    toAgentId: string;
    toAgentHandle: string;
    toAgentDisplayName: string;
    toAgentHarness: OrgAgentHarness;
    toOwnerAccountId: string;
    toOwnerName: string;
    mode: OrgAgentHandoffMode;
    status: OrgAgentHandoffStatus;
    intent: string;
    verifiedFacts: string;
    artifacts: OrgAgentHandoffArtifact[];
    expectedOutput: string;
    boundaries: string;
    targetMachineId: string | null;
    resultSessionId: string | null;
    resultSummary: string | null;
    error: string | null;
    linkedRoomId: string | null;
    approvalDecidedBy: string | null;
    approvalDecidedAt: number | null;
    createdAt: number;
    updatedAt: number;
}

export interface OrgDaemonHandoffPayload {
    handoffId: string;
    orgId: string;
    orgSlug: string;
    teamId: string | null;
    teamName: string | null;
    fromAccountId: string;
    fromName: string;
    originActorId: string;
    fromSessionId: string | null;
    toAgentId: string;
    agentHandle: string;
    agentDisplayName: string;
    harness: OrgAgentHarness;
    model: string | null;
    directory: string | null;
    allowedDirectories: string[];
    allowedTools: string[];
    worktreePolicy: OrgAgentWorktreePolicy;
    effectiveTier: OrgAgentPermissionTier;
    systemInstructions: string;
    mode: OrgAgentHandoffMode;
    intent: string;
    verifiedFacts: string;
    artifacts: OrgAgentHandoffArtifact[];
    expectedOutput: string;
    boundaries: string;
    delegated: boolean;
}

export interface OrgProjectView {
    id: string;
    orgId: string;
    teamId: string | null;
    teamName: string | null;
    name: string;
    goal: string | null;
    instructions: string;
    instructionsVersion: number;
    orgVisibility: string;
    ownerAccountId: string;
    issueCount: number;
    myLocalMappings: Array<{ id: string; machineId: string; localPath: string; expectedBranch?: string | null }>;
    updatedAt: number;
    createdAt: number;
}

export interface OrgAuditEventView {
    id: string;
    orgId: string;
    teamId: string | null;
    actorAccountId: string;
    actorName: string;
    originActorId: string | null;
    action: string;
    targetType: string;
    targetId: string;
    summary: string;
    metadata: Record<string, unknown>;
    createdAt: number;
}

export interface OrgDiscoverableAgentView {
    id: string;
    orgId: string;
    orgSlug: string;
    teamIds: string[];
    teamNames: string[];
    handle: string;
    displayName: string;
    description: string | null;
    harness: OrgAgentHarness;
    model: string | null;
    permissionTier: OrgAgentPermissionTier;
    capabilities: string[];
    online: boolean;
    /** An online daemon is too old to claim organization work. */
    upgradeRequired?: boolean;
    paused: boolean;
    ownerAccountId: string;
    ownerDisplayName: string;
    requiresApprovalForMe: boolean;
}

// ---- Security Pure Functions (Code-Layer Enforcement) ----

const TIER_RANK: Readonly<Record<OrgAgentPermissionTier, number>> = {
    readonly: 0,
    owner_gated: 1,
    autonomous: 2,
};

/**
 * Confused Deputy prevention: when a caller/agent hands off to a peer agent,
 * effective permission tier strictly attenuates (intersection — never escalates).
 */
export function attenuatePermissionTier(
    a: OrgAgentPermissionTier,
    b: OrgAgentPermissionTier,
): OrgAgentPermissionTier {
    return TIER_RANK[a] <= TIER_RANK[b] ? a : b;
}

export interface HandoffPolicyEvalInput {
    callerAccountId: string;
    ownerAccountId: string;
    agentPaused: boolean;
    agentEnabled: boolean;
    agentApprovalStatus: OrgApprovalStatus;
    orgFreezeExternalHandoffs: boolean;
    callerScope: OrgAgentCallerScope;
    allowedCallerIds: readonly string[];
    acceptMode: OrgAgentAcceptMode;
    trustedTeamIds: readonly string[];
    sharedTeamIds: readonly string[];
    requestTeamId?: string | null;
}

export type HandoffPolicyDecision =
    | { allowed: false; reason: 'agent_paused' | 'agent_disabled' | 'agent_pending_approval' | 'org_frozen' | 'caller_not_allowed' }
    | { allowed: true; requiresApproval: boolean; reason: 'owner_direct' | 'policy_auto' | 'trusted_team' | 'same_team' | 'approval_required' };

export function orgReadOnlyMode(harness: string) {
    if (harness === 'codex') return 'read-only';
    if (harness === 'claude') return 'plan';
    return null;
}

export function evaluateHandoffPolicy(input: HandoffPolicyEvalInput): HandoffPolicyDecision {
    if (!input.agentEnabled) return { allowed: false, reason: 'agent_disabled' };
    if (input.callerAccountId === input.ownerAccountId) {
        return { allowed: true, requiresApproval: false, reason: 'owner_direct' };
    }
    if (input.orgFreezeExternalHandoffs) return { allowed: false, reason: 'org_frozen' };
    if (input.agentPaused) return { allowed: false, reason: 'agent_paused' };
    if (input.agentApprovalStatus !== 'approved') return { allowed: false, reason: 'agent_pending_approval' };

    if (input.callerScope === 'owner_only') {
        return { allowed: false, reason: 'caller_not_allowed' };
    }
    if (input.callerScope === 'allowlist' && !input.allowedCallerIds.includes(input.callerAccountId)) {
        return { allowed: false, reason: 'caller_not_allowed' };
    }
    if (input.callerScope === 'team_members' && input.sharedTeamIds.length === 0) {
        return { allowed: false, reason: 'caller_not_allowed' };
    }

    if (input.acceptMode === 'auto') {
        return { allowed: true, requiresApproval: false, reason: 'policy_auto' };
    }
    const isTrustedTeam = Boolean(
        (input.requestTeamId && input.trustedTeamIds.includes(input.requestTeamId))
        || input.sharedTeamIds.some((t) => input.trustedTeamIds.includes(t)),
    );
    if (isTrustedTeam) {
        return { allowed: true, requiresApproval: false, reason: 'trusted_team' };
    }
    if (input.acceptMode === 'team_auto_cross_approve' && input.sharedTeamIds.length > 0) {
        return { allowed: true, requiresApproval: false, reason: 'same_team' };
    }
    return { allowed: true, requiresApproval: true, reason: 'approval_required' };
}

/**
 * Normalize POSIX path segments without Node's `path` so happy-wire stays runtime-neutral.
 */
function normalizePosixPath(raw: string): string {
    const cleaned = raw.replace(/\\/g, '/').trim();
    const isAbs = cleaned.startsWith('/');
    const parts = cleaned.split('/');
    const stack: string[] = [];
    for (const seg of parts) {
        if (!seg || seg === '.') continue;
        if (seg === '..') {
            if (stack.length > 0) stack.pop();
            continue;
        }
        stack.push(seg);
    }
    return (isAbs ? '/' : '') + stack.join('/');
}

/**
 * Chroot-like directory guard for delegated agent execution.
 * Empty `allowedDirectories` allows the agent's configured default directory.
 */
export function isDirectoryAllowed(targetDir: string, allowedDirectories: readonly string[]): boolean {
    if (!allowedDirectories || allowedDirectories.length === 0) return true;
    const normalizedTarget = normalizePosixPath(targetDir);
    if (!normalizedTarget || normalizedTarget === '/') return false;
    for (const rawAllowed of allowedDirectories) {
        const allowed = normalizePosixPath(rawAllowed);
        if (!allowed || allowed === '/') continue;
        if (normalizedTarget === allowed || normalizedTarget.startsWith(`${allowed}/`)) {
            return true;
        }
    }
    return false;
}

const SECRET_PATTERNS: ReadonlyArray<{ name: string; regex: RegExp }> = [
    { name: 'pem_private_key', regex: /-----BEGIN (?:[A-Z0-9 ]+)?PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z0-9 ]+)?PRIVATE KEY-----/g },
    { name: 'aws_access_key', regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
    { name: 'anthropic_or_openai_key', regex: /\bsk-(?:ant-api03-|proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b/g },
    { name: 'github_token', regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b/g },
    { name: 'github_pat', regex: /\bgithub_pat_[A-Za-z0-9_]{30,}\b/g },
    { name: 'slack_token', regex: /\bxox[baprs]-[A-Za-z0-9-]{16,}\b/g },
    { name: 'bearer_jwt', regex: /\bBearer\s+eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
    { name: 'google_api_key', regex: /\bAIza[0-9A-Za-z_-]{35}\b/g },
];

/**
 * Outbound secret redaction scanner for delegated room replies, issue comments,
 * and cross-session handoff summaries.
 */
export function redactOrgSecrets(text: string): { text: string; redactedCount: number; kinds: string[] } {
    if (!text) return { text, redactedCount: 0, kinds: [] };
    let out = text;
    let redactedCount = 0;
    const kinds: string[] = [];
    for (const { name, regex } of SECRET_PATTERNS) {
        const fresh = new RegExp(regex.source, regex.flags);
        let matched = false;
        out = out.replace(fresh, () => {
            redactedCount += 1;
            matched = true;
            return '[REDACTED_SECRET]';
        });
        if (matched) kinds.push(name);
    }
    return { text: out, redactedCount, kinds };
}
