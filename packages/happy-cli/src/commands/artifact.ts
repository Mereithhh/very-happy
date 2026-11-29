/**
 * B-994c `very-happy artifact` (spec「CLI 命令」): the shell entry to the same
 * implementation as the artifact_* MCP tools (src/artifacts/core.ts).
 *
 * `publish` always ends with the receipt line `artifact: <id> v<n>`
 * (wire `formatAgentArtifactCliReceipt`) so the Web can render a card for a
 * shell-run publish (pi / dsh / terminal agents). There is no delete:
 * deleting is Web-only (Owner D3). Exit codes: 0 ok, 1 bad
 * arguments or file, 2 server error, 3 version conflict after one retry.
 */
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { AGENT_ARTIFACT_KINDS, AgentArtifactIdSchema, agentArtifactWebPath, formatAgentArtifactCliReceipt, type AgentArtifactKind } from '@slopus/happy-wire';
import {
    ARTIFACT_EXIT_CODES, ArtifactError, createArtifactContext, describeArtifactFailure, formatSize, isScopedTeamWorker,
    KIND_LABEL, listArtifacts, listArtifactVersions, publishArtifact, readArtifact, type ArtifactContext,
} from '@/artifacts/core';
import { configuration } from '@/configuration';

export const ARTIFACT_HELP = `very-happy artifact — publish pages the user can open on any device (Artifacts)
  very-happy artifact publish <file> [--title <t>] [--id <artifactId>] [--kind html|markdown|svg|image] [--json]
  very-happy artifact get <id> [--version <n>] [--out <file>] [--json]
  very-happy artifact list [--session | --all] [--json]
  very-happy artifact versions <id> [--json]

publish uploads one self-contained HTML, Markdown, SVG or PNG/JPEG/GIF/WebP
file (≤ 6 MB), encrypted, to your account. --id publishes a new version of
that artifact (the latest 20 are kept); without it a new artifact is created.
A machine with the account key (legacy login or agent.key) can version any
artifact; other machines only those published from them, and for any other
--id a new artifact is created and the output says so.
The last line of publish is always \`artifact: <id> v<n>\`. Inside a session
the artifact is linked to it (HAPPY_SESSION_ID); list defaults to --session
there and to --all elsewhere. get prints text content; --out writes the full
body (images as raw bytes). Artifacts are private: only the user can create
a public link, in the Web. Deleting is done only in the Web (artifacts
page), never from the CLI. Exit codes: 0 ok, 1 bad arguments or file, 2 server error,
3 version conflict after one retry.`;

type Action = 'publish' | 'get' | 'list' | 'versions' | 'help';
export type ArtifactCommand = {
    action: Action; target?: string; title?: string; id?: string; kind?: AgentArtifactKind; version?: number; out?: string;
    scope?: 'session' | 'all'; json: boolean;
};

const VALUE_FLAGS: Record<Exclude<Action, 'help'>, string[]> = {
    publish: ['--title', '--id', '--kind'],
    get: ['--version', '--out'],
    list: [],
    versions: [],
};
const BOOL_FLAGS: Record<Exclude<Action, 'help'>, string[]> = {
    publish: ['--json'], get: ['--json'], list: ['--session', '--all', '--json'], versions: ['--json'],
};

