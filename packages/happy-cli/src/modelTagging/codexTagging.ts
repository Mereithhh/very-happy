/**
 * B-985: request tagging for Codex sessions. Codex reads its model endpoint
 * from the thread's provider table (`model_providers.<id>.base_url`): a bound
 * account's `vh-<id>` table, or the machine's config.toml provider. These pure
 * functions find that address and point the table at the loopback forwarder;
 * the runner starts the forwarder (agentTagging.ts). Nothing here reads a file.
 */
import type { CodexProviderDef } from '@/agentProfiles/codexConfig';

export type CodexOverridesLike = { env: Record<string, string>; modelProvider?: string; config?: Record<string, unknown> };

function providerTable(overrides: CodexOverridesLike, id: string): Record<string, unknown> | undefined {
    const tables = overrides.config?.model_providers;
    const table = tables && typeof tables === 'object' ? (tables as Record<string, unknown>)[id] : undefined;
    return table && typeof table === 'object' && !Array.isArray(table) ? table as Record<string, unknown> : undefined;
}

/** Pure: the provider id and model endpoint this session's threads run on, or null when unknown (built-in providers carry no address here). */
export function codexUpstreamOf(overrides: CodexOverridesLike, providers: readonly CodexProviderDef[], defaultProvider: string): { providerId: string; baseUrl: string } | null {
    const providerId = overrides.modelProvider ?? defaultProvider;
    if (!/^[A-Za-z0-9_-]+$/.test(providerId)) return null;
    const fromTable = providerTable(overrides, providerId)?.base_url;
    const baseUrl = typeof fromTable === 'string' && fromTable ? fromTable : providers.find((p) => p.id === providerId)?.baseUrl;
    return baseUrl ? { providerId, baseUrl } : null;
}

/**
 * Pure: the same overrides with the provider's `base_url` replaced. A machine
 * provider (config.toml) becomes an explicit per-thread table so the id still
 * resolves; every other field of the table, including its credential entries,
 * is kept as it was.
 */
export function retargetCodexOverrides(overrides: CodexOverridesLike, providers: readonly CodexProviderDef[], defaultProvider: string, baseUrl: string): CodexOverridesLike {
    const providerId = overrides.modelProvider ?? defaultProvider;
    const table = providerTable(overrides, providerId) ?? providers.find((p) => p.id === providerId)?.table ?? {};
    const existing = overrides.config?.model_providers && typeof overrides.config.model_providers === 'object'
        ? overrides.config.model_providers as Record<string, unknown>
        : {};
    return {
        ...overrides,
        modelProvider: providerId,
        config: { ...overrides.config, model_providers: { ...existing, [providerId]: { ...table, base_url: baseUrl } } },
    };
}
