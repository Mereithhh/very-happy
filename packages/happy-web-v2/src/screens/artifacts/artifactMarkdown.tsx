/**
 * B-994: Markdown artifacts are rendered by the host with the chat engine
 * (react-markdown + GFM, raw HTML escaped, same URL policy) into static
 * HTML, which then goes into the sandbox frame like any other page. Loaded
 * on demand so the static renderer stays out of the main chunk.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { safeUrlTransform } from '../session/markdownPlugins';

const PLUGINS = [remarkGfm];
const EXTERNAL_URL_RE = /^(https?:|mailto:)/i;

const COMPONENTS: Components = {
    a({ href, children }) {
        const trimmed = href?.trim() ?? '';
        // Artifact frames set `<base target="_blank">` against `/artifact-frame.html`:
        // only real external URLs and in-page anchors may render as navigating links;
        // blanked/local paths would open a broken Very Happy tab.
        if (EXTERNAL_URL_RE.test(trimmed)) {
            return <a href={trimmed} target="_blank" rel="noopener noreferrer">{children}</a>;
        }
        if (trimmed.startsWith('#')) {
            return <a href={trimmed} target="_self">{children}</a>;
        }
        return <span>{children}</span>;
    },
};

export function renderArtifactMarkdown(markdown: string): string {
    return renderToStaticMarkup(
        <ReactMarkdown remarkPlugins={PLUGINS} urlTransform={safeUrlTransform} components={COMPONENTS}>
            {markdown}
        </ReactMarkdown>,
    );
}
