import { eventRouter, buildUpdateAccountUpdate } from "@/app/events/eventRouter";
import { db } from "@/storage/db";
import { Fastify } from "../types";
import { getLocalFilesDir, getPublicUrl, isLocalStorage, putLocalFile, s3bucket, s3client } from "@/storage/files";
import { z } from "zod";
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { ProfileMetaSchema } from "@slopus/happy-wire";
import { randomKeyNaked } from "@/utils/randomKeyNaked";
import { allocateUserSeq } from "@/storage/seq";
import { log } from "@/utils/log";
import { AccountProfile } from "@/types";
import {
    accountSettingsUpdateSchema,
    enforceAccountSettingsWriteRate,
} from '@/app/account/accountSettingsLimits';
import { enforceAccountWriteRate, isAccountResourceLimitError } from '@/app/api/resourceLimits';
import { primaryEmail, ProfileUsernameTakenError, profileUsernameSchema, updateAccountProfile } from '@/app/social/accountDirectory';
import { aggregateUsageReports, serializeUsageReports } from '@/app/usage/usageQuery';

const AVATAR_MAX_BYTES = 4 * 1024 * 1024;
const AVATAR_KEY_RE = /^[a-f0-9]{24}\.(png|jpg|webp|gif)$/;

function detectAvatarImageType(buf: Buffer): { ext: 'png' | 'jpg' | 'webp' | 'gif'; mime: string } | null {
    if (buf.length < 12) return null;
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return { ext: 'png', mime: 'image/png' };
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ext: 'jpg', mime: 'image/jpeg' };
    if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return { ext: 'gif', mime: 'image/gif' };
    if (buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 && buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50) {
        return { ext: 'webp', mime: 'image/webp' };
    }
    return null;
}

function parseProfileMeta(raw: unknown) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const parsed = ProfileMetaSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
}

