/**
 * Fork the on-disk Claude session JSONL so a brand-new Happy session can
 * `claude --resume <newUuid>` against a copy of the prior conversation
 * — optionally truncated at a specific user-chosen message.
 *
 * Two surfaces:
 *   - forkSession(...)             → exact copy, no truncation
 *   - forkAndTruncateSession(...)  → copy up to but excluding the line
 *                                    whose `.uuid` matches truncateBeforeUuid
 *
 * Truncation hard-fails if the UUID is not found in the source. Silently
 * returning a non-truncated copy would lie to the caller about the rewind
 * point, which is worse than failing.
 */

import { randomUUID } from "node:crypto";
import { rename, open, unlink, writeFile } from "node:fs/promises";
import { createReadStream, createWriteStream } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { logger } from "@/ui/logger";

export type ClaudeRewindPoint = {
    uuid: string;
    text: string;
    timestamp: number;
    hasAttachments?: boolean;
};

export class ForkTruncateUuidNotFoundError extends Error {
    constructor(public readonly cutAfterUuid: string, public readonly sourcePath: string) {
        super(`Truncation UUID ${cutAfterUuid} not found in ${sourcePath}`);
        this.name = 'ForkTruncateUuidNotFoundError';
    }
}

export class ForkSourceMissingError extends Error {
    constructor(public readonly sourcePath: string) {
        super(`Source Claude session JSONL not found: ${sourcePath}`);
        this.name = 'ForkSourceMissingError';
    }
}

function jsonlPath(projectDir: string, sessionId: string): string {
    return join(projectDir, `${sessionId}.jsonl`);
}

/**
 * True for non-sidechain user-typed prompts — string content, top-level
 * conversation. Tool_result follow-ups (also `type: 'user'` but with array
 * content) and sidechain entries don't count.
 */
function isUserPrompt(parsed: any): boolean {
    if (!parsed || parsed.type !== 'user') return false;
    if (parsed.isSidechain) return false;
    const content = parsed.message?.content;
    return typeof content === 'string';
}

function hasPromptAttachments(parsed: any): boolean {
    const content = parsed.message?.content;
    return (typeof content === 'string' && content.includes('<attached_files>'))
        || (Array.isArray(content) && content.some((block: any) => block?.type !== 'text'
            || (typeof block.text === 'string' && block.text.includes('<attached_files>'))));
}

/** Text prompts may use SDK content blocks; tool results and metadata are not rewind points. */
function userPromptText(parsed: any): string | null {
    if (parsed?.type !== 'user' || parsed.isSidechain || parsed.isMeta || parsed.isSynthetic) return null;
    const content = parsed.message?.content;
    if (typeof content === 'string') return content.trim() ? content : null;
    if (!Array.isArray(content) || content.some((block) => block?.type === 'tool_result')) return null;
    const text = content
        .filter((block) => block?.type === 'text' && typeof block.text === 'string')
        .map((block) => block.text)
        .join('\n');
    return text.trim() ? text : null;
}

/**
 * Delete a fork that was created for a session that never started (B-290:
 * import forks the transcript before spawning; a failed spawn would otherwise
 * leave an orphan copy that the import picker lists as a second original,
 * once per retry). Best effort: a missing file is the desired end state.
 */
export async function discardForkedSession(projectDir: string, claudeSessionId: string): Promise<void> {
    try {
        await unlink(jsonlPath(projectDir, claudeSessionId));
        logger.debug(`[CLAUDE FORK] Discarded unused fork ${claudeSessionId}`);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
            logger.debug(`[CLAUDE FORK] Failed to discard fork ${claudeSessionId}:`, error);
        }
    }
}

/**
 * Copy the source JSONL to a new file under the same project dir.
 * Returns the new Claude session UUID.
 */
export async function forkSession(projectDir: string, sourceClaudeSessionId: string): Promise<string> {
    const src = jsonlPath(projectDir, sourceClaudeSessionId);
    // B-860: Claude may be appending to the source right now — copy only the
    // lines it has finished writing, never a torn last line.
    const bytes = await readSource(src);
    const newId = await writeFork(projectDir, bytes);
    logger.debug(`[CLAUDE FORK] Forked ${sourceClaudeSessionId} -> ${newId}`);
    return newId;
}

