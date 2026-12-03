/**
 * B-586: `metadata.worktree` — set when a session starts inside a LINKED git
 * worktree (its toplevel `.git` is a file pointing at `<common>/worktrees/<n>`).
 * Pure FS, no `git` subprocess (wrapper start must stay fast); a snapshot at
 * start — a later `git switch` is not reflected. Main checkouts get nothing.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import type { RepoFs } from '@/sessions/repoIdentity';

export interface SessionWorktree { branch: string | null; root: string }

const realFs: RepoFs = {
    existsSync,
    isDirectory: (path) => { try { return statSync(path).isDirectory(); } catch { return false; } },
    readFileSync: (path) => readFileSync(path, 'utf8'),
};

export function resolveSessionWorktree(cwd: string, fs: RepoFs = realFs): SessionWorktree | null {
    let dir = resolve(cwd);
    for (let depth = 0; depth < 64; depth++) {
        const dotGit = resolve(dir, '.git');
        try {
            if (fs.existsSync(dotGit)) {
                if (fs.isDirectory(dotGit)) return null; // main checkout
                const gitdir = fs.readFileSync(dotGit).match(/^gitdir:\s*(.+?)\s*$/m)?.[1];
                if (!gitdir) return null;
                const absolute = isAbsolute(gitdir) ? gitdir : resolve(dir, gitdir);
                if (!/[\\/]\.git[\\/]worktrees[\\/][^\\/]+[\\/]?$/.test(absolute)) return null; // submodule etc.
                let branch: string | null = null;
                try {
                    const head = fs.readFileSync(resolve(absolute, 'HEAD')).trim();
                    const ref = head.match(/^ref:\s*refs\/heads\/(.+)$/)?.[1];
                    branch = ref ?? null;
                } catch { /* unreadable HEAD → branch unknown */ }
                return { branch, root: dir };
            }
        } catch {
            return null;
        }
        const parent = dirname(dir);
        if (parent === dir) break;
        dir = parent;
    }
    return null;
}

/** Spread into session metadata: `{ worktree }` only for linked worktrees. */
export function sessionWorktreeMetadata(cwd: string): { worktree?: SessionWorktree } {
    try {
        const worktree = resolveSessionWorktree(cwd);
        return worktree ? { worktree } : {};
    } catch {
        return {};
    }
}

export interface NativeWorktreeTransition {
    action: 'enter' | 'exit';
    path?: string;
}

function extractPathFromUnknown(value: unknown): string | undefined {
    if (!value) return undefined;
    if (typeof value === 'string') {
        const trimmed = value.trim();
        if (!trimmed) return undefined;
        if (trimmed.startsWith('{')) {
            try {
                const parsed = JSON.parse(trimmed);
                const nested = extractPathFromUnknown(parsed);
                if (nested) return nested;
            } catch { /* fall through to regex */ }
        }
        // Match explicit path fields or absolute paths in tool result prose (e.g. "Created worktree at /path/to/wt")
        const explicit = trimmed.match(/(?:worktree(?:_path|Path)?|path|directory|cwd)\s*[:=]\s*["'`]?(\/[^\s"'`<>,;]+|[A-Za-z]:\\[^\s"'`<>,;]+)/i);
        if (explicit?.[1]) return explicit[1].replace(/[.)]+$/, '');
        const atPath = trimmed.match(/\b(?:at|in|to)\s+["'`]?(\/[^\s"'`<>,;]+|[A-Za-z]:\\[^\s"'`<>,;]+)/i);
        if (atPath?.[1]) return atPath[1].replace(/[.)]+$/, '');
        if (isAbsolute(trimmed) && !trimmed.includes('\n')) return trimmed;
        return undefined;
    }
    if (Array.isArray(value)) {
        for (const entry of value) {
            const found = extractPathFromUnknown(entry);
            if (found) return found;
        }
        return undefined;
    }
    if (typeof value === 'object') {
        const record = value as Record<string, unknown>;
        for (const key of ['worktreePath', 'worktree_path', 'path', 'directory', 'cwd', 'root']) {
            if (typeof record[key] === 'string' && isAbsolute(record[key] as string)) {
                return record[key] as string;
            }
        }
        if (typeof record.text === 'string') {
            const found = extractPathFromUnknown(record.text);
            if (found) return found;
        }
        if (record.content !== undefined) {
            const found = extractPathFromUnknown(record.content);
            if (found) return found;
        }
    }
    return undefined;
}

/**
 * B-1018: Detect native worktree transitions (`EnterWorktree` / `ExitWorktree`)
 * from Claude tool invocations so session metadata (`path`, `worktree`) tracks
 * live worktree switches instead of freezing at startup cwd.
 */
export function extractNativeWorktreeTransition(
    toolName: string,
    toolInput: unknown,
    toolResult?: unknown,
): NativeWorktreeTransition | null {
    const normalized = toolName.trim();
    if (normalized === 'EnterWorktree' || normalized === 'enter_worktree') {
        const path = extractPathFromUnknown(toolResult) ?? extractPathFromUnknown(toolInput);
        return { action: 'enter', ...(path ? { path } : {}) };
    }
    if (normalized === 'ExitWorktree' || normalized === 'exit_worktree') {
        const path = extractPathFromUnknown(toolResult) ?? extractPathFromUnknown(toolInput);
        return { action: 'exit', ...(path ? { path } : {}) };
    }
    return null;
}
