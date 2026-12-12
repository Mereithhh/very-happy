import { create } from 'zustand';

const STORAGE_KEY = 'vh.orgRoomPrefs.v1';

interface PersistedRoomPrefs {
    pinned: string[];
    muted: string[];
}

function loadPrefs(): PersistedRoomPrefs {
    try {
        const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null;
        if (!raw) return { pinned: [], muted: [] };
        const parsed = JSON.parse(raw) as Partial<PersistedRoomPrefs>;
        return {
            pinned: Array.isArray(parsed.pinned) ? parsed.pinned.filter((x): x is string => typeof x === 'string') : [],
            muted: Array.isArray(parsed.muted) ? parsed.muted.filter((x): x is string => typeof x === 'string') : [],
        };
    } catch {
        return { pinned: [], muted: [] };
    }
}

function savePrefs(prefs: PersistedRoomPrefs): void {
    try {
        if (typeof localStorage !== 'undefined') {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
        }
    } catch { /* ignore storage quota errors */ }
}

interface RoomPrefsState {
    pinnedRoomIds: string[];
    mutedRoomIds: string[];
    togglePin: (roomId: string) => void;
    toggleMute: (roomId: string) => void;
}

const initial = loadPrefs();

/**
 * B-1038: Feishu-style per-room Pin (置顶群聊) and Mute (消息免打扰) preferences.
 * Persisted in localStorage so pinned rooms stay at the top of the sidebar across reloads.
 */
export const useRoomPrefsStore = create<RoomPrefsState>((set, get) => ({
    pinnedRoomIds: initial.pinned,
    mutedRoomIds: initial.muted,

    togglePin: (roomId: string) => {
        const cur = get().pinnedRoomIds;
        const next = cur.includes(roomId) ? cur.filter((id) => id !== roomId) : [roomId, ...cur];
        savePrefs({ pinned: next, muted: get().mutedRoomIds });
        set({ pinnedRoomIds: next });
    },

    toggleMute: (roomId: string) => {
        const cur = get().mutedRoomIds;
        const next = cur.includes(roomId) ? cur.filter((id) => id !== roomId) : [...cur, roomId];
        savePrefs({ pinned: get().pinnedRoomIds, muted: next });
        set({ mutedRoomIds: next });
    },
}));

// The workspace and dedicated room window share device preferences.
if (typeof window !== 'undefined') {
    window.addEventListener('storage', (event) => {
        if (event.key !== STORAGE_KEY && event.key !== null) return;
        const prefs = loadPrefs();
        useRoomPrefsStore.setState({ pinnedRoomIds: prefs.pinned, mutedRoomIds: prefs.muted });
    });
}
