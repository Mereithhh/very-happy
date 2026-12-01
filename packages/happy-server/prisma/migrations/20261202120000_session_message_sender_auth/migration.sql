-- B-1009: credential type that wrote each session message (and each queued prompt).
-- Nullable, no default, no backfill: existing rows stay NULL and Postgres adds the column without rewriting the table.
ALTER TABLE "SessionMessage" ADD COLUMN "senderAuth" TEXT;
ALTER TABLE "SessionPromptQueueItem" ADD COLUMN "senderAuth" TEXT;
-- The previous image never reads or writes these columns, so it keeps running on this schema.
-- Rollback: revert the image only and keep the columns.
