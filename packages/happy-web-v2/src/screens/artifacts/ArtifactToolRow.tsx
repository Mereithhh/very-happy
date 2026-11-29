/**
 * B-994 (spec §4 聊天卡片): an `artifact_publish` call (or a shell run of
 * `very-happy artifact publish`) as a card — title, `v3 · HTML · 47 KB`,
 * 「打开」「分享」. Desktop opens the session's 「产物」 tab; phones open the
 * full-screen page.
 */
import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Layers } from 'lucide-react';
import { agentArtifactWebPath } from '@slopus/happy-wire';
import { ensureAgentArtifactsSupport, fetchAgentArtifact, useAgentArtifact, useAgentArtifactsStore } from '@/sync/agentArtifacts';
import { useIsDesktop } from '@/app/useMediaQuery';
import { withArtifactPanel } from '../session/sessionPanelState';
import { ArtifactShareDialog } from './ArtifactShareDialog';
import { useArtifactCopy } from './artifactCopy';
import { artifactMetaLine } from './artifactRender';
import type { ArtifactCardReceipt } from './artifactReceipt';
import './artifacts.css';

export function ArtifactToolRow({ receipt, title: rowTitle }: { receipt: ArtifactCardReceipt; title?: string }) {
    const c = useArtifactCopy();
    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();
    const desktop = useIsDesktop();
    const item = useAgentArtifact(receipt.artifactId);
    const deleted = useAgentArtifactsStore((s) => !!s.deleted[receipt.artifactId]);
    const [shareOpen, setShareOpen] = useState(false);

    useEffect(() => {
        void ensureAgentArtifactsSupport();
        if (!useAgentArtifactsStore.getState().items[receipt.artifactId]) void fetchAgentArtifact(receipt.artifactId).catch(() => {});
    }, [receipt.artifactId]);

    const title = item?.header?.title ?? receipt.title ?? c.cardFallback(receipt.artifactId);
    const kind = receipt.kind ?? item?.summary.kind ?? '';
    const size = receipt.sizeBytes ?? (item && item.summary.latestVersion === receipt.version ? item.summary.sizeBytes : undefined);
    const meta = kind ? (size !== undefined ? artifactMetaLine(receipt.version, kind, size) : `v${receipt.version} · ${kind.toUpperCase()}`) : `v${receipt.version}`;
    const open = () => {
        if (desktop) setSearchParams(withArtifactPanel(searchParams, receipt.artifactId));
        else navigate(agentArtifactWebPath(receipt.artifactId));
    };

    return (
        <div className="art-card" title={rowTitle}>
            <Layers size={16} className="art-card-icon" aria-hidden />
            <span className="art-card-main">
                <span className="art-card-title">{title}</span>
                <span className="art-card-meta">{deleted ? c.notFound : meta}</span>
            </span>
            {!deleted && (
                <span className="art-card-actions">
                    <button type="button" className="fdl-btn art-card-btn" onClick={open}>{c.open}</button>
                    <button type="button" className="fdl-btn art-card-btn" onClick={() => setShareOpen(true)} disabled={!item}>{c.share}</button>
                </span>
            )}
            {item && <ArtifactShareDialog open={shareOpen} onOpenChange={setShareOpen} artifactId={receipt.artifactId} title={title} latestVersion={item.summary.latestVersion} viewingVersion={receipt.version} />}
        </div>
    );
}
