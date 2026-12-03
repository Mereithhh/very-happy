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

  const { credentials } = await authAndSetupMachineIfNeeded()
  // B-965: a daemon-spawned wrapper never replaces the daemon that started it.
  await ensureDaemonRunning({ startedBy })

  const hasNativeArgs = nativeArgs.processArgs.length > 0
    || nativeArgs.additionalDirectories.length > 0
    || Boolean(nativeArgs.model || nativeArgs.profile || nativeArgs.search || nativeArgs.approveForMe || nativeArgs.worktree);

  await runCodex({
    credentials,
    startedBy,
    noSandbox: sandboxArgs.noSandbox,
    resumeThreadId: codexArgs.resumeThreadId ?? undefined,
    permissionMode,
    ...(hasNativeArgs ? { nativeArgs } : {}),
  })
}
