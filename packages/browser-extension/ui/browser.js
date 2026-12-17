// No persistent pairing token. Every new session needs a gesture on this page.
const zh = navigator.language.startsWith('zh');
const t = (a, b) => zh ? a : b;
document.documentElement.lang = zh ? 'zh' : 'en';
const $ = selector => document.querySelector(selector);
const list = $('section');
const note = $('#note');
const picker = $('#picker');
const send = async (type, fields = {}) => {
    const reply = await chrome.runtime.sendMessage({ type, ...fields });
    if (!reply?.success) throw new Error(type);
    return reply;
};

function element(tag, text) {
    const el = document.createElement(tag);
    if (text) el.textContent = text;
    return el;
}

// Keep both groups in one copyable string. Never render the relay URL.
function connectionCode(value) {
    const code = element('code');
    code.append(element('span', value.slice(0, 4)), value.slice(4));
    return code;
}

function heading(title) {
    $('h1').textContent = title;
    document.title = title + ' · Very Happy Browser';
}

function showDismiss() {
    const button = $('.dismiss');
    button.hidden = false;
    button.textContent = t('关闭', 'Close');
    button.onclick = () => window.close();
}

function renderTabs(tabs, selected) {
    const search = $('#search');
    const count = $('#count');
    const empty = $('#empty');
    const rows = [];
    $('#tabs-label').textContent = t('选择标签页', 'Choose tabs');
    const refresh = () => {
        const term = search.value.trim().toLowerCase();
        let visible = 0;
        for (const { label, id, keywords } of rows) {
            // Never let a filter hide a tab the user is about to grant.
            label.hidden = !selected.has(id) && !keywords.includes(term);
            if (!label.hidden) visible++;
        }
        empty.hidden = !!visible;
        empty.textContent = rows.length
            ? t('没有匹配的标签页', 'No matching tabs')
            : t('没有可选的网页。可以授权一个新的空白页。', 'No shareable pages. You can allow a new blank tab.');
        const n = selected.size;
        count.textContent = n ? t('已选 ' + n + ' 个', n + ' selected') : '';
        $('#allow').textContent = n ? t('授权所选标签页', 'Allow selected tabs') : t('仅授权新空白页', 'Allow a new blank tab');
    };
    for (const tab of tabs) {
        if (!/^https?:\/\//.test(tab.url) || tab.incognito) continue;
        const url = new URL(tab.url);
        const address = url.origin + (url.pathname === '/' ? '' : url.pathname);
        const label = element('label');
        const box = element('input');
        box.type = 'checkbox';
        const text = element('span');
        const name = element('b', tab.title || url.hostname);
        name.dir = 'auto';
        const location = element('small', address);
        location.dir = 'ltr';
        text.append(name, location);
        label.title = address;
        label.append(box, text);
        list.append(label);
        rows.push({ label, id: tab.id, keywords: (name.textContent + ' ' + address).toLowerCase() });
        box.onchange = () => {
            if (box.checked) selected.set(tab.id, tab.url);
            else selected.delete(tab.id);
            refresh();
        };
    }
    search.hidden = rows.length <= 5;
    search.placeholder = t('搜索标题或网址', 'Search titles or addresses');
    search.setAttribute('aria-label', search.placeholder);
    search.oninput = refresh;
    refresh();
}

async function connect() {
    const params = new URLSearchParams(location.hash.slice(1));
    const relay = params.get('relay') ?? '';
    const code = params.get('code') ?? '';
    history.replaceState(null, '', location.pathname);
    const clientName = 'Very Happy · ' + code;
    let keepAlive, deadline;
    function clearPending() {
        clearInterval(keepAlive);
        clearTimeout(deadline);
    }
    function failed() {
        clearPending();
        $('footer').hidden = picker.hidden = true;
        list.replaceChildren();
        heading(t('连接已失效', 'Connection expired'));
        note.replaceChildren(t('关闭此页，回到会话的「浏览器」菜单重新连接。', 'Close this tab and reconnect from the Browser menu in your chat.'));
        showDismiss();
    }
    if (!/^ws:\/\/127\.0\.0\.1:\d{1,5}\/browser\/[a-f0-9]{64}$/.test(relay) || !/^[A-F0-9]{8}$/.test(code)) return failed();
    heading(t('允许会话操作浏览器？', 'Allow this chat to control Chrome?'));
    const instruction = element('div');
    instruction.append(element('b', t('核对连接码', 'Check the connection code')),
        element('small', t('仅当它与会话中的代码一致时才授权。', 'Only continue if this code matches your chat.')));
    note.append(instruction, connectionCode(code));
    const selected = new Map();
    try {
        await send('connectionRequested', { mcpRelayUrl: relay });
        keepAlive = setInterval(() => send('keepalive').catch(failed), 20000);
        deadline = setTimeout(() => window.close(), 90000);
        const { tabs } = await send('getCandidates');
        renderTabs(tabs, selected);
    } catch { return failed(); }

    $('.privacy span').textContent = t(
        'Agent 可读取、截图和操作授权页，以及它们打开的新标签页和弹窗。页面内容可能出现在对话中。',
        'The agent can read, capture and control these tabs and any tabs or pop-ups they open. Page content may appear in the chat.');
    $('#cancel').textContent = t('取消', 'Cancel');
    $('#cancel').onclick = () => window.close();
    const allow = $('#allow');
    allow.onclick = async () => {
        allow.disabled = true;
        picker.inert = true;
        allow.textContent = t('正在连接…', 'Connecting…');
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
    picker.hidden = $('footer').hidden = false;
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && !event.isComposing && !$('#search').value) window.close();
    });
}

