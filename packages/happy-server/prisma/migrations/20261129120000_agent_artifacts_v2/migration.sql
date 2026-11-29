-- B-994 Artifacts v2 (specs/2026-11-artifacts-v2.md). Expand only: four NEW tables, no backfill.
-- No existing table, column or index changes (the v1 "Artifact" table is untouched), so the
-- previous image keeps running on this schema.
-- Rollback: revert the image only and keep these tables (the previous image never reads them).
-- To remove the feature's data for good afterwards (loses every v2 artifact and share link):
--   DROP TABLE "AgentArtifactShareLinkAccess", "AgentArtifactShareLink", "AgentArtifactVersion", "AgentArtifact";
--   DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261129120000_agent_artifacts_v2';

-- CreateTable
CREATE TABLE "AgentArtifact" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "sessionId" TEXT,
    "kind" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "latestVersion" INTEGER NOT NULL,
    "header" BYTEA NOT NULL,
    "headerVersion" INTEGER NOT NULL,
    "dataEncryptionKey" BYTEA NOT NULL,
    "seq" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AgentArtifact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentArtifactVersion" (
    "artifactId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "body" BYTEA NOT NULL,
    "sessionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentArtifactVersion_pkey" PRIMARY KEY ("artifactId","version")
);

-- CreateTable
CREATE TABLE "AgentArtifactShareLink" (
    "id" TEXT NOT NULL,
    "artifactId" TEXT NOT NULL,
    "createdByAccountId" TEXT NOT NULL,
    "tokenHash" BYTEA NOT NULL,
    "pinnedVersion" INTEGER,
    "expiresAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "accessCount" INTEGER NOT NULL DEFAULT 0,
    "lastAccessedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AgentArtifactShareLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentArtifactShareLinkAccess" (
    "id" TEXT NOT NULL,
    "linkId" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ipHash" BYTEA NOT NULL,
    "bot" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "AgentArtifactShareLinkAccess_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AgentArtifact_accountId_updatedAt_idx" ON "AgentArtifact"("accountId", "updatedAt" DESC);

-- CreateIndex
CREATE INDEX "AgentArtifact_accountId_sessionId_updatedAt_idx" ON "AgentArtifact"("accountId", "sessionId", "updatedAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "AgentArtifactShareLink_tokenHash_key" ON "AgentArtifactShareLink"("tokenHash");

-- CreateIndex
CREATE INDEX "AgentArtifactShareLink_artifactId_idx" ON "AgentArtifactShareLink"("artifactId");

-- CreateIndex
CREATE INDEX "AgentArtifactShareLink_createdByAccountId_idx" ON "AgentArtifactShareLink"("createdByAccountId");

-- CreateIndex
CREATE INDEX "AgentArtifactShareLinkAccess_linkId_at_idx" ON "AgentArtifactShareLinkAccess"("linkId", "at");

-- CreateIndex
CREATE INDEX "AgentArtifactShareLinkAccess_at_idx" ON "AgentArtifactShareLinkAccess"("at");

-- AddForeignKey
ALTER TABLE "AgentArtifact" ADD CONSTRAINT "AgentArtifact_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentArtifact" ADD CONSTRAINT "AgentArtifact_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentArtifactVersion" ADD CONSTRAINT "AgentArtifactVersion_artifactId_fkey" FOREIGN KEY ("artifactId") REFERENCES "AgentArtifact"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentArtifactShareLink" ADD CONSTRAINT "AgentArtifactShareLink_artifactId_fkey" FOREIGN KEY ("artifactId") REFERENCES "AgentArtifact"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentArtifactShareLinkAccess" ADD CONSTRAINT "AgentArtifactShareLinkAccess_linkId_fkey" FOREIGN KEY ("linkId") REFERENCES "AgentArtifactShareLink"("id") ON DELETE CASCADE ON UPDATE CASCADE;
