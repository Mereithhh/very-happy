import { accessSync, constants, lstatSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { projectPath } from '@/projectPath';
import { globalPrefixForPackage } from '@/update/installLocation';

const slotName = /^slot-[a-zA-Z0-9]{6}$/;
const privateRoot = (prefix: string) => join(prefix, 'lib', 'very-happy-codex');
const packageDir = (prefix: string) => join(prefix, 'lib', 'node_modules', '@openai', 'codex');

function trustedDir(dir: string): boolean {
    const stat = lstatSync(dir);
    return stat.isDirectory() && stat.uid === process.getuid?.() && (stat.mode & 0o022) === 0;
}

function installedBinary(slot: string): string {
    if (!trustedDir(slot)) throw new Error('Unsafe Codex install directory');
    const pkg = packageDir(slot);
    const bin = join(slot, 'bin', 'codex');
    const target = realpathSync(bin);
    if (target !== realpathSync(slot) + '/lib/node_modules/@openai/codex/bin/codex.js'
        || !lstatSync(target).isFile() || JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8')).name !== '@openai/codex') {
        throw new Error('Unexpected Codex executable');
    }
    accessSync(bin, constants.X_OK);
    return bin;
}

function selectedSlot(root: string): string | null {
    if (!trustedDir(root)) throw new Error('Unsafe Codex installation root');
    let slot: string;
    try { slot = readlinkSync(join(root, 'current')); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
    if (!slotName.test(slot)) throw new Error('Invalid Codex selection');
    return slot;
}

/** Only Very Happy uses this selection. Shell PATH and the original binary stay untouched. */
export function codexExecutable(packagePath = projectPath()): string {
    const prefix = globalPrefixForPackage(packagePath);
    if (prefix) {
        try {
            const root = privateRoot(prefix);
            const slot = selectedSlot(root);
            if (slot) return installedBinary(join(root, slot));
        } catch { /* Missing or unusable selection: keep ordinary command resolution. */ }
    }
    return 'codex';
}

/** Avoid asking npm to overwrite a user's shim, standalone binary or unrelated symlink. */
export function needsPrivateCodex(prefix: string, resolved?: string | null): boolean {
    const bin = join(prefix, 'bin', 'codex');
    if (resolved) {
        try { if (realpathSync(resolved) !== realpathSync(bin)) return true; }
        catch { return true; }
    }
    try { lstatSync(privateRoot(prefix)); return true; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    try {
        const info = lstatSync(bin);
        if (!info.isSymbolicLink()) return true;
        try { return realpathSync(bin) !== join(realpathSync(prefix), 'lib/node_modules/@openai/codex/bin/codex.js'); }
        catch { return true; }
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
        throw error;
    }
}

/** Stage in a fresh directory. Validate before publishing the relative symlink.
 * A failed update never changes the previous selection. */
export async function stageCodex(prefix: string) {
    const root = privateRoot(prefix);
    await mkdir(root, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
    const previous = selectedSlot(root);
    const slot = await mkdtemp(join(root, 'slot-'));
    const name = slot.slice(root.length + 1);
    const link = join(root, '.' + name);
    let committed = false;
    return {
        prefix: slot,
        binary: () => installedBinary(slot),
        async commit() {
            if (selectedSlot(root) !== previous) throw new Error('Codex selection changed');
            installedBinary(slot);
            if (previous) await writeFile(join(slot, '.previous'), previous, { flag: 'wx', mode: 0o600 });
            await symlink(name, link);
            await rename(link, join(root, 'current'));
            committed = true;
            // Keep the last working release for rollback. Only retire our own
            // validated predecessor, never unrelated files or in-flight stages.
            if (previous) {
                try {
                    const old = readFileSync(join(root, previous, '.previous'), 'utf8');
                    if (slotName.test(old) && old !== previous && old !== name && selectedSlot(root) === name) {
                        installedBinary(join(root, old));
                        await rm(join(root, old), { recursive: true });
                    }
                } catch { /* Cleanup cannot invalidate the committed selection. */ }
            }
        },
        async discard() {
            if (committed) return;
            await rm(link, { force: true });
            await rm(slot, { recursive: true, force: true });
        },
    };
}
