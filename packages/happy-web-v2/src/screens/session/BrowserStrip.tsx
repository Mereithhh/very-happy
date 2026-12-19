import { useCallback, useEffect, useRef, useState } from 'react';
import { Globe, Hand, Paperclip, X } from 'lucide-react';
import { BROWSER_STORE_URL, BROWSER_CONTROL, BrowserStatusSchema, type BrowserFamily, type BrowserControl, type BrowserStatus, type BrowserTarget } from '@slopus/happy-wire';
import { apiSocket } from '@/sync/apiSocket';
import { useAllMachines } from '@/sync/storage';
import { machineLabel } from '@/utils/machineUtils';
import { useTranslation } from '@/i18n/useTranslation';
import { Combobox } from '@/ui/Combobox';
import { Button } from '@/ui/Button';
import { BrowserFiles } from './BrowserFiles';
import { browserFamilies as browsers } from './browserFamilies';
import './browserStrip.css';

export async function browserControl(sessionId: string, command: BrowserControl): Promise<BrowserStatus> {
    const result = await apiSocket.sessionRPC<unknown, BrowserControl>(sessionId, BROWSER_CONTROL, command, { timeoutMs: 23000 });
    if (!result || typeof result !== 'object' || 'error' in result) throw new Error('Browser RPC failed');
    return BrowserStatusSchema.parse(result);
}

