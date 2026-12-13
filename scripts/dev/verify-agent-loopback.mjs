#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
// Exercise the packaged CLI, real daemons and all four vendor CLIs. Only model
// replies are deterministic. No saved logins, product sessions or paid requests.
const root = fileURLToPath(new URL('../../', import.meta.url));
const cli = join(root, 'packages/happy-cli/dist/index.mjs');
const nacl = createRequire(join(root, 'packages/happy-cli/package.json'))('tweetnacl');
const args = process.argv.slice(2);
for (const arg of args) assert.ok(['codex', 'claude', 'agy', 'dsh'].includes(arg));
const home = mkdtempSync(join(tmpdir(), 'vh-test-'));
const happy = join(home, 'vh');
const workspace = join(home, 'project');
for (const dir of [happy, workspace, join(home, '.codex'), join(home, '.claude')]) mkdirSync(dir);
const engines = args.length ? args : ['codex', 'claude', 'agy', 'dsh'];
const unexpected = [];
const responses = new Set();
// Accept an answer only when the expected engine received this exact turn,
// including the source exchange on a fork. A title request cannot satisfy it.
let turn;
function beginTurn(history = []) {
    responses.clear();
    marker = 'VH_RESULT_' + randomBytes(6).toString('hex');
    turn = { prompt: 'Reply to VH_ASK_' + randomBytes(6).toString('hex'), history };
    return turn.prompt;
}
// The model fixture requests a read, but never supplies the answer. Only
// a real tool result in a subsequent request can contain the file's nonce.
const probe = join(workspace, 'probe.txt');
function requestRead(engine, raw) {
    if (!turn?.nonce || engine !== activeEngine || !raw.includes(turn.prompt)) return false;
    if (turn.requested) {
        if (raw.includes(turn.nonce)) turn.read = true;
        return false;
    }
    turn.requested = true;
    return true;
}
function record(engine, raw) {
    if (turn && [turn.prompt, ...turn.history].every((text) => raw.includes(text))) responses.add(engine);
}
const sessions = [];
let marker = 'fixture';
const serve = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const data = JSON.parse(raw || '{}');
    const url = new URL(req.url, 'http://localhost').pathname;
    if (url.endsWith('/messages') && !url.startsWith('/dsh/') && ['agy', 'dsh'].includes(activeEngine)) {
        unexpected.push(activeEngine);
    }
    const json = (value) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(value));
    };
    const start = () =>
        res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
        });
    const send = (obj, evt) =>
        res.write((evt ? 'event: ' + evt + '\n' : '') + 'data: ' + JSON.stringify(obj) + '\n\n');
    const model = data.model || 'gpt-5.4';
    const usage = { input_tokens: 10, output_tokens: 8, total_tokens: 18 };
    if (url.endsWith('/responses')) {
        record('codex', raw);
        start();
        const item = { type: 'message', id: 'msg_1', role: 'assistant', content: [] };
        const response = { id: 'resp_1', object: 'response', status: 'in_progress', model, output: [] };
        let sequence_number = 0;
        const event = (type, x) => send({ type, sequence_number: sequence_number++, ...x }, type);
        event('response.created', { response });
        if (requestRead('codex', raw)) {
            const tool = {
                type: 'function_call', id: 'fc_1', call_id: 'call_1',
                name: 'exec_command', arguments: '',
            };
            event('response.output_item.added', { output_index: 0, item: tool });
            tool.arguments = JSON.stringify({
                cmd: process.platform === 'win32' ? 'type probe.txt' : 'cat probe.txt',
                login: false,
            });
            event('response.function_call_arguments.delta', { output_index: 0, item_id: tool.id, delta: tool.arguments });
            event('response.output_item.done', { output_index: 0, item: tool });
            event('response.completed', { response: { ...response, status: 'completed', output: [tool], usage } });
            return res.end();
        }
        event('response.output_item.added', { output_index: 0, item });
        event('response.output_text.delta', {
            output_index: 0,
            content_index: 0,
            item_id: item.id,
            delta: marker,
        });
        item.content = [{ type: 'output_text', text: marker, annotations: [] }];
        event('response.output_item.done', { output_index: 0, item });
        event('response.completed', { response: { ...response, status: 'completed', output: [item], usage } });
        return res.end();
    }
    if (url.endsWith('/messages')) {
        const engine = url.startsWith('/dsh/') ? 'dsh' : 'claude';
        if (data.stream) record(engine, raw);
        const message = {
            id: 'msg_123',
            type: 'message',
            role: 'assistant',
            model,
            content: [],
            usage,
            stop_reason: null,
            stop_sequence: null,
        };
        if (!data.stream)
            return json({ ...message, content: [{ type: 'text', text: marker }], stop_reason: 'end_turn' });
        start();
        const event = (type, x) => send({ type, ...x }, type);
        event('message_start', { message });
        if (requestRead(engine, raw)) {
            const name = engine === 'claude' ? 'Read' : 'read';
            event('content_block_start', {
                index: 0,
                content_block: { type: 'tool_use', name, id: 'toolu_1', input: {} },
            });
            event('content_block_delta', {
                index: 0,
                delta: { type: 'input_json_delta', partial_json: JSON.stringify({ file_path: probe }) },
            });
            event('content_block_stop', { index: 0 });
            event('message_delta', { delta: { stop_reason: 'tool_use', stop_sequence: null }, usage });
            event('message_stop', {});
            return res.end();
        }
        event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
        event('content_block_delta', { index: 0, delta: { type: 'text_delta', text: marker } });
        event('content_block_stop', { index: 0 });
        event('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage });
        event('message_stop', {});
        return res.end();
    }
    if (/generateContent/i.test(url)) {
        // agy also asks a tool-less model for a title with the same prompt.
        if (data.tools?.length) record('agy', raw);
        const result = {
            candidates: [
                { content: { role: 'model', parts: [{ text: marker }] }, finishReason: 'STOP', index: 0 },
            ],
            usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 },
        };
        if (data.tools?.length && requestRead('agy', raw)) {
            result.candidates[0].content.parts = [{ functionCall: { name: 'read_file', args: { Path: probe } } }];
        }
        if (!url.includes('stream')) return json(result);
        start();
        send(result);
        return res.end();
    }
    if (/models/.test(url)) return json({ data: [], models: [] });
    return json({ input_tokens: 11, totalTokens: 10 });
});
async function listen(server) {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return server.address().port;
}
const temp = createServer();
const port = await listen(temp);
temp.close();
const url = 'http://127.0.0.1:' + port;
const gateway = 'http://127.0.0.1:' + (await listen(serve));
const env = {
    ...Object.fromEntries(
        ['PATH', 'USER', 'LOGNAME', 'LANG', 'SystemRoot']
            .filter((k) => process.env[k])
            .map((k) => [k, process.env[k]]),
    ),
    HOME: home,
    USERPROFILE: home,
    TMPDIR: home,
    CI: 'true',
    NO_COLOR: '1',
    HAPPY_HOME_DIR: happy,
    HAPPY_SERVER_URL: url,
    HAPPY_WEBAPP_URL: url,
    DISABLE_TELEMETRY: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    CODEX_HOME: join(home, '.codex'),
    CLAUDE_CONFIG_DIR: join(home, '.claude'),
    ANTHROPIC_BASE_URL: gateway,
    ANTHROPIC_API_KEY: 'fixture',
    GEMINI_API_KEY: 'fixture',
    GOOGLE_GEMINI_BASE_URL: gateway,
    DEEPSEEK_BASE_URL: gateway,
    DEEPSEEK_API_KEY: 'fixture',
    XDG_CONFIG_HOME: join(home, '.config'),
    XDG_DATA_HOME: join(home, '.local/share'),
};
writeFileSync(
    join(env.CODEX_HOME, 'config.toml'),
    `model = "gpt-5.4"
model_provider = "fixture"
[model_providers.fixture]
name = "fixture"
base_url = "@G/v1"
wire_api = "responses"
`.replace('@G', gateway),
);
const serverEnv = {
    ...env,
    DATA_DIR: join(home, 'data'),
    PORT: String(port),
    HOST: '127.0.0.1',
    DB_PROVIDER: 'pglite',
    ALLOW_LEGACY_KEY_SIGNUP: 'true',
    SIGNUP_MODE: 'open',
    HANDY_MASTER_SECRET: randomBytes(32).toString('hex'),
};
function run(argv, opts = {}) {
    const proc = spawn(process.execPath, argv, {
        cwd: workspace,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        ...opts,
    });
    let output = '';
    for (const stream of [proc.stdout, proc.stderr])
        stream.on('data', (chunk) => {
            output = (output + chunk).slice(-200000);
        });
    proc.done = once(proc, 'close');
    proc.report = () => output;
    return proc;
}
function safe(s) {
    return s
        .replace(/[A-Za-z0-9+/_=.~-]{30,}/g, '…')
        .replace(/.*(?:token|secret|password|authorization|credential|api.key).*/gi, '[redacted]')
        .slice(-520);
}
async function command(argv, opts) {
    const proc = run(argv, { timeout: 85000, ...opts });
    const [code] = await proc.done;
    if (code !== 0) throw Error('exit ' + code + ' ' + safe(proc.report()));
    return proc.report();
}
const vh = (...args) => command([cli, ...args]);
const serverArgs = ['--import', 'tsx', './sources/standalone.ts'];
const serverOpts = { cwd: join(root, 'packages/happy-server'), env: serverEnv };
async function waitReady(proc, check) {
    const deadline = Date.now() + 60000;
    while (proc.exitCode === null && proc.signalCode === null && Date.now() < deadline) {
        if (await check().catch(() => false)) return;
        await new Promise((resolve) => setTimeout(resolve, 300));
    }
    throw Error('not ready ' + safe(proc.report()));
}
const encode = (bytes) => Buffer.from(bytes).toString('base64');
let server,
    daemon,
    activeEngine,
    failed = 0;
