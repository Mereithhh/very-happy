import { ORG_AGENT_ENGINES } from './agentRoles';
import { z } from 'zod';
import type {
    MountedContextRef,
    OrgAgentAcceptMode,
    OrgAgentCallerScope,
    OrgAgentWorktreePolicy,
    OrgApprovalStatus,
    OrgRoomKind,
} from './orgTeams';

/**
 * B-1034: Organizations, 3-Layer Global Context (Org + Personal + Room/Project),
 * Named Org Agents with multi-machine host pools, and Mixed Human×Agent Rooms.
 * Spec: specs/2026-12-org-context-rooms.md
 */

export const ORG_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;
export const ORG_HANDLE_PATTERN = /^[a-z0-9][a-z0-9_-]{1,31}$/;
export const CONTEXT_SLUG_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const DOMAIN_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

export const CONTEXT_DOC_MAX_BYTES = 32 * 1024;
export const CONTEXT_INDEX_SLUG = 'index';
export const EFFECTIVE_CONTEXT_ORG_EACH_BYTES = 4 * 1024;
export const EFFECTIVE_CONTEXT_ORG_TOTAL_BYTES = 6 * 1024;
export const EFFECTIVE_CONTEXT_PERSONAL_BYTES = 4 * 1024;
export const EFFECTIVE_CONTEXT_ROOM_BYTES = 2 * 1024;

export const MAX_ORG_ROOM_CHAIN_DEPTH = 3;
export const ORG_ROOM_MAX_DISPATCHES_PER_MINUTE = 20;

export const PUBLIC_EMAIL_DOMAINS: ReadonlySet<string> = new Set([
    'gmail.com',
    'googlemail.com',
    'outlook.com',
    'hotmail.com',
    'live.com',
    'msn.com',
    'yahoo.com',
    'ymail.com',
    'icloud.com',
    'me.com',
    'mac.com',
    'qq.com',
    '163.com',
    '126.com',
    'yeah.net',
    'foxmail.com',
    'sina.com',
    'sohu.com',
    'proton.me',
    'protonmail.com',
    'aol.com',
]);

export function isPublicEmailDomain(domain: string): boolean {
    return PUBLIC_EMAIL_DOMAINS.has(domain.trim().toLowerCase());
}

export const OrgRoomReadSchema = z.object({
    seq: z.number().int().min(0).optional(),
});
export const ORG_ROOM_MESSAGE_MAX_BYTES = 32 * 1024;

export const OrgMemberRoleSchema = z.enum(['owner', 'admin', 'member', 'guest']);
export type OrgMemberRole = z.infer<typeof OrgMemberRoleSchema>;

export const OrgMemberKindSchema = z.enum(['human', 'service']);
export type OrgMemberKind = z.infer<typeof OrgMemberKindSchema>;

export const OrgMemberStatusSchema = z.enum(['active', 'suspended', 'removed']);
export type OrgMemberStatus = z.infer<typeof OrgMemberStatusSchema>;

export const OrgVerifiedViaSchema = z.enum(['email_otp', 'oidc', 'invite', 'admin']);
export type OrgVerifiedVia = z.infer<typeof OrgVerifiedViaSchema>;

export const OrgDomainClaimModeSchema = z.enum(['verified_email', 'otp', 'oidc']);
export type OrgDomainClaimMode = z.infer<typeof OrgDomainClaimModeSchema>;

export const OrgAgentHarnessSchema = z.enum(ORG_AGENT_ENGINES);
export type OrgAgentHarness = z.infer<typeof OrgAgentHarnessSchema>;

export const OrgAgentOfflinePolicySchema = z.enum(['fallback', 'queue']);
export type OrgAgentOfflinePolicy = z.infer<typeof OrgAgentOfflinePolicySchema>;

export const OrgAgentPermissionTierSchema = z.enum(['readonly', 'owner_gated', 'autonomous']);
export type OrgAgentPermissionTier = z.infer<typeof OrgAgentPermissionTierSchema>;

