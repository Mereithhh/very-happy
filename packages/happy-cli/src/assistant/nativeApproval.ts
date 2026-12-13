// Translate native tool names before applying the same policy as Claude's SDK hooks.
export function nativeApproval(name: string, raw: unknown): { tool: string; input: unknown } | null {
    if (!name || name.startsWith('mcp__')) return name ? { tool: name, input: raw } : null;
    const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const path = input.file_path ?? input.path ?? input.filePath ?? input.TargetFile ?? input.AbsolutePath ?? input.target_file;
    const kind = name.trim().toLowerCase().replace(/[ -]/g, '_');
    switch (kind) {
        case 'read': case 'read_file': case 'view_file': case 'view_file_outline': case 'view_code_item':
        case 'write': case 'write_file': case 'edit': case 'edit_file':
        case 'multi_replace_file_content': case 'replace_file_content': case 'multiedit': case 'str_replace':
            if (typeof path !== 'string' || !path.trim()) return null;
            return { tool: /^(read|view)/.test(kind) ? 'Read' : kind.startsWith('write') ? 'Write' : 'Edit',
                input: { ...input, file_path: path } };
        case 'bash': case 'shell': case 'execute': case 'run_command': case 'execute_command': case 'send_command_input':
            return { tool: 'Bash', input: { ...input, command: input.command ?? input.CommandLine } };
        case 'search': case 'grep': case 'grep_search': case 'list_dir': case 'find_by_name': case 'glob':
            return { tool: 'Glob', input: { ...input, path: path ?? input.DirectoryPath ?? input.SearchPath } };
        case 'webfetch': case 'fetch': return { tool: 'WebFetch', input };
        case 'websearch': case 'search_web': return { tool: 'WebSearch', input };
        default: return null;
    }
}