export function accountRoutes(app: Fastify) {
    app.get('/v1/account/profile', {
        preHandler: app.authenticate,
    }, async (request, reply) => {
        const userId = request.userId;
        const user = await db.account.findUniqueOrThrow({
            where: { id: userId },
            select: {
                firstName: true,
                lastName: true,
                username: true,
                avatar: true,
                profileMeta: true,
                githubUser: true
            }
        });
        const [serviceTokens, email] = await Promise.all([
            db.serviceAccountToken.findMany({ where: { accountId: userId } }),
            primaryEmail(userId),
        ]);
        const connectedVendors = new Set(serviceTokens.map(t => t.vendor));
        return reply.send({
            id: userId,
            timestamp: Date.now(),
            firstName: user.firstName,
            lastName: user.lastName,
            username: user.username,
            email,
            profileMeta: parseProfileMeta(user.profileMeta),
            avatar: user.avatar ? { ...user.avatar, url: getPublicUrl(user.avatar.path) } : null,
            github: user.githubUser ? user.githubUser.profile : null,
            connectedServices: Array.from(connectedVendors)
        });
    });

    // B-621 / B-1039: editable profile (display name, public handle, and rich profileMeta).
    app.patch('/v1/account/profile', {
        preHandler: app.authenticate,
        schema: {
            body: z.object({
                firstName: z.string().max(80).nullable().optional(),
                lastName: z.string().max(80).nullable().optional(),
                username: z.string().max(64).nullable().optional(),
                profileMeta: ProfileMetaSchema.nullable().optional(),
            }).strict(),
            response: {
                200: z.object({
                    firstName: z.string().nullable(),
                    lastName: z.string().nullable(),
                    username: z.string().nullable(),
                    profileMeta: ProfileMetaSchema.nullable().optional(),
                }),
                400: z.object({ error: z.literal('invalid_username') }),
                409: z.object({ error: z.literal('username_taken') }),
                429: z.object({ error: z.literal('too_many_requests') }),
            },
        },
    }, async (request, reply) => {
        try {
            await enforceAccountWriteRate({ accountId: request.userId, resource: 'profile', envName: 'MAX_PROFILE_WRITES_PER_ACCOUNT_PER_MINUTE', fallback: 20 });
        } catch (error) {
            if (isAccountResourceLimitError(error)) return reply.code(429).send({ error: 'too_many_requests' as const });
            throw error;
        }
        if (request.body.username && !profileUsernameSchema.safeParse(request.body.username).success) {
            return reply.code(400).send({ error: 'invalid_username' as const });
        }
        try {
            const account = await updateAccountProfile(request.userId, request.body);
            const seq = await allocateUserSeq(request.userId);
            eventRouter.emitUpdate({ userId: request.userId, payload: buildUpdateAccountUpdate(request.userId, { firstName: account.firstName, lastName: account.lastName, username: account.username } as any, seq, randomKeyNaked(12)) });
            return reply.send({
                firstName: account.firstName,
                lastName: account.lastName,
                username: account.username,
                profileMeta: parseProfileMeta(account.profileMeta),
            });
        } catch (error) {
            if (error instanceof ProfileUsernameTakenError) return reply.code(409).send({ error: 'username_taken' as const });
            throw error;
        }
    });

    // B-1039: Auth-gated profile avatar upload + read (PNG/JPEG/WebP/GIF <= 4MB)
    app.post('/v1/account/avatar', {
        preHandler: app.authenticate,
        schema: {
            body: z.object({ dataBase64: z.string().min(16).max(6 * 1024 * 1024) }),
        },
    }, async (request, reply) => {
        try {
            await enforceAccountWriteRate({ accountId: request.userId, resource: 'profile', envName: 'MAX_PROFILE_WRITES_PER_ACCOUNT_PER_MINUTE', fallback: 20 });
        } catch (error) {
            if (isAccountResourceLimitError(error)) return reply.code(429).send({ error: 'too_many_requests' });
            throw error;
        }
        const stripped = request.body.dataBase64.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '').trim();
        const buf = Buffer.from(stripped, 'base64');
        if (buf.length === 0 || buf.length > AVATAR_MAX_BYTES) {
            return reply.code(400).send({ error: 'avatar_too_large' });
        }
        const detected = detectAvatarImageType(buf);
        if (!detected) {
            return reply.code(400).send({ error: 'unsupported_image_type' });
        }
        const fileKey = `${randomBytes(12).toString('hex')}.${detected.ext}`;
        const storagePath = `avatars/${request.userId}/${fileKey}`;
        if (isLocalStorage()) {
            await putLocalFile(storagePath, buf);
        } else {
            await s3client.putObject(s3bucket, storagePath, buf, buf.length, { 'Content-Type': detected.mime });
        }
        const url = `/v1/account/avatar/${encodeURIComponent(request.userId)}/${encodeURIComponent(fileKey)}`;
        const account = await updateAccountProfile(request.userId, { profileMeta: { avatarUrl: url } });
        return reply.send({ url, profileMeta: parseProfileMeta(account.profileMeta) });
    });

    app.get('/v1/account/avatar/:accountId/:fileKey', {
        preHandler: app.authenticate,
        schema: {
            params: z.object({
                accountId: z.string().min(1).max(128),
                fileKey: z.string().min(1).max(64),
            }),
        },
    }, async (request, reply) => {
        const match = AVATAR_KEY_RE.exec(request.params.fileKey);
        if (!match) return reply.code(404).send({ error: 'avatar_not_found' });
        const ext = match[1];
        const mime = ext === 'png' ? 'image/png' : ext === 'jpg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : 'image/gif';
        const storagePath = `avatars/${request.params.accountId}/${request.params.fileKey}`;
        if (isLocalStorage()) {
            const root = path.resolve(getLocalFilesDir()) + path.sep;
            const full = path.resolve(getLocalFilesDir(), storagePath);
            if (!full.startsWith(root) || !fs.existsSync(full)) {
                return reply.code(404).send({ error: 'avatar_not_found' });
            }
            return reply
                .header('Content-Type', mime)
                .header('Cache-Control', 'private, max-age=3600')
                .send(fs.readFileSync(full));
        }
        try {
            const stream = await s3client.getObject(s3bucket, storagePath);
            const chunks: Buffer[] = [];
            for await (const chunk of stream) {
                chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
            }
            return reply
                .header('Content-Type', mime)
                .header('Cache-Control', 'private, max-age=3600')
                .send(Buffer.concat(chunks));
        } catch {
            return reply.code(404).send({ error: 'avatar_not_found' });
        }
    });

    // Get Account Settings API
    app.get('/v1/account/settings', {
        preHandler: app.authenticate,
        schema: {
            response: {
                200: z.object({
                    settings: z.string().nullable(),
                    settingsVersion: z.number()
                }),
                500: z.object({
                    error: z.literal('Failed to get account settings')
                })
            }
        }
    }, async (request, reply) => {
        try {
            const user = await db.account.findUnique({
                where: { id: request.userId },
                select: { settings: true, settingsVersion: true }
            });

            if (!user) {
                return reply.code(500).send({ error: 'Failed to get account settings' });
            }

            return reply.send({
                settings: user.settings,
                settingsVersion: user.settingsVersion
            });
        } catch (error) {
            return reply.code(500).send({ error: 'Failed to get account settings' });
        }
    });

    // Update Account Settings API
    app.post('/v1/account/settings', {
        schema: {
            body: accountSettingsUpdateSchema,
            response: {
                200: z.union([z.object({
                    success: z.literal(true),
                    version: z.number()
                }), z.object({
                    success: z.literal(false),
                    error: z.literal('version-mismatch'),
                    currentVersion: z.number(),
                    currentSettings: z.string().nullable()
                })]),
                500: z.object({
                    success: z.literal(false),
                    error: z.literal('Failed to update account settings')
                }),
                429: z.object({
                    success: z.literal(false),
                    error: z.literal('account_settings_rate_quota_exceeded')
                })
            }
        },
        preHandler: app.authenticate
    }, async (request, reply) => {
        const userId = request.userId;
        const { settings, expectedVersion } = request.body;

        try {
            await enforceAccountSettingsWriteRate(userId);
            // Get current user data for version check
            const currentUser = await db.account.findUnique({
                where: { id: userId },
                select: { settings: true, settingsVersion: true }
            });

            if (!currentUser) {
                return reply.code(500).send({
                    success: false,
                    error: 'Failed to update account settings'
                });
            }

            // Check current version
            if (currentUser.settingsVersion !== expectedVersion) {
                return reply.code(200).send({
                    success: false,
                    error: 'version-mismatch',
                    currentVersion: currentUser.settingsVersion,
                    currentSettings: currentUser.settings
                });
            }

            // Update settings with version check
            const { count } = await db.account.updateMany({
                where: {
                    id: userId,
                    settingsVersion: expectedVersion
                },
                data: {
                    settings: settings,
                    settingsVersion: expectedVersion + 1,
                    updatedAt: new Date()
                }
            });

            if (count === 0) {
                // Re-fetch to get current version
                const account = await db.account.findUnique({
                    where: { id: userId }
                });
                return reply.code(200).send({
                    success: false,
                    error: 'version-mismatch',
                    currentVersion: account?.settingsVersion || 0,
                    currentSettings: account?.settings || null
                });
            }

            // Generate update for connected clients
            const updSeq = await allocateUserSeq(userId);
            const settingsUpdate = {
                value: settings,
                version: expectedVersion + 1
            };

            // Send account update to user-scoped connections only
            const updatePayload = buildUpdateAccountUpdate(userId, { settings: settingsUpdate }, updSeq, randomKeyNaked(12));
            eventRouter.emitUpdate({
                userId,
                payload: updatePayload,
                recipientFilter: { type: 'user-scoped-only' }
            });

            return reply.send({
                success: true,
                version: expectedVersion + 1
            });
        } catch (error) {
            if (isAccountResourceLimitError(error) && error.code === 'account_settings_rate_quota_exceeded') {
                return reply.code(429).send({ success: false, error: 'account_settings_rate_quota_exceeded' });
            }
            log({ module: 'api', level: 'error', error }, 'Failed to update account settings');
            return reply.code(500).send({
                success: false,
                error: 'Failed to update account settings'
            });
        }
    });

    app.post('/v1/usage/query', {
        schema: {
            body: z.object({
                sessionId: z.string().nullish(),
                startTime: z.number().int().positive().nullish(),
                endTime: z.number().int().positive().nullish(),
                groupBy: z.enum(['hour', 'day']).nullish(),
                tzOffsetMinutes: z.number().int().min(-840).max(840).nullish(),
            })
        },
        preHandler: app.authenticate
    }, async (request, reply) => {
        const userId = request.userId;
        const { sessionId, startTime, endTime, groupBy, tzOffsetMinutes } = request.body;
        const actualGroupBy = groupBy || 'day';

        try {
            // Build query conditions
            const where: {
                accountId: string;
                sessionId?: string | null;
                updatedAt?: {
                    gte?: Date;
                    lte?: Date;
                };
            } = {
                accountId: userId
            };

            if (sessionId) {
                // Verify session belongs to user
                const session = await db.session.findFirst({
                    where: {
                        id: sessionId,
                        accountId: userId
                    }
                });
                if (!session) {
                    return reply.code(404).send({ error: 'Session not found' });
                }
                where.sessionId = sessionId;
            }

            if (startTime || endTime) {
                where.updatedAt = {};
                if (startTime) {
                    where.updatedAt.gte = new Date(startTime * 1000);
                }
                if (endTime) {
                    where.updatedAt.lte = new Date(endTime * 1000);
                }
            }

            // Fetch usage reports
            const reports = await db.usageReport.findMany({
                where,
                orderBy: {
                    updatedAt: 'desc'
                }
            });
            const queryReports = reports.map((report) => ({
                key: report.key,
                sessionId: report.sessionId,
                updatedAt: report.updatedAt,
                data: report.data as PrismaJson.UsageReportData,
            }));
            const result = aggregateUsageReports(queryReports, actualGroupBy, tzOffsetMinutes ?? 0);

            return reply.send({
                usage: result,
                reports: serializeUsageReports(queryReports),
                groupBy: actualGroupBy,
                totalReports: reports.length
            });
        } catch (error) {
            log({ module: 'api', level: 'error', error }, 'Failed to query usage reports');
            return reply.code(500).send({ error: 'Failed to query usage reports' });
        }
    });
}
