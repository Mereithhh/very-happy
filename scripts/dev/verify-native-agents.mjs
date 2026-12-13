#!/usr/bin/env node
/**
 * No user credentials, inference, model downloads or Very Happy daemon required.
 * Run after installing the workspace. Missing tools fail unless explicitly
 * selecting a subset, e.g. node scripts/dev/verify-native-agents.mjs agy dsh.
 */
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, appendFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';

const args = process.argv.slice(2);
if (args[0] === '--fixture-mcp') {
    // Tiny read-only MCP fixture. Only persist method names, never arguments.
    for await (const line of createInterface({ input: process.stdin })) {
        const { id, method, params } = JSON.parse(line);
        if (method === 'tools/list') appendFileSync(args[1], 'list\n');
        if (id == null) continue;
        const result = method === 'initialize'
            ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } }
            : method === 'tools/list'
                ? { tools: [{ name: 'fixture_read', description: 'Test fixture', inputSchema: { type: 'object', properties: {} } }] }
                : {};
        console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
    }
    process.exit(0);
}

const tools = args.length ? args : ['codex', 'claude', 'agy', 'dsh'];
const require = createRequire(new URL('../../packages/happy-cli/package.json', import.meta.url));
const script = fileURLToPath(import.meta.url);
function fixture(name) {
    const home = mkdtempSync(join(tmpdir(), 'vh-protocol-'));
    const cwd = join(home, 'repo');
    const env = {
        PATH: process.env.PATH, HOME: home, USERPROFILE: home, TMPDIR: home, CI: 'true',
        ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}),
        XDG_CONFIG_HOME: join(home, '.config'), XDG_DATA_HOME: join(home, '.local', 'share'),
        XDG_CACHE_HOME: join(home, '.cache'), HAPPY_HOME_DIR: join(home, '.happy'),
        CODEX_HOME: join(home, '.codex'), CLAUDE_CONFIG_DIR: join(home, '.claude'),
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:1', DEEPSEEK_BASE_URL: 'http://127.0.0.1:1',
        DISABLE_TELEMETRY: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    };
    mkdirSync(env.CODEX_HOME);
    mkdirSync(join(cwd, '.git'), { recursive: true });
    for (const [key, folder] of [['vh-local-probe', home], ['vh-project-probe', cwd]]) {
        const dir = join(folder, name === 'claude' ? '.claude' : '.agents', 'skills', key);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'SKILL.md'), `---\nname: ${key}\ndescription: Test registration\n---\nLocal probe.\n`);
    }
    return { home, cwd, env };
}

async function rpcProcess({ env, cwd }, name, command, flags, test) {
    const child = spawn(command, flags, { env, cwd, stdio: ['pipe', 'pipe', 'ignore'] });
    const pending = new Map();
    const closed = once(child, 'close').catch(() => {});
    let sequence = 0;
    child.stdin.on('error', () => {});
    const fail = () => {
        for (const entry of pending.values()) entry.reject(new Error(`${name} closed before ${entry.method}`));
        pending.clear();
    };
    child.once('error', fail);
    child.once('close', fail);
    const send = data => child.stdin.write(JSON.stringify(name === 'codex' ? data : { jsonrpc: '2.0', ...data }) + '\n');
    createInterface({ input: child.stdout }).on('line', line => {
        let msg;
        try { msg = JSON.parse(line); } catch { return; }
        if (msg.method) {
            if (msg.id != null) send({ id: msg.id, error: { code: -32601, message: 'Unexpected request' } });
            return;
        }
        const slot = pending.get(msg.id);
        if (!slot) return;
        pending.delete(msg.id);
        if (msg.error) slot.reject(new Error(`${slot.method} error ${msg.error.code}`));
        else slot.resolve(msg.result);
    });
    const call = (method, params, notify = false) => {
        if (notify) { send({ method, params }); return; }
        const id = ++sequence;
        let timer;
        return new Promise((resolve, reject) => {
            timer = setTimeout(() => reject(new Error(`Timeout at ${method}`)), 20_000);
            pending.set(id, { method, resolve, reject });
            send({ id, method, params });
        }).finally(() => { clearTimeout(timer); pending.delete(id); });
    };
    try { await test(call); } finally {
        child.stdin.end();
        const timer = setTimeout(() => child.kill('SIGKILL'), 3_000);
        try { await closed; } finally { clearTimeout(timer); }
    }
}

