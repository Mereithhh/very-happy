import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { compareTierVersions, getLatestModelTier, latestFlashCode, tierVersion } from '@slopus/happy-wire';
import { piAgentDir } from '@/modules/modelConfig/harnesses/pi';

export function piHasModelPin(cwd: string, env: NodeJS.ProcessEnv = process.env, home = homedir()): boolean {
    return [piAgentDir({ home, env }), join(cwd, '.pi')].some(dir => {
        try {
            const settings = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'));
            return !!settings.defaultModel || !!settings.enabledModels?.length;
        } catch (error) {
            // Preserve malformed, commented or unreadable configuration too.
            return (error as NodeJS.ErrnoException).code !== 'ENOENT';
        }
    });
}

/** Only use the provider Pi actually authenticated. Unknown families stay native. */
export function newerPiModel(current: string, available: readonly string[]): string | null {
    const slash = current.indexOf('/');
    if (slash < 1 || !available.includes(current)) return null;
    const prefix = current.slice(0, slash + 1);
    const id = current.slice(prefix.length);
    const ids = available.filter(code => code.startsWith(prefix)).map(code => code.slice(prefix.length));
    if (latestFlashCode([id])) {
        const latest = latestFlashCode(ids);
        return latest && latest !== id ? prefix + latest : null;
    }
    const family = /^claude-(opus|sonnet|haiku|fable)-/.exec(id)?.[1];
    const tier = family ? { pattern: '^claude-' + family + '-([0-9]+)(?:-([0-9]{1,2}))?$' }
        : ['codex', 'gemini'].map(agent => getLatestModelTier(null, agent)).find(t => t && tierVersion(t, id));
    if (!tier) return null;
    let best = tierVersion(tier, id);
    if (!best) return null;
    let newer: string | null = null;
    for (const candidate of ids) {
        const version = tierVersion(tier, candidate);
        if (version && compareTierVersions(version, best) > 0) {
            newer = prefix + candidate;
            best = version;
        }
    }
    return newer;
}
