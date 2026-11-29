/**
 * B-994 (spec §4): the session workspace 「产物」 tab. Lists the artifacts this
 * session published (`GET /v2/artifacts?sessionId=`); `?art=<id>` opens one in
 * the same slot (the chat card's 「打开」 on desktop).
 */
import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, X } from 'lucide-react';
import { refreshSessionAgentArtifacts, sortAgentArtifacts, useAgentArtifactsStore } from '@/sync/agentArtifacts';
import { Button, Spinner } from '@/ui';
import { useArtifactCopy } from './artifactCopy';
import { ArtifactRow } from './ArtifactRow';
import { ArtifactViewer } from './ArtifactViewer';
import './artifacts.css';

export function SessionArtifactsPanel({ sessionId, artifactId, onOpen, onClose }: {
    sessionId: string;
    artifactId: string | null;
    onOpen: (artifactId: string | null) => void;
    onClose: () => void;
}) {
    const c = useArtifactCopy();
    const itemsMap = useAgentArtifactsStore((s) => s.items);
    const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
        let alive = true;
        setState('loading');
        refreshSessionAgentArtifacts(sessionId).then(() => alive && setState('ready'), () => alive && setState('error'));
        return () => { alive = false; };
    }, [sessionId, attempt]);
    const items = useMemo(() => sortAgentArtifacts(Object.values(itemsMap).filter((i) => i.summary.sessionId === sessionId)), [itemsMap, sessionId]);

    if (artifactId) {
        return (
            <div className="art-session-panel">
                {items.length > 0 && (
                    <button type="button" className="art-session-back" onClick={() => onOpen(null)}>
                        <ArrowLeft size={14} aria-hidden /> {c.sessionTabTitle} ({items.length})
                    </button>
                )}
                <ArtifactViewer key={artifactId} artifactId={artifactId} mode="panel" onClose={onClose} />
            </div>
        );
    }
    return (
        <div className="art-session-panel">
            <div className="art-bar">
                <span className="art-bar-title">{c.sessionTabTitle}</span>
                <button type="button" className="art-icon-btn" aria-label={c.close} title={c.close} onClick={onClose}><X size={16} /></button>
            </div>
            {state === 'loading' && items.length === 0 ? <div className="art-state"><Spinner size={18} /> {c.loading}</div>
                : state === 'error' && items.length === 0 ? <div className="art-state" role="alert"><span>{c.loadFailed}</span><Button size="sm" onClick={() => setAttempt((n) => n + 1)}>{c.retry}</Button></div>
                : items.length === 0 ? <p className="art-state">{c.sessionEmpty}</p>
                : <ul className="art-list art-list--compact">{items.map((item) => <ArtifactRow key={item.summary.id} item={item} showSession={false} onOpen={(id) => onOpen(id)} />)}</ul>}
        </div>
    );
}
