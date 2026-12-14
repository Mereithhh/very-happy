import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { LockKeyhole } from 'lucide-react';
import { Button, Checkbox, Input, Summary } from '@/ui';
import { Modal } from '@/modal';
import { codeQuery, gitLabOrigin, defaultGitLab, loadPreview, type Preview } from './reference';
import './codeLookup.css';

const eventName = 'vh-code-lookup';
function listen(fn: () => void) {
    window.addEventListener(eventName, fn);
    window.addEventListener('storage', fn);
    return () => {
        window.removeEventListener(eventName, fn);
        window.removeEventListener('storage', fn);
    };
}

function useEnabled(account?: string | null) {
    const key = 'vh.code-lookup:' + account;
    const read = () => {
        try { return localStorage.getItem(key) !== 'off'; } catch { return true; }
    };
    const enabled = useSyncExternalStore(listen, read, () => true);
    return { enabled, set: (value: boolean) => {
        try { localStorage.setItem(key, value ? 'on' : 'off'); } catch { return; }
        window.dispatchEvent(new Event(eventName));
    } };
}

function useGitLab(account?: string | null) {
    const key = 'vh.gitlab-host:' + account;
    const read = () => {
        if (!account) return defaultGitLab;
        try {
            const site = localStorage.getItem(key);
            return site === null ? defaultGitLab : gitLabOrigin(site);
        } catch { return defaultGitLab; }
    };
    const site = useSyncExternalStore(listen, read, () => defaultGitLab);
    return { site, set: (value: string) => {
        if (!account || (value && !gitLabOrigin(value))) return false;
        try { localStorage.setItem(key, gitLabOrigin(value)); } catch { return false; }
        window.dispatchEvent(new Event(eventName));
        return true;
    } };
}

function GitLabSetting({ zh, preference, choose }: {
    zh: boolean; preference: ReturnType<typeof useGitLab>; choose?: boolean;
}) {
    const input = useRef<HTMLInputElement>(null);
    const [error, setError] = useState(false);
    const details = useRef<HTMLDetailsElement>(null);
    const save = (site: string) => {
        if (!preference.set(site)) { setError(true); return; }
        setError(false);
        if (details.current) details.current.open = false;
    };
    const saveInput = () => {
        const site = input.current?.value.trim();
        if (site) save(site);
        else setError(true);
    };
    return <details ref={details} open={choose || undefined}>
        <Summary>{zh ? '选择 GitLab 站点' : 'Choose GitLab site'}{preference.site && ' · ' + new URL(preference.site).host}</Summary>
        <Input ref={input} label={zh ? '输入你信任的 GitLab 地址' : 'Enter your trusted GitLab address'}
            placeholder="https://gitlab.example.com" autoComplete="off" spellCheck={false}
            onKeyDown={e => {
                e.stopPropagation();
                if (e.key === 'Enter') { e.preventDefault(); saveInput(); }
            }} />
        <div className="vh-code-line">
            <Button size="sm" onClick={saveInput}>{zh ? '保存站点' : 'Save site'}</Button>
            <Button size="sm" variant="ghost" onClick={() => save('https://gitlab.com')}>{zh ? '使用 GitLab.com' : 'Use GitLab.com'}</Button>
            {preference.site && <Button size="sm" variant="ghost" onClick={() => save('')}>{zh ? '忘记站点' : 'Forget site'}</Button>}
        </div>
        {error && <span role="alert">{zh ? '无法保存。请确认已登录并填写 HTTPS 域名，不含项目路径。' : 'Sign in and enter an HTTPS origin without a project path.'}</span>}
    </details>;
}

export function LookupSetting({ account, zh }: { account?: string | null; zh: boolean }) {
    const { enabled, set } = useEnabled(account);
    const preference = useGitLab(account);
    return <><Checkbox checked={enabled} onCheckedChange={set}>
        {zh ? '在此设备上启用 GitHub / GitLab 私人查询' : 'Private GitHub / GitLab lookups on this device'}
    </Checkbox>
        {enabled && <GitLabSetting key={JSON.stringify([account, preference.site])} zh={zh} preference={preference} />}
    </>;
}

function status(value: string, zh: boolean) {
    const labels: Record<string, string> = { opened: '开放', open: '开放', closed: '已关闭', draft: '草稿',
        merged: '已合并', failed: '失败', running: '运行中', success: '通过', passed: '通过', pending: '等待中', unknown: '未知' };
    return zh ? labels[value] ?? value : value;
}

