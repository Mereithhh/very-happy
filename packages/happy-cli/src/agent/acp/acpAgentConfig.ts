export type AcpAgentConfig = {
  command: string;
  args: string[];
};

/**
 * pi has no ACP mode of its own; `pi-acp` (npm, MIT) wraps `pi --mode rpc`
 * and speaks ACP over stdio. It honours `PI_ACP_PI_COMMAND` for the pi
 * executable, which is how a wrapper (extensions, policy gate) gets injected
 * without changing anything here.
 */
export const PI_ACP_COMMAND = 'pi-acp';

export const KNOWN_ACP_AGENTS: Record<string, AcpAgentConfig> = {
  gemini: { command: 'gemini', args: ['--acp'] },
  opencode: { command: 'opencode', args: ['acp'] },
  pi: { command: PI_ACP_COMMAND, args: [] },
  // B-952: DeepSeek Harness ships its own ACP stdio server as the `acp` profile.
  dsh: { command: 'dsh', args: ['--profile', 'acp'] },
  // Antigravity CLI ships its own ACP stdio server (`--process-per-session` isolates HTTP MCP servers per session).
  agy: { command: 'agy', args: ['acp', '--process-per-session'] },
};

export type ResolvedAcpAgentConfig = {
  agentName: string;
  command: string;
  args: string[];
};

export function resolveAcpAgentConfig(cliArgs: string[]): ResolvedAcpAgentConfig {
  if (cliArgs.length === 0) {
    throw new Error('Usage: happy acp <agent-name> or happy acp -- <command> [args]');
  }

  if (cliArgs[0] === '--') {
    const command = cliArgs[1];
    if (!command) {
      throw new Error('Missing command after "--". Usage: happy acp -- <command> [args]');
    }
    return {
      agentName: command,
      command,
      args: cliArgs.slice(2),
    };
  }

  const agentName = cliArgs[0];
  const known = KNOWN_ACP_AGENTS[agentName];
  if (known) {
    const passthroughArgs = cliArgs
      .slice(1)
      // Backward-compatible with old OpenCode docs/flags.
      .filter((arg) => !(agentName === 'opencode' && arg === '--acp'));
    return {
      agentName,
      command: known.command,
      args: [...known.args, ...passthroughArgs],
    };
  }

  return {
    agentName,
    command: agentName,
    args: cliArgs.slice(1),
  };
}
