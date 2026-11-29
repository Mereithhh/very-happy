/**
 * B-994 `/a/:linkId#secret` — the anonymous page a public artifact link opens
 * (spec 2026-11-artifacts-v2 §5, §6). No account, no sync: the fragment
 * secret goes in `x-share-secret`, the server decrypts and serves plaintext,
 * and the page renders it in the same sandbox frame as the owner viewer. A
 * fixed host bar above the frame says this is user content (anti-phishing);
 * `/status` is polled every 10 s so a revoke or expiry clears the page.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ShieldAlert } from 'lucide-react';
import { AGENT_ARTIFACT_SHARE_SECRET_HEADER, AgentArtifactPublicStatusSchema, AgentArtifactPublicViewSchema, type AgentArtifactPublicView } from '@slopus/happy-wire';
import { Button, EmptyState, QuickThemeToggle, VeryHappyMark } from '@/ui';
import { BRAND } from '@/app/brand';
import { getServerUrl } from '@/sync/serverConfig';
import { ArtifactFrame } from '@/screens/artifacts/ArtifactFrame';
import { useArtifactCopy } from '@/screens/artifacts/artifactCopy';
import { artifactKindLabel, contentOfPublicView } from '@/screens/artifacts/artifactRender';
import { useArtifactFrameDocument } from '@/screens/artifacts/useArtifactFrameDocument';
import {
    ARTIFACT_PUBLIC_POLL_MS,
    artifactPhaseForStatus,
    artifactPollFailureClears,
    artifactPollPhase,
    artifactSecretFromHash,
    artifactShouldPoll,
    artifactShouldReload,
    type ArtifactPublicPhase,
} from './artifactPublic';
import './artifactPublic.css';

class LinkHttpError extends Error {
    constructor(readonly status: number) { super(`http_${status}`); }
}

async function fetchPublic<T>(path: string, secret: string, parse: (v: unknown) => T): Promise<T> {
    // Anonymous by design: never send this browser's Very Happy credentials.
    const response = await fetch(`${getServerUrl().replace(/\/$/, '')}${path}`, {
        headers: { [AGENT_ARTIFACT_SHARE_SECRET_HEADER]: secret },
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        credentials: 'omit',
    });
    if (!response.ok) throw new LinkHttpError(response.status);
    return parse(await response.json());
}

/** noindex / no-referrer even when the document did not come with the server's headers. */
function ensureArtifactLinkMeta(doc: Document): void {
    for (const [name, content] of [['robots', 'noindex, nofollow'], ['referrer', 'no-referrer']] as const) {
        let meta = doc.head.querySelector<HTMLMetaElement>(`meta[name="${name}"]`);
        if (!meta) { meta = doc.createElement('meta'); meta.name = name; doc.head.prepend(meta); }
        meta.content = content;
    }
}

export function ArtifactPublicScreen() {
    const c = useArtifactCopy();
    const { linkId = '' } = useParams();
    const secret = useMemo(() => artifactSecretFromHash(window.location.hash), []);
    const [phase, setPhase] = useState<ArtifactPublicPhase>(secret ? 'loading' : 'invalid');
    const [view, setView] = useState<AgentArtifactPublicView | null>(null);
    const [attempt, setAttempt] = useState(0);
    const shownVersion = useRef(0);
    const base = `/v2/public/artifact-links/${encodeURIComponent(linkId)}`;

    useEffect(() => ensureArtifactLinkMeta(document), []);

    // Any 404/410 after load wipes the page: a revoked link must not leave content behind.
    const fail = useCallback((error: unknown, afterLoad = false) => {
        shownVersion.current = 0;
        setView(null);
        const phaseOf = afterLoad ? artifactPollPhase : artifactPhaseForStatus;
        setPhase(error instanceof LinkHttpError ? phaseOf(error.status) : 'error');
    }, []);

    const load = useCallback(async () => {
        if (!secret) return;
        const loaded = await fetchPublic(base, secret, (v) => AgentArtifactPublicViewSchema.parse(v));
        shownVersion.current = loaded.version;
        setView(loaded);
        setPhase('ready');
    }, [base, secret]);

    useEffect(() => {
        if (!secret) return;
        let cancelled = false;
        setPhase('loading');
        load().catch((error) => { if (!cancelled) fail(error); });
        return () => { cancelled = true; };
    }, [secret, load, fail, attempt]);

    useEffect(() => {
        if (phase !== 'ready' || !secret) return;
        let busy = false;
        const tick = () => {
            if (!artifactShouldPoll(document.hidden, busy)) return;
            busy = true;
            fetchPublic(`${base}/status`, secret, (v) => AgentArtifactPublicStatusSchema.parse(v))
                // A pinned link answers its own version, so only an always-latest link ever reloads.
                .then((status) => (artifactShouldReload(shownVersion.current, status.version, false) ? load() : undefined))
                .catch((error) => { if (artifactPollFailureClears(error instanceof LinkHttpError ? error.status : null)) fail(error, true); })
                .finally(() => { busy = false; });
        };
        const timer = window.setInterval(tick, ARTIFACT_PUBLIC_POLL_MS);
        const onVisible = () => { if (!document.hidden) tick(); };
        document.addEventListener('visibilitychange', onVisible);
        return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); };
    }, [phase, secret, base, load, fail]);

    const content = useMemo(() => (view ? contentOfPublicView(view) : null), [view]);
    const title = view?.title ?? '';
    const frameHtml = useArtifactFrameDocument(phase === 'ready' ? content : null, title);
    useEffect(() => { document.title = `${phase === 'ready' && title ? title : c.title} — ${BRAND.name}`; }, [phase, title, c]);

    const stateCopy: Record<Exclude<ArtifactPublicPhase, 'ready' | 'loading'>, string> = {
        invalid: c.publicNotFound,
        gone: c.publicGone,
        rateLimited: c.publicRateLimited,
        error: c.loadFailed,
    };

    return (
        <div className="apub">
            <div className="apub-banner" role="note">
                <ShieldAlert size={16} aria-hidden />
                <span>{c.publicBanner}</span>
            </div>
            <header className="apub-head">
                <Link className="apub-brand" to="/welcome" aria-label={BRAND.name}><VeryHappyMark size={22} /></Link>
                <div className="apub-meta">
                    {phase === 'ready' && view && <>
                        <h1 className="apub-title" title={title}>{title}</h1>
                        <p className="apub-sub">
                            {view.sharedBy && <span>{c.publicSharedBy(view.sharedBy)}</span>}
                            <span>{`v${view.version} · ${artifactKindLabel(view.kind)}`}</span>
                            <span className="apub-note">{c.publicPixelNote}</span>
                        </p>
                    </>}
                </div>
                <QuickThemeToggle />
            </header>
            {phase === 'ready' && (
                <main className="apub-body">
                    {content
                        ? (frameHtml && <ArtifactFrame html={frameHtml} title={title} className="apub-frame" />)
                        : <div className="apub-state" role="alert"><EmptyState compact title={c.publicUnknownKind} /></div>}
                </main>
            )}
            {phase === 'loading' && <main className="apub-state" role="status"><EmptyState compact title={c.loading} /></main>}
            {phase !== 'ready' && phase !== 'loading' && (
                <main className="apub-state" role="alert">
                    <EmptyState
                        title={stateCopy[phase]}
                        actions={phase === 'error' || phase === 'rateLimited' ? <Button variant="primary" size="md" onClick={() => setAttempt((n) => n + 1)}>{c.retry}</Button> : undefined}
                    />
                </main>
            )}
        </div>
    );
}
