/**
 * B-994 (spec §5): Settings → 已分享 gains one group of live artifact links
 * (`GET /v2/artifact-share-links`), each revocable in place. Hidden entirely
 * while the server's Artifacts v2 support is unknown or absent (404).
 */
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Shapes } from 'lucide-react';
import { agentArtifactWebPath } from '@slopus/happy-wire';
import {
    ensureAgentArtifactsSupport,
    isAgentArtifactLinkActive,
    refreshAgentArtifacts,
    refreshAllAgentArtifactShareLinks,
    revokeAgentArtifactLink,
    useAgentArtifactsStore,
} from '@/sync/agentArtifacts';
import { Button, Item, ItemGroup, toast } from '@/ui';
import { useArtifactCopy } from './artifactCopy';
import { artifactLinkSummary, shareErrorCopy } from './ArtifactShareDialog';

export function ArtifactSharedLinksSection() {
    const c = useArtifactCopy();
    const navigate = useNavigate();
    const support = useAgentArtifactsStore((s) => s.support);
    const loaded = useAgentArtifactsStore((s) => s.linksLoaded);
    const links = useAgentArtifactsStore((s) => s.links);
    const items = useAgentArtifactsStore((s) => s.items);
    const [busy, setBusy] = useState<string | null>(null);

    useEffect(() => {
        void ensureAgentArtifactsSupport()
            .then(() => Promise.all([refreshAllAgentArtifactShareLinks(), refreshAgentArtifacts()]))
            .catch(() => { /* a failed load leaves the group showing what is known */ });
    }, []);

    if (support !== 'supported') return null;
    const now = Date.now();
    const live = Object.values(links).filter((l) => isAgentArtifactLinkActive(l, now)).sort((a, b) => b.createdAt - a.createdAt);

    const revoke = async (artifactId: string, linkId: string) => {
        setBusy(linkId);
        try {
            await revokeAgentArtifactLink(artifactId, linkId);
        } catch (error) {
            toast.error(shareErrorCopy(c, error));
        } finally {
            setBusy(null);
        }
    };

    return (
        <ItemGroup title={c.settingsHeading}>
            {!loaded && live.length === 0 ? <Item title={c.loading} />
                : live.length === 0 ? <Item title={c.settingsEmpty} />
                : live.map((link) => (
                    <Item key={link.id}
                        left={<Shapes size={16} />}
                        title={items[link.artifactId]?.header?.title ?? c.cardFallback(link.artifactId)}
                        subtitle={artifactLinkSummary(c, link, now)}
                        onClick={() => navigate(agentArtifactWebPath(link.artifactId))}
                        right={<Button type="button" variant="ghost" size="sm" loading={busy === link.id}
                            onClick={(e) => { e.stopPropagation(); void revoke(link.artifactId, link.id); }}>{c.revoke}</Button>} />
                ))}
        </ItemGroup>
    );
}
