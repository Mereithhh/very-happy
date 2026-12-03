-- Composite indexes for ordered per-team scans (eliminating repeated seq scans
-- and in-memory sorts on TeamOperation / TeamMessage) and a partial index for
-- GET /v1/sessions?scope=unarchived.
CREATE INDEX IF NOT EXISTS "TeamOperation_teamId_createdAt_id_idx"
    ON "TeamOperation"("teamId", "createdAt", "id");

CREATE INDEX IF NOT EXISTS "TeamMessage_teamId_createdAt_id_idx"
    ON "TeamMessage"("teamId", "createdAt", "id");

CREATE INDEX IF NOT EXISTS "Session_accountId_active_updatedAt_unarchived_idx"
    ON "Session"("accountId", "active" DESC, "updatedAt" DESC)
    WHERE "archivedAt" IS NULL;