// A network mount can time out on open/read/write. Only retry private,
// unpublished work. In particular, never repeat a rename with an unknown result.
async function beforePublish<T>(work: () => Promise<T>): Promise<T> {
    try { return await work(); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ETIMEDOUT') throw error;
        return work();
    }
}

// Take one byte snapshot. Do not chase a live writer, or build a transcript-
// sized UTF-16 string, an array of lines and a second joined string to write it.
async function readSource(src: string): Promise<Buffer> {
    const file = await beforePublish(() => open(src, 'r')).catch(error => {
        if (error.code === 'ENOENT') throw new ForkSourceMissingError(src);
        throw error;
    });
    try {
        const { size } = await beforePublish(() => file.stat());
        const bytes = Buffer.allocUnsafe(size);
        for (let at = 0; at < size;) {
            const { bytesRead } = await beforePublish(() => file.read(bytes, at, Math.min(size - at, 1024 * 1024), at));
            if (!bytesRead) throw new Error('Claude history shrank during copy');
            at += bytesRead;
        }
        return completeBytes(bytes);
    } finally {
        await file.close();
    }
}

export function completeBytes(bytes: Buffer): Buffer {
    const tail = bytes.lastIndexOf(10) + 1;
    if (tail === bytes.length) return bytes;
    try { JSON.parse(bytes.toString('utf8', tail)); return bytes; }
    catch { return bytes.subarray(0, tail); }
}

async function writeFork(projectDir: string, bytes: Buffer): Promise<string> {
    const newId = randomUUID();
    const destination = jsonlPath(projectDir, newId);
    const temporary = destination + '.tmp-' + process.pid;
    const file = await open(temporary, 'wx');
    try {
        try {
            // Retrying a positional write overwrites the same bytes even when
            // the filesystem completed a timed-out request in the background.
            for (let at = 0; at < bytes.length;) {
                const { bytesWritten } = await beforePublish(() => file.write(bytes, at, Math.min(bytes.length - at, 1024 * 1024), at));
                if (!bytesWritten) throw new Error('Could not write Claude history');
                at += bytesWritten;
            }
            if (bytes.length && bytes[bytes.length - 1] !== 10) await file.write('\n', bytes.length);
        } finally {
            await file.close();
        }
        await rename(temporary, destination);
    } catch (error) {
        await unlink(temporary).catch(() => undefined);
        throw error;
    }
    return newId;
}

function* records(bytes: Buffer, reverse = false) {
    let at = reverse ? bytes.length : 0;
    while (reverse ? at > 0 : at < bytes.length) {
        const end = reverse ? at - Number(bytes[at - 1] === 10) : bytes.indexOf(10, at);
        const start = reverse ? (end ? bytes.lastIndexOf(10, end - 1) + 1 : 0) : at;
        at = reverse ? start : end < 0 ? bytes.length : end + 1;
        if (end === start) continue;
        let entry: any;
        try { entry = JSON.parse(bytes.toString('utf8', start, end < 0 ? bytes.length : end)); }
        catch { continue; }
        yield { start, entry };
    }
}

const INTERRUPTED_PROMPT = /^\[Request interrupted by user(?: for tool use)?\]$/i;
const LOCAL_COMMAND_OUTPUT = /^<local-command-(?:stdout|stderr)>/;
// Assistant stops that do not end the turn: Claude continues with the tool result / server tool.
const CONTINUING_STOPS = new Set(['tool_use', 'pause_turn']);

/** True when `entry` closes a turn: the agent's final answer, an interrupt, a local command's output, a compaction. */
function endsTurn(entry: any): boolean {
    if (!entry || entry.isSidechain) return false;
    if (entry.type === 'assistant') {
        const stop = entry.message?.stop_reason;
        return typeof stop === 'string' && !CONTINUING_STOPS.has(stop);
    }
    if (entry.type === 'system' && entry.subtype === 'compact_boundary') return true;
    if (entry.type === 'user' && entry.isCompactSummary) return true;
    const text = userPromptText(entry)?.trim();
    return text !== undefined && (INTERRUPTED_PROMPT.test(text) || LOCAL_COMMAND_OUTPUT.test(text));
}

