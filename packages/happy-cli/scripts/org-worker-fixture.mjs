// Run by the server's isolated collaboration integration suite with node --import tsx.
// HTTP, worker, routing, Git and persistence are real. Only the assistant process is simulated.
import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import axios from 'axios';
import { createOrgRoomWorker } from '../src/daemon/orgRooms/worker.ts';

const [serverUrl, repo, privateSession, issueSession] = process.argv.slice(2);
assert.match(serverUrl, /^http:\/\/127\.0\.0\.1:\d+$/);
const received = new Set();
const token = process.env.ORG_FIXTURE_TOKEN;
const http = axios.create({ baseURL: serverUrl, proxy: false, timeout: 5000, headers: { Authorization: 'Bearer ' + token } });
const completed = new Set();
const finished = new Promise((resolve, reject) => {
    http.interceptors.response.use(response => {
        const { url, data } = response.config;
        if (url.endsWith('/complete') && JSON.parse(data).status !== 'running') {
            completed.add(url);
            if (completed.size === 2) setImmediate(resolve);
        }
        return response;
    }, error => {
        reject(new Error('Fixture request failed: ' + error.config?.url + ' · ' + error.response?.status));
        throw error;
    });
});
const worker = createOrgRoomWorker({
    http, serverUrl, machineId: 'mach-bob', token,
    log: text => console.log(text), live: () => false, receiptFile: null,
    settleDelaysMs: [0], pollMs: 60_000,
    spawn: async ({ directory, environmentVariables: env }) => {
        assert.equal(env.VH_ORG_DELEGATED, '1');
        assert.equal(directory, realpathSync(repo));
        assert.equal(execFileSync('git', ['branch', '--show-current'], { cwd: directory, encoding: 'utf8' }).trim(), 'csv-test');
        const sessionId = env.VH_ORG_ROOM_ID ? issueSession : privateSession;
        assert.ok(!received.has(sessionId));
        received.add(sessionId);
        return { type: 'success', sessionId };
    },
    sendPrompt: async (sessionId, text) => {
        assert.match(text, /CSV/);
        worker.onTurnEvent(sessionId, 'turn_ended');
    },
    readLatestReply: async id => id === privateSession ? '导出按 UTC 计算 https://example.test/csv'
        : '跨日测试通过 https://github.com/example/csv/pull/91',
});
try {
    await finished;
    assert.equal(worker.busy, false);
    assert.deepEqual(received, new Set([privateSession, issueSession]));
    await worker.tick();
    assert.equal(worker.busy, false);
    assert.equal(completed.size, 2);
} finally {
    worker.stop();
}
