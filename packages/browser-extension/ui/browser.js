// No persistent pairing token. Every new session needs a gesture on this page.
const zh = navigator.language.startsWith('zh');
const t = (a, b) => zh ? a : b;
document.documentElement.lang = zh ? 'zh' : 'en';
const $ = selector => document.querySelector(selector);
const list = $('section');
let keepAlive, deadline;
function clearPending() {
    clearInterval(keepAlive);
    clearTimeout(deadline);
}
const note = $('#note');
const send = async (type, fields = {}) => {
    const reply = await chrome.runtime.sendMessage({ type, ...fields });
    if (!reply?.success) throw new Error(type);
    return reply;
};
function failed() {
    clearPending();
    $('footer').hidden = true;
    list.replaceChildren();
    const dismiss = document.createElement('button');
    dismiss.textContent = t('关闭', 'Close');
    dismiss.onclick = () => window.close();
    list.append(dismiss);
    note.textContent = t('连接已失效。请关闭此页，从会话重新连接。', 'Connection expired. Close this tab and reconnect from the chat.');
}
function row(tag, title, detail) {
    const el = document.createElement(tag);
    const text = document.createElement('span');
    const name = document.createElement('b');
    const sub = document.createElement('small');
    name.textContent = title;
    sub.textContent = detail;
    text.append(name, sub);
    el.append(text);
    list.append(el);
    return el;
}
async function connect() {
    const params = new URLSearchParams(location.hash.slice(1));
    const relay = params.get('relay') ?? '';
    const code = params.get('code') ?? '';
    history.replaceState(null, '', location.pathname);
    if (!/^ws:\/\/127\.0\.0\.1:\d{1,5}\/browser\/[a-f0-9]{64}$/.test(relay) || !/^[A-F0-9]{8}$/.test(code)) return failed();
    const clientName = 'Very Happy · ' + code;
    $('h1').textContent = t('允许会话控制哪些标签页？', 'Which tabs can this chat control?');
    note.textContent = t('请核对会话中的连接码 ', 'Check the code in your chat: ') + code +
        t('。仅在可信会话中授权。Agent 可读取、截图和操作所选页面及其打开的新标签页和弹窗，结果可能出现在对话中。', '. Only approve trusted chats. The agent can read, capture and interact with selected tabs and any tabs or popups they open. Results may appear in the chat.');
    await send('connectionRequested', { mcpRelayUrl: relay });
    keepAlive = setInterval(() => send('keepalive').catch(failed), 20000);
    deadline = setTimeout(() => window.close(), 90000);
    const { tabs } = await send('getCandidates');
    const selected = new Map();
    const allow = $('#allow');
    const refresh = () => {
        allow.textContent = selected.size ? t('授权所选标签页', 'Allow selected tabs') : t('仅新建空白页', 'Allow a new blank tab');
    };
    for (const tab of tabs) {
        if (!/^https?:\/\//.test(tab.url) || tab.incognito) continue;
        const label = row('label', tab.title, new URL(tab.url).origin);
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.onchange = () => {
            if (box.checked) selected.set(tab.id, tab.url);
            else selected.delete(tab.id);
            refresh();
        };
        label.prepend(box);
    }
    refresh();
    $('#cancel').textContent = t('取消', 'Cancel');
    $('#cancel').onclick = () => window.close();
    allow.onclick = async () => {
        allow.disabled = true;
        try {
            for (const [id, url] of selected) {
                const current = await chrome.tabs.get(id);
                if (current.url !== url || current.pendingUrl) throw new Error('Tab changed');
            }
            await send('connect', {
                selection: { tabIds: [...selected.keys()], approvedUrls: Object.fromEntries(selected) },
                options: { protocolVersion: 3, clientName, tabGroup: {title: clientName, color: 'cyan'},
                    background: false, closeTabsOnDisconnect: false },
            });
        } catch { failed(); }
        finally { clearPending(); }
    };
    $('footer').hidden = false;
}
async function manage() {
    $('h1').textContent = t('已连接的会话', 'Connected chats');
    const { sessions } = await send('getStatus');
    // A child can navigate to an internal page, which the agent cannot control.
    const pages = new Set((await chrome.tabs.query({})).filter(tab => /^(https?:\/\/|about:blank$)/i.test(tab.url ?? '')).map(tab => tab.id));
    note.textContent = sessions.length
        ? t('接管会立即断开控制，保留已打开的网页。', 'Take over to disconnect the agent and keep your tabs open.')
        : t('暂无连接。在 Very Happy 会话的「⋯」菜单中选择「浏览器」。', 'No connections. Choose Browser from the chat’s ••• menu in Very Happy.');
    list.replaceChildren();
    for (const session of sessions) {
        const count = session.tabIds.filter(id => pages.has(id)).length;
        const article = row('article', session.clientName, count + t(' 个标签页', count === 1 ? ' tab' : ' tabs'));
        const button = document.createElement('button');
        button.textContent = t('我来接管', 'Take over');
        button.onclick = () => send('disconnect', {sessionId: session.id}).then(manage).catch(failed);
        article.append(button);
    }
}
if (location.pathname === '/connect.html') connect().catch(failed);
else {
    const refresh = () => manage().catch(failed);
    refresh();
    chrome.tabs.onRemoved.addListener(refresh);
    chrome.tabs.onUpdated.addListener(refresh);
    window.addEventListener('focus', refresh);
}
