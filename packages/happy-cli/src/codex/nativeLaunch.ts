import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { parse } from 'smol-toml';
import { baseCodexHome } from '@/agentProfiles/codexConfig';
import type { WorktreeService } from '@/worktree/service';

// app-server rejects --profile. Apply the selected layer via the private thread
// config on start, resume and fork. Never put its contents in argv or metadata.
export function codexProfile(name: string, home = baseCodexHome()): Record<string, unknown> {
    if (!/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(name)) throw new Error('Invalid Codex profile name');
    const file = join(home, `${name}.config.toml`);
    try {
        if (existsSync(file)) return parse(readFileSync(file, 'utf8'));
        const base = join(home, 'config.toml');
        if (existsSync(base)) {
            const profiles = parse(readFileSync(base, 'utf8')).profiles as Record<string, unknown> | undefined;
            const legacy = profiles && Object.hasOwn(profiles, name) && profiles[name];
            if (legacy && typeof legacy === 'object' && !Array.isArray(legacy)) return legacy as Record<string, unknown>;
        }
    } catch {
        throw new Error(`Could not read Codex profile "${name}". Check the TOML file.`);
    }
    throw new Error(`Codex profile "${name}" not found`);
}

export async function newCodexWorktree(service: WorktreeService, cwd: string) {
    const source = realpathSync(cwd);
    const { repoRoot } = await service.info(source);
    const subdir = relative(repoRoot, source);
    if (isAbsolute(subdir) || subdir.split(sep).includes('..')) throw new Error('Directory outside repository');
    const { worktreePath } = await service.create({
        path: repoRoot, branch: `codex/vh-${randomUUID().slice(0, 12)}`,
        baseRef: 'HEAD', location: undefined, waitForSetup: true,
    });
    const dest = realpathSync(join(worktreePath, subdir));
    const rel = relative(worktreePath, dest);
    if (isAbsolute(rel) || rel.split(sep).includes('..')) throw new Error('Directory outside new worktree');
    return dest;
}
