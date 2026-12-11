import { Fragment, useEffect, useMemo, useState } from 'react';
import { Download, ImageOff, X } from 'lucide-react';
import type { OrgRoomMentionTarget } from '@slopus/happy-wire';
import { useTranslation } from '@/i18n/useTranslation';
import { apiOrgs } from '@/sync/apiOrgs';
import { Markdown } from '@/screens/session/Markdown';

interface RoomMessageBodyProps {
    body: string;
    mentionTargets?: readonly OrgRoomMentionTarget[];
    myAccountId: string | null;
}

const ROOM_IMAGE_RE = /!\[([^\]]*)\]\((\/v1\/orgs\/rooms\/[^/\s)]+\/images\/[a-zA-Z0-9._-]+)\)/g;

function escapeRegExp(str: string): string {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasComplexMarkdown(text: string): boolean {
    return /```|`[^`\n]+`|^#{1,6}\s|^[-*+]\s|^\d+\.\s|^>\s|\[.+?\]\(.+?\)|\*\*[^*]+\*\*|\|.+\|/m.test(text);
}

function OrgRoomInlineImage({
    alt,
    url,
    onOpenLightbox,
}: {
    alt: string;
    url: string;
    onOpenLightbox: (src: string, alt: string) => void;
}) {
    const [blobUrl, setBlobUrl] = useState<string | null>(null);
    const [failed, setFailed] = useState(false);

    useEffect(() => {
        let active = true;
        setFailed(false);
        apiOrgs.fetchRoomImageBlobUrl(url)
            .then((resolved) => {
                if (active) setBlobUrl(resolved);
            })
            .catch(() => {
                if (active) setFailed(true);
            });
        return () => { active = false; };
    }, [url]);

    if (failed) {
        return (
            <span className="org-im-img-error" data-room-image-error>
                <ImageOff size={14} /> {alt || 'Image unavailable'}
            </span>
        );
    }

    if (!blobUrl) {
        return <span className="org-im-img-skeleton" aria-hidden />;
    }

    return (
        <button
            type="button"
            className="org-im-img-btn"
            data-room-image={url}
            onClick={() => onOpenLightbox(blobUrl, alt || 'image')}
        >
            <img src={blobUrl} alt={alt || 'Room attachment'} className="org-im-img-thumb" loading="lazy" />
        </button>
    );
}

/**
 * Renders room message content with:
 * - Feishu-style highlighted @mention pills (@me / @all in warm emphasis, @agent in accent tint)
 * - Authenticated inline room images with click-to-zoom Lightbox
 * - Full Markdown rendering for messages containing code blocks, tables, lists, or links.
 */
export function RoomMessageBody({ body, mentionTargets = [], myAccountId }: RoomMessageBodyProps) {
    const { lang } = useTranslation();
    const zh = lang.toLowerCase().startsWith('zh');
    const [lightbox, setLightbox] = useState<{ src: string; alt: string } | null>(null);

    // Close lightbox on Escape
    useEffect(() => {
        if (!lightbox) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setLightbox(null);
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [lightbox]);

    // Extract inline authenticated room images so they render as clickable thumbnails
    const { textPart, images } = useMemo(() => {
        const imgs: Array<{ alt: string; url: string }> = [];
        const stripped = body.replace(ROOM_IMAGE_RE, (_full, alt: string, url: string) => {
            imgs.push({ alt: alt || '', url });
            return '';
        }).trim();
        return { textPart: stripped, images: imgs };
    }, [body]);

    const complex = useMemo(() => (textPart ? hasComplexMarkdown(textPart) : false), [textPart]);

    const segments = useMemo(() => {
        if (!textPart || complex) return null;
        const tokenMap = new Map<string, { kind: 'me' | 'all' | 'agent' | 'human'; label: string }>();
        const patterns: string[] = [];

        for (const t of mentionTargets) {
            const kind: 'me' | 'all' | 'agent' | 'human' =
                t.kind === 'all'
                    ? 'all'
                    : t.kind === 'agent'
                        ? 'agent'
                        : (myAccountId && t.id === myAccountId ? 'me' : 'human');
            const candidates = new Set<string>();
            if (t.kind === 'all') {
                candidates.add('@所有人');
                candidates.add('@all');
            } else {
                if (t.handle) candidates.add(`@${t.handle}`);
                if (t.displayName) candidates.add(`@${t.displayName}`);
            }
            for (const c of candidates) {
                tokenMap.set(c.toLowerCase(), { kind, label: c });
                patterns.push(escapeRegExp(c));
            }
        }
        patterns.sort((a, b) => b.length - a.length);
        patterns.push('@(?:所有人|all)(?=$|[\\s.,!?;:，。！？、：；)）\\]】])');
        patterns.push('@[a-zA-Z0-9][a-zA-Z0-9_-]{1,31}');

        const re = new RegExp(`(${patterns.join('|')})`, 'gi');
        const out: Array<{ text: string; kind?: 'me' | 'all' | 'agent' | 'human' }> = [];
        let lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = re.exec(textPart)) !== null) {
            const prevChar = m.index > 0 ? textPart[m.index - 1] : '';
            if (prevChar && /[a-zA-Z0-9._-]/.test(prevChar)) continue;
            if (m.index > lastIndex) {
                out.push({ text: textPart.slice(lastIndex, m.index) });
            }
            const raw = m[0];
            const mapped = tokenMap.get(raw.toLowerCase());
            const inferredKind: 'me' | 'all' | 'agent' | 'human' = mapped
                ? mapped.kind
                : (/^@(?:all|所有人)$/i.test(raw) ? 'all' : 'agent');
            out.push({ text: raw, kind: inferredKind });
            lastIndex = m.index + raw.length;
        }
        if (lastIndex < textPart.length) {
            out.push({ text: textPart.slice(lastIndex) });
        }
        return out;
    }, [textPart, complex, mentionTargets, myAccountId]);

    return (
        <>
            {textPart && (
                complex || !segments ? (
                    <Markdown text={textPart} hideOptions />
                ) : (
                    <div className="org-msg-rich-text">
                        {segments.map((seg, i) => {
                            if (!seg.kind) {
                                return <Fragment key={i}>{seg.text}</Fragment>;
                            }
                            return (
                                <span
                                    key={i}
                                    className={`org-mention-pill org-mention-pill--${seg.kind}`}
                                    data-mention-pill={seg.kind}
                                >
                                    {seg.text}
                                </span>
                            );
                        })}
                    </div>
                )
            )}

            {images.length > 0 && (
                <div className="org-im-img-grid" data-room-image-grid>
                    {images.map((img, i) => (
                        <OrgRoomInlineImage
                            key={`${img.url}-${i}`}
                            alt={img.alt}
                            url={img.url}
                            onOpenLightbox={(src, alt) => setLightbox({ src, alt })}
                        />
                    ))}
                </div>
            )}

            {lightbox && (
                <div
                    className="org-lightbox-backdrop"
                    role="dialog"
                    aria-modal="true"
                    data-room-lightbox
                    onClick={() => setLightbox(null)}
                >
                    <div className="org-lightbox-toolbar" onClick={(e) => e.stopPropagation()}>
                        <a
                            href={lightbox.src}
                            download={lightbox.alt || 'image.png'}
                            className="org-lightbox-action"
                            aria-label={zh ? '下载图片' : 'Download'}
                        >
                            <Download size={16} />
                        </a>
                        <button
                            type="button"
                            className="org-lightbox-action"
                            data-lightbox-close
                            aria-label={zh ? '关闭预览' : 'Close'}
                            onClick={() => setLightbox(null)}
                        >
                            <X size={18} />
                        </button>
                    </div>
                    <img
                        src={lightbox.src}
                        alt={lightbox.alt}
                        className="org-lightbox-img"
                        onClick={(e) => e.stopPropagation()}
                    />
                </div>
            )}
        </>
    );
}
