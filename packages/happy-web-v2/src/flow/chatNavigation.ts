import { requestChatDetach, requestChatFollow } from '@/screens/session/chatFollowRequest';

// Use the rendered transcript. No synthetic keystrokes, approval clicks or writes.
export const chatRoot = () =>
    document.querySelector<HTMLElement>('.app-detail-primary .sd:not(.sd--embedded) .sd-main');
export const composer = () => chatRoot()?.querySelector<HTMLTextAreaElement>('textarea.ci-textarea');
export function rows(root = chatRoot()) {
    return Array.from(root?.querySelectorAll<HTMLElement>('.cl-inner [data-message-id], .cl-inner .tg') ?? []).filter(
        (row) => row.getClientRects().length && !row.parentElement?.closest('[data-message-id], .tg'),
    );
}
export type Bookmark = { id?: string; offset: number; bottom: boolean; caret?: [number, number] };
export function savePosition(root = chatRoot()): Bookmark | undefined {
    const list = root?.querySelector('.cl-scroll');
    if (!list) return;
    const top = list.getBoundingClientRect().top;
    const row = rows(root).find((r) => r.dataset.messageId && r.getBoundingClientRect().bottom > top);
    const input = root?.querySelector<HTMLTextAreaElement>('textarea.ci-textarea');
    return {
        id: row?.dataset.messageId,
        offset: (row?.getBoundingClientRect().top ?? top) - top,
        bottom: list.scrollHeight - list.scrollTop - list.clientHeight < 8,
        caret: input ? [input.selectionStart, input.selectionEnd] : undefined,
    };
}
export function restorePosition(sessionId: string, bookmark: Bookmark) {
    const root = document.querySelector('.app-detail-primary') ?? document.body;
    const tryRestore = () => {
        const list = chatRoot()?.querySelector('.cl-scroll');
        const target = rows().find((r) => r.dataset.messageId === bookmark.id);
        if (!list || (!bookmark.bottom && bookmark.id && !target)) return false;
        if (bookmark.bottom) list.scrollTop = list.scrollHeight;
        else if (target) {
            requestChatDetach(sessionId);
            list.scrollTop += target.getBoundingClientRect().top - list.getBoundingClientRect().top - bookmark.offset;
        }
        if (bookmark.caret) composer()?.setSelectionRange(...bookmark.caret);
        return true;
    };
    const observer = new MutationObserver(() => {
        if (tryRestore()) stop();
    });
    const stop = () => {
        cancelAnimationFrame(frame);
        observer.disconnect();
        root.removeEventListener('pointerdown', stop);
        root.removeEventListener('wheel', stop);
        window.removeEventListener('keydown', stop, true);
    };
    const frame = requestAnimationFrame(() => {
        if (!tryRestore()) observer.observe(root, { childList: true, subtree: true });
    });
    root.addEventListener('pointerdown', stop);
    root.addEventListener('wheel', stop);
    window.addEventListener('keydown', stop, true);
    const timer = setTimeout(stop, 3000);
    return () => {
        cancelAnimationFrame(frame);
        clearTimeout(timer);
        stop();
    };
}
export function selectRow(sessionId: string, index: number, term = '', relative = true) {
    const visible = rows();
    const selected = visible.find((r) => r.hasAttribute('data-flow-selected'));
    const matches = term ? visible.filter((r) => r.innerText.toLowerCase().includes(term.toLowerCase())) : visible;
    const old = matches.findIndex((r) => r === selected);
    if (!matches.length) return null;
    const i = relative
        ? term
            ? old < 0
                ? 0
                : (old + index + matches.length) % matches.length
            : Math.max(0, Math.min(matches.length - 1, (old < 0 ? matches.length - 1 : old) + index))
        : Math.min(index, matches.length - 1);
    selected?.removeAttribute('data-flow-selected');
    const row = matches[i];
    row.dataset.flowSelected = 'true';
    const viewport = row.closest('.cl-scroll')?.getBoundingClientRect();
    // A keyboard jump is intentional. Otherwise ChatList can treat the
    // scroll as a layout shift and pull the user back to the live end.
    if (!relative && index === Infinity) requestChatFollow(sessionId);
    else {
        if (viewport && row.getBoundingClientRect().top < viewport.top) requestChatDetach(sessionId);
        row.scrollIntoView({ block: 'nearest' });
    }
    return { row, index: i, total: matches.length };
}
export function selectedRow() {
    return rows().find((r) => r.hasAttribute('data-flow-selected')) ?? rows().at(-1);
}
