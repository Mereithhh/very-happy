import { z } from 'zod';

export const BROWSER_CAPABILITY = 'browser-control-v1';
export const BROWSER_CONTROL = 'browser-control';
export const BROWSER_LEASE = 'browser-lease';
const machineId = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const code = z.string().regex(/^[0-9A-F]{8}$/);

export const BrowserControlSchema = z.discriminatedUnion('op', [
    z.strictObject({ op: z.literal('connect'), machineId }),
    z.strictObject({ op: z.literal('status') }),
    z.strictObject({ op: z.literal('release'), code }),
]);
export type BrowserControl = z.infer<typeof BrowserControlSchema>;

const tab = z.number().int().positive().max(1_000_000);
const ref = z.string().max(48).regex(/^(f\d+)*e\d+$/);
const url = z.string().max(4096).refine(value => {
    try {
        const u = new URL(value);
        return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password;
    } catch { return false; }
});
export const BrowserActionSchema = z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('tabs') }),
    z.strictObject({ action: z.literal('snapshot'), tab }),
    z.strictObject({ action: z.literal('screenshot'), tab }),
    z.strictObject({ action: z.literal('navigate'), tab, url }),
    z.strictObject({ action: z.literal('click'), tab, ref }),
    z.strictObject({ action: z.literal('fill'), tab, ref, text: z.string().max(8192) }),
    z.strictObject({ action: z.literal('press'), tab, ref, key: z.enum(['Enter', 'Tab', 'Escape', 'ArrowUp', 'ArrowDown', 'Space']) }),
]);
export type BrowserAction = z.infer<typeof BrowserActionSchema>;

// Only the wrapper and target daemon hold the lease. Never return it to Web or MCP.
const lease = z.string().regex(/^[0-9a-f]{64}$/);
export const BrowserLeaseSchema = z.discriminatedUnion('op', [
    z.strictObject({ op: z.literal('connect'), lease, code }),
    z.strictObject({ op: z.literal('status'), lease }),
    z.strictObject({ op: z.literal('release'), lease }),
    z.strictObject({ op: z.literal('act'), lease, input: BrowserActionSchema }),
]);
export type BrowserLease = z.infer<typeof BrowserLeaseSchema>;
export const BrowserStatusSchema = z.object({
    phase: z.enum(['idle', 'pending', 'connected', 'failed']),
    code: code.optional(),
    machineId: machineId.optional(),
    tabs: z.number().int().nonnegative().optional(),
    action: z.enum(['tabs', 'snapshot', 'screenshot', 'navigate', 'click', 'fill', 'press']).optional(),
    busy: z.boolean().optional(),
    reason: z.enum(['unavailable', 'expired', 'busy', 'denied', 'closed', 'invalid', 'action_failed']).optional(),
});
export type BrowserStatus = z.infer<typeof BrowserStatusSchema>;
export const BrowserReplySchema = BrowserStatusSchema.extend({
    text: z.string().max(65536).optional(),
    jpeg: z.string().max(600000).optional(),
});
export type BrowserReply = z.infer<typeof BrowserReplySchema>;
