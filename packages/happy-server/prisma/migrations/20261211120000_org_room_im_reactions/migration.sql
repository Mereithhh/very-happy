-- B-1037: Org Room IM reactions, structured mentions, and message recall (100% additive)

ALTER TABLE "OrgRoomMessage"
    ADD COLUMN IF NOT EXISTS "mentionTargets" JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMP(3);

CREATE TABLE IF NOT EXISTS "OrgRoomMessageReaction" (
    "id" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "emoji" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrgRoomMessageReaction_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "OrgRoomMessageReaction_messageId_accountId_emoji_key"
    ON "OrgRoomMessageReaction"("messageId", "accountId", "emoji");

CREATE INDEX IF NOT EXISTS "OrgRoomMessageReaction_messageId_idx"
    ON "OrgRoomMessageReaction"("messageId");

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'OrgRoomMessageReaction_messageId_fkey'
    ) THEN
        ALTER TABLE "OrgRoomMessageReaction"
            ADD CONSTRAINT "OrgRoomMessageReaction_messageId_fkey"
            FOREIGN KEY ("messageId") REFERENCES "OrgRoomMessage"("id")
            ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;
