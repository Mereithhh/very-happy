/**
 * B-994c Artifacts v2: one implementation behind the MCP tools
 * (`artifact_publish / get / list`) and `very-happy artifact …` (spec §3).
 *
 * publish: read the file (credential-path denylist, regular file, ≤ 6 MB) →
 * infer the kind → first publish generates a DEK, caches it locally and
 * `POST /v2/artifacts`; a later publish reads the artifact, resolves its DEK
 * (keys.ts) and `POST /v2/artifacts/:id/versions`, retrying once on 409
 * with the server's current version. When this machine cannot open the DEK
 * (dataKey login, artifact made elsewhere) a NEW artifact is published and
 * the receipt says so (`replacedArtifactId`).
 */
import { randomUUID } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import {
    AGENT_ARTIFACT_ERRORS, AGENT_ARTIFACT_LIMITS, AGENT_ARTIFACT_QUOTA, agentArtifactWebPath, inferAgentArtifactKind,
    type AgentArtifactBody, type AgentArtifactHeader, type AgentArtifactImageMime, type AgentArtifactKind,
    type AgentArtifactPublishReceipt, type AgentArtifactSummary, type AgentArtifactVersionMeta,
} from '@slopus/happy-wire';
import { decodeBase64, encodeBase64 } from '@/api/encryption';
import { checkPreviewPath } from '@/claude/utils/previewPath';
import { configuration } from '@/configuration';
import { readCredentialsForConfiguredRelay, readSettings, type Credentials } from '@/persistence';
import { readTeamScope, teamScopePath } from '@/teams/context';
import { ArtifactRequestError, ArtifactsUnsupportedError, createArtifactsClient, type ArtifactsClient } from './client';
import { decryptArtifactBody, decryptArtifactHeader, encryptArtifactJson, generateArtifactDek, wrapArtifactDek } from './crypto';
import { artifactKeyCachePath, artifactKeyMaterial, forgetCachedArtifactDek, readCachedArtifactDek, writeCachedArtifactDek, type ArtifactKeyMaterial } from './keys';
import { unwrapArtifactDek } from './crypto';

/** Exit codes of `very-happy artifact` (spec CLI 命令): 1 input, 2 server, 3 version conflict after retry. */
export type ArtifactFailureKind = 'input' | 'server' | 'conflict';

export class ArtifactError extends Error {
    constructor(public kind: ArtifactFailureKind, message: string, public code: string | null = null) { super(message); }
}

export const ARTIFACT_EXIT_CODES: Record<ArtifactFailureKind, number> = { input: 1, server: 2, conflict: 3 };

const MB = 1024 * 1024;

/** Server / transport failure → one actionable sentence (shared by tools and CLI). */
export function describeArtifactFailure(error: unknown): ArtifactError {
    if (error instanceof ArtifactError) return error;
    if (error instanceof ArtifactsUnsupportedError) {
        return new ArtifactError('server', 'This Very Happy server does not support artifacts yet (no /v2/artifacts). Nothing was published; ask the user to update the server, or use open_preview for a local file.', 'unsupported');
    }
    if (error instanceof ArtifactRequestError) {
        const code = error.code;
        const quota = AGENT_ARTIFACT_QUOTA;
        const text: Record<string, string> = {
            [AGENT_ARTIFACT_ERRORS.bytesQuota]: `Artifact storage is full (${quota.bytes.fallback / MB} MB including old versions). Ask the user to delete old artifacts in the Web (/artifacts).`,
            [AGENT_ARTIFACT_ERRORS.countQuota]: `The account has reached its artifact limit (${quota.count.fallback}). Ask the user to delete old artifacts in the Web (/artifacts), or publish a new version of an existing one with artifact_id.`,
            [AGENT_ARTIFACT_ERRORS.rateQuota]: 'Too many artifact writes in the last minute. Wait a minute, then publish again.',
            [AGENT_ARTIFACT_ERRORS.tooLarge]: 'The encrypted artifact is over 8 MB. Make the file smaller (≤ 6 MB source).',
            [AGENT_ARTIFACT_ERRORS.notFound]: 'No such artifact in this account. Check the id with artifact_list, or publish without artifact_id to create one.',
            [AGENT_ARTIFACT_ERRORS.versionNotFound]: 'That version does not exist or was pruned (only the latest 20 are kept).',
            [AGENT_ARTIFACT_ERRORS.idConflict]: 'That artifact id belongs to another account. Publish without artifact_id.',
            [AGENT_ARTIFACT_ERRORS.invalid]: 'The server rejected the artifact as invalid (kind / content mismatch or bad request).',
            owner_login_required: 'Only the user can do this in the Web.',
            network_error: `Could not reach the Very Happy server (${configuration.serverUrl}).`,
        };
        if (code && text[code]) return new ArtifactError(code === AGENT_ARTIFACT_ERRORS.invalid ? 'input' : 'server', text[code], code);
        if (error.status === 401 || error.status === 403) return new ArtifactError('server', 'Not signed in to Very Happy on this machine (run `very-happy auth login`).', code ?? `http_${error.status}`);
        return new ArtifactError('server', `Artifact request failed${code ? `: ${code}` : ` (HTTP ${error.status})`}.`, code ?? `http_${error.status}`);
    }
    return new ArtifactError('server', error instanceof Error && error.message ? error.message : 'Artifact request failed');
}

