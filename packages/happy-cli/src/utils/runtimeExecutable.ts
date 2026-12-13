import { accessSync, constants } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';

/** Use the spawned process's PATH, without executing another copy or a login shell. */
export function runtimeExecutable(command: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
    if (!command || /[\r\n\0]/.test(command)) return undefined;
    if (isAbsolute(command)) return command;
    if (!/^[\w.-]+$/.test(command)) return undefined;
    const suffixes = process.platform === 'win32' ? ['', ...(env.PATHEXT ?? '.EXE;.CMD').split(';')] : [''];
    for (const dir of (env.PATH ?? '').split(delimiter)) {
        if (!isAbsolute(dir)) continue;
        for (const suffix of suffixes) {
            const path = join(dir, command + suffix);
            try { accessSync(path, constants.X_OK); return path; } catch { /* next */ }
        }
    }
    return undefined;
}