/**
 * B-860: the turn still being written at the end of a transcript — every
 * prompt after the last entry that closed a turn (a steered or mid-turn
 * delivered prompt belongs to the same turn). `null` when the transcript ends
 * on a closed turn. Only meaningful while the session is known to be running:
 * an idle transcript can end without a closing entry (a turn that died).
 */
export function findUnfinishedTurn(bytes: Buffer): { start: number; prompts: string[] } | null {
    let start = -1;
    const prompts: string[] = [];
    for (const { start: offset, entry } of records(bytes, true)) {
        if (endsTurn(entry)) break;
        const text = userPromptText(entry);
        if (text === null || typeof entry.uuid !== 'string') continue;
        start = offset;
        prompts.push(text);
    }
    return start < 0 ? null : { start, prompts: prompts.reverse() };
}

function conversationOf(bytes: Buffer): { conversation: boolean; prompt: boolean } {
    let conversation = false;
    for (const { entry } of records(bytes)) {
        if (entry?.isSidechain || entry?.isMeta || entry?.isSynthetic || (entry?.type !== 'user' && entry?.type !== 'assistant')) continue;
        conversation = true;
        const content = entry.message?.content;
        if (entry.type === 'user' && (typeof content === 'string'
            || (Array.isArray(content) && content.length > 0 && !content.some((block: any) => block?.type === 'tool_result')))) {
            return { conversation, prompt: true };
        }
    }
    return { conversation, prompt: false };
}

export type CompletedTurnsFork =
    | { newClaudeSessionId: string; excludedPrompts: string[] }
    | { startFresh: true; excludedPrompts: string[] };

/**
 * B-860: fork a RUNNING session — every completed turn, none of the one in
 * progress (its prompts come back as `excludedPrompts` so the caller can
 * offer them again). `startFresh` = the running turn is the first one, so
 * there is nothing completed to keep. The source is only read.
 */
export async function forkCompletedTurns(projectDir: string, sourceClaudeSessionId: string): Promise<CompletedTurnsFork> {
    const src = jsonlPath(projectDir, sourceClaudeSessionId);
    const bytes = await readSource(src);
    const unfinished = findUnfinishedTurn(bytes);
    const kept = unfinished ? bytes.subarray(0, unfinished.start) : bytes;
    const excludedPrompts = unfinished?.prompts ?? [];
    const history = conversationOf(kept);
    if (!history.conversation) return { startFresh: true, excludedPrompts };
    if (!history.prompt) throw new Error('Cannot safely fork: earlier history has no user prompt');
    const newClaudeSessionId = await writeFork(projectDir, kept);
    logger.debug(`[CLAUDE FORK] Forked completed turns of ${sourceClaudeSessionId} -> ${newClaudeSessionId} (${excludedPrompts.length} prompt(s) left out)`);
    return { newClaudeSessionId, excludedPrompts };
}

/**
 * Stream-copy the source JSONL into a new file, keeping the line whose
 * `.uuid` matches `cutAfterUuid` AND every line that follows it up to —
 * but not including — the next user prompt (a non-sidechain user message
 * whose content is a plain string). Atomic rename at the end so partial
 * writes are never visible.
 *
 * Semantics: the chosen turn stays in the forked session — the user
 * message, the agent's response to it, plus any tool_use / tool_result
 * cycles that belong to that turn — and the next prompt the user typed
 * (and everything after) is dropped. The user opens the fork on a
 * complete turn and continues the conversation from there.
 *
 * Throws `ForkTruncateUuidNotFoundError` if the marker is not found in
 * the source — we refuse to silently produce a full copy when truncation
 * was requested.
 */
