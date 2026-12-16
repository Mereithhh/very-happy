import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { codexExecutable, needsPrivateCodex, stageCodex } from './managedCodex';
import { createHarnessInstaller } from './harnessInstaller';

function binary(dir: string, version = '1.2.3') {
    const pkg = join(dir, 'lib/node_modules/@openai/codex');
    mkdirSync(join(pkg, 'bin'), { recursive: true });
    mkdirSync(join(dir, 'bin'), { recursive: true });
    writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: '@openai/codex', version: '1.2.3' }));
    writeFileSync(join(pkg, 'bin/codex.js'), '#!/bin/sh\necho codex-cli ' + version, {mode: 0o755});
    symlinkSync('../lib/node_modules/@openai/codex/bin/codex.js', join(dir, 'bin/codex'));
}
describe.skipIf(process.platform === 'win32')('managed Codex', () => {
    let root: string;
    let pkg: string;
    let bin: string;
    beforeEach(() => {
        root = mkdtempSync(join(tmpdir(), 'private-codex-'));
        pkg = join(root, 'lib/node_modules/very-happy-cli');
        bin = join(root, 'bin/codex');
        mkdirSync(pkg, { recursive: true });
        mkdirSync(dirname(bin));
    });
    afterEach(() => { rmSync(root, { recursive: true, force: true }); });
    it('preserves standalone launchers, verifies before activation and survives a failed upgrade', async () => {
        writeFileSync(bin, 'original');
        expect(needsPrivateCodex(root)).toBe(true);
        let version = '1.2.3';
        const publish = vi.fn();
        const installer = createHarnessInstaller({ runningPackageDir: pkg, publish, log: vi.fn(),
            canWrite: async path => path === join(root, 'lib'),
            afterInstall: async () => {}, cliUpdateBusy: () => false, commandOnPath: () => false,
            npm: async args => {
                expect(args).not.toContain('--force');
                expect(args).toContain('--ignore-scripts');
                const slot = args.find(a => a.startsWith('--prefix='))!.slice(9);
                expect(slot).not.toBe(root);
                binary(slot, version);
                return { code: 0, stdout: '' };
            } });
        await installer.request({ harness: 'codex' });
        await vi.waitFor(() => expect(installer.isRunning()).toBe(false));
        expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ state: 'installed' }));
        const selected = codexExecutable(pkg);
        expect(selected).toContain('very-happy-codex/slot-');
        version = '9.8.7';
        await installer.request({ harness: 'codex' });
        await vi.waitFor(() => expect(installer.isRunning()).toBe(false));
        expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ state: 'failed' }));
        expect(codexExecutable(pkg)).toBe(selected);
        expect(readFileSync(bin, 'utf8')).toBe('original');
    });
    it('keeps standard npm installs and refuses linked roots or unexpected binaries', async () => {
        binary(root);
        expect(needsPrivateCodex(root)).toBe(false);
        expect(needsPrivateCodex(root, bin)).toBe(false);
        writeFileSync(join(root, 'shim'), 'custom');
        expect(needsPrivateCodex(root, join(root, 'shim'))).toBe(true);
        const path = join(root, 'lib/very-happy-codex');
        symlinkSync(root, path);
        await expect(stageCodex(root)).rejects.toThrow('Unsafe');
        expect(codexExecutable(pkg)).toBe('codex');
        rmSync(path);
        const stage = await stageCodex(root);
        mkdirSync(join(stage.prefix, 'bin'));
        symlinkSync(bin, join(stage.prefix, 'bin/codex'));
        await expect(stage.commit()).rejects.toThrow();
        await stage.discard();
        expect(existsSync(stage.prefix)).toBe(false);
    });
    it('keeps one rollback version without accumulating copies', async () => {
        const slots = [];
        for (let i = 0; i < 3; i++) {
            const stage = await stageCodex(root);
            binary(stage.prefix);
            slots.push(stage.prefix);
            await stage.commit();
        }
        expect(slots.map(path => existsSync(path))).toEqual([false, true, true]);
    });
});
