/**
 * B-994c `artifact_publish / artifact_get / artifact_list` MCP tools (schemas
 * from the wire `AGENT_ARTIFACT_TOOL_SCHEMAS`). One registration function for
 * every surface:
 *  - happy MCP over http (Claude, and the process behind every bridge):
 *    executes in the session process with its session id and cwd;
 *  - Codex / ACP stdio bridge: forwards by name, result passed through
 *    (keeps `structuredContent`, the Web card's receipt);
 *  - `very-happy mcp` in a session shell (HAPPY_SESSION_ID): executes in-process.
 * No delete and no share-link tool (spec 非目标).
 */
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
    AGENT_ARTIFACT_LIMITS, AGENT_ARTIFACT_TOOL_NAMES, AGENT_ARTIFACT_TOOL_SCHEMAS,
    type AgentArtifactGetReceipt, type AgentArtifactKind, type AgentArtifactListReceipt, type AgentArtifactPublishReceipt, type AgentArtifactToolName,
} from '@slopus/happy-wire';
import type { AssistantToolRegistrar } from '@/assistant/assistantTools';
import {
    createArtifactContext, describeArtifactFailure, formatSize, isScopedTeamWorker, KIND_LABEL, listArtifacts, publishArtifact, readArtifact,
    type ArtifactContext,
} from './core';

export { AGENT_ARTIFACT_TOOL_NAMES };

export type ArtifactToolExecutor = (name: AgentArtifactToolName, args: Record<string, unknown>) => Promise<CallToolResult>;

const text = (value: string, isError = false): CallToolResult => ({ content: [{ type: 'text', text: value }], isError });

/** Cut a UTF-8 string to at most `max` bytes without splitting a character. */
export function truncateUtf8(value: string, max: number): { content: string; truncated: boolean } {
    const bytes = Buffer.from(value, 'utf8');
    if (bytes.length <= max) return { content: value, truncated: false };
    let end = max;
    while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--;
    return { content: bytes.subarray(0, end).toString('utf8'), truncated: true };
}

/** Lead (B-994c): agents must know up front that only this machine's artifacts take new versions. */
export const ARTIFACT_MACHINE_NOTE = 'artifact_id adds a version to any artifact only on a machine that holds the account key (legacy login or agent.key); elsewhere only to artifacts published from this machine, and for any other a new artifact is created and the receipt says so.';

