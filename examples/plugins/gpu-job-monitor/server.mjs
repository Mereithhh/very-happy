// GPU & Job Monitor: zero-dependency Very Happy plugin (vh-plugin/v1).
// Reads `nvidia-smi` (or falls back to host CPU/RAM / GPU_MONITOR_DEMO=1), serves a
// mobile-first telemetry panel with SVG utilization sparklines, and pushes Needs-you
// alert cards on VRAM/temperature spikes or watched PID exit.
// Run: node server.mjs   (Node 20+). See README.md.

import { execFile } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { hostSampler } from './telemetry.mjs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { decodeSecret, verifyEvent, verifyRequest } from './verify.mjs';

const execFileAsync = promisify(execFile);
const MAX_BODY_BYTES = 64 * 1024;
const MAX_HISTORY = 121;
const DEDUPE_TTL_MS = 10 * 60 * 1000;
const ACTIVE_STATES = new Set(['enabled', 'update_pending']);
const CONTROL_OR_BIDI = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g;
const PANEL_CSP = "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'self'";

export function cleanText(value, maxChars) {
    return String(value ?? '').replace(CONTROL_OR_BIDI, ' ').replace(/\s+/g, ' ').trim().slice(0, maxChars);
}

export function parseNvidiaGpuCsv(csv) {
    return String(csv ?? '')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
            const parts = line.split(',').map((s) => s.trim());
            const has = i => parts[i] !== '' && Number.isFinite(Number(parts[i]));
            const memUsedMiB = Math.max(0, Math.round(Number(parts[3]) || 0));
            const memTotalMiB = Math.max(1, Math.round(Number(parts[4]) || 1));
            const utilPct = Math.min(100, Math.max(0, Math.round(Number(parts[2]) || 0)));
            const memPct = Math.min(100, Math.max(0, Math.round((memUsedMiB / memTotalMiB) * 100)));
            return {
                index: Math.max(0, Math.round(Number(parts[0]) || 0)),
                name: cleanText(parts[1], 60) || 'GPU',
                utilPct: has(2) ? utilPct : null,
                memUsedMiB: has(3) ? memUsedMiB : null,
                memTotalMiB: has(4) && Number(parts[4]) > 0 ? memTotalMiB : null,
                memPct: has(3) && Number(parts[4]) > 0 ? memPct : null,
                tempC: has(5) ? Math.round(Number(parts[5])) : null,
                powerW: has(6) ? Math.round(Number(parts[6])) : null,
            };
        });
}

export function parseNvidiaProcCsv(csv) {
    return String(csv ?? '')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
            const parts = line.split(',').map((s) => s.trim());
            return {
                pid: Math.round(Number(parts[0]) || 0),
                name: cleanText(parts[1], 80) || 'process',
                memUsedMiB: Number.isFinite(Number(parts[2])) ? Math.max(0, Math.round(Number(parts[2]))) : null,
            };
        })
        .filter((p) => p.pid > 0);
}

