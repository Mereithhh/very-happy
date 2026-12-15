import { registerParkedFiles } from '@/app/draftFlush';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { AttachmentPreview } from '@/sync/attachmentTypes';
import { generateThumbhash } from '@/utils/thumbhash';
import { computeImageDownscale, isAnimatedImage, redrawImage, shouldDownscaleImage } from './imageDownscale';

let attachmentSeq = 0;

/**
 * Extract File objects from a paste ClipboardEvent. (Inlined here rather
 * than importing @/utils/pasteImages, which ships only a .web variant that the
 * type-checker can't resolve; the logic is trivial.)
 */
export function getFilesFromClipboard(event: ClipboardEvent): File[] {
    const items = event.clipboardData?.items;
    if (!items) return [];
    const files: File[] = [];
    for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.kind === 'file') {
            const file = item.getAsFile();
            if (file) files.push(file);
        }
    }
    return files;
}

/** Extract File objects from a drag-and-drop DragEvent. */
export function getFilesFromDrop(event: DragEvent): File[] {
    const files = event.dataTransfer?.files;
    if (!files) return [];
    const result: File[] = [];
    for (let i = 0; i < files.length; i++) {
        result.push(files[i]);
    }
    return result;
}

export const MAX_ATTACHMENT_SOURCE_BYTES = 50 * 1024 * 1024;
export const SUPPORTED_IMAGE_MIME_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'] as const;

export function isSupportedAttachment(_file: Pick<File, 'type' | 'name'>): boolean {
    return true;
}

export function isPdfAttachment(file: Pick<File, 'type' | 'name'>): boolean {
    return file.type.toLowerCase() === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
}

export type AddAttachmentResult = {
    added: number;
    unsupported: File[];
    tooLarge: File[];
};

async function fileToPreview(
    file: File,
    ownUrl: (uri: string) => void,
    disownUrl: (uri: string) => void,
): Promise<AttachmentPreview | null> {
    let uri = URL.createObjectURL(file);
    ownUrl(uri);
    try {
        const isPreviewableImage = SUPPORTED_IMAGE_MIME_TYPES.includes(
            file.type.toLowerCase() as typeof SUPPORTED_IMAGE_MIME_TYPES[number],
        );
        if (!isPreviewableImage) {
            return {
                id: `att-${attachmentSeq++}-${Date.now()}`,
                uri,
                width: 0,
                height: 0,
                size: file.size,
                name: file.name || `attachment_${Date.now()}`,
                mimeType: file.type || 'application/octet-stream',
            };
        }
        const natural = await new Promise<{ width: number; height: number }>((resolve, reject) => {
            const img = new Image();
            const timeout = setTimeout(() => reject(new Error('timeout')), 5000);
            img.onload = () => {
                clearTimeout(timeout);
                resolve({ width: img.naturalWidth, height: img.naturalHeight });
            };
            img.onerror = () => {
                clearTimeout(timeout);
                reject(new Error('load error'));
            };
            img.src = uri;
        });
        let width = natural.width;
        let height = natural.height;
        let size = file.size;
        // B-568: cap the long edge at 2000px before upload (jpeg/png/webp only;
        // any failure keeps the original file).
        const target = shouldDownscaleImage(file.type) ? computeImageDownscale(width, height) : null;
        if (target && !isAnimatedImage(new Uint8Array(await file.arrayBuffer()), file.type)) {
            const smaller = await redrawImage(uri, file.type, file.size, target);
            if (smaller) {
                const nextUri = URL.createObjectURL(smaller);
                ownUrl(nextUri);
                URL.revokeObjectURL(uri);
                disownUrl(uri);
                uri = nextUri;
                width = target.width;
                height = target.height;
                size = smaller.size;
            }
        }
        const thumbhash = width > 0 && height > 0 ? await generateThumbhash(uri, width, height) : undefined;
        return {
            id: `att-${attachmentSeq++}-${Date.now()}`,
            uri,
            width,
            height,
            size,
            name: file.name || `paste_${Date.now()}.png`,
            mimeType: file.type || 'image/png',
            thumbhash,
        };
    } catch {
        URL.revokeObjectURL(uri);
        disownUrl(uri);
        return null;
    }
}

/**
 * Composer attachment state. Converts picked/pasted/dropped files
 * into AttachmentPreview items ready for sync.sendMessage({ attachments }).
 */
/**
 * B-918: unsent composer attachments parked per session while its composer is
 * unmounted (route switch — e.g. a pushed preview took you to another session).
 * The Blob URLs stay alive in the stash; the next composer of that session
 * adopts them. In-memory only: a reload loses them, like any Blob URL.
 */
const attachmentStash = new Map<string, AttachmentPreview[]>();
registerParkedFiles(() => attachmentStash.size > 0);

/** Park `items` for `key` (replaces an older park; that one's URLs are released). */
export function stashAttachments(key: string, items: AttachmentPreview[]): void {
    const old = attachmentStash.get(key);
    if (old) for (const a of old) if (!items.includes(a) && a.uri?.startsWith('blob:')) URL.revokeObjectURL(a.uri);
    if (items.length) attachmentStash.set(key, items); else attachmentStash.delete(key);
}

/** B-929: add `items` to what is parked for `key` (files handed back while no composer is mounted). */
export function parkAttachments(key: string, items: AttachmentPreview[]): void {
    if (items.length === 0) return;
    attachmentStash.set(key, [...(attachmentStash.get(key) ?? []), ...items]);
}

