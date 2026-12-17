import { AGY_NATIVE_PARITY_CAPABILITY } from '@slopus/happy-wire';

type AttachmentMetadata = {
    flavor?: string | null;
    attachmentKinds?: string[];
    agentRuntime?: unknown;
    capabilities?: string[];
};

const IMAGE_KINDS = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];

/**
 * An `agy` wrapper registers the session row before `session/new` finishes.
 * Older wrappers initialized `attachmentKinds: []` until `afterSessionStarted`
 * also published `agentRuntime`; recognize that startup window so attaching or
 * pasting images works immediately and slow `session/new` starts do not bounce
 * pending attachments as unsupported. Once `agentRuntime` arrives, the
 * wrapper's published `attachmentKinds` is authoritative.
 */
function isAgyStartupAttachmentWindow(metadata: AttachmentMetadata | null | undefined): boolean {
    return metadata?.flavor === 'agy'
        && !metadata.agentRuntime
        && (metadata.attachmentKinds?.length ?? 0) === 0
        && metadata.capabilities?.includes(AGY_NATIVE_PARITY_CAPABILITY) === true;
}

/** Effective attachment kinds a live session accepts right now. */
export function sessionAttachmentKinds(metadata: AttachmentMetadata | null | undefined): string[] {
    if (metadata?.attachmentKinds?.length) return metadata.attachmentKinds;
    if (isAgyStartupAttachmentWindow(metadata)) return pendingAttachmentKinds('agy');
    return metadata?.attachmentKinds ?? [];
}

/** ACP initially advertises an empty list. The runtime snapshot and the
 * definitive capabilities are published together after session/new. */
export function pendingAttachmentsReady(agent: string, metadata?: AttachmentMetadata | null): boolean {
    if (agent !== 'dsh' && agent !== 'agy') return true;
    return !!metadata?.agentRuntime || sessionAttachmentKinds(metadata).length > 0;
}

/** Old Claude wrappers support images; other runners must advertise consumption. */
export function supportsSessionAttachments(metadata: AttachmentMetadata | null | undefined): boolean {
    return !metadata?.flavor || metadata.flavor === 'claude' || sessionAttachmentKinds(metadata).length > 0;
}

/**
 * B-929: what a pending page (no session yet, so no metadata) may attach for
 * the chosen agent. Claude and Codex wrappers advertise images + PDF + any file
 * (Codex since its wrapper publishes `attachmentKinds`; an older one is caught
 * at delivery by `sessionAcceptsAttachments` and the files go back to the
 * composer). agy can also stage arbitrary files. dsh can take images only
 * when the selected model supports them. This is a draft allowlist; delivery
 * still validates every file against the running wrapper, atomically.
 */
export function pendingAttachmentKinds(agent: string | null | undefined): string[] {
    if (agent === 'dsh') return [...IMAGE_KINDS];
    return agent === 'claude' || agent === 'codex' || agent === 'agy' || !agent ? [...IMAGE_KINDS, 'application/pdf', '*/*'] : [];
}

/** May this file go to a target that advertises `kinds` (an old Claude wrapper = images only)? */
export function attachmentKindAllowed(kinds: readonly string[], file: { mimeType: string; name: string }): boolean {
    if (kinds.includes('*/*')) return true;
    const type = file.mimeType.toLowerCase();
    if (IMAGE_KINDS.includes(type)) return true;
    return kinds.includes('application/pdf') && (type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf'));
}

/** B-929: the real session (once a pending one lands) takes every one of these files. */
export function sessionAcceptsAttachments(
    metadata: AttachmentMetadata | null | undefined,
    files: ReadonlyArray<{ mimeType: string; name: string }>,
): boolean {
    if (files.length === 0) return true;
    if (!supportsSessionAttachments(metadata)) return false;
    const kinds = sessionAttachmentKinds(metadata);
    return files.every((file) => attachmentKindAllowed(kinds, file));
}

/**
 * B-929: a send that must carry ALL its files or nothing (a pending session's
 * first message). `unsupported`: the session takes no such files; `upload-failed`:
 * at least one upload failed; `lost`: the files did not survive (reload without
 * a stored copy). Nothing was queued when this is thrown.
 */
export class AttachmentSendError extends Error {
    constructor(readonly kind: 'unsupported' | 'upload-failed' | 'lost') {
        super(`attachments not sent: ${kind}`);
        this.name = 'AttachmentSendError';
    }
}