export const OrgRoomVisibilitySchema = z.enum(['org', 'team', 'private']);
export type OrgRoomVisibility = z.infer<typeof OrgRoomVisibilitySchema>;

export const OrgRoomBotReplyModeSchema = z.enum(['mention_only', 'smart', 'always']);
export type OrgRoomBotReplyMode = z.infer<typeof OrgRoomBotReplyModeSchema>;

export const OrgRoomDispatchTriggerReasonSchema = z.enum(['mention', 'reply_to_bot', 'single_bot_room', 'proactive']);
export type OrgRoomDispatchTriggerReason = z.infer<typeof OrgRoomDispatchTriggerReasonSchema>;

export const OrgRoomDispatchStatusSchema = z.enum([
    'queued',
    'offline_queued',
    'claimed',
    'running',
    'awaiting_input',
    'completed',
    'failed',
    'timed_out',
    'cancelled',
]);
export type OrgRoomDispatchStatus = z.infer<typeof OrgRoomDispatchStatusSchema>;

export const OrgRoomDispatchPhaseSchema = z.enum([
    'queued',
    'offline_queued',
    'claimed',
    'spawning',
    'thinking',
    'tool',
    'awaiting_input',
    'writing',
    'completed',
    'failed',
    'timed_out',
    'cancelled',
]);
export type OrgRoomDispatchPhase = z.infer<typeof OrgRoomDispatchPhaseSchema>;

export const OrgRoomDispatchProgressSchema = z.object({
    phase: OrgRoomDispatchPhaseSchema.optional(),
    statusText: z.string().trim().min(1).max(240),
    sessionId: z.string().trim().min(1).max(128).optional(),
});
export type OrgRoomDispatchProgress = z.infer<typeof OrgRoomDispatchProgressSchema>;

export const OrgRoomDispatchCancelSchema = z.object({
    reason: z.string().trim().max(240).optional(),
});
export type OrgRoomDispatchCancel = z.infer<typeof OrgRoomDispatchCancelSchema>;

export const ContextScopeSchema = z.enum(['personal', 'org', 'team', 'agent']);
export type ContextScope = z.infer<typeof ContextScopeSchema>;

/** Maps OrgAgent permissionTier to the wrapper's permissionMode. */
export const ORG_AGENT_PERMISSION_MODE_MAP: Readonly<Record<OrgAgentPermissionTier, 'plan' | 'default' | 'bypassPermissions'>> = {
    readonly: 'plan',
    owner_gated: 'default',
    autonomous: 'bypassPermissions',
};

// ---- Request schemas ----

export const OrgCreateSchema = z.object({
    slug: z.string().trim().toLowerCase().regex(ORG_SLUG_PATTERN),
    name: z.string().trim().min(1).max(80),
    description: z.string().trim().max(500).optional(),
    domains: z.array(z.string().trim().toLowerCase().regex(DOMAIN_PATTERN)).max(16).optional(),
});
export type OrgCreate = z.infer<typeof OrgCreateSchema>;

export const OrgDomainUpsertSchema = z.object({
    domain: z.string().trim().toLowerCase().regex(DOMAIN_PATTERN),
    claimMode: OrgDomainClaimModeSchema.optional(),
    oidcProvider: z.string().trim().min(1).max(128).nullable().optional(),
});
export type OrgDomainUpsert = z.infer<typeof OrgDomainUpsertSchema>;

export const OrgJoinSchema = z.object({
    inviteCode: z.string().trim().min(4).max(128).optional(),
    email: z.string().trim().email().max(254).optional(),
    challengeId: z.string().trim().min(1).max(128).optional(),
    code: z.string().trim().min(4).max(16).optional(),
    reclaimEmpty: z.boolean().optional(),
});
export type OrgJoin = z.infer<typeof OrgJoinSchema>;

export const OrgInviteCreateSchema = z.object({
    role: z.enum(['member', 'guest']).optional(),
    email: z.string().trim().email().max(254).nullable().optional(),
    maxUses: z.number().int().min(1).max(1000).nullable().optional(),
    expiresInHours: z.number().int().min(1).max(24 * 90).nullable().optional(),
});
export type OrgInviteCreate = z.infer<typeof OrgInviteCreateSchema>;

