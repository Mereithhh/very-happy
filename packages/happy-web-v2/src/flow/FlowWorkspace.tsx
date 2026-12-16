import { getAppRoot } from '@/app/appBack';
import { Component, lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Maximize, Keyboard, PanelRight, ListChecks, Search, X } from 'lucide-react';
import { IS_MAC } from '@/app/appChord';
import { currentOverlay, OVERLAY_PRIORITY, useOverlayTurn } from '@/app/overlayQueue';
import { useTranslation } from '@/i18n/useTranslation';
import { isImeGuardedEvent } from '@/utils/ime';
import { parseTrackableRoute, useWorkbenchTabsStore } from '@/sync/workbenchTabsStore';
import { storage, useSession } from '@/sync/storage';
import { isHiddenSession } from '@/assistant/assistantSession';
import { getSessionName } from '@/utils/sessionUtils';
import { useTerminalSessions } from '@/sync/terminalSessions';
import { openCommandPalette } from '@/screens/command/CommandPalette';
import {
    adjacent,
    dismissFlowSurface,
    enterFullscreen,
    flowChord,
    leaveFlow,
    queue,
    remember,
    visit,
    toggleFlow,
    useFlow,
    type FlowTarget,
} from './state';
import {
    chatRoot,
    composer,
    restorePosition,
    savePosition,
    selectedRow,
    selectRow,
    type Bookmark,
} from './chatNavigation';
import './flow.css';

const QuickPanel = lazy(() => import('./QuickPanel'));
const modifier = IS_MAC ? '⌘' : 'Ctrl+';
const quickKey = IS_MAC ? '⌘⇧K' : 'Ctrl+Shift+K';
const flowKey = IS_MAC ? '⌘⇧↵' : 'Ctrl+Shift+Enter';
function resolve(path: string, search: string): FlowTarget | null {
    const t = parseTrackableRoute(path, search);
    if (!t || t.orgSlug) return null;
    if (t.sessionId) {
        const session = storage.getState().sessions[t.sessionId];
        if (!session || session.archivedAt || isHiddenSession(session)) return null;
        return { id: t.id, path: t.path, title: getSessionName(session), machine: session.metadata?.host };
    }
    if (t.terminalId) {
        const term = useTerminalSessions
            .getState()
            .terminals.find((a) => a.id === t.terminalId && '/terminal/' + encodeURIComponent(a.machineId) === path);
        if (term) return { id: t.id, path: t.path, title: term.title, machine: term.machineName };
    }
    return null;
}
function fromPath(path: string) {
    const [p, q] = path.split('?');
    return resolve(p, q || '');
}
function neighbor(direction: number, current: string, visited: FlowTarget[]) {
    const tabs = useWorkbenchTabsStore.getState().tabs
        .filter((t) => !t.orgSlug && ['terminal', 'session'].includes(t.kind))
        .map((t) => fromPath(t.path))
        .filter((t): t is FlowTarget => !!t);
    const unique = tabs.filter((t, i) => tabs.findIndex((a) => a.id === t.id) === i);
    return adjacent(unique, current, direction) ?? adjacent(
        visited.map((t) => fromPath(t.path)).filter((t): t is FlowTarget => !!t), current, direction,
    );
}

