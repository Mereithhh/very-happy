import { expect, it } from 'vitest';
import { acpPermissionOutcome, startupMessage } from './AcpBackend';

it('never turns a one-time grant into permanent access', () => {
    const always = { optionId: 'yes', kind: 'allow_always' };
    const once = { optionId: 'ok', kind: 'allow_once' };
    expect(acpPermissionOutcome([always], 'approved')).toEqual({ outcome: 'cancelled' });
    expect(acpPermissionOutcome([always, once], 'approved')).toMatchObject({ optionId: 'ok' });
    expect(acpPermissionOutcome([always, once], 'approved_for_session')).toMatchObject({ optionId: 'yes' });
    expect(acpPermissionOutcome([always, once], 'denied')).toEqual({ outcome: 'cancelled' });
    expect(acpPermissionOutcome([{ optionId: 'proceed_once' }], 'approved')).toMatchObject({ optionId: 'proceed_once' });
    expect(acpPermissionOutcome([{ optionId: 'proceed_once', kind: 'allow_always' }], 'approved')).toEqual({ outcome: 'cancelled' });
});
it('translates JSON-RPC authentication errors without printing provider data', () => {
    const detail = startupMessage({ code: -32000, message: 'sensitive' });
    expect(detail).toContain('Authentication');
    expect(detail).not.toContain('sensitive');
});
