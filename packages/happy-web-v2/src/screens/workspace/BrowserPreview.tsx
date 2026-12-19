import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, ExternalLink, Globe, Monitor, RefreshCw, Smartphone } from 'lucide-react';
import { BROWSER_STORE_URL } from '@slopus/happy-wire';
import { useTranslation } from '@/i18n/useTranslation';
import { browserAddress, type PreviewRequest } from './browserAddress';
import './browserPreview.css';

// Only explicit navigations, never the contents or internal history of a foreign frame.
const addresses = new Map<string, string>();
type Props = {
  identity: string;
  request?: PreviewRequest;
  onHandled?: () => void;
  onBrowser?: () => void;
};

export function BrowserPreview(props: Props) {
  return <Preview key={props.identity} {...props} />;
}

function Preview({ identity, request, onHandled, onBrowser }: Props) {
  const { lang } = useTranslation();
  const zh = lang.startsWith('zh');
  const [address, setAddress] = useState(() => addresses.get(identity) ?? '');
  const [history, setHistory] = useState(() => address ? [address] : []);
  const [index, setIndex] = useState(0);
  const url = history[index];
  const [error, setError] = useState(false);
  const [state, setState] = useState<'loading' | 'slow' | 'ready'>(url ? 'loading' : 'ready');
  const [generation, setGeneration] = useState(0);
  const [phone, setPhone] = useState(false);

  useEffect(() => {
    if (state !== 'loading') return;
    const timer = window.setTimeout(() => setState('slow'), 12000);
    return () => window.clearTimeout(timer);
  }, [state, generation]);

  const navigate = useCallback((raw: string, target?: number) => {
    const next = browserAddress(raw, window.location.origin);
    if (!next) { setError(true); return; }
    if (target !== undefined) {
      setIndex(target);
    } else if (next !== url) {
      const entries = [...history.slice(0, index + 1), next].slice(-30);
      setHistory(entries);
      setIndex(entries.length - 1);
    }
    setAddress(next);
    setError(false);
    setState('loading');
    setGeneration(n => n + 1);
    addresses.delete(identity);
    addresses.set(identity, next);
    if (addresses.size > 100) addresses.delete(addresses.keys().next().value!);
  }, [history, identity, index, url]);

  const consumed = useRef<PreviewRequest | undefined>(undefined);
  useEffect(() => {
    if (!request || request === consumed.current) return;
    consumed.current = request;
    navigate(request.url);
    onHandled?.();
  }, [request, navigate, onHandled]);

  const label = (en: string, cn: string) => ({ title: zh ? cn : en, 'aria-label': zh ? cn : en });
  const install = <a href={BROWSER_STORE_URL} target="_blank" rel="noopener noreferrer">
    {zh ? '安装 Chrome 扩展' : 'Install Chrome extension'}
  </a>;
  const connect = onBrowser
    ? <button type="button" onClick={onBrowser}>{zh ? '连接浏览器' : 'Connect browser'}</button>
    : <a href={import.meta.env.BASE_URL + 'docs/browser'} target="_blank" rel="noopener noreferrer">
        {zh ? '如何在个人会话中连接' : 'How to connect in a personal chat'}
      </a>;
  return <div className="browser-preview">
    <form className="browser-preview-toolbar" onSubmit={event => { event.preventDefault(); navigate(address); }}>
      <input aria-label={zh ? '预览网址' : 'Preview URL'} placeholder="https://example.com" type="text"
        inputMode="url" autoCapitalize="none" autoComplete="off" spellCheck={false} value={address}
        onChange={event => { setAddress(event.target.value); setError(false); }} />
      <button type="submit" {...label('Open or reload page', '打开或刷新网页')}>
        {url && address === url ? <RefreshCw size={15} /> : <ArrowRight size={16} />}
      </button>
      {url && <a href={url} target="_blank" rel="noopener noreferrer" {...label('Open in a new window', '在新窗口打开')}><ExternalLink size={15} /></a>}
    </form>
    {error && <p role="alert" className="browser-preview-error">{zh
      ? '请输入不含账号密码的 HTTP 或 HTTPS 网址，不能嵌入当前应用。'
      : 'Enter an HTTP or HTTPS URL without credentials. This app cannot embed itself.'}</p>}
    {url ? <>
      <div className="browser-preview-toolbar browser-preview-nav">
        <button type="button" disabled={!index} onClick={() => navigate(history[index - 1], index - 1)}
          {...label('Previous preview', '上一个预览')}><ArrowLeft size={16} /></button>
        <button type="button" disabled={index >= history.length - 1} onClick={() => navigate(history[index + 1], index + 1)}
          {...label('Next preview', '下一个预览')}><ArrowRight size={16} /></button>
        <button type="button" aria-pressed={phone} onClick={() => setPhone(v => !v)}
          {...label('Phone width', '手机宽度')}>{phone ? <Monitor size={16} /> : <Smartphone size={16} />}</button>
        <span className="browser-preview-actions">{connect}</span>
      </div>
      <iframe key={generation} src={url} data-phone={phone} title={zh ? '网页预览' : 'Web preview'}
        sandbox="allow-scripts allow-forms allow-same-origin allow-popups allow-downloads" referrerPolicy="no-referrer"
        onLoad={() => setState('ready')} onError={() => setState('slow')} />
      <div className="browser-preview-status" role="status">
        {state === 'loading' ? (zh ? '正在加载网页…' : 'Loading page…')
          : state === 'slow' ? (zh ? '加载较慢，请刷新或在新窗口打开。' : 'Taking a while. Reload or open in a new window.')
          : (zh ? '无法显示或登录？请在新窗口打开。' : 'Page or sign-in blocked? Open in a new window.')}
      </div>
    </> : <div className="browser-preview-empty">
      <Globe size={28} aria-hidden />
      <h2>{zh ? '在工作区预览网页' : 'Preview a page in your workspace'}</h2>
      <p>{zh ? '输入当前设备能访问的网址。远程服务请用转发后的地址，localhost 指当前设备。'
        : 'Enter a URL this device can reach. Use a forwarded URL for remote services. Localhost means this device.'}</p>
      <p>{zh ? '预览无需安装，Agent 看不到这里的页面。需要 Agent 操作网页时，先在电脑上安装扩展，再到「设置 → 浏览器」配对。'
        : 'Preview works without an extension. The agent cannot see this page. To let the agent interact with websites, install the extension and pair your computer in Settings → Browser.'}</p>
      <div className="browser-preview-actions">{install}{connect}</div>
    </div>}
  </div>;
}
