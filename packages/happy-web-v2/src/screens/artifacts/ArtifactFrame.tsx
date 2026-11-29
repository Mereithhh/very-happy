/**
 * B-994 (spec §6): the sandboxed frame every artifact renders in. Loads
 * `public/artifact-frame.html` (its own CSP, opaque origin, no network) and
 * posts the document once the frame says it is ready. Only `vh-artifact-ready`
 * and `vh-artifact-resize` are read from the frame; everything else is ignored.
 */
import { useEffect, useRef } from 'react';
import { ARTIFACT_FRAME_SANDBOX, ARTIFACT_FRAME_URL, readArtifactFrameMessage } from './artifactRender';

export function ArtifactFrame({ html, title, className = 'art-frame' }: { html: string; title: string; className?: string }) {
    const ref = useRef<HTMLIFrameElement>(null);
    useEffect(() => {
        const onMessage = (event: MessageEvent) => {
            const frame = ref.current?.contentWindow;
            const message = readArtifactFrameMessage(event, frame);
            // The frame's origin is opaque ("null"): '*' is the only target that reaches it.
            if (message?.type === 'vh-artifact-ready') frame!.postMessage({ type: 'vh-artifact-render', html }, '*');
        };
        window.addEventListener('message', onMessage);
        return () => window.removeEventListener('message', onMessage);
    }, [html]);
    return (
        <iframe
            key={html}
            ref={ref}
            className={className}
            title={title}
            src={ARTIFACT_FRAME_URL}
            sandbox={ARTIFACT_FRAME_SANDBOX}
            referrerPolicy="no-referrer"
        />
    );
}