/** Team workers may publish and read; list is forced to their session; delete is refused (spec §3 团队 scope). */
export async function isScopedTeamWorker(env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
    if (env.VH_TEAM_SCOPE_FILE !== undefined) return true;
    const sessionId = env.HAPPY_SESSION_ID;
    return Boolean(sessionId && await readTeamScope(teamScopePath(sessionId)));
}

export type ArtifactContext = {
    client: ArtifactsClient;
    keys: ArtifactKeyMaterial;
    /** Session the artifact is published from (card + session tab); null outside a session. */
    sessionId: string | null;
    /** Base for relative paths (the session's working directory). */
    cwd: string;
    agent?: string;
    machineId?: string;
    keyCachePath?: string;
    home?: string;
};

/** Context from this machine's login (CLI and `very-happy mcp`; the session process passes its own sessionId / cwd). */
export async function createArtifactContext(opts: { sessionId: string | null; cwd: string; agent?: string }): Promise<ArtifactContext> {
    let credentials: Credentials | null;
    try {
        credentials = await readCredentialsForConfiguredRelay();
    } catch (error) {
        throw new ArtifactError('server', error instanceof Error ? error.message : 'Credentials do not match this server');
    }
    if (!credentials) throw new ArtifactError('server', 'Not signed in to Very Happy on this machine (run `very-happy auth login`).', 'not_signed_in');
    const settings = await readSettings().catch(() => null);
    return {
        client: createArtifactsClient({ token: credentials.token }),
        keys: artifactKeyMaterial(credentials),
        sessionId: opts.sessionId,
        cwd: opts.cwd,
        agent: opts.agent,
        machineId: settings?.machineId,
    };
}

type LoadedFile = { resolved: string; kind: AgentArtifactKind; mime?: AgentArtifactImageMime; sizeBytes: number; body: AgentArtifactBody };

