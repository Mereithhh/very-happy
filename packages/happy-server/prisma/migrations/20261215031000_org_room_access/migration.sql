-- Existing read receipts are not proof of an independent team guest invitation.
ALTER TABLE "OrgRoomParticipant" ADD COLUMN "guestUntil" TIMESTAMP(3);
ALTER TABLE "OrgRoomDispatch" ADD COLUMN "originActorId" TEXT;
ALTER TABLE "OrgAgentHandoff" ADD COLUMN "roomMessageId" TEXT;
ALTER TABLE "OrgRoomDispatch" ADD COLUMN "approvedBy" TEXT;
