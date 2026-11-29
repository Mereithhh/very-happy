/**
 * B-994: artifact rows — the global `/artifacts` list and the session
 * 「产物」 tab share them (title, kind, source session, shared, updated).
 */
import { FileCode2, FileImage, FileText, Shapes } from 'lucide-react';
import { isAgentArtifactShared, useAgentArtifactsStore, type AgentArtifactItem } from '@/sync/agentArtifacts';
import { useSession } from '@/sync/storage';
import { getSessionName } from '@/utils/sessionUtils';
import { useArtifactCopy } from './artifactCopy';
import { artifactKindLabel, formatArtifactSize } from './artifactRender';

const KIND_ICON = { html: FileCode2, markdown: FileText, svg: Shapes, image: FileImage } as Record<string, typeof FileText>;

export function formatArtifactTime(ms: number, now: number = Date.now()): string {
    const d = new Date(ms);
    const sameDay = new Date(now).toDateString() === d.toDateString();
    return sameDay
        ? d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
        : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function SessionName({ sessionId }: { sessionId: string }) {
    const session = useSession(sessionId);
    const name = session ? getSessionName(session) : sessionId.slice(0, 8);
    return <span className="art-row-session" title={name}>{name}</span>;
}

export function ArtifactRow({ item, onOpen, showSession = true, active = false }: { item: AgentArtifactItem; onOpen: (id: string) => void; showSession?: boolean; active?: boolean }) {
    const c = useArtifactCopy();
    const { summary } = item;
    const shared = useAgentArtifactsStore((s) => isAgentArtifactShared(s.links, summary));
    const Icon = KIND_ICON[summary.kind] ?? FileText;
    const title = item.header?.title ?? c.untitled;
    return (
        <li>
            <button type="button" className={`art-row${active ? ' is-active' : ''}`} onClick={() => onOpen(summary.id)} aria-current={active || undefined}>
                <Icon size={16} className="art-row-icon" aria-hidden />
                <span className="art-row-main">
                    <span className="art-row-title" title={title}>{title}</span>
                    <span className="art-row-meta">
                        <span>v{summary.latestVersion} · {artifactKindLabel(summary.kind)} · {formatArtifactSize(summary.sizeBytes)}</span>
                        {showSession && (summary.sessionId ? <SessionName sessionId={summary.sessionId} /> : <span className="art-row-session">{c.noSession}</span>)}
                    </span>
                </span>
                {shared && <span className="vh-pill art-row-shared">{c.shared}</span>}
                <time className="art-row-time" dateTime={new Date(summary.updatedAt).toISOString()}>{formatArtifactTime(summary.updatedAt)}</time>
            </button>
        </li>
    );
}