export const OrgServiceMemberAddSchema = z.object({
    accountId: z.string().trim().min(1).max(128),
    role: OrgMemberRoleSchema.optional(),
    verifiedEmail: z.string().trim().email().max(254).nullable().optional(),
});
export type OrgServiceMemberAdd = z.infer<typeof OrgServiceMemberAddSchema>;

export const OrgMemberUpdateSchema = z.object({
    role: OrgMemberRoleSchema.optional(),
    status: OrgMemberStatusSchema.optional(),
    kind: OrgMemberKindSchema.optional(),
});
export type OrgMemberUpdate = z.infer<typeof OrgMemberUpdateSchema>;

export const ContextDocPutSchema = z.object({
    title: z.string().trim().min(1).max(120).optional(),
    content: z.string().max(CONTEXT_DOC_MAX_BYTES),
    expectedVersion: z.number().int().min(0).optional(),
    summary: z.string().trim().max(240).optional(),
});
export type ContextDocPut = z.infer<typeof ContextDocPutSchema>;

export const OrgAgentCreateSchema = z.object({
    handle: z.string().trim().toLowerCase().regex(ORG_HANDLE_PATTERN),
    displayName: z.string().trim().min(1).max(80),
    description: z.string().trim().max(400).optional(),
    harness: OrgAgentHarnessSchema.optional(),
    model: z.string().trim().min(1).max(120).nullable().optional(),
    directory: z.string().trim().min(1).max(512).nullable().optional(),
    machineIds: z.array(z.string().trim().min(1).max(128)).max(16).optional(),
    offlinePolicy: OrgAgentOfflinePolicySchema.optional(),
    permissionTier: OrgAgentPermissionTierSchema.optional(),
    systemInstructions: z.string().max(16_000).optional(),
    mountedContextSlugs: z.array(z.object({
        scope: z.enum(['personal', 'org', 'team']),
        scopeId: z.string().trim().min(1).max(128),
        slug: z.string().trim().toLowerCase().regex(CONTEXT_SLUG_PATTERN),
    })).max(32).optional(),
    allowedTools: z.array(z.string().trim().min(1).max(80)).max(64).optional(),
    allowedDirectories: z.array(z.string().trim().min(1).max(512)).max(16).optional(),
    worktreePolicy: z.enum(['auto', 'disabled']).optional(),
    callerScope: z.enum(['owner_only', 'team_members', 'org_members', 'allowlist']).optional(),
    allowedCallerIds: z.array(z.string().trim().min(1).max(128)).max(100).optional(),
    acceptMode: z.enum(['auto', 'team_auto_cross_approve', 'owner_approve_first']).optional(),
    trustedTeamIds: z.array(z.string().trim().min(1).max(128)).max(32).optional(),
    capabilities: z.array(z.string().trim().min(1).max(40)).max(24).optional(),
    maxConcurrency: z.number().int().min(1).max(10).optional(),
    paused: z.boolean().optional(),
    policyConfigured: z.boolean().optional(),
    teamIds: z.array(z.string().trim().min(1).max(128)).max(16).optional(),
});
export type OrgAgentCreate = z.infer<typeof OrgAgentCreateSchema>;

