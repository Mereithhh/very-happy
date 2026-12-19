import { z } from 'zod';
import bundledLatestModels from './latestModels.json';

/**
 * "Follow latest" model defaults (B-844, spec 2026-10-model-follow-latest).
 *
 * The code default model of claude / codex / gemini is the sentinel `latest`,
 * never a concrete id: it resolves at send time to the newest model of ONE
 * tier (Claude Opus, Codex sol, Gemini pro — never across tiers, cost differs
 * too much) that the session's wrapper can actually run. `latest` itself is
 * never put on the wire to a CLI: released CLIs would pass it to
 * `--model`/`turn/start` verbatim and fail.
 *
 * latestModels.json is the only place "latest" is maintained in the repo. The
 * server serves it at `GET /v1/models/latest` and an operator can replace it
 * there without a release (VH_LATEST_MODELS_FILE); web and `very-happy spawn`
 * read the server copy and fall back to this one.
 */
export const LATEST_MODEL_MODE = 'latest';

export function isLatestModelMode(model: string | null | undefined): boolean {
    return model === LATEST_MODEL_MODE;
}

export const LATEST_MODEL_AGENTS = ['claude', 'codex', 'gemini', 'agy', 'dsh'] as const;
export type LatestModelAgent = typeof LATEST_MODEL_AGENTS[number];

export const LatestModelEntrySchema = z.object({
    model: z.string().min(1),
    label: z.string().optional(),
    /** What a machine/wrapper must have to run it. Absent = nothing provable
     *  without the session's own catalog. */
    requires: z.object({
        /** Wrapper capability (session metadata.capabilities) — AGENTS.md rule 14. */
        capability: z.string().optional(),
        /** very-happy-cli version that first advertises `capability`; only used
         *  before a session exists (launcher label). */
        cliVersion: z.string().optional(),
        /** First agent CLI (codex) whose bundled `model/list` carries the model. */
        agentVersion: z.string().optional(),
    }).optional(),
    /** The model also runs as `<model>[1m]` (Claude Code's 1M-context marker).
     *  Follow-latest sends that form wherever the entry is proven runnable by
     *  `requires` (B-883): the wrapper capability that first carried the model
     *  shipped with a Claude Code that accepts its `[1m]` twin. A wrapper that
     *  proves the model only through its catalog gets the plain id. */
    longContext: z.boolean().optional(),
});
export type LatestModelEntry = z.infer<typeof LatestModelEntrySchema>;

export const LatestModelTierSchema = z.object({
    tier: z.string(),
    /** Regex source matching every id of the tier; its capture groups are the
     *  version (`claude-opus-5-5` → 5,5; `gpt-6.1-sol` → 6.1). */
    pattern: z.string(),
    /** Known models of the tier, newest first. */
    models: z.array(LatestModelEntrySchema),
});
export type LatestModelTier = z.infer<typeof LatestModelTierSchema>;

export const LatestModelTableSchema = z.object({
    version: z.number(),
    updatedAt: z.string().optional(),
    agents: z.object({
        claude: LatestModelTierSchema.optional(),
        codex: LatestModelTierSchema.optional(),
        gemini: LatestModelTierSchema.optional(),
        agy: LatestModelTierSchema.optional(),
        dsh: LatestModelTierSchema.optional(),
    }).passthrough(),
}).passthrough();
export type LatestModelTable = z.infer<typeof LatestModelTableSchema>;

/** Response of `GET /v1/models/latest`. */
export const LatestModelsResponseSchema = z.object({
    table: LatestModelTableSchema,
    source: z.enum(['bundled', 'configured']),
});
export type LatestModelsResponse = z.infer<typeof LatestModelsResponseSchema>;

/**
 * latestModels.json — evidence (2026-10-30, kept in the B-844 PR):
 * - Claude: claude-agent-sdk 0.3.306 / Claude Code 2.1.306 knows no Opus newer
 *   than claude-opus-5-5; Opus 5.5 needs wrapper capability claude-opus-5-5-v1
 *   (CLI >= 0.2.149, B-487). Re-checked 2026-11-10 on SDK 0.3.322 / CC 2.1.322
 *   (B-907): still no newer Opus; again 2026-11-21 on SDK 0.3.330 / CC
 *   2.1.330 (B-949: newest per family fable-5-2 / opus-5-5 / sonnet-5-5 /
 *   haiku-5-5). The table holds the Opus tier only — follow
 *   latest never crosses to Fable (B-844); Fable's newest (now claude-fable-5-2,
 *   capability claude-fable-5-2-v1) is the picker's family pick (web
 *   modelModeOptions).
 * - Codex: the sol tier is the flagship — it is `isDefault` in Codex 0.160+'s
 *   `model/list`. Bundled catalogs: gpt-6-sol from 0.157.0, gpt-6.1-sol from
 *   0.160.0 (bisected over 0.154–0.166; re-checked 2026-11-06 for B-893,
 *   gpt-6.1-terra from 0.165.0). gpt-6.2-sol (and gpt-6.2-astra) from 0.169.1
 *   — absent in 0.169.0, bisected 2026-11-21 for B-949; Codex 0.171.0's
 *   app-server `model/list` marks gpt-6.2-sol `isDefault`. `agentVersion` is that catalog threshold, not
 *   a run threshold: `codex exec -m` ran gpt-6.1-sol/terra, gpt-6-sol/luna/astra
 *   end to end on llm-hub with Codex 0.154.0 and 0.167.0 (B-893). Follow-latest
 *   still only resolves to what a wrapper proves; the picker lists the rest
 *   marked (web codexModelGate).
 * - Gemini: gemini-3.1-pro-preview is the newest pro in the picker; Gemini
 *   sessions resolve it only from their own published catalog.
 */