export function BrowserStrip({ sessionId, open, onClose, onPreview, target }: {
    target?: BrowserTarget | null;
    sessionId: string; open: boolean; onClose: () => void; onPreview?: () => void;
}) {
    const { lang } = useTranslation();
    const zh = lang.startsWith('zh');
    const machines = useAllMachines();
    const [family, setFamily] = useState<BrowserFamily>('chrome');
    const [manual, setManual] = useState(false);
    const [files, setFiles] = useState(false);
    const [picked, pick] = useState('');
    const [status, update] = useState<BrowserStatus>({ phase: 'idle' });
    const [working, setWorking] = useState(false);
    const [lost, setLost] = useState(false);
    const [checking, setChecking] = useState(false);
    const generation = useRef(0);
    const selected = machines.find(m => m.id === picked) ?? (!picked && machines.length === 1 ? machines[0] : undefined);
    const bound = !!status.code;
    const request = useCallback(async (command: BrowserControl) => {
        const id = ++generation.current;
        const mutation = command.op !== 'status';
        if (mutation) setWorking(true);
        setChecking(true);
        try {
            const next = await browserControl(sessionId, command);
            if (id !== generation.current) return;
            update(next);
            setLost(false);
        } catch {
            if (id === generation.current) setLost(true);
        } finally {
            if (id === generation.current) {
                setChecking(false);
                setWorking(false);
            }
        }
    }, [sessionId]);

    // Restore the strip when revisiting an authorized chat. An idle wrapper answers locally.
    useEffect(() => {
        void request({ op: 'status' });
        return () => { ++generation.current; };
    }, [request]);
    useEffect(() => {
        if (checking || (!bound && !(open && lost))) return;
        const timer = window.setInterval(() => {
            if (!document.hidden) void request({ op: 'status' });
        }, status.phase === 'pending' ? 1500 : 4000);
        return () => window.clearInterval(timer);
    }, [bound, checking, lost, open, request, status.phase]);

    useEffect(() => { setFiles(false); }, [status.code, sessionId]);
    if (!open && !bound) return null;
    const paired = !manual && target && !bound;
    const pairedDevice = paired && machines.find(m => m.id === target.machineId);
    const label = zh ? '浏览器' : 'Browser';
    const device = machines.find(m => m.id === status.machineId);
    const deviceName = device ? machineLabel(device) : status.machineId?.slice(0, 8);
    const problem = lost || status.phase === 'failed';
    const live = !problem && status.phase === 'connected';
    const pending = !problem && status.phase === 'pending';
    const fileLabel = zh ? '浏览器文件' : 'Browser files';
    const browser = browsers.find(b => b.value === (status.browser ?? 'chrome'))!.label;
    const action = status.action && (zh ? ({
        tabs: '查看标签页', snapshot: '读取页面', navigate: '打开网页', screenshot: '截图',
        fill: '填写表单', click: '点击', press: '按键', files: '查看文件', upload: '上传文件', download: '下载文件',
        console: '查看控制台', network: '查看网络请求', record_start: '开始录制', record_stop: '保存 GIF', record_cancel: '取消录制',
    })[status.action] : status.action.replaceAll('_', ' '));
    const description = () => {
        if (problem) {
            if (status.reason === 'denied') return zh ? '此会话无法再连接。请新建个人会话，避免共享消息使用浏览器。'
                : 'This chat cannot reconnect. Start a new personal chat to keep browser access separate from shared messages.';
            if (status.reason === 'busy') return zh ? '连接数已满，先断开其他会话。' : 'Too many connections. Disconnect another chat first.';
            return zh ? '连接未确认。检查电脑上的扩展，必要时从浏览器工具栏接管。'
                : 'Connection unconfirmed. Check the extension or take over from the browser toolbar.';
        }
        if (pending) return zh ? '90 秒内在 ' + browser + ' 核对连接码并选页。' : 'Match the code in ' + browser + ' and choose tabs within 90 seconds.';
        if (paired) {
            if (status.reason === 'closed') return zh ? '连接已结束，请在设置里重新配对。' : 'Connection ended. Pair again in Settings.';
            if (!pairedDevice) return zh ? '已配对的电脑离线。' : 'The paired computer is offline.';
            return zh ? '需要时会自动打开专用标签页，也可在这里提前打开。' : 'Your chat opens a new tab when needed. You can also open one now.';
        }
        if (!machines.length) return zh ? '在电脑上启动 Very Happy 客户端后重试。' : 'Start the Very Happy client on your computer to connect.';
        if (status.reason === 'closed') return zh ? '连接已结束。若未收到授权请求，检查浏览器扩展后重试。'
            : 'Disconnected. If no request appeared, check the browser extension and retry.';
        return zh ? '在目标电脑安装扩展，连接后核对代码并选页。网页内容可能出现在对话中。'
            : 'Install on the target computer, then connect and select tabs. Page content may appear in chat.';
    };
    return <section className="browser-strip" aria-label={label}>
        <div className="browser-strip-bar" data-state={live ? 'live' : pending ? 'pending' : bound ? 'lost' : 'picker'}>
            <div className="browser-strip-copy" role="status">
                <div className="browser-strip-title">
                    <Globe size={16} aria-hidden />
                    <strong title={deviceName}>{pairedDevice ? machineLabel(pairedDevice) : deviceName || (zh ? '连接浏览器' : 'Connect a browser')}</strong>
                    {live && <span className="browser-strip-signal">{status.recording ? (zh ? '录制 GIF 中' : 'Recording GIF') : (zh ? '已连接' : 'Connected')}</span>}
                    {pending && status.code && <code><span>{status.code.slice(0, 4)}</span>{status.code.slice(4)}</code>}
                </div>
                {live ? <div className="browser-strip-detail">
                    {status.tabs !== undefined && <span>{zh ? status.tabs + ' 个标签页' : status.tabs === 1 ? '1 tab' : status.tabs + ' tabs'}</span>}
                    {status.tabs !== undefined && !status.recording && action && ' · '}
                    {!status.recording && action && <span>{status.busy ? (zh ? '正在' : 'Running ') : (zh ? '上次操作 · ' : 'Last action · ')}{action}</span>}
                </div> : <div className="browser-strip-message">{description()}</div>}
            </div>
            <div className="browser-strip-actions">
                {live && <Button size="sm" variant={files ? 'secondary' : 'ghost'} aria-expanded={files}
                    title={fileLabel} aria-label={fileLabel} onClick={() => setFiles(!files)}>
                    <Paperclip size={16}/>{(status.staged || status.saved) && <span className="browser-file-count">{Number(!!status.staged) + Number(!!status.saved)}</span>}
                </Button>}
                {status.code ? <Button size="sm" loading={working} leftIcon={live ? <Hand size={15} aria-hidden /> : undefined}
                    onClick={() => void request({ op: 'release', code: status.code! })}>
                    {status.phase === 'pending' ? (zh ? '取消连接' : 'Cancel') : (zh ? '我来接管' : 'Take over')}
                </Button> : paired ?
                    <Button size="sm" variant="primary" loading={working} disabled={!pairedDevice || checking || status.reason === 'denied'}
                        onClick={() => void request({ op: 'open' })}>{zh ? '打开新标签页' : 'Open new tab'}</Button> : <>
                    <Combobox className="browser-machine" label={zh ? '浏览器设备' : 'Browser device'} value={selected?.id ?? ''}
                        placeholder={!machines.length ? (zh ? '暂无在线设备' : 'No online devices') : (zh ? '选择设备' : 'Select device')}
                        options={machines.map(m => ({ value: m.id, label: machineLabel(m) }))}
                        disabled={working || !machines.length} onChange={pick} />
                    <Combobox<BrowserFamily> className="browser-family" label={zh ? '浏览器类型' : 'Browser type'}
                        value={family} options={browsers} disabled={working} onChange={setFamily} />
                    <Button size="sm" variant="primary" loading={working} disabled={!selected || checking || status.reason === 'denied'} onClick={() => {
                        if (selected) void request({ op: 'connect', machineId: selected.id, ...(family === 'chrome' ? {} : { browser: family }) });
                    }}>{zh ? '连接' : 'Connect'}</Button>
                    {target === undefined && <Button size="sm" variant="ghost" disabled={working} onClick={onClose} aria-label={zh ? '关闭' : 'Close'}><X size={16}/></Button>}
                </>}
            </div>
        </div>
        {!bound && <div className="browser-strip-links">
            {paired ? <button type="button" onClick={() => setManual(true)}>{zh ? '选择现有标签页' : 'Choose existing tabs'}</button>
                : <a href={BROWSER_STORE_URL} target="_blank" rel="noopener noreferrer">{zh ? '安装 Chrome 扩展' : 'Install Chrome extension'}</a>}
            {onPreview && <button type="button" onClick={onPreview}>{zh ? '网页预览' : 'Web preview'}</button>}
            <a href={import.meta.env.BASE_URL + 'settings/browser'} target="_blank" rel="noopener noreferrer">{zh ? '浏览器设置' : 'Settings'}</a>
            {problem && <a href={import.meta.env.BASE_URL + 'docs/browser'} target="_blank" rel="noopener noreferrer">{zh ? '排查连接' : 'Troubleshoot'}</a>}
        </div>}
        {live && <BrowserFiles visible={files} key={sessionId + status.code} status={status} zh={zh}
            send={command => browserControl(sessionId, command)} refresh={() => void request({ op: 'status' })} />}
    </section>;
}
