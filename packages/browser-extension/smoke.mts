import { readFile, copyFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { harnessSmoke } from './harnessSmoke.mts';
import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { strict as assert } from 'node:assert';
import { fileURLToPath } from 'node:url';
import { fork } from 'node:child_process';
import { once, EventEmitter } from 'node:events';
import { io } from 'socket.io-client';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { BROWSER_CHUNK, BROWSER_CAPABILITY, BROWSER_CONTROL, BROWSER_LEASE, BROWSER_PAIR } from '../happy-wire/src/browserControl';
import { EXTENSION_ID } from '../happy-cli/src/browser/extensionId';

const profile = process.env.VH_TMP_PROFILE;
if (!profile || !process.env.VH_CHROME_PATH) throw Error('Use a disposable profile and launcher');
const dist = process.env.VH_TEST_EXTENSION || fileURLToPath(new URL('./dist', import.meta.url));
const persistent = JSON.parse(await readFile(dist + '/manifest.json','utf8')).version !== '0.2.0';
const payload = randomBytes(233333);
const fixture = createServer((req, res) => {
    if (req.url === '/download') {
        res.setHeader('Content-Type','application/octet-stream');
        res.end(payload);
        return;
    }
    res.setHeader('content-type','text/html');
    res.end('<title>'+ (req.url === '/test' ? 'VH sample' : 'Private tab') +'</title><input aria-label="Name"><button onclick="this.textContent=document.querySelector(\'input\').value">Test</button><input type="file" hidden><a download="sample.txt" href="/download">Download</a>');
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
const { BrowserPairStore } = await import('../happy-cli/src/browser/pairing');
const store = new BrowserPairStore(profile, endpoint, 'desktop');
let leases = new BrowserLeases(undefined, store);
const machine = manager('desktop');
const chat = manager('chat');
machine.registerHandler(BROWSER_PAIR, x => leases.pair(x));
machine.registerPlainHandler(BROWSER_LEASE, x => leases.handle(x));
let preferred: import('../happy-wire/src/browserControl').BrowserTarget | null = null;
const readBrowserTarget = async () => preferred;
const session = Object.assign(new EventEmitter(), {
    sessionId:'chat', rpcHandlerManager:chat, readBrowserTarget,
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
async function control(input:object, method = 'chat:'+BROWSER_CONTROL) {
    const response = await sockets[2].timeout(12000).emitWithAck('rpc-call',{
        method, params:encodeBase64(encrypt(key,'dataKey',input)),
    });
    assert.ok(response.ok);
    return decrypt(key,'dataKey',decodeBase64(response.result));
}
const client = new Client({name:'browser-smoke',version:'1.0.0'});
await client.connect(new StreamableHTTPClientTransport(new URL(mcp.url)));
const harnesses = await harnessSmoke(client, mcp.url, profile);
const tools = await client.listTools();
assert.ok(tools.tools.some(t=>t.name==='browser'));
assert.ok(!mcp.toolNames.includes('browser'));
const act = async (input:Record<string,unknown>) => {
    const reply = await client.callTool({name:'browser',arguments:input});
    return (reply.content as Array<{text?:string;data?:string}>)[0];
};
const status = () => control({op:'status'});
const launch = () => chromium.launchPersistentContext(profile, {
    locale: process.env.VH_BROWSER_LOCALE || 'en-US',
    headless: false, executablePath: process.env.CHROME_BIN, args: ['--disable-extensions-except='+dist,'--load-extension='+dist],
});
let ctx = await launch();
try {
    await harnesses.denied();
    let target = ctx.pages()[0];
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
        await page.setViewportSize({width: 1280, height: 800});
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({path:process.env.VH_BROWSER_SHOTS + '/approval.png'});
        for (const width of [320, 390, 1280]) {
            await page.emulateMedia({ colorScheme: 'dark' });
            await page.setViewportSize({width, height: width === 320 ? 568 : 800});
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
            await page.screenshot({path:process.env.VH_BROWSER_SHOTS + '/approval-dark-' + width + '.png', fullPage:true, animations:'disabled'});
        }
    }
    await page.locator('#remember').check();
    await page.locator('#allow').click();
    const waitStatus = (get = status, phase = 'connected') => new Promise<void>((resolve,reject) => {
        const timer = setInterval(async () => {
            if ((await get()).phase === phase) { clearInterval(timer); clearTimeout(deadline); resolve(); }
        }, 80);
        const deadline = setTimeout(() => { clearInterval(timer); reject(Error('Did not reach ' + phase)); }, 8000);
    });
    await waitStatus();
    assert.equal((await status()).tabs,1);
    const scope = mcp.browserApprovalScope();
    assert.equal(typeof scope, 'symbol');
    const result = await act({action:'tabs'});
    assert.ok(result.text?.includes('VH sample') && !result.text.includes('Private tab'), JSON.stringify(result));
    const tab = JSON.parse(result.text)[0].tab;
    await harnesses.connected(tab);
    const snapshot = (await act({action:'snapshot',tab})).text!;
    console.log('authorized only',snapshot.slice(0,160));
    const refs = [...snapshot.matchAll(/(?:textbox|button).*?\[ref=(\w+)\]/g)].map(m=>m[1]);
    assert.equal((await act({action:'fill',tab,ref:refs[0],text:'Done'})).text,'OK');
    assert.equal((await act({action:'click',tab,ref:refs[1]})).text,'OK');
    assert.equal(await target.locator('button').innerText(),'Done');
    assert.ok((await act({action:'screenshot',tab})).data);
    assert.equal((await act({action:'navigate',tab,url:origin+'/test'})).text,'OK');
    const unapproved = origin.replace('127.0.0.1','localhost');
    assert.match((await act({action:'navigate',tab,url:unapproved+'/test'})).text!, /not authorized/);
    assert.equal(target.url(),origin+'/test');
    await target.evaluate(async () => {
        console.warn('warning-fixture');
        console.error('test token=suppressed');
        setTimeout(() => { throw new Error('error-fixture'); });
        await fetch('/probe?private=redact');
    });
    const consoleText = (await act({action:'console',tab})).text!;
    assert.match(consoleText,/warning-fixture/);
    assert.match(consoleText,/error-fixture/);
    assert.doesNotMatch(consoleText,/suppressed/);
    const network = (await act({action:'network',tab})).text!;
    assert.match(network,/"status":200/);
    assert.doesNotMatch(network,/private|probe/);
    const file = 'selected.txt', transfer = randomBytes(16).toString('hex');
    for (let offset=0;offset<payload.length;offset+=BROWSER_CHUNK) {
        const data = payload.subarray(offset,offset+BROWSER_CHUNK).toString('base64');
        const staged = await control({op:'stage',code:grant.code,file,size:payload.length,offset,data,transfer});
        assert.equal(staged.staged,offset+BROWSER_CHUNK>=payload.length ? file : undefined);
    }
    assert.match((await act({action:'files'})).text!,/selected.txt/);
    assert.equal((await act({action:'upload',tab,file})).text,'OK');
    const bytes = await target.locator('[type=file]').evaluate(async (el:HTMLInputElement) => Array.from(new Uint8Array(await el.files![0].arrayBuffer())));
    assert.ok(payload.equals(Buffer.from(bytes)));
    assert.match((await act({action:'upload',tab,file})).text!,/unavailable/);
    const link = (await act({action:'snapshot',tab})).text!.match(/link "Download".*?ref=(\w+)/)![1];
    const saved = JSON.parse((await act({action:'download',tab,ref:link})).text!);
    assert.ok(payload.equals(await readFile(saved.path)));
    assert.equal((await status()).saved,'sample.txt');
    console.log('PASS selected file and same-site download match all',payload.length,'bytes, console and network');
    await target.bringToFront();
    assert.equal((await act({action:'record_start',tab})).text,'OK');
    assert.equal((await status()).recording,tab);
    await target.evaluate(async () => {
        const animation = document.body.animate([{backgroundColor:'white'},{backgroundColor:'teal'}],{duration:1500,fill:'forwards'});
        await animation.finished;
    });
    const gif = (await act({action:'record_stop',tab})).text!;
    assert.match(gif,/recording.gif/);
    const resultGif = await readFile(JSON.parse(gif).path);
    assert.equal(resultGif.toString('ascii',0,6),'GIF89a');
    assert.equal(resultGif.at(-1),0x3b);
    assert.ok(resultGif.toString('hex').split('21f904').length > 2, 'expected multiple GIF frames');
    if (process.env.VH_BROWSER_SHOTS) await copyFile(JSON.parse(gif).path,process.env.VH_BROWSER_SHOTS+'/fixture.gif');
    assert.equal((await act({action:'record_start',tab})).text,'OK');
    assert.equal((await act({action:'record_cancel',tab})).text,'OK');
    assert.equal((await status()).recording,undefined);
    console.log('PASS animated GIF and cancellation');
    let manage = await ctx.newPage();
    await manage.goto('chrome-extension://'+EXTENSION_ID+'/manage.html');
    await manage.locator('article button').first().waitFor({timeout:4000});
    await manage.locator('#rules b').filter({hasText:origin}).waitFor({timeout:3000});
    await manage.locator('#origin').fill(unapproved);
    await manage.locator('button[value=block]').click();
    await manage.locator('#rules b').filter({hasText:unapproved}).waitFor({timeout:3000});
    assert.equal(await manage.locator('article b').innerText(), 'VH sample');
    assert.equal(await manage.locator('article code').textContent(), grant.code);
    assert.match(await manage.locator('article small').innerText(), /^1( tab| 个标签页)$/);
    if (process.env.VH_BROWSER_SHOTS) {
        await manage.setViewportSize({width: 1280, height: 800});
        await manage.evaluate(() => document.fonts.ready);
        await manage.screenshot({path:process.env.VH_BROWSER_SHOTS + '/manage.png'});
    }
    const popupReady = target.waitForEvent('popup', {timeout:5000});
    await target.evaluate(url => { window.open(url,'_blank'); }, unapproved + '/private');
    const popup = await popupReady;
    await popup.waitForLoadState('domcontentloaded');
    assert.equal((await status()).tabs,1);
    assert.doesNotMatch((await act({action:'tabs'})).text!,/Private tab/);
    await popup.close();
    console.log('PASS blocked popup stays outside the session');
    await manage.locator('article button').first().click({timeout:4000});
    await manage.locator('article').waitFor({state:'detached', timeout:4000});
    assert.match((await act({action:'tabs'})).text!, /No connected/);
    assert.equal(mcp.browserApprovalScope(), undefined);
    await harnesses.denied();
    console.log('PASS HTTP, stdio and Pi registration, structured lists, JPEG, pre-grant denial, takeover and terminal isolation');
    assert.ok(!target.isClosed() && !other.isClosed());
    const approved = ctx.waitForEvent('page',{timeout:9000});
    const second = await control({op:'connect',machineId:'desktop'});
    const again = await approved;
    await again.locator('#allow').click({timeout:4000});
    await again.waitForURL('about:blank',{timeout:5000});
    await waitStatus();
    assert.equal((await status()).tabs,1);
    assert.notEqual(mcp.browserApprovalScope(), scope);
    const blank = JSON.parse((await act({action:'tabs'})).text!)[0].tab;
    assert.equal((await act({action:'navigate',tab:blank,url:origin+'/other'})).text,'OK');
    assert.equal((await act({action:'record_start',tab:blank})).text,'OK');
    await manage.locator('#origin').fill(origin);
    await manage.locator('button[value=block]').click();
    await manage.locator('article small').filter({hasText:/^0/}).waitFor({timeout:4000});
    assert.deepEqual(JSON.parse((await act({action:'tabs'})).text!),[]);
    assert.equal((await status()).recording,undefined);
    assert.equal((await status()).saved,undefined);
    await manage.locator('#rules > div').filter({hasText:origin}).locator('button').click();
    await manage.locator('#rules b').filter({hasText:origin}).waitFor({state:'detached'});
    console.log('PASS persistent allow, denied navigation and immediate revocation');
    assert.equal((await control({op:'release',code:second.code})).phase,'idle');
    assert.equal(mcp.browserApprovalScope(), undefined);
    assert.match((await act({action:'tabs'})).text!, /No connected/);
    const next = ctx.waitForEvent('page', {timeout:9000});
    await control({op:'connect',machineId:'desktop'});
    const third = await next;
    await third.getByText('VH sample',{exact:true}).click({timeout:4000});
    await third.locator('#allow').click();
    await waitStatus();
    // Re-attach to the same live document without a reload. The isolated world
    // can see the input even if the main execution context was lost on attach.
    const reattached = JSON.parse((await act({action:'tabs'})).text!)[0].tab;
    await control({op:'stage',code:(await status()).code, file, size:1, transfer, offset:0, data:'eA=='});
    assert.equal((await act({action:'upload',tab:reattached,file})).text,'OK');
    assert.equal(await target.locator('[type=file]').evaluate((el:HTMLInputElement) => el.files![0].size),1);
    console.log('PASS upload on re-attached page without reloading');
    await control({op:'release',code:(await status()).code});
    const cancelling = ctx.waitForEvent('page', {timeout:9000});
    await control({op:'connect',machineId:'desktop'});
    const cancelled = await cancelling;
    await cancelled.locator('#allow').waitFor({timeout:5000});
    await cancelled.close();
    await waitStatus(status, 'idle');
    console.log('PASS closing an approval page cancels the pending connection');
    // Pair via encrypted settings RPC, then use two isolated chats. The page
    // selected at pairing authorizes a site but is never a chat's target.
    const pairingId = randomBytes(16).toString('hex');
    const pair = (op: string) => control({ op, pairingId, ...(op === 'pair' ? { browser: 'chrome' } : {}) }, 'desktop:'+BROWSER_PAIR);
    const pairing = ctx.waitForEvent('page', {timeout:9000});
    const started = await pair('pair');
    const pairPage = await pairing;
    assert.equal(started.phase, 'pending');
    assert.equal(await pairPage.locator('#note code').textContent({timeout:5000}), started.code);
    if (persistent) {
        await pairPage.locator('label').filter({hasText:origin}).locator('input').check({timeout:5000});
        assert.equal(await pairPage.getByText('VH sample',{exact:true}).count(),0);
    } else await pairPage.getByText('VH sample',{exact:true}).click({timeout:4000});
    await Promise.all([pairPage.waitForEvent('close',{timeout:5000}), pairPage.locator('#allow').click()]);
    await waitStatus(() => pair('status'));
    assert.equal((await pair('status')).phase, 'connected');
    assert.equal((await pair('status')).persistent, persistent);
    if (persistent) {
        leases.shutdown();
        leases = new BrowserLeases(undefined, store);
        assert.equal((await pair('status')).phase, 'connected');
        await ctx.close();
        ctx = await launch();
        target = ctx.pages()[0];
        await target.goto(origin+'/test');
        manage = await ctx.newPage();
        await manage.goto('chrome-extension://'+EXTENSION_ID+'/manage.html');
        await manage.locator('#pairing button').waitFor({timeout:4000});
        console.log('PASS saved pairing restored after restarting both Chrome and the daemon');
    }
    preferred = { machineId:'desktop',browser:'chrome',pairingId };
    const pageCount = ctx.pages().length;
    assert.equal((await status()).phase, 'idle');
    assert.equal(ctx.pages().length, pageCount);
    const freshTabs = await act({action:'tabs'});
    assert.match(freshTabs.text!, /^\[\{/, freshTabs.text);
    const fresh = JSON.parse(freshTabs.text!);
    assert.equal(fresh.length, 1);
    assert.equal(fresh[0].origin, 'null');
    assert.equal((await act({action:'navigate',tab:fresh[0].tab,url:origin+'/paired'})).text,'OK');
    const { BrowserSession } = await import('../happy-cli/src/browser/session');
    const sibling = new BrowserSession(session.callBrowserMachine,profile,undefined,readBrowserTarget);
    const isolated = JSON.parse((await sibling.act({action:'tabs'})).text!);
    assert.equal(isolated.length,1);
    assert.equal(isolated[0].origin, 'null');
    assert.equal((await pair('status')).tabs,2);
    await control({op:'release',code:(await status()).code});
    assert.match((await act({action:'tabs'})).text!, /No connected/);
    assert.equal((await pair('status')).tabs,1);
    if (persistent) {
        await manage.locator('#pairing button').click({timeout:4000});
        await manage.locator('#pairing').waitFor({state:'hidden',timeout:4000});
        await manage.locator('article').waitFor({state:'detached', timeout:4000});
        assert.equal((await sibling.act({action:'tabs'})).phase,'idle');
        const untrusted = ctx.waitForEvent('page',{timeout:9000});
        const denied = await control({op:'open'});
        assert.notEqual(denied.phase,'connected');
        await (await untrusted).close();
        assert.equal((await pair('status')).phase, 'idle');
        console.log('PASS extension unpair disconnects active sessions and refuses an old auto-open');
    }
    assert.equal((await pair('unpair')).phase, 'idle');
    assert.equal(store.load(),undefined);
    assert.equal((await sibling.act({action:'tabs'})).phase,'idle');
    preferred = null;
    console.log('PASS settings pairing, on-demand blank tabs, cross-chat isolation, takeover and unpair');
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
    assert.equal(await confirm.locator('section label:visible').count(), 2);
    assert.equal(await confirm.locator('input:checked:visible').count(), 1);
    await target.goto(origin+'/changed');
    await confirm.locator('#allow').click();
    await confirm.locator('footer').waitFor({state:'hidden',timeout:3000});
    assert.match((await act({action:'tabs'})).text!, /Waiting/);
    await control({op:'release',code:stale.code});
    await confirm.close();
    const finalTab = ctx.waitForEvent('page', {timeout:9000});
    await control({op:'connect',machineId:'desktop'});
    const finalApproval = await finalTab;
    await finalApproval.locator('#allow').click({timeout:4000});
    await waitStatus();
    session.emit('user-message-routed', {message:{meta:{sentFrom:'shared'}}});
    assert.match((await act({action:'tabs'})).text!, /No connected/);
    assert.equal((await status()).phase,'idle');
    assert.equal((await control({op:'connect',machineId:'desktop'})).reason, 'denied');
    console.log('PASS shared-message revocation, changed-tab refusal and MCP origin/path guard');
    console.log('PASS encrypted chat RPC, MCP, machine RPC, Chrome approval, isolation, snapshot, fill, click, JPEG, navigate and both release paths');
} finally {
    await harnesses.close();
    await client.close();
    mcp.stop();
    leases.shutdown();
    sockets.forEach(s=>s.close());
    relay.kill();
    await ctx.close();
    fixture.close();
}
