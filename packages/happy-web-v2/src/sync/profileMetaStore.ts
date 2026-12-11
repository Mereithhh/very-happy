import { create } from 'zustand';
import type { ProfileMetaView } from '@slopus/happy-wire';
import { TokenStorage } from '@/auth/tokenStorage';
import { fetchAccountProfile, updateProfile, uploadAccountAvatar } from './apiAccount';

interface ProfileMetaState {
    meta: ProfileMetaView | null;
    email: string | null;
    loaded: boolean;
    loading: boolean;
    load: () => Promise<void>;
    patchMeta: (patch: ProfileMetaView) => Promise<void>;
    uploadAvatar: (dataBase64: string) => Promise<string>;
}

/**
 * B-1039: Reactive store for the signed-in user's rich profile metadata
 * (title, bio, statusKind, statusText, timezone, avatarColor, avatarUrl).
 * Powers SidebarMeBar, /profile, and in-room self profile cards.
 */
export const useProfileMetaStore = create<ProfileMetaState>((set, get) => ({
    meta: null,
    email: null,
    loaded: false,
    loading: false,

    load: async () => {
        if (get().loading) return;
        set({ loading: true });
        try {
            const full = await fetchAccountProfile();
            if (full) {
                set({ meta: full.profileMeta ?? null, email: full.email ?? null, loaded: true });
            } else {
                set({ loaded: true });
            }
        } catch {
            set({ loaded: true });
        } finally {
            set({ loading: false });
        }
    },

    patchMeta: async (patch: ProfileMetaView) => {
        const creds = await TokenStorage.getCredentials();
        if (!creds) return;
        const prev = get().meta ?? {};
        const optimistic = { ...prev, ...patch };
        set({ meta: optimistic });
        try {
            const res = await updateProfile(creds, { profileMeta: patch });
            set({ meta: res.profileMeta ?? optimistic });
        } catch (err) {
            set({ meta: prev });
            throw err;
        }
    },

    uploadAvatar: async (dataBase64: string) => {
        const res = await uploadAccountAvatar(dataBase64);
        set({ meta: res.profileMeta ?? { ...(get().meta ?? {}), avatarUrl: res.url } });
        return res.url;
    },
}));
