/**
 * B-621 / B-1039 account profile API — display name, public handle, rich profileMeta, and auth-gated avatars.
 */
import * as z from 'zod';
import type { ProfileMetaView } from '@slopus/happy-wire';
import type { AuthCredentials } from '@/auth/tokenStorage';
import { TokenStorage } from '@/auth/tokenStorage';
import { assertNotAuthFailure } from '@/auth/authLatch';
import { getServerUrl } from './serverConfig';
import { getHappyClientId } from './apiSocket';

export type ProfilePatch = {
    firstName?: string | null;
    lastName?: string | null;
    username?: string | null;
    profileMeta?: ProfileMetaView | null;
};

export interface AccountProfileFull {
    id: string;
    firstName: string | null;
    lastName: string | null;
    username: string | null;
    email: string | null;
    profileMeta: ProfileMetaView | null;
}

export class ProfileApiError extends Error {
    constructor(readonly code: 'username_taken' | 'invalid_username' | 'too_many_requests' | 'avatar_too_large' | 'unsupported_image_type' | 'unknown', readonly status: number) {
        super(code);
    }
}

const ProfileMetaZ = z.object({
    title: z.string().nullable().optional(),
    bio: z.string().nullable().optional(),
    statusKind: z.enum(['online', 'focus', 'away', 'ooo']).optional(),
    statusText: z.string().nullable().optional(),
    timezone: z.string().nullable().optional(),
    avatarColor: z.enum(['teal', 'blue', 'violet', 'amber', 'rose', 'slate']).nullable().optional(),
    avatarUrl: z.string().nullable().optional(),
});

const ProfilePatchResponse = z.object({
    firstName: z.string().nullable(),
    lastName: z.string().nullable(),
    username: z.string().nullable(),
    profileMeta: ProfileMetaZ.nullable().optional(),
});

export async function fetchAccountProfile(credentials?: AuthCredentials | null): Promise<AccountProfileFull | null> {
    const creds = credentials ?? (await TokenStorage.getCredentials());
    if (!creds?.token) return null;
    const response = await fetch(`${getServerUrl()}/v1/account/profile`, {
        method: 'GET',
        headers: {
            'Authorization': `Bearer ${creds.token}`,
            'X-Happy-Client': getHappyClientId(),
        },
    });
    assertNotAuthFailure(response, 'apiAccount');
    if (!response.ok) return null;
    const json = (await response.json()) as Record<string, unknown>;
    const parsedMeta = ProfileMetaZ.safeParse(json.profileMeta);
    return {
        id: String(json.id ?? ''),
        firstName: typeof json.firstName === 'string' ? json.firstName : null,
        lastName: typeof json.lastName === 'string' ? json.lastName : null,
        username: typeof json.username === 'string' ? json.username : null,
        email: typeof json.email === 'string' ? json.email : null,
        profileMeta: parsedMeta.success ? parsedMeta.data : null,
    };
}

export async function updateProfile(credentials: AuthCredentials, patch: ProfilePatch): Promise<z.infer<typeof ProfilePatchResponse>> {
    const response = await fetch(`${getServerUrl()}/v1/account/profile`, {
        method: 'PATCH',
        headers: {
            'Authorization': `Bearer ${credentials.token}`,
            'Content-Type': 'application/json',
            'X-Happy-Client': getHappyClientId(),
        },
        body: JSON.stringify(patch),
    });
    assertNotAuthFailure(response, 'apiAccount');
    if (!response.ok) {
        let code: ProfileApiError['code'] = 'unknown';
        try {
            const body = await response.json() as { error?: string };
            if (body.error === 'username_taken' || body.error === 'invalid_username' || body.error === 'too_many_requests') code = body.error;
        } catch { /* body is not json */ }
        throw new ProfileApiError(code, response.status);
    }
    return ProfilePatchResponse.parse(await response.json());
}

export async function uploadAccountAvatar(dataBase64: string, credentials?: AuthCredentials | null): Promise<{ url: string; profileMeta: ProfileMetaView | null }> {
    const creds = credentials ?? (await TokenStorage.getCredentials());
    if (!creds?.token) throw new ProfileApiError('unknown', 401);
    const response = await fetch(`${getServerUrl()}/v1/account/avatar`, {
        method: 'POST',
        headers: {
            'Authorization': `Bearer ${creds.token}`,
            'Content-Type': 'application/json',
            'X-Happy-Client': getHappyClientId(),
        },
        body: JSON.stringify({ dataBase64 }),
    });
    assertNotAuthFailure(response, 'apiAccount');
    if (!response.ok) {
        let code: ProfileApiError['code'] = 'unknown';
        try {
            const body = await response.json() as { error?: string };
            if (body.error === 'avatar_too_large' || body.error === 'unsupported_image_type' || body.error === 'too_many_requests') code = body.error;
        } catch { /* ignore */ }
        throw new ProfileApiError(code, response.status);
    }
    const json = (await response.json()) as { url: string; profileMeta?: ProfileMetaView | null };
    return { url: json.url, profileMeta: json.profileMeta ?? null };
}

const MAX_AVATAR_CACHE = 60;
const avatarBlobCache = new Map<string, string>();

export async function fetchAvatarBlobUrl(relativeUrl: string): Promise<string> {
    const cached = avatarBlobCache.get(relativeUrl);
    if (cached) return cached;
    const creds = await TokenStorage.getCredentials();
    if (!creds?.token) throw new Error('not_authenticated');
    const fullUrl = relativeUrl.startsWith('http://') || relativeUrl.startsWith('https://')
        ? relativeUrl
        : `${getServerUrl()}${relativeUrl}`;
    const res = await fetch(fullUrl, {
        headers: {
            'Authorization': `Bearer ${creds.token}`,
            'X-Happy-Client': getHappyClientId(),
        },
    });
    if (!res.ok) throw new Error(`http_${res.status}`);
    const blob = await res.blob();
    const objUrl = URL.createObjectURL(blob);
    if (avatarBlobCache.size >= MAX_AVATAR_CACHE) {
        const oldest = avatarBlobCache.keys().next().value;
        if (oldest) {
            const oldUrl = avatarBlobCache.get(oldest);
            if (oldUrl) URL.revokeObjectURL(oldUrl);
            avatarBlobCache.delete(oldest);
        }
    }
    avatarBlobCache.set(relativeUrl, objUrl);
    return objUrl;
}