function verifySkills(skills) {
    for (const name of ['vh-project-probe', 'vh-local-probe']) {
        assert.ok(skills.some(skill => skill.name === name), `missing ${name}`);
    }
}

async function check(name, fx) {
    const { cwd, env, home } = fx;
    const version = execFileSync(name, ['--version'], { env, cwd, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8', timeout: 10000 }).match(/\d+\.\d+\.\d+(?:-[\w.]+)?/)?.[0];
    assert.ok(version, 'missing CLI version');
    const clientInfo = { name: 'vh-compatibility', version: '1.0.0' };
    if (name === 'claude') {
        const { query } = await import(pathToFileURL(require.resolve('@anthropic-ai/claude-agent-sdk')).href);
        const exe = execFileSync(process.platform === 'win32' ? 'where' : 'which', ['claude'], { env, cwd, encoding: 'utf8' }).split(/\r?\n/)[0];
        for (const pathToClaudeCodeExecutable of [undefined, exe]) {
            let end;
            const waiting = new Promise(resolve => { end = resolve; });
            async function* noInput() { await waiting; }
            const req = query({ prompt: noInput(), options: {
                cwd, env, settingSources: ['user', 'project', 'local'], persistSession: false, pathToClaudeCodeExecutable,
                systemPrompt: { type: 'preset', preset: 'claude_code' },
            } });
            const timer = setTimeout(() => req.close(), 20_000);
            try {
                assert.ok(await req.initializationResult());
                verifySkills(await req.supportedCommands());
            } finally { clearTimeout(timer); end(); req.close(); }
        }
    } else if (name === 'codex') {
        await rpcProcess(fx, name, name, ['app-server', '--listen', 'stdio://'], async call => {
            await call('initialize', { clientInfo, capabilities: { experimentalApi: true } });
            call('initialized', {}, true);
            assert.ok((await call('config/read', { cwd })).config);
            verifySkills((await call('skills/list', { cwds: [cwd] })).data.flatMap(group => group.skills));
            const thread = await call('thread/start', { cwd, ephemeral: true, config: { model: 'vh-profile-fixture' }, sandbox: 'read-only', approvalPolicy: 'never' });
            assert.equal(thread.model, 'vh-profile-fixture', 'profile layer did not apply');
        });
    } else {
        const isAgy = name === 'agy';
        await rpcProcess(fx, name, name, isAgy ? ['acp', '--process-per-session'] : ['--profile', 'acp'], async call => {
            const hello = await call('initialize', { protocolVersion: 1, clientInfo, clientCapabilities: {} });
            assert.equal(hello.protocolVersion, 1);
            const caps = hello.agentCapabilities;
            if (isAgy) {
                assert.ok(caps.loadSession && caps.sessionCapabilities?.fork, 'Antigravity no longer advertises load + fork');
                return;
            }
            assert.ok(caps.sessionCapabilities?.resume, 'DeepSeek no longer advertises resume');
            const marker = join(home, 'mcp.log');
            writeFileSync(marker, '');
            const params = { cwd, mcpServers: [{ name: 'happy', command: process.execPath, args: [script, '--fixture-mcp', marker], env: [] }] };
            const started = await call('session/new', params);
            assert.ok(started.sessionId && started.configOptions?.length);
            async function verifyBridge() {
                for (let i = 0; i < 30; i++) {
                    if (readFileSync(marker, 'utf8').includes('list')) return;
                    await delay(100);
                }
                throw new Error('DeepSeek did not enumerate the stdio bridge');
            }
            await verifyBridge();
            await call('session/close', { sessionId: started.sessionId });
            writeFileSync(marker, '');
            await call('session/resume', { ...params, sessionId: started.sessionId });
            await verifyBridge();
            await call('session/close', { sessionId: started.sessionId });
        });
    }
    console.log(`PASS ${name} ${version} (native protocol, no inference)`);
}

for (const name of tools) {
    assert.ok(['codex', 'claude', 'agy', 'dsh'].includes(name));
    const fx = fixture(name);
    try { await check(name, fx); }
    catch (e) {
        console.error(`FAIL ${name}: ${e.code ?? e.message?.split('\n')[0]?.slice(0, 140)}`);
        process.exitCode = 1;
    } finally {
        // A helper can finish a log write just after its CLI closed (ENOTEMPTY on macOS).
        rmSync(fx.home, { force: true, recursive: true, maxRetries: 6, retryDelay: 100 });
    }
}