function manage() {
    let generation = 0;
    const rows = new Map();
    async function refresh() {
        const current = ++generation;
        try {
            const [{ sessions }, tabs] = await Promise.all([send('getStatus'), chrome.tabs.query({})]);
            if (current !== generation) return;
            $('.dismiss').hidden = true;
            // Keep the same control focused while Chrome updates tab titles in the background.
            for (const [id, row] of rows) {
                if (!sessions.some(session => session.id === id)) {
                    row.remove();
                    rows.delete(id);
                }
            }
            heading(sessions.length ? t('已连接的会话', 'Connected chats') : t('暂无连接', 'No connected chats'));
            note.textContent = sessions.length
                ? t('接管后，Agent 将停止操作，已打开的标签页会保留。', 'Take over to disconnect the agent and keep your tabs open.')
                : t('在 Very Happy 会话中打开「⋯ → 浏览器」，选择这台电脑并连接。', 'In Very Happy, open ••• → Browser in a chat, choose this computer and connect.');
            const pages = new Map(tabs.filter(tab => /^(https?:\/\/|about:blank$)/i.test(tab.url ?? '')).map(tab => [tab.id, tab]));
            for (const session of sessions) {
                const shared = session.tabIds.map(id => pages.get(id)).filter(Boolean);
                const count = shared.length;
                let article = rows.get(session.id);
                if (!article) {
                    article = element('article');
                    const text = element('div');
                    const code = / · ([A-F0-9]{8})$/.exec(session.clientName)?.[1];
                    const title = element('b');
                    title.dir = 'auto';
                    const detail = element('div');
                    detail.append(element('small'), code ? connectionCode(code) : element('span', session.clientName));
                    text.append(title, detail);
                    const button = element('button', t('我来接管', 'Take over'));
                    button.onclick = async () => {
                        button.disabled = true;
                        try {
                            await send('disconnect', { sessionId: session.id });
                            await refresh();
                        } catch {
                            note.textContent = t('未能确认断开。重试接管，或停用扩展。', 'Disconnection unconfirmed. Try again or disable the extension.');
                        } finally { button.disabled = false; }
                    };
                    article.append(text, button);
                    list.append(article);
                    rows.set(session.id, article);
                }
                const title = article.querySelector('b');
                title.textContent = shared[0]?.title || (count ? t('空白页', 'Blank tab') : t('没有可操作的标签页', 'No accessible tabs'));
                title.title = shared.map(tab => tab.title).join('\n');
                article.querySelector('small').textContent = count + t(' 个标签页', count === 1 ? ' tab' : ' tabs');
            }
        } catch {
            if (current !== generation) return;
            heading(t('无法确认连接状态', 'Connection status unavailable'));
            note.textContent = t('重新打开扩展以查看连接。', 'Reopen the extension to check your connections.');
            showDismiss();
        }
    }
    refresh();
    chrome.tabs.onRemoved.addListener(refresh);
    chrome.tabs.onUpdated.addListener((_, change) => { if (change.url || change.title || change.groupId !== undefined) refresh(); });
    window.addEventListener('focus', refresh);
}
if (picker) void connect();
else manage();