export const OrgAgentUpdateSchema = z.object({
    displayName: z.string().trim().min(1).max(80).optional(),
    description: z.string().trim().max(400).nullable().optional(),
    harness: OrgAgentHarnessSchema.optional(),
    model: z.string().trim().min(1).max(120).nullable().optional(),
    directory: z.string().trim().min(1).max(512).nullable().optional(),
    machineIds: z.array(z.string().trim().min(1).max(128)).max(16).optional(),
    offlinePolicy: OrgAgentOfflinePolicySchema.optional(),
    permissionTier: OrgAgentPermissionTierSchema.optional(),
    systemInstructions: z.string().max(16_000).optional(),
    mountedContextSlugs: z.array(z.object({
        scope: z.enum(['personal', 'org', 'team']),
        scopeId: z.string().trim().min(1).max(128),
        slug: z.string().trim().toLowerCase().regex(CONTEXT_SLUG_PATTERN),
    })).max(32).optional(),
    allowedTools: z.array(z.string().trim().min(1).max(80)).max(64).optional(),
    allowedDirectories: z.array(z.string().trim().min(1).max(512)).max(16).optional(),
    worktreePolicy: z.enum(['auto', 'disabled']).optional(),
    callerScope: z.enum(['owner_only', 'team_members', 'org_members', 'allowlist']).optional(),
    allowedCallerIds: z.array(z.string().trim().min(1).max(128)).max(100).optional(),
    acceptMode: z.enum(['auto', 'team_auto_cross_approve', 'owner_approve_first']).optional(),
    trustedTeamIds: z.array(z.string().trim().min(1).max(128)).max(32).optional(),
    capabilities: z.array(z.string().trim().min(1).max(40)).max(24).optional(),
    maxConcurrency: z.number().int().min(1).max(10).optional(),
    paused: z.boolean().optional(),
    policyConfigured: z.boolean().optional(),
    enabled: z.boolean().optional(),
});
export type OrgAgentUpdate = z.infer<typeof OrgAgentUpdateSchema>;

export const OrgRoomCreateSchema = z.object({
    slug: z.string().trim().toLowerCase().regex(ORG_SLUG_PATTERN).optional(),
    name: z.string().trim().min(1).max(80),
    description: z.string().trim().max(400).optional(),
    avatarUrl: z.string().trim().max(512).nullable().optional(),
    avatarEmoji: z.string().trim().max(16).nullable().optional(),
    avatarColor: z.string().trim().max(32).nullable().optional(),
    visibility: OrgRoomVisibilitySchema.optional(),
    botReplyMode: OrgRoomBotReplyModeSchema.optional(),
    teamId: z.string().trim().min(1).max(128).nullable().optional(),
    kind: z.enum(['channel', 'issue', 'handoff']).optional(),
    linkedIssueId: z.string().trim().min(1).max(128).optional(),
    linkedHandoffId: z.string().trim().min(1).max(128).optional(),
    agentIds: z.array(z.string().trim().min(1).max(128)).max(16).optional(),
    memberAccountIds: z.array(z.string().trim().min(1).max(128)).max(100).optional(),
});
export type OrgRoomCreate = z.infer<typeof OrgRoomCreateSchema>;

export const OrgRoomParticipantAddSchema = z.union([
    z.object({ kind: z.literal('human'), accountId: z.string().trim().min(1).max(128) }),
    z.object({ kind: z.literal('agent'), agentId: z.string().trim().min(1).max(128) }),
]);
export type OrgRoomParticipantAdd = z.infer<typeof OrgRoomParticipantAddSchema>;

export const OrgRoomParticipantsBatchAddSchema = z.object({
    accountIds: z.array(z.string().trim().min(1).max(128)).max(100).optional(),
    agentIds: z.array(z.string().trim().min(1).max(128)).max(32).optional(),
});
export type OrgRoomParticipantsBatchAdd = z.infer<typeof OrgRoomParticipantsBatchAddSchema>;

export const OrgRoomUpdateSchema = z.object({
    name: z.string().trim().min(1).max(80).optional(),
    description: z.string().trim().max(400).nullable().optional(),
    avatarUrl: z.string().trim().max(512).nullable().optional(),
    avatarEmoji: z.string().trim().max(16).nullable().optional(),
    avatarColor: z.string().trim().max(32).nullable().optional(),
    botReplyMode: OrgRoomBotReplyModeSchema.optional(),
});
export type OrgRoomUpdate = z.infer<typeof OrgRoomUpdateSchema>;

export const OrgRoomMentionTargetSchema = z.object({
    kind: z.enum(['agent', 'human', 'all']),
    id: z.string().trim().min(1).max(128).optional(),
    handle: z.string().trim().min(1).max(64).optional(),
    displayName: z.string().trim().min(1).max(80),
});
export type OrgRoomMentionTarget = z.infer<typeof OrgRoomMentionTargetSchema>;

