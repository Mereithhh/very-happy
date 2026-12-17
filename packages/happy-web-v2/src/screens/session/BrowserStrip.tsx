import { useCallback, useEffect, useRef, useState } from 'react';
import { Globe, X } from 'lucide-react';
import { BROWSER_CONTROL, BrowserStatusSchema, type BrowserControl, type BrowserStatus } from '@slopus/happy-wire';
import { apiSocket } from '@/sync/apiSocket';
import { useAllMachines } from '@/sync/storage';
import { machineLabel } from '@/utils/machineUtils';
import { useTranslation } from '@/i18n/useTranslation';
import { Combobox } from '@/ui/Combobox';
import { Button } from '@/ui/Button';
import './browserStrip.css';

export async function browserControl(sessionId: string, command: BrowserControl): Promise<BrowserStatus> {
    const result = await apiSocket.sessionRPC<unknown, BrowserControl>(sessionId, BROWSER_CONTROL, command, { timeoutMs: 23000 });
    if (!result || typeof result !== 'object' || 'error' in result) throw new Error('Browser RPC failed');
    return BrowserStatusSchema.parse(result);
}

export function BrowserStrip({ sessionId, open, onClose }: {
    sessionId: string; open: boolean; onClose: () => void;
}) {
    const { lang } = useTranslation();
    const zh = lang.startsWith('zh');
    const machines = useAllMachines();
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

    if (!open && !bound) return null;
    const label = zh ? '浏览器' : 'Browser';
    const device = machines.find(m => m.id === status.machineId);
    const deviceName = device ? machineLabel(device) : status.machineId?.slice(0, 8);
    const live = status.phase === 'connected' && !lost;
    const action = status.action && (zh ? ({
        tabs: '查看标签页', snapshot: '读取页面', navigate: '打开网页', screenshot: '截图',
        fill: '填写表单', click: '点击', press: '按键',
    })[status.action] : status.action);
    const unavailable = zh ? '连接未确认。请检查目标设备和扩展，必要时从 Chrome 工具栏接管。'
        : 'Connection unconfirmed. Check the device and extension. You can take over from the Chrome toolbar.';
    const message = lost || status.phase === 'failed'
        ? (status.reason === 'busy' ? (zh ? '连接数已满，请先断开其他会话。' : 'Too many connections. Disconnect another chat first.') : unavailable)
        : status.phase === 'pending'
            ? (zh ? '在目标 Chrome 核对连接码并选页，90 秒内有效。' : 'Check the code in Chrome and choose tabs within 90 seconds.')
            : live ? [zh ? '已连接' : 'Connected', zh ? status.tabs + ' 个标签页' : status.tabs === 1 ? '1 tab' : status.tabs + ' tabs',
                action && ((status.busy ? (zh ? '正在' : 'Running ') : (zh ? '上次操作 · ' : 'Last action · ')) + action)].filter(Boolean).join(' · ')
            : status.reason === 'closed' ? (zh ? '连接已结束。若未看到授权页，请检查目标设备的 Chrome 和扩展。' : 'Disconnected. If no approval page opened, check Chrome and the extension on that device.')
            : (zh ? '选择已安装 Very Happy Browser 的设备。网页内容可能出现在对话里。' : 'Choose a device with Very Happy Browser. Page content may appear in this chat.');
    return <section className="browser-strip" aria-label={label}>
        <div className="browser-strip-copy" role="status">
            <strong><Globe size={15} aria-hidden className={live ? 'is-live' : undefined} />
                {deviceName || label}{status.phase === 'pending' && <code>{status.code}</code>}
            </strong>
            <span>{message}</span>
        </div>
        <div className="browser-strip-actions">
            {status.code ? <Button size="sm" loading={working} onClick={() => void request({ op: 'release', code: status.code! })}>
                {status.phase === 'pending' ? (zh ? '取消连接' : 'Cancel') : (zh ? '我来接管' : 'Take over')}
            </Button> : <>
                <Combobox className="browser-machine" label={zh ? '浏览器设备' : 'Browser device'} value={selected?.id ?? ''}
                    placeholder={!machines.length ? (zh ? '暂无在线设备' : 'No online devices') : (zh ? '选择设备' : 'Select device')}
                    options={machines.map(m => ({ value: m.id, label: machineLabel(m) }))}
                    disabled={working || !machines.length} onChange={pick} />
                <Button size="sm" variant="primary" loading={working} disabled={!selected || checking} onClick={() => {
                    if (selected) void request({ op: 'connect', machineId: selected.id });
                }}>{zh ? '连接' : 'Connect'}</Button>
                <Button size="sm" variant="ghost" disabled={working} onClick={onClose} aria-label={zh ? '关闭' : 'Close'}><X size={16}/></Button>
            </>}
        </div>
    </section>;
}