/** B-929: the keys something is parked under. */
export function stashedAttachmentKeys(): string[] {
    return [...attachmentStash.keys()];
}

/** Drop every parked set (and its Blob URLs) — logout / test isolation. */
export function clearAttachmentStash(): void {
    for (const key of [...attachmentStash.keys()]) stashAttachments(key, []);
}

/** Take (and remove) what was parked for `key`. */
export function takeStashedAttachments(key: string): AttachmentPreview[] {
    const items = attachmentStash.get(key) ?? [];
    attachmentStash.delete(key);
    return items;
}

/** `stashKey`: the session id — unsent attachments survive leaving and coming back (B-918). */
export function useAttachments(stashKey?: string) {
    const [attachments, setAttachments] = useState<AttachmentPreview[]>(() => (stashKey ? attachmentStash.get(stashKey) ?? [] : []));
    const [processing, setProcessing] = useState(false);
    const ownedUrlsRef = useRef(new Set<string>(attachments.map((a) => a.uri)));
    const processingCountRef = useRef(0);
    const mountedRef = useRef(true);
    const attachmentsRef = useRef(attachments);
    attachmentsRef.current = attachments;
    const stashKeyRef = useRef(stashKey);
    stashKeyRef.current = stashKey;

    useEffect(() => {
        // React StrictMode deliberately runs setup → cleanup → setup in dev.
        mountedRef.current = true;
        // Adopt the parked items (the initial state only peeked, so a
        // double-invoked initializer cannot drop them); StrictMode's fake
        // unmount parks them again and this re-run takes them back.
        if (stashKeyRef.current) {
            const parked = takeStashedAttachments(stashKeyRef.current);
            if (parked.length) {
                for (const a of parked) ownedUrlsRef.current.add(a.uri);
                setAttachments((current) => [...parked.filter((a) => !current.includes(a)), ...current]);
            }
        }
        return () => {
            mountedRef.current = false;
            const key = stashKeyRef.current;
            const keep = key ? attachmentsRef.current.filter((a) => ownedUrlsRef.current.has(a.uri)) : [];
            if (key) stashAttachments(key, keep);
            for (const uri of ownedUrlsRef.current) {
                if (!keep.some((a) => a.uri === uri)) URL.revokeObjectURL(uri);
            }
            ownedUrlsRef.current.clear();
        };
    }, []);

    const addFiles = useCallback(async (files: File[]): Promise<AddAttachmentResult> => {
        const unsupported = files.filter((file) => !isSupportedAttachment(file));
        const tooLarge = files.filter((file) => isSupportedAttachment(file) && file.size > MAX_ATTACHMENT_SOURCE_BYTES);
        const accepted = files.filter((file) => isSupportedAttachment(file) && file.size <= MAX_ATTACHMENT_SOURCE_BYTES);
        if (accepted.length === 0) return { added: 0, unsupported, tooLarge };
        processingCountRef.current++;
        setProcessing(true);
        try {
            const previews = await Promise.all(accepted.map((file) => fileToPreview(
                file,
                (uri) => ownedUrlsRef.current.add(uri),
                (uri) => ownedUrlsRef.current.delete(uri),
            )));
            const valid = previews.filter((p): p is AttachmentPreview => p !== null);
            if (!mountedRef.current) {
                for (const preview of valid) URL.revokeObjectURL(preview.uri);
                return { added: 0, unsupported, tooLarge };
            }
            if (valid.length) setAttachments((prev) => [...prev, ...valid]);
            return { added: valid.length, unsupported, tooLarge };
        } finally {
            processingCountRef.current--;
            if (processingCountRef.current === 0 && mountedRef.current) setProcessing(false);
        }
    }, []);

    const remove = useCallback((id: string) => {
        setAttachments((prev) => {
            const target = prev.find((a) => a.id === id);
            if (target?.uri?.startsWith('blob:')) {
                try {
                    URL.revokeObjectURL(target.uri);
                } catch {
                    /* ignore */
                }
                ownedUrlsRef.current.delete(target.uri);
            }
            return prev.filter((a) => a.id !== id);
        });
    }, []);

    const clear = useCallback(() => {
        setAttachments((prev) => {
            for (const a of prev) {
                if (a.uri?.startsWith('blob:')) {
                    try {
                        URL.revokeObjectURL(a.uri);
                    } catch {
                        /* ignore */
                    }
                    ownedUrlsRef.current.delete(a.uri);
                }
            }
            return [];
        });
    }, []);

    // Transfer ownership to the queued-message buffer without revoking Blob
    // URLs. The queue releases them after send/delete; clear() remains the
    // destructive composer-only operation.
    const take = useCallback(() => {
        const current = attachments;
        for (const attachment of current) ownedUrlsRef.current.delete(attachment.uri);
        setAttachments([]);
        return current;
    }, [attachments]);

    const restore = useCallback((items: AttachmentPreview[]) => {
        if (items.length === 0) return;
        if (!mountedRef.current) {
            for (const attachment of items) URL.revokeObjectURL(attachment.uri);
            return;
        }
        for (const attachment of items) ownedUrlsRef.current.add(attachment.uri);
        setAttachments((current) => [...items, ...current]);
    }, []);

    return { attachments, processing, addFiles, remove, clear, take, restore };
}