export const OrgRoomMessagePostSchema = z.object({
    body: z.string().trim().min(1).max(ORG_ROOM_MESSAGE_MAX_BYTES),
    replyToMessageId: z.string().trim().min(1).max(128).optional(),
    linkedSessionId: z.string().trim().min(1).max(128).optional(),
    mentionTargets: z.array(OrgRoomMentionTargetSchema).max(50).optional(),
});
export type OrgRoomMessagePost = z.infer<typeof OrgRoomMessagePostSchema>;

export const OrgRoomReactionToggleSchema = z.object({
    emoji: z.string().trim().min(1).max(16),
});
export type OrgRoomReactionToggle = z.infer<typeof OrgRoomReactionToggleSchema>;

export const OrgRoomPinSchema = z.object({
    messageId: z.string().trim().min(1).max(128).nullable(),
});
export type OrgRoomPin = z.infer<typeof OrgRoomPinSchema>;

export const OrgRoomSaveContextSchema = z.object({
    slug: z.string().trim().toLowerCase().regex(CONTEXT_SLUG_PATTERN).optional(),
    note: z.string().trim().max(240).optional(),
});
export type OrgRoomSaveContext = z.infer<typeof OrgRoomSaveContextSchema>;

export const ProfileStatusKindSchema = z.enum(['online', 'focus', 'away', 'ooo']);
export type ProfileStatusKind = z.infer<typeof ProfileStatusKindSchema>;

export const ProfileMetaSchema = z.object({
    title: z.string().trim().max(64).nullable().optional(),
    bio: z.string().trim().max(280).nullable().optional(),
    statusKind: ProfileStatusKindSchema.optional(),
    statusText: z.string().trim().max(80).nullable().optional(),
    timezone: z.string().trim().max(64).nullable().optional(),
    avatarColor: z.enum(['teal', 'blue', 'violet', 'amber', 'rose', 'slate']).nullable().optional(),
    avatarUrl: z.string().trim().max(256).nullable().optional(),
});
export type ProfileMetaView = z.infer<typeof ProfileMetaSchema>;

export const OrgSessionShareCreateSchema = z.object({
    sessionId: z.string().trim().min(1).max(128),
    role: z.enum(['viewer', 'driver']).optional(),
});
export type OrgSessionShareCreate = z.infer<typeof OrgSessionShareCreateSchema>;

// ---- Response / View Types ----

export interface OrgSummaryView {
    id: string;
    slug: string;
    name: string;
    description: string | null;
    role: OrgMemberRole;
    memberCount: number;
    roomCount: number;
    agentCount: number;
    unreadCount?: number;
    domains: string[];
    createdAt: number;
}

export interface OrgJoinPreviewView {
    org: { id: string; slug: string; name: string; description: string | null; domains: string[]; memberCount: number };
    alreadyMember: boolean;
    memberRole: OrgMemberRole | null;
    eligibleVerifiedEmail: string | null;
    verifiedEmailConflict: boolean;
    inviteValid: boolean;
}

export interface OrgMemberView {
    id: string;
    orgId: string;
    accountId: string;
    displayName: string;
    username: string | null;
    verifiedEmail: string | null;
    role: OrgMemberRole;
    kind: OrgMemberKind;
    status: OrgMemberStatus;
    verifiedVia: OrgVerifiedVia;
    onlineMachines: number;
    profileMeta?: ProfileMetaView | null;
    joinedAt: number;
}

export interface OrgInviteView {
    id: string;
    orgId: string;
    code: string;
    role: 'member' | 'guest';
    email: string | null;
    maxUses: number | null;
    usedCount: number;
    expiresAt: number | null;
    revokedAt: number | null;
    createdAt: number;
}

export interface ContextDocView {
    id: string;
    scope: ContextScope;
    scopeId: string;
    slug: string;
    title: string;
    content: string;
    version: number;
    updatedByAccountId: string;
    updatedAt: number;
}