try {
    assert.ok(existsSync(cli), 'Build the CLI first');
    await command([...serverArgs, 'migrate'], serverOpts);
    server = run([...serverArgs, 'serve'], serverOpts);
    await waitReady(server, async () => !!(await fetch(url + '/health')));
    console.log('relay ready');
    const secret = randomBytes(32),
        keys = nacl.sign.keyPair.fromSeed(secret),
        challenge = randomBytes(32);
    const auth = await fetch(url + '/v1/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            publicKey: encode(keys.publicKey),
            challenge: encode(challenge),
            signature: encode(nacl.sign.detached(challenge, keys.secretKey)),
        }),
    });
    assert.equal(auth.status, 200);
    const { token } = await auth.json();
    assert.ok(token);
    writeFileSync(
        join(happy, 'access.key'),
        JSON.stringify({ secret: encode(secret), token, authServerUrl: url }),
        { mode: 0o600 },
    );
    daemon = run([cli, 'daemon', 'start-sync']);
    await waitReady(daemon, async () => {
        const state = JSON.parse(readFileSync(join(happy, 'daemon.state.json'), 'utf8'));
        assert.equal(state.pid, daemon.pid);
        return (
            await fetch('http://127.0.0.1:' + state.httpPort + '/list', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + state.controlToken },
                body: '{}',
            })
        ).ok;
    });
    console.log('daemon ready');
    for (const engine of engines) {
        try {
            activeEngine = engine;
            let account = ['--machine-login'];
            if (engine === 'agy' || engine === 'dsh') {
                await vh(
                    'account',
                    'add',
                    '--agent',
                    engine,
                    '--label',
                    'Test ' + engine,
                    '--key-env',
                    engine === 'agy' ? 'GEMINI_API_KEY' : 'DEEPSEEK_API_KEY',
                    '--base-url',
                    engine === 'dsh' ? gateway + '/dsh' : gateway,
                );
                const list = JSON.parse(await vh('account', 'list', '--json'));
                const found = (list.accounts || list).find((entry) => entry.kind === engine + '-api');
                assert.ok(found);
                account = ['--account', found.id];
            }
            const started = await vh('main-agent', 'start', engine, '--new', ...account, '--json');
            const id = started.match(/"sessionId"\s*:\s*"([^"]+)"/)?.[1];
            assert.ok(id, 'start failed ' + safe(started));
            sessions.push(id);
            const again = await vh('main-agent', 'start', engine, ...account, '--json');
            assert.ok(again.includes(id), 'Opening the same agent must reuse its session');
            await vh('send', '--session', id, '--prompt', beginTurn());
            const result = await vh('sessions', 'read', id, '--answer', '--wait', '--timeout', '35', '--json');
            assert.ok(responses.has(engine) && result.includes(marker), 'no answer ' + safe(result));
            assert.ok(!unexpected.includes(engine), 'Unexpected cross-provider title call');
            {
                const ask = async (prompt, ...params) => {
                    const raw = await vh(
                        'spawn',
                        ...params,
                        '--prompt',
                        prompt,
                        '--json',
                    );
                    const session = raw.match(/"sessionId"\s*:\s*"([^"]+)"/)?.[1];
                    assert.ok(session, 'spawn failed ' + safe(raw));
                    sessions.push(session);
                    const answer = await vh(
                        'sessions',
                        'read',
                        session,
                        '--answer',
                        '--wait',
                        '--timeout',
                        '35',
                        '--json',
                    );
                    assert.ok(
                        responses.has(engine) && answer.includes(marker),
                        'missing branch reply ' + safe(answer),
                    );
                    return session;
                };
                const sourcePrompt = beginTurn();
                turn.nonce = 'VH_BYTES_' + randomBytes(12).toString('hex');
                writeFileSync(probe, turn.nonce + '\n');
                const source = await ask(
                    sourcePrompt, '--agent', engine, '--dir', workspace,
                    ...(account[0] === '--machine-login' ? ['--account', 'machine'] : account),
                );
                assert.ok(turn.requested, 'tool was not requested');
                assert.ok(turn.read, 'no matching result from file tool');
                console.log('PASS', engine, 'read random local file via native tool');
                const next = await ask(
                    beginTurn([sourcePrompt, marker]), engine === 'dsh' ? '--fork-context' : '--fork', source,
                );
                assert.notEqual(next, source);
                assert.notEqual(id, source);
                assert.notEqual(id, next);
                assert.ok(!unexpected.includes(engine), 'Unexpected cross-provider title call');
                console.log('PASS', engine, 'ordinary session and independent branch');
            }
            console.log('PASS', engine, '(real runner and relay, loopback provider)');
        } catch (error) {
            failed++;
            console.error('FAIL', engine, safe(error.message));
        }
    }
} finally {
    if (daemon?.exitCode === null) {
        for (const id of sessions.reverse()) await vh('sessions', 'stop', id).catch(() => {});
        await vh('daemon', 'stop').catch(() => {});
        if (daemon.exitCode === null) daemon.kill('SIGTERM');
    }
    if (server?.exitCode === null) server.kill('SIGTERM');
    serve.closeAllConnections();
    serve.close();
    for (const proc of [server, daemon]) if (proc) await proc.done;
    rmSync(home, { recursive: true, force: true, maxRetries: 3 });
}
if (failed || unexpected.length) process.exitCode = 1;