export async function forkAndTruncateSession(
    projectDir: string,
    sourceClaudeSessionId: string,
    cutAfterUuid: string,
): Promise<string> {
    const newId = randomUUID();
    const src = jsonlPath(projectDir, sourceClaudeSessionId);
    const finalDst = jsonlPath(projectDir, newId);
    const tempDst = `${finalDst}.tmp-${process.pid}-${Date.now()}`;

    const readStream = createReadStream(src, { encoding: 'utf-8' });
    const writeStream = createWriteStream(tempDst, { encoding: 'utf-8' });
    const rl = createInterface({ input: readStream, crlfDelay: Infinity });

    let foundMarker = false;
    let iterationError: unknown = null;
    try {
        for await (const line of rl) {
            if (line.length === 0) {
                continue;
            }

            let parsed: any = null;
            try {
                parsed = JSON.parse(line);
            } catch {
                // Malformed line in the source. Carry it through verbatim;
                // claude --resume will skip it the same way it did originally.
                logger.debug(`[CLAUDE FORK] Skipped malformed JSON line during truncation copy`);
            }

            // Once we're past the marker, the next non-sidechain user-typed
            // prompt (string content) is the cut point — that line and
            // everything after it stay out of the fork.
            if (foundMarker && parsed && isUserPrompt(parsed)) {
                break;
            }

            await new Promise<void>((resolve, reject) => {
                writeStream.write(`${line}\n`, (err) => (err ? reject(err) : resolve()));
            });

            if (!foundMarker && parsed && typeof parsed.uuid === 'string' && parsed.uuid === cutAfterUuid) {
                foundMarker = true;
            }
        }
    } catch (e) {
        iterationError = e;
    } finally {
        rl.close();
        readStream.destroy();
        await new Promise<void>((resolve, reject) => writeStream.end((err?: Error | null) => (err ? reject(err) : resolve())));
    }

    if (iterationError) {
        await unlink(tempDst).catch(() => undefined);
        if ((iterationError as NodeJS.ErrnoException).code === 'ENOENT') {
            throw new ForkSourceMissingError(src);
        }
        throw iterationError;
    }

    if (!foundMarker) {
        await unlink(tempDst).catch(() => undefined);
        throw new ForkTruncateUuidNotFoundError(cutAfterUuid, src);
    }

    await rename(tempDst, finalDst);
    logger.debug(`[CLAUDE FORK] Forked ${sourceClaudeSessionId} -> ${newId}, cut after ${cutAfterUuid}`);
    return newId;
}

/**
 * List user-text messages from a Claude JSONL — used by the app's
 * DuplicateSheet picker to populate a list of valid rewind points
 * directly from disk. The on-disk file is the source of truth: it
 * contains every message in the conversation including ones that
 * went through the legacy `sentFrom: 'web'` path on the server,
 * which never carry a claudeUuid in their session-protocol envelope.
 */
export async function listClaudeRewindPoints(
    projectDir: string,
    claudeSessionId: string,
): Promise<ClaudeRewindPoint[]> {
    const path = jsonlPath(projectDir, claudeSessionId);
    const points: ClaudeRewindPoint[] = [];
    for (const { entry: parsed } of records(await readSource(path))) {
        const content = userPromptText(parsed);
        if (content === null) continue;
        if (typeof parsed.uuid !== 'string' || parsed.uuid.length === 0) continue;
        const timestampRaw = parsed.timestamp;
        const timestamp = typeof timestampRaw === 'string'
            ? Date.parse(timestampRaw)
            : (typeof timestampRaw === 'number' ? timestampRaw : Date.now());
        points.push({
            uuid: parsed.uuid,
            text: content,
            ...(hasPromptAttachments(parsed) ? { hasAttachments: true } : {}),
            timestamp: Number.isFinite(timestamp) ? timestamp : Date.now(),
        });
    }

    return points;
}

/** Fork only history preceding an exact top-level user UUID. Never edit the source. */
export async function forkBeforeUserMessage(
    projectDir: string, sourceClaudeSessionId: string, cutBeforeUuid: string,
): Promise<string | null> {
    const src = jsonlPath(projectDir, sourceClaudeSessionId);
    // B-860: the source may be mid-turn; a torn last line is not history yet.
    const bytes = await readSource(src);
    let cut = -1;
    for (const { start, entry } of records(bytes)) {
        if (userPromptText(entry) !== null && entry.uuid === cutBeforeUuid) {
            if (hasPromptAttachments(entry)) throw new Error('Cannot edit and rerun a message with attachments');
            cut = start;
            break;
        }
    }
    if (cut < 0) throw new ForkTruncateUuidNotFoundError(cutBeforeUuid, src);
    const kept = bytes.subarray(0, cut);
    const history = conversationOf(kept);
    if (!history.conversation) return null;
    if (!history.prompt) throw new Error('Cannot safely rewind: earlier history has no user prompt');
    return writeFork(projectDir, kept);
}