export interface ContextDocSummaryView {
    scope: ContextScope;
    scopeId: string;
    orgSlug?: string;
    orgName?: string;
    slug: string;
    title: string;
    version: number;
    sizeBytes: number;
    updatedAt: number;
}

export interface ContextDocRevisionView {
    version: number;
    content: string;
    summary: string | null;
    updatedByAccountId: string;
    createdAt: number;
}

export interface EffectiveContextResponse {
    versionHash: string;
    orgs: Array<{
        orgId: string;
        orgSlug: string;
        orgName: string;
        indexContent: string;
        indexVersion: number;
        truncated: boolean;
        subDocs: Array<{ slug: string; title: string; version: number }>;
    }>;
    teams?: Array<{
        teamId: string;
        teamSlug: string;
        teamName: string;
        orgSlug: string;
        indexContent: string;
        indexVersion: number;
        truncated: boolean;
        subDocs: Array<{ slug: string; title: string; version: number }>;
    }>;
    personal: {
        indexContent: string;
        indexVersion: number;
        truncated: boolean;
        subDocs: Array<{ slug: string; title: string; version: number }>;
    };
    agent?: {
        agentId: string;
        handle: string;
        displayName: string;
        systemInstructions: string;
        instructionsVersion: number;
        truncated: boolean;
        delegated: boolean;
        mountedDocs: Array<{ scope: string; scopeId: string; slug: string; title: string; content: string }>;
    };
    room?: {
        roomId: string;
        orgSlug: string;
        name: string;
        description: string | null;
    };
}

export interface OrgAgentView {
    id: string;
    orgId: string;
    ownerAccountId: string;
    ownerDisplayName: string;
    handle: string;
    displayName: string;
    description: string | null;
    harness: OrgAgentHarness;
    model: string | null;
    directory: string | null;
    machineIds: string[];
    offlinePolicy: OrgAgentOfflinePolicy;
    permissionTier: OrgAgentPermissionTier;
    systemInstructions?: string;
    instructionsVersion?: number;
    mountedContextSlugs?: MountedContextRef[];
    allowedTools?: string[];
    allowedDirectories?: string[];
    worktreePolicy?: OrgAgentWorktreePolicy;
    callerScope?: OrgAgentCallerScope;
    allowedCallerIds?: string[];
    acceptMode?: OrgAgentAcceptMode;
    trustedTeamIds?: string[];
    capabilities?: string[];
    maxConcurrency?: number;
    paused?: boolean;
    approvalStatus?: OrgApprovalStatus;
    hasPendingConfig?: boolean;
    policyConfigured?: boolean;
    teamIds?: string[];
    enabled: boolean;
    online: boolean;
    activeMachineId: string | null;
    createdAt: number;
    updatedAt: number;
}

export interface OrgRoomParticipantView {
    id: string;
    kind: 'human' | 'agent';
    accountId: string | null;
    agentId: string | null;
    displayName: string;
    handle: string | null;
    boundSessionId: string | null;
    boundMachineId: string | null;
    lastReadSeq?: number;
    online: boolean;
    permissionTier?: OrgAgentPermissionTier;
    harness?: OrgAgentHarness;
    profileMeta?: ProfileMetaView | null;
    joinedAt: number;
}

export interface OrgRoomSummaryView {
    id: string;
    orgId: string;
    teamId?: string | null;
    kind?: OrgRoomKind;
    linkedIssueId?: string | null;
    linkedHandoffId?: string | null;
    slug: string;
    name: string;
    description: string | null;
    avatarUrl?: string | null;
    avatarEmoji?: string | null;
    avatarColor?: string | null;
    visibility: OrgRoomVisibility;
    botReplyMode?: OrgRoomBotReplyMode;
    participantCount: number;
    agentHandles: string[];
    lastMessageSeq?: number;
    unreadCount?: number;
    hasUnreadMention?: boolean;
    lastMessageAt: number | null;
    lastMessagePreview: string | null;
    lastMessageSenderName?: string | null;
    createdAt: number;
}

