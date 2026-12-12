// Read-only host counters. No process arguments, environment, IPs, or command output
// leave this module. Counter resets, unsupported sensors and a cold start are null.
import os from 'node:os';
import { existsSync } from 'node:fs';
import { readFile, statfs } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);
const MiB = 1024 ** 2, GiB = 1024 ** 3;
const text = async path => readFile(path, 'utf8').catch(() => '');
const run = (bin, args) => exec(bin, args, { windowsHide: true, timeout: 3500, maxBuffer: 4 * MiB,
    env: { ...process.env, LC_ALL: 'C' } }).then(v => v.stdout, () => '');
const label = v => String(v).replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '').slice(0, 80);
const pct = (n, d) => d > 0 ? Math.max(0, Math.min(100, Math.round(1000 * n / d) / 10)) : null;
const sum = xs => xs.reduce((a, b) => a + b, 0);

export function rate(current, last, seconds) {
    return Number.isFinite(current) && Number.isFinite(last) && current >= last && seconds > 0
        ? Math.round((current - last) / seconds) : null;
}

export function cpuUsage(current, previous) {
    let busy = 0, total = 0;
    const cores = current.map(({ times }, i) => {
        const before = previous?.[i]?.times;
        if (!before) return null;
        const delta = sum(Object.values(times)) - sum(Object.values(before));
        const idle = times.idle - before.idle;
        if (delta <= 0 || idle < 0 || idle > delta) return null;
        total += delta;
        busy += delta - idle;
        return pct(delta - idle, delta);
    });
    return { cpuPct: pct(busy, total), cores };
}

export function linuxMemory(raw) {
    const mem = Object.fromEntries([...raw.matchAll(/^(\w+):\s+(\d+) kB/gm)].map(m => [m[1], Number(m[2]) * 1024]));
    return { available: mem.MemAvailable, swapTotal: mem.SwapTotal,
        swapUsed: mem.SwapTotal == null ? null : mem.SwapTotal - mem.SwapFree };
}
export function macMemory(vm, swap) {
    const page = Number(vm.match(/page size of (\d+)/)?.[1]);
    const field = key => Number(vm.match(new RegExp('^' + key + ': +([0-9]+)', 'm'))?.[1]) * page;
    const available = field('Pages free') + field('Pages inactive') + field('Pages speculative');
    const bytes = key => {
        const m = swap.match(new RegExp(key + ' *= *([0-9.]+)([KMG])'));
        return m ? Number(m[1]) * ({ K: 1024, M: MiB, G: GiB })[m[2]] : null;
    };
    return { available, swapTotal: bytes('total'), swapUsed: bytes('used'), compressed: field('Pages occupied by compressor') };
}
export function networkCounters(raw, mac) {
    const interfaces = new Map();
    for (const line of raw.trim().split('\n')) {
        const f = line.trim().split(/\s+/);
        const name = f[0].replace(/:$/, '');
        if (mac ? f[2]?.startsWith('<Link#') !== true : !f[0].endsWith(':')) continue;
        if (/^(lo\d*$|docker|br-|veth|awdl|llw|utun|tun\d|tap\d|gif\d|stf\d)/.test(name)) continue;
        const rx = Number(f[mac ? 6 : 1]), tx = Number(f[9]);
        if (Number.isFinite(rx) && Number.isFinite(tx)) interfaces.set(name, { name: label(name), rx, tx });
    }
    return [...interfaces.values()];
}
export function diskCounters(raw, mac, physical) {
    if (mac) {
        const counter = op => {
            const values = [...raw.matchAll(new RegExp('"Bytes \\(' + op + '\\)"=([0-9]+)', 'g'))].map(m => Number(m[1]));
            return values.length ? sum(values) : null;
        };
        return { read: counter('Read'), write: counter('Write') };
    }
    const devices = raw.trim().split('\n').map(l => l.trim().split(/\s+/))
        .filter(f => f.length >= 14 && /^(sd[a-z]+|vd[a-z]+|xvd[a-z]+|nvme\d+n\d+|mmcblk\d+|hd[a-z]+)$/.test(f[2]) && physical(f[2]));
    // Linux diskstats reports sectors of 512 bytes even on 4K devices.
    const bytes = i => devices.length ? sum(devices.map(f => Number(f[i]))) * 512 : null;
    return { read: bytes(5), write: bytes(9) };
}
export function processes(raw) {
    return raw.split('\n').flatMap(line => {
        const m = line.trim().match(/^(\d+)\s+([\d.]+)\s+(\d+)\s+(.+)$/);
        return m ? [{ pid: Number(m[1]), cpu: Number(m[2]), rss: Number(m[3]) * 1024,
            name: label(m[4].split('/').pop()) }] : [];
    });
}
async function volumes(mountinfo) {
    const roots = [process.platform === 'win32' ? os.homedir().slice(0, 3) : '/'];
    if (process.platform === 'darwin') roots[0] = '/System/Volumes/Data';
    for (const line of mountinfo.split('\n')) {
        const [left, right] = line.split(' - ');
        const target = left.split(' ')[4];
        if (!right || !target || roots.includes(target) || !/^(ext[234]|btrfs|xfs|zfs|f2fs) /.test(right)) continue;
        if (/^\/(boot|etc|var\/lib\/(docker|kubelet)|run|proc|sys)\b/.test(target)) continue;
        roots.push(target.replace(/\\040/g, ' '));
        if (roots.length >= 12) break;
    }
    const stats = await Promise.all(roots.map(async path => {
        try {
            const f = await statfs(path);
            if (!f.blocks || !f.bsize) return null;
            const total = f.blocks * f.bsize, free = f.bavail * f.bsize;
            return { name: path === '/System/Volumes/Data' ? '/' : label(path), total, free, pct: pct(total - free, total) };
        } catch { return null; }
    }));
    return stats.filter(Boolean);
}

