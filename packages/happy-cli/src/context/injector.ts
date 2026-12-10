import type { EffectiveContextResponse } from '@slopus/happy-wire';
import { logger } from '@/ui/logger';
import { prependToMessage } from '@/projects/prompt';
import { ContextUnsupportedError, sharedContextClient, type ContextClient } from './client';

/**
 * B-1034 cross-machine, cross-harness Global Context injector.
 *
 * Runs inside `createProjectInjector.decorate` before every turn across all
 * harnesses (Claude, Codex, Gemini, pi, Agy):
 * - Turn 1: injects a compact `<veryhappy-global-context>` block containing
 *   Org Context + Personal Global Context (strictly byte-bounded on server)
 *   plus a sub-doc index so the agent can call `mcp__happy__context_read` on demand.
 * - Later turns: checks at most every `refreshIntervalMs` (default 30s) and
 *   emits a 1-line notice only if `versionHash` changed.
 * - Empty context = zero overhead (returns message untouched).
 * - Old server (404) / timeout / network error = silently degrades.
 */

export function formatGlobalContextBlock(ctx: EffectiveContextResponse): string | null {
    const sections: string[] = [];

    for (const org of ctx.orgs) {
        const body = org.indexContent.trim();
        const subLine = org.subDocs.length > 0
            ? `Sub-docs (use mcp__happy__context_read with scope="org", scopeId="${org.orgId}"): ${org.subDocs.map(d => `${d.slug} ("${d.title}")`).join(', ')}`
            : '';
        if (!body && !subLine) continue;
        const header = `## Org Context: ${org.orgName} (@${org.orgSlug})${org.truncated ? ' [truncated]' : ''}`;
        sections.push([header, body, subLine].filter(Boolean).join('\n'));
    }

    const personalBody = ctx.personal?.indexContent?.trim() ?? '';
    const personalSubs = ctx.personal?.subDocs ?? [];
    const personalSubLine = personalSubs.length > 0
        ? `Sub-docs (use mcp__happy__context_read with scope="personal", scopeId="me"): ${personalSubs.map(d => `${d.slug} ("${d.title}")`).join(', ')}`
        : '';
    if (personalBody || personalSubLine) {
        const header = `## Personal Global Context${ctx.personal?.truncated ? ' [truncated]' : ''}`;
        sections.push([header, personalBody, personalSubLine].filter(Boolean).join('\n'));
    }

    if (ctx.room) {
        sections.push(`## Org Room: ${ctx.room.name} (${ctx.room.orgSlug})${ctx.room.description ? `\n${ctx.room.description}` : ''}`);
    }

    if (sections.length === 0) return null;
    return [
        '<veryhappy-global-context>',
        'Cross-machine global context from Very Happy (use mcp__happy__context_list / mcp__happy__context_read for sub-documents).',
        ...sections,
        '</veryhappy-global-context>',
    ].join('\n\n');
}

export type GlobalContextInjectorDeps = {
    client?: ContextClient;
    roomId?: () => string | undefined;
    timeoutMs?: number;
    refreshIntervalMs?: number;
    now?: () => number;
};

export function createGlobalContextInjector(deps: GlobalContextInjectorDeps = {}) {
    const client = deps.client ?? sharedContextClient();
    const timeoutMs = deps.timeoutMs ?? 1500;
    const refreshIntervalMs = deps.refreshIntervalMs ?? 30_000;
    const now = deps.now ?? Date.now;
    const getRoomId = deps.roomId ?? (() => process.env.VH_ORG_ROOM_ID || undefined);

    let injectedHash: string | null = null;
    let lastCheckedAt = 0;

    return {
        reset() {
            injectedHash = null;
            lastCheckedAt = 0;
        },
        state: () => ({ injectedHash, lastCheckedAt }),
        async decorate(message: string): Promise<string> {
            if (client.isDisabled()) return message;
            const t = now();
            if (injectedHash !== null && t - lastCheckedAt < refreshIntervalMs) {
                return message;
            }
            lastCheckedAt = t;
            try {
                const ctx = await client.effective({ roomId: getRoomId() }, timeoutMs);
                if (injectedHash === null) {
                    injectedHash = ctx.versionHash;
                    const block = formatGlobalContextBlock(ctx);
                    return block ? prependToMessage(message, block) : message;
                }
                if (ctx.versionHash !== injectedHash) {
                    injectedHash = ctx.versionHash;
                    const block = formatGlobalContextBlock(ctx);
                    if (!block) return message;
                    return prependToMessage(
                        message,
                        '[Global context updated; call mcp__happy__context_list or mcp__happy__context_read if you need the latest org/personal rules.]',
                    );
                }
                return message;
            } catch (error) {
                if (!(error instanceof ContextUnsupportedError)) {
                    logger.debug(`[context] global context injection skipped: ${String(error)}`);
                }
                return message;
            }
        },
    };
}

export type GlobalContextInjector = ReturnType<typeof createGlobalContextInjector>;