/** Path checks (same denylist as open_preview, applied to the path AND its symlink target), kind, size, content. */
export async function loadArtifactFile(path: string, opts: { cwd: string; kind?: AgentArtifactKind; home?: string }): Promise<LoadedFile> {
    const verdict = checkPreviewPath(path, { cwd: opts.cwd, home: opts.home });
    if (verdict.deniedReason) throw new ArtifactError('input', verdict.deniedReason.replace('refusing to preview', 'refusing to publish'), 'path_denied');
    let real: string;
    try {
        real = await realpath(verdict.resolved);
    } catch {
        throw new ArtifactError('input', `${verdict.resolved} does not exist. Write the file first; do not tell the user it was published.`, 'not_found');
    }
    const target = checkPreviewPath(real, { cwd: opts.cwd, home: opts.home });
    if (target.deniedReason) throw new ArtifactError('input', target.deniedReason.replace('refusing to preview', 'refusing to publish'), 'path_denied');
    const info = await stat(real);
    if (!info.isFile()) throw new ArtifactError('input', `${verdict.resolved} is not a regular file. Publish one self-contained file.`, 'not_a_file');
    if (info.size > AGENT_ARTIFACT_LIMITS.sourceBytes) {
        throw new ArtifactError('input', `${basename(verdict.resolved)} is ${(info.size / MB).toFixed(1)} MB; artifacts are at most 6 MB. Shrink it, or offer it with open_preview download instead.`, 'too_large');
    }
    const inferred = inferAgentArtifactKind(verdict.resolved);
    let kind: AgentArtifactKind;
    let mime: AgentArtifactImageMime | undefined;
    if (opts.kind && opts.kind !== 'image') {
        kind = opts.kind;
    } else if (opts.kind === 'image') {
        if (inferred?.kind !== 'image' || !inferred.mime) throw new ArtifactError('input', 'kind image needs a .png, .jpg, .gif or .webp file.', 'unsupported_kind');
        kind = 'image'; mime = inferred.mime;
    } else if (inferred) {
        kind = inferred.kind; mime = inferred.mime;
    } else {
        throw new ArtifactError('input', `Cannot publish "${basename(verdict.resolved)}": artifacts are HTML, Markdown, SVG or PNG/JPEG/GIF/WebP images. For other files use open_preview with download, or attach the file.`, 'unsupported_kind');
    }
    const bytes = await readFile(real);
    const body: AgentArtifactBody = kind === 'image'
        ? { v: 1, kind: 'image', encoding: 'base64', mime: mime!, content: bytes.toString('base64') }
        : { v: 1, kind, encoding: 'utf8', content: bytes.toString('utf8') } as AgentArtifactBody;
    return { resolved: verdict.resolved, kind, mime, sizeBytes: bytes.length, body };
}

function titleFrom(input: string | undefined, resolved: string): string {
    const title = (input ?? '').trim() || basename(resolved);
    return title.slice(0, AGENT_ARTIFACT_LIMITS.titleChars);
}

function checkBundleSize(bundle: Uint8Array): void {
    if (bundle.length > AGENT_ARTIFACT_LIMITS.bodyCipherBytes) throw new ArtifactError('input', 'The encrypted artifact would be over 8 MB. Make the file smaller.', AGENT_ARTIFACT_ERRORS.tooLarge);
}

/** The DEK of an existing artifact, verified against its header; null = this machine cannot open it. */
function openExisting(summary: AgentArtifactSummary, ctx: ArtifactContext): { dek: Uint8Array; header: AgentArtifactHeader } | null {
    const headerBundle = decodeBase64(summary.header);
    const cachePath = ctx.keyCachePath ?? artifactKeyCachePath();
    const cached = readCachedArtifactDek(summary.id, cachePath);
    if (cached) {
        const header = decryptArtifactHeader(cached, headerBundle);
        if (header) return { dek: cached, header };
    }
    if (ctx.keys.contentSecretKey) {
        const dek = unwrapArtifactDek(decodeBase64(summary.dataEncryptionKey), ctx.keys.contentSecretKey);
        const header = dek ? decryptArtifactHeader(dek, headerBundle) : null;
        if (dek && header) {
            writeCachedArtifactDek(summary.id, dek, cachePath);
            return { dek, header };
        }
    }
    return null;
}

export type PublishInput = { path: string; title?: string; artifactId?: string; kind?: AgentArtifactKind };
export type PublishResult = AgentArtifactPublishReceipt & {
    /** Set when artifact_id could not be opened on this machine and a new artifact was published instead. */
    replacedArtifactId?: string;
    /** This machine holds the account content key (legacy login or same-account agent.key): it can version any artifact. */
    updatesAnyArtifact?: boolean;
};

export async function publishArtifact(input: PublishInput, ctx: ArtifactContext): Promise<PublishResult> {
    return { ...(await publishArtifactInner(input, ctx)), updatesAnyArtifact: ctx.keys.contentSecretKey !== null };
}

