import { isOrgPersonalPromptSuppressed, VERY_HAPPY_DISCOVERY } from '@/skill/discovery';
import type { PermissionMode } from '@/api/types';
import { CHANGE_TITLE_INSTRUCTION } from '@/gemini/constants';
import { hashObject } from '@/utils/deterministicJson';

import type { ReasoningEffort } from './codexAppServerTypes';

export interface CodexEnhancedMode {
    permissionMode: PermissionMode;
    model?: string;
    /** B-844d: this message reset the model (`meta.model === null`) — the turn names the machine default. */
    modelReset?: boolean;
    /** Happy app instructions appended to the first Codex prompt for option chips. */
    appendSystemPrompt?: string;
    /** Reasoning effort passed through to Codex's sendTurnAndWait. */
    effort?: ReasoningEffort;
    /**
     * B-849b2: the message itself named `effort` (not the wrapper's sticky
     * level) — a refused explicit level fails the turn, a refused sticky one is
     * settled instead (effortSupport.ts settleTurnEffort). Not part of the hash.
     */
    effortExplicit?: boolean;
    /** B-1016: Codex service tier ('default' | 'fast' | 'flex'). */
    serviceTier?: string;
    /** B-1016: Codex collaboration mode ('default' | 'plan'). */
    collaborationMode?: string;
    /** B-1016: Extra writable workspace roots (--add-dir). */
    additionalDirectories?: string[];
}

export function hashCodexEnhancedMode(mode: CodexEnhancedMode): string {
    return hashObject({
        permissionMode: mode.permissionMode,
        model: mode.model,
        modelReset: mode.modelReset,
        appendSystemPrompt: mode.appendSystemPrompt,
        effort: mode.effort,
        ...(mode.serviceTier ? { serviceTier: mode.serviceTier } : {}),
        ...(mode.collaborationMode ? { collaborationMode: mode.collaborationMode } : {}),
        ...(mode.additionalDirectories?.length ? { additionalDirectories: mode.additionalDirectories } : {}),
    });
}

export function buildCodexTurnPrompt(opts: {
    message: string;
    mode: Pick<CodexEnhancedMode, 'appendSystemPrompt'>;
    includeAppendSystemPrompt: boolean;
    includeTitleInstruction: boolean;
    /** Skip personal-session prompts (change_title / very-happy skill discovery) in org read-only or delegated turns. */
    suppressPersonalPrompts?: boolean;
}): string {
    const suppressPersonal = opts.suppressPersonalPrompts ?? isOrgPersonalPromptSuppressed();
    const parts: string[] = [];

    if (opts.includeAppendSystemPrompt && opts.mode.appendSystemPrompt) {
        parts.push(opts.mode.appendSystemPrompt);
    }

    parts.push(opts.message);

    if (opts.includeTitleInstruction && !suppressPersonal) {
        parts.push(CHANGE_TITLE_INSTRUCTION);
        parts.push(VERY_HAPPY_DISCOVERY);
    }

    return parts.join('\n\n');
}
