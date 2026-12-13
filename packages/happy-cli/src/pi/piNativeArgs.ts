/**
 * B-1017: Native `pi --mode rpc` backend selector and CLI flag passthrough.
 *
 * By default, `very-happy pi` now connects directly to `pi --mode rpc`
 * (eliminating the lossy `pi-acp` translation layer) whenever `pi` is available.
 * Set `HAPPY_PI_BACKEND=acp` to fall back to legacy `pi-acp`.
 */

export type PiBackendMode = 'rpc' | 'acp';
export const PI_AGENT_SETTLED_MIN_VERSION = '0.80.4';

/** Pure: parse `major.minor.patch` from `pi --version` output, or null. */
export function parsePiSemver(versionOutput: string): [number, number, number] | null {
    const match = /(?:^|\s|v)(\d+)\.(\d+)\.(\d+)(?:\D|$)/.exec(versionOutput.trim());
    if (!match) return null;
    return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function supportsPiAgentSettled(versionOutput: string): boolean {
    const actual = parsePiSemver(versionOutput);
    if (!actual) return false;
    const minimum = PI_AGENT_SETTLED_MIN_VERSION.split('.').map(Number);
    for (let i = 0; i < 3; i += 1) {
        if (actual[i] !== minimum[i]) return actual[i] > minimum[i];
    }
    return true;
}

/** Native pi flags that take a following value argument. */
export const PI_NATIVE_VALUE_FLAGS: ReadonlySet<string> = new Set([
    '--provider',
    '--tools', '-t',
    '--exclude-tools', '-xt',
    '--extension', '-e',
    '--models',
    '--thinking',
    '--skill',
    '--prompt-template',
    '--system-prompt',
    '--append-system-prompt',
    '--session-dir',
    '--name', '-n',
]);

/** Native pi boolean flags (no value). */
export const PI_NATIVE_BOOL_FLAGS: ReadonlySet<string> = new Set([
    '--no-tools', '-nt',
    '--no-builtin-tools', '-nbt',
    '--no-extensions', '-ne',
    '--no-mcp',
    '--no-skills', '-ns',
    '--no-prompt-templates', '-np',
    '--no-context-files', '-nc',
    '--approve', '-a',
    '--no-approve', '-na',
    '--offline',
]);

export function resolvePiBackendMode(
    env: Readonly<Record<string, string | undefined>> = process.env,
    onPath?: (command: string) => boolean,
): PiBackendMode {
    const explicit = env.HAPPY_PI_BACKEND?.trim().toLowerCase();
    if (explicit === 'acp') return 'acp';
    if (explicit === 'rpc') return 'rpc';
    if (onPath && !env.PI_ACP_PI_COMMAND && !onPath('pi') && onPath('pi-acp')) {
        return 'acp';
    }
    return 'rpc';
}

export function missingPiRpcPrerequisites(
    onPath: (command: string) => boolean,
    env: Readonly<Record<string, string | undefined>>,
): Array<'pi'> {
    if (env.PI_ACP_PI_COMMAND) return [];
    return onPath('pi') ? [] : ['pi'];
}

/**
 * Pure: split a `provider/modelId` string (with optional `:thinking` suffix) into
 * `{ provider, modelId, thinking }`.
 */
export function splitPiModelSpec(spec: string): { provider?: string; modelId: string; thinking?: string } {
    let rest = spec.trim();
    let thinking: string | undefined;
    const colonIdx = rest.lastIndexOf(':');
    if (colonIdx > 0) {
        const candidate = rest.slice(colonIdx + 1).trim();
        if (['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(candidate)) {
            thinking = candidate;
            rest = rest.slice(0, colonIdx);
        }
    }
    const slashIdx = rest.indexOf('/');
    if (slashIdx > 0) {
        return {
            provider: rest.slice(0, slashIdx),
            modelId: rest.slice(slashIdx + 1),
            ...(thinking ? { thinking } : {}),
        };
    }
    return { modelId: rest, ...(thinking ? { thinking } : {}) };
}