export const BUNDLED_LATEST_MODELS: LatestModelTable = LatestModelTableSchema.parse(bundledLatestModels);

export type CatalogEntryLike = { code: string; value?: string; resolvedModel?: string | null };

/**
 * Where the resolution runs:
 * - `session`: a live session — its wrapper capabilities and published catalog
 *   are the only proof (versions never decide what a wrapper can do).
 * - `machine`: no session yet (new-session dialog with a machine): the
 *   machine's CLI / agent versions and a recent session's catalog. Only picks
 *   the label — the real send is resolved again once the session exists.
 * - `none`: no machine (settings page): newest known.
 */
export type LatestModelContext = (
    | { kind: 'session'; capabilities?: readonly string[] | null; catalog?: readonly CatalogEntryLike[] | null; configuredModel?: string | null }
    | { kind: 'machine'; cliVersion?: string | null; agentVersion?: string | null; catalog?: readonly CatalogEntryLike[] | null; configuredModel?: string | null }
    | { kind: 'none'; catalog?: readonly CatalogEntryLike[] | null; configuredModel?: string | null }
) & {
    /** B-883b: the wrapper recorded that this machine's account/provider refused 1M — follow latest without `[1m]`. */
    longContextUnsupported?: boolean;
};

/**
 * Agents whose machine configuration may name a model (Codex config.toml /
 * profile, Gemini settings). Following latest never overrides it: a model the
 * user wrote on the machine wins, and a custom provider may not serve the
 * newest catalog id. Only an explicit pick in Very Happy does (B-844 review).
 * The wrapper reports it as `metadata.configuredModel`: a string = pinned on
 * the machine, null = nothing pinned, absent = an older wrapper that cannot
 * tell — then nothing is sent either, as before follow-latest.
 */
export const MACHINE_CONFIG_AGENTS: readonly string[] = ['codex', 'gemini'];

/**
 * B-883: Claude's machine config (settings.json `model`, `ANTHROPIC_MODEL`)
 * wins over follow-latest too. Unlike MACHINE_CONFIG_AGENTS an unknown config
 * (absent: an older wrapper, or one that reports it only after a turn) still
 * follows latest — Claude's default model was always sent.
 */
export const CONFIG_PIN_AGENTS: readonly string[] = [...MACHINE_CONFIG_AGENTS, 'claude', 'agy', 'dsh'];

export const LONG_CONTEXT_MARKER = '[1m]';

/**
 * B-883b: `metadata.longContextUnsupported` — the account/provider behind this
 * wrapper refused a 1M-context request (machine-level memory, the wrapper is
 * the writer). Absent/null = no such evidence.
 */
export type LongContextUnsupported = { reason: string; at: number };

/** Session event kinds (`{ type: 'message', kind }`) for the retry notice and the explicit-1M failure. */
export const LONG_CONTEXT_FALLBACK_EVENT_KIND = 'claude-long-context-fallback';
export const LONG_CONTEXT_REFUSED_EVENT_KIND = 'claude-long-context-refused';
/** The refusal came after the turn had done work: switched to the plain id, nothing resent. */
export const LONG_CONTEXT_INTERRUPTED_EVENT_KIND = 'claude-long-context-interrupted';

/** Whitelisted read (AGENTS #14: an unexpected shape never drops the metadata). */
export function readLongContextUnsupported(value: unknown): LongContextUnsupported | null {
    if (!value || typeof value !== 'object') return null;
    const { reason, at } = value as { reason?: unknown; at?: unknown };
    if (typeof reason !== 'string' || typeof at !== 'number' || !Number.isFinite(at)) return null;
    return { reason: reason.slice(0, 300), at };
}

