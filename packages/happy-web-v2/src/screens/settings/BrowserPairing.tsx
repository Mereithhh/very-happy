import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Monitor, RefreshCw } from 'lucide-react';
import { BROWSER_PAIR, BrowserStatusSchema, type BrowserFamily, type BrowserPairRequest, type BrowserStatus, type BrowserTarget } from '@slopus/happy-wire';
import { useTranslation } from '@/i18n/useTranslation';
import { apiSocket } from '@/sync/apiSocket';
import { browserPreferences, type BrowserChoice } from '@/app/browserPreference';
import { useAllMachines } from '@/sync/storage';
import { Button, Combobox, Item, Spinner } from '@/ui';
import { machineLabel } from '@/utils/machineUtils';
import { browserFamilies } from '../session/browserFamilies';
import './browserPairing.css';

export async function pairingCommand(target: BrowserTarget, op: BrowserPairRequest['op']): Promise<BrowserStatus> {
    const { machineId, pairingId, browser } = target;
    const command: BrowserPairRequest = op === 'pair' ? { op, pairingId, browser } : { op, pairingId };
    const result = await apiSocket.machineRPC<unknown, BrowserPairRequest>(machineId, BROWSER_PAIR, command);
    if (!result || typeof result !== 'object' || 'error' in result) throw Error('Browser pairing unavailable');
    return BrowserStatusSchema.parse(result);
}

