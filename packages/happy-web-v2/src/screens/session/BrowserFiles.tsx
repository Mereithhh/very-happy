import { useEffect, useRef, useState } from 'react';
import { Download, Upload, X } from 'lucide-react';
import { BROWSER_CHUNK, BROWSER_FILE_LIMIT, type BrowserControl, type BrowserStatus } from '@slopus/happy-wire';
import { Button } from '@/ui/Button';

export function BrowserFiles({ status, zh, send, refresh, visible }: {
    status: BrowserStatus; zh: boolean; visible: boolean;
    send: (command: BrowserControl) => Promise<BrowserStatus>;
    refresh: () => void;
}) {
    const input = useRef<HTMLInputElement>(null);
    const [progress, setProgress] = useState<number>();
    const [error, setError] = useState('');
    const active = useRef(true);
    useEffect(() => {
        active.current = true;
        return () => { active.current = false; };
    }, []);
    const code = status.code!;
    async function run(task: () => Promise<void>) {
        setError('');
        setProgress(0);
        try { await task(); }
        catch { setError(zh ? '文件操作失败，请检查连接和文件名。' : 'File action failed. Check the connection and file name.'); }
        finally {
            if (active.current) {
                setProgress(undefined);
                refresh();
            }
        }
    }
    function stage(file: File) {
        if (!file.size || file.size > BROWSER_FILE_LIMIT) {
            setError(zh ? '请选择不超过 8 MiB 的非空文件。' : 'Choose a non-empty file up to 8 MiB.');
            return;
        }
        void run(async () => {
            const transfer = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
            for (let offset = 0; offset < file.size; offset += BROWSER_CHUNK) {
                const bytes = new Uint8Array(await file.slice(offset, offset + BROWSER_CHUNK).arrayBuffer());
                if (!active.current) return;
                let raw = '';
                for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
                const next = await send({ op: 'stage', code, file: file.name, size: file.size, transfer, offset, data: btoa(raw) });
                if (next.phase !== 'connected' || next.code !== code) throw Error('Disconnected');
                setProgress(Math.ceil((offset + bytes.length) * 100 / file.size));
            }
        });
    }
    const busy = progress !== undefined;
    const clear = zh ? '移除文件' : 'Remove file';
    if (!visible) return null;
    return <div className="browser-files">
        <input hidden type="file" ref={input} onChange={e => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = '';
            if (file) stage(file);
        }} />
        <div>
            <Button size="sm" disabled={busy} leftIcon={<Upload size={14}/>} onClick={() => input.current?.click()}>
                {zh ? '选择文件' : 'Choose file'}
            </Button>
            <span role="status" title={status.staged}>{error || (busy ? progress + '%' : status.staged ||
                (zh ? '供 Agent 上传一次，最大 8 MiB' : 'One upload, up to 8 MiB'))}</span>
            {status.staged && <Button size="sm" variant="ghost" disabled={busy} aria-label={clear} title={clear}
                onClick={() => void run(async () => { await send({ op: 'clear', code }); })}><X size={14}/></Button>}
        </div>
        {status.saved && <div>
            <Button size="sm" disabled={busy} leftIcon={<Download size={14}/>}
                onClick={() => void run(async () => { await send({ op: 'show', code, file: status.saved! }); })}>
                {zh ? '查看结果' : 'Open result'}
            </Button>
            <span title={status.saved}>{status.saved}</span>
        </div>}
    </div>;
}
