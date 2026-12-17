import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { strict as assert } from 'node:assert';
import { fileURLToPath } from 'node:url';
import { fork } from 'node:child_process';
import { once, EventEmitter } from 'node:events';
import { io } from 'socket.io-client';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { BROWSER_CAPABILITY, BROWSER_CONTROL, BROWSER_LEASE } from '../happy-wire/src/browserControl';
import { EXTENSION_ID } from '../happy-cli/src/browser/extensionId';

const profile = process.env.VH_TMP_PROFILE;
if (!profile || !process.env.VH_CHROME_PATH) throw Error('Use a disposable profile and launcher');
const dist = fileURLToPath(new URL('./dist', import.meta.url));
const fixture = createServer((req, res) => {
    res.setHeader('content-type','text/html');
    res.end('<title>'+ (req.url === '/test' ? 'VH sample' : 'Private tab') +'</title><input aria-label="Name"><button onclick="this.textContent=document.querySelector(\'input\').value">Test</button>');
});
await new Promise<void>(r => fixture.listen(0, '127.0.0.1', r));
const origin = 'http://127.0.0.1:' + (fixture.address() as {port:number}).port;
const relay = fork(fileURLToPath(new URL('smokeRelay.mts',import.meta.url)), [], {
    cwd: fileURLToPath(new URL('../happy-server',import.meta.url)), execArgv:['--import','tsx'],
});
const [port] = await Promise.race([once(relay, 'message'), once(relay,'exit').then(() => { throw Error('Relay exited'); })]);
const endpoint = process.env.HAPPY_SERVER_URL = 'http://127.0.0.1:' + port;
const { BrowserLeases } = await import('../happy-cli/src/browser/leases');
const { browserRpc } = await import('../happy-cli/src/browser/session');
const { startHappyServer } = await import('../happy-cli/src/claude/utils/startHappyServer');
const { createRpcHandlerManager } = await import('../happy-cli/src/api/rpc/RpcHandlerManager');
const { encrypt, decrypt, getRandomBytes, encodeBase64, decodeBase64 } = await import('../happy-cli/src/api/encryption');
const key = getRandomBytes(32);
const manager = (scopePrefix:string) => createRpcHandlerManager({scopePrefix,encryptionKey:key,encryptionVariant:'dataKey'});
const leases = new BrowserLeases();
const machine = manager('desktop');
const chat = manager('chat');
machine.registerPlainHandler(BROWSER_LEASE, x => leases.handle(x));
const session = Object.assign(new EventEmitter(), {
    sessionId:'chat', rpcHandlerManager:chat,
    callBrowserMachine: (id,req) => browserRpc('fixture',id,req),
    getMetadata: () => ({ flavor:'codex',path:profile }), updateMetadata: () => {},
});
for (const mcpProfile of ['none', 'minimal'] as const) {
    let metadata = { capabilities: [BROWSER_CAPABILITY] };
    const restricted = await startHappyServer(Object.assign(new EventEmitter(), {
        sessionId: 'restricted', callBrowserMachine: session.callBrowserMachine,
        rpcHandlerManager: {
            registerHandler(name: string) { assert.notEqual(name, BROWSER_CONTROL); },
            unregisterHandler() {},
        },
        getMetadata: () => metadata,
        updateMetadata(update: (m: typeof metadata) => typeof metadata) { metadata = update(metadata); },
    }) as unknown as import('../happy-cli/src/api/apiSession').ApiSessionClient, { mcpProfile });
    try { assert.ok(!metadata.capabilities.includes(BROWSER_CAPABILITY)); }
    finally { restricted.stop(); }
}
const mcp = await startHappyServer(session as unknown as import('../happy-cli/src/api/apiSession').ApiSessionClient);
assert.equal((await fetch(new URL('/',mcp.url))).status,403);
assert.equal((await fetch(mcp.url,{headers:{origin:'https://example.invalid'}})).status,403);
const sockets = ['desktop','chat','web'].map(scope => io(endpoint,{path:'/v1/updates',transports:['websocket'],auth:{scope}}));
for (const [i, handler] of [machine,chat].entries()) {
    const socket=sockets[i];
    socket.on('rpc-request', async (data,cb) => cb(await handler.handleRequest(data)));
    await handler.onSocketConnectAndWait(socket);
}
async function control(input:object) {
    const response = await sockets[2].timeout(12000).emitWithAck('rpc-call',{
        method:'chat:'+BROWSER_CONTROL, params:encodeBase64(encrypt(key,'dataKey',input)),
    });
    assert.ok(response.ok);
    return decrypt(key,'dataKey',decodeBase64(response.result));
}
const client = new Client({name:'browser-smoke',version:'1.0.0'});
await client.connect(new StreamableHTTPClientTransport(new URL(mcp.url)));
const tools = await client.listTools();
assert.ok(tools.tools.some(t=>t.name==='browser'));
assert.ok(!mcp.toolNames.includes('browser'));
const act = async (input:Record<string,unknown>) => {
    const reply = await client.callTool({name:'browser',arguments:input});
    return (reply.content as Array<{text?:string;data?:string}>)[0];
};
const status = () => control({op:'status'});
const ctx = await chromium.launchPersistentContext(profile, {
    locale: process.env.VH_BROWSER_LOCALE || 'en-US',
    headless: false, executablePath: process.env.CHROME_BIN, args: ['--disable-extensions-except='+dist,'--load-extension='+dist],
});
try {
    const target = ctx.pages()[0];
    await target.goto(origin + '/test');
    const other = await ctx.newPage();
    await other.goto(origin + '/private?demo=not-displayed#hidden');
    const approval = ctx.waitForEvent('page',{timeout:9000});
    const grant = await control({op:'connect',machineId:'desktop'});
    assert.equal(grant.phase,'pending');
    assert.equal(grant.lease,undefined);
    const page = await approval;
    page.setDefaultTimeout(5000);

    await page.getByText('VH sample',{exact:true}).click();
    const paths = await page.locator('label small').allTextContents();
    assert.ok(paths.includes(origin + '/test') && paths.includes(origin + '/private'));
    assert.equal(await page.locator('#note code').textContent(), grant.code);
    assert.equal(await page.locator('input:checked').count(), 1);
    assert.ok((await page.locator('#note').textContent())?.includes(grant.code));
    assert.match((await act({action:'tabs'})).text!,/Waiting/);
    if (process.env.VH_BROWSER_SHOTS) {
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({path:process.env.VH_BROWSER_SHOTS + '/approval.png'});
        for (const width of [320, 390, 1280]) {
            await page.emulateMedia({ colorScheme: 'dark' });
            await page.setViewportSize({width, height: width === 320 ? 568 : 800});
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
            await page.screenshot({path:process.env.VH_BROWSER_SHOTS + '/approval-dark-' + width + '.png', fullPage:true, animations:'disabled'});
        }
    }
    await page.locator('#allow').click();
    const waitConnected = () => new Promise<void>((resolve,reject) => {
        const timer = setInterval(async () => {
            if ((await status()).phase === 'connected') { clearInterval(timer); clearTimeout(deadline); resolve(); }
        }, 80);
        const deadline = setTimeout(() => { clearInterval(timer); reject(Error('Not connected')); }, 8000);
    });
    await waitConnected();
    assert.equal((await status()).tabs,1);
    const scope = mcp.browserApprovalScope();
    assert.equal(typeof scope, 'symbol');
    const result = await act({action:'tabs'});
    assert.ok(result.text?.includes('VH sample') && !result.text.includes('Private tab'), JSON.stringify(result));
    const tab = JSON.parse(result.text)[0].tab;
    const snapshot = (await act({action:'snapshot',tab})).text!;
    console.log('authorized only',snapshot.slice(0,160));
    const refs = [...snapshot.matchAll(/(?:textbox|button).*?\[ref=(\w+)\]/g)].map(m=>m[1]);
    assert.equal((await act({action:'fill',tab,ref:refs[0],text:'Done'})).text,'OK');
    assert.equal((await act({action:'click',tab,ref:refs[1]})).text,'OK');
    assert.equal(await target.locator('button').innerText(),'Done');
    assert.ok((await act({action:'screenshot',tab})).data);
    assert.equal((await act({action:'navigate',tab,url:origin+'/test'})).text,'OK');
    const manage = await ctx.newPage();
    await manage.goto('chrome-extension://'+EXTENSION_ID+'/manage.html');
    await manage.locator('button').first().waitFor({timeout:4000});
    assert.equal(await manage.locator('article b').innerText(), 'VH sample');
    assert.equal(await manage.locator('article code').textContent(), grant.code);
    assert.match(await manage.locator('article small').innerText(), /^1( tab| 个标签页)$/);
    if (process.env.VH_BROWSER_SHOTS) {
        await manage.screenshot({path:process.env.VH_BROWSER_SHOTS + '/manage.png'});
    }
    await manage.locator('button').first().click({timeout:4000});
    await manage.locator('article').waitFor({state:'detached', timeout:4000});
    assert.match((await act({action:'tabs'})).text!, /No connected/);
    assert.equal(mcp.browserApprovalScope(), undefined);
    assert.ok(!target.isClosed() && !other.isClosed());
    const approved = ctx.waitForEvent('page',{timeout:9000});
    const second = await control({op:'connect',machineId:'desktop'});
    const again = await approved;
    await again.locator('#allow').click({timeout:4000});
    await again.waitForURL('about:blank',{timeout:5000});
    await waitConnected();
    assert.equal((await status()).tabs,1);
    assert.notEqual(mcp.browserApprovalScope(), scope);
    assert.equal((await control({op:'release',code:second.code})).phase,'idle');
    assert.equal(mcp.browserApprovalScope(), undefined);
    assert.match((await act({action:'tabs'})).text!, /No connected/);
    const next = ctx.waitForEvent('page', {timeout:9000});
    await control({op:'connect',machineId:'desktop'});
    const third = await next;
    await third.getByText('VH sample',{exact:true}).click({timeout:4000});
    await third.locator('#allow').click();
    await waitConnected();
    session.emit('user-message-routed', {message:{meta:{sentFrom:'shared'}}});
    assert.match((await act({action:'tabs'})).text!, /No connected/);
    assert.equal((await status()).phase,'idle');
    // A tab that navigates between selection and approval must not be granted.
    for (let i = 0; i < 5; i++) {
        const extra = await ctx.newPage();
        await extra.goto(origin + '/other-' + i);
    }
    const changedTab = ctx.waitForEvent('page',{timeout:9000});
    const stale = await control({op:'connect',machineId:'desktop'});
    const confirm = await changedTab;
    await confirm.getByText('VH sample',{exact:true}).click({timeout:4000});
    await confirm.locator('#search').fill('other-4');
    assert.equal(await confirm.locator('label:visible').count(), 2);
    assert.equal(await confirm.locator('input:checked:visible').count(), 1);
    await target.goto(origin+'/changed');
    await confirm.locator('#allow').click();
    await confirm.locator('footer').waitFor({state:'hidden',timeout:3000});
    assert.match((await act({action:'tabs'})).text!, /Waiting/);
    await control({op:'release',code:stale.code});
    await confirm.close();
    console.log('PASS shared-message revocation, changed-tab refusal and MCP origin/path guard');
    console.log('PASS encrypted chat RPC, MCP, machine RPC, Chrome approval, isolation, snapshot, fill, click, JPEG, navigate and both release paths');
} finally {
    await client.close();
    mcp.stop();
    leases.shutdown();
    sockets.forEach(s=>s.close());
    relay.kill();
    await ctx.close();
    fixture.close();
}
