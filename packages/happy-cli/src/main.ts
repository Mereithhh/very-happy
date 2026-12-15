/**
 * CLI main for the happy command (loaded by the ./index.ts stub).
 *
 * Simple argument parsing without any CLI framework dependencies.
 *
 * B-512: subcommand implementations are imported where they run, not at the
 * top — every static import here is paid by every process start, including
 * each daemon-spawned session wrapper. Every `import()` target must also be
 * listed in ./lazyModules.ts (enforced by lazyModules.test.ts) so
 * `--version` (the bundle self-check) loads it.
 */


import chalk from 'chalk'
import { redactCliArgv } from '@/utils/logRedaction'
import type { StartOptions } from '@/claude/runClaude'
import { logger } from './ui/logger'
import { readCredentialsForConfiguredRelay, readSettings, readDaemonState } from './persistence'
import { authAndSetupMachineIfNeeded } from './ui/auth'
import packageJson from '../package.json'
import { z } from 'zod'
import { checkIfDaemonRunningAndCleanupStaleState, isDaemonRunningCurrentlyInstalledHappyVersion, stopDaemon } from './daemon/controlClient'
import { kickstartLaunchdJob, SYSTEMD_RESTART_HINT } from './daemon/daemonSupervisor'
import { getLatestDaemonLog } from './ui/logger'
import { listDaemonSessionsWithInfo, stopDaemonSession } from './daemon/controlClient'
import { formatDaemonList } from './daemon/daemonListFormat'
import { spawnHappyCLI } from './utils/spawnHappyCLI'
import { execFileSync } from 'node:child_process'
import { extractNoSandboxFlag } from './utils/sandboxFlags'
import { ensureDaemonRunning } from './daemon/ensureDaemonRunning'
import { planClaudeStartup } from './claude/startupPlan'
import { isStandaloneVersionRequest } from './utils/versionArgs'
import { configuration } from './configuration'
import { daemonEndpointsMatch } from './ui/doctorReadiness'
import { missingPiPrerequisites, parsePiRunnerArgs, piAdapterMissingHint, piSetupMessage } from '@/agent/acp/piRunnerArgs'
import { missingPiRpcPrerequisites, resolvePiBackendMode } from '@/pi/piNativeArgs'
import { commandOnPath, nodeVersionOnPath } from '@/utils/detectCLI'
import { dshFailureHint, dshPrerequisiteProblem, dshSetupMessage } from '@/agent/acp/dshRunner'
import { agyFailureHint, agySetupMessage } from '@/agent/acp/agyRunner'
import { dshHintContext } from '@/agentProfiles/dshAccount'
import { accountModelNameOk } from '@slopus/happy-wire'
import { DEFAULT_GEMINI_MODEL } from '@/gemini/constants'
import { CLAUDE_OPTIONS_HELP, DAEMON_STOP_HELP } from './commands/helpFacts'
import { errorReason, installExitReasonFallback, recordExitReason } from './utils/exitReason'
import { exitAfterFlush } from './utils/exitAfterFlush'
import { stashReconnectEnv } from './utils/reconnectEnv'


