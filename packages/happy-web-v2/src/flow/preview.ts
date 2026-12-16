import type { Message } from '@/sync/typesMessage';
import { transcriptChronological } from '@/screens/session/transcriptMessages';

export function previewMessages(messages: readonly Message[]) {
    return transcriptChronological(messages)
        .filter((m) => m.kind === 'user-text' || (m.kind === 'agent-text' && !m.isThinking))
        .slice(-30);
}

// This handler belongs only to the focused, read-only preview, never the workspace.
export function previewScroll(el: HTMLElement, e: KeyboardEvent, firstG: number) {
    const half = e.ctrlKey && !e.shiftKey && !e.metaKey && !e.altKey;
    const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
    const key = e.key;
    const page = Math.max(1, el.clientHeight - 48);
    let top: number;
    if (half && (key === 'd' || key === 'u')) {
        top = el.scrollTop + (key === 'd' ? 1 : -1) * el.clientHeight / 2;
    } else if (plain && (key === ' ' || key === 'PageDown' || key === 'PageUp')) {
        top = el.scrollTop + (key === 'PageUp' || (key === ' ' && e.shiftKey) ? -page : page);
    } else if (plain && key === 'G') {
        top = el.scrollHeight;
    } else if (plain && key === 'g') {
        e.preventDefault();
        if (e.repeat) return firstG;
        if (e.timeStamp - firstG > 650) return e.timeStamp;
        top = 0;
    } else return -Infinity;
    e.preventDefault();
    el.scrollTop = top;
    return -Infinity;
}