export type LatestModelResolution = {
    /** Concrete id to send (Claude: `[1m]` form where proven, B-883), or
     *  null = the machine's own default (send nothing). */
    model: string | null;
    /** Newest id of the tier anyone knows of (table ∪ catalog). */
    newest: string | null;
    /** Display label of `model` (falls back to the id). */
    label: string | null;
    /** True when this machine/wrapper cannot run `newest`. */
    limited: boolean;
    /** The model the machine's own configuration pins; `model` is then null. */
    configured: string | null;
};

function compilePattern(source: string): RegExp | null {
    try {
        return new RegExp(source);
    } catch {
        return null;
    }
}

/** Numeric version of `model` within the tier, or null when not in the tier. */
export function tierVersion(tier: Pick<LatestModelTier, 'pattern'>, model: string): number[] | null {
    const match = compilePattern(tier.pattern)?.exec(model);
    if (!match) return null;
    return match.slice(1).filter((part) => part !== undefined).map((part) => Number(part));
}

/** >0 when a is newer. Missing trailing parts count as 0 (gpt-6-sol == 6.0). */
export function compareTierVersions(a: readonly number[], b: readonly number[]): number {
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
        const diff = (a[i] ?? 0) - (b[i] ?? 0);
        if (diff !== 0) return diff;
    }
    return 0;
}

/** Strict semver-ish `a < b` on dotted numbers; unparsable → null. */
function versionBelow(a: string, b: string): boolean | null {
    const parse = (value: string) => {
        const core = value.trim().replace(/^v/, '').split(/[-+]/)[0];
        const parts = core.split('.').map((part) => Number(part));
        return parts.length > 0 && parts.every((part) => Number.isInteger(part) && part >= 0) ? parts : null;
    };
    const left = parse(a);
    const right = parse(b);
    if (!left || !right) return null;
    return compareTierVersions(left, right) < 0;
}

function catalogTierIds(tier: LatestModelTier, catalog: readonly CatalogEntryLike[] | null | undefined): Map<string, string> {
    const ids = new Map<string, string>();
    for (const entry of catalog ?? []) {
        for (const id of [entry.resolvedModel, entry.code]) {
            if (typeof id === 'string' && tierVersion(tier, id) && !ids.has(id)) {
                ids.set(id, entry.code === id && entry.value ? entry.value : id);
            }
        }
    }
    return ids;
}

function entryRunnable(entry: LatestModelEntry, ctx: LatestModelContext, catalogIds: Map<string, string>): boolean {
    if (catalogIds.has(entry.model)) return true;
    const requires = entry.requires;
    if (ctx.kind === 'session') {
        return !!requires?.capability && (ctx.capabilities ?? []).includes(requires.capability);
    }
    if (ctx.kind === 'machine') {
        // Unknown version = can't tell; the label shows the table's answer and
        // the session-time resolution makes the real (capability) decision.
        if (requires?.cliVersion && ctx.cliVersion && versionBelow(ctx.cliVersion, requires.cliVersion) === true) return false;
        if (requires?.agentVersion && ctx.agentVersion && versionBelow(ctx.agentVersion, requires.agentVersion) === true) return false;
        return true;
    }
    return true;
}

export function getLatestModelTier(table: LatestModelTable | null | undefined, agent: string | null | undefined): LatestModelTier | null {
    if (agent === 'agy' && !table?.agents.agy) return getLatestModelTier(table, 'gemini');
    if (agent !== 'claude' && agent !== 'codex' && agent !== 'gemini' && agent !== 'dsh' && agent !== 'agy') return null;
    const tier = table?.agents?.[agent] ?? BUNDLED_LATEST_MODELS.agents[agent];
    return tier && compilePattern(tier.pattern) ? tier : (BUNDLED_LATEST_MODELS.agents[agent] ?? null);
}

/**
 * Newest model of the agent's tier that `ctx` can run. Candidates are the
 * tier ids in the catalog (the wrapper itself says it can run them) plus the
 * table entries `ctx` proves runnable; the highest version wins.
 */
