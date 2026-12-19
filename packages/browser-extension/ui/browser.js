import { rules, setRule, site } from './sites.js';

// This profile stores only a public verification key and the owner's site rules.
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

function renderTabs(tabs, selected, prefs) {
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
        $('#remember-row').hidden = ![...selected.values()].some(url => !prefs.has(site(url)));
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
        box.disabled = prefs.get(url.origin) === 'block' || !site(tab.url);
        const text = element('span');
        const name = element('b', tab.title || url.hostname);
        name.dir = 'auto';
        const location = element('small', (box.disabled ? t('已禁止 · ', 'Blocked · ') : '') + address);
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

// A launch URL, even one copied from Chrome history, never proves desktop
// identity. Verify a new challenge bound to this specific local connection.
async function verifyDesktop(device, mode, relay, code, approve) {
    const bytes = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
    const socket = new WebSocket(relay, 'very-happy-pair-v1');
    const timeout = setTimeout(() => socket.close(), 8000);
    try {
        const waitFor = name => new Promise((resolve, reject) => {
            socket['on' + name] = resolve;
            socket.onerror = socket.onclose = () => reject(new Error('Pairing unavailable'));
        });
        await waitFor('open');
        if (mode === 'open' && (await chrome.storage.local.get('pairedDevice')).pairedDevice !== device) {
            socket.send('unpaired');
            throw new Error('Device not paired');
        }
        const key = await crypto.subtle.importKey('spki', bytes(device), 'Ed25519', false, ['verify']);
        const nonce = Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, '0')).join('');
        const proof = waitFor('message');
        socket.send(nonce);
        const message = new TextEncoder().encode(JSON.stringify(['very-happy-browser-v1', mode, relay, code, nonce]));
        if (!await crypto.subtle.verify('Ed25519', key, bytes((await proof).data), message))
            throw new Error('Device proof rejected');
        if (approve) await approve();
        const done = waitFor('message');
        socket.send('confirmed');
        if ((await done).data !== 'ok') throw new Error('Connection ended');
    } finally {
        clearTimeout(timeout);
        socket.close();
    }
}

async function pairComputer(device, relay, code) {
    heading(t('配对这台电脑', 'Pair this computer'));
    const instruction = element('div');
    instruction.append(element('b', t('核对设置里的配对码', 'Match the code in Settings')),
        element('small', t('只确认你刚刚发起的配对。', 'Continue only if you requested this pairing.')));
    note.append(instruction, connectionCode(code));
    const prefs = await rules();
    const origins = new Set((await chrome.tabs.query({})).filter(tab => !tab.incognito).map(tab => site(tab.url)).filter(Boolean));
    const selected = new Set();
    $('#tabs-label').textContent = t('允许访问的站点', 'Allowed sites');
    $('#count').textContent = t('可在扩展中更改', 'Edit from the toolbar');
    $('#search').hidden = true;
    for (const url of origins) {
        if (prefs.get(url) === 'block') continue;
        const label = element('label');
        const box = element('input');
        box.type = 'checkbox';
        box.checked = box.disabled = prefs.get(url) === 'allow';
        box.onchange = () => box.checked ? selected.add(url) : selected.delete(url);
        label.append(box, element('span', url));
        list.append(label);
    }
    if (!list.childElementCount) {
        $('#empty').hidden = false;
        $('#empty').textContent = t('可稍后从工具栏添加站点。', 'Add sites from the extension toolbar later.');
    }
    $('.privacy span').textContent = t(
        '个人会话需要时可自动打开新标签页，访问已允许和本次勾选的站点，沿用登录态。不会接管现有页。网页内容和操作结果可发送给会话及模型。可在扩展里取消配对。',
        'Personal chats can automatically open new tabs on allowed and newly selected sites, using your sign-ins. Existing tabs stay private. Page data and results can reach the chat and model. Unpair from the toolbar.');
    const expire = setTimeout(() => window.close(), 90000);
    $('#cancel').textContent = t('取消', 'Cancel');
    $('#cancel').onclick = () => window.close();
    const allow = $('#allow');
    allow.textContent = t('确认配对', 'Confirm pairing');
    allow.onclick = async () => {
        allow.disabled = true;
        picker.inert = true;
        try {
            await verifyDesktop(device, 'pair', relay, code, async () => {
                const current = await rules();
                for (const url of selected) if (!current.has(url)) await setRule(url, 'allow');
                await chrome.storage.local.set({ pairedDevice: device });
            });
            clearTimeout(expire);
            window.close();
        } catch {
            clearTimeout(expire);
            picker.hidden = $('footer').hidden = true;
            heading(t('配对未完成', 'Pairing not completed'));
            note.textContent = t('回到浏览器设置重新配对。', 'Return to browser settings and try again.');
            showDismiss();
        }
    };
    picker.hidden = $('footer').hidden = false;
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
    if (params.get('version') !== '2' || !/^ws:\/\/127\.0\.0\.1:\d{1,5}\/browser\/[a-f0-9]{64}$/.test(relay) || !/^[A-F0-9]{8}$/.test(code)) return failed();
    const mode = params.get('mode');
    const device = params.get('device');
    if (mode === 'pair' && device) {
        try { return await pairComputer(device, relay, code); }
        catch { return failed(); }
    }
    if (mode === 'open' && device) {
        heading(t('正在打开专用标签页…', 'Opening a new tab…'));
        try {
            await verifyDesktop(device, 'open', relay, code);
            await send('connectionRequested', { mcpRelayUrl: relay });
            await send('connect', { selection: {tabIds: []}, options: {
                protocolVersion: 3, clientName, pairedDevice: device, tabGroup: {title: clientName, color: 'cyan'},
                background: false, closeTabsOnDisconnect: false,
            } });
        } catch {
            heading(t('需要重新配对', 'Pair again'));
            note.textContent = t('请在 Very Happy 的「设置 → 浏览器」中重新配对。', 'Pair this computer again in Very Happy Settings → Browser.');
            showDismiss();
        }
        return;
    }
    if (mode) return failed();
    heading(t('允许会话操作浏览器？', 'Allow this chat to control your browser?'));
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
        renderTabs(tabs, selected, await rules());
    } catch { return failed(); }

    $('#remember-row span').textContent = t('记住所选站点，允许以后在已授权的标签页中访问', 'Allow these sites in shared tabs on future connections');
    $('.privacy span').textContent = t(
        'Agent 可读取、操作和录制所选页及其弹窗，仅限获准站点。网页内容、截图、操作与诊断信息可经你的中继发给会话和模型，并保留在聊天中。请先关闭敏感内容。',
        'The agent can read, control and record these tabs and their pop-ups on allowed sites. Page content, images, actions and diagnostics may pass through your relay to the session and AI provider and remain in chat. Close sensitive content first.');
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
                selection: { remember: $('#remember').checked, tabIds: [...selected.keys()], approvedUrls: Object.fromEntries(selected) },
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

