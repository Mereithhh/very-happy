export interface ParsedCodexNativeArgs {
    /** Process-level flags forwarded to `codex ... app-server` (`-c`, `--enable`, `--disable`, `--strict-config`). */
    processArgs: string[];
    profile?: string;
    model?: string;
    additionalDirectories: string[];
    search: boolean;
    approveForMe: boolean;
    worktree: boolean;
    remainingArgs: string[];
}

/**
 * B-1016: Extract native Codex CLI flags that were previously silently discarded.
 */
export function parseCodexNativeArgs(args: readonly string[]): ParsedCodexNativeArgs {
    const processArgs: string[] = [];
    const additionalDirectories: string[] = [];
    const remainingArgs: string[] = [];
    let profile: string | undefined;
    let model: string | undefined;
    let search = false;
    let approveForMe = false;
    let worktree = false;

    const takeValue = (i: number, flag: string): { value?: string; advance: number } => {
        const arg = args[i];
        if (arg === flag) {
            const next = args[i + 1];
            if (next !== undefined && !next.startsWith('-')) return { value: next, advance: 1 };
            return { advance: 0 };
        }
        if (arg.startsWith(`${flag}=`)) return { value: arg.slice(flag.length + 1), advance: 0 };
        return { advance: 0 };
    };

    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (arg === '-c' || arg === '--config' || arg.startsWith('--config=')) {
            const flag = arg.startsWith('--config') ? '--config' : '-c';
            const { value, advance } = takeValue(i, flag);
            if (value) processArgs.push('-c', value);
            i += advance;
            continue;
        }
        if (arg === '--enable' || arg.startsWith('--enable=')) {
            const { value, advance } = takeValue(i, '--enable');
            if (value) processArgs.push('--enable', value);
            i += advance;
            continue;
        }
        if (arg === '--disable' || arg.startsWith('--disable=')) {
            const { value, advance } = takeValue(i, '--disable');
            if (value) processArgs.push('--disable', value);
            i += advance;
            continue;
        }
        if (arg === '--strict-config') {
            processArgs.push('--strict-config');
            continue;
        }
        if (arg === '-p' || arg === '--profile' || arg.startsWith('--profile=')) {
            const flag = arg.startsWith('--profile') ? '--profile' : '-p';
            const { value, advance } = takeValue(i, flag);
            if (!value?.trim()) throw new Error('--profile requires a name');
            profile = value;
            i += advance;
            continue;
        }
        if (arg === '-m' || arg === '--model' || arg.startsWith('--model=')) {
            const flag = arg.startsWith('--model') ? '--model' : '-m';
            const { value, advance } = takeValue(i, flag);
            if (!value?.trim()) throw new Error('--model requires a name');
            model = value;
            i += advance;
            continue;
        }
        if (arg === '--add-dir' || arg.startsWith('--add-dir=')) {
            const { value, advance } = takeValue(i, '--add-dir');
            if (value) additionalDirectories.push(value);
            i += advance;
            continue;
        }
        if (arg === '--search') {
            search = true;
            processArgs.push('-c', 'web_search="live"');
            continue;
        }
        if (arg === '--approve-for-me') {
            approveForMe = true;
            processArgs.push('--enable', 'guardian_approval');
            continue;
        }
        if (arg === '--worktree') {
            worktree = true;
            continue;
        }
        remainingArgs.push(arg);
    }

    return {
        processArgs,
        profile,
        model,
        additionalDirectories,
        search,
        approveForMe,
        worktree,
        remainingArgs,
    };
}

export function extractCodexResumeFlag(args: string[]): { resumeThreadId: string | null; args: string[] } {
    const remainingArgs: string[] = [];
    let resumeThreadId: string | null = null;

    for (let i = 0; i < args.length; i++) {
        const arg = args[i];

        if (arg === '--resume' || arg === '-r') {
            if (resumeThreadId !== null) {
                throw new Error('Codex resume flag can only be provided once.');
            }

            const nextArg = args[i + 1];
            if (!nextArg || nextArg.startsWith('-')) {
                throw new Error('Codex resume requires a thread ID: very-happy codex --resume <thread-id>');
            }

            resumeThreadId = nextArg;
            i++;
            continue;
        }

        if (arg.startsWith('--resume=')) {
            if (resumeThreadId !== null) {
                throw new Error('Codex resume flag can only be provided once.');
            }

            const value = arg.slice('--resume='.length).trim();
            if (!value) {
                throw new Error('Codex resume requires a thread ID: very-happy codex --resume <thread-id>');
            }

            resumeThreadId = value;
            continue;
        }

        remainingArgs.push(arg);
    }

    return {
        resumeThreadId,
        args: remainingArgs,
    };
}