async function publishArtifactInner(input: PublishInput, ctx: ArtifactContext): Promise<PublishResult> {
    const file = await loadArtifactFile(input.path, { cwd: ctx.cwd, kind: input.kind, home: ctx.home });
    try {
        if (input.artifactId) {
            const summary = await ctx.client.get(input.artifactId);
            const opened = openExisting(summary, ctx);
            if (opened) return await publishVersion(summary, opened, file, input, ctx);
            const created = await createNew(file, input, ctx);
            return { ...created, replacedArtifactId: input.artifactId };
        }
        return await createNew(file, input, ctx);
    } catch (error) {
        throw describeArtifactFailure(error);
    }
}

async function createNew(file: LoadedFile, input: PublishInput, ctx: ArtifactContext): Promise<PublishResult> {
    const id = randomUUID();
    const dek = generateArtifactDek();
    const cachePath = ctx.keyCachePath ?? artifactKeyCachePath();
    // Cached before the request: a timeout-and-retry or the next version still has the key.
    writeCachedArtifactDek(id, dek, cachePath);
    const title = titleFrom(input.title, file.resolved);
    const source = { ...(ctx.agent ? { agent: ctx.agent.slice(0, 40) } : {}), ...(ctx.machineId ? { machineId: ctx.machineId.slice(0, 200) } : {}) };
    const header: AgentArtifactHeader = { v: 1, title, ...(Object.keys(source).length ? { source } : {}) };
    const body = encryptArtifactJson(dek, file.body);
    checkBundleSize(body);
    try {
        const response = await ctx.client.create({
            id,
            ...(ctx.sessionId ? { sessionId: ctx.sessionId } : {}),
            dataEncryptionKey: encodeBase64(wrapArtifactDek(dek, ctx.keys.contentPublicKey)),
            header: encodeBase64(encryptArtifactJson(dek, header)),
            kind: file.kind,
            sizeBytes: file.sizeBytes,
            body: encodeBase64(body),
        });
        return receipt(response.artifact, response.version, title, response.created, response.prunedVersions);
    } catch (error) {
        // Nothing was stored under this id (unless the request outcome is unknown): drop the unused key.
        if (error instanceof ArtifactRequestError && error.status >= 400 && error.status < 500) forgetCachedArtifactDek(id, cachePath);
        if (error instanceof ArtifactsUnsupportedError) forgetCachedArtifactDek(id, cachePath);
        throw error;
    }
}

async function publishVersion(summary: AgentArtifactSummary, opened: { dek: Uint8Array; header: AgentArtifactHeader }, file: LoadedFile, input: PublishInput, ctx: ArtifactContext): Promise<PublishResult> {
    const body = encodeBase64((() => { const b = encryptArtifactJson(opened.dek, file.body); checkBundleSize(b); return b; })());
    let current = summary;
    let header = opened.header;
    for (let attempt = 0; ; attempt++) {
        const rename = input.title !== undefined && input.title.trim() && input.title.trim() !== header.title;
        const title = rename ? titleFrom(input.title, file.resolved) : header.title;
        try {
            const response = await ctx.client.publish(current.id, {
                expectedVersion: current.latestVersion,
                ...(ctx.sessionId ? { sessionId: ctx.sessionId } : {}),
                kind: file.kind,
                sizeBytes: file.sizeBytes,
                body,
                // Rename: merge into the current header, unknown fields kept.
                ...(rename ? { header: encodeBase64(encryptArtifactJson(opened.dek, { ...header, title })), expectedHeaderVersion: current.headerVersion } : {}),
            });
            return receipt(response.artifact, response.version, title, false, response.prunedVersions);
        } catch (error) {
            const conflict = error instanceof ArtifactRequestError && (error.code === AGENT_ARTIFACT_ERRORS.versionMismatch || error.code === AGENT_ARTIFACT_ERRORS.headerVersionMismatch);
            if (!conflict) throw error;
            if (attempt >= 1) throw new ArtifactError('conflict', 'Someone else published this artifact at the same time, twice. Read it again (artifact_get) and publish once more.', error.code);
            // Retry once against the server's current state (fresh header too, in case it was renamed).
            current = await ctx.client.get(current.id);
            header = decryptArtifactHeader(opened.dek, decodeBase64(current.header)) ?? header;
        }
    }
}

