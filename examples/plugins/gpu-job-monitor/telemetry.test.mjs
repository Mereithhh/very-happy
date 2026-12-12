import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rate, cpuUsage, macMemory, linuxMemory, diskCounters, networkCounters, processes } from './telemetry.mjs';

test('CPU uses busy time over all cores and rates ignore counter resets and initial samples', () => {
    const cpu = (user, idle) => ({ times: { user, idle } });
    const current = [cpu(30, 80), cpu(20, 10)];
    assert.equal(cpuUsage(current).cpuPct, null);
    assert.deepEqual(cpuUsage(current, [cpu(10, 0), cpu(10, 10)]), { cpuPct: 27.3, cores: [20, 100] });
    assert.equal(rate(40, 100, 2), null);
    assert.equal(rate(100, null, 2), null);
    assert.equal(rate(100, 50, 0), null);
    assert.equal(rate(100, 50, 2), 25);
});

test('available memory includes reclaimable pages and distinguishes unused swap from missing swap', () => {
    const mac = macMemory('page size of 16384\nPages free: 10.\nPages inactive: 7.\nPages speculative: 3.\nPages occupied by compressor: 5.',
        'total = 2.00G used = 512.00M');
    assert.equal(mac.available, 20 * 16384);
    assert.equal(mac.compressed, 5 * 16384);
    assert.equal(mac.swapUsed, 512 * 1024 ** 2);
    assert.deepEqual(linuxMemory('MemAvailable:   4096 kB\nSwapTotal: 100 kB\nSwapFree: 100 kB'),
        { available: 4194304, swapTotal: 102400, swapUsed: 0 });
    assert.equal(linuxMemory('').swapUsed, null);
});

test('I/O counts devices once, excludes loopback and strips executable paths and bidi controls', () => {
    const line = '259 0 nvme0n1 80 0 90 0 10 0 220 0 0 0 0';
    assert.deepEqual(diskCounters(line + '\n' + line.replace('n1', 'n1p1'), false, () => true), { read: 90 * 512, write: 220 * 512 });
    assert.deepEqual(diskCounters('"Bytes (Read)"=101,"Bytes (Write)"=202', true), { read: 101, write: 202 });
    assert.deepEqual(networkCounters('lo: 10 0 0 0 0 0 0 0 80\neth0: 34 0 0 0 0 0 0 0 55', false), [{ name: 'eth0', rx: 34, tx: 55 }]);
    assert.deepEqual(networkCounters('en0 1500 <Link#1> mac 1 0 44 0 0 55\nen0 1500 local 0 0 0 44 0 0 55', true), [{ name: 'en0', rx: 44, tx: 55 }]);
    assert.deepEqual(processes('   123 102.5 28 /private/App \u202eHelper'), [{ pid: 123, cpu: 102.5, rss: 28672, name: 'App Helper' }]);
});
