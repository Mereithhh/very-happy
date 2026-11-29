/**
 * B-994 (spec §4 查看面板): one artifact — top bar + sandboxed frame.
 *
 * `panel` sits in the session's right-hand workspace (desktop); `page` is the
 * full-screen route `/artifacts/:id` (phones, and 「全屏」 on desktop). On a
 * phone the top bar folds into title + ⋯; the version picker stays reachable
 * as the subtitle under the title.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Copy, Expand, Link2, MessageSquare, MoreHorizontal, Pencil, Share2, Trash2, X } from 'lucide-react';
import { agentArtifactWebPath, type AgentArtifactBody } from '@slopus/happy-wire';
import {
    AgentArtifactDecryptError,
    fetchAgentArtifact,
    fetchAgentArtifactVersions,
    isAgentArtifactShared,
    loadAgentArtifactBody,
    removeAgentArtifact,
    renameAgentArtifact,
    useAgentArtifact,
    useAgentArtifactsStore,
} from '@/sync/agentArtifacts';
import { AgentArtifactApiError } from '@/sync/agentArtifactsApi';
import { Modal } from '@/modal';
import { ActionDropdownMenu, Button, Spinner, toast, type MenuItemDef } from '@/ui';
import { SelectMenu } from '@/ui/SelectMenu';
import { useIsDesktop } from '@/app/useMediaQuery';
import { ArtifactFrame } from './ArtifactFrame';
import { ArtifactShareDialog } from './ArtifactShareDialog';
import { useArtifactCopy } from './artifactCopy';
import { artifactKindLabel, artifactMetaLine, contentOfBody } from './artifactRender';
import { useArtifactFrameDocument } from './useArtifactFrameDocument';
import './artifacts.css';

type Load =
    | { state: 'loading' }
    | { state: 'ready'; version: number; body: AgentArtifactBody }
    | { state: 'error'; message: string; retry: boolean };

export function ArtifactViewer({ artifactId, mode, onClose, showClose = true }: { artifactId: string; mode: 'panel' | 'page'; onClose?: () => void; showClose?: boolean }) {
    const c = useArtifactCopy();
    const navigate = useNavigate();
    const desktop = useIsDesktop();
    const item = useAgentArtifact(artifactId);
    const versions = useAgentArtifactsStore((s) => s.versions[artifactId]);
    const shared = useAgentArtifactsStore((s) => { const it = s.items[artifactId]; return it ? isAgentArtifactShared(s.links, it.summary) : false; });
    const [picked, setPicked] = useState<number | null>(null);
    const [load, setLoad] = useState<Load>({ state: 'loading' });
    const [missing, setMissing] = useState(false);
    const [shareOpen, setShareOpen] = useState(false);
    const [attempt, setAttempt] = useState(0);
    const latest = item?.summary.latestVersion ?? null;
    const version = picked ?? latest;
    const title = item?.header?.title ?? (item ? c.untitled : '');

    useEffect(() => {
        setPicked(null);
        setMissing(false);
        let alive = true;
        void fetchAgentArtifact(artifactId).then((it) => { if (alive && !it) setMissing(true); }).catch(() => { /* the body load shows the error */ });
        void fetchAgentArtifactVersions(artifactId).catch(() => { /* picker falls back to latest only */ });
        return () => { alive = false; };
    }, [artifactId]);

    useEffect(() => {
        if (version === null) return;
        let alive = true;
        setLoad({ state: 'loading' });
        loadAgentArtifactBody(artifactId, version).then(
            (res) => { if (alive) setLoad({ state: 'ready', version: res.version, body: res.body }); },
            (error) => {
                if (!alive) return;
                if (error instanceof AgentArtifactDecryptError) setLoad({ state: 'error', message: c.decryptFailed, retry: false });
                else if (error instanceof AgentArtifactApiError && error.status === 404) setLoad({ state: 'error', message: c.notFound, retry: true });
                else setLoad({ state: 'error', message: `${c.loadFailed}: ${error instanceof Error ? error.message : String(error)}`, retry: true });
            },
        );
        return () => { alive = false; };
        // latestVersion moves with a publish while following latest; a picked version stays put.
    }, [artifactId, version, attempt]);

    const content = useMemo(() => (load.state === 'ready' ? contentOfBody(load.body) : null), [load]);
    const frameHtml = useArtifactFrameDocument(content, title);

    const versionOptions = useMemo(() => {
        const list = versions?.length ? versions.map((v) => v.version) : latest ? [latest] : [];
        if (version !== null && !list.includes(version)) list.unshift(version);
        return list.map((v) => ({ value: String(v), label: v === latest ? `v${v} · ${c.versionLatest}` : `v${v}` }));
    }, [versions, latest, version, c]);

    const copyLink = useCallback(async () => {
        try {
            await navigator.clipboard.writeText(`${window.location.origin}${agentArtifactWebPath(artifactId)}`);
            toast.success(c.linkCopied);
        } catch (error) {
            toast.error(String(error));
        }
    }, [artifactId, c]);

    const rename = useCallback(async () => {
        const next = await Modal.prompt(c.rename, undefined, { defaultValue: item?.header?.title ?? '', placeholder: c.renamePrompt, confirmText: c.save, cancelText: c.cancel });
        if (next === null || !next.trim() || next.trim() === item?.header?.title) return;
        try {
            await renameAgentArtifact(artifactId, next);
            toast.success(c.renamed);
        } catch (error) {
            toast.error(c.shareFailed(error instanceof AgentArtifactApiError ? error.code : String(error)));
        }
    }, [artifactId, item, c]);

    const remove = useCallback(async () => {
        const ok = await Modal.confirm(c.delete, c.deleteConfirm(title), { destructive: true, confirmText: c.delete, cancelText: c.cancel });
        if (!ok) return;
        try {
            await removeAgentArtifact(artifactId);
            toast.success(c.deleted);
            if (mode === 'page') navigate('/artifacts', { replace: true });
            else onClose?.();
        } catch (error) {
            toast.error(c.shareFailed(error instanceof AgentArtifactApiError ? error.code : String(error)));
        }
    }, [artifactId, title, mode, navigate, onClose, c]);

    const sessionId = item?.summary.sessionId ?? null;
    const menu: MenuItemDef[] = [
        ...(!desktop ? [
            { key: 'share', label: c.share, icon: Share2, onSelect: () => setShareOpen(true) },
            { key: 'copy', label: c.copyLink, icon: Copy, onSelect: () => void copyLink() },
        ] : []),
        { key: 'rename', label: c.rename, icon: Pencil, onSelect: () => void rename(), separatorBefore: !desktop },
        ...(sessionId ? [{ key: 'session', label: c.sourceSession, icon: MessageSquare, onSelect: () => navigate(`/session/${encodeURIComponent(sessionId)}`) }] : []),
        { key: 'delete', label: c.delete, icon: Trash2, danger: true, separatorBefore: true, onSelect: () => void remove() },
    ];

    if (missing && !item) {
        return (
            <div className={`art-viewer art-viewer--${mode}`}>
                <div className="art-bar">
                    {mode === 'page' && <BackButton label={c.back} onClick={() => navigate('/artifacts')} />}
                    <span className="art-bar-title">{c.title}</span>
                    {mode === 'panel' && onClose && showClose && <IconButton label={c.close} onClick={onClose}><X size={16} /></IconButton>}
                </div>
                <p className="art-state">{c.notFound}</p>
            </div>
        );
    }

    return (
        <div className={`art-viewer art-viewer--${mode}`}>
            <div className="art-bar">
                {mode === 'page' && <BackButton label={c.back} onClick={() => (window.history.length > 1 ? navigate(-1) : navigate('/artifacts'))} />}
                <div className="art-bar-head">
                    <span className="art-bar-title" title={title}>{title || c.loading}</span>
                    {item && (
                        <span className="art-bar-sub">
                            {versionOptions.length > 1 ? (
                                <SelectMenu
                                    className="art-version"
                                    size="sm"
                                    variant="chip"
                                    label={c.versionLabel}
                                    value={version === null ? null : String(version)}
                                    onChange={(v) => setPicked(Number(v) === latest ? null : Number(v))}
                                    options={versionOptions}
                                />
                            ) : <span className="art-version-static">{version ? `v${version}` : ''}</span>}
                            <span className="art-bar-meta">{artifactKindLabel(item.summary.kind)}{shared ? ` · ${c.shared}` : ''}</span>
                        </span>
                    )}
                </div>
                {desktop && (
                    <span className="art-bar-actions">
                        <Button size="sm" variant="ghost" leftIcon={<Share2 size={14} />} onClick={() => setShareOpen(true)} disabled={!item}>{c.share}</Button>
                        <IconButton label={c.copyLink} onClick={() => void copyLink()}><Link2 size={16} /></IconButton>
                        {mode === 'panel' && <IconButton label={c.fullscreen} onClick={() => navigate(agentArtifactWebPath(artifactId))}><Expand size={16} /></IconButton>}
                    </span>
                )}
                <ActionDropdownMenu items={menu} sheetTitle={title || c.title}>
                    <button type="button" className="art-icon-btn" aria-label={c.more} title={c.more} disabled={!item}><MoreHorizontal size={18} /></button>
                </ActionDropdownMenu>
                {mode === 'panel' && onClose && showClose && <IconButton label={c.close} onClick={onClose}><X size={16} /></IconButton>}
            </div>
            <div className="art-body">
                {load.state === 'loading' && <div className="art-state"><Spinner size={18} /> {c.loading}</div>}
                {load.state === 'error' && (
                    <div className="art-state" role="alert">
                        <span>{load.message}</span>
                        {load.retry && <Button size="sm" onClick={() => setAttempt((n) => n + 1)}>{c.retry}</Button>}
                    </div>
                )}
                {load.state === 'ready' && frameHtml && <ArtifactFrame html={frameHtml} title={title} />}
            </div>
            {item && <ArtifactShareDialog open={shareOpen} onOpenChange={setShareOpen} artifactId={artifactId} title={title} latestVersion={item.summary.latestVersion} viewingVersion={load.state === 'ready' ? load.version : null} />}
            {load.state === 'ready' && <span className="art-sr-only" aria-live="polite">{artifactMetaLine(load.version, item?.summary.kind ?? load.body.kind, item?.summary.sizeBytes ?? 0)}</span>}
        </div>
    );
}

function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
    return <button type="button" className="art-icon-btn" aria-label={label} title={label} onClick={onClick}>{children}</button>;
}

function BackButton({ label, onClick }: { label: string; onClick: () => void }) {
    return <IconButton label={label} onClick={onClick}><ArrowLeft size={18} /></IconButton>;
}
