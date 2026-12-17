import { describe, expect, it } from 'vitest';
import { AGY_NATIVE_PARITY_CAPABILITY } from '@slopus/happy-wire';
import { pendingAttachmentsReady, sessionAcceptsAttachments, sessionAttachmentKinds, supportsSessionAttachments } from './attachmentCapabilities';

describe('attachment capability compatibility', () => {
    it('retains legacy Claude image support', () => {
        expect(supportsSessionAttachments(undefined)).toBe(true);
        expect(supportsSessionAttachments({ flavor: 'claude' })).toBe(true);
    });
    it.each(['codex', 'acp', 'pi', 'gemini', 'openclaw'])('requires %s wrapper capability, not the machine version', (flavor) => {
        expect(supportsSessionAttachments({ flavor })).toBe(false);
        expect(supportsSessionAttachments({ flavor, attachmentKinds: [] })).toBe(false);
        expect(supportsSessionAttachments({ flavor, attachmentKinds: ['image/png', '*/*'] })).toBe(true);
    });
    it('accepts agy attachments during the startup window before agentRuntime arrives, then honors the published list', () => {
        const starting = { flavor: 'agy', attachmentKinds: [], capabilities: [AGY_NATIVE_PARITY_CAPABILITY] };
        expect(supportsSessionAttachments(starting)).toBe(true);
        expect(pendingAttachmentsReady('agy', starting)).toBe(true);
        expect(sessionAttachmentKinds(starting)).toContain('image/png');
        expect(sessionAcceptsAttachments(starting, [{ mimeType: 'image/png', name: 'shot.png' }])).toBe(true);

        // Once agentRuntime arrives, an explicit empty attachmentKinds is authoritative.
        const settledEmpty = { ...starting, agentRuntime: { transport: 'ACP' } };
        expect(supportsSessionAttachments(settledEmpty)).toBe(false);
        expect(sessionAcceptsAttachments(settledEmpty, [{ mimeType: 'image/png', name: 'shot.png' }])).toBe(false);
    });
});
