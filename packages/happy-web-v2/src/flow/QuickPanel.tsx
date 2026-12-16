import { getAppRoot } from '@/app/appBack';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { isImeGuardedEvent } from '@/utils/ime';
import { previewMessages, previewScroll } from './preview';
import { Star } from 'lucide-react';
import { isMachineOnline, machineLabel } from '@/utils/machineUtils';
import { panelKey, preferredPanel, readDefaultPanel, saveDefaultPanel } from './panelPreference';
import { storage, useSession, useSessionMessages } from '@/sync/storage';
import { sync } from '@/sync/sync';
import { usePluginStore } from '@/sync/pluginStore';
import { canOpenPanel } from '@/plugins/pluginModel';
import { hasGrant } from '@/plugins/pluginTypes';
import PluginPanelScreen from '@/plugins/PluginPanelScreen';
import { openCommandPalette } from '@/screens/command/CommandPalette';
import { getSessionName } from '@/utils/sessionUtils';
import { isHiddenSession } from '@/assistant/assistantSession';
import { dismissFlowSurface, leaveFlow, useFlow } from './state';

function Preview({ id, machine, back, zh }: { id: string; machine: string; back: () => void; zh: boolean }) {
    const session = useSession(id);
    const { messages, isLoaded } = useSessionMessages(id);
    const navigate = useNavigate();
    const transcript = useRef<HTMLDivElement>(null);
    const firstG = useRef(-Infinity);
    const visible = useMemo(() => previewMessages(messages), [messages]);
    const allowed = !!session && session.metadata?.machineId === machine && !isHiddenSession(session);
    useLayoutEffect(() => {
        if (allowed) transcript.current?.focus({ preventScroll: true });
    }, [id, allowed]);
    useEffect(() => {
        if (allowed) sync.previewMessages(id);
    }, [id, allowed]);
    // Bind Escape in the same commit as focus, before the dialog can consume it.
    useLayoutEffect(() => {
        const escape = (e: KeyboardEvent) => {
            if (e.key !== 'Escape' || e.isComposing || !document.querySelector('.flow-modal[open]')) return;
            e.preventDefault();
            e.stopImmediatePropagation();
            back();
        };
        window.addEventListener('keydown', escape, true);
        return () => window.removeEventListener('keydown', escape, true);
    }, [back]);
    if (!allowed) return <button onClick={back}>{zh ? '无法查看，返回' : 'Unavailable · Back'}</button>;
    return (
        <div className="flow-preview">
            <div className="flow-top">
                <button onClick={back}>
                    {zh ? '返回列表' : 'Back'}
                </button>
                <strong>{getSessionName(session)}</strong>
                <button
                    onClick={() => {
                        back();
                        dismissFlowSurface();
                        navigate(getAppRoot().replace(/\/$/, '') + '/session/' + encodeURIComponent(id));
                    }}
                >
                    {zh ? '打开会话' : 'Open chat'}
                </button>
            </div>
            <div
                className="flow-transcript"
                tabIndex={0}
                ref={transcript}
                aria-label={zh ? '会话预览' : 'Conversation preview'}
                onKeyDown={(e) => {
                    if (isImeGuardedEvent(e.nativeEvent)) return;
                    firstG.current = previewScroll(e.currentTarget, e.nativeEvent, firstG.current);
                }}
            >
                {!isLoaded && !messages.length ? <p>{zh ? '正在读取会话…' : 'Loading…'}</p> : null}
                {isLoaded && !visible.length && <p>{zh ? '暂无可预览的消息' : 'No visible messages'}</p>}
                {visible.map((m) => {
                    if (m.kind !== 'user-text' && m.kind !== 'agent-text') return null;
                    const author = m.kind === 'user-text' ? (zh ? '用户' : 'User') : 'Agent';
                    return (
                        <p key={m.id}>
                            <b>{author}{m.inputState === 'canceled' && (zh ? ' · 未发送' : ' · Not sent')}</b>
                            {m.text}
                        </p>
                    );
                })}
            </div>
        </div>
    );
}

type Props = { active: boolean; zh: boolean };
export default function QuickPanel(props: Props) {
    const account = storage((s) => s.profile.id);
    return <AccountPanel key={account} account={account} {...props} />;
}

