-- B-1041: Org -> Team governance, Bot persona/security policies, Team Projects & local mappings,
-- Team Issues closed loop, cross-session Bot Handoffs, and Org Audit Trail.
-- 100% additive, non-destructive migration.

-- 1. Project: teamId + ProjectLocalMapping
ALTER TABLE "Project" ADD COLUMN IF NOT EXISTS "teamId" TEXT;
CREATE INDEX IF NOT EXISTS "Project_orgId_teamId_idx" ON "Project"("orgId", "teamId");

CREATE TABLE IF NOT EXISTS "ProjectLocalMapping" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "machineId" TEXT NOT NULL,
    "localPath" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ProjectLocalMapping_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "ProjectLocalMapping_projectId_accountId_machineId_key" ON "ProjectLocalMapping"("projectId", "accountId", "machineId");
CREATE INDEX IF NOT EXISTS "ProjectLocalMapping_accountId_machineId_idx" ON "ProjectLocalMapping"("accountId", "machineId");
DO $$ BEGIN
    ALTER TABLE "ProjectLocalMapping" ADD CONSTRAINT "ProjectLocalMapping_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 2. OrgTeam, OrgTeamMember, OrgTeamAgent
CREATE TABLE IF NOT EXISTS "OrgTeam" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "keyPrefix" TEXT NOT NULL DEFAULT 'TM',
    "issueSeq" INTEGER NOT NULL DEFAULT 0,
    "settings" JSONB NOT NULL DEFAULT '{}',
    "createdByAccountId" TEXT NOT NULL,
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OrgTeam_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "OrgTeam_orgId_slug_key" ON "OrgTeam"("orgId", "slug");
CREATE INDEX IF NOT EXISTS "OrgTeam_orgId_archivedAt_idx" ON "OrgTeam"("orgId", "archivedAt");
DO $$ BEGIN
    ALTER TABLE "OrgTeam" ADD CONSTRAINT "OrgTeam_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "OrgTeamMember" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'member',
    "status" TEXT NOT NULL DEFAULT 'active',
    "approvedByAccountId" TEXT,
    "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OrgTeamMember_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "OrgTeamMember_teamId_accountId_key" ON "OrgTeamMember"("teamId", "accountId");
CREATE INDEX IF NOT EXISTS "OrgTeamMember_orgId_accountId_idx" ON "OrgTeamMember"("orgId", "accountId");
CREATE INDEX IF NOT EXISTS "OrgTeamMember_teamId_status_idx" ON "OrgTeamMember"("teamId", "status");
DO $$ BEGIN
    ALTER TABLE "OrgTeamMember" ADD CONSTRAINT "OrgTeamMember_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "OrgTeam"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "OrgTeamAgent" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "approvalStatus" TEXT NOT NULL DEFAULT 'approved',
    "approvedByAccountId" TEXT,
    "addedByAccountId" TEXT NOT NULL,
    "addedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OrgTeamAgent_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "OrgTeamAgent_teamId_agentId_key" ON "OrgTeamAgent"("teamId", "agentId");
CREATE INDEX IF NOT EXISTS "OrgTeamAgent_orgId_agentId_idx" ON "OrgTeamAgent"("orgId", "agentId");
CREATE INDEX IF NOT EXISTS "OrgTeamAgent_teamId_approvalStatus_idx" ON "OrgTeamAgent"("teamId", "approvalStatus");
DO $$ BEGIN
    ALTER TABLE "OrgTeamAgent" ADD CONSTRAINT "OrgTeamAgent_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "OrgTeam"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "OrgTeamAgent" ADD CONSTRAINT "OrgTeamAgent_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "OrgAgent"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 3. OrgAgent persona, context mount allowlist, security & policy fields
