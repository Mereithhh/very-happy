/** A request to stop a wrapper is not proof that its descendants released the thread. */
export function waitForTreeStop(stop: (settled: (ok: boolean) => void) => boolean, timeoutMs: number): Promise<boolean> {
    return new Promise(resolve => {
        const timer = setTimeout(() => resolve(false), timeoutMs);
        timer.unref?.();
        const finish = (ok: boolean) => { clearTimeout(timer); resolve(ok); };
        if (!stop(finish)) finish(false);
    });
}

/** npm can preserve the entrypoint's mtime. Confirm the exact installed version
 * on disk before attempting the normal guarded handover in that case. */
export function bundleChanged(mtimeChanged: boolean, running: string, update: { state: string; version?: string | null } | null | undefined,
    readVersion: () => unknown): boolean {
    if (mtimeChanged) return true;
    if (update?.state !== 'installed' || !update.version || update.version === running) return false;
    try { return readVersion() === update.version; } catch { return false; }
}

/** A 60s heartbeat can coincide with every 5s/15s background poll. Wait
 * briefly for a gap. Busy workers and lost ownership always veto handover. */
export async function handoverWindow(busy: () => boolean, owns: () => boolean): Promise<boolean> {
    for (let i = 0; i < 10 && owns() && busy(); i++) {
        await new Promise(resolve => setTimeout(resolve, 211));
    }
    return owns() && !busy();
}
