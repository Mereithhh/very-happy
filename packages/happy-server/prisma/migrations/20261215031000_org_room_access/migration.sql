-- Existing read receipts are not proof of an independent team guest invitation.
ALTER TABLE "OrgRoomParticipant" ADD COLUMN "guestUntil" TIMESTAMP(3);
ALTER TABLE "OrgRoomDispatch" ADD COLUMN "originActorId" TEXT;
ALTER TABLE "OrgAgentHandoff" ADD COLUMN "roomMessageId" TEXT;
ALTER TABLE "OrgRoomDispatch" ADD COLUMN "approvedBy" TEXT;

-- Older versions automatically bound the owner's private execution session
-- during escalation. Keep the owner's session, result and subsequent room work.
UPDATE "OrgRoomParticipant" p
SET "boundSessionId" = NULL, "boundMachineId" = NULL
FROM "OrgAgentHandoff" h JOIN "OrgRoom" r ON r.id = h."linkedRoomId"
WHERE r.kind = 'handoff' AND r.visibility = 'private' AND r."orgId" = h."orgId"
  AND p."roomId" = r.id AND p."agentId" = h."toAgentId"
  AND p."boundSessionId" = h."resultSessionId";
