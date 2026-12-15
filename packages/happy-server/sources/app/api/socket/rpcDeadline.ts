// A verified copy can require a source read, a native fork and a read-back.
// Let these finish on either transport. Never trust a client-supplied timeout.
const COPY_METHODS = new Set([
    'claude-list-rewind-points', 'claude-rewind-before-message', 'claude-fork-session', 'claude-fork-completed-turns',
    'codex-list-rewind-points', 'codex-rewind-before-message', 'codex-fork-thread', 'codex-fork-completed-turns',
    'prepare-acp-branch',
    'agy-rewind-before-message',
]);

export function rpcCallTimeout(scopedMethod: string): number {
    const method = scopedMethod.slice(scopedMethod.indexOf(':') + 1);
    if (COPY_METHODS.has(method)) return 90_000;
    // Daemon startup alone can take 25s plus project assignment and transport.
    return method === 'spawn-happy-session' ? 40_000 : 30_000;
}
