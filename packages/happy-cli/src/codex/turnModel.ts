import type { SessionEnvelope } from '@slopus/happy-wire';

/**
 * B-844c/B-844d: the model a Codex turn runs, and the model facts the wrapper
 * publishes.
 *
 * Codex app-server keeps a `turn/start` model as the thread's model for every
 * later turn that omits one, and keeps it across `thread/resume` (a restarted
 * wrapper) — so omitting `model` means "stay on the thread's model", which is
 * the `send` contract ("without --model the session keeps its model").
 *
 * Only an explicit reset (`meta.model === null`, the web following the
 * machine config) names the machine default (config/read's pinned model, else
 * model/list's isDefault): omitting would leave an earlier pick in force
 * (QA22b P2-A, rollout luna > luna > luna). Naming the default on every turn
 * without a model (B-844c) overrode the thread's model whenever the wrapper's
 * in-memory pick was lost — `send --resume`, an abort (QA23).
 */
export function resolveCodexTurnModel(
    mode: { model?: string; modelReset?: boolean },
    machineDefault: string | undefined,
): string | undefined {
    if (mode.model) return mode.model;
    return mode.modelReset ? machineDefault || undefined : undefined;
}

/**
 * What the wrapper publishes: `currentModelCode` = the model the thread runs;
 * `stickyModel` = a model it keeps that the machine config would not choose
 * (the web sends `model: null` to reset it while following the config), null
 * when it runs the machine default. Before a thread exists the pending
 * explicit pick stands in.
 */
export function codexModelFacts(input: {
    threadModel: string | null | undefined;
    pendingModel: string | undefined;
    machineDefault: string | undefined;
}): { stickyModel: string | null; currentModelCode?: string } {
    const { threadModel, pendingModel, machineDefault } = input;
    if (!threadModel) return { stickyModel: pendingModel ?? null };
    return {
        stickyModel: threadModel !== machineDefault ? threadModel : null,
        currentModelCode: threadModel,
    };
}

/** Match a native turn/start receipt to its own root answer. A fast app-server
 * can stream the whole turn in the same read as the receipt, before await
 * resumes. Hold only protocol writes during that opening RPC, in arrival order. */
export class CodexTurnModels {
    private readonly selectedByTurn = new Map<string, string>();
    private opening: Array<() => void> | null = null;
    activeNativeId: string | null = null;

    async trackStart<T extends { turn?: { id?: string | null } }>(
        request: () => Promise<T>, selected: string | null,
    ): Promise<T> {
        const writes: Array<() => void> = [];
        this.opening = writes;
        try {
            const result = await request();
            const id = result?.turn?.id;
            if (typeof id === 'string' && id && selected) this.selectedByTurn.set(id, selected);
            return result;
        } finally {
            this.opening = null;
            for (const write of writes) write();
        }
    }

    /** An autonomous turn inherits the model already confirmed on its thread. */
    opened(nativeTurnId: unknown, threadModel: string | null): void {
        this.activeNativeId = typeof nativeTurnId === 'string' && nativeTurnId ? nativeTurnId : null;
        if (this.activeNativeId && threadModel && !this.opening && !this.selectedByTurn.has(this.activeNativeId)) {
            this.selectedByTurn.set(this.activeNativeId, threadModel);
        }
    }

    write(envelope: SessionEnvelope, emit: (model?: string) => void): void {
        const write = () => {
            const rootAnswer = envelope.role === 'agent' && envelope.turn && !envelope.subagent
                && envelope.ev.t === 'text' && !envelope.ev.thinking;
            emit(rootAnswer && envelope.turn ? this.selectedByTurn.get(envelope.turn) : undefined);
        };
        if (this.opening) this.opening.push(write);
        else write();
    }
}
