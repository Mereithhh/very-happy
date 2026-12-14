import type { ProfileMetaView } from '@slopus/happy-wire';
import type { ProfilePatch } from '@/sync/apiAccount';

type Names = { firstName?: string | null; lastName?: string | null; username?: string | null };

export function makeIdentity(profile: Names, meta: ProfileMetaView | null, deviceZone: string) {
    return {
        firstName: profile.firstName ?? '',
        lastName: profile.lastName ?? '',
        username: profile.username ?? '',
        title: meta?.title ?? '',
        bio: meta?.bio ?? '',
        statusKind: meta?.statusKind ?? 'online',
        statusText: meta?.statusText ?? '',
        timezone: meta?.timezone ?? deviceZone,
        avatarColor: meta?.avatarColor ?? 'teal',
        avatarUrl: meta?.avatarUrl ?? null,
    };
}
export type Identity = ReturnType<typeof makeIdentity>;

// Never post a full snapshot. Metadata may arrive while a user is typing.
export function identityPatch(base: Identity, draft: Partial<Identity>): ProfilePatch {
    const out: ProfilePatch = {};
    const meta: ProfileMetaView = {};
    for (const field of ['firstName', 'lastName', 'username'] as const) {
        const next = draft[field]?.trim();
        if (next !== undefined && next !== base[field]) out[field] = next || null;
    }
    for (const field of ['title', 'bio', 'statusText', 'timezone'] as const) {
        const next = draft[field]?.trim();
        if (next !== undefined && next !== base[field]) meta[field] = next || null;
    }
    if (draft.statusKind && draft.statusKind !== base.statusKind) meta.statusKind = draft.statusKind;
    if (draft.avatarColor && draft.avatarColor !== base.avatarColor) meta.avatarColor = draft.avatarColor;
    // A data URL is a local preview. Only the upload endpoint can persist a new picture.
    if (draft.avatarUrl === null && base.avatarUrl) meta.avatarUrl = null;
    if (Object.keys(meta).length) out.profileMeta = meta;
    return out;
}
export function localTime(zone: string, now: Date) {
    if (!zone) return '';
    try {
        return new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit' }).format(now);
    } catch {
        return '';
    }
}
