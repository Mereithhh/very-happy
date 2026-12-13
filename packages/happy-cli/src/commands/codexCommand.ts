import { resolve } from 'node:path'
import { configuration } from '@/configuration'
import { codexProfile, newCodexWorktree } from '@/codex/nativeLaunch'
import { authAndSetupMachineIfNeeded } from '@/ui/auth'
import { runCodex } from '@/codex/runCodex'
import { extractCodexResumeFlag, parseCodexNativeArgs } from '@/codex/cliArgs'
import { extractNoSandboxFlag } from '@/utils/sandboxFlags'
import { ensureDaemonRunning } from '@/daemon/ensureDaemonRunning'
import type { PermissionMode } from '@/api/types'

export async function handleCodexCommand(args: string[]): Promise<void> {
  let startedBy: 'daemon' | 'terminal' | undefined = undefined
  let permissionMode: PermissionMode | undefined = undefined
  const sandboxArgs = extractNoSandboxFlag(args)
  const codexArgs = extractCodexResumeFlag(sandboxArgs.args)
  const nativeArgs = parseCodexNativeArgs(codexArgs.args)

  for (let i = 0; i < nativeArgs.remainingArgs.length; i++) {
    if (nativeArgs.remainingArgs[i] === '--started-by') {
      startedBy = nativeArgs.remainingArgs[++i] as 'daemon' | 'terminal'
    } else if (nativeArgs.remainingArgs[i] === '--permission-mode') {
      permissionMode = nativeArgs.remainingArgs[++i] as PermissionMode
    } else if (nativeArgs.remainingArgs[i] === '--yolo') {
      permissionMode = 'yolo'
    }
  }

  if (nativeArgs.worktree && (codexArgs.resumeThreadId || startedBy === 'daemon')) {
    throw new Error('--worktree requires a new terminal session')
  }
  const profileConfig = nativeArgs.profile ? codexProfile(nativeArgs.profile) : undefined
  const { credentials, machineId } = await authAndSetupMachineIfNeeded()
  // B-965: a daemon-spawned wrapper never replaces the daemon that started it.
  await ensureDaemonRunning({ startedBy })

  if (nativeArgs.worktree) {
    const { WorktreeService } = await import('@/worktree/service')
    const service = new WorktreeService({ home: configuration.happyHomeDir, machineId })
    nativeArgs.additionalDirectories = nativeArgs.additionalDirectories.map(path => resolve(path))
    const directory = await newCodexWorktree(service, process.cwd())
    process.chdir(directory)
    process.env.PWD = directory
    console.log(`Codex worktree: ${directory}`)
  }

  const hasNativeArgs = nativeArgs.processArgs.length > 0
    || nativeArgs.additionalDirectories.length > 0
    || Boolean(nativeArgs.model || nativeArgs.profile || nativeArgs.search || nativeArgs.approveForMe || nativeArgs.worktree);

  await runCodex({
    credentials,
    startedBy,
    noSandbox: sandboxArgs.noSandbox,
    resumeThreadId: codexArgs.resumeThreadId ?? undefined,
    permissionMode,
    ...(profileConfig ? { profileConfig } : {}),
    ...(hasNativeArgs ? { nativeArgs } : {}),
  })
}
