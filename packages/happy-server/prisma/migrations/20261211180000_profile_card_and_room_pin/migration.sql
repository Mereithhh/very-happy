-- B-1039: Rich account profile metadata & org room pinned message pointer (100% additive nullable columns)
ALTER TABLE "Account" ADD COLUMN IF NOT EXISTS "profileMeta" JSONB;
ALTER TABLE "OrgRoom" ADD COLUMN IF NOT EXISTS "pinnedMessageId" TEXT;
