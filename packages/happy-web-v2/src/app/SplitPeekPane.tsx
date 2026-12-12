import { lazy, Suspense, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { Eye, Maximize2, X } from 'lucide-react';
import { useTranslation } from '@/i18n/useTranslation';
import { useMainAgentStore } from '@/assistant/mainAgentStore';
import { setNotesPanelOpen } from '@/screens/notes/notesPanelState';
import { useWorkspaceStore } from '@/sync/workspaceStore';
import { orgSessionPath, useWorkbenchTabsStore } from '@/sync/workbenchTabsStore';
import { RecoverableBoundary } from '@/ui/RecoverableBoundary';
import { RoomSidePane } from './RoomSidePane';
import { RouteLoading } from './RouteLoading';

const SessionDetailScreen = lazy(() =>
    import('@/screens/session/SessionDetailScreen').then((m) => ({ default: m.SessionDetailScreen })),
);

/**
 * B-1040: Right-hand Split Peek Pane for live watching an Org Agent session
 * side-by-side with the Org Room without navigating away or losing context.
 */
export function SplitPeekPane({ orgSlug }: { orgSlug?: string } = {}) {
    const { lang } = useTranslation();
    const zh = lang.toLowerCase().startsWith('zh');
    const navigate = useNavigate();
    const splitPeek = useWorkbenchTabsStore((s) => s.splitPeek);
    const closeSplitPeek = useWorkbenchTabsStore((s) => s.closeSplitPeek);

    // B-1046: Shell right-pane arbiter — prevent 5-column horizontal crushes on <=1440px screens.
    useEffect(() => {
        if (!splitPeek || orgSlug) return;
        if (typeof window !== 'undefined' && window.innerWidth < 1440) {
            useMainAgentStore.getState().setDockOpen(false);
            setNotesPanelOpen(false);
        }
    }, [splitPeek, orgSlug]);

    if (!splitPeek) return null;

    const label = splitPeek.agentHandle
        ? `@${splitPeek.agentHandle}`
        : (splitPeek.title || splitPeek.sessionId.slice(0, 12));

    return (
        <RoomSidePane kind="peek" onClose={closeSplitPeek}>
            <aside className="wb-split-peek" data-split-peek-pane aria-label={zh ? `分屏旁观 ${label}` : `Split peek ${label}`}>
                <header className="wb-split-peek-head">
                    <span className="wb-split-peek-title">
                        <Eye size={13} aria-hidden />
                        <strong>{label}</strong>
                        <span className="wb-split-peek-badge">{zh ? '实时旁观' : 'Live watch'}</span>
                    </span>
                    <div className="wb-split-peek-actions">
                        <button
                            type="button"
                            className="wb-split-peek-btn"
                            data-split-peek-expand
                            title={zh ? '在新标签页全屏打开' : 'Open full screen in tab'}
                            onClick={() => {
                                const sid = splitPeek.sessionId;
                                closeSplitPeek();
                                const ws = useWorkspaceStore.getState().activeWorkspace;
                                const slug = orgSlug ?? (ws.kind === 'org' ? ws.slug : null);
                                navigate(slug ? orgSessionPath(slug, sid) : `/session/${encodeURIComponent(sid)}`);
                            }}
                        >
                            <Maximize2 size={13} />
                        </button>
                        <button
                            type="button"
                            className="wb-split-peek-btn"
                            data-split-peek-close
                            title={zh ? '关闭分屏' : 'Close split peek'}
                            onClick={closeSplitPeek}
                        >
                            <X size={14} />
                        </button>
                    </div>
                </header>
                <div className="wb-split-peek-body">
                    <RecoverableBoundary region="split-peek">
                        <Suspense fallback={<RouteLoading fullViewport={false} centered label={zh ? '加载实时会话…' : 'Loading live session…'} />}>
                            <SessionDetailScreen key={splitPeek.sessionId} sessionIdOverride={splitPeek.sessionId} embedded hideHeader />
                        </Suspense>
                    </RecoverableBoundary>
                </div>
            </aside>
        </RoomSidePane>
    );
}