/** `YYYY-MM-DD HH:MM` in this machine's time zone. */
function localTime(ms: number): string {
    const d = new Date(ms);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Web page of one artifact (or the list), for the "delete in the Web" answer. */
export function artifactWebLink(artifactId?: string): string {
    const web = configuration.webappUrl.replace(/\/+$/, '');
    return artifactId ? `${web}${agentArtifactWebPath(artifactId)}` : `${web}/artifacts`;
}

const input = (message: string) => new ArtifactError('input', message, 'usage');

export function parseArtifactArgs(args: string[]): ArtifactCommand {
    if (args.length === 0 || args[0] === '--help' || args[0] === 'help' || args.includes('--help')) return { action: 'help', json: false };
    const action = args[0] as Action;
    // Owner D3: agents cannot delete; deleting is a Web-only action (the server makes the route human-only).
    if (args[0] === 'delete') throw new ArtifactError('input', `删除请在 Web 上操作：${artifactWebLink(args.slice(1).find(arg => AgentArtifactIdSchema.safeParse(arg).success))}`, 'delete_in_web');
    if (!['publish', 'get', 'list', 'versions'].includes(action)) throw input(`Unknown artifact command "${args[0]}"; see very-happy artifact --help`);
    const a = action as Exclude<Action, 'help'>;
    const flags: Record<string, string | true> = {};
    let target: string | undefined;
    for (let i = 1; i < args.length; i++) {
        const arg = args[i];
        if (arg.startsWith('--')) {
            const eq = arg.indexOf('=');
            const flag = eq === -1 ? arg : arg.slice(0, eq);
            if (Object.hasOwn(flags, flag)) throw input(`Duplicate option ${flag}`);
            if (VALUE_FLAGS[a].includes(flag)) {
                const value = eq === -1 ? args[++i] : arg.slice(eq + 1);
                if (value === undefined || (eq === -1 && value.startsWith('--'))) throw input(`Missing value for ${flag}`);
                flags[flag] = value;
            } else if (BOOL_FLAGS[a].includes(flag) && eq === -1) {
                flags[flag] = true;
            } else {
                throw input(`${flag} is not an option of artifact ${a}`);
            }
        } else {
            if (target !== undefined) throw input(`Unexpected argument "${arg}"`);
            target = arg;
        }
    }
    const command: ArtifactCommand = { action: a, json: flags['--json'] === true };
    if (a === 'list') {
        if (target !== undefined) throw input('artifact list takes no argument');
        if (flags['--session'] && flags['--all']) throw input('Use either --session or --all');
        if (flags['--session']) command.scope = 'session';
        if (flags['--all']) command.scope = 'all';
        return command;
    }
    if (!target) throw input(a === 'publish' ? 'artifact publish needs a file' : `artifact ${a} needs an artifact id`);
    if (a !== 'publish' && !AgentArtifactIdSchema.safeParse(target).success) throw input('Artifact ids are UUIDs (see very-happy artifact list)');
    command.target = target;
    if (a === 'publish') {
        if (typeof flags['--title'] === 'string') {
            const title = flags['--title'].trim();
            if (!title || title.length > 200) throw input('--title must be 1–200 characters');
            command.title = title;
        }
        if (typeof flags['--id'] === 'string') {
            if (!AgentArtifactIdSchema.safeParse(flags['--id']).success) throw input('--id must be an artifact id (UUID)');
            command.id = flags['--id'];
        }
        if (typeof flags['--kind'] === 'string') {
            if (!(AGENT_ARTIFACT_KINDS as readonly string[]).includes(flags['--kind'])) throw input('--kind must be html, markdown, svg or image');
            command.kind = flags['--kind'] as AgentArtifactKind;
        }
    }
    if (a === 'get') {
        if (typeof flags['--version'] === 'string') {
            if (!/^[1-9][0-9]{0,8}$/.test(flags['--version'])) throw input('--version must be a positive integer');
            command.version = Number(flags['--version']);
        }
        if (typeof flags['--out'] === 'string') command.out = flags['--out'];
    }
    return command;
}

export type ArtifactIo = { out: (line: string) => void; err: (line: string) => void; context?: () => Promise<ArtifactContext> };

const defaultIo: ArtifactIo = { out: (line) => console.log(line), err: (line) => console.error(line) };

/** Runs one command; returns the exit code (never throws). */
export async function runArtifactCommand(args: string[], io: ArtifactIo = defaultIo): Promise<number> {
    try {
        const command = parseArtifactArgs(args);
        if (command.action === 'help') { io.out(ARTIFACT_HELP); return 0; }
        const sessionId = process.env.HAPPY_SESSION_ID || null;
        const ctx = await (io.context ?? (() => createArtifactContext({ sessionId, cwd: process.cwd() })))();
        const web = configuration.webappUrl.replace(/\/+$/, '');
        switch (command.action) {
            case 'publish': {
                const result = await publishArtifact({ path: command.target!, title: command.title, artifactId: command.id, kind: command.kind }, ctx);
                if (command.json) { const { updatesAnyArtifact: _any, ...json } = result; io.out(JSON.stringify(json)); }
                else {
                    io.out(`Published "${result.title}" v${result.version} (${KIND_LABEL[result.kind] ?? result.kind}, ${formatSize(result.sizeBytes)}): ${web}${result.url}`);
                    io.out(result.updatesAnyArtifact
                        ? `New versions: --id ${result.artifactId} (this machine can update any of the account's artifacts).`
                        : `New versions: --id ${result.artifactId} (this machine can only update artifacts published from it).`);
                    if (result.replacedArtifactId) io.out(`Note: ${result.replacedArtifactId} was created on another device and cannot be updated from this machine; this is a new artifact.`);
                    if (result.prunedVersions.length) io.out(`Removed old versions: ${result.prunedVersions.join(', ')}`);
                }
                io.out(formatAgentArtifactCliReceipt(result.artifactId, result.version));
                return 0;
            }
            case 'get': {
                const result = await readArtifact({ artifactId: command.target!, version: command.version }, ctx);
                if (command.out) {
                    const path = resolve(process.cwd(), command.out);
                    await writeFile(path, result.encoding === 'base64' ? Buffer.from(result.content, 'base64') : result.content);
                    const { content: _content, ...meta } = result;
                    io.out(command.json ? JSON.stringify({ ...meta, out: path }) : `Wrote "${result.title}" v${result.version} to ${path}`);
                    return 0;
                }
                if (result.encoding === 'base64') throw input('This artifact is an image; use --out <file> to save it.');
                io.out(command.json ? JSON.stringify(result) : result.content);
                return 0;
            }
            case 'list': {
                const scoped = await isScopedTeamWorker();
                const sessionOnly = scoped ? true : command.scope ? command.scope === 'session' : Boolean(sessionId);
                const items = await listArtifacts({ sessionOnly }, ctx);
                if (command.json) io.out(JSON.stringify({ items }));
                else if (!items.length) io.out(sessionOnly ? 'No artifacts from this session.' : 'No artifacts.');
                else for (const item of items) io.out(`${item.artifactId}  v${item.latestVersion}  ${(KIND_LABEL[item.kind] ?? item.kind).padEnd(8)}  ${localTime(item.updatedAt)}  ${item.title}${item.activeShareLinks ? '  [shared]' : ''}`);
                return 0;
            }
            case 'versions': {
                const items = await listArtifactVersions(command.target!, ctx);
                if (command.json) io.out(JSON.stringify({ items }));
                else for (const item of items) io.out(`v${item.version}  ${(KIND_LABEL[item.kind] ?? item.kind).padEnd(8)}  ${formatSize(item.sizeBytes).padStart(7)}  ${localTime(item.createdAt)}`);
                return 0;
            }
        }
        return 1;
    } catch (error) {
        const failure = describeArtifactFailure(error);
        io.err(failure.code && failure.kind !== 'input' ? `${failure.message} (${failure.code})` : failure.message);
        return ARTIFACT_EXIT_CODES[failure.kind];
    }
}

export async function handleArtifactCommand(args: string[]): Promise<void> {
    process.exitCode = await runArtifactCommand(args);
}