export interface OrgRoomMessageReactionView {
    emoji: string;
    count: number;
    users: Array<{ accountId: string; displayName: string }>;
}

export interface OrgRoomMessageView {
    id: string;
    roomId: string;
    seq: number;
    senderKind: 'human' | 'agent' | 'system';
    senderAccountId: string | null;
    senderAgentId: string | null;
    senderName: string;
    senderHandle: string | null;
    body: string;
    mentions: string[];
    mentionTargets?: OrgRoomMentionTarget[];
    reactions?: OrgRoomMessageReactionView[];
    replyToMessageId: string | null;
    linkedSessionId: string | null;
    chainDepth: number;
    deletedAt?: number | null;
    createdAt: number;
}

export interface OrgRoomDispatchStepView {
    text: string;
    phase?: OrgRoomDispatchPhase;
    at: number;
}

export interface OrgRoomDispatchView {
    id: string;
    roomId: string;
    orgId: string;
    agentId: string;
    agentHandle: string;
    agentDisplayName: string;
    ownerAccountId: string;
    triggerMessageId: string;
    targetMachineId: string | null;
    sessionId: string | null;
    status: OrgRoomDispatchStatus;
    phase?: OrgRoomDispatchPhase;
    statusText?: string | null;
    steps?: OrgRoomDispatchStepView[];
    triggeredByKind?: 'human' | 'agent' | 'system' | null;
    triggeredByHandle?: string | null;
    triggeredByName?: string | null;
    chainDepth: number;
    error: string | null;
    replyMessageId: string | null;
    createdAt: number;
    updatedAt: number;
}

export interface OrgRoomDetailView {
    /** Only links visible to the requesting team member in this message window. */
    issueLinks?: { sourceMessageId: string; id: string; teamId: string; issueKey: string }[];
    room: OrgRoomSummaryView;
    participants: OrgRoomParticipantView[];
    messages: OrgRoomMessageView[];
    activeDispatches: OrgRoomDispatchView[];
    pinnedMessage?: OrgRoomMessageView | null;
}

export interface OrgDaemonRosterEntry {
    kind: 'human' | 'agent';
    handle: string | null;
    displayName: string;
    description?: string | null;
    online: boolean;
    busy?: boolean;
    permissionTier?: OrgAgentPermissionTier;
}

export const ORG_ISSUE_WORKER_VERSION = 3;
/** Workers enforcing per-engine read-only mode and acting on cancellation. */
export const ORG_POLICY_WORKER_VERSION = 4;

export interface OrgDaemonDispatchPayload {
    issueId?: string;
    expectedBranch?: string | null;
    teamId?: string | null;
    projectId?: string | null;
    dispatchId: string;
    orgId: string;
    orgSlug: string;
    roomId: string;
    roomName: string;
    agentId: string;
    agentHandle: string;
    agentDisplayName: string;
    harness: OrgAgentHarness;
    model: string | null;
    directory: string | null;
    permissionTier: OrgAgentPermissionTier;
    boundSessionId: string | null;
    boundMachineId: string | null;
    triggerMessage: {
        id: string;
        seq: number;
        senderName: string;
        senderHandle?: string | null;
        senderKind: 'human' | 'agent' | 'system';
        replyToMessageId?: string | null;
        body: string;
        createdAt: number;
    };
    recentMessages: Array<{
        seq: number;
        senderName: string;
        senderHandle?: string | null;
        senderKind: 'human' | 'agent' | 'system';
        replyToMessageId?: string | null;
        body: string;
        createdAt: number;
    }>;
    roomRoster?: OrgDaemonRosterEntry[];
    chainDepth: number;
    /** B-1041: Delegated security & persona fields passed to daemon worker */
    delegated?: boolean;
    originActorId?: string | null;
    systemInstructions?: string;
    allowedDirectories?: string[];
    allowedTools?: string[];
    worktreePolicy?: OrgAgentWorktreePolicy;
    /** B-1047: Why this dispatch was triggered (explicit @mention vs proactive room listening). */
    triggerReason?: OrgRoomDispatchTriggerReason;
}

