/**
 * B-994 (spec §4 全局列表): sidebar 「产物」 → `/artifacts`. Newest first;
 * titles are encrypted, so the search filters locally after decryption.
 * A server without `/v2/artifacts` (404) shows a notice instead.
 */
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search } from 'lucide-react';
import { agentArtifactWebPath } from '@slopus/happy-wire';
import { filterAgentArtifacts, refreshAgentArtifacts, refreshAllAgentArtifactShareLinks, sortAgentArtifacts, useAgentArtifactsStore } from '@/sync/agentArtifacts';
import { Button, Spinner } from '@/ui';
import { useArtifactCopy } from './artifactCopy';
import { ArtifactRow } from './ArtifactRow';
import './artifacts.css';

export function ArtifactsScreen() {
    const c = useArtifactCopy();
    const navigate = useNavigate();
    const support = useAgentArtifactsStore((s) => s.support);
    const loaded = useAgentArtifactsStore((s) => s.listLoaded);
    const itemsMap = useAgentArtifactsStore((s) => s.items);
    const [query, setQuery] = useState('');
    const [error, setError] = useState<string | null>(null);
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
        setError(null);
        refreshAgentArtifacts().catch((e) => setError(e instanceof Error ? e.message : String(e)));
        // The 已分享 pill needs the account's links (human-only; a failure just leaves the summary counts).
        refreshAllAgentArtifactShareLinks().catch(() => {});
    }, [attempt]);

    const items = useMemo(() => filterAgentArtifacts(sortAgentArtifacts(Object.values(itemsMap)), query), [itemsMap, query]);
    const total = Object.keys(itemsMap).length;

    return (
        <div className="art-screen">
            <header className="art-screen-head">
                <h1 className="art-screen-title">{c.title}</h1>
                {support === 'supported' && total > 0 && (
                    <label className="art-search">
                        <Search size={14} aria-hidden />
                        <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={c.searchPlaceholder} aria-label={c.searchPlaceholder} />
                    </label>
                )}
            </header>
            {support === 'unsupported' ? <p className="art-state">{c.unsupported}</p>
                : error ? <div className="art-state" role="alert"><span>{c.loadFailed}: {error}</span><Button size="sm" onClick={() => setAttempt((n) => n + 1)}>{c.retry}</Button></div>
                : !loaded && total === 0 ? <div className="art-state"><Spinner size={18} /> {c.loading}</div>
                : total === 0 ? <p className="art-state">{c.listEmpty}</p>
                : items.length === 0 ? <p className="art-state">{c.searchNoMatch}</p>
                : (
                    <ul className="art-list">
                        {items.map((item) => <ArtifactRow key={item.summary.id} item={item} onOpen={(id) => navigate(agentArtifactWebPath(id))} />)}
                    </ul>
                )}
        </div>
    );
}
