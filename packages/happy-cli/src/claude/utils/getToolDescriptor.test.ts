import { describe, expect, it } from 'vitest';
import { getToolDescriptor } from './getToolDescriptor';

describe('getToolDescriptor (B-1015 plan mode safety)', () => {
    it('marks only explicit read-only tools as readOnly', () => {
        expect(getToolDescriptor('Read').readOnly).toBe(true);
        expect(getToolDescriptor('Glob').readOnly).toBe(true);
        expect(getToolDescriptor('Grep').readOnly).toBe(true);
        expect(getToolDescriptor('WebSearch').readOnly).toBe(true);
    });

    it('does NOT mark Agent, EnterWorktree, TeamCreate, or MCP tools as readOnly', () => {
        for (const tool of ['Agent', 'Task', 'EnterWorktree', 'ExitWorktree', 'TeamCreate', 'mcp__happy__team_delegate', 'Bash', 'Edit', 'Write']) {
            expect(getToolDescriptor(tool).readOnly, tool).toBe(false);
        }
    });

    it('preserves edit, exitPlan, and dangerous classifications', () => {
        expect(getToolDescriptor('Edit')).toMatchObject({ edit: true, dangerous: true, readOnly: false });
        expect(getToolDescriptor('Bash')).toMatchObject({ edit: false, dangerous: true, readOnly: false });
        expect(getToolDescriptor('ExitPlanMode')).toMatchObject({ exitPlan: true, dangerous: false, readOnly: false });
    });
});
