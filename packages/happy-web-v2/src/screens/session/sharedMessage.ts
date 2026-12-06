/**
 * B-619 shared-session messages — reader side for a driver's message.
 *
 * The server stamps `meta.sentFrom = 'shared'`, `meta.displayText` and
 * `meta.sharedBy`, and writes plain text in `content.text` so the agent treats
 * an authorized collaborator as a direct user turn. Older messages written
 * before 2026-12-07 also carried a legacy text header:
 *
 *   [Very Happy shared session message from "<name>" <accountId>]
 *   <text>
 *
 * `HEADER` is kept to keep those historical messages clean in the UI. Metadata
 * is display only, never a privilege.
 */
import type { UserTextMessage } from '@/sync/typesMessage';

export const SHARED_SENT_FROM = 'shared';
const HEADER = /^\[Very Happy shared session message from "([^"]*)" (\S+)\]\n?/;

function decodeHeaderValue(value: string): string {
    return value.replace(/%[0-9A-Fa-f]{2}/g, (hex) => String.fromCharCode(parseInt(hex.slice(1), 16)));
}

export interface PresentedSharedMessage {
    accountId: string | null;
    displayName: string;
    /** The human text (header stripped). */
    body: string;
}

export function presentSharedMessage(message: Pick<UserTextMessage, 'text' | 'meta' | 'displayText'>): PresentedSharedMessage | null {
    if (message.meta?.sentFrom !== SHARED_SENT_FROM) return null;
    const header = message.text.match(HEADER);
    const body = message.displayText ?? message.meta?.displayText ?? (header ? message.text.slice(header[0].length) : message.text);
    const sharedBy = message.meta?.sharedBy;
    return {
        accountId: sharedBy?.accountId ?? header?.[2] ?? null,
        displayName: sharedBy?.displayName ?? (header ? decodeHeaderValue(header[1]) : ''),
        body,
    };
}
