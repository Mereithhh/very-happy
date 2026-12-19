import { z } from 'zod';

export const BROWSER_STORE_URL = 'https://chromewebstore.google.com/detail/very-happy-browser/kmplibijeangjbbjcmkmicjejfcofmml';
export const BROWSER_CAPABILITY = 'browser-control-v2';
export const BROWSER_CONTROL = 'browser-control';
export const BROWSER_PREFERENCE = 'vh.browser.v1';
export const BROWSER_PAIR = 'browser-pair-v1';
export const BROWSER_ON_DEMAND = 'browser-on-demand-v1';
export const BROWSER_LEASE = 'browser-lease-v2';
export const BROWSER_FILE_LIMIT = 8 * 1024 * 1024;
export const BROWSER_CHUNK = 96 * 1024;
export const BrowserFamilySchema = z.enum(['chrome', 'edge', 'brave', 'vivaldi', 'opera']);
export type BrowserFamily = z.infer<typeof BrowserFamilySchema>;
const machineId = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const code = z.string().regex(/^[0-9A-F]{8}$/);
const tab = z.number().int().positive().max(1_000_000);
const ref = z.string().max(48).regex(/^(f\d+)*e\d+$/);
const file = z.string().min(1).max(160).regex(/^[^./\\\x00-\x1f:][^/\\\x00-\x1f:]*$/);
const size = z.number().int().positive().max(BROWSER_FILE_LIMIT);
const offset = z.number().int().min(0).max(BROWSER_FILE_LIMIT - 1);
const data = z.string().min(4).max(BROWSER_CHUNK / 3 * 4).regex(/^[A-Za-z0-9+/]+={0,2}$/);
const transfer = z.string().regex(/^[a-f0-9]{32}$/);
const chunk = { file, size, offset, data, transfer };
// This identifier selects an explicitly approved desktop connection. It is not a tab lease.
const pairingId = z.string().regex(/^[a-f0-9]{32}$/);
export const BrowserTargetSchema = z.strictObject({ machineId, browser: BrowserFamilySchema, pairingId });
export type BrowserTarget = z.infer<typeof BrowserTargetSchema>;
// Account KV is visible to the relay. Keep all authority, private keys,
// selected sites and tab data out of this routing preference.
export const BrowserPreferenceSchema = z.discriminatedUnion('enabled', [
    z.strictObject({ enabled: z.literal(false), target: z.null() }),
    z.strictObject({ enabled: z.literal(true), target: BrowserTargetSchema.nullable() }),
]);
export type BrowserPreference = z.infer<typeof BrowserPreferenceSchema>;
// Account KV carries base64 bytes. The strict schema above permits only ASCII.
export function encodeBrowserPreference(preference: BrowserPreference): string {
    return btoa(JSON.stringify(BrowserPreferenceSchema.parse(preference)));
}
export function decodeBrowserPreference(value: string): BrowserPreference {
    return BrowserPreferenceSchema.parse(JSON.parse(atob(value)));
}
export const BrowserPairRequestSchema = z.discriminatedUnion('op', [
    z.strictObject({ op: z.literal('pair'), browser: BrowserFamilySchema, pairingId }),
    z.strictObject({ op: z.literal('status'), pairingId }),
    z.strictObject({ op: z.literal('unpair'), pairingId }),
]);
export type BrowserPairRequest = z.infer<typeof BrowserPairRequestSchema>;
export const BrowserControlSchema = z.discriminatedUnion('op', [
    z.strictObject({ op: z.literal('open') }),
    z.strictObject({ op: z.literal('connect'), machineId, browser: BrowserFamilySchema.optional() }),
    z.strictObject({ op: z.literal('status') }),
    z.strictObject({ op: z.literal('release'), code }),
    z.strictObject({ op: z.literal('stage'), code, ...chunk }),
    z.strictObject({ op: z.literal('clear'), code }),
    z.strictObject({ op: z.literal('show'), code, file }),
]);
export type BrowserControl = z.infer<typeof BrowserControlSchema>;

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
    z.strictObject({ action: z.literal('files') }),
    z.strictObject({ action: z.literal('upload'), tab, ref: ref.optional(), file }),
    z.strictObject({ action: z.literal('download'), tab, ref }),
    z.strictObject({ action: z.literal('console'), tab, level: z.enum(['all','warning','error']).optional() }),
    z.strictObject({ action: z.literal('network'), tab }),
    z.strictObject({ action: z.literal('record_start'), tab }),
    z.strictObject({ action: z.literal('record_stop'), tab }),
    z.strictObject({ action: z.literal('record_cancel'), tab }),
]);
export type BrowserAction = z.infer<typeof BrowserActionSchema>;

// Only the wrapper and target daemon hold the lease. Never return it to Web or MCP.
const lease = z.string().regex(/^[0-9a-f]{64}$/);
export const BrowserLeaseSchema = z.discriminatedUnion('op', [
    z.strictObject({ op: z.literal('open'), lease, pairingId }),
    z.strictObject({ op: z.literal('connect'), lease, code, browser: BrowserFamilySchema.optional() }),
    z.strictObject({ op: z.literal('status'), lease }),
    z.strictObject({ op: z.literal('release'), lease }),
    z.strictObject({ op: z.literal('act'), lease, input: BrowserActionSchema, transfer: transfer.optional() }),
    z.strictObject({ op: z.literal('put'), lease, ...chunk }),
    z.strictObject({ op: z.literal('read'), lease, transfer, offset }),
]);
export type BrowserLease = z.infer<typeof BrowserLeaseSchema>;
export const BrowserStatusSchema = z.object({
    phase: z.enum(['idle', 'pending', 'connected', 'failed']),
    code: code.optional(),
    machineId: machineId.optional(),
    browser: BrowserFamilySchema.optional(),
    persistent: z.boolean().optional(),
    tabs: z.number().int().nonnegative().optional(),
    action: z.enum(['tabs', 'snapshot', 'screenshot', 'navigate', 'click', 'fill', 'press', 'files', 'upload', 'download', 'console', 'network', 'record_start', 'record_stop', 'record_cancel']).optional(),
    busy: z.boolean().optional(),
    recording: tab.optional(),
    staged: file.optional(),
    saved: file.optional(),
    reason: z.enum(['unavailable', 'expired', 'busy', 'denied', 'closed', 'invalid', 'action_failed', 'site', 'file', 'recording']).optional(),
});
export type BrowserStatus = z.infer<typeof BrowserStatusSchema>;
export const BrowserReplySchema = BrowserStatusSchema.extend({
    text: z.string().max(65536).optional(),
    jpeg: z.string().max(600000).optional(),
    asset: z.strictObject({ transfer, file, size }).optional(),
    data: data.optional(),
});
export type BrowserReply = z.infer<typeof BrowserReplySchema>;