function readBody(req, maxBytes = MAX_BODY_BYTES) {
    return new Promise((resolveBody, rejectBody) => {
        const chunks = [];
        let total = 0;
        let overflow = false;
        req.on('data', (chunk) => {
            if (overflow) return;
            total += chunk.length;
            if (total > maxBytes) {
                overflow = true;
                req.pause();
                rejectBody(Object.assign(new Error('payload_too_large'), { status: 413 }));
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => { if (!overflow) resolveBody(Buffer.concat(chunks)); });
        req.on('error', (err) => { if (!overflow) rejectBody(err); });
    });
}

function send(res, status, body, type = 'application/json', extraHeaders = {}, afterEnd) {
    if (res.headersSent || res.writableEnded || res.destroyed) return;
    const payload = type === 'application/json' ? JSON.stringify(body) : body;
    res.writeHead(status, {
        'content-type': type,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        ...(type.startsWith('text/html') ? { 'content-security-policy': PANEL_CSP } : {}),
        ...extraHeaders,
    });
    res.end(payload, afterEnd);
}

function isPlainObject(v) {
    return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

const PANEL_HTML = readFileSync(new URL('./panel.html', import.meta.url), 'utf8');

export function createApp(options = {}) {
    const homeDir = options.happyHomeDir ?? process.env.HAPPY_HOME_DIR ?? join(homedir(), '.happy');
    const pluginDir = join(homeDir, 'plugins', 'gpu-job-monitor');
    const demo = options.demo ?? process.env.GPU_MONITOR_DEMO === '1';
    const insecureLocal = options.insecureLocal ?? process.env.GPU_MONITOR_INSECURE_LOCAL === '1';
    const rawVram = Number(options.vramAlertPct ?? process.env.GPU_VRAM_ALERT_PCT ?? 92);
    const vramAlertPct = Number.isFinite(rawVram) ? Math.min(100, Math.max(1, rawVram)) : 92;
    const rawTemp = Number(options.tempAlertC ?? process.env.GPU_TEMP_ALERT_C ?? 85);
    const tempAlertC = Number.isFinite(rawTemp) ? Math.min(150, Math.max(20, rawTemp)) : 85;
    const rawPid = options.watchPid !== undefined ? Number(options.watchPid) : (process.env.GPU_WATCH_PID ? Number(process.env.GPU_WATCH_PID) : null);
    let watchPid = Number.isInteger(rawPid) && rawPid > 0 ? rawPid : null;
    const readHost = options.readHost ?? hostSampler();
    const interval = Number(options.intervalMs ?? process.env.GPU_MONITOR_INTERVAL_MS ?? (process.platform === 'win32' ? 10000 : 5000));
    const intervalMs = Number.isFinite(interval) ? Math.max(5000, interval) : 5000;
    const fetchImpl = options.fetchImpl ?? fetch;
    const execFileImpl = options.execFileImpl ?? execFileAsync;
    const isPidAlive = options.isPidAlive ?? ((pid) => {
        try { process.kill(pid, 0); return true; }
        catch (err) { return err?.code === 'EPERM'; }
    });

    const readText = (file) => { try { return readFileSync(file, 'utf8').trim(); } catch { return null; } };
    const readRuntime = () => {
        if (options.apiBase) return { api: options.apiBase, state: 'enabled' };
        try { return JSON.parse(readFileSync(join(pluginDir, 'runtime.json'), 'utf8')); } catch {}
        if (process.env.VH_PLUGIN_API) return { api: process.env.VH_PLUGIN_API, state: 'enabled' };
        return null;
    };
    const token = () => options.token ?? readText(process.env.VH_PLUGIN_TOKEN_FILE || join(pluginDir, 'token'));
    const signingKey = () => {
        if (options.signingKey) return options.signingKey;
        const t = readText(process.env.VH_PLUGIN_SECRET_FILE || join(pluginDir, 'secret'));
        try { return t ? decodeSecret(t) : null; } catch { return null; }
    };

    function canNotify() {
        if (options.canNotify != null) return options.canNotify;
        try {
            const install = JSON.parse(readFileSync(join(pluginDir, 'install.json'), 'utf8'));
            return install.grants.includes('decisions');
        } catch { return process.env.VH_PLUGIN_MANAGED !== '1'; }
    }

    const state = {
        source: demo ? 'demo' : 'host',
        gpus: [],
        processes: [],
        host: null,
        gpuStatus: 'starting',
        history: {},
        activeAlerts: new Set(),
        ackedAlerts: new Set(),
        snoozedUntil: 0,
        watchPidSeenAlive: false,
        watchPidExited: false,
        updatedAt: null,
        tick: 0,
    };
    const seenEvents = new Map();
    const inFlightEvents = new Map();
    const pruneSeen = (now) => { for (const [k, t] of seenEvents) if (now - t > DEDUPE_TTL_MS) seenEvents.delete(k); };
    const hasSeen = (id) => { const now = Date.now(); pruneSeen(now); return seenEvents.has(id); };
    const markSeen = (id) => { const now = Date.now(); pruneSeen(now); seenEvents.set(id, now); };

    function pushHistory(key, value) {
        const arr = state.history[key] ?? [];
        arr.push(value);
        if (arr.length > MAX_HISTORY) arr.shift();
        state.history[key] = arr;
    }

    async function vh(method, path, body) {
        const rt = readRuntime();
        const tok = token();
        if (!rt?.api || !tok || (rt.state && !ACTIVE_STATES.has(rt.state))) {
            return { status: 0, body: { error: 'inactive' } };
        }
        try {
            const res = await fetchImpl(rt.api + path, {
                method,
                headers: { authorization: `Bearer ${tok}`, ...(body ? { 'content-type': 'application/json' } : {}) },
                body: body ? JSON.stringify(body) : undefined,
                signal: AbortSignal.timeout(5000),
            });
            const json = await res.json().catch(() => ({}));
            return { status: res.status, body: json };
        } catch (err) {
            return { status: 0, body: { error: err.message } };
        }
    }

    const deliveredOrQueued = (res) => res.status === 200 || res.status === 201 || (res.status === 503 && res.body?.queued === true);

    async function readGpu() {
        if (demo) {
            state.tick++;
            state.gpuStatus = 'demo';
            state.source = 'demo (2× H100)';
            const wave = Math.round(Math.sin(state.tick * 0.7) * 6);
            state.gpus = [
                { index: 0, name: 'NVIDIA H100 80GB HBM3', utilPct: 94 + Math.min(5, wave), memUsedMiB: 75800, memTotalMiB: 81559, memPct: 93, tempC: 74, powerW: 612 },
                { index: 1, name: 'NVIDIA H100 80GB HBM3', utilPct: 86 - Math.min(5, wave), memUsedMiB: 64200, memTotalMiB: 81559, memPct: 79, tempC: 69, powerW: 540 },
            ];
            state.processes = [
                { pid: 41820, name: 'python3 train_sft.py --rank 0', memUsedMiB: 74900 },
                { pid: 41821, name: 'python3 train_sft.py --rank 1', memUsedMiB: 63400 },
            ];
            return;
        }

        try {
            const gpuOut = await execFileImpl('nvidia-smi', [
                '--query-gpu=index,name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw',
                '--format=csv,noheader,nounits',
            ], { timeout: 5000 });
            state.gpus = parseNvidiaGpuCsv(gpuOut.stdout);
            state.source = 'nvidia-smi';
            state.gpuStatus = state.gpus.length ? 'ready' : 'none';
            try {
                const procOut = await execFileImpl('nvidia-smi', [
                    '--query-compute-apps=pid,process_name,used_memory',
                    '--format=csv,noheader,nounits',
                ], { timeout: 5000 });
                state.processes = parseNvidiaProcCsv(procOut.stdout);
            } catch {
                state.gpuStatus = 'processes_unavailable';
                state.processes = [];
            }
        } catch (error) {
            state.gpuStatus = error?.code === 'ENOENT' ? 'none' : 'unavailable';
            state.gpus = [];
            state.processes = [];
            state.source = 'host CPU/RAM';
        }
    }

    async function evaluateAndPublish() {
        if (!state.host) return;
        const now = Date.now();
        const snoozed = now < state.snoozedUntil;
        const currentAlerts = [];

        for (const g of state.gpus) {
            if (g.memPct >= vramAlertPct) {
                currentAlerts.push({ key: `gpu-vram:${g.index}`, title: cleanText(`GPU ${g.index} VRAM at ${g.memPct}% (${g.memUsedMiB}/${g.memTotalMiB} MiB)`, 120), body: `**${g.name}** crossed the ${vramAlertPct}% VRAM threshold on \`${state.host.name}\`.` });
            }
            if (g.tempC >= tempAlertC) {
                currentAlerts.push({ key: `gpu-temp:${g.index}`, title: cleanText(`GPU ${g.index} temperature ${g.tempC}°C`, 120), body: `**${g.name}** crossed ${tempAlertC}°C on \`${state.host.name}\`.` });
            }
        }

        if (watchPid) {
            const alive = isPidAlive(watchPid);
            if (alive) state.watchPidSeenAlive = true;
            else if (state.watchPidSeenAlive) {
                state.watchPidExited = true;
                currentAlerts.push({ key: `pid-exit:${watchPid}`, title: cleanText(`Watched PID ${watchPid} exited on ${state.host.name}`, 120), body: `Process \`${watchPid}\` is no longer running. Inspect logs in Very Happy to verify completion or OOM.` });
            }
        }

        const currentKeys = new Set(currentAlerts.map((a) => a.key));
        // Clear resolved alerts so future spikes alert cleanly.
        for (const key of [...state.activeAlerts]) {
            if (!currentKeys.has(key)) state.activeAlerts.delete(key);
        }
        for (const key of [...state.ackedAlerts]) {
            if (!currentKeys.has(key)) state.ackedAlerts.delete(key);
        }

        const unackedAlerts = currentAlerts.filter((a) => !state.ackedAlerts.has(a.key));
        const utilization = state.gpus.map(g => g.utilPct).filter(Number.isFinite);
        if (Number.isFinite(state.host.gpuPct)) utilization.push(state.host.gpuPct);
        const peakUtil = Math.round(utilization.length ? Math.max(...utilization) : state.host.ramPct);
        const hasAttention = !snoozed && unackedAlerts.length > 0;
        await vh('PUT', '/badge', {
            count: hasAttention ? Math.min(9999, unackedAlerts.length) : Math.min(9999, peakUtil),
            tone: hasAttention ? 'attention' : 'default',
            label: cleanText(hasAttention ? `${unackedAlerts.length} alert` : `${utilization.length ? 'GPU' : 'RAM'} ${peakUtil}%`, 16),
        });

        if (!snoozed) {
            for (const a of unackedAlerts) {
                if (state.activeAlerts.has(a.key)) continue;
                const res = await vh('POST', '/decisions', {
                    key: a.key,
                    kind: 'choice',
                    title: a.title,
                    bodyMd: a.body,
                    options: [
                        { id: 'ack', label: 'Acknowledge', style: 'primary' },
                        { id: 'snooze', label: 'Snooze 30m', style: 'default' },
                    ],
                    panelPath: '/',
                });
                if (deliveredOrQueued(res)) state.activeAlerts.add(a.key);
            }
        }
    }

    let jobs = [];
    let sampling;
    function sample() {
        if (!sampling) sampling = collect().finally(() => { sampling = null; });
        return sampling;
    }
    async function collect() {
        const [host] = await Promise.all([readHost(), readGpu()]);
        jobs = host.jobs;
        const top = key => [...jobs].sort((a, b) => b[key] - a[key]).slice(0, 50);
        state.host = { ...host, jobs: [...new Set([...top('cpu'), ...top('rss')])] };
        const at = Date.now();
        state.updatedAt = new Date(at).toISOString();
        for (const key of ['cpuPct', 'ramPct', 'download', 'upload', 'read', 'write']) pushHistory(key, host[key] ?? null);
        pushHistory('host', host.ramPct);
        const gpuKeys = new Set(Object.keys(state.history).filter(k => k.startsWith('gpu-')));
        for (const g of state.gpus) gpuKeys.add(`gpu-${g.index}`);
        for (const key of gpuKeys) {
            state.history[key] ??= Array(state.history.time?.length ?? 0).fill(null);
            pushHistory(key, state.gpus.find(g => key === `gpu-${g.index}`)?.utilPct ?? null);
            if (state.history[key].every(v => v === null)) delete state.history[key];
        }
        pushHistory('time', at);
        pushHistory('disk', host.volumes[0]?.pct ?? null);
        const util = state.gpus.map(g => g.utilPct).filter(Number.isFinite);
        pushHistory('gpu', util.length ? Math.max(...util) : host.gpuPct ?? null);
        await evaluateAndPublish();
        return publicState();
    }

    function publicState() {
        return {
            source: state.source,
            intervalMs, canNotify: canNotify(), gpuStatus: state.gpuStatus,
            watch: watchPid ? { pid: watchPid, alive: state.watchPidSeenAlive && !state.watchPidExited, exited: state.watchPidExited } : null,
            gpus: state.gpus,
            processes: state.processes,
            host: state.host,
            history: state.history,
            thresholds: { vramPct: vramAlertPct, tempC: tempAlertC },
            snoozedUntil: state.snoozedUntil,
            updatedAt: state.updatedAt,
        };
    }

    async function handleEvent(event) {
        if (event.type === 'decision.responded') {
            const { key, action, choice } = event.data ?? {};
            if (typeof key === 'string' && key.length > 0) {
                if (action === 'choose' && choice === 'snooze') {
                    state.snoozedUntil = Date.now() + 30 * 60 * 1000;
                    state.activeAlerts.delete(key);
                } else {
                    state.ackedAlerts.add(key);
                }
                await vh('DELETE', `/decisions/${encodeURIComponent(key)}`, { outcome: 'done' });
                await evaluateAndPublish();
            }
        } else if (event.type === 'install.changed') {
            if (ACTIVE_STATES.has(event.data?.state)) await sample();
        }
    }

    const server = createServer(async (req, res) => {
        try {
            const url = new URL(req.url ?? '/', 'http://127.0.0.1');
            const path = url.pathname;
            const raw = await readBody(req);

            if (req.method === 'POST' && path === '/vh/callback') {
                if (!verifyEvent({ key: signingKey(), headers: req.headers, rawBody: raw })) {
                    return send(res, 401, { error: 'bad_signature' });
                }
                let event;
                try { event = JSON.parse(raw.toString('utf8')); } catch { return send(res, 400, { error: 'invalid_json' }); }
                if (!isPlainObject(event)) return send(res, 400, { error: 'invalid_json' });
                const eventId = String(req.headers['x-vh-event-id'] || event.id || '');
                if (eventId && !hasSeen(eventId)) {
                    let pending = inFlightEvents.get(eventId);
                    if (!pending) {
                        pending = (async () => {
                            await handleEvent(event);
                            markSeen(eventId);
                        })();
                        inFlightEvents.set(eventId, pending);
                        pending.finally(() => { inFlightEvents.delete(eventId); }).catch(() => {});
                    }
                    await pending;
                }
                return send(res, 200, { ok: true });
            }

            if (req.method === 'GET' && path === '/') return send(res, 200, PANEL_HTML, 'text/html; charset=utf-8');

            if (!insecureLocal) {
                const ok = verifyRequest({ key: signingKey(), method: req.method ?? 'GET', pathWithQuery: req.url ?? '/', headers: req.headers, body: raw });
                if (!ok) return send(res, 401, { error: 'unsigned_request' });
            }

            if (req.method === 'GET' && path === '/api/processes') return send(res, 200, { jobs });
            if (req.method === 'GET' && path === '/api/state') return send(res, 200, publicState());
            if (req.method === 'POST' && path === '/api/refresh') return send(res, 200, await sample());
            if (req.method === 'POST' && path === '/api/watch') {
                let body;
                try { body = JSON.parse(raw.toString('utf8')); } catch { return send(res, 400, { error: 'invalid_json' }); }
                if (!isPlainObject(body) || (body.pid !== null && (!Number.isSafeInteger(body.pid) || body.pid < 1 || body.pid > 2147483647))) {
                    return send(res, 400, { error: 'invalid_pid' });
                }
                if (body.pid !== null && !canNotify()) return send(res, 403, { error: 'decisions_required' });
                if (body.pid !== null && !isPidAlive(body.pid)) return send(res, 404, { error: 'process_exited' });
                watchPid = body.pid;
                state.watchPidSeenAlive = watchPid !== null;
                state.watchPidExited = false;
                await evaluateAndPublish();
                return send(res, 200, publicState());
            }
            if (req.method === 'POST' && path === '/api/snooze') {
                let body;
                try { body = JSON.parse(raw.toString('utf8') || '{}'); } catch { return send(res, 400, { error: 'invalid_json' }); }
                if (!isPlainObject(body)) return send(res, 400, { error: 'invalid_json' });
                const mins = Number.isFinite(Number(body.minutes)) ? Math.min(240, Math.max(1, Number(body.minutes))) : 30;
                state.snoozedUntil = body.minutes === 0 ? 0 : Date.now() + mins * 60 * 1000;
                await evaluateAndPublish();
                return send(res, 200, publicState());
            }
            return send(res, 404, { error: 'not_found' });
        } catch (err) {
            if (err?.status === 413) {
                return send(res, 413, { error: 'payload_too_large' }, 'application/json', { connection: 'close' }, () => req.destroy());
            }
            return send(res, 500, { error: 'internal_error' });
        }
    });

    return { server, sample, publicState, handleEvent, intervalMs };
}

function isDirectEntry(argv1) {
    if (!argv1) return false;
    try { return import.meta.url === pathToFileURL(realpathSync(argv1)).href; } catch { return import.meta.url === pathToFileURL(resolve(argv1)).href; }
}

if (isDirectEntry(process.argv[1])) {
    const rawPort = Number(process.env.GPU_MONITOR_PORT ?? 4312);
    const port = Number.isInteger(rawPort) && rawPort >= 1024 && rawPort <= 65535 ? rawPort : 4312;
    const app = createApp();
    app.server.listen(port, '127.0.0.1', () => {
        if (process.env.VH_PLUGIN_MANAGED === '1') process.send?.('listening');
        console.log(`GPU & Job Monitor listening on http://127.0.0.1:${port} (demo: ${process.env.GPU_MONITOR_DEMO === '1' ? 'on' : 'off'})`);
        app.sample().catch((err) => console.warn('[gpu-monitor] sample failed:', err.message));
        const timer = setInterval(() => { app.sample().catch((err) => console.warn('[gpu-monitor] sample failed:', err.message)); }, app.intervalMs);
        timer.unref();
    });
}
