import { db } from '@/storage/db';
import type { Tx } from '@/storage/inTx';
import { requireOrg } from './errors';

type Room = { id: string; orgId: string; teamId: string | null; visibility: string; kind: string };
type Participation = { guestUntil: Date | null };

export function roomVisible(room: Room, teamMember: boolean, participant?: Participation | null) {
    if (room.visibility === 'private') return Boolean(participant);
    if (!room.teamId) return room.visibility === 'org';
    return teamMember || (room.kind === 'channel' && !!participant?.guestUntil && participant.guestUntil > new Date());
}

// Callers without a prior membership check must also be active in the organization.
export async function roomReader(room: Room, accountId: string, client: Tx = db, allowGuests = true) {
    const active = await client.organizationMember.findFirst({
        where: { orgId: room.orgId, accountId, status: 'active' }, select: { id: true },
    });
    if (!active) return false;
    if (!room.teamId && room.visibility === 'org') return true;
    const participant = await client.orgRoomParticipant.findUnique({
        where: { roomId_accountId: { roomId: room.id, accountId } }, select: { guestUntil: true },
    });
    const member = room.teamId && room.visibility !== 'private' && await client.orgTeamMember.findFirst({
        where: { teamId: room.teamId, accountId, status: 'active', team: { archivedAt: null } }, select: { id: true },
    });
    return roomVisible(room, !!member, allowGuests || room.visibility === 'private' ? participant : null);
}

export async function roomAudience(roomId: string, allowGuests = true) {
    const room = await db.orgRoom.findFirst({
        where: { id: roomId, archivedAt: null },
        select: { id: true, orgId: true, teamId: true, visibility: true, kind: true,
            participants: { where: { kind: 'human' }, select: { accountId: true, guestUntil: true } } },
    });
    if (!room) return new Set<string>();
    const candidates = new Set<string>();
    for (const p of room.participants) {
        if (p.accountId && (allowGuests || room.visibility === 'private') && roomVisible(room, false, p)) candidates.add(p.accountId);
    }
    if (room.teamId && room.visibility !== 'private') {
        const rows = await db.orgTeamMember.findMany({
            where: { teamId: room.teamId, orgId: room.orgId, status: 'active', team: { archivedAt: null } },
            select: { accountId: true },
        });
        for (const row of rows) candidates.add(row.accountId);
    }
    const active = await db.organizationMember.findMany({
        where: { orgId: room.orgId, status: 'active',
            ...(!room.teamId && room.visibility === 'org' ? {} : { accountId: { in: [...candidates] } }) },
        select: { accountId: true },
    });
    return new Set(active.map(row => row.accountId));
}

// Recording a read, mentioning a teammate or adding a team member never creates a guest grant.
export async function guestExpiry(client: Tx, room: Room, actor: string, guest: string) {
    if (!room.teamId || actor === guest) return null;
    const members = await client.orgTeamMember.findMany({
        where: { teamId: room.teamId, status: 'active', accountId: { in: [actor, guest] }, team: { archivedAt: null } },
        select: { accountId: true, role: true },
    });
    const inviter = members.find(row => row.accountId === actor);
    requireOrg(inviter, 'team_access_denied', 403);
    if (members.some(row => row.accountId === guest)) return null;
    requireOrg(room.kind === 'channel' && room.visibility !== 'private' && inviter.role === 'lead', 'team_lead_required', 403);
    return new Date(Date.now() + 7 * 86400_000);
}
