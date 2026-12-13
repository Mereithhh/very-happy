import { describe, expect, it } from 'vitest';
import type { ToolCall } from '@/sync/typesMessage';
import { parseTestRun } from './turnTests';

const bash = (stdout: string, command = 'pnpm vitest run', fields: Partial<ToolCall> = {}) =>
    parseTestRun({ name: 'Bash', input: { command }, result: { stdout }, state: 'completed',
        startedAt: 1, completedAt: 2, createdAt: 1, description: null, ...fields });

describe('test evidence', () => {
    it('recognizes direct runner summaries with ANSI and preserves the original', () => {
        const stdout = ' Tests  \x1b[32m8 passed\x1b[0m (8)';
        expect(bash(stdout)).toMatchObject({ outcome: 'passed', passed: 8, output: stdout });
        expect(bash('2 passed in 0.18s', 'pytest')).toMatchObject({ outcome: 'passed', passed: 2 });
        expect(bash('Tests: 2 skipped, 8 passed, 10 total', 'npx jest')).toMatchObject({ outcome: 'partial', passed: 8 });
        expect(bash('Tests  1 failed | 2 passed (3)')).toMatchObject({ outcome: 'failed', passed: 2, failed: 1 });
        expect(bash('Timed out', 'npm test', { state: 'error', result: 'Timed out' })?.outcome).toBe('timeout');
    });
    it('does not infer success from non-test commands, prefixes, conflicting exits, or retries', () => {
        const ok = 'Tests  4 passed (4)';
        for (const cmd of ['echo Tests 4 passed', 'pnpm test && echo done', 'test -e foo', 'gh run view 23', 'npm test; false']) expect(bash(ok, cmd)).toBeNull();
        expect(bash(ok, undefined, { resultTruncated: true })?.outcome).toBe('unknown');
        expect(bash(ok, undefined, { result: { stdout: ok, exitCode: 1 } })?.outcome).toBe('failed');
        expect(bash(ok + '\n' + ok)?.outcome).toBe('unknown');
        expect(bash(ok, undefined, { input: { command: ['/bin/bash', '-lc', 'pnpm vitest run'] } })?.outcome).toBe('passed');
        expect(bash('✓ handles timed out requests\n' + ok)?.outcome).toBe('passed');
        expect(bash(ok, '/bin/zsh -lc "pnpm vitest run"')?.outcome).toBe('passed');
        expect(bash(ok, '/bin/zsh -lc "pnpm vitest run && echo ok"')).toBeNull();
        expect(bash(ok, '/bin/sh -c "pnpm test" && echo done')).toBeNull();
        expect(bash('')?.outcome).toBe('unknown');
    });
});