// Static commands only. Use a single bounded PowerShell invocation per sample.
const windowsScript = [
    '$ErrorActionPreference="SilentlyContinue"',
    '$d=Get-CimInstance Win32_PerfRawData_PerfDisk_PhysicalDisk -Filter "Name=\'_Total\'"',
    '$p=@(Get-CimInstance Win32_PageFileUsage)',
    '[pscustomobject]@{read=$d.DiskReadBytesPersec;write=$d.DiskWriteBytesPersec;' +
    'swapTotal=($p|Measure-Object AllocatedBaseSize -Sum).Sum;swapUsed=($p|Measure-Object CurrentUsage -Sum).Sum;' +
    'net=@(Get-NetAdapterStatistics|Select-Object Name,ReceivedBytes,SentBytes);' +
    'processes=@(Get-Process|Select-Object Id,Name,WorkingSet64,CPU)}|ConvertTo-Json -Depth 3 -Compress'
].join(';');
async function platformData() {
    const mac = process.platform === 'darwin';
    if (process.platform === 'win32') {
        const data = JSON.parse(await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', windowsScript]) || '{}');
        return {
            read: data.read, write: data.write,
            swapTotal: data.swapTotal == null ? null : data.swapTotal * MiB,
            swapUsed: data.swapUsed == null ? null : data.swapUsed * MiB,
            net: (data.net ?? []).map(n => ({ name: label(n.Name), rx: n.ReceivedBytes, tx: n.SentBytes })),
            jobs: (data.processes ?? []).filter(p => p.Id > 0).map(p => ({ pid: p.Id, name: label(p.Name), rss: p.WorkingSet64, cpuSeconds: p.CPU })),
        };
    }
    const [mem, swap, net, disk, gpu, jobs, mounts] = await Promise.all([
        mac ? run('/usr/bin/vm_stat', []) : text('/proc/meminfo'),
        mac ? run('/usr/sbin/sysctl', ['-n', 'vm.swapusage']) : '',
        mac ? run('/usr/sbin/netstat', ['-ibn']) : text('/proc/net/dev'),
        mac ? run('/usr/sbin/ioreg', ['-r', '-c', 'IOBlockStorageDriver', '-d', '1', '-l']) : text('/proc/diskstats'),
        mac ? run('/usr/sbin/ioreg', ['-r', '-c', 'IOAccelerator', '-d', '1', '-l']) : '',
        run('/bin/ps', ['-axo', 'pid=,pcpu=,rss=,comm=']),
        mac ? '' : text('/proc/self/mountinfo'),
    ]);
    const appleGpu = gpu.match(/"Device Utilization %"=(\d+)/);
    return { ...(mac ? macMemory(mem, swap) : linuxMemory(mem)), net: networkCounters(net, mac),
        ...diskCounters(disk, mac, name => existsSync('/sys/block/' + name)), jobs: processes(jobs), mounts,
        gpuPct: appleGpu ? Number(appleGpu[1]) : null };
}

export function hostSampler() {
    let previous;
    return async () => {
        const now = performance.now(), cpus = os.cpus(), total = os.totalmem();
        const counters = await platformData().catch(() => ({ net: [], jobs: [] }));
        const seconds = (now - previous?.now) / 1000;
        const estimate = Number.isFinite(counters.available);
        const available = Math.min(total, estimate ? counters.available : os.freemem());
        const interfaces = counters.net.map(n => {
            const old = previous?.net.find(o => o.name === n.name);
            return { name: n.name, download: rate(n.rx, old?.rx, seconds), upload: rate(n.tx, old?.tx, seconds) };
        });
        const traffic = key => {
            const valid = interfaces.map(n => n[key]).filter(Number.isFinite);
            return valid.length ? sum(valid) : null;
        };
        const times = new Map();
        const jobs = counters.jobs.map(({ name, pid, rss, cpu, cpuSeconds }) => {
            if (cpuSeconds != null) {
                times.set(pid, cpuSeconds);
                cpu = rate(cpuSeconds * 1000, previous?.times.get(pid) * 1000, seconds);
                if (cpu != null) cpu /= 10;
            }
            return { name, pid, rss, cpu: cpu ?? null };
        });
        const host = {
            name: label(os.hostname()), platform: process.platform, model: label(cpus[0]?.model ?? os.arch()),
            cpuCount: cpus.length, ...cpuUsage(cpus, previous?.cpus), uptime: os.uptime(),
            load: process.platform === 'win32' ? null : os.loadavg(), load1: os.loadavg()[0],
            available, total, estimate, ramUsedGiB: Math.round((total - available) / GiB * 10) / 10,
            ramTotalGiB: Math.round(total / GiB * 10) / 10, ramPct: pct(total - available, total),
            swapTotal: counters.swapTotal, swapUsed: counters.swapUsed, compressed: counters.compressed,
            volumes: await volumes(counters.mounts || ''), interfaces, download: traffic('download'), upload: traffic('upload'),
            read: rate(counters.read, previous?.read, seconds), write: rate(counters.write, previous?.write, seconds),
            gpuPct: counters.gpuPct, processCount: jobs.length, jobs,
        };
        previous = { cpus, now, times, net: counters.net, read: counters.read, write: counters.write };
        return host;
    };
}