ALTER TABLE "OrgAgent" ADD COLUMN IF NOT EXISTS "systemInstructions" TEXT NOT NULL DEFAULT '';
ALTER TABLE "OrgAgent" ADD COLUMN IF NOT EXISTS "instructionsVersion" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "OrgAgent" ADD COLUMN IF NOT EXISTS "mountedContextSlugs" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "OrgAgent" ADD COLUMN IF NOT EXISTS "allowedTools" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "OrgAgent" ADD COLUMN IF NOT EXISTS "allowedDirectories" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "OrgAgent" ADD COLUMN IF NOT EXISTS "worktreePolicy" TEXT NOT NULL DEFAULT 'auto';
ALTER TABLE "OrgAgent" ADD COLUMN IF NOT EXISTS "callerScope" TEXT NOT NULL DEFAULT 'team_members';
ALTER TABLE "OrgAgent" ADD COLUMN IF NOT EXISTS "allowedCallerIds" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "OrgAgent" ADD COLUMN IF NOT EXISTS "acceptMode" TEXT NOT NULL DEFAULT 'team_auto_cross_approve';
ALTER TABLE "OrgAgent" ADD COLUMN IF NOT EXISTS "trustedTeamIds" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "OrgAgent" ADD COLUMN IF NOT EXISTS "capabilities" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "OrgAgent" ADD COLUMN IF NOT EXISTS "maxConcurrency" INTEGER NOT NULL DEFAULT 2;
ALTER TABLE "OrgAgent" ADD COLUMN IF NOT EXISTS "paused" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "OrgAgent" ADD COLUMN IF NOT EXISTS "approvalStatus" TEXT NOT NULL DEFAULT 'approved';
ALTER TABLE "OrgAgent" ADD COLUMN IF NOT EXISTS "pendingConfig" JSONB;
ALTER TABLE "OrgAgent" ADD COLUMN IF NOT EXISTS "policyConfigured" BOOLEAN NOT NULL DEFAULT false;

-- 4. OrgRoom teamId, kind, linkedIssueId, linkedHandoffId
ALTER TABLE "OrgRoom" ADD COLUMN IF NOT EXISTS "teamId" TEXT;
ALTER TABLE "OrgRoom" ADD COLUMN IF NOT EXISTS "kind" TEXT NOT NULL DEFAULT 'channel';
ALTER TABLE "OrgRoom" ADD COLUMN IF NOT EXISTS "linkedIssueId" TEXT;
ALTER TABLE "OrgRoom" ADD COLUMN IF NOT EXISTS "linkedHandoffId" TEXT;
CREATE INDEX IF NOT EXISTS "OrgRoom_orgId_teamId_idx" ON "OrgRoom"("orgId", "teamId");
DO $$ BEGIN
    ALTER TABLE "OrgRoom" ADD CONSTRAINT "OrgRoom_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "OrgTeam"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 5. OrgTeamIssue & OrgTeamIssueComment
CREATE TABLE IF NOT EXISTS "OrgTeamIssue" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "projectId" TEXT,
    "number" INTEGER NOT NULL,
    "issueKey" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'open',
    "priority" TEXT NOT NULL DEFAULT 'medium',
    "labels" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "reporterAccountId" TEXT NOT NULL,
    "assigneeAccountId" TEXT,
    "assigneeAgentId" TEXT,
    "claimStatus" TEXT NOT NULL DEFAULT 'none',
    "pendingClaimAgentId" TEXT,
    "pendingClaimNote" TEXT,
    "linkedRoomId" TEXT,
    "sourceRoomId" TEXT,
    "sourceMessageId" TEXT,
    "prUrl" TEXT,
    "deliverySummary" TEXT,
    "reviewRequestedAt" TIMESTAMP(3),
    "reviewedByAccountId" TEXT,
    "completedAt" TIMESTAMP(3),
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OrgTeamIssue_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "OrgTeamIssue_teamId_number_key" ON "OrgTeamIssue"("teamId", "number");
CREATE INDEX IF NOT EXISTS "OrgTeamIssue_orgId_teamId_status_idx" ON "OrgTeamIssue"("orgId", "teamId", "status");
CREATE INDEX IF NOT EXISTS "OrgTeamIssue_teamId_updatedAt_idx" ON "OrgTeamIssue"("teamId", "updatedAt");
DO $$ BEGIN
    ALTER TABLE "OrgTeamIssue" ADD CONSTRAINT "OrgTeamIssue_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "OrgTeamIssue" ADD CONSTRAINT "OrgTeamIssue_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "OrgTeam"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "OrgTeamIssue" ADD CONSTRAINT "OrgTeamIssue_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "OrgTeamIssueComment" (
    "id" TEXT NOT NULL,
    "issueId" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'comment',
    "authorKind" TEXT NOT NULL DEFAULT 'human',
    "authorAccountId" TEXT,
    "authorAgentId" TEXT,
    "body" TEXT NOT NULL,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OrgTeamIssueComment_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "OrgTeamIssueComment_issueId_createdAt_idx" ON "OrgTeamIssueComment"("issueId", "createdAt");
