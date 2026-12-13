import { stringifyToolCommand } from '@/utils/toolCommand';
import type { Message, ToolCall } from '@/sync/typesMessage';
import { normalizePiToolCall } from '@/components/tools/piToolMapping';
import { walkToolCalls } from './turnDiffs';

type Outcome = 'passed' | 'failed' | 'partial' | 'timeout' | 'unknown';
export type TestRun = { command: string; output: string; outcome: Outcome; passed?: number; failed?: number; truncated: boolean };
const direct = /^(?:(?:npm|pnpm|yarn|bun)(?: (?:run|exec))? |npx )?(?:vitest(?: run)?|jest|test|pytest|python3? -m pytest|go test|cargo test)(?: [\w./:@,=+-]+)*$/;
const ansi = /\x1b\[[0-9;]*m/g;

// Only read an actual local tool result. Never infer success from the assistant,
// a CI link, an exit status alone, or a prefix. Keep retries as separate runs.
export function parseTestRun(raw: ToolCall): TestRun | null {
    const tool = normalizePiToolCall(raw);
    if (raw.state === 'running' || !['Bash', 'CodexBash', 'GeminiBash', 'shell', 'execute'].includes(tool.name)) return null;
    const command = stringifyToolCommand(tool.input?.command);
    if (!command) return null;
    if (!direct.test(command) || /^test(?: |$)/.test(command)) return null;
    const result = tool.result;
    const output = typeof result === 'string' ? result : [result?.stdout, result?.stderr, result?.error]
        .filter((text): text is string => typeof text === 'string' && text !== '').join('\n');
    const truncated = !!(raw.resultTruncated || raw.result?.truncated);
    const run: TestRun = { command, output, truncated, outcome: 'unknown' };
    const clean = output.replace(ansi, '').trim();
    if (raw.result?.timedOut || (raw.state === 'error' && /\b(timed out|timeout exceeded|time limit exceeded)\b/i.test(clean))) return { ...run, outcome: 'timeout' };
    const code = raw.result?.exitCode ?? raw.result?.exit_code ?? raw.result?.code;
    const error = raw.state !== 'completed' || (code != null && Number(code) !== 0) || raw.result?.interrupted
        || raw.result?.error || raw.result?.signal || raw.result?.success === false || /^(?:FAIL\b|ERROR\b|Tests? failed|Unhandled Error)/im.test(clean);
    if (truncated) return { ...run, outcome: error ? 'failed' : 'unknown' };
    const summaries = clean.split(/\r?\n/).map((line) => line.trim()).filter((line) =>
        /^Tests(?:\s+|:\s*)\d+ (?:passed|skipped|failed|todo|pending)\b/i.test(line)
        || /^(?:=+\s*)?\d+ (?:passed|failed|skipped|errors?|xfailed)(?:, .*?)? in [\d.]+s(?:\s*=+)?$/.test(line));
    if (summaries.length !== 1 || /(?:^|\n)\s*(?:Error:|Unhandled Errors|Tests? failed|Test Files.*failed)/i.test(clean)) return { ...run, outcome: error ? 'failed' : 'unknown' };
    const summary = summaries[0];
    const count = (key: string) => Number(summary.match(new RegExp(`(\\d+) ${key}\\b`, 'i'))?.[1] ?? 0);
    const passed = count('passed');
    const failed = count('failed') + count('errors?');
    const total = Number(summary.match(/\((\d+)\)\s*$/)?.[1] ?? count('total'));
    const partial = /\b(skipped|todo|pending|xfailed|xpassed|deselected|filtered out|disabled)\b/i.test(summary) || total > passed;
    const outcome = failed || error ? 'failed' : !passed || (total && total < passed) ? 'unknown' : partial ? 'partial' : 'passed';
    return { ...run, outcome, passed, failed };
}

export function turnTests(messages: readonly Message[]): TestRun[] {
    const runs: TestRun[] = [];
    for (const tool of walkToolCalls(messages)) {
        const run = parseTestRun(tool);
        if (run) runs.push(run);
    }
    return runs;
}