export function publishText(receipt: AgentArtifactPublishReceipt & { replacedArtifactId?: string; updatesAnyArtifact?: boolean }): string {
    const lines = [`Published "${receipt.title}" v${receipt.version} (${KIND_LABEL[receipt.kind] ?? receipt.kind}, ${formatSize(receipt.sizeBytes)}). Artifact id ${receipt.artifactId}. Only the user can share it. ${receipt.updatesAnyArtifact ? `Later versions: artifact_id ${receipt.artifactId} (this machine can update any of the account's artifacts).` : `Later versions: artifact_id ${receipt.artifactId}; this machine can only update artifacts published from it.`}`];
    if (receipt.replacedArtifactId) lines.push(`Artifact ${receipt.replacedArtifactId} was created on another device and cannot be updated from this machine, so this is a NEW artifact; publish later versions with artifact_id ${receipt.artifactId}.`);
    if (receipt.prunedVersions.length) lines.push(`Old versions removed (only the latest ${AGENT_ARTIFACT_LIMITS.versionsKept} are kept): ${receipt.prunedVersions.join(', ')}.`);
    return lines.join('\n');
}

/** Executes in-process against the account (`context` resolves the session per call). */
export function createArtifactToolExecutor(context: () => Promise<ArtifactContext>, scoped: () => Promise<boolean> = () => isScopedTeamWorker()): ArtifactToolExecutor {
    return async (name, args) => {
        try {
            const ctx = await context();
            if (name === 'artifact_publish') {
                const result = await publishArtifact({
                    path: String(args.path ?? ''),
                    ...(typeof args.title === 'string' ? { title: args.title } : {}),
                    ...(typeof args.artifact_id === 'string' ? { artifactId: args.artifact_id } : {}),
                    ...(typeof args.kind === 'string' ? { kind: args.kind as AgentArtifactKind } : {}),
                }, ctx);
                const { replacedArtifactId: _replaced, updatesAnyArtifact: _any, ...receipt } = result;
                return { content: [{ type: 'text', text: publishText(result) }], structuredContent: receipt satisfies AgentArtifactPublishReceipt, isError: false };
            }
            if (name === 'artifact_get') {
                const result = await readArtifact({ artifactId: String(args.artifact_id ?? ''), ...(typeof args.version === 'number' ? { version: args.version } : {}) }, ctx);
                const cut = truncateUtf8(result.content, AGENT_ARTIFACT_LIMITS.toolContentBytes);
                const receipt: AgentArtifactGetReceipt = {
                    artifactId: result.artifactId, version: result.version, latestVersion: result.latestVersion, title: result.title,
                    kind: result.kind, sizeBytes: result.sizeBytes, encoding: result.encoding, content: cut.content, truncated: cut.truncated,
                };
                const head = `"${result.title}" v${result.version} of ${result.latestVersion} (${KIND_LABEL[result.kind] ?? result.kind}, ${formatSize(result.sizeBytes)})`;
                const note = cut.truncated ? `\n[truncated at 64 KB; full body: very-happy artifact get ${result.artifactId} --version ${result.version} --out <file>]` : '';
                const body = result.encoding === 'base64' ? `[${result.mime ?? 'image'} bytes, base64]\n${cut.content}` : cut.content;
                return { content: [{ type: 'text', text: `${head}\n\n${body}${note}` }], structuredContent: receipt, isError: false };
            }
            // artifact_list: team workers only see their own session's.
            const sessionOnly = (await scoped()) ? true : args.session_only !== false;
            const items = await listArtifacts({ sessionOnly }, ctx);
            const receipt: AgentArtifactListReceipt = { items: items.map(({ artifactId, title, kind, latestVersion, sessionId, updatedAt }) => ({ artifactId, title, kind, latestVersion, sessionId, updatedAt })) };
            const lines = items.map((item) => `${item.artifactId}  v${item.latestVersion}  ${KIND_LABEL[item.kind] ?? item.kind}  ${item.title}`);
            return { content: [{ type: 'text', text: lines.length ? lines.join('\n') : (sessionOnly ? 'No artifacts published from this session.' : 'No artifacts.') }], structuredContent: receipt, isError: false };
        } catch (error) {
            return text(describeArtifactFailure(error).message, true);
        }
    };
}

/** Context for a session process / session shell: this machine's login + the session's id and working directory. */
export function sessionArtifactContext(session: { sessionId: () => string | null; cwd: () => string; agent?: () => string | undefined }): () => Promise<ArtifactContext> {
    return () => createArtifactContext({ sessionId: session.sessionId(), cwd: session.cwd(), agent: session.agent?.() });
}

export function registerArtifactTools(server: AssistantToolRegistrar, execute: ArtifactToolExecutor): void {
    for (const name of AGENT_ARTIFACT_TOOL_NAMES) {
        const spec = AGENT_ARTIFACT_TOOL_SCHEMAS[name];
        server.registerTool(name, {
            description: name === 'artifact_publish' ? `${spec.description} ${ARTIFACT_MACHINE_NOTE}` : spec.description, title: spec.title, inputSchema: spec.inputSchema,
            annotations: { readOnlyHint: spec.readOnly, idempotentHint: spec.readOnly, openWorldHint: false, destructiveHint: false },
        }, async (args: any) => {
            try { return await execute(name, args ?? {}); }
            catch (error) { return text(describeArtifactFailure(error).message, true); }
        });
    }
}
