import { isOrgPersonalPromptSuppressed } from '@/skill/discovery';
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
    const scoped = ctx.agent?.delegated === true;
    const sections: string[] = [];

    for (const org of ctx.orgs) {
        const body = org.indexContent.trim();
        const subLine = !scoped && org.subDocs.length > 0
            ? `Sub-docs (use mcp__happy__context_read with scope="org", scopeId="${org.orgId}"): ${org.subDocs.map(d => `${d.slug} ("${d.title}")`).join(', ')}`
            : '';
        if (!body && !subLine) continue;
        const header = `## Org Context: ${org.orgName} (@${org.orgSlug})${org.truncated ? ' [truncated]' : ''}`;
        sections.push([header, body, subLine].filter(Boolean).join('\n'));
    }

    for (const team of ctx.teams ?? []) {
        const body = team.indexContent.trim();
        const subLine = !scoped && team.subDocs.length > 0
            ? `Sub-docs (use mcp__happy__context_read with scope="team", scopeId="${team.teamId}"): ${team.subDocs.map(d => `${d.slug} ("${d.title}")`).join(', ')}`
            : '';
        if (!body && !subLine) continue;
        const header = `## Team Context: ${team.teamName} (${team.orgSlug}/${team.teamSlug})${team.truncated ? ' [truncated]' : ''}`;
        sections.push([header, body, subLine].filter(Boolean).join('\n'));
    }

    if (ctx.agent) {
        const agentParts: string[] = [];
        if (ctx.agent.systemInstructions.trim()) {
            agentParts.push(`## Agent Persona & Instructions (@${ctx.agent.handle})${ctx.agent.truncated ? ' [truncated]' : ''}\n${ctx.agent.systemInstructions.trim()}`);
        }
        for (const doc of ctx.agent.mountedDocs) {
            agentParts.push(`### Mounted Context (${doc.scope}:${doc.slug} — ${doc.title})\n${doc.content}`);
        }
        if (agentParts.length > 0) sections.push(agentParts.join('\n\n'));
    }

    const personalBody = ctx.personal?.indexContent?.trim() ?? '';
    const personalSubs = ctx.personal?.subDocs ?? [];
    const personalSubLine = personalSubs.length > 0
        ? `Sub-docs (use mcp__happy__context_read with scope="personal", scopeId="me"): ${personalSubs.map(d => `${d.slug} ("${d.title}")`).join(', ')}`
        : '';
    if (!ctx.agent?.delegated && (personalBody || personalSubLine)) {
        const header = `## Personal Global Context${ctx.personal?.truncated ? ' [truncated]' : ''}`;
        sections.push([header, personalBody, personalSubLine].filter(Boolean).join('\n'));
    }

    if (ctx.room) {
        sections.push(`## Org Room: ${ctx.room.name} (${ctx.room.orgSlug})${ctx.room.description ? `\n${ctx.room.description}` : ''}`);
    }

    // B-1047: Always surface compact Org Collaboration capabilities whenever the user belongs to an org or is inside an org room,
    // even if index.md docs are still empty, so every harness knows org/team context, rooms, and handoff tools exist.
    if (!scoped && (ctx.orgs.length > 0 || ctx.room)) {
        const orgNames = ctx.orgs.map(o => `${o.orgName} (@${o.orgSlug})`).join(', ');
        const teamNames = (ctx.teams ?? []).map(t => `${t.teamName} (${t.orgSlug}/${t.teamSlug})`).join(', ');
        const primerLines = [
            '## Organization Collaboration (Very Happy)',
            ...(orgNames ? [`Active orgs: ${orgNames}${teamNames ? ` | Teams: ${teamNames}` : ''}.`] : []),
            ctx.room
                ? 'In this Org Room you have mcp__happy__org_room_status (progress updates), mcp__happy__org_room_post (reply), mcp__happy__org_room_handoff (delegate to peer @bot), and mcp__happy__context_list / context_read. Run `very-happy skill orgs` for full rules.'
                : 'You can query org/team docs via mcp__happy__context_list / context_read, discover teammates\' bots via mcp__happy__team_agents_discover, and delegate via mcp__happy__agent_handoff. Run `very-happy skill orgs` for full rules.',
        ];
        sections.push(primerLines.join('\n'));
    }

    if (sections.length === 0) return null;
    return [
        '<veryhappy-global-context>',
        scoped ? 'Context for this organization Bot.' : 'Cross-machine global context from Very Happy (use mcp__happy__context_list / mcp__happy__context_read for sub-documents).',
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
                const agentId = process.env.VH_ORG_AGENT_ID || undefined;
                const teamId = process.env.VH_ORG_TEAM_ID || undefined;
                // A read-only reply can reach other people even when the owner asked.
                const delegated = isOrgPersonalPromptSuppressed();
                if (delegated && !agentId) return message;
                const ctx = await client.effective({ roomId: getRoomId(), teamId, agentId, delegated }, timeoutMs);
                // Fail closed if a legacy endpoint ignores the requested scope.
                if (delegated && (!ctx.agent?.delegated || ctx.agent.agentId !== agentId)) return message;
                if (injectedHash === null) {
                    injectedHash = ctx.versionHash;
                    const block = formatGlobalContextBlock(ctx);
                    return block ? prependToMessage(message, block) : message;
                }
                if (ctx.versionHash !== injectedHash) {
                    injectedHash = ctx.versionHash;
                    const block = formatGlobalContextBlock(ctx);
                    if (!block) return message;
                    if (delegated) return prependToMessage(message, block);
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
