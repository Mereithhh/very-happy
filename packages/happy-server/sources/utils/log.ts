import pino from 'pino';
import pretty from 'pino-pretty';
import { join } from 'path';
import { preparePrivateDebugLogFile } from './privateDebugLog';
import { sanitizeLogText, sanitizeLogValue } from './logSafety';

// Single log file name created once at startup
let consolidatedLogFile: string | undefined;

if (process.env.DANGEROUSLY_LOG_TO_SERVER_FOR_AI_AUTO_DEBUGGING) {
    const logsDir = join(process.cwd(), '.logs');
    try {
        // Create filename once at startup
        const now = new Date();
        const month = String(now.getMonth() + 1).padStart(2, '0');
        const day = String(now.getDate()).padStart(2, '0');
        const hour = String(now.getHours()).padStart(2, '0');
        const min = String(now.getMinutes()).padStart(2, '0');
        const sec = String(now.getSeconds()).padStart(2, '0');
        consolidatedLogFile = preparePrivateDebugLogFile(logsDir, `${month}-${day}-${hour}-${min}-${sec}.log`);
        console.log('[PINO] Remote debugging logs enabled');
    } catch {
        console.error('Failed to create private remote-debug log sink');
    }
}

// Format time as HH:MM:ss.mmm in local time
function formatLocalTime(timestamp?: number) {
    const date = timestamp ? new Date(timestamp) : new Date();
    const hours = String(date.getHours()).padStart(2, '0');
    const mins = String(date.getMinutes()).padStart(2, '0');
    const secs = String(date.getSeconds()).padStart(2, '0');
    const ms = String(date.getMilliseconds()).padStart(3, '0');
    return `${hours}:${mins}:${secs}.${ms}`;
}

const VALID_LOG_LEVELS = new Set<pino.LevelWithSilent>(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']);

export function resolveLogLevel(env: NodeJS.ProcessEnv = process.env): pino.LevelWithSilent {
    const raw = env.LOG_LEVEL?.trim().toLowerCase();
    if (raw && VALID_LOG_LEVELS.has(raw as pino.LevelWithSilent)) {
        return raw as pino.LevelWithSilent;
    }
    return env.NODE_ENV === 'production' ? 'info' : 'debug';
}

export function shouldUsePrettyLogs(env: NodeJS.ProcessEnv = process.env): boolean {
    const format = env.LOG_FORMAT?.trim().toLowerCase();
    if (format === 'json') return false;
    if (format === 'pretty') return true;
    return env.NODE_ENV !== 'production';
}

// IMPORTANT: do NOT use pino's `transport` option here.
//
// pino transports run the target (pino-pretty, pino/file) in a worker_thread,
// which resolves the module from a real path on disk. happy-server ships as a
// single-file `bun build --compile` binary (see happy-cli `happy server`); inside
// Bun's virtual $bunfs there is no node_modules/pino-pretty for the worker to
// load, so the threaded transport crashes at startup.
//
// In-process streams (pino.destination in production, pino-pretty in dev,
// composed with pino.multistream) need no worker and no on-disk resolution, so
// they work identically whether bundled or run from source.
// Production defaults to async JSON stdout to avoid formatting ~1.5k+ lines/s
// synchronously on the Node event loop.
const logLevel = resolveLogLevel();
const primaryStream = shouldUsePrettyLogs()
    ? pretty({
        colorize: true,
        translateTime: 'HH:MM:ss.l',
        ignore: 'pid,hostname',
        messageFormat: '{levelLabel} {msg} | [{time}]',
        errorLikeObjectKeys: ['err', 'error'],
    })
    : pino.destination({ fd: 1, sync: false });

const loggerStreams: pino.StreamEntry[] = [{ level: logLevel === 'silent' ? 'fatal' : logLevel, stream: primaryStream }];

if (process.env.DANGEROUSLY_LOG_TO_SERVER_FOR_AI_AUTO_DEBUGGING && consolidatedLogFile) {
    loggerStreams.push({
        level: 'debug',
        stream: pino.destination({ dest: consolidatedLogFile, mkdir: true }),
    });
}

// Shared core options: both loggers add localTime to every entry and emit the
// same timestamp shape. Stream selection (pretty/file) is layered on top.
const baseOptions = {
    level: logLevel,
    formatters: {
        log: (object: any) => {
            // Add localTime to every log entry
            return {
                ...object,
                localTime: formatLocalTime(typeof object.time === 'number' ? object.time : undefined),
            };
        },
    },
    timestamp: () => `,"time":${Date.now()},"localTime":"${formatLocalTime()}"`,
} satisfies pino.LoggerOptions;

// Main server logger with local time formatting (always multistream so tests/hooks can attach sinks via streamSym.add)
export const logger = pino(baseOptions, pino.multistream(loggerStreams));

// Optional file-only logger for remote logs from CLI/mobile
export const fileConsolidatedLogger = process.env.DANGEROUSLY_LOG_TO_SERVER_FOR_AI_AUTO_DEBUGGING && consolidatedLogFile ?
    pino(baseOptions, pino.destination({ dest: consolidatedLogFile, mkdir: true })) : undefined;

function sanitizeLogArgument(value: unknown): any {
    return typeof value === 'string' ? sanitizeLogText(value) : sanitizeLogValue(value);
}

export function log(src: any, ...args: any[]) {
    if (!logger.isLevelEnabled('info')) return;
    logger.info(sanitizeLogArgument(src), ...args.map(sanitizeLogArgument));
}

export function warn(src: any, ...args: any[]) {
    if (!logger.isLevelEnabled('warn')) return;
    logger.warn(sanitizeLogArgument(src), ...args.map(sanitizeLogArgument));
}

export function error(src: any, ...args: any[]) {
    if (!logger.isLevelEnabled('error')) return;
    logger.error(sanitizeLogArgument(src), ...args.map(sanitizeLogArgument));
}

export function debug(src: any, ...args: any[]) {
    if (!logger.isLevelEnabled('debug')) return;
    logger.debug(sanitizeLogArgument(src), ...args.map(sanitizeLogArgument));
}
