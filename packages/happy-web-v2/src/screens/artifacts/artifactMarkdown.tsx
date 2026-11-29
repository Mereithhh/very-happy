/**
 * B-994: Markdown artifacts are rendered by the host with the chat engine
 * (react-markdown + GFM, raw HTML escaped, same URL policy) into static
 * HTML, which then goes into the sandbox frame like any other page. Loaded
 * on demand so the static renderer stays out of the main chunk.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { safeUrlTransform } from '../session/markdownPlugins';

const PLUGINS = [remarkGfm];

export function renderArtifactMarkdown(markdown: string): string {
    return renderToStaticMarkup(<ReactMarkdown remarkPlugins={PLUGINS} urlTransform={safeUrlTransform}>{markdown}</ReactMarkdown>);
}