// Nothing from this panel is appended to the outgoing message, model context or persisted draft.
export function useCodeLookup(text: string, zh: boolean, account: string | null | undefined, scope: string, clear: () => void) {
    const { enabled } = useEnabled(account);
    const preference = useGitLab(account);
    const { site } = preference;
    const query = useMemo(() => codeQuery(text, !enabled, site), [text, enabled, site]);
    const ref = query?.reference;
    const binding = JSON.stringify([account, scope, site]);
    const identity = JSON.stringify([binding, ref?.url, enabled]);
    const [result, setResult] = useState<{ key: string; preview?: Preview; error?: string; at: number }>();
    const [loading, setLoading] = useState(false);
    const [auth, setAuth] = useState(false);
    const [watch, setWatch] = useState(false);
    const [shared, setShared] = useState('');
    const [connected, setConnected] = useState('');
    const token = useRef<{ key: string; value: string } | undefined>(undefined);
    const password = useRef<HTMLInputElement>(null);
    const controller = useRef<AbortController | undefined>(undefined);
    const loginKey = JSON.stringify([binding, ref?.origin]);
    const active = result?.key === identity ? result : null;
    const preview = active?.preview;
    const shareKey = JSON.stringify([binding, text]);
    const intercept = !!query && shared !== shareKey;
    const reset = () => {
        controller.current?.abort();
        controller.current = undefined;
        setResult(undefined);
        setAuth(false);
        setLoading(false);
    };
    const forget = () => {
        reset();
        setWatch(false);
        token.current = undefined;
        setConnected('');
    };
    useEffect(() => {
        forget();
        return () => { controller.current?.abort(); token.current = undefined; };
    }, [binding, enabled]);
    useEffect(() => {
        reset();
        setWatch(false);
        return () => controller.current?.abort();
    }, [identity]);
    useEffect(() => { setShared(''); }, [shareKey]);

    const lookup = async () => {
        if (!enabled || !ref || !intercept || loading) return;
        controller.current?.abort();
        const request = new AbortController();
        controller.current = request;
        const timeout = window.setTimeout(() => request.abort(), 12000);
        setLoading(true);
        const input = password.current?.value.trim();
        if (input && password.current) {
            password.current.value = '';
            token.current = { key: loginKey, value: input };
            setConnected(loginKey);
        }
        try {
            const preview = await loadPreview(ref, token.current?.key === loginKey ? token.current.value : '', request.signal, site);
            if (request === controller.current && !request.signal.aborted) {
                setResult({ key: identity, preview, at: Date.now() });
                setAuth(false);
            }
        } catch (error) {
            if (request !== controller.current) return;
            const reason = error instanceof Error ? error.message : '';
            setWatch(false);
            if (reason === 'access') {
                setAuth(true);
                token.current = undefined;
                setConnected('');
            }
            const message = reason === 'access' ? (zh ? '无法读取。请核对链接或连接有权限的账号。' : 'Check the link or connect an authorized account.')
                : reason === 'file' ? (zh ? '此文件无法预览，请在仓库打开。' : 'Open this file in the repository.')
                : reason === 'rate' ? (zh ? '查询频繁，请稍后再试。' : 'Rate limited. Retry later.')
                : (zh ? '读取失败，请检查网络和实例的跨域设置。' : 'Check network and instance CORS settings.');
            setResult({ key: identity, error: message, at: Date.now() });
        } finally {
            window.clearTimeout(timeout);
            if (request === controller.current) setLoading(false);
        }
    };
    const run = useRef(lookup);
    run.current = lookup;
    useEffect(() => {
        if (!ref || !intercept) return;
        const visibility = () => {
            if (document.hidden) {
                controller.current?.abort();
                controller.current = undefined;
                setLoading(false);
                setResult(undefined);
            } else if (watch) void run.current();
        };
        document.addEventListener('visibilitychange', visibility);
        const timer = window.setInterval(() => {
            if (document.hidden) return;
            if (watch) void run.current();
            else setResult(old => old && Date.now() - old.at >= 60000 ? undefined : old);
        }, 60000);
        return () => { document.removeEventListener('visibilitychange', visibility); window.clearInterval(timer); };
    }, [identity, intercept, watch]);

    const original = async () => {
        if (await Modal.confirm(zh ? '改为发送原文？' : 'Send the original text instead?',
            zh ? '下次发送时，原文和仓库路径会发给对话中的人或 Bot。查询结果和令牌不会发送。'
                : 'Your next send will share the draft and repository path with the conversation or Bot. Results and credentials stay private.')) {
            reset();
            setWatch(false);
            setShared(shareKey);
        }
    };
    const hint = query?.platform === 'GitHub' ? '@GitHub owner/repo#123' : '@GitLab group/project!123';
    const panel = intercept && query ? <div className="vh-code-lookup" data-code-lookup={query.platform}>
        <div className="vh-code-line">
            <LockKeyhole size={13} aria-hidden />
            <strong>{query.platform}</strong>
            <span>{!enabled ? (zh ? '查询已关闭' : 'Lookup disabled') : zh ? '仅自己可见' : 'Only you'}</span>
            {ref && enabled && <Button size="sm" loading={loading} onClick={() => void lookup()}>
                {preview ? (zh ? '刷新' : 'Refresh') : (zh ? '查询' : 'Look up')}</Button>}
            <Button size="sm" variant="ghost" onClick={clear}>{zh ? '清除' : 'Clear'}</Button>
        </div>
        {enabled && query.platform === 'GitLab' && <GitLabSetting key={binding} zh={zh} preference={preference}
            choose={!site && !ref} />}
        {!enabled ? <span>{zh ? '可在待办的「更多功能」启用。要发送原文请先移除平台提及。' : 'Enable in Todos → More features or remove the provider mention to share text.'}</span>
            : !ref ? <span>{query.unsupported ? (zh ? '平台或实例不匹配，未发送。' : 'Provider or instance mismatch. Nothing sent.')
                : (zh ? '粘贴 PR、MR、Issue 或文件链接，或输入 ' : 'Paste a PR, MR, issue or file URL, or type ') + hint}</span>
            : <>
                <span>{new URL(ref.origin).host} · {ref.project} {ref.kind === 'file' ? ref.path : (ref.kind === 'merge' ? '!' : '#') + ref.id}</span>
                {active?.error && <span role="alert">{active.error}</span>}
                {preview && <div aria-live="polite">
                    <strong>{preview.title}</strong>
                    <div>{status(preview.state, zh)}{preview.ci && ' · CI ' + status(preview.ci, zh)}
                        {' · '}{zh ? '查于 ' : 'Checked '}{new Date(active.at).toLocaleTimeString(zh ? 'zh-CN' : 'en-GB', { timeZone: 'Asia/Singapore' })} SGT</div>
                    {preview.reviews && <div>{preview.reviews === 'unknown'
                        ? (zh ? '评审信息不可用' : 'Reviews unavailable')
                        : <>
                            {zh ? '赞同 ' : 'Approvals '}{preview.reviews.approved}
                            {preview.reviews.changes !== undefined && (zh ? ' · 要求修改 ' : ' · Changes requested ') + preview.reviews.changes}
                            {preview.reviews.remaining !== undefined && (zh ? ' · 还需批准 ' : ' · Approvals needed ') + preview.reviews.remaining}
                        </>}</div>}
                    {preview.text && <pre>{preview.text}</pre>}
                </div>}
                {auth && <Input key={identity} ref={password} type="password" autoComplete="off" spellCheck={false}
                    label={(zh ? '个人只读令牌，仅发给 ' : 'Personal read-only token for ') + (ref.platform === 'GitHub' ? 'api.github.com' : new URL(ref.origin).host)}
                    hint={zh ? '仅在当前对话内存中使用，填好后点查询。' : 'In memory for this conversation. Press Look up to use.'}
                    onKeyDown={e => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); void lookup(); } }} />}
                <div className="vh-code-line">
                    <a href={ref.url} target="_blank" rel="noreferrer">{zh ? '打开原文' : 'Open source'}</a>
                    {preview && ref.kind !== 'file' && <Button size="sm" variant="ghost" aria-pressed={watch} onClick={() => setWatch(!watch)}>
                        {watch ? (zh ? '停止刷新' : 'Stop refreshing') : (zh ? '每分钟刷新' : 'Refresh every minute')}</Button>}
                    {connected === loginKey ? <Button variant="ghost" size="sm" onClick={forget}>{zh ? '断开连接' : 'Disconnect'}</Button>
                        : !auth && <Button variant="ghost" size="sm" onClick={() => setAuth(true)}>{zh ? '连接私库' : 'Connect'}</Button>}
                </div>
            </>}
        {!/@(?:github|gitlab)\b/i.test(text) && <div><Button variant="ghost" size="sm" onClick={() => void original()}>
            {zh ? '改为发送原文' : 'Send original instead'}</Button></div>}
    </div> : null;
    return { panel, intercept, lookup, enabled, canLookup: enabled && !!ref && !loading };
}
