import { createStore } from 'zustand';
import type { OrgRoomMentionTarget, OrgRoomMessageView } from '@slopus/happy-wire';

export function newComposer() {
    return createStore(() => ({
        draft: '',
        sending: false,
        pickedMentions: [] as OrgRoomMentionTarget[],
        replyToMsg: null as OrgRoomMessageView | null,
        pendingImages: [] as { file: File; filename: string; url: string }[],
        uploads: 0,
    }));
}

export type Composer = ReturnType<typeof newComposer>;
export type RoomDrafts = Map<string, Composer>;

// Owned by a single organization page. A late acknowledgement for one thread
// must never clear a different reply or a draft typed while sending.
export function roomComposer(drafts: RoomDrafts, roomId: string, threadId?: string) {
    const key = JSON.stringify([roomId, threadId]);
    let composer = drafts.get(key);
    if (!composer) {
        composer = newComposer();
        drafts.set(key, composer);
    }
    return composer;
}

export function acknowledge(composer: Composer, sent: ReturnType<Composer['getState']>) {
    composer.setState(current => ({
        ...(current.draft === sent.draft ? { draft: '', pickedMentions: [] } : {}),
        ...(current.replyToMsg === sent.replyToMsg ? { replyToMsg: null } : {}),
        pendingImages: current.pendingImages.filter(image => !sent.pendingImages.includes(image)),
    }));
}

// Human picks insert a display name. Bot picks insert the unique handle.
export function hasPickedMention(body: string, target: OrgRoomMentionTarget) {
    const label = target.kind === 'all' ? '(?:all|所有人)'
        : (target.kind === 'human' ? target.displayName : target.handle ?? target.displayName)
            .replace(/[.*+?^$()|[\]\\]/g, '\\$&');
    return new RegExp('(?:^|[\\s(（[【{"\\x27，。！？、：；])@' + label + '(?![\\w.-])', 'i').test(body);
}
