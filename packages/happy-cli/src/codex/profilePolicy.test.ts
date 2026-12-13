import { expect, it } from 'vitest';
import { resolveCodexExecutionPolicy } from './executionPolicy';

it.each([true, false])('respects a read-only profile even under outer sandbox %s', managed => {
    for (const mode of ['default', 'yolo', 'safe-yolo'] as const) {
        expect(resolveCodexExecutionPolicy(mode, managed, undefined, { sandbox_mode: 'read-only' }))
            .toEqual({ sandbox: 'read-only', approvalPolicy: 'never' });
    }
    expect(resolveCodexExecutionPolicy('yolo', managed, undefined, { sandbox_mode: 'workspace-write' }).sandbox)
        .toBe('workspace-write');
});