// Layout cleanup can run after the sibling transcript was replaced. Snapshot
// the outgoing session before React mutates any of the route's DOM.
type PositionProps = { id?: string; bookmarks: Map<string, Bookmark> };
class PositionSnapshot extends Component<PositionProps> {
    getSnapshotBeforeUpdate(prev: PositionProps) {
        return prev.id && prev.id !== this.props.id ? savePosition() ?? null : null;
    }
    componentDidUpdate(prev: PositionProps, _state: unknown, mark: Bookmark | null) {
        if (prev.id && mark) prev.bookmarks.set(prev.id, mark);
    }
    render() {
        return null;
    }
}
export function FlowWorkspace() {
    const raw = useLocation();
    const location = import.meta.env.DEV ? { ...raw, pathname: raw.pathname.replace(/^\/dev\/device\//, '/') } : raw;
    const navigate = useNavigate();
    const zh = useTranslation().lang.startsWith('zh');
    const { enabled, surface, mounted, tools, terminalReady } = useFlow();
    const route = useMemo(
        () => parseTrackableRoute(location.pathname, location.search),
        [location.pathname, location.search],
    );
    const id = route?.id;
    const terminal = route?.kind === 'terminal';
    const term = useTerminalSessions((s) =>
        terminal ? s.terminals.find((t) => t.id === route?.terminalId) : undefined,
    );
    const chat = useSession(route?.sessionId ?? '');
    const chatLabel = chat ? getSessionName(chat) : '';
    const termStatus =
        terminalReady === route?.terminalId
            ? zh
                ? '已连接 · 可输入'
                : 'Connected · Writable'
            : zh
              ? '暂不可输入'
              : 'Not ready';
    const termLabel = [term?.machineName || location.pathname.split('/').at(-1), term?.title, term?.cwd]
        .filter(Boolean)
        .join(' · ');
    const available = !!route && !route.orgSlug && (!!route.sessionId || terminal);
    const active = enabled && available;
    const [full, setFull] = useState(typeof document !== 'undefined' && !!document.fullscreenElement);
    const [typing, setTyping] = useState(false);
    const [find, setFind] = useState(false);
    const [query, setQuery] = useState('');
    const [status, setStatus] = useState('');
    const [candidate, setCandidate] = useState<FlowTarget | null>(null);
    const visited = useRef<FlowTarget[]>([]);
    const bookmarks = useRef(new Map<string, Bookmark>());
    const modal = useRef<HTMLDialogElement>(null);
    const turn = useOverlayTurn(active && !!surface, OVERLAY_PRIORITY.interaction);
    const input = useRef<HTMLInputElement>(null);
    const go = (target: FlowTarget) => {
        const live = fromPath(target.path);
        dismissFlowSurface();
        if (live && live.id === target.id) navigate(getAppRoot().replace(/\/$/, '') + target.path);
        else openCommandPalette();
    };
    useLayoutEffect(() => {
        useFlow.setState({ available });
        if (!available) {
            leaveFlow();
            return;
        }
        const next = resolve(location.pathname, location.search);
        if (next) {
            visited.current = visit(visited.current, next);
            useFlow.setState({ history: remember(useFlow.getState().history, next) });
        }
    }, [available, location.pathname, location.search, chat?.id, term?.id]);
    useEffect(
        () => () => {
            leaveFlow();
            useFlow.setState({ available: false, history: [] });
        },
        [],
    );
    useLayoutEffect(() => {
        const change = () => {
            setFull(!!document.fullscreenElement);
            if (!document.fullscreenElement) useFlow.setState({ ownedFullscreen: false });
        };
        document.addEventListener('fullscreenchange', change);
        return () => document.removeEventListener('fullscreenchange', change);
    }, []);
    useLayoutEffect(() => {
        if (!active || !id) return;
        const key = id;
        setFind(false);
        setQuery('');
        setStatus('');
        const mark = bookmarks.current.get(key);
        const cancel = mark && route?.sessionId ? restorePosition(route.sessionId, mark) : undefined;
        const update = () => setTyping(document.activeElement === composer());
        update();
        document.addEventListener('focusin', update);
        const blur = () => setTyping(false);
        document.addEventListener('focusout', blur);
        return () => {
            cancel?.();
            selectedRow()?.removeAttribute('data-flow-selected');
            document.removeEventListener('focusin', update);
            document.removeEventListener('focusout', blur);
        };
    }, [active, id]);
    useLayoutEffect(() => {
        const d = modal.current;
        if (!turn || !d) return;
        const opener = document.activeElement;
        const before = composer();
        const selection =
            before && document.activeElement === before
                ? ([before.selectionStart, before.selectionEnd] as const)
                : null;
        d.showModal();
        d.querySelector<HTMLButtonElement>('[data-flow-confirm]')?.focus();
        return () => {
            // A dialog opened from BODY has no native focus return target.
            // Move focus out of a cross-origin frame before parking the dialog.
            if (d.contains(document.activeElement)) d.focus({ preventScroll: true });
            d.close();
            if (opener instanceof HTMLElement && opener.isConnected && opener !== document.body &&
                document.activeElement === document.body && !d.contains(opener)) {
                opener.focus({ preventScroll: true });
            }
            if (before && selection && before.isConnected && document.activeElement === before) {
                before.setSelectionRange(...selection);
            }
        };
    }, [turn]);
    useEffect(() => {
        if (find) input.current?.focus();
    }, [find]);
    function move(n: number, term = '', relative = true) {
        if (!route?.sessionId) return;
        const result = selectRow(route.sessionId, n, term, relative);
        setStatus(result ? result.index + 1 + ' / ' + result.total : zh ? '无匹配' : 'No matches');
    }
    function browse(key: string) {
        switch (key) {
            case 'j':
                move(1);
                break;
            case 'k':
                move(-1);
                break;
            case 'G':
                move(Infinity, '', false);
                break;
            case 'gg':
                move(0, '', false);
                break;
            case 'i':
                composer()?.focus();
                break;
            case '/':
                setFind(true);
                break;
            case 'n':
            case 'N':
                if (query) move(key === 'n' ? 1 : -1, query);
                break;
            case 'Enter':
                selectedRow()?.querySelector<HTMLButtonElement>('.vh-disclosure-trigger, .msg-bubble-toggle')?.click();
                break;
            case 'y': {
                const row = selectedRow();
                if (row && navigator.clipboard)
                    void navigator.clipboard.writeText(row.innerText).then(
                        () => setStatus(zh ? '已复制' : 'Copied'),
                        () => setStatus(zh ? '复制受限' : 'Copy unavailable'),
                    );
                break;
            }
            case 'h':
            case 'l': {
                const next = neighbor(key === 'h' ? -1 : 1, id!, visited.current);
                if (!next) {
                    openCommandPalette();
                    break;
                }
                if (next.id.startsWith('terminal:')) {
                    setCandidate(next);
                    useFlow.setState({ surface: 'confirm' });
                } else go(next);
                break;
            }
            case 'w':
                queue('waiting');
                break;
            case 't':
                queue('todos');
                break;
            case '?':
                useFlow.setState({ surface: 'help' });
                break;
            case 'q':
                leaveFlow();
                break;
            default:
                return false;
        }
        return true;
    }
    const latest = useRef(browse);
    latest.current = browse;
    useEffect(() => {
        if (!available) return;
        let firstG = -Infinity;
        function global(e: KeyboardEvent) {
            if (e.defaultPrevented || isImeGuardedEvent(e)) return;
            const chord = flowChord(e);
            if (!chord || (!active && chord === 'queue')) return;
            if (currentOverlay() && !turn) return;
            if (document.querySelector('[role="menu"],[role="dialog"]:not(.flow-modal),dialog[open]:not(.flow-modal)'))
                return;
            e.preventDefault();
            e.stopImmediatePropagation();
            if (e.repeat) return;
            if (chord === 'toggle') toggleFlow();
            else if (surface === 'queue') dismissFlowSurface();
            else queue();
        }
        function local(e: KeyboardEvent) {
            if (
                !active ||
                terminal ||
                currentOverlay() ||
                e.defaultPrevented ||
                isImeGuardedEvent(e) ||
                e.altKey ||
                e.ctrlKey ||
                e.metaKey
            )
                return;
            const target = e.target;
            if (!(target instanceof HTMLElement)) return;
            if (e.key === 'Escape' && target === composer()) {
                target.blur();
                e.preventDefault();
                return;
            }
            if (target !== document.body && !target.matches('.cl-scroll,.cl-inner,.app-detail-primary')) return;
            if (!chatRoot() || document.querySelector('[role="menu"],[role="dialog"],dialog[open]')) return;
            if (e.repeat && !['j', 'k', 'n', 'N'].includes(e.key)) return;
            let key = e.key;
            if (key === 'g' && performance.now() - firstG > 650) {
                firstG = performance.now();
                e.preventDefault();
                return;
            }
            if (key === 'g') key = 'gg';
            firstG = -Infinity;
            if (latest.current(key)) e.preventDefault();
        }
        window.addEventListener('keydown', global, true);
        window.addEventListener('keydown', local);
        return () => {
            window.removeEventListener('keydown', global, true);
            window.removeEventListener('keydown', local);
        };
    }, [available, active, terminal, surface, turn]);
    if (!active) return null;
    const toggleTools = () => useFlow.setState({ tools: !tools });
    const title = zh ? '快速处理' : 'Quick panel';
    const exit = zh ? '退出心流' : 'Leave flow';
    return (
        <>
            <PositionSnapshot id={terminal ? undefined : id} bookmarks={bookmarks.current} />
            <footer
                className="flow-bar"
                data-tools={tools || undefined}
                onMouseDown={(e) => {
                    if ((e.target as Element).closest('button')) e.preventDefault();
                }}
            >
                <span className="flow-mode">{terminal ? 'TERM' : typing ? 'INSERT' : find ? 'FIND' : 'NORMAL'}</span>
                {terminal ? (
                    <span className="flow-id" title={termLabel}>
                        {termLabel}
                    </span>
                ) : null}
                {terminal ? (
                    <span className="flow-count">{termStatus}</span>
                ) : find ? (
                    <form
                        onSubmit={(e) => {
                            e.preventDefault();
                            move(1, query);
                            input.current?.blur();
                            setFind(false);
                        }}
                    >
                        <input
                            ref={input}
                            aria-label={zh ? '查找消息' : 'Find messages'}
                            placeholder={zh ? '查找已加载消息' : 'Find in loaded messages'}
                            value={query}
                            onChange={(e) => setQuery(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key === 'Escape' && !isImeGuardedEvent(e)) {
                                    e.preventDefault();
                                    setFind(false);
                                }
                            }}
                        />
                        <button type="button" aria-label={zh ? '取消' : 'Cancel'} onClick={() => setFind(false)}>
                            <X size={16} />
                        </button>
                    </form>
                ) : (
                    <>
                        <span className="flow-id" title={chatLabel}>
                            {chatLabel}
                        </span>
                        <span className="flow-count">{status}</span>
                        {!typing && (
                            <button className="flow-extra" onClick={() => browse('i')}>
                                <kbd>i</kbd>
                                {zh ? '输入' : 'Write'}
                            </button>
                        )}
                        {!typing && (
                            <button className="flow-extra" onClick={() => browse('/')}>
                                <Search size={14} />
                                {zh ? '查找' : 'Find'}
                            </button>
                        )}
                    </>
                )}
                <button onClick={openCommandPalette}>
                    <kbd>{modifier}K</kbd>
                    {zh ? '切换' : 'Switch'}
                </button>
                <button onClick={() => queue()}>
                    <ListChecks size={16} />
                    <kbd>{quickKey}</kbd>
                    {zh ? '处理' : 'Queue'}
                </button>
                <button
                    onClick={toggleTools}
                    aria-pressed={tools}
                    title={zh ? '显示工作区工具' : 'Workspace tools'}
                    aria-label={zh ? '显示工作区工具' : 'Workspace tools'}
                >
                    <PanelRight size={16} />
                </button>
                <button
                    onClick={() => useFlow.setState({ surface: 'help' })}
                    title={zh ? '快捷键' : 'Shortcuts'}
                    aria-label={zh ? '快捷键' : 'Shortcuts'}
                >
                    <Keyboard size={16} />
                </button>
                {!full && document.fullscreenEnabled && (
                    <button
                        onClick={enterFullscreen}
                        aria-label={zh ? '全屏' : 'Fullscreen'}
                        title={zh ? '全屏' : 'Fullscreen'}
                    >
                        <Maximize size={16} />
                    </button>
                )}
                <button onClick={leaveFlow} title={exit + ' ' + flowKey} aria-label={exit}>
                    <X size={16} />
                    <span>{exit}</span>
                </button>
            </footer>
            <dialog
                ref={modal}
                className="flow-modal"
                aria-label={title}
                onCancel={(e) => {
                    e.preventDefault();
                    dismissFlowSurface();
                }}
            >
                <div className="flow-top">
                    <strong>
                        {surface === 'help'
                            ? zh
                                ? '心流快捷键'
                                : 'Flow shortcuts'
                            : surface === 'confirm'
                              ? zh
                                  ? '切到终端？'
                                  : 'Switch to terminal?'
                              : title}
                    </strong>
                    <button aria-label={zh ? '返回' : 'Back'} onClick={dismissFlowSurface}>
                        <X size={18} />
                    </button>
                </div>
                {mounted && (
                    <Suspense fallback={<p>…</p>}>
                        <QuickPanel active={turn && surface === 'queue'} zh={zh} />
                    </Suspense>
                )}
                {surface === 'confirm' && candidate && (
                    <div className="flow-pad">
                        <p>
                            {candidate.machine} · {candidate.title}
                        </p>
                        <button data-flow-confirm onClick={() => go(candidate)}>
                            {zh ? '进入终端' : 'Enter terminal'} ↵
                        </button>
                    </div>
                )}
                {surface === 'help' && (
                    <div className="flow-pad">
                        {[
                            [flowKey, zh ? '进入或退出心流' : 'Toggle flow'],
                            [modifier + 'K → ↵', zh ? '返回上次会话' : 'Previous session'],
                            [quickKey, zh ? '打开或收起快速处理' : 'Toggle quick panel'],
                            ...(terminal
                                ? []
                                : [
                                      [
                                          'h / l',
                                          zh ? '切换聊天，进入终端前确认' : 'Switch sessions, confirm before terminal',
                                      ],
                                      ['j / k · gg / G', zh ? '浏览消息 · 首尾' : 'Browse · first / last'],
                                      ['/ · n / N', zh ? '查找 · 下一个 / 上一个' : 'Find · next / previous'],
                                      ['i · Esc', zh ? '输入 · 浏览' : 'Write · browse'],
                                      ['↵ · y', zh ? '展开 · 复制' : 'Expand · copy'],
                                      ['t · w', zh ? '待办 · 等我决定' : 'Todos · waiting'],
                                      ['q', exit],
                                  ]),
                        ].map(([key, label]) => (
                            <div className="flow-key" key={key}>
                                {label}
                                <kbd>{key}</kbd>
                            </div>
                        ))}
                        <p>
                            {terminal
                                ? zh
                                    ? '普通按键和 Esc 交给终端。'
                                    : 'The terminal owns ordinary keys and Escape.'
                                : zh
                                  ? '单键仅在浏览态生效。'
                                  : 'Single keys work only while browsing.'}
                        </p>
                    </div>
                )}
            </dialog>
        </>
    );
}
