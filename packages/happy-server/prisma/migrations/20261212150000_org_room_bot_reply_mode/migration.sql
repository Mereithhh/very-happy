-- B-1047: Add proactive bot reply mode to OrgRoom (mention_only | smart | always)
ALTER TABLE "OrgRoom" ADD COLUMN IF NOT EXISTS "botReplyMode" TEXT NOT NULL DEFAULT 'smart';
