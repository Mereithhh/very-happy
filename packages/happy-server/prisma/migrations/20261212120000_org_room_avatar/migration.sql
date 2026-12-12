-- B-1046: Add customizable group avatar fields to OrgRoom
ALTER TABLE "OrgRoom" ADD COLUMN IF NOT EXISTS "avatarUrl" TEXT;
ALTER TABLE "OrgRoom" ADD COLUMN IF NOT EXISTS "avatarEmoji" TEXT;
ALTER TABLE "OrgRoom" ADD COLUMN IF NOT EXISTS "avatarColor" TEXT;