function manageSites() {
    const origin = $('#origin');
    const result = $('#rule-status');
    $('#sites h2').textContent = t('站点权限', 'Site permissions');
    $('#sites small').textContent = t(
        '允许的站点可在已授权的标签页中打开。禁止后立即停止操作该站点。规则保存在当前浏览器，按协议、域名和端口匹配。',
        'Allowed sites can open in shared tabs. Blocking releases matching tabs immediately. Rules match scheme, host and port in this browser profile.');
    origin.setAttribute('aria-label', t('站点地址', 'Site address'));
    $('button[value=allow]').textContent = t('允许', 'Allow');
    $('button[value=block]').textContent = t('禁止', 'Block');
    const fail = () => { result.textContent = t('未能更新站点权限，请重试。', 'Could not update site permissions. Try again.'); };
    async function render() {
        const prefs = await rules();
        const rows = [...prefs].sort().map(([url, mode]) => {
            const row = element('div');
            const name = element('b', url);
            name.dir = 'ltr';
            name.title = url;
            const label = element('small', mode === 'allow' ? t('允许', 'Allowed') : t('禁止', 'Blocked'));
            const remove = element('button', t('移除', 'Remove'));
            remove.setAttribute('aria-label', remove.textContent + ' ' + url);
            remove.onclick = () => {
                result.textContent = '';
                setRule(url, null).catch(fail);
            };
            row.append(name, label, remove);
            return row;
        });
        $('#rules').replaceChildren(...rows);
    }
    $('#sites form').onsubmit = async event => {
        event.preventDefault();
        const raw = origin.value.trim();
        const url = site(raw.includes('://') ? raw : 'https://' + raw);
        if (!url) {
            result.textContent = t('请输入有效的 HTTP 或 HTTPS 站点。', 'Enter a valid HTTP or HTTPS site.');
            return;
        }
        try {
            await setRule(url, event.submitter.value);
            origin.value = '';
            result.textContent = '';
        } catch { fail(); }
    };
    chrome.storage.local.onChanged.addListener(() => render().catch(fail));
    render().catch(fail);
}

function manage() {
    const pairing = $('#pairing');
    const showPairing = async () => { pairing.hidden = !(await chrome.storage.local.get('pairedDevice')).pairedDevice; };
    $('#pairing span').textContent = t('已配对 · 允许按需开新页', 'Paired · New tabs on demand');
    $('#pairing button').textContent = t('取消配对', 'Unpair');
    $('#pairing button').onclick = () => chrome.storage.local.remove('pairedDevice');
    chrome.storage.local.onChanged.addListener(showPairing);
    void showPairing();
    manageSites();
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
    chrome.runtime.onMessage.addListener(msg => { if (msg.type === 'sessionsChanged') refresh(); });
    chrome.tabs.onRemoved.addListener(refresh);
    chrome.tabs.onUpdated.addListener((_, change) => { if (change.url || change.title || change.groupId !== undefined) refresh(); });
    window.addEventListener('focus', refresh);
}
if (picker) void connect();
else manage();