export function resolveLatestModel(
    table: LatestModelTable | null | undefined,
    agent: string | null | undefined,
    ctx: LatestModelContext,
): LatestModelResolution {
    const tier = getLatestModelTier(table, agent);
    if (!tier) return { model: null, newest: null, label: null, limited: false, configured: null };
    // DeepSeek ACP wraps ids in opaque provider/model pairs. Keep their wire
    // values for selection, and compare only models on the API-key route.
    if (agent === 'dsh') return resolveFlash(ctx, tier);
    const catalogIds = catalogTierIds(tier, ctx.catalog);
    const labels = new Map<string, string>();
    const known: string[] = [];
    const runnable: string[] = [];
    const longContext = new Set<string>();
    for (const entry of tier.models) {
        if (!tierVersion(tier, entry.model)) continue;
        labels.set(entry.model, entry.label ?? entry.model);
        known.push(entry.model);
        if (entryRunnable(entry, ctx, catalogIds)) runnable.push(entry.model);
        if (entry.longContext && entryRunnable(entry, ctx, new Map())) longContext.add(entry.model);
    }
    for (const [id, label] of catalogIds) {
        if (!labels.has(id)) labels.set(id, label);
        known.push(id);
        runnable.push(id);
    }
    const newestOf = (ids: string[]): string | null => {
        let best: { id: string; version: number[] } | null = null;
        for (const id of ids) {
            const version = tierVersion(tier, id)!;
            if (!best || compareTierVersions(version, best.version) > 0) best = { id, version };
        }
        return best?.id ?? null;
    };
    const newest = newestOf(known);
    if (CONFIG_PIN_AGENTS.includes(agent ?? '')) {
        const configured = typeof ctx.configuredModel === 'string' && ctx.configuredModel.trim() ? ctx.configuredModel.trim() : null;
        // A live Codex/Gemini session whose wrapper does not report its machine
        // config proves nothing about it: send nothing (pre-follow-latest behavior).
        const unknownConfig = MACHINE_CONFIG_AGENTS.includes(agent ?? '') && ctx.kind === 'session' && ctx.configuredModel === undefined;
        if (configured || unknownConfig) {
            return { model: null, newest, label: configured, limited: false, configured };
        }
    }
    const model = newestOf(runnable);
    const sameVersion = model !== null && newest !== null
        && compareTierVersions(tierVersion(tier, model)!, tierVersion(tier, newest)!) === 0;
    return {
        model: model && longContext.has(model) && !ctx.longContextUnsupported ? model + LONG_CONTEXT_MARKER : model,
        newest,
        label: model ? labels.get(model) ?? model : null,
        limited: newest !== null && !sameVersion,
        configured: null,
    };
}

/**
 * True when `model` is what "latest" resolves to in `ctx` — picking it in a
 * session means "follow latest", not "pin this id" (B-844).
 */
export function isResolvedLatestModel(
    table: LatestModelTable | null | undefined,
    agent: string | null | undefined,
    ctx: LatestModelContext,
    model: string | null | undefined,
): boolean {
    if (!model) return false;
    const resolved = resolveLatestModel(table, agent, ctx);
    return resolved.model !== null && resolved.model === model;
}

/** Parse a server/localStorage copy; anything invalid → null (caller falls back to the bundle). */
export function parseLatestModelTable(value: unknown): LatestModelTable | null {
    const parsed = LatestModelTableSchema.safeParse(value);
    if (!parsed.success) return null;
    for (const agent of LATEST_MODEL_AGENTS) {
        const tier = parsed.data.agents[agent];
        if (tier && !compilePattern(tier.pattern)) return null;
    }
    return parsed.data;
}

/** DSH returns JSON tuples, while older adapters return bare model ids. */
export function dshApiModelId(code: string): string | null {
    if (!code.startsWith('[')) return code;
    try {
        const route: unknown = JSON.parse(code);
        return Array.isArray(route) && route.length === 2 && route[0] === 'deepseek-official' && typeof route[1] === 'string'
            ? route[1] : null;
    } catch { return null; }
}

export const DSH_FLASH_ALIAS = 'deepseek-flash';

/** The official name follows releases. A gateway may instead publish only
 * versioned snapshots. Never infer a model from catalog order or another tier. */
export function latestFlashCode(codes: readonly string[], tier = BUNDLED_LATEST_MODELS.agents.dsh!): string | null {
    let best: { code: string; version: number[] } | undefined;
    for (const code of codes) {
        const id = dshApiModelId(code);
        if (id === DSH_FLASH_ALIAS) return code;
        if (!id || !tierVersion(tier, id)) continue;
        const parts = /^deepseek-v(\d+)(?:[.-](\d+))?-flash(?:-(\d{4,8}))?$/.exec(id);
        if (!parts) continue;
        const version = [Number(parts[1]), Number(parts[2] ?? 0), Number(parts[3] ?? 0)];
        if (!best || compareTierVersions(version, best.version) > 0) best = { code, version };
    }
    return best?.code ?? null;
}

function resolveFlash(ctx: LatestModelContext, tier: LatestModelTier): LatestModelResolution {
    const pin = ctx.configuredModel?.trim() || null;
    const current = latestFlashCode((ctx.catalog ?? []).map(entry => entry.code), tier);
    const model = pin ? null : current ?? (ctx.kind === 'session' ? null : DSH_FLASH_ALIAS);
    return { model, newest: current ?? DSH_FLASH_ALIAS, configured: pin, limited: false,
        label: pin ?? ctx.catalog?.find(entry => entry.code === model)?.value ?? model };
}
