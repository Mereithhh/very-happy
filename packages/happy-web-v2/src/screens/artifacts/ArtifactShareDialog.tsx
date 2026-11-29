/**
 * B-994 (spec §5): public read-only links for one artifact. Human-only on the
 * server (machine tokens get 403 owner_login_required). The secret is returned
 * once, at creation; the dialog shows the full URL right then and never again.
 */
import { useEffect, useMemo, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { AlertTriangle, X } from 'lucide-react';
import { AGENT_ARTIFACT_HUMAN_ONLY_ERROR, AGENT_ARTIFACT_SHARE_EXPIRY_DAYS, type AgentArtifactShareLinkView } from '@slopus/happy-wire';
import { fetchAgentArtifactShareLinks, isAgentArtifactLinkActive, revokeAgentArtifactLink, shareAgentArtifact, useAgentArtifactsStore } from '@/sync/agentArtifacts';
import { AgentArtifactApiError } from '@/sync/agentArtifactsApi';
import { Button, CopyButton, Segmented } from '@/ui';
import { DialogContent } from '@/ui/DialogContent';
import { useArtifactCopy, type ArtifactCopy } from './artifactCopy';

type Expiry = '1' | '7' | '30' | 'never';

export function shareErrorCopy(c: ArtifactCopy, error: unknown): string {
    const code = error instanceof AgentArtifactApiError ? error.code : String(error);
    if (code === 'agent_artifact_share_link_limit') return c.linkLimit;
    if (code === AGENT_ARTIFACT_HUMAN_ONLY_ERROR) return c.ownerOnly;
    return c.shareFailed(code);
}

export function formatLinkDate(ms: number): string {
    return new Date(ms).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export function artifactLinkSummary(c: ArtifactCopy, link: AgentArtifactShareLinkView, now: number = Date.now()): string {
    const parts = [link.pinnedVersion ? c.pinnedShort(link.pinnedVersion) : c.latestShort];
    if (link.revokedAt) parts.push(c.revoked);
    else if (link.expiresAt !== null && link.expiresAt <= now) parts.push(c.expired);
    else parts.push(link.expiresAt ? c.expires(formatLinkDate(link.expiresAt)) : c.never);
    parts.push(c.opens(link.accessCount));
    return parts.join(' · ');
}

export function ArtifactShareDialog({ open, onOpenChange, artifactId, title, latestVersion, viewingVersion }: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    artifactId: string;
    title: string;
    latestVersion: number;
    /** The version on screen; offered as the「固定版本」choice. */
    viewingVersion: number | null;
}) {
    const c = useArtifactCopy();
    // Select the map (stable) and derive here: a selector returning a fresh array loops useSyncExternalStore.
    const allLinks = useAgentArtifactsStore((s) => s.links);
    const links = useMemo(() => Object.values(allLinks).filter((l) => l.artifactId === artifactId).sort((a, b) => b.createdAt - a.createdAt), [allLinks, artifactId]);
    const pinCandidate = viewingVersion ?? latestVersion;
    const [scope, setScope] = useState<'latest' | 'pinned'>('latest');
    const [expiry, setExpiry] = useState<Expiry>('30');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [created, setCreated] = useState<string | null>(null);

    useEffect(() => {
        if (!open) return;
        setCreated(null);
        setError(null);
        void fetchAgentArtifactShareLinks(artifactId).catch((e) => setError(shareErrorCopy(c, e)));
    }, [open, artifactId]);

    const create = async () => {
        setBusy(true);
        setError(null);
        try {
            const res = await shareAgentArtifact(artifactId, {
                pinnedVersion: scope === 'pinned' ? pinCandidate : null,
                expiresInDays: expiry === 'never' ? null : Number(expiry) as typeof AGENT_ARTIFACT_SHARE_EXPIRY_DAYS[number],
            });
            setCreated(`${window.location.origin}${res.path}`);
        } catch (e) {
            setError(shareErrorCopy(c, e));
        } finally {
            setBusy(false);
        }
    };

    const revoke = async (linkId: string) => {
        setError(null);
        try {
            await revokeAgentArtifactLink(artifactId, linkId);
        } catch (e) {
            setError(shareErrorCopy(c, e));
        }
    };

    return (
        <Dialog.Root open={open} onOpenChange={onOpenChange}>
            <Dialog.Portal>
                <Dialog.Overlay className="vh-dialog-overlay art-share-overlay" />
                <DialogContent className="vh-dialog art-share" aria-describedby={undefined}>
                    <div className="vh-dialog-head">
                        <div>
                            <Dialog.Title className="vh-dialog-title">{c.shareTitle}</Dialog.Title>
                            <p className="art-share-sub" title={title}>{title}</p>
                        </div>
                        <Dialog.Close className="vh-dialog-close" aria-label={c.close}><X size={18} /></Dialog.Close>
                    </div>
                    <p className="art-share-warning"><AlertTriangle size={16} aria-hidden /> <span>{c.shareWarning}</span></p>
                    <div className="art-share-field">
                        <span className="art-share-label" id="art-share-scope">{c.shareScope}</span>
                        <Segmented labelledBy="art-share-scope" value={scope} onChange={setScope}
                            options={[{ value: 'latest', label: c.scopeLatest }, { value: 'pinned', label: c.scopePinned(pinCandidate) }]} />
                    </div>
                    <div className="art-share-field">
                        <span className="art-share-label" id="art-share-expiry">{c.shareExpiry}</span>
                        <Segmented labelledBy="art-share-expiry" value={expiry} onChange={setExpiry}
                            options={(['1', '7', '30', 'never'] as const).map((v) => ({ value: v, label: c.expiry[v] }))} />
                    </div>
                    <Button variant="primary" loading={busy} onClick={() => void create()}>{c.createLink}</Button>
                    {created && (
                        <div className="art-share-created" role="status">
                            <span>{c.linkCreated}</span>
                            <div className="art-share-url">
                                <code>{created}</code>
                                <CopyButton text={created} showLabel className="art-share-copy" />
                            </div>
                        </div>
                    )}
                    {error && <p className="art-share-error" role="alert">{error}</p>}
                    <h3 className="art-share-heading">{c.linksHeading}</h3>
                    {links.length === 0 ? <p className="art-share-empty">{c.noLinks}</p> : (
                        <ul className="art-share-links">
                            {links.map((link) => (
                                <li key={link.id} className={isAgentArtifactLinkActive(link) ? '' : 'is-dead'}>
                                    <span className="art-share-link-meta">{artifactLinkSummary(c, link)}</span>
                                    {isAgentArtifactLinkActive(link) && <Button size="sm" variant="ghost" onClick={() => void revoke(link.id)}>{c.revoke}</Button>}
                                </li>
                            ))}
                        </ul>
                    )}
                </DialogContent>
            </Dialog.Portal>
        </Dialog.Root>
    );
}
