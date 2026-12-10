-- B-1034: Organizations, 3-Layer Global Context, Named Org Agents, Mixed Human×Agent Rooms
-- Purely additive migration: zero destructive changes to existing tables.

ALTER TABLE "Project" ADD COLUMN IF NOT EXISTS "orgId" TEXT;
ALTER TABLE "Project" ADD COLUMN IF NOT EXISTS "orgVisibility" TEXT;
CREATE INDEX IF NOT EXISTS "Project_orgId_idx" ON "Project"("orgId");

CREATE TABLE IF NOT EXISTS "Organization" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "settings" JSONB NOT NULL DEFAULT '{}',
    "createdByAccountId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Organization_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "Organization_slug_key" ON "Organization"("slug");

CREATE TABLE IF NOT EXISTS "OrganizationMember" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'member',
    "kind" TEXT NOT NULL DEFAULT 'human',
    "status" TEXT NOT NULL DEFAULT 'active',
    "verifiedEmail" TEXT,
    "verifiedVia" TEXT NOT NULL DEFAULT 'email_otp',
    "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removedAt" TIMESTAMP(3),
    CONSTRAINT "OrganizationMember_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "OrganizationMember_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "OrganizationMember_orgId_accountId_key" ON "OrganizationMember"("orgId", "accountId");
CREATE UNIQUE INDEX IF NOT EXISTS "OrganizationMember_orgId_verifiedEmail_key" ON "OrganizationMember"("orgId", "verifiedEmail");
CREATE INDEX IF NOT EXISTS "OrganizationMember_accountId_status_idx" ON "OrganizationMember"("accountId", "status");
CREATE INDEX IF NOT EXISTS "OrganizationMember_orgId_status_idx" ON "OrganizationMember"("orgId", "status");

CREATE TABLE IF NOT EXISTS "OrganizationDomain" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "claimMode" TEXT NOT NULL DEFAULT 'verified_email',
    "oidcProvider" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OrganizationDomain_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "OrganizationDomain_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "OrganizationDomain_orgId_domain_key" ON "OrganizationDomain"("orgId", "domain");
CREATE INDEX IF NOT EXISTS "OrganizationDomain_domain_idx" ON "OrganizationDomain"("domain");

CREATE TABLE IF NOT EXISTS "OrganizationInvite" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'member',
    "email" TEXT,
    "maxUses" INTEGER,
    "usedCount" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdByAccountId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OrganizationInvite_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "OrganizationInvite_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "OrganizationInvite_code_key" ON "OrganizationInvite"("code");
CREATE INDEX IF NOT EXISTS "OrganizationInvite_orgId_idx" ON "OrganizationInvite"("orgId");

