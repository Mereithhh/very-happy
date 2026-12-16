import { getAppRoot } from '@/app/appBack';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useSession, useSessionMessages } from '@/sync/storage';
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
    const allowed = !!session && session.metadata?.machineId === machine && !isHiddenSession(session);
    useEffect(() => {
        if (allowed) sync.previewMessages(id);
    }, [id, allowed]);
    useEffect(() => {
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
                <button autoFocus onClick={back}>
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
            <div className="flow-transcript" tabIndex={0}>
                {!isLoaded && !messages.length ? <p>{zh ? '正在读取会话…' : 'Loading…'}</p> : null}
                {messages
                    .filter((m) => m.kind === 'user-text' || (m.kind === 'agent-text' && !m.isThinking))
                    .slice(0, 30)
                    .map((m) =>
                        m.kind === 'user-text' || m.kind === 'agent-text' ? (
                            <p key={m.id}>
                                <b>{m.kind === 'user-text' ? (zh ? '用户' : 'User') : 'Agent'}</b>
                                {m.text}
                            </p>
                        ) : null,
                    )}
            </div>
        </div>
    );
}

export default function QuickPanel({ active, zh }: { active: boolean; zh: boolean }) {
    const installs = usePluginStore((s) => s.installs);
    const request = useFlow((s) => s.request);
    const [selection, select] = useState('');
    const [preview, peek] = useState('');
    const choices = Object.values(installs).flatMap((i) =>
        i.panels.filter((p) => canOpenPanel(i, p.id)).map((p) => ({ key: JSON.stringify([i.id, p.id]), i, p })),
    );
    const choice = choices.find((c) => c.key === selection);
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
                    {choices.length ? (
                        choices.map(({ key, i, p }) => (
                            <button className="flow-option" key={key} onClick={() => select(key)}>
                                {i.name} · {p.title} · {i.machineId}
                            </button>
                        ))
                    ) : (
                        <p>
                            {zh ? '没有可用面板，请在设置中启用插件。' : 'No available panels. Enable one in Settings.'}
                        </p>
                    )}
                </div>
            ) : (
                <>
                    <div className="flow-frame" hidden={!!preview && canPreview}>
                        <button className="flow-change" onClick={() => select('')}>
                            {zh ? '更换面板' : 'Change panel'}
                        </button>
                        <PluginPanelScreen
                            key={choice.key}
                            flow={{
                                active: visible,
                                request,
                                installId: choice.i.id,
                                panelId: choice.p.id,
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
