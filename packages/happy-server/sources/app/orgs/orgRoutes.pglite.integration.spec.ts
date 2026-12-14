import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import fastify, { type FastifyInstance } from 'fastify';
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from 'fastify-type-provider-zod';
import type { PrismaClient } from '@prisma/client';

vi.mock('@/utils/log', () => ({ log: () => undefined, warn: () => undefined }));
vi.mock('@/app/audit/producer', () => ({ businessAuditEnabled: () => false, publishAudit: () => undefined }));
vi.mock('@/app/push/pushDispatch', () => ({ dispatchDeviceEventPush: vi.fn(async () => undefined) }));
vi.mock('@/app/events/eventRouter', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/app/events/eventRouter')>();
    return { ...actual, eventRouter: { emitUpdate: vi.fn(), emitEphemeral: vi.fn(), emitToRooms: vi.fn(), setSessionFanout: vi.fn() } };
});

describe('B-1034 orgRoutes + contextRoutes HTTP contract (pglite)', () => {
    const root = mkdtempSync(join(tmpdir(), 'vh-org-routes-'));
    let db: PrismaClient;
    let app: FastifyInstance;
    let adminId: string;
    let memberId: string;

    async function createAccount(username: string, email: string) {
        const account = await db.account.create({
            data: { publicKey: randomBytes(16).toString('hex'), username, firstName: username },
        });
        await db.accountIdentity.create({
            data: { accountId: account.id, provider: 'email', providerSubject: email, email },
        });
        return account.id;
    }

    beforeAll(async () => {
        process.env.DB_PROVIDER = 'pglite';
        process.env.PGLITE_DIR = join(root, 'db');
        process.env.HANDY_MASTER_SECRET = 'org-routes-contract-test-only';
        const { runMigrations } = await import('../../standalone');
        await runMigrations({ pgliteDir: process.env.PGLITE_DIR, migrationsDir: join(process.cwd(), 'prisma/migrations') });
        await (await import('@/modules/encrypt')).initEncrypt();
        ({ db } = await import('@/storage/db'));

        adminId = await createAccount('admin_u', 'admin@acme.example');
        memberId = await createAccount('member_u', 'member@acme.example');
        process.env.VH_FEEDBACK_ADMIN_ACCOUNT_IDS = adminId;

        app = fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        app.decorate('authenticate', async (request: any) => {
            request.userId = String(request.headers['x-test-user'] ?? adminId);
            request.authLoginSessionId = request.headers['x-test-token-kind'] === 'machine'
                ? undefined
                : 'test-human-login-session';
        });
        const typed = app.withTypeProvider<ZodTypeProvider>();
        const { orgRoutes } = await import('@/app/api/routes/orgRoutes');
        const { contextRoutes } = await import('@/app/api/routes/contextRoutes');
        const { accountRoutes } = await import('@/app/api/routes/accountRoutes');
        orgRoutes(typed as any);
        contextRoutes(typed as any);
        accountRoutes(typed as any);
        await app.ready();
    }, 30_000);

    afterAll(async () => {
        delete process.env.VH_FEEDBACK_ADMIN_ACCOUNT_IDS;
        await app?.close();
        try { await db?.$disconnect(); } catch {}
        rmSync(root, { recursive: true, force: true });
    });

    it('matches every exact HTTP path used by happy-web-v2 apiOrgs & happy-cli context client', async () => {
        const asAdmin = { 'x-test-user': adminId };
        const asMember = { 'x-test-user': memberId };

        // Non-admin cannot create org under default admin policy
        const listMember0 = await app.inject({ method: 'GET', url: '/v1/orgs', headers: asMember });
        expect(listMember0.statusCode).toBe(200);
        expect(listMember0.json()).toMatchObject({ orgs: [], canCreateOrg: false, unreadTotal: 0 });

        const forbiddenCreate = await app.inject({
            method: 'POST',
            url: '/v1/orgs',
            headers: asMember,
            payload: { slug: 'rogue', name: 'Rogue' },
        });
        expect(forbiddenCreate.statusCode).toBe(403);
        expect(forbiddenCreate.json().error).toBe('org_creation_admin_only');

        // Admin creates org
        const created = await app.inject({
            method: 'POST',
            url: '/v1/orgs',
            headers: asAdmin,
            payload: { slug: 'acme', name: 'Acme', domains: ['acme.example'] },
        });
        expect(created.statusCode).toBe(200);
        const orgId = created.json().org.id as string;

        // Backfill exact path used by apiOrgs.backfillDomains
        const backfill = await app.inject({
            method: 'POST',
            url: `/v1/orgs/${orgId}/members/backfill-domain`,
            headers: asAdmin,
            payload: {},
        });
        expect(backfill.statusCode).toBe(200);
        expect(backfill.json().added).toBe(1);

        // Shared sessions exact path used by apiOrgs.listSharedSessions/shareSessionWithOrg
        const sess = await db.session.create({
            data: { accountId: adminId, tag: 't1', metadata: 'enc' },
        });
        const shared = await app.inject({
            method: 'POST',
            url: `/v1/orgs/${orgId}/sessions`,
            headers: asAdmin,
            payload: { sessionId: sess.id, role: 'viewer' },
        });
        expect(shared.statusCode).toBe(200);
        const listedShares = await app.inject({
            method: 'GET',
            url: `/v1/orgs/${orgId}/sessions`,
            headers: asMember,
        });
        expect(listedShares.statusCode).toBe(200);
        expect(listedShares.json().sessions).toHaveLength(1);

        // Room + message + unread + mark read exact paths
        const roomRes = await app.inject({
            method: 'POST',
            url: `/v1/orgs/${orgId}/rooms`,
            headers: asAdmin,
            payload: { name: 'General', visibility: 'org' },
        });
        expect(roomRes.statusCode).toBe(200);
        const roomId = roomRes.json().room.id as string;
        await app.inject({
            method: 'POST',
            url: `/v1/orgs/rooms/${roomId}/participants`,
            headers: asAdmin,
            payload: { kind: 'human', accountId: memberId },
        });
        const msgRes = await app.inject({
            method: 'POST',
            url: `/v1/orgs/rooms/${roomId}/messages`,
            headers: asAdmin,
            payload: { body: 'Hello **team**!' },
        });
        expect(msgRes.statusCode).toBe(200);
        const firstMsgId = msgRes.json().message.id as string;

        // Quote-reply message carries replyToMessageId
        const replyRes = await app.inject({
            method: 'POST',
            url: `/v1/orgs/rooms/${roomId}/messages`,
            headers: asAdmin,
            payload: { body: 'Following up on this', replyToMessageId: firstMsgId },
        });
        expect(replyRes.statusCode).toBe(200);
        expect(replyRes.json().message.replyToMessageId).toBe(firstMsgId);

        const memberOrgs = await app.inject({ method: 'GET', url: '/v1/orgs', headers: asMember });
        expect(memberOrgs.json().unreadTotal).toBe(2);

        const readRes = await app.inject({
            method: 'POST',
            url: `/v1/orgs/rooms/${roomId}/read`,
            headers: asMember,
            payload: {},
        });
        expect(readRes.statusCode).toBe(200);
        expect(readRes.json()).toEqual({ ok: true, lastReadSeq: 2 });

        const memberOrgsAfter = await app.inject({ method: 'GET', url: '/v1/orgs', headers: asMember });
        expect(memberOrgsAfter.json().unreadTotal).toBe(0);

        // Register an agent, mark a dispatch failed, verify GET room surfaces it, then retry via HTTP
        const machine = await db.machine.create({
            data: { id: 'm-retry-1', accountId: adminId, metadata: '{}', active: true, lastActiveAt: new Date() },
        });
        const agentRes = await app.inject({
            method: 'POST',
            url: `/v1/orgs/${orgId}/agents`,
            headers: asAdmin,
            payload: {
                handle: 'ops-bot',
                callerScope: 'org_members', acceptMode: 'auto', policyConfigured: true,
                displayName: 'Ops Bot',
                machineIds: [machine.id],
                harness: 'claude',
            },
        });
        expect(agentRes.statusCode).toBe(200);
        const mentionRes = await app.inject({
            method: 'POST',
            url: `/v1/orgs/rooms/${roomId}/messages`,
            headers: asMember,
            payload: { body: '@ops-bot check status' },
        });
        expect(mentionRes.statusCode).toBe(200);
        const dispatchId = mentionRes.json().dispatches[0].id as string;
        await db.orgRoomDispatch.update({
            where: { id: dispatchId },
            data: { status: 'failed', error: 'simulated timeout' },
        });
        const detailBeforeRetry = await app.inject({ method: 'GET', url: `/v1/orgs/rooms/${roomId}`, headers: asMember });
        expect(detailBeforeRetry.statusCode).toBe(200);
        expect(detailBeforeRetry.json().activeDispatches.some((d: any) => d.id === dispatchId && d.status === 'failed')).toBe(true);

        const retryRes = await app.inject({
            method: 'POST',
            url: `/v1/orgs/rooms/${roomId}/dispatches/${dispatchId}/retry`,
            headers: asMember,
        });
        expect(retryRes.statusCode).toBe(200);
        expect(retryRes.json().dispatch.status).toBe('queued');
        expect(retryRes.json().dispatch.error).toBeNull();
        // Finish the retry before another writer uses this same machine and checkout.
        const retryClaim = await app.inject({ method: 'GET',
            url: '/v1/orgs/dispatches/claim?workerVersion=4&machineId=' + machine.id, headers: asAdmin });
        expect(retryClaim.json().dispatches).toMatchObject([{ dispatchId }]);
        const finishedRetry = await app.inject({ method: 'POST',
            url: '/v1/orgs/dispatches/' + dispatchId + '/complete', headers: asAdmin, payload: { replyBody: 'Done' } });
        expect(finishedRetry.statusCode).toBe(200);

        // B-1037 IM features: batch invite, human @mention + hasUnreadMention, reactions, recall, room update
        const member2 = await db.account.create({ data: { publicKey: 'pk-org-im-m2', firstName: 'Carol', lastName: 'Lin' } });
        await db.organizationMember.create({
            data: { orgId, accountId: member2.id, role: 'member', kind: 'human', status: 'active', verifiedVia: 'admin' },
        });
        const asMember2 = { 'x-test-user': member2.id };

        const batchRes = await app.inject({
            method: 'POST',
            url: `/v1/orgs/rooms/${roomId}/participants/batch`,
            headers: asAdmin,
            payload: { accountIds: [member2.id], agentIds: [agentRes.json().agent.id] },
        });
        expect(batchRes.statusCode).toBe(200);
        expect(batchRes.json().addedHumans).toBe(1);
        expect(batchRes.json().addedAgents).toBe(0); // ops-bot already auto-joined
        expect(batchRes.json().systemMessage?.senderKind).toBe('system');

        const patchRoom = await app.inject({
            method: 'PATCH',
            url: `/v1/orgs/rooms/${roomId}`,
            headers: asAdmin,
            payload: { name: 'Engineering IM', description: 'Feishu-grade room' },
        });
        expect(patchRoom.statusCode).toBe(200);
        expect(patchRoom.json().room.name).toBe('Engineering IM');

        // Human @mention sets hasUnreadMention for Carol
        const humanMention = await app.inject({
            method: 'POST',
            url: `/v1/orgs/rooms/${roomId}/messages`,
            headers: asAdmin,
            payload: {
                body: '@Carol Lin please review PR',
                mentionTargets: [{ kind: 'human', id: member2.id, displayName: 'Carol Lin' }],
            },
        });
        expect(humanMention.statusCode).toBe(200);
        const mentionedMsgId = humanMention.json().message.id as string;
        expect(humanMention.json().message.mentionTargets).toEqual(
            expect.arrayContaining([expect.objectContaining({ kind: 'human', id: member2.id })]),
        );

        const carolRooms = await app.inject({ method: 'GET', url: `/v1/orgs/${orgId}/rooms`, headers: asMember2 });
        expect(carolRooms.statusCode).toBe(200);
        const carolRoom = carolRooms.json().rooms.find((r: any) => r.id === roomId);
        expect(carolRoom.unreadCount).toBeGreaterThanOrEqual(1);
        expect(carolRoom.hasUnreadMention).toBe(true);

        // Reactions: Carol adds 👍, Admin adds 👍, Carol toggles 👍 off
        const react1 = await app.inject({
            method: 'POST',
            url: `/v1/orgs/rooms/${roomId}/messages/${mentionedMsgId}/reactions`,
            headers: asMember2,
            payload: { emoji: '👍' },
        });
        expect(react1.statusCode).toBe(200);
        expect(react1.json().reactions[0]).toMatchObject({ emoji: '👍', count: 1 });

        const react2 = await app.inject({
            method: 'POST',
            url: `/v1/orgs/rooms/${roomId}/messages/${mentionedMsgId}/reactions`,
            headers: asAdmin,
            payload: { emoji: '👍' },
        });
        expect(react2.json().reactions[0]).toMatchObject({ emoji: '👍', count: 2 });

        const react3 = await app.inject({
            method: 'POST',
            url: `/v1/orgs/rooms/${roomId}/messages/${mentionedMsgId}/reactions`,
            headers: asMember2,
            payload: { emoji: '👍' },
        });
        expect(react3.json().reactions[0]).toMatchObject({ emoji: '👍', count: 1 });

        // Recall: Carol cannot recall Admin's message, Admin can
        const forbidRecall = await app.inject({
            method: 'DELETE',
            url: `/v1/orgs/rooms/${roomId}/messages/${mentionedMsgId}`,
            headers: asMember2,
        });
        expect(forbidRecall.statusCode).toBe(403);

        const okRecall = await app.inject({
            method: 'DELETE',
            url: `/v1/orgs/rooms/${roomId}/messages/${mentionedMsgId}`,
            headers: asAdmin,
        });
        expect(okRecall.statusCode).toBe(200);
        expect(okRecall.json().message.deletedAt).toBeTruthy();
        expect(okRecall.json().message.body).toBe('');

        // Private room @agent not in room produces clear system note instead of silent ignore
        const privRoom = await app.inject({
            method: 'POST',
            url: `/v1/orgs/${orgId}/rooms`,
            headers: asAdmin,
            payload: { name: 'Private Ops', visibility: 'private' },
        });
        expect(privRoom.statusCode).toBe(200);
        const privRoomId = privRoom.json().room.id as string;
        await app.inject({
            method: 'POST',
            url: `/v1/orgs/rooms/${privRoomId}/messages`,
            headers: asAdmin,
            payload: { body: '@ops-bot hello private' },
        });
        const privDetail = await app.inject({ method: 'GET', url: `/v1/orgs/rooms/${privRoomId}`, headers: asAdmin });
        expect(privDetail.json().messages.some((m: any) => m.senderKind === 'system' && m.body.includes('@ops-bot'))).toBe(true);

        // B-1038: read receipts (`lastReadSeq` on participants), in-room search, and auth-gated room images
        expect(privDetail.json().participants.some((p: any) => p.kind === 'human' && typeof p.lastReadSeq === 'number')).toBe(true);

        const searchHit = await app.inject({
            method: 'GET',
            url: `/v1/orgs/rooms/${roomId}/messages/search?q=status`,
            headers: asAdmin,
        });
        expect(searchHit.statusCode).toBe(200);
        expect(searchHit.json().messages.some((m: any) => m.body.includes('check status'))).toBe(true);

        // Minimal valid 1x1 PNG
        const png1x1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=';
        const imgUpload = await app.inject({
            method: 'POST',
            url: `/v1/orgs/rooms/${roomId}/images`,
            headers: asAdmin,
            payload: { dataBase64: `data:image/png;base64,${png1x1}` },
        });
        expect(imgUpload.statusCode).toBe(200);
        const imgUrl = imgUpload.json().url as string;
        expect(imgUrl).toContain(`/v1/orgs/rooms/${roomId}/images/`);

        const imgFetch = await app.inject({ method: 'GET', url: imgUrl, headers: asMember2 });
        expect(imgFetch.statusCode).toBe(200);
        expect(imgFetch.headers['content-type']).toBe('image/png');

        // B-1039: Pin message & save message to org context
        const msgList = (await app.inject({ method: 'GET', url: `/v1/orgs/rooms/${roomId}`, headers: asAdmin })).json().messages as any[];
        const targetMsgId = msgList.find((m) => m.senderKind === 'human' && !m.deletedAt)?.id as string;
        expect(targetMsgId).toBeTruthy();

        const pinRes = await app.inject({
            method: 'POST',
            url: `/v1/orgs/rooms/${roomId}/pin`,
            headers: asAdmin,
            payload: { messageId: targetMsgId },
        });
        expect(pinRes.statusCode).toBe(200);
        expect(pinRes.json().pinnedMessage?.id).toBe(targetMsgId);

        const roomAfterPin = await app.inject({ method: 'GET', url: `/v1/orgs/rooms/${roomId}`, headers: asMember2 });
        expect(roomAfterPin.statusCode).toBe(200);
        expect(roomAfterPin.json().pinnedMessage?.id).toBe(targetMsgId);

        // B-1046: Regular member cannot write org-wide context via save-context; org admin succeeds
        const saveCtxDenied = await app.inject({
            method: 'POST',
            url: `/v1/orgs/rooms/${roomId}/messages/${targetMsgId}/save-context`,
            headers: asMember2,
            payload: {},
        });
        expect(saveCtxDenied.statusCode).toBe(403);

        const saveCtxRes = await app.inject({
            method: 'POST',
            url: `/v1/orgs/rooms/${roomId}/messages/${targetMsgId}/save-context`,
            headers: asAdmin,
            payload: {},
        });
        expect(saveCtxRes.statusCode).toBe(200);
        expect(saveCtxRes.json().slug).toBe('room-notes');
        expect(saveCtxRes.json().version).toBe(1);

        const savedDoc = await app.inject({ method: 'GET', url: `/v1/context/orgs/${orgId}/room-notes`, headers: asAdmin });
        expect(savedDoc.statusCode).toBe(200);
        expect(savedDoc.json().doc.content).toContain('#');

        const unpinRes = await app.inject({
            method: 'POST',
            url: `/v1/orgs/rooms/${roomId}/pin`,
            headers: asAdmin,
            payload: { messageId: null },
        });
        expect(unpinRes.statusCode).toBe(200);
        expect(unpinRes.json().pinnedMessage).toBeNull();

        // Context exact paths used by apiOrgs & happy-cli context/client.ts
        const putPersonal = await app.inject({
            method: 'PUT',
            url: '/v1/context/personal/index',
            headers: asMember,
            payload: { title: 'My Rules', content: 'Be concise.' },
        });
        expect(putPersonal.statusCode).toBe(200);

        const putOrg = await app.inject({
            method: 'PUT',
            url: `/v1/context/orgs/${orgId}/index`,
            headers: asAdmin,
            payload: { title: 'Acme Handbook', content: 'Always verify CI.' },
        });
        expect(putOrg.statusCode).toBe(200);

        const listCtx = await app.inject({ method: 'GET', url: '/v1/context', headers: asMember });
        expect(listCtx.statusCode).toBe(200);
        expect(listCtx.json().docs.length).toBeGreaterThanOrEqual(2);

        const effCtx = await app.inject({ method: 'GET', url: '/v1/context/effective', headers: asMember });
        expect(effCtx.statusCode).toBe(200);
        expect(effCtx.json().personal.indexContent).toContain('Be concise.');
        expect(effCtx.json().orgs[0].indexContent).toContain('Always verify CI.');

        // B-1039: Rich profileMeta update + avatar upload/download + member profile visibility
        const patchProfile = await app.inject({
            method: 'PATCH',
            url: '/v1/account/profile',
            headers: asAdmin,
            payload: {
                firstName: 'Alex',
                profileMeta: {
                    title: 'Principal Engineer',
                    bio: 'Building collaborative agent workspaces',
                    statusKind: 'focus',
                    statusText: 'Shipping B-1039',
                    timezone: 'Asia/Singapore',
                    avatarColor: 'violet',
                },
            },
        });
        expect(patchProfile.statusCode).toBe(200);
        expect(patchProfile.json().profileMeta?.title).toBe('Principal Engineer');
        expect(patchProfile.json().profileMeta?.statusKind).toBe('focus');

        const uploadAvatar = await app.inject({
            method: 'POST',
            url: '/v1/account/avatar',
            headers: asAdmin,
            payload: { dataBase64: `data:image/png;base64,${png1x1}` },
        });
        expect(uploadAvatar.statusCode).toBe(200);
        const avatarUrl = uploadAvatar.json().url as string;
        expect(avatarUrl).toContain('/v1/account/avatar/');

        const getAvatar = await app.inject({ method: 'GET', url: avatarUrl, headers: asMember });
        expect(getAvatar.statusCode).toBe(200);
        expect(getAvatar.headers['content-type']).toBe('image/png');

        const getMyProfile = await app.inject({ method: 'GET', url: '/v1/account/profile', headers: asAdmin });
        expect(getMyProfile.statusCode).toBe(200);
        expect(getMyProfile.json().profileMeta?.avatarUrl).toBe(avatarUrl);
        expect(getMyProfile.json().profileMeta?.title).toBe('Principal Engineer');

        const membersAfter = await app.inject({ method: 'GET', url: `/v1/orgs/${orgId}/members`, headers: asMember });
        expect(membersAfter.statusCode).toBe(200);
        const adminRow = (membersAfter.json().members as any[]).find((m) => m.accountId === adminId);
        expect(adminRow?.profileMeta?.title).toBe('Principal Engineer');
        expect(adminRow?.profileMeta?.avatarUrl).toBe(avatarUrl);

        // B-1044: Empty /complete MUST fail explicitly (never silently vanish with null reply!)
        const silentTrigger = await app.inject({
            method: 'POST',
            url: `/v1/orgs/rooms/${roomId}/messages`,
            headers: asMember,
            payload: { body: '@ops-bot check silent failure guard' },
        });
        expect(silentTrigger.statusCode).toBe(200);
        const silentDispatchId = silentTrigger.json().dispatches[0].id as string;

        const claimEmpty = await app.inject({
            method: 'GET',
            url: `/v1/orgs/dispatches/claim?workerVersion=4&machineId=${machine.id}`,
            headers: asAdmin,
        });
        expect(claimEmpty.statusCode).toBe(200);
        expect(claimEmpty.json().dispatches.some((d: any) => d.dispatchId === silentDispatchId)).toBe(true);

        const emptyComplete = await app.inject({
            method: 'POST',
            url: `/v1/orgs/dispatches/${silentDispatchId}/complete`,
            headers: asAdmin,
            payload: { linkedSessionId: 'sess-empty-1' },
        });
        expect(emptyComplete.statusCode).toBe(200);
        const failedDispatchRow = await db.orgRoomDispatch.findUnique({ where: { id: silentDispatchId } });
        expect(failedDispatchRow?.status).toBe('failed');
        expect(failedDispatchRow?.error).toContain('without posting a room reply');

        // B-1044: If agent ALREADY posted via /v1/orgs/session/:id/room-post (MCP org_room_post),
        // an empty daemon /complete links that reply cleanly without double-posting or failing.
        const mcpTrigger = await app.inject({
            method: 'POST',
            url: `/v1/orgs/rooms/${roomId}/messages`,
            headers: asMember,
            payload: { body: '@ops-bot reply via mcp' },
        });
        expect(mcpTrigger.statusCode).toBe(200);
        const mcpDispatchId = mcpTrigger.json().dispatches[0].id as string;

        await db.session.create({
            data: { id: 'sess-mcp-1', accountId: adminId, tag: 'mcp', metadata: '{}', active: true },
        });
        await app.inject({ method: 'GET', url: `/v1/orgs/dispatches/claim?workerVersion=4&machineId=${machine.id}`, headers: asAdmin });
        await app.inject({
            method: 'POST',
            url: `/v1/orgs/dispatches/${mcpDispatchId}/bind`,
            headers: asAdmin,
            payload: { sessionId: 'sess-mcp-1', machineId: machine.id },
        });
        const mcpPost = await app.inject({
            method: 'POST',
            url: '/v1/orgs/session/sess-mcp-1/room-post',
            headers: asAdmin,
            payload: { roomId, body: 'Posted directly via MCP org_room_post!' },
        });
        expect(mcpPost.statusCode).toBe(200);
        const mcpMsgId = mcpPost.json().message.id as string;

        const mcpComplete = await app.inject({
            method: 'POST',
            url: `/v1/orgs/dispatches/${mcpDispatchId}/complete`,
            headers: asAdmin,
            payload: { linkedSessionId: 'sess-mcp-1' },
        });
        expect(mcpComplete.statusCode).toBe(200);
        const linkedDispatchRow = await db.orgRoomDispatch.findUnique({ where: { id: mcpDispatchId } });
        expect(linkedDispatchRow?.status).toBe('completed');
        expect(linkedDispatchRow?.replyMessageId).toBe(mcpMsgId);

        // B-1046: humanOnly blocks machine tokens on privilege-bearing Org & Context routes
        const asAdminMachine = { 'x-test-user': adminId, 'x-test-token-kind': 'machine' };
        const blockedSec = await app.inject({
            method: 'PATCH',
            url: `/v1/orgs/${orgId}/security`,
            headers: asAdminMachine,
            payload: { freezeExternalHandoffs: true },
        });
        expect(blockedSec.statusCode).toBe(403);
        expect(blockedSec.json().error).toBe('owner_login_required');

        const blockedOrgCtx = await app.inject({
            method: 'PUT',
            url: `/v1/context/orgs/${orgId}`,
            headers: asAdminMachine,
            payload: { content: 'poisoned org context' },
        });
        expect(blockedOrgCtx.statusCode).toBe(403);
        expect(blockedOrgCtx.json().error).toBe('owner_login_required');

        const blockedShare = await app.inject({
            method: 'POST',
            url: `/v1/orgs/${orgId}/sessions`,
            headers: asAdminMachine,
            payload: { sessionId: 'sess-mcp-1', role: 'viewer' },
        });
        expect(blockedShare.statusCode).toBe(403);
        expect(blockedShare.json().error).toBe('owner_login_required');

        // B-1046: Room avatar CRUD + XSS URL rejection
        const badAvatar = await app.inject({
            method: 'PATCH',
            url: `/v1/orgs/rooms/${roomId}`,
            headers: asAdmin,
            payload: { avatarUrl: 'javascript:alert(1)' },
        });
        expect(badAvatar.statusCode).toBe(400);

        const goodAvatar = await app.inject({
            method: 'PATCH',
            url: `/v1/orgs/rooms/${roomId}`,
            headers: asAdmin,
            payload: { avatarEmoji: '🚀', avatarColor: 'blue' },
        });
        expect(goodAvatar.statusCode).toBe(200);
        expect(goodAvatar.json().room).toMatchObject({ avatarEmoji: '🚀', avatarColor: 'blue' });

        // B-1046: Non-admin cannot escalate via saveOrgRoomMessageToContext on org-wide room
        const escalatedCtx = await app.inject({
            method: 'POST',
            url: `/v1/orgs/rooms/${roomId}/messages/${mcpMsgId}/save-context`,
            headers: asMember,
            payload: { slug: 'index' },
        });
        expect(escalatedCtx.statusCode).toBe(403);

        // B-1046: Room @mention obeys org freezeExternalHandoffs kill switch
        const freezeRes = await app.inject({
            method: 'PATCH',
            url: `/v1/orgs/${orgId}/security`,
            headers: asAdmin,
            payload: { freezeExternalHandoffs: true },
        });
        expect(freezeRes.statusCode).toBe(200);
        const frozenMention = await app.inject({
            method: 'POST',
            url: `/v1/orgs/rooms/${roomId}/messages`,
            headers: asMember,
            payload: { body: '@ops-bot should be blocked by freeze' },
        });
        expect(frozenMention.statusCode).toBe(200);
        expect(frozenMention.json().dispatches).toHaveLength(0);

        // B-1047: Unfreeze and verify proactive botReplyMode ('smart' vs 'mention_only') + [NO_REPLY] silentSkip
        await app.inject({
            method: 'PATCH',
            url: `/v1/orgs/${orgId}/security`,
            headers: asAdmin,
            payload: { freezeExternalHandoffs: false },
        });
        const proRoomRes = await app.inject({
            method: 'POST',
            url: `/v1/orgs/${orgId}/rooms`,
            headers: asAdmin,
            payload: { name: 'Proactive Lab', agentIds: [agentRes.json().agent.id] },
        });
        expect(proRoomRes.statusCode).toBe(200);
        const proRoomId = proRoomRes.json().room.id as string;
        expect(proRoomRes.json().room.botReplyMode).toBe('smart');

        const proactiveMsg = await app.inject({
            method: 'POST',
            url: `/v1/orgs/rooms/${proRoomId}/messages`,
            headers: asAdmin,
            payload: { body: 'Can someone check why latency spiked?' },
        });
        expect(proactiveMsg.statusCode).toBe(200);
        expect(proactiveMsg.json().dispatches).toHaveLength(1);
        const proactiveDispatchId = proactiveMsg.json().dispatches[0].id as string;

        const claimedProactive = await app.inject({
            method: 'GET',
            url: `/v1/orgs/dispatches/claim?workerVersion=4&machineId=${machine.id}`,
            headers: asAdmin,
        });
        expect(claimedProactive.statusCode).toBe(200);
        const claimedItem = claimedProactive.json().dispatches.find((d: any) => d.dispatchId === proactiveDispatchId);
        expect(claimedItem?.triggerReason).toBe('single_bot_room');

        // Completing proactive dispatch with [NO_REPLY] finishes silently without posting a message or failing
        const quietComplete = await app.inject({
            method: 'POST',
            url: `/v1/orgs/dispatches/${proactiveDispatchId}/complete`,
            headers: asAdmin,
            payload: { replyBody: '[NO_REPLY]' },
        });
        expect(quietComplete.statusCode).toBe(200);
        expect(quietComplete.json().message).toBeNull();

        // Switching room to mention_only suppresses proactive dispatches when not @mentioned
        const mentionOnlyPatch = await app.inject({
            method: 'PATCH',
            url: `/v1/orgs/rooms/${proRoomId}`,
            headers: asAdmin,
            payload: { botReplyMode: 'mention_only' },
        });
        expect(mentionOnlyPatch.statusCode).toBe(200);
        expect(mentionOnlyPatch.json().room.botReplyMode).toBe('mention_only');

        const suppressedMsg = await app.inject({
            method: 'POST',
            url: `/v1/orgs/rooms/${proRoomId}/messages`,
            headers: asAdmin,
            payload: { body: 'Just human chat without mentioning any bot' },
        });
        expect(suppressedMsg.statusCode).toBe(200);
        expect(suppressedMsg.json().dispatches).toHaveLength(0);
    });
});