function receipt(artifact: AgentArtifactSummary, version: AgentArtifactVersionMeta, title: string, created: boolean, prunedVersions: number[]): PublishResult {
    return {
        artifactId: artifact.id,
        version: version.version,
        title,
        kind: version.kind,
        sizeBytes: version.sizeBytes,
        url: agentArtifactWebPath(artifact.id),
        created,
        prunedVersions,
    };
}

export type ReadResult = {
    artifactId: string; version: number; latestVersion: number; title: string; kind: string; sizeBytes: number;
    encoding: 'utf8' | 'base64'; mime: string | null; content: string;
};

export async function readArtifact(input: { artifactId: string; version?: number }, ctx: ArtifactContext): Promise<ReadResult> {
    try {
        const summary = await ctx.client.get(input.artifactId);
        const opened = openExisting(summary, ctx);
        if (!opened) {
            throw new ArtifactError('server', 'This artifact was created on another device and this machine\'s login cannot decrypt it. The user can open it in the Web.', 'key_unavailable');
        }
        const version = await ctx.client.version(summary.id, input.version ?? summary.latestVersion);
        const body = decryptArtifactBody(opened.dek, decodeBase64(version.body));
        if (!body) throw new ArtifactError('server', 'Could not decrypt this artifact version.', 'decrypt_failed');
        return {
            artifactId: summary.id, version: version.version, latestVersion: summary.latestVersion, title: opened.header.title,
            kind: body.kind, sizeBytes: version.sizeBytes, encoding: body.encoding, mime: body.kind === 'image' ? body.mime : null, content: body.content,
        };
    } catch (error) {
        throw describeArtifactFailure(error);
    }
}

export type ListedArtifact = { artifactId: string; title: string; kind: string; latestVersion: number; sessionId: string | null; updatedAt: number; activeShareLinks: number; sizeBytes: number };
/** Title placeholder when this machine cannot decrypt the header. */
export const UNREADABLE_TITLE = '(title not readable on this machine)';

export async function listArtifacts(input: { sessionOnly: boolean; limit?: number }, ctx: ArtifactContext): Promise<ListedArtifact[]> {
    try {
        if (input.sessionOnly && !ctx.sessionId) throw new ArtifactError('input', 'Not inside a Very Happy session: list all artifacts instead (session_only=false / --all).', 'no_session');
        const response = await ctx.client.list({ ...(input.sessionOnly && ctx.sessionId ? { sessionId: ctx.sessionId } : {}), limit: input.limit ?? AGENT_ARTIFACT_LIMITS.listPageDefault });
        return response.items.map((item) => ({
            artifactId: item.id,
            title: openExisting(item, ctx)?.header.title ?? UNREADABLE_TITLE,
            kind: item.kind, latestVersion: item.latestVersion, sessionId: item.sessionId, updatedAt: item.updatedAt,
            activeShareLinks: item.activeShareLinks, sizeBytes: item.sizeBytes,
        }));
    } catch (error) {
        throw describeArtifactFailure(error);
    }
}

export async function listArtifactVersions(artifactId: string, ctx: ArtifactContext): Promise<AgentArtifactVersionMeta[]> {
    try {
        return (await ctx.client.versions(artifactId)).items;
    } catch (error) {
        throw describeArtifactFailure(error);
    }
}

export async function deleteArtifact(artifactId: string, ctx: ArtifactContext): Promise<void> {
    if (await isScopedTeamWorker()) throw new ArtifactError('input', 'Scoped Teams sessions cannot delete artifacts; ask the owner.', 'team_scope');
    try {
        await ctx.client.remove(artifactId);
        forgetCachedArtifactDek(artifactId, ctx.keyCachePath ?? artifactKeyCachePath());
    } catch (error) {
        throw describeArtifactFailure(error);
    }
}

export function formatSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < MB) return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / MB).toFixed(1)} MB`;
}

export const KIND_LABEL: Record<string, string> = { html: 'HTML', markdown: 'Markdown', svg: 'SVG', image: 'image' };
