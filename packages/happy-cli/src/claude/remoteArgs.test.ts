import { describe, expect, it } from 'vitest';
import { parseClaudeRemoteArgs, resolveClaudeExecutable } from './remoteArgs';

describe('parseClaudeRemoteArgs (B-1015)', () => {
    it('extracts native flags that Remote mode previously dropped', () => {
        const parsed = parseClaudeRemoteArgs([
            '--add-dir', '/workspace/a',
            '--add-dir=/workspace/b',
            '--agent', 'reviewer',
            '--agents', '{"reviewer":{"description":"Reviews","prompt":"Review code"}}',
            '--plugin-dir', '/plugins/my-plugin',
            '--betas', 'context-1m-2025-08-07',
            '--max-budget-usd', '12.5',
            '--fallback-model', 'sonnet',
            '--effort', 'xhigh',
            '--chrome',
            '--worktree', 'feat-x',
            '--mcp-profile', 'minimal',
            '--claude-executable', 'system',
        ], { env: {} });

        expect(parsed.additionalDirectories).toEqual(['/workspace/a', '/workspace/b']);
        expect(parsed.agent).toBe('reviewer');
        expect(parsed.agents).toEqual({ reviewer: { description: 'Reviews', prompt: 'Review code' } });
        expect(parsed.plugins).toEqual([{ type: 'local', path: '/plugins/my-plugin' }]);
        expect(parsed.betas).toEqual(['context-1m-2025-08-07']);
        expect(parsed.maxBudgetUsd).toBe(12.5);
        expect(parsed.fallbackModel).toBe('sonnet');
        expect(parsed.effort).toBe('xhigh');
        expect(parsed.extraArgs).toEqual({ chrome: null, worktree: 'feat-x' });
        expect(parsed.mcpProfile).toBe('minimal');
        expect(parsed.claudeExecutable).toBe('system');
    });

    it('supports --native-clean, --agents file path, bare -w, and env defaults', () => {
        const parsed = parseClaudeRemoteArgs(
            ['-w', '--native-clean', '--agents', '/tmp/agents.json'],
            {
                env: { HAPPY_CLAUDE_EXECUTABLE: '/usr/local/bin/claude' },
                fileExists: (p) => p === '/tmp/agents.json',
                readFile: () => '{"scout":{"description":"Read only","prompt":"Search"}}',
            },
        );
        expect(parsed.extraArgs).toEqual({ worktree: null });
        expect(parsed.mcpProfile).toBe('none');
        expect(parsed.agents).toEqual({ scout: { description: 'Read only', prompt: 'Search' } });
        expect(parsed.claudeExecutable).toBe('/usr/local/bin/claude');
    });

    it('resolves bundled, system, and explicit Claude executables safely', () => {
        expect(resolveClaudeExecutable(undefined)).toBeUndefined();
        expect(resolveClaudeExecutable('bundled')).toBeUndefined();
        expect(resolveClaudeExecutable('system', {
            whichClaude: () => '/usr/local/bin/claude',
            fileExists: (p) => p === '/usr/local/bin/claude',
        })).toBe('/usr/local/bin/claude');
        expect(() => resolveClaudeExecutable('system', {
            whichClaude: () => undefined,
            fileExists: () => false,
        })).toThrow(/executable is unavailable/);
        expect(resolveClaudeExecutable('/opt/claude', {
            fileExists: (p) => p === '/opt/claude',
        })).toBe('/opt/claude');
        expect(() => resolveClaudeExecutable('/missing/claude', {
            fileExists: () => false,
        })).toThrow(/executable is unavailable/);
    });
});