CREATE TABLE IF NOT EXISTS "ContextDocument" (
    "id" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "scopeId" TEXT NOT NULL,
    "slug" TEXT NOT NULL DEFAULT 'index',
    "title" TEXT NOT NULL,
    "content" TEXT NOT NULL DEFAULT '',
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedByAccountId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ContextDocument_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "ContextDocument_scope_scopeId_slug_key" ON "ContextDocument"("scope", "scopeId", "slug");
CREATE INDEX IF NOT EXISTS "ContextDocument_scope_scopeId_idx" ON "ContextDocument"("scope", "scopeId");

CREATE TABLE IF NOT EXISTS "ContextDocumentRevision" (
    "id" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "content" TEXT NOT NULL,
    "summary" TEXT,
    "updatedByAccountId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ContextDocumentRevision_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ContextDocumentRevision_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "ContextDocument"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "ContextDocumentRevision_documentId_version_idx" ON "ContextDocumentRevision"("documentId", "version");

CREATE TABLE IF NOT EXISTS "OrgAgent" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "ownerAccountId" TEXT NOT NULL,
    "handle" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "description" TEXT,
    "harness" TEXT NOT NULL DEFAULT 'claude',
    "model" TEXT,
    "directory" TEXT,
    "machineIds" JSONB NOT NULL DEFAULT '[]',
    "offlinePolicy" TEXT NOT NULL DEFAULT 'fallback',
    "permissionTier" TEXT NOT NULL DEFAULT 'owner_gated',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OrgAgent_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "OrgAgent_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "OrgAgent_orgId_handle_key" ON "OrgAgent"("orgId", "handle");
CREATE INDEX IF NOT EXISTS "OrgAgent_orgId_enabled_idx" ON "OrgAgent"("orgId", "enabled");
CREATE INDEX IF NOT EXISTS "OrgAgent_ownerAccountId_idx" ON "OrgAgent"("ownerAccountId");

CREATE TABLE IF NOT EXISTS "OrgRoom" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "visibility" TEXT NOT NULL DEFAULT 'org',
    "lastMessageSeq" INTEGER NOT NULL DEFAULT 0,
    "createdByAccountId" TEXT NOT NULL,
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OrgRoom_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "OrgRoom_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "OrgRoom_orgId_slug_key" ON "OrgRoom"("orgId", "slug");
CREATE INDEX IF NOT EXISTS "OrgRoom_orgId_archivedAt_idx" ON "OrgRoom"("orgId", "archivedAt");

CREATE TABLE IF NOT EXISTS "OrgRoomParticipant" (
    "id" TEXT NOT NULL,
    "roomId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "accountId" TEXT,
    "agentId" TEXT,
    "boundSessionId" TEXT,
    "boundMachineId" TEXT,
    "lastReadSeq" INTEGER NOT NULL DEFAULT 0,
    "addedByAccountId" TEXT NOT NULL,
    "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OrgRoomParticipant_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "OrgRoomParticipant_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES "OrgRoom"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "OrgRoomParticipant_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "OrgAgent"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "OrgRoomParticipant_roomId_accountId_key" ON "OrgRoomParticipant"("roomId", "accountId");
CREATE UNIQUE INDEX IF NOT EXISTS "OrgRoomParticipant_roomId_agentId_key" ON "OrgRoomParticipant"("roomId", "agentId");
CREATE INDEX IF NOT EXISTS "OrgRoomParticipant_roomId_idx" ON "OrgRoomParticipant"("roomId");
CREATE INDEX IF NOT EXISTS "OrgRoomParticipant_boundSessionId_idx" ON "OrgRoomParticipant"("boundSessionId");

CREATE TABLE IF NOT EXISTS "OrgRoomMessage" (
    "id" TEXT NOT NULL,
    "roomId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "senderKind" TEXT NOT NULL,
    "senderAccountId" TEXT,
    "senderAgentId" TEXT,
    "body" TEXT NOT NULL,
    "mentions" JSONB NOT NULL DEFAULT '[]',
    "replyToMessageId" TEXT,
    "linkedSessionId" TEXT,
    "chainDepth" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OrgRoomMessage_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "OrgRoomMessage_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES "OrgRoom"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "OrgRoomMessage_roomId_seq_key" ON "OrgRoomMessage"("roomId", "seq");
CREATE INDEX IF NOT EXISTS "OrgRoomMessage_roomId_createdAt_idx" ON "OrgRoomMessage"("roomId", "createdAt");

CREATE TABLE IF NOT EXISTS "OrgRoomDispatch" (
    "id" TEXT NOT NULL,
    "roomId" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "ownerAccountId" TEXT NOT NULL,
    "triggerMessageId" TEXT NOT NULL,
    "targetMachineId" TEXT,
    "sessionId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "chainDepth" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "replyMessageId" TEXT,
    "claimedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OrgRoomDispatch_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "OrgRoomDispatch_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES "OrgRoom"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "OrgRoomDispatch_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "OrgAgent"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "OrgRoomDispatch_ownerAccountId_status_idx" ON "OrgRoomDispatch"("ownerAccountId", "status");
CREATE INDEX IF NOT EXISTS "OrgRoomDispatch_targetMachineId_status_idx" ON "OrgRoomDispatch"("targetMachineId", "status");
CREATE INDEX IF NOT EXISTS "OrgRoomDispatch_roomId_createdAt_idx" ON "OrgRoomDispatch"("roomId", "createdAt");
CREATE INDEX IF NOT EXISTS "OrgRoomDispatch_sessionId_idx" ON "OrgRoomDispatch"("sessionId");

CREATE TABLE IF NOT EXISTS "OrgSessionShare" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "sharedByAccountId" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'viewer',
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OrgSessionShare_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "OrgSessionShare_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "OrgSessionShare_orgId_sessionId_key" ON "OrgSessionShare"("orgId", "sessionId");
CREATE INDEX IF NOT EXISTS "OrgSessionShare_orgId_revokedAt_idx" ON "OrgSessionShare"("orgId", "revokedAt");
CREATE INDEX IF NOT EXISTS "OrgSessionShare_sessionId_revokedAt_idx" ON "OrgSessionShare"("sessionId", "revokedAt");
