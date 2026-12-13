import { describe, expect, it } from 'vitest';
import { nativeApproval } from './nativeApproval';

describe('managed native permissions', () => {
    it('uses the existing rules for commands, protected paths and external tools', () => {
        expect(nativeApproval('run_command', { CommandLine: 'pwd' })).toMatchObject({ tool: 'Bash', input: { command: 'pwd' } });
        expect(nativeApproval('replace_file_content', { TargetFile: 'a' })).toMatchObject({ tool: 'Edit', input: { file_path: 'a' } });
        expect(nativeApproval('read_file', { path: 'b' })).toMatchObject({ tool: 'Read', input: { file_path: 'b' } });
        expect(nativeApproval('mcp__example__post', {})).toEqual({ tool: 'mcp__example__post', input: {} });
    });
    it('rejects unknown actions and missing paths', () => {
        expect(nativeApproval('unknown tool', {})).toBeNull();
        expect(nativeApproval('write_file', {})).toBeNull();
    });
});
