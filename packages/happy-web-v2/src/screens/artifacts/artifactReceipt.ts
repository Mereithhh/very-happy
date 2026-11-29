/**
 * B-994 (spec §4 聊天卡片): which tool calls get an artifact card, and the
 * receipt they carry.
 *
 * Two sources:
 *  - `artifact_publish` from our MCP server, in any runner's name shape
 *    (Claude `mcp__happy__…`, terminal `mcp__very-happy__…`, Gemini
 *    `happy__…`, Codex `McpTool`, pi `piTool`, bare). The receipt is the
 *    tool result's `structuredContent` when the transcript kept it, else the
 *    model text `Published "<title>" v<n> (<kind>, <size>). Artifact id <id>.`,
 *    else the CLI receipt line.
 *  - a shell call whose output ends with `artifact: <id> v<n>`
 *    (`very-happy artifact publish`, needed for pi / dsh / terminal agents).
 */
import { AgentArtifactPublishReceiptSchema, parseAgentArtifactCliReceipt, type AgentArtifactPublishReceipt } from '@slopus/happy-wire';
import type { ToolCall } from '@/sync/typesMessage';

export type ArtifactCardReceipt = {
    artifactId: string;
    version: number;
    /** Present when the receipt carried them; the card falls back to the store. */
    title?: string;
    kind?: string;
    sizeBytes?: number;
    source: 'mcp' | 'cli';
};

const OWN_SERVERS: ReadonlySet<string> = new Set(['happy', 'very-happy']);
const TOOL = 'artifact_publish';

function objectOr(value: unknown): Record<string, unknown> | null {
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/** Is this an `artifact_publish` call of our MCP server? */
export function isArtifactPublishTool(tool: Pick<ToolCall, 'name' | 'input'>): boolean {
    const input = objectOr(tool.input) ?? {};
    const own = (server: unknown) => typeof server === 'string' && OWN_SERVERS.has(server);
    if (input.piTool === TOOL) return true;
    if (tool.name === 'McpTool') return input.tool === TOOL && own(input.server);
    if (typeof tool.name !== 'string') return false;
    if (tool.name === TOOL) return true;
    const bare = tool.name.startsWith('mcp__') ? tool.name.slice('mcp__'.length) : tool.name;
    const cut = bare.lastIndexOf('__');
    return cut > 0 && bare.slice(cut + 2) === TOOL && own(bare.slice(0, cut));
}

/** A shell-like call (Claude Bash, Codex exec, pi/dsh bash): its input carries a command. */
export function isShellTool(tool: Pick<ToolCall, 'name' | 'input'>): boolean {
    const input = objectOr(tool.input);
    if (!input) return false;
    if (/^(bash|shell|exec_command|codexbash|run_shell_command|execute)$/i.test(tool.name)) return true;
    const raw = objectOr(input.rawInput);
    return typeof input.command === 'string' || Array.isArray(input.command) || typeof raw?.command === 'string';
}

/** Result → text: string, MCP content blocks, `{ content }`, or pi/ACP `{ output | stdout }`. */
export function artifactResultText(result: unknown): string | null {
    if (result === undefined || result === null) return null;
    if (typeof result === 'string') return result;
    if (Array.isArray(result)) {
        const parts = result.map((b) => (typeof b === 'string' ? b : typeof objectOr(b)?.text === 'string' ? objectOr(b)!.text as string : null)).filter((p): p is string => p !== null);
        return parts.length ? parts.join('\n') : null;
    }
    const obj = objectOr(result);
    if (!obj) return null;
    if (Array.isArray(obj.content)) return artifactResultText(obj.content);
    for (const key of ['output', 'stdout', 'text', 'formatted_output', 'aggregated_output']) {
        if (typeof obj[key] === 'string') return obj[key] as string;
    }
    return null;
}

function fromStructured(value: unknown): ArtifactCardReceipt | null {
    const parsed = AgentArtifactPublishReceiptSchema.safeParse(value);
    if (!parsed.success) return null;
    const r: AgentArtifactPublishReceipt = parsed.data;
    return { artifactId: r.artifactId, version: r.version, title: r.title, kind: r.kind, sizeBytes: r.sizeBytes, source: 'mcp' };
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const MODEL_TEXT = new RegExp(`Published "([\\s\\S]*?)" v([1-9][0-9]*) \\(([a-z]+),[^)]*\\)\\. Artifact id (${UUID})`);

/** The publish receipt from an `artifact_publish` result; null when it failed or is unreadable. */
export function parseArtifactPublishResult(result: unknown): ArtifactCardReceipt | null {
    const obj = objectOr(result);
    if (obj?.isError === true) return null;
    const structured = fromStructured(obj?.structuredContent) ?? fromStructured(obj);
    if (structured) return structured;
    const text = artifactResultText(result);
    if (!text) return null;
    const trimmed = text.trim();
    if (trimmed.startsWith('{')) {
        try {
            const fromJson = fromStructured(JSON.parse(trimmed));
            if (fromJson) return fromJson;
        } catch { /* not JSON */ }
    }
    const m = MODEL_TEXT.exec(text);
    if (m) return { artifactId: m[4], version: Number(m[2]), title: m[1], kind: m[3], source: 'mcp' };
    const line = parseAgentArtifactCliReceipt(text);
    return line ? { ...line, source: 'mcp' } : null;
}

/** The card for one tool call, or null. Only completed calls get one. */
export function artifactCardReceipt(tool: Pick<ToolCall, 'name' | 'input' | 'state' | 'result'>): ArtifactCardReceipt | null {
    if (tool.state !== 'completed') return null;
    if (isArtifactPublishTool(tool)) return parseArtifactPublishResult(tool.result);
    if (!isShellTool(tool)) return null;
    const text = artifactResultText(tool.result);
    const line = text ? parseAgentArtifactCliReceipt(text) : null;
    return line ? { ...line, source: 'cli' } : null;
}