export interface OrgSessionShareView {
    id: string;
    orgId: string;
    sessionId: string;
    sharedByAccountId: string;
    sharedByName: string;
    role: 'viewer' | 'driver';
    active: boolean;
    updatedAt: number;
    createdAt: number;
}

// ---- Pure functions ----

/**
 * Extract unique lowercase `@handle` mentions from room message text.
 * Strips fenced code blocks (```...```) and inline code (`...`) first so pasted
 * decorators, emails, or code snippets never trigger agents accidentally.
 */
export function parseRoomMentions(body: string): string[] {
    if (!body) return [];
    const stripped = body
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/`[^`\n]*`/g, ' ');
    const seen = new Set<string>();
    const out: string[] = [];
    // Negative lookbehind avoids matching emails like alice@acme.com
    const re = /(?:^|[\s([{"'，。！？、：；])@([a-zA-Z0-9][a-zA-Z0-9_-]{1,31})\b/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(stripped)) !== null) {
        const handle = m[1].toLowerCase();
        if (!seen.has(handle)) {
            seen.add(handle);
            out.push(handle);
        }
    }
    return out;
}

export interface MachineSelectionInput {
    preferredMachineIds: readonly string[];
    offlinePolicy: OrgAgentOfflinePolicy;
    onlineMachineIds: ReadonlySet<string>;
    boundMachineId?: string | null;
}

export interface MachineSelectionResult {
    machineId: string | null;
    status: 'queued' | 'offline_queued';
    reusedBound: boolean;
}

/**
 * Pure multi-machine host-pool router for OrgAgent dispatches:
 * 1. Reuse the room's warm bound machine if still online (and permitted by policy).
 * 2. In `queue` mode with a configured primary host, pin to primary (queued online or offline_queued).
 * 3. In `fallback` mode, pick the highest-priority online host from `preferredMachineIds`,
 *    or any online host if `preferredMachineIds` is empty.
 */
export function selectOrgAgentMachine(input: MachineSelectionInput): MachineSelectionResult {
    const { preferredMachineIds, offlinePolicy, onlineMachineIds, boundMachineId } = input;
    const primary = preferredMachineIds[0] ?? null;

    if (boundMachineId && onlineMachineIds.has(boundMachineId)) {
        const allowedByPool = preferredMachineIds.length === 0 || preferredMachineIds.includes(boundMachineId);
        if (allowedByPool && (offlinePolicy !== 'queue' || !primary || boundMachineId === primary)) {
            return { machineId: boundMachineId, status: 'queued', reusedBound: true };
        }
    }

    if (offlinePolicy === 'queue' && primary) {
        return {
            machineId: primary,
            status: onlineMachineIds.has(primary) ? 'queued' : 'offline_queued',
            reusedBound: false,
        };
    }

    if (preferredMachineIds.length > 0) {
        for (const id of preferredMachineIds) {
            if (onlineMachineIds.has(id)) {
                return { machineId: id, status: 'queued', reusedBound: false };
            }
        }
        return { machineId: primary, status: 'offline_queued', reusedBound: false };
    }

    const anyOnline = onlineMachineIds.values().next().value as string | undefined;
    if (anyOnline) {
        return { machineId: anyOnline, status: 'queued', reusedBound: false };
    }
    return { machineId: null, status: 'offline_queued', reusedBound: false };
}

/** Truncate UTF-8 text cleanly without exceeding `maxBytes`. */
export function truncateUtf8(text: string, maxBytes: number): { text: string; truncated: boolean } {
    const encoder = new TextEncoder();
    const bytes = encoder.encode(text);
    if (bytes.length <= maxBytes) return { text, truncated: false };
    let end = maxBytes;
    // Back up across UTF-8 continuation bytes (10xxxxxx) so we never split a multi-byte char
    while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--;
    const decoder = new TextDecoder();
    return { text: decoder.decode(bytes.subarray(0, end)), truncated: true };
}
