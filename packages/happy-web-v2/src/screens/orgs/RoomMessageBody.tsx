import { Fragment, useMemo } from 'react';
import type { OrgRoomMentionTarget } from '@slopus/happy-wire';
import { Markdown } from '@/screens/session/Markdown';

interface RoomMessageBodyProps {
    body: string;
    mentionTargets?: readonly OrgRoomMentionTarget[];
    myAccountId: string | null;
}

function escapeRegExp(str: string): string {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasComplexMarkdown(text: string): boolean {
    return /```|`[^`\n]+`|^#{1,6}\s|^[-*+]\s|^\d+\.\s|^>\s|\[.+?\]\(.+?\)|\*\*[^*]+\*\*|\|.+\|/m.test(text);
}

/**
 * Renders room message content with Feishu-style highlighted @mention pills
 * (@me / @all in warm emphasis, @agent in accent tint, @colleague in soft tint).
 * Falls back to full Markdown rendering for messages containing code blocks, tables, lists, or links.
 */
export function RoomMessageBody({ body, mentionTargets = [], myAccountId }: RoomMessageBodyProps) {
    const complex = useMemo(() => hasComplexMarkdown(body), [body]);

    const segments = useMemo(() => {
        if (complex) return null;
        // Build match tokens from structured mentionTargets first (longest first to handle spaces in display names)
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
        // Fallback generic @all / @所有人 / @handle detection for older messages without mentionTargets
        patterns.sort((a, b) => b.length - a.length);
        patterns.push('@(?:所有人|all)(?=$|[\\s.,!?;:，。！？、：；)）\\]】])');
        patterns.push('@[a-zA-Z0-9][a-zA-Z0-9_-]{1,31}');

        const re = new RegExp(`(${patterns.join('|')})`, 'gi');
        const out: Array<{ text: string; kind?: 'me' | 'all' | 'agent' | 'human' }> = [];
        let lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = re.exec(body)) !== null) {
            // Avoid matching emails like alice@acme.com
            const prevChar = m.index > 0 ? body[m.index - 1] : '';
            if (prevChar && /[a-zA-Z0-9._-]/.test(prevChar)) continue;
            if (m.index > lastIndex) {
                out.push({ text: body.slice(lastIndex, m.index) });
            }
            const raw = m[0];
            const mapped = tokenMap.get(raw.toLowerCase());
            const inferredKind: 'me' | 'all' | 'agent' | 'human' = mapped
                ? mapped.kind
                : (/^@(?:all|所有人)$/i.test(raw) ? 'all' : 'agent');
            out.push({ text: raw, kind: inferredKind });
            lastIndex = m.index + raw.length;
        }
        if (lastIndex < body.length) {
            out.push({ text: body.slice(lastIndex) });
        }
        return out;
    }, [body, complex, mentionTargets, myAccountId]);

    if (complex || !segments) {
        return <Markdown text={body} hideOptions />;
    }

    return (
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
    );
}
