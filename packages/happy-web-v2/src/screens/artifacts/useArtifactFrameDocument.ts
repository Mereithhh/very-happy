/**
 * B-994: decrypted content → frame document, for the owner viewer and the
 * public page alike. Markdown loads its static renderer on demand.
 */
import { useEffect, useState } from 'react';
import { useTheme } from '@/ui';
import { artifactFrameHtml, type ArtifactContent } from './artifactRender';

let markdownRenderer: Promise<(md: string) => string> | null = null;
function loadMarkdownRenderer(): Promise<(md: string) => string> {
    markdownRenderer ??= import('./artifactMarkdown').then((m) => m.renderArtifactMarkdown);
    return markdownRenderer;
}

export function useArtifactFrameDocument(content: ArtifactContent | null, title: string): string | null {
    const { resolved } = useTheme();
    const [html, setHtml] = useState<string | null>(null);
    useEffect(() => {
        let alive = true;
        if (!content) { setHtml(null); return; }
        if (content.kind !== 'markdown') {
            setHtml(artifactFrameHtml(content, title, resolved, () => ''));
            return;
        }
        void loadMarkdownRenderer().then((render) => {
            if (alive) setHtml(artifactFrameHtml(content, title, resolved, render));
        });
        return () => { alive = false; };
    }, [content, title, resolved]);
    return html;
}
