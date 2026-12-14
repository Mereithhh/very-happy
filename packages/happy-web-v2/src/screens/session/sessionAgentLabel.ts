/** Reported runner identity, deliberately independent of the selected model. */
export function sessionAgentLabel(flavor: string | null | undefined, unknown: string): string {
    const value = flavor?.trim();
    if (!value) return unknown;
    switch (value) {
        case 'claude': return 'Claude Code';
        case 'codex': return 'Codex';
        case 'pi':
        case 'pi-acp': return 'Pi';
        case 'dsh': return 'DeepSeek Harness';
        case 'gemini': return 'Gemini CLI';
        case 'openclaw': return 'OpenClaw';
        case 'agy': return 'Antigravity';
        case 'terminal-mirror': return 'Terminal';
        default: return value;
    }
}