export function BrowserPairing({ toggle }: {
    toggle: (value: boolean, change: (v: boolean) => void, busy: boolean) => React.ReactNode;
}) {
    const { t, lang } = useTranslation();
    const zh = lang.startsWith('zh');
    const [choice, setChoice] = useState<BrowserChoice>();
    const [loadError, setLoadError] = useState(false);
    const [reload, load] = useState(0);
    const [unconfirmed, warn] = useState(false);
    const enabled = choice?.preference.enabled;
    const target = choice?.preference.target;
    const machines = useAllMachines();
    const [computer, select] = useState(target?.machineId ?? '');
    const [family, choose] = useState<BrowserFamily>(target?.browser ?? 'chrome');
    const [state, update] = useState<BrowserStatus>();
    const [busy, setBusy] = useState(false);
    const [revision, retry] = useState(0);
    const [failed, setFailed] = useState(false);
    const generation = useRef(0);
    const selected = machines.find(m => m.id === computer) ?? (machines.length === 1 ? machines[0] : undefined);
    const current = machines.find(m => m.id === target?.machineId);
    const online = !!current;

    useEffect(() => {
        let alive = true;
        setLoadError(false);
        void browserPreferences.read().then(next => {
            if (!alive) return;
            setChoice(next);
            if (next.preference.target) {
                select(next.preference.target.machineId);
                choose(next.preference.target.browser);
            }
        }).catch(() => { if (alive) setLoadError(true); });
        return () => { alive = false; };
    }, [reload]);

    // Restoring Settings only inspects the pairing. Never launch Chrome from an effect.
    useEffect(() => {
        const id = ++generation.current;
        let timer: ReturnType<typeof setTimeout> | undefined;
        update(undefined);
        setBusy(false);
        setFailed(false);
        if (!target || !enabled || !online) return () => { generation.current++; };
        const refresh = async () => {
            try {
                const result = await pairingCommand(target, 'status');
                if (generation.current !== id) return;
                update(result);
                setFailed(false);
                if (result.phase === 'pending' || result.phase === 'connected') {
                    timer = setTimeout(refresh, result.phase === 'pending' ? 1200 : 12_000);
                }
            } catch { if (generation.current === id) setFailed(true); }
        };
        void refresh();
        return () => { generation.current++; clearTimeout(timer); };
    }, [enabled, target?.pairingId, target?.machineId, online, revision]);

    async function pair() {
        if (!selected || busy || !choice) return;
        const id = ++generation.current;
        const next: BrowserTarget = { machineId: selected.id, browser: family, pairingId: crypto.randomUUID().replaceAll('-', '') };
        setBusy(true);
        setFailed(false);
        try {
            const result = await pairingCommand(next, 'pair');
            if (id !== generation.current) {
                void pairingCommand(next, 'unpair').catch(() => {});
                return;
            }
            if (result.phase !== 'pending' && result.phase !== 'connected') throw Error('Unavailable');
            update(result);
            const saved = await browserPreferences.write({ enabled: true, target: next }, choice.version);
            if (id === generation.current) setChoice(saved);
        } catch {
            if (id === generation.current) setFailed(true);
            void pairingCommand(next, 'unpair').catch(() => {});
        } finally { if (id === generation.current) setBusy(false); }
    }
    async function change(value: boolean) {
        if (busy || !choice) return;
        const id = ++generation.current;
        setBusy(true);
        warn(false);
        try {
            // Drop routing first. Even a sleeping computer cannot grant another
            // automatic action after the account switch has been turned off.
            const next = await browserPreferences.write({ enabled: value, target: null }, choice.version);
            if (target) {
                const result = online ? await pairingCommand(target, 'unpair').catch(() => null) : null;
                warn(result?.phase !== 'idle');
            }
            if (id === generation.current) setChoice(next);
        } catch { if (id === generation.current) setLoadError(true); }
        finally { if (id === generation.current) setBusy(false); }
    }
    if (loadError) return <Item title={zh ? '请重新加载浏览器设置' : 'Reload browser settings'}
        right={<Button size="sm" onClick={() => { setChoice(undefined); load(n => n + 1); }}>{zh ? '重新加载' : 'Reload'}</Button>} />;
    const switchRow = <>
        <Item settingId="browser.open" title={t('settings.browserOpen')} subtitle={t('settings.browserOpenHint')}
            right={choice ? toggle(enabled === true, value => void change(value), busy) : <Spinner />} />
        {unconfirmed && <p className="browser-pair-error" role="alert">{zh
            ? '已停用自动打开。电脑未确认断开，请在浏览器扩展中取消配对。'
            : 'Automatic access stopped. Your computer did not confirm disconnection. Unpair from the extension.'}</p>}
    </>;
    if (!enabled) return switchRow;
    const connected = state?.phase === 'connected';
    const pending = state?.phase === 'pending' && !!state.code;
    const expired = state?.phase === 'idle' || state?.phase === 'failed';
    const label = current ? machineLabel(current) : (zh ? '电脑离线' : 'Computer offline');
    const browser = browserFamilies.find(b => b.value === target?.browser)?.label;
    return <>{switchRow}<div className="browser-pair">
        {target && !expired ? <>
            <Item title={label} left={connected ? <CheckCircle2 size={18} className="browser-pair-ok" /> : <Monitor size={18} />}
                subtitle={browser + ' · ' + (!online || failed ? (zh ? '暂时无法确认连接' : 'Connection unavailable')
                    : connected ? (state?.persistent ? (zh ? '已保存配对' : 'Pairing saved') : (zh ? '已连接' : 'Connected')) : pending ? (zh ? '等待浏览器确认' : 'Awaiting confirmation') : (zh ? '检查中…' : 'Checking…'))}
                right={<Button size="sm" loading={busy} onClick={() => void change(true)}>{pending ? (zh ? '取消' : 'Cancel') : (zh ? '取消配对' : 'Unpair')}</Button>} />
            {pending && state.code && <div className="browser-pair-code" role="status">
                <code><span>{state.code.slice(0, 4)}</span>{state.code.slice(4)}</code>
                <span>{zh ? '90 秒内在电脑上核对代码，选择要允许的站点并确认。' : 'Match the code on your computer, choose sites and confirm within 90 seconds.'}</span>
            </div>}
            {connected && <p>{state?.persistent
                ? (zh ? '使用现有页或接管时，点会话的「⋯ → 浏览器」。' : 'Use ⋯ → Browser in a chat to share existing tabs or take over.')
                : (zh ? '当前扩展只支持临时配对。退出浏览器或重启客户端后请重新配对。' : 'This extension supports temporary pairing. Pair again after closing the browser or restarting the client.')}</p>}
            {!connected && !pending && !failed && online && <Spinner />}
        </> : <>
            {expired && <p role="status">{zh ? '配对连接已结束。再次配对即可继续。' : 'The connection ended. Pair again to continue.'}</p>}
            <div className="browser-pair-fields">
                <Combobox label={zh ? '电脑' : 'Computer'} value={selected?.id ?? ''} onChange={select}
                    placeholder={zh ? '选择在线电脑' : 'Choose a computer'} disabled={busy || !machines.length}
                    options={machines.map(m => ({ value: m.id, label: machineLabel(m) }))} />
                <Combobox<BrowserFamily> label={zh ? '浏览器' : 'Browser'} value={family} options={browserFamilies} onChange={choose} disabled={busy} />
                <Button size="sm" variant="primary" loading={busy} disabled={!selected} onClick={() => void pair()}>
                    {zh ? '配对浏览器' : 'Pair browser'}
                </Button>
            </div>
            <p>{!machines.length ? (zh ? '先在要使用的电脑上启动 Very Happy。' : 'Start Very Happy on the computer you want to use.')
                : zh ? '在电脑上核对代码，选择允许访问的站点。个人会话只会操作新开的标签页。'
                    : 'Confirm the code on your computer and choose allowed sites. Each personal chat gets a new tab.'}</p>
        </>}
        {(failed || (target && !online)) && <div className="browser-pair-error" role="alert">
            <span>{zh ? '请检查电脑是否在线并更新客户端。若无法确认断开，请在扩展中接管。' : 'Check your computer and update its client. If disconnection is uncertain, take over in the extension.'}</span>
            {target && online && <Button size="sm" leftIcon={<RefreshCw size={14} />} onClick={() => retry(n => n + 1)}>{zh ? '检查连接' : 'Check again'}</Button>}
        </div>}
    </div></>;
}
