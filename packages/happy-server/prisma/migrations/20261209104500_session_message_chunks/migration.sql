-- B-1032: SessionMessage chunk compaction (Phase 1).
-- Additive DDL only: adds a defaulted column on Session (metadata-only on PG 11+)
-- and creates SessionMessageChunk with its Account counter trigger.
-- Existing server binaries never read or write this column/table and keep running.
-- Rollback: revert the image only (or disable VH_MESSAGE_COMPACTION_ENABLED) and keep the table/column.

ALTER TABLE "Session" ADD COLUMN "compactedUpToSeq" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "SessionMessageChunk" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "seqFrom" INTEGER NOT NULL,
    "seqTo" INTEGER NOT NULL,
    "messageCount" INTEGER NOT NULL,
    "format" INTEGER NOT NULL DEFAULT 1,
    "payload" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SessionMessageChunk_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "SessionMessageChunk_sessionId_seqFrom_key"
    ON "SessionMessageChunk"("sessionId", "seqFrom");

CREATE INDEX "SessionMessageChunk_sessionId_seqTo_idx"
    ON "SessionMessageChunk"("sessionId", "seqTo");

CREATE INDEX "SessionMessageChunk_accountId_idx"
    ON "SessionMessageChunk"("accountId");

ALTER TABLE "SessionMessageChunk"
    ADD CONSTRAINT "SessionMessageChunk_sessionId_fkey"
    FOREIGN KEY ("sessionId") REFERENCES "Session"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

CREATE FUNCTION maintain_account_message_chunk_counters() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'DELETE' OR TG_OP = 'UPDATE' THEN
        UPDATE "Account"
        SET "messageCount" = GREATEST(0, "messageCount" - OLD."messageCount"),
            "messageBytes" = GREATEST(0, "messageBytes" - COALESCE(octet_length(OLD."payload"), 0))
        WHERE "id" = OLD."accountId";
    END IF;

    IF TG_OP = 'INSERT' OR TG_OP = 'UPDATE' THEN
        UPDATE "Account"
        SET "messageCount" = "messageCount" + NEW."messageCount",
            "messageBytes" = "messageBytes" + COALESCE(octet_length(NEW."payload"), 0)
        WHERE "id" = NEW."accountId";
    END IF;

    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER account_message_chunk_counters
AFTER INSERT OR DELETE OR UPDATE OF "payload", "messageCount", "accountId" ON "SessionMessageChunk"
FOR EACH ROW EXECUTE FUNCTION maintain_account_message_chunk_counters();