DO $$ BEGIN
    ALTER TABLE "OrgTeamIssueComment" ADD CONSTRAINT "OrgTeamIssueComment_issueId_fkey" FOREIGN KEY ("issueId") REFERENCES "OrgTeamIssue"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 6. OrgAgentHandoff
CREATE TABLE IF NOT EXISTS "OrgAgentHandoff" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "teamId" TEXT,
    "fromAccountId" TEXT NOT NULL,
    "fromSessionId" TEXT,
    "originActorId" TEXT NOT NULL,
    "callerTier" TEXT NOT NULL DEFAULT 'owner_gated',
    "effectiveTier" TEXT NOT NULL DEFAULT 'readonly',
    "toAgentId" TEXT NOT NULL,
    "toOwnerAccountId" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'ask',
    "status" TEXT NOT NULL DEFAULT 'pending_approval',
    "intent" TEXT NOT NULL,
    "verifiedFacts" TEXT NOT NULL DEFAULT '',
    "artifacts" JSONB NOT NULL DEFAULT '[]',
    "expectedOutput" TEXT NOT NULL DEFAULT '',
    "boundaries" TEXT NOT NULL DEFAULT '',
    "targetMachineId" TEXT,
    "resultSessionId" TEXT,
    "resultSummary" TEXT,
    "error" TEXT,
    "linkedRoomId" TEXT,
    "approvalDecidedBy" TEXT,
    "approvalDecidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OrgAgentHandoff_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "OrgAgentHandoff_orgId_status_idx" ON "OrgAgentHandoff"("orgId", "status");
CREATE INDEX IF NOT EXISTS "OrgAgentHandoff_toOwnerAccountId_status_idx" ON "OrgAgentHandoff"("toOwnerAccountId", "status");
CREATE INDEX IF NOT EXISTS "OrgAgentHandoff_fromAccountId_createdAt_idx" ON "OrgAgentHandoff"("fromAccountId", "createdAt");
CREATE INDEX IF NOT EXISTS "OrgAgentHandoff_targetMachineId_status_idx" ON "OrgAgentHandoff"("targetMachineId", "status");
DO $$ BEGIN
    ALTER TABLE "OrgAgentHandoff" ADD CONSTRAINT "OrgAgentHandoff_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "OrgAgentHandoff" ADD CONSTRAINT "OrgAgentHandoff_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "OrgTeam"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "OrgAgentHandoff" ADD CONSTRAINT "OrgAgentHandoff_toAgentId_fkey" FOREIGN KEY ("toAgentId") REFERENCES "OrgAgent"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 7. OrgAuditEvent
CREATE TABLE IF NOT EXISTS "OrgAuditEvent" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "teamId" TEXT,
    "actorAccountId" TEXT NOT NULL,
    "originActorId" TEXT,
    "action" TEXT NOT NULL,
    "targetType" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OrgAuditEvent_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "OrgAuditEvent_orgId_createdAt_idx" ON "OrgAuditEvent"("orgId", "createdAt");
CREATE INDEX IF NOT EXISTS "OrgAuditEvent_orgId_teamId_createdAt_idx" ON "OrgAuditEvent"("orgId", "teamId", "createdAt");
DO $$ BEGIN
    ALTER TABLE "OrgAuditEvent" ADD CONSTRAINT "OrgAuditEvent_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