function AccountPanel({ active, zh, account }: Props & { account: string }) {
    const installs = usePluginStore((s) => s.installs);
    const request = useFlow((s) => s.request);
    const machines = storage((s) => s.machines);
    const available = usePluginStore((s) => s.availability === 'available');
    const [preferred, setPreferred] = useState(() => readDefaultPanel(account));
    const [selection, select] = useState<string | null>(null);
    const [error, setError] = useState(false);
    const [preview, peek] = useState('');
    const choices = Object.values(installs).flatMap((i) => {
        const machine = machines[i.machineId];
        const ready = available && !!machine && isMachineOnline(machine) && !machine.legacyKey;
        return i.panels.filter((p) => canOpenPanel(i, p.id)).map((p) => ({
            key: panelKey(i.id, p.id), i, p, ready, machine: machine ? machineLabel(machine) : i.machineId,
        }));
    });
    const choice = preferredPanel(choices, preferred, selection);
    const toggleDefault = (key: string) => {
        const next = preferred === key ? '' : key;
        const saved = saveDefaultPanel(account, next);
        setError(!saved);
        if (saved) {
            setPreferred(next);
            select(next ? null : '');
        }
    };
    const clear = zh ? '取消默认' : 'Clear default';
    const pin = zh ? '设为默认' : 'Set default';
    const back = () => peek('');
    useEffect(() => {
        if (active && !choice) document.querySelector<HTMLButtonElement>('.flow-modal[open] .flow-option')?.focus();
    }, [active, choice?.key, choices.length]);
    useEffect(() => {
        if (!active || !choice) peek('');
    }, [active, choice?.key]);
    const canPreview = choice && hasGrant(choice.i, 'session.widget');
    const visible = active && (!preview || !canPreview);
    return (
        <div className="flow-panel" hidden={!active}>
            {!choice ? (
                <div className="flow-pad">
                    <p>{zh ? '选择本次心流使用的插件面板' : 'Pick a panel for this flow'}</p>
                    {preferred && !choices.some((c) => c.key === preferred && c.ready) && (
                        <p>
                            {zh ? '默认面板暂不可用' : 'Default panel unavailable'}
                            <button onClick={() => toggleDefault(preferred)}>{clear}</button>
                        </p>
                    )}
                    {error && <p role="alert">{zh ? '无法保存，请检查浏览器存储权限。' : 'Cannot save. Check browser storage permissions.'}</p>}
                    {choices.length ? (
                        choices.map(({ key, i, p, ready, machine }) => (
                            <div className="flow-choice" key={key}>
                                <button className="flow-option" onClick={() => select(key)}>
                                    <strong>{i.name} · {p.title}</strong>
                                    <span>{machine}</span>
                                </button>
                                {account && ready && (
                                    <button className="flow-pin" aria-pressed={preferred === key}
                                        aria-label={(preferred === key ? clear : pin) + ' · ' + i.name + ' · ' + p.title}
                                        onClick={() => toggleDefault(key)}>
                                        <Star size={15} fill={preferred === key ? 'currentColor' : 'none'} />
                                        {preferred === key ? clear : pin}
                                    </button>
                                )}
                            </div>
                        ))
                    ) : (
                        <p>
                            {zh ? '没有可用面板，请在设置中启用插件。' : 'No available panels. Enable one in Settings.'}
                        </p>
                    )}
                </div>
            ) : (
                <>
                    <div className="flow-frame" inert={!visible} hidden={!!preview && canPreview}>
                        <PluginPanelScreen
                            key={choice.key}
                            flow={{
                                active: visible,
                                request,
                                installId: choice.i.id,
                                panelId: choice.p.id,
                                changePanel: () => select(''),
                                close: dismissFlowSurface,
                                command: (p) => {
                                    if (!visible) return { error: { code: 'cancelled' } };
                                    switch (p.action) {
                                        case 'ready':
                                            return request;
                                        case 'dismiss':
                                            dismissFlowSurface();
                                            break;
                                        case 'leaveFlow':
                                            leaveFlow();
                                            break;
                                        case 'palette':
                                            dismissFlowSurface();
                                            openCommandPalette();
                                            break;
                                        case 'preview':
                                            peek(p.sessionId);
                                            break;
                                    }
                                    return { ok: true };
                                },
                            }}
                        />
                    </div>
                    {preview && canPreview && <Preview id={preview} machine={choice.i.machineId} back={back} zh={zh} />}
                </>
            )}
        </div>
    );
}