export async function main(): Promise<void> {
  // B-858: the session key must not reach anything this process spawns.
  stashReconnectEnv()
  const args = process.argv.slice(2)

  // A bare version probe is used by release/runtime health checks and must not
  // fall through into authentication or forward to an agent CLI.
  if (isStandaloneVersionRequest(args)) {
    console.log(`very-happy version: ${packageJson.version}`)
    return
  }

  // If --version is passed - do not log, its likely daemon inquiring about our version
  if (!args.includes('--version')) {
    logger.debug('Starting happy CLI with args: ', redactCliArgv(process.argv))
  }
  // B-689: a non-zero exit always leaves its reason in the session log.
  installExitReasonFallback()

  // Check if first argument is a subcommand
  const subcommand = args[0]
  
  // Log which subcommand was detected (for debugging)
  if (!args.includes('--version')) {
  }

  if (subcommand === 'doctor') {
    // Check for clean subcommand
    if (args[1] === 'clean') {
      if (args.slice(2).some(a => a === '--help' || a === '-h')) {
        console.log(`
${chalk.bold('very-happy doctor clean')} - Kill all Very Happy processes (daemon + sessions)

${chalk.bold('Usage:')}
  very-happy doctor clean

${chalk.bold('Warning:')} This is destructive — it terminates the daemon and every running session.
Conversation history is preserved on the server, but in-flight tool calls are interrupted.
`)
        process.exit(0)
      }
      const result = await (await import('./daemon/doctor')).killRunawayHappyProcesses()
      console.log(`Cleaned up ${result.killed} runaway processes`)
      if (result.errors.length > 0) {
        console.log('Errors:', result.errors)
      }
      process.exit(0)
    }
    await (await import('./ui/doctor')).runDoctorCommand();
    return;
  } else if (subcommand === 'auth') {
    // Handle auth subcommands
    try {
      await (await import('./commands/auth')).handleAuthCommand(args.slice(1));
    } catch (error) {
      failCommand(error)
    }
    return;
  } else if (subcommand === 'connect') {
    // Handle connect subcommands
    try {
      await (await import('./commands/connect')).handleConnectCommand(args.slice(1));
    } catch (error) {
      failCommand(error)
    }
    return;
  } else if (subcommand === 'sandbox') {
    try {
      await (await import('./commands/sandbox')).handleSandboxCommand(args.slice(1));
    } catch (error) {
      failCommand(error)
    }
    return;
  } else if (subcommand === 'server') {
    try {
      await (await import('./commands/server')).handleServerCommand(args.slice(1));
    } catch (error) {
      failCommand(error)
    }
    return;
  } else if (subcommand === 'bye') {
    console.log('Bye!');
    process.exit(0);
  } else if (subcommand === 'install-pi-tools') {
    try {
      const { handleInstallPiTools } = await import('./commands/installPiTools');
      await handleInstallPiTools(args.slice(1));
    } catch (error) {
      console.error(error instanceof Error ? error.message : 'Pi tools installation failed');
      process.exitCode = 1;
    }
    return;
  } else if (subcommand === 'install-terminal-hooks') {
    // B-105: install/remove the global claude SessionStart+SessionEnd hook
    // pair that mirrors hand-typed terminal claude sessions.
    try {
      const { installTerminalHooks, parseTerminalHooksArgs, TERMINAL_HOOKS_HELP } = await import('./commands/installTerminalHooks');
      const command = parseTerminalHooksArgs(args.slice(1));
      if (command.action === 'help') {
        console.log(TERMINAL_HOOKS_HELP);
        return;
      }
      await installTerminalHooks({ remove: command.action === 'remove' });
      process.exit(0);
    } catch (error) {
      failCommand(error)
    }
  } else if (subcommand === 'agent-home') {
    // B-478: show / pin where Claude Code and Codex keep their conversations.
    try {
      const { parseAgentHomeArgs, runAgentHomeCommand } = await import('./commands/agentHome');
      await runAgentHomeCommand(parseAgentHomeArgs(args.slice(1)));
      process.exit(0);
    } catch (error) {
      console.error(chalk.red('Error:'), error instanceof Error ? error.message : 'Unknown error')
      process.exit(1)
    }
  } else if (subcommand === 'spawn') {
    try {
      const { handleSpawnCommand } = await import('./commands/spawn');
      await handleSpawnCommand(args.slice(1));
    } catch (error) {
      failCommand(error)
    }
    return;
  } else if (subcommand === 'account' || subcommand === 'accounts') {
    // B-850a: this machine's accounts (subscription / API) for Claude sessions.
    try {
      const { handleAccountCommand } = await import('./commands/account');
      await handleAccountCommand(args.slice(1));
    } catch (error) {
      failCommand(error)
    }
    return exitAfterFlush(process.exitCode ?? 0);
  } else if ((subcommand === 'session' || subcommand === 'sessions') && args[1] === 'provider') {
    // B-794: per-session Claude provider binding.
    try {
      const { handleSessionProviderCommand } = await import('./commands/sessionProvider');
      await handleSessionProviderCommand(args.slice(2));
    } catch (error) {
      failCommand(error)
    }
    return exitAfterFlush(process.exitCode ?? 0);
  } else if (subcommand === 'terminal') {
    try {
      const { handleTerminalCommand } = await import('./commands/terminal');
      await handleTerminalCommand(args.slice(1));
    } catch (error) {
      failCommand(error)
    }
    return exitAfterFlush(process.exitCode ?? 0);
  } else if (subcommand === 'sessions') {
    try {
      const { handleSessionsCommand } = await import('./commands/sessions');
      await handleSessionsCommand(args.slice(1));
    } catch (error) {
      failCommand(error)
    }
    return;
  } else if (subcommand === 'send') {
    try {
      const { handleSendCommand } = await import('./commands/send');
      await handleSendCommand(args.slice(1));
    } catch (error) {
      failCommand(error)
    }
    return;
  } else if (subcommand === 'resume') {
    try {
      await (await import('./resume/handleResumeCommand')).handleResumeCommand(args.slice(1));
    } catch (error) {
      failCommand(error)
    }
    return;
  } else if (subcommand === 'codex') {
    // Handle codex command
    try {
      await (await import('./commands/codexCommand')).handleCodexCommand(args.slice(1));
      // Do not force exit here; allow instrumentation to show lingering handles
    } catch (error) {
      failCommand(error)
    }
    return;
  } else if (subcommand === 'gemini') {
    // Handle gemini subcommands
    const geminiSubcommand = args[1];
    
    // Handle "very-happy gemini model set <model>" command
    if (geminiSubcommand === 'model' && args[2] === 'set' && args[3]) {
      const modelName = args[3];
      if (!accountModelNameOk(modelName)) {
        console.error(`Invalid model: ${modelName}`);
        console.error(`Examples: gemini-4-neon, gemini-4-carbon, gemini-4-hydrogen, gemini-4-argon, gemini-3.1-pro-preview`);
        process.exit(1);
      }
      
      try {
        const { existsSync, readFileSync, writeFileSync, mkdirSync } = require('fs');
        const { join } = require('path');
        const { homedir } = require('os');
        
        const configDir = join(homedir(), '.gemini');
        const configPath = join(configDir, 'config.json');
        
        // Create directory if it doesn't exist
        if (!existsSync(configDir)) {
          mkdirSync(configDir, { recursive: true });
        }
        
        // Read existing config or create new one
        let config: any = {};
        if (existsSync(configPath)) {
          try {
            config = JSON.parse(readFileSync(configPath, 'utf-8'));
          } catch (error) {
            // Ignore parse errors, start fresh
            config = {};
          }
        }
        
        // Update model in config
        config.model = modelName;
        
        // Write config back
        writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf-8');
        console.log(`✓ Model set to: ${modelName}`);
        console.log(`  Config saved to: ${configPath}`);
        console.log(`  This model will be used in future sessions.`);
        process.exit(0);
      } catch (error) {
        console.error('Failed to save model configuration:', error);
        process.exit(1);
      }
    }
    
    // Handle "very-happy gemini model get" command
    if (geminiSubcommand === 'model' && args[2] === 'get') {
      try {
        const { existsSync, readFileSync } = require('fs');
        const { join } = require('path');
        const { homedir } = require('os');
        
        const configPaths = [
          join(homedir(), '.gemini', 'config.json'),
          join(homedir(), '.config', 'gemini', 'config.json'),
        ];
        
        let model: string | null = null;
        for (const configPath of configPaths) {
          if (existsSync(configPath)) {
            try {
              const config = JSON.parse(readFileSync(configPath, 'utf-8'));
              model = config.model || config.GEMINI_MODEL || null;
              if (model) break;
            } catch (error) {
              // Ignore parse errors
            }
          }
        }
        
        if (model) {
          console.log(`Current model: ${model}`);
        } else if (process.env.GEMINI_MODEL) {
          console.log(`Current model: ${process.env.GEMINI_MODEL} (from GEMINI_MODEL env var)`);
        } else {
          console.log(`Current model: ${DEFAULT_GEMINI_MODEL} (default)`);
        }
        process.exit(0);
      } catch (error) {
        console.error('Failed to read model configuration:', error);
        process.exit(1);
      }
    }
    
    // Handle "very-happy gemini project set <project-id>" command
    if (geminiSubcommand === 'project' && args[2] === 'set' && args[3]) {
      const projectId = args[3];
      
      try {
        const { saveGoogleCloudProjectToConfig } = await import('@/gemini/utils/config');
        const { readCredentialsForConfiguredRelay } = await import('@/persistence');
        const { ApiClient } = await import('@/api/api');
        
        // Try to get current user email from Happy cloud token
        let userEmail: string | undefined = undefined;
        try {
          const credentials = await readCredentialsForConfiguredRelay();
          if (credentials) {
            const api = await ApiClient.create(credentials);
            const vendorToken = await api.getVendorToken('gemini');
            if (vendorToken?.oauth?.id_token) {
              const parts = vendorToken.oauth.id_token.split('.');
              if (parts.length === 3) {
                const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
                userEmail = payload.email;
              }
            }
          }
        } catch {
          // If we can't get email, project will be saved globally
        }
        
        saveGoogleCloudProjectToConfig(projectId, userEmail);
        console.log(`✓ Google Cloud Project set to: ${projectId}`);
        if (userEmail) {
          console.log(`  Linked to account: ${userEmail}`);
        }
        console.log(`  This project will be used for Google Workspace accounts.`);
        process.exit(0);
      } catch (error) {
        console.error('Failed to save project configuration:', error);
        process.exit(1);
      }
    }
    
    // Handle "very-happy gemini project get" command
    if (geminiSubcommand === 'project' && args[2] === 'get') {
      try {
        const { readGeminiLocalConfig } = await import('@/gemini/utils/config');
        const config = readGeminiLocalConfig();
        
        if (config.googleCloudProject) {
          console.log(`Current Google Cloud Project: ${config.googleCloudProject}`);
          if (config.googleCloudProjectEmail) {
            console.log(`  Linked to account: ${config.googleCloudProjectEmail}`);
          } else {
            console.log(`  Applies to: all accounts (global)`);
          }
        } else if (process.env.GOOGLE_CLOUD_PROJECT) {
          console.log(`Current Google Cloud Project: ${process.env.GOOGLE_CLOUD_PROJECT} (from env var)`);
        } else {
          console.log('No Google Cloud Project configured.');
          console.log('');
          console.log('If you see "Authentication required" error, you may need to set a project:');
          console.log('  very-happy gemini project set <your-project-id>');
          console.log('');
          console.log('This is required for Google Workspace accounts.');
          console.log('Guide: https://goo.gle/gemini-cli-auth-docs#workspace-gca');
        }
        process.exit(0);
      } catch (error) {
        console.error('Failed to read project configuration:', error);
        process.exit(1);
      }
    }
    
    // Handle "very-happy gemini project" (no subcommand) - show help
    if (geminiSubcommand === 'project' && !args[2]) {
      console.log('Usage: very-happy gemini project <command>');
      console.log('');
      console.log('Commands:');
      console.log('  set <project-id>   Set Google Cloud Project ID');
      console.log('  get                Show current Google Cloud Project ID');
      console.log('');
      console.log('Google Workspace accounts require a Google Cloud Project.');
      console.log('If you see "Authentication required" error, set your project ID.');
      console.log('');
      console.log('Guide: https://goo.gle/gemini-cli-auth-docs#workspace-gca');
      process.exit(0);
    }
    
    // Handle gemini command (ACP-based agent)
    try {
      const parsed = parsePiRunnerArgs(args.slice(1), { command: 'gemini', adapter: 'gemini' });
      const { credentials } = await authAndSetupMachineIfNeeded();
      await ensureDaemonRunning({ startedBy: parsed.startedBy });

      if (parsed.startedBy === 'daemon' || parsed.resume) {
        // Web/daemon spawns and resumes run via the unified ACP runner so Gemini gets
        // streaming, live ACP model/mode catalogs, session/load resume, and in-place account switching.
        const { runAcp, resolveAcpAgentConfig } = await import('@/agent/acp');
        const resolved = resolveAcpAgentConfig(['gemini', ...parsed.passthrough]);
        await runAcp({
          credentials,
          startedBy: parsed.startedBy,
          verbose: parsed.verbose,
          permissionMode: parsed.permissionMode,
          model: parsed.model,
          agentName: resolved.agentName,
          command: resolved.command,
          args: resolved.args,
          resumeAgentSessionId: parsed.resume,
        });
      } else {
        const { runGemini } = await import('@/gemini/runGemini');
        await runGemini({
          credentials,
          startedBy: parsed.startedBy,
          model: parsed.model,
          permissionMode: parsed.permissionMode,
        });
      }
    } catch (error) {
      failCommand(error)
    }
    return;
  } else if (subcommand === 'pi') {
    if (args[1] === '--terminal') {
      try {
        const { runPiTerminal } = await import('@/commands/piTerminal');
        process.exitCode = await runPiTerminal(args.slice(2));
      } catch (error) {
        console.error(chalk.red('Error:'), error instanceof Error ? error.message : 'Unknown error');
        process.exitCode = 1;
      }
      return;
    }
    // pi via the generic ACP runner + pi-acp adapter. Kept as its own
    // subcommand so the daemon can spawn it with the same argv shape it uses
    // for every backend (see parsePiRunnerArgs for which flags are consumed or dropped).
    // A missing adapter surfaces as a backend `status: 'error'` (which may or
    // may not also throw, depending on whether a prompt is in flight), so the
    // hint is printed from whichever path reports it first, once.
    let hintPrinted = false;
    const printHint = (detail: string | undefined) => {
      const hint = piAdapterMissingHint(detail);
      if (hint && !hintPrinted) {
        hintPrinted = true;
        console.error(chalk.yellow(hint));
      }
    };
    try {
      const parsed = parsePiRunnerArgs(args.slice(1));
      const piBackendMode = resolvePiBackendMode(process.env, commandOnPath);
      const useNativePiRpc = piBackendMode === 'rpc';
      // B-596 / B-1017: native `pi --mode rpc` only requires `pi`; legacy ACP requires both `pi` and `pi-acp`.
      if (parsed.startedBy !== 'daemon') {
        const missing = useNativePiRpc
          ? missingPiRpcPrerequisites(commandOnPath, process.env)
          : missingPiPrerequisites(commandOnPath, process.env);
        if (missing.length > 0) {
          console.error(chalk.yellow(piSetupMessage(missing)));
          process.exit(1);
        }
      }
      const { runAcp, resolveAcpAgentConfig } = await import('@/agent/acp');

      const resolved = useNativePiRpc
        ? { agentName: 'pi' as const, command: 'pi', args: parsed.passthrough }
        : resolveAcpAgentConfig(['pi', ...parsed.passthrough]);
      const { credentials } = await authAndSetupMachineIfNeeded();
      await ensureDaemonRunning({ startedBy: parsed.startedBy })

      await runAcp({
        credentials,
        startedBy: parsed.startedBy,
        verbose: parsed.verbose,
        permissionMode: parsed.permissionMode,
        model: parsed.model,
        agentName: resolved.agentName,
        command: resolved.command,
        args: resolved.args,
        piNativeRpc: useNativePiRpc,
        onBackendError: printHint,
        resumeAgentSessionId: parsed.resume,
      });
      if (hintPrinted) { recordExitReason(1, 'pi adapter prerequisites are missing'); process.exit(1) }
    } catch (error) {
      recordExitReason(1, errorReason(error))
      console.error(chalk.red('Error:'), error instanceof Error ? error.message : 'Unknown error')
      printHint(error instanceof Error ? error.message : undefined)
      if (process.env.DEBUG) {
        console.error(error)
      }
      process.exit(1)
    }
    return;
  } else if (subcommand === 'dsh') {
    // B-952: DeepSeek Harness through its own ACP server (`dsh --profile acp`),
    // same argv shape as `very-happy pi` so the daemon spawns it like any backend.
    let hintPrinted = false;
    const printHint = (detail: string | undefined) => {
      const hint = dshFailureHint(detail, /no API key|MISSING_CREDENTIAL/i.test(detail ?? '') ? dshHintContext(configuration.happyHomeDir, { profile: null }) : {});
      if (hint && !hintPrinted) {
        hintPrinted = true;
        console.error(chalk.yellow(hint));
      }
    };
    try {
      const parsed = parsePiRunnerArgs(args.slice(1), { command: 'dsh', adapter: 'dsh' });
      // Fail before a session exists when dsh is missing or its Node is too old.
      // The daemon refuses such spawns from its own availability probe instead.
      if (parsed.startedBy !== 'daemon') {
        const problem = dshPrerequisiteProblem(commandOnPath('dsh'), nodeVersionOnPath());
        if (problem) {
          console.error(chalk.yellow(dshSetupMessage(problem)));
          process.exit(1);
        }
      }
      const { runAcp, resolveAcpAgentConfig } = await import('@/agent/acp');
      const resolved = resolveAcpAgentConfig(['dsh', ...parsed.passthrough]);
      const { credentials } = await authAndSetupMachineIfNeeded();
      await ensureDaemonRunning({ startedBy: parsed.startedBy })

      await runAcp({
        credentials,
        startedBy: parsed.startedBy,
        verbose: parsed.verbose,
        permissionMode: parsed.permissionMode,
        model: parsed.model,
        agentName: resolved.agentName,
        command: resolved.command,
        args: resolved.args,
        onBackendError: printHint,
        resumeAgentSessionId: parsed.resume,
      });
      if (hintPrinted) { recordExitReason(1, 'dsh prerequisites are missing'); process.exit(1) }
    } catch (error) {
      recordExitReason(1, errorReason(error))
      console.error(chalk.red('Error:'), error instanceof Error ? error.message : 'Unknown error')
      printHint(error instanceof Error ? error.message : undefined)
      if (process.env.DEBUG) {
        console.error(error)
      }
      process.exit(1)
    }
    return;
  } else if (subcommand === 'agy') {
    // Antigravity CLI over its own ACP server (`agy acp --process-per-session`),
    // supporting both machine Google login and per-session custom API accounts (`agy-api`).
    let hintPrinted = false;
    const printHint = (detail: string | undefined) => {
      const hint = agyFailureHint(detail, false);
      if (hint && !hintPrinted) {
        hintPrinted = true;
        console.error(chalk.yellow(hint));
      }
    };
    try {
      const parsed = parsePiRunnerArgs(args.slice(1), { command: 'agy', adapter: 'agy' });
      if (parsed.startedBy !== 'daemon' && !commandOnPath('agy')) {
        console.error(chalk.yellow(agySetupMessage()));
        process.exit(1);
      }
      const { runAcp, resolveAcpAgentConfig } = await import('@/agent/acp');
      const resolved = resolveAcpAgentConfig(['agy', ...parsed.passthrough]);
      const { credentials } = await authAndSetupMachineIfNeeded();
      await ensureDaemonRunning({ startedBy: parsed.startedBy })

      await runAcp({
        credentials,
        startedBy: parsed.startedBy,
        verbose: parsed.verbose,
        permissionMode: parsed.permissionMode,
        model: parsed.model,
        agentName: resolved.agentName,
        command: resolved.command,
        args: resolved.args,
        onBackendError: printHint,
        resumeAgentSessionId: parsed.resume,
      });
      if (hintPrinted) { recordExitReason(1, 'agy prerequisites are missing'); process.exit(1) }
    } catch (error) {
      recordExitReason(1, errorReason(error))
      console.error(chalk.red('Error:'), error instanceof Error ? error.message : 'Unknown error')
      printHint(error instanceof Error ? error.message : undefined)
      if (process.env.DEBUG) {
        console.error(error)
      }
      process.exit(1)
    }
    return;
  } else if (subcommand === 'acp') {
    try {
      const { runAcp, resolveAcpAgentConfig } = await import('@/agent/acp');

      let startedBy: 'daemon' | 'terminal' | undefined = undefined;
      let verbose = false;
      const acpArgs: string[] = [];
      let customCommandMode = false;
      for (let i = 1; i < args.length; i++) {
        if (!customCommandMode && args[i] === '--started-by') {
          startedBy = args[++i] as 'daemon' | 'terminal';
          continue;
        }
        if (!customCommandMode && args[i] === '--verbose') {
          verbose = true;
          continue;
        }
        if (args[i] === '--') {
          customCommandMode = true;
        }
        acpArgs.push(args[i]);
      }

      const resolved = resolveAcpAgentConfig(acpArgs);
      const { credentials } = await authAndSetupMachineIfNeeded();
      await ensureDaemonRunning({ startedBy })

      await runAcp({
        credentials,
        startedBy,
        verbose,
        agentName: resolved.agentName,
        command: resolved.command,
        args: resolved.args,
      });
    } catch (error) {
      failCommand(error)
    }
    return;
  } else if (subcommand === 'openclaw') {
    try {
      const { runOpenClaw } = await import('@/openclaw/runOpenClaw');

      let startedBy: 'daemon' | 'terminal' | undefined = undefined;
      let verbose = false;
      let gatewayUrl: string | undefined;
      let gatewayToken: string | undefined;
      let gatewayPassword: string | undefined;
      for (let i = 1; i < args.length; i++) {
        if (args[i] === '--started-by') {
          startedBy = args[++i] as 'daemon' | 'terminal';
        } else if (args[i] === '--verbose') {
          verbose = true;
        } else if (args[i] === '--gateway-url') {
          gatewayUrl = args[++i];
        } else if (args[i] === '--gateway-token') {
          gatewayToken = args[++i];
        } else if (args[i] === '--gateway-password') {
          gatewayPassword = args[++i];
        }
      }

      const { credentials } = await authAndSetupMachineIfNeeded();
      await ensureDaemonRunning({ startedBy })

      await runOpenClaw({
        credentials,
        startedBy,
        verbose,
        gatewayUrl,
        gatewayToken,
        gatewayPassword,
      });
    } catch (error) {
      failCommand(error)
    }
    return;
  } else if (subcommand === 'logout') {
    // Keep for backward compatibility - redirect to auth logout
    console.log(chalk.yellow('Note: "very-happy logout" is deprecated. Use "very-happy auth logout" instead.\n'));
    try {
      await (await import('./commands/auth')).handleAuthCommand(['logout']);
    } catch (error) {
      failCommand(error)
    }
    return;
  } else if (subcommand === 'main-agent') {
    try {
      const { handleMainAgentCommand } = await import('./commands/mainAgent');
      await handleMainAgentCommand(args.slice(1));
    } catch (error) {
      console.error(error instanceof Error ? error.message : 'main-agent command failed');
      process.exitCode = 1;
    }
    return;
  } else if (subcommand === 'artifact' || subcommand === 'artifacts') {
    const { handleArtifactCommand } = await import('./commands/artifact');
    await handleArtifactCommand(args.slice(1));
    return;
  } else if (subcommand === 'todo') {
    try {
      const { handleTodoCommand } = await import('./commands/todo');
      await handleTodoCommand(args.slice(1));
    } catch (error) {
      console.error(JSON.stringify({ error: error instanceof Error ? error.message : 'Todo command failed' }));
      process.exitCode = 1;
    }
    return;
  } else if (subcommand === 'issue' || subcommand === 'issues') {
    try {
      const { handleIssueCommand } = await import('./commands/issue');
      await handleIssueCommand(args.slice(1));
    } catch (error) {
      console.error(error instanceof Error ? error.message : 'Issue command failed');
      process.exitCode = 1;
    }
    return;
  } else if (subcommand === 'settings') {
    // B-920: read / change Very Happy settings (high-risk changes need the owner's decision card).
    try {
      process.exitCode = await (await import('@/commands/settings')).handleSettingsCommand(args.slice(1))
    } catch (error) {
      failCommand(error)
    }
    return;
  } else if (subcommand === 'skill') {
    // B-917: Very Happy's own capability skill (progressive disclosure).
    try {
      await (await import('@/commands/skill')).handleSkillCommand(args.slice(1));
    } catch (error) {
      failCommand(error)
    }
    return;
  } else if (subcommand === 'teams') {
    try {
      const { handleTeamsCommand } = await import('./commands/teams');
      await handleTeamsCommand(args.slice(1));
    } catch (error) {
      console.error(error instanceof Error ? error.message : 'Teams command failed');
      process.exitCode = 1;
    }
    return;
  } else if (subcommand === 'auto') {
    try {
      const { handleAutoCommand } = await import('./commands/auto');
      await handleAutoCommand(args.slice(1));
    } catch (error) {
      console.error(chalk.red('Error:'), error instanceof Error ? error.message : 'Automation command failed');
      if (process.env.DEBUG) {
        console.error(error)
      }
      process.exitCode = 1;
    }
    return;
  } else if (subcommand === 'mcp' && (args.length === 1 || (args.length === 2 && args[1] === '--terminal-tools'))) {
    // Standalone stdio MCP server for the real claude CLI (web terminal path).
    // Register once with: claude mcp add --scope user very-happy-clipboard -- very-happy mcp
    // Bare `mcp` and the native Pi bridge are ours; `very-happy mcp add ...` still falls through
    // to claude's own `mcp` subcommand (happy forwards unknown args to claude).
    // NOTE: never print to stdout here — it would corrupt the MCP stdio framing.
    try {
      const { handleMcpCommand } = await import('./commands/mcp')
      await handleMcpCommand(args[1] === '--terminal-tools')
    } catch (error) {
      process.stderr.write(`[very-happy mcp] Fatal: ${error instanceof Error ? error.message : String(error)}\n`)
      process.exit(1)
    }
    return;
  } else if (subcommand === 'plugin' || subcommand === 'plugins') {
    // B-974c: Web plugins installed on this machine.
    try {
      const { handlePluginCommand } = await import('./commands/plugin');
      await handlePluginCommand(args.slice(1));
    } catch (error) {
      console.error(chalk.red('Error:'), error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    }
    return;
  } else if (subcommand === 'panels' || subcommand === 'attention') {
    // B-510: machine web panels + ask a person to step in.
    try {
      const { handlePanelsCommand, handleAttentionCommand } = await import('./commands/panels');
      if (subcommand === 'panels') await handlePanelsCommand(args.slice(1));
      else await handleAttentionCommand(args.slice(1));
    } catch (error) {
      console.error(chalk.red('Error:'), error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    }
    return;
  } else if (subcommand === 'notify') {
    // Handle notification command
    try {
      await handleNotifyCommand(args.slice(1));
    } catch (error) {
      failCommand(error)
    }
    return;
  } else if (subcommand === 'daemon') {
    // Show daemon management help
    const daemonSubcommand = args[1]

    if (daemonSubcommand === 'list') {
      try {
        const { children: sessions, daemon } = await listDaemonSessionsWithInfo()

        // B-856: machine-readable, with each session's CLI version and auto-restart status.
        if (args.includes('--json')) {
          console.log(JSON.stringify({ daemon: daemon ?? null, sessions }, null, 2))
          return
        }
        if (sessions.length === 0) {
          console.log('No active sessions this daemon is aware of (they might have been started by a previous version of the daemon)')
        } else {
          console.log('Active sessions:')
          console.log(JSON.stringify(sessions, null, 2))
          // B-505: the whole-machine "is anything mid-turn" answer, so an
          // operator does not have to open every session before a restart.
          const busy = sessions.filter((s: { turnActive?: boolean }) => s.turnActive === true)
          console.log(busy.length === 0
            ? 'No turn in flight on this machine (wrappers older than 0.2.139 do not report turns).'
            : `${busy.length} session(s) with a turn in flight: ${busy.map((s: { happySessionId: string }) => s.happySessionId).join(', ')}`)
          // B-507: and the other reason a machine is not idle — background
          // tasks (async sub-agents, backgrounded commands) after a turn ended.
          const background = sessions.filter((s: { backgroundTasks?: { count?: number } }) => (s.backgroundTasks?.count ?? 0) > 0)
          console.log(background.length === 0
            ? 'No background tasks in flight (wrappers older than 0.2.157 do not report them).'
            : `${background.length} session(s) with background tasks in flight: ${background.map((s: { happySessionId: string; backgroundTasks?: { count?: number } }) => `${s.happySessionId} (${s.backgroundTasks?.count})`).join(', ')}`)
          // B-856: per session, which CLI it runs and why it has (not) been restarted onto this daemon's.
          console.log('CLI version / auto-restart per session:')
          for (const line of formatDaemonList(sessions, daemon)) console.log(line)
        }
      } catch (error) {
        console.log('No daemon running')
      }
      return

    } else if (daemonSubcommand === 'stop-session') {
      const sessionId = args[2]
      if (!sessionId) {
        console.error('Session ID required')
        process.exit(1)
      }

      try {
        const success = await stopDaemonSession(sessionId)
        console.log(success ? 'Session stopped' : 'Failed to stop session')
      } catch (error) {
        console.log('No daemon running')
      }
      return

    } else if (daemonSubcommand === 'start') {
      const currentState = await readDaemonState()
      const running = await checkIfDaemonRunningAndCleanupStaleState()
      const currentDaemonMatches = currentState
        && currentState.startedWithCliVersion === configuration.currentCliVersion
        && daemonEndpointsMatch(
          currentState.serverUrl,
          currentState.webappUrl,
          configuration.serverUrl,
          configuration.webappUrl,
        )
      if (running && !currentDaemonMatches) {
        // B-505: a systemd-owned daemon must be restarted by its unit. Stopping
        // it here and spawning a detached replacement would leave the machine
        // unsupervised, and the default KillMode would take every running
        // session wrapper down with the old daemon.
        if (currentState?.supervisor === 'systemd') {
          console.error(`The running daemon is supervised by systemd; hand over through the unit instead:\n  ${SYSTEMD_RESTART_HINT}`)
          process.exit(1)
        }
        console.log('Configured relay or CLI version changed; restarting the existing daemon')
        await stopDaemon()
      }
      // B-770: a launchd-owned daemon goes back to its job — the documented
      // re-adopt (`daemon stop` exits 0, which KeepAlive.SuccessfulExit=false
      // leaves down; a plain kickstart starts the wrapper on the installed
      // CLI). A replacement spawned below would live outside the job. Only if
      // the job cannot be started does this fall back to the old spawn.
      const handedToLaunchd = running && !currentDaemonMatches && currentState?.supervisor === 'launchd' && await kickstartLaunchdJob()
      if (handedToLaunchd) {
        console.log('Started the launchd job on the installed CLI')
      } else {
        // Spawn detached daemon process. B-505: a daemon started from here is
        // owned by nobody, so it must not inherit a supervisor claim (a wrapper
        // spawned by a systemd unit carries INVOCATION_ID and the unit's env).
        const { HAPPY_DAEMON_SUPERVISOR: _supervisor, INVOCATION_ID: _invocation, ...detachedEnv } = process.env;
        const child = spawnHappyCLI(['daemon', 'start-sync'], {
          detached: true,
          stdio: 'ignore',
          env: detachedEnv
        });
        child.unref();
      }

      // Wait for daemon to write state file (5 s; 15 s via launchd, whose wrapper adds a shell and a re-exec)
      let started = false;
      for (let i = 0; i < (handedToLaunchd ? 150 : 50); i++) {
        if (await checkIfDaemonRunningAndCleanupStaleState()) {
          started = true;
          break;
        }
        await new Promise(resolve => setTimeout(resolve, 100));
      }

      if (started) {
        console.log('Daemon started successfully');
      } else {
        console.error('Failed to start daemon');
        process.exit(1);
      }
      process.exit(0);
    } else if (daemonSubcommand === 'start-sync') {
      await (await import('./daemon/run')).startDaemon()
      process.exit(0)
    } else if (daemonSubcommand === 'stop') {
      await stopDaemon()
      process.exit(0)
    } else if (daemonSubcommand === 'status') {
      await (await import('./ui/doctor')).runDoctorDaemon()
      process.exit(0)
    } else if (daemonSubcommand === 'logs') {
      // Simply print the path to the latest daemon log file
      const latest = await getLatestDaemonLog()
      if (!latest) {
        console.log('No daemon logs found')
      } else {
        console.log(latest.path)
      }
      process.exit(0)
    } else if (daemonSubcommand === 'install') {
      try {
        await (await import('./daemon/install')).install()
      } catch (error) {
        console.error(chalk.red('Error:'), error instanceof Error ? error.message : 'Unknown error')
        process.exit(1)
      }
    } else if (daemonSubcommand === 'uninstall') {
      try {
        await (await import('./daemon/uninstall')).uninstall()
      } catch (error) {
        console.error(chalk.red('Error:'), error instanceof Error ? error.message : 'Unknown error')
        process.exit(1)
      }
    } else {
      console.log(`
${chalk.bold('very-happy daemon')} - Daemon management

${chalk.bold('Usage:')}
  very-happy daemon start              Start the daemon (detached)
  very-happy daemon stop               ${DAEMON_STOP_HELP}
  very-happy daemon status             Show daemon status
  very-happy daemon list [--json]      List active sessions (CLI version, auto-restart status)

  If you want to kill all happy related processes run 
  ${chalk.cyan('very-happy doctor clean')}

${chalk.bold('Note:')} The daemon runs in the background and manages agent sessions and Web terminals.

${chalk.bold('To clean up runaway processes:')} Use ${chalk.cyan('very-happy doctor clean')}
`)
    }
    return;
  } else {

    // If the first argument is claude, remove it
    if (args.length > 0 && args[0] === 'claude') {
      args.shift()
    }

    // Parse command line arguments for main command
    const options: StartOptions = {}
    let showHelp = false
    let showVersion = false
    let chromeOverride: boolean | undefined = undefined  // Track explicit --chrome or --no-chrome
    const unknownArgs: string[] = [] // Collect unknown args to pass through to claude
    const parsedSandboxFlag = extractNoSandboxFlag(args)
    options.noSandbox = parsedSandboxFlag.noSandbox
    args.length = 0
    args.push(...parsedSandboxFlag.args)

    for (let i = 0; i < args.length; i++) {
      const arg = args[i]

      if (arg === '-h' || arg === '--help') {
        showHelp = true
        // Also pass through to claude
        unknownArgs.push(arg)
      } else if (arg === '-v' || arg === '--version') {
        showVersion = true
        // Also pass through to claude (will show after our version)
        unknownArgs.push(arg)
      } else if (arg === '--happy-starting-mode') {
        options.startingMode = z.enum(['local', 'remote']).parse(args[++i])
      } else if (arg === '--yolo') {
        // Shortcut for --dangerously-skip-permissions
        unknownArgs.push('--dangerously-skip-permissions')
      } else if (arg === '--model' || arg.startsWith('--model=')) {
        const model = arg === '--model' ? args[++i] : arg.slice('--model='.length)
        if (!model?.trim() || model.startsWith('-')) throw new Error('--model requires a model name')
        options.model = model
      } else if (arg === '--started-by') {
        options.startedBy = args[++i] as 'daemon' | 'terminal'
      } else if (arg === '--js-runtime') {
        const runtime = args[++i]
        if (runtime !== 'node' && runtime !== 'bun') {
          console.error(chalk.red(`Invalid --js-runtime value: ${runtime}. Must be 'node' or 'bun'`))
          process.exit(1)
        }
        options.jsRuntime = runtime
      } else if (arg === '--claude-env') {
        // Parse KEY=VALUE environment variable to pass to Claude
        const envArg = args[++i]
        if (envArg && envArg.includes('=')) {
          const eqIndex = envArg.indexOf('=')
          const key = envArg.substring(0, eqIndex)
          const value = envArg.substring(eqIndex + 1)
          options.claudeEnvVars = options.claudeEnvVars || {}
          options.claudeEnvVars[key] = value
        } else {
          console.error(chalk.red(`Invalid --claude-env format: ${envArg}. Expected KEY=VALUE`))
          process.exit(1)
        }
      } else if (arg === '--chrome') {
        chromeOverride = true
        // We'll add --chrome to claudeArgs after resolving settings default
      } else if (arg === '--no-chrome') {
        chromeOverride = false
        // Happy-specific flag to disable chrome even if default is on
      } else if (arg === '--settings') {
        // Intercept --settings flag - Happy uses this internally for session hooks
        const settingsValue = args[++i] // consume the value
        console.warn(chalk.yellow(`⚠️  Warning: --settings is used internally by Happy for session tracking.`))
        console.warn(chalk.yellow(`   Your settings file "${settingsValue}" will be ignored.`))
        console.warn(chalk.yellow(`   To configure Claude, edit ~/.claude/settings.json instead.`))
        // Don't pass through to claudeArgs
      } else {
        // Pass unknown arguments through to claude
        unknownArgs.push(arg)
        // Check if this arg expects a value (simplified check for common patterns)
        if (i + 1 < args.length && !args[i + 1].startsWith('-')) {
          unknownArgs.push(args[++i])
        }
      }
    }

    // Add unknown args to claudeArgs
    if (unknownArgs.length > 0) {
      options.claudeArgs = [...(options.claudeArgs || []), ...unknownArgs]
    }

    // Resolve Chrome mode: explicit flag > settings > false
    const settings = await readSettings()
    const chromeEnabled = chromeOverride ?? settings.chromeMode ?? false
    if (chromeEnabled) {
      options.claudeArgs = [...(options.claudeArgs || []), '--chrome']
    }

    // Show help
    if (showHelp) {
      console.log(`
${chalk.bold('very-happy')} - Open agent workspace for Web and terminal

${chalk.bold('Usage:')}
  very-happy [options]         Start the native Claude TUI with browser control
                            (requires the external claude command)
  very-happy auth              Manage authentication
  very-happy spawn             Spawn a remote session via the local daemon and
                            print its web URL (for automation; see spawn --help)
  very-happy send              Send a message into an existing session
                            (for automation; see send --help)
  very-happy terminal          List or attach to your Web terminals (terminal --help)
  very-happy sessions          List, read, stop, archive, approve or deny
                            sessions and their permission requests (for
                            automation; see sessions --help)
  very-happy account           This machine's Claude accounts (subscription
                            orgs, API keys) for per-session use (see account --help)
  very-happy codex             Start Codex mode
  very-happy gemini            Start Gemini mode (ACP)
  very-happy pi                Start pi mode (ACP via the pi-acp adapter)
  very-happy pi --terminal     Run native pi with title, clipboard and preview tools
                            inside a Very Happy terminal
  very-happy install-pi-tools  Install tools for directly launched pi sessions
                            (add --remove to uninstall)
  very-happy acp               Start a generic ACP-compatible agent
  very-happy openclaw          Connect through a configured OpenClaw gateway
  very-happy install-terminal-hooks
                            Install optional Claude terminal mirror hooks
                            (add --remove to uninstall them)
  very-happy agent-home        Show or pin where Claude Code / Codex keep their
                            conversations on this machine (agent-home --help)
  very-happy connect           Connect AI vendor API keys
  very-happy skill             What Very Happy can do, for agents (skill <area>)
  very-happy main-agent        Main agent default automations and their prechecks (main-agent --help)
  very-happy artifact          Publish HTML/Markdown/SVG/image pages to your account (artifact --help)
  very-happy todo              Built-in Todos and official agent skill (todo --help)
  very-happy issue             Issues: list, show, create, assign to an agent, comment (issue --help)
  very-happy auto              Scheduled / triggered automations: spawn, sticky
                            sessions or scripts with tracked runs (auto --help)
  very-happy sandbox           Configure and manage OS-level sandboxing
  very-happy notify            Send push notification
  very-happy plugin            Web plugins on this machine (plugin add|list|show|doctor…)
  very-happy panels            Web panels declared in settings.json (panels list|check)
  very-happy attention         Ask a person to step in (attention "<reason>" [--panel id])
  very-happy mcp               Stdio MCP server exposing copy_to_clipboard for a
                            plain claude CLI (register once with:
                            claude mcp add --scope user very-happy-clipboard -- very-happy mcp)
  very-happy daemon            Manage background service that allows
                            to spawn new sessions away from your computer
  very-happy doctor            System diagnostics & troubleshooting

${chalk.bold('Examples:')}
  very-happy                    Start the native Claude TUI (external claude required)
  very-happy --yolo             Start with bypassing permissions
                            shorthand for --dangerously-skip-permissions
  very-happy --chrome           Enable Chrome browser access for this session
  very-happy --no-chrome        Disable Chrome even if default is on
  very-happy --no-sandbox       Disable the Very Happy sandbox for this session
  very-happy --js-runtime bun   Use bun instead of node to spawn Claude Code
  very-happy --claude-env ANTHROPIC_BASE_URL=http://127.0.0.1:3456
                           Use a custom API endpoint (e.g., claude-code-router)
  very-happy pi                 Start pi (needs pi-acp on PATH)
  very-happy acp gemini         Start Gemini via generic ACP runner
  very-happy acp opencode   Start OpenCode through its built-in ACP adapter
  very-happy acp -- your-agent --acp
                           Start a custom ACP command that accepts --acp
  very-happy acp opencode --verbose
                           Print raw ACP backend/envelope events
  very-happy install-terminal-hooks
                           Mirror hand-started Claude inside Very Happy terminals
  very-happy auth login --force Authenticate
  very-happy doctor             Run diagnostics

${chalk.bold(CLAUDE_OPTIONS_HELP)}
  For example:

  very-happy --resume

${chalk.gray('─'.repeat(60))}
${chalk.bold.cyan('Claude Code Options (from `claude --help`):')}
`)
      
      // Run claude --help and display its output
      // Use execFileSync directly with claude CLI for runtime-agnostic compatibility
      try {
        const { claudeCliPath } = await import('./claude/claudeCliPath')
        const claudeHelp = execFileSync(claudeCliPath, ['--help'], { encoding: 'utf8', windowsHide: true })
        console.log(claudeHelp)
      } catch (e) {
        console.log(chalk.yellow('Could not retrieve claude help. Make sure claude is installed.'))
      }

      // With claude's own help appended this is ~27 KB, more than a pipe may hold.
      return exitAfterFlush(0)
    }

    // Show version
    if (showVersion) {
      console.log(`very-happy version: ${packageJson.version}`)
      // Don't exit - continue to pass --version to Claude Code
    }

    // Normal flow - auth and machine setup
    const {
      credentials
    } = await authAndSetupMachineIfNeeded();
    // B-512: a daemon-spawned wrapper does not check on its own daemon (see
    // claude/startupPlan.ts); terminal launches still make sure one runs.
    if (planClaudeStartup({ startedBy: options.startedBy, reconnect: false }).ensureDaemonRunning) {
      await ensureDaemonRunning({ startedBy: options.startedBy })
    }

    // Start the CLI
    try {
      const { runClaude } = await import('@/claude/runClaude')
      await runClaude(credentials, options);
    } catch (error) {
      failCommand(error)
    }
  }
}


/**
 * Handle notification command
 */
async function handleNotifyCommand(args: string[]): Promise<void> {
  let message = ''
  let title = ''
  let showHelp = false

  // Parse arguments
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]

    if (arg === '-p' && i + 1 < args.length) {
      message = args[++i]
    } else if (arg === '-t' && i + 1 < args.length) {
      title = args[++i]
    } else if (arg === '-h' || arg === '--help') {
      showHelp = true
    } else {
      console.error(chalk.red(`Unknown argument for notify command: ${arg}`))
      process.exit(1)
    }
  }

  if (showHelp) {
    console.log(`
${chalk.bold('very-happy notify')} - Send notification

${chalk.bold('Usage:')}
  very-happy notify -p <message> [-t <title>]    Send notification with custom message and optional title
  very-happy notify -h, --help                   Show this help

${chalk.bold('Options:')}
  -p <message>    Notification message (required)
  -t <title>      Notification title (optional, defaults to "Happy")

${chalk.bold('Examples:')}
  very-happy notify -p "Deployment complete!"
  very-happy notify -p "System update complete" -t "Server Status"
  very-happy notify -t "Alert" -p "Database connection restored"
`)
    return
  }

  if (!message) {
    console.error(chalk.red('Error: Message is required. Use -p "your message" to specify the notification text.'))
    console.log(chalk.gray('Run "very-happy notify --help" for usage information.'))
    process.exit(1)
  }

  // Load credentials
  let credentials = await readCredentialsForConfiguredRelay()
  if (!credentials) {
    console.error(chalk.red('Error: Not authenticated. Please run "very-happy auth login" first.'))
    process.exit(1)
  }

  console.log(chalk.blue('📱 Sending push notification...'))

  try {
    // Create API client and send push notification
    const { ApiClient } = await import('./api/api')
    const api = await ApiClient.create(credentials);

    // Use custom title or default to "Happy"
    const notificationTitle = title || 'Happy'

    // Send the push notification
    api.push().sendToAllDevices(
      notificationTitle,
      message,
      {
        source: 'cli',
        timestamp: Date.now()
      }
    )

    console.log(chalk.green('✓ Push notification sent successfully!'))
    console.log(chalk.gray(`  Title: ${notificationTitle}`))
    console.log(chalk.gray(`  Message: ${message}`))
    console.log(chalk.gray('  Check your mobile device for the notification.'))

    // Give a moment for the async operation to start
    await new Promise(resolve => setTimeout(resolve, 1000))

  } catch (error) {
    console.error(chalk.red('✗ Failed to send push notification'))
    throw error
  }
}

/** B-689: print the error for a terminal user AND record it in the log file —
 *  a daemon-spawned wrapper has no console (stdio: 'ignore'). */
function failCommand(error: unknown): never {
  recordExitReason(1, errorReason(error))
  console.error(chalk.red('Error:'), error instanceof Error ? error.message : 'Unknown error')
  if (process.env.DEBUG) {
    console.error(error)
  }
  process.exit(1)
}
