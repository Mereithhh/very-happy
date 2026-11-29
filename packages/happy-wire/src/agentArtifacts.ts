import { z } from 'zod';

// B-994 Artifacts v2 (`specs/2026-11-artifacts-v2.md`). An agent publishes an
// HTML / Markdown / SVG / image page; every publish is a new version (latest
// 20 kept); the owner views it on the Web and may create read-only public
// links. Stored in NEW tables (`AgentArtifact*`) behind NEW routes
// (`/v2/artifacts`). The legacy `/v1/artifacts` surface, its socket events and
// the `Artifact` table stay byte-identical (guarded by
// `agentArtifactsV1Guard.test.ts`); nothing here is shared with it.
//
// Request schemas are strict (the server validates them). Views tolerate
// fields a newer server adds (AGENTS #4): object schemas are not `.strict()`
// and enum-like view fields read through the helpers below.

/** Wrapper advertises this in `metadata.capabilities` once it registers the `artifact_*` tools. */
export const AGENT_ARTIFACT_SESSION_CAPABILITY = 'artifact-v2';

export const AGENT_ARTIFACT_KINDS = ['html', 'markdown', 'svg', 'image'] as const;
export type AgentArtifactKind = typeof AGENT_ARTIFACT_KINDS[number];
export const AgentArtifactKindSchema = z.enum(AGENT_ARTIFACT_KINDS);

export const AGENT_ARTIFACT_IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;
export type AgentArtifactImageMime = typeof AGENT_ARTIFACT_IMAGE_MIMES[number];

export const AGENT_ARTIFACT_LIMITS = {
    /** Source file size before encoding (an image's raw bytes, not its base64). */
    sourceBytes: 6 * 1024 * 1024,
    /** Encrypted body bundle as stored (base64-decoded request field). */
    bodyCipherBytes: 8 * 1024 * 1024,
    headerCipherBytes: 64 * 1024,
    dataKeyBytes: 4 * 1024,
    titleChars: 200,
    versionsKept: 20,
    activeShareLinksPerArtifact: 5,
    listPageMax: 200,
    listPageDefault: 50,
    /** `artifact_get` returns at most this much content to the model; the CLI exports the full body. */
    toolContentBytes: 64 * 1024,
} as const;

/** Account quota of v2, separate from the v1 `artifact` resource. Env names are the server's overrides. */
export const AGENT_ARTIFACT_QUOTA = {
    resource: 'agent_artifact',
    count: { env: 'MAX_AGENT_ARTIFACTS_PER_ACCOUNT', fallback: 1_000 },
    bytes: { env: 'MAX_AGENT_ARTIFACT_BYTES_PER_ACCOUNT', fallback: 256 * 1024 * 1024 },
    writesPerMinute: { env: 'MAX_AGENT_ARTIFACT_WRITES_PER_ACCOUNT_PER_MINUTE', fallback: 120 },
    versionsKeptEnv: 'AGENT_ARTIFACT_VERSIONS_KEPT',
} as const;

export const AGENT_ARTIFACT_SHARE_EXPIRY_DAYS = [1, 7, 30] as const;

// ---------------------------------------------------------------------------
// Error codes: HTTP bodies are `{ error: <code>, ...details }`.

export const AGENT_ARTIFACT_ERRORS = {
    /** 400 body failed schema validation (Fastify) or kind/mime mismatch. */
    invalid: 'agent_artifact_invalid',
    /** 404 no such artifact in this account. */
    notFound: 'agent_artifact_not_found',
    /** 404 no such retained version (pruned or never existed). */
    versionNotFound: 'agent_artifact_version_not_found',
    /** 409 the id belongs to another account. */
    idConflict: 'agent_artifact_id_conflict',
    /** 409 `expectedVersion` is stale; body carries `currentVersion`. */
    versionMismatch: 'agent_artifact_version_mismatch',
    /** 409 `expectedHeaderVersion` is stale; body carries `currentHeaderVersion`. */
    headerVersionMismatch: 'agent_artifact_header_version_mismatch',
    /** 413 one body bundle over `bodyCipherBytes`. */
    tooLarge: 'agent_artifact_too_large',
    /** 413 / 429 account quota (AccountResourceLimitError with resource `agent_artifact`). */
    bytesQuota: 'agent_artifact_bytes_quota_exceeded',
    countQuota: 'agent_artifact_count_quota_exceeded',
    rateQuota: 'agent_artifact_rate_quota_exceeded',
    /** 409 already `activeShareLinksPerArtifact` live links. */
    shareLinkLimit: 'agent_artifact_share_link_limit',
    /** 404 unknown link, or wrong / missing secret (indistinguishable on purpose). */
    shareLinkNotFound: 'agent_artifact_share_link_not_found',
    /** 410 revoked, expired, its pinned version was pruned, or the server cannot open its key / body (a deleted artifact takes its links with it: 404 shareLinkNotFound). */
    shareLinkGone: 'agent_artifact_share_link_gone',
} as const;
export type AgentArtifactErrorCode = typeof AGENT_ARTIFACT_ERRORS[keyof typeof AGENT_ARTIFACT_ERRORS];
/** Machine/session tokens on human-only routes (share links) get the existing 403 `owner_login_required`. */
export const AGENT_ARTIFACT_HUMAN_ONLY_ERROR = 'owner_login_required';

export const AGENT_ARTIFACT_ERROR_STATUS: Record<AgentArtifactErrorCode, number> = {
    agent_artifact_invalid: 400,
    agent_artifact_not_found: 404,
    agent_artifact_version_not_found: 404,
    agent_artifact_id_conflict: 409,
    agent_artifact_version_mismatch: 409,
    agent_artifact_header_version_mismatch: 409,
    agent_artifact_too_large: 413,
    agent_artifact_bytes_quota_exceeded: 413,
    agent_artifact_count_quota_exceeded: 429,
    agent_artifact_rate_quota_exceeded: 429,
    agent_artifact_share_link_limit: 409,
    agent_artifact_share_link_not_found: 404,
    agent_artifact_share_link_gone: 410,
};

export const AgentArtifactErrorBodySchema = z.object({
    error: z.string(),
    currentVersion: z.number().int().optional(),
    currentHeaderVersion: z.number().int().optional(),
});
export type AgentArtifactErrorBody = z.infer<typeof AgentArtifactErrorBodySchema>;

// ---------------------------------------------------------------------------
// Plaintext formats (JSON, UTF-8, then encrypted with the artifact's DEK).

/** Header: the encrypted metadata. Unknown fields are kept on rewrite (merge, never rebuild). */
export const AgentArtifactHeaderSchema = z.object({
    v: z.literal(1),
    title: z.string().min(1).max(AGENT_ARTIFACT_LIMITS.titleChars),
    source: z.object({
        agent: z.string().max(40).optional(),
        machineId: z.string().max(200).optional(),
    }).optional(),
}).passthrough();
export type AgentArtifactHeader = z.infer<typeof AgentArtifactHeaderSchema>;

/** Body of one version. `image` is base64 with a mime; the others are UTF-8 text. */
export const AgentArtifactBodySchema = z.discriminatedUnion('kind', [
    z.object({ v: z.literal(1), kind: z.literal('html'), encoding: z.literal('utf8'), content: z.string() }),
    z.object({ v: z.literal(1), kind: z.literal('markdown'), encoding: z.literal('utf8'), content: z.string() }),
    z.object({ v: z.literal(1), kind: z.literal('svg'), encoding: z.literal('utf8'), content: z.string() }),
    z.object({ v: z.literal(1), kind: z.literal('image'), encoding: z.literal('base64'), mime: z.enum(AGENT_ARTIFACT_IMAGE_MIMES), content: z.string() }),
]);
export type AgentArtifactBody = z.infer<typeof AgentArtifactBodySchema>;

// ---------------------------------------------------------------------------
// Encryption layout (same as sessions, `docs/encryption.md` "Data encryption key").
// The crypto itself lives in each package (server/CLI: node + tweetnacl,
// Web: WebCrypto + tweetnacl); these pure helpers fix the byte layout and the
// shared vectors in `agentArtifactTestVectors.ts` lock it across packages.

/** AES-256-GCM bundle: `0x00 || nonce(12) || ciphertext || tag(16)`. */
export const AGENT_ARTIFACT_BUNDLE = { version: 0, nonceBytes: 12, tagBytes: 16 } as const;
/** Wrapped DEK: `0x00 || ephemeralPublicKey(32) || nonce(24) || tweetnacl.box(dek)`; box = 32 + 16. */
export const AGENT_ARTIFACT_WRAPPED_DEK = { version: 0, publicKeyBytes: 32, nonceBytes: 24, boxBytes: 48, totalBytes: 1 + 32 + 24 + 48 } as const;
export const AGENT_ARTIFACT_DEK_BYTES = 32;

export type AgentArtifactBundleParts = { nonce: Uint8Array; ciphertext: Uint8Array; tag: Uint8Array };

export function joinAgentArtifactBundle(parts: AgentArtifactBundleParts): Uint8Array {
    const { nonceBytes, tagBytes } = AGENT_ARTIFACT_BUNDLE;
    if (parts.nonce.length !== nonceBytes) throw new Error('nonce must be 12 bytes');
    if (parts.tag.length !== tagBytes) throw new Error('tag must be 16 bytes');
    const out = new Uint8Array(1 + nonceBytes + parts.ciphertext.length + tagBytes);
    out[0] = AGENT_ARTIFACT_BUNDLE.version;
    out.set(parts.nonce, 1);
    out.set(parts.ciphertext, 1 + nonceBytes);
    out.set(parts.tag, 1 + nonceBytes + parts.ciphertext.length);
    return out;
}

/** Returns null for anything that is not a version-0 bundle (never throws on untrusted input). */
export function splitAgentArtifactBundle(bundle: Uint8Array): AgentArtifactBundleParts | null {
    const { nonceBytes, tagBytes } = AGENT_ARTIFACT_BUNDLE;
    if (bundle.length < 1 + nonceBytes + tagBytes || bundle[0] !== AGENT_ARTIFACT_BUNDLE.version) return null;
    return {
        nonce: bundle.slice(1, 1 + nonceBytes),
        ciphertext: bundle.slice(1 + nonceBytes, bundle.length - tagBytes),
        tag: bundle.slice(bundle.length - tagBytes),
    };
}

export type AgentArtifactWrappedDekParts = { ephemeralPublicKey: Uint8Array; nonce: Uint8Array; box: Uint8Array };

export function splitAgentArtifactWrappedDek(wrapped: Uint8Array): AgentArtifactWrappedDekParts | null {
    const w = AGENT_ARTIFACT_WRAPPED_DEK;
    if (wrapped.length !== w.totalBytes || wrapped[0] !== w.version) return null;
    return {
        ephemeralPublicKey: wrapped.slice(1, 1 + w.publicKeyBytes),
        nonce: wrapped.slice(1 + w.publicKeyBytes, 1 + w.publicKeyBytes + w.nonceBytes),
        box: wrapped.slice(1 + w.publicKeyBytes + w.nonceBytes),
    };
}

/** Plaintext bytes that get encrypted: `JSON.stringify` as UTF-8 (key order as written). */
export function agentArtifactPlaintextBytes(value: AgentArtifactHeader | AgentArtifactBody): Uint8Array {
    return new TextEncoder().encode(JSON.stringify(value));
}

/** Parse decrypted header bytes; null when not a v1 header. Unknown fields survive. */
export function parseAgentArtifactHeader(bytes: Uint8Array): AgentArtifactHeader | null {
    try {
        const parsed = AgentArtifactHeaderSchema.safeParse(JSON.parse(new TextDecoder().decode(bytes)));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

export function parseAgentArtifactBody(bytes: Uint8Array): AgentArtifactBody | null {
    try {
        const parsed = AgentArtifactBodySchema.safeParse(JSON.parse(new TextDecoder().decode(bytes)));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

// ---------------------------------------------------------------------------
// Kind inference (CLI / MCP tool) and version pruning (server).

const EXTENSION_KINDS: Record<string, { kind: AgentArtifactKind; mime?: AgentArtifactImageMime }> = {
    html: { kind: 'html' },
    htm: { kind: 'html' },
    md: { kind: 'markdown' },
    markdown: { kind: 'markdown' },
    svg: { kind: 'svg' },
    png: { kind: 'image', mime: 'image/png' },
    jpg: { kind: 'image', mime: 'image/jpeg' },
    jpeg: { kind: 'image', mime: 'image/jpeg' },
    gif: { kind: 'image', mime: 'image/gif' },
    webp: { kind: 'image', mime: 'image/webp' },
};

/** Kind (and image mime) from a file name; null = unsupported, tell the agent to use open_preview download or an attachment. */
export function inferAgentArtifactKind(fileName: string): { kind: AgentArtifactKind; mime?: AgentArtifactImageMime } | null {
    const base = fileName.split(/[\\/]/).pop() ?? '';
    const dot = base.lastIndexOf('.');
    if (dot <= 0 || dot === base.length - 1) return null;
    return EXTENSION_KINDS[base.slice(dot + 1).toLowerCase()] ?? null;
}

/**
 * Versions to delete after writing a new one: everything except the `keep`
 * highest version numbers. Input may be unsorted, have gaps or duplicates.
 * Result is ascending and unique. `keep` < 1 is treated as 1 (the version just
 * written is never pruned).
 */
export function agentArtifactVersionsToPrune(versions: readonly number[], keep: number = AGENT_ARTIFACT_LIMITS.versionsKept): number[] {
    const k = Number.isFinite(keep) ? Math.max(1, Math.floor(keep)) : AGENT_ARTIFACT_LIMITS.versionsKept;
    const unique = [...new Set(versions)].sort((a, b) => b - a);
    return unique.slice(k).sort((a, b) => a - b);
}

/** Server-side `versionsKept` from env (`AGENT_ARTIFACT_VERSIONS_KEPT`), clamped to 1..100. */
export function resolveAgentArtifactVersionsKept(raw: string | undefined): number {
    if (raw === undefined || raw.trim() === '') return AGENT_ARTIFACT_LIMITS.versionsKept;
    const n = Number.parseInt(raw, 10);
    if (!Number.isFinite(n)) return AGENT_ARTIFACT_LIMITS.versionsKept;
    return Math.min(100, Math.max(1, n));
}

// ---------------------------------------------------------------------------
// HTTP `/v2/artifacts`. Binary fields are standard base64 (like v1).

const base64 = z.string().regex(/^[A-Za-z0-9+/]*={0,2}$/, 'base64');
export const AgentArtifactIdSchema = z.string().uuid();
const sessionIdField = z.string().min(1).max(128);

export const AgentArtifactCreateRequestSchema = z.object({
    id: AgentArtifactIdSchema,
    sessionId: sessionIdField.optional(),
    dataEncryptionKey: base64,
    header: base64,
    kind: AgentArtifactKindSchema,
    /** Plaintext source size in bytes (`sourceBytes` limit), shown in lists without decrypting. */
    sizeBytes: z.number().int().min(0).max(AGENT_ARTIFACT_LIMITS.sourceBytes),
    body: base64,
}).strict();
export type AgentArtifactCreateRequest = z.infer<typeof AgentArtifactCreateRequestSchema>;

export const AgentArtifactPublishRequestSchema = z.object({
    /** The `latestVersion` the client saw; mismatch → 409 version_mismatch. */
    expectedVersion: z.number().int().min(1),
    sessionId: sessionIdField.optional(),
    kind: AgentArtifactKindSchema,
    sizeBytes: z.number().int().min(0).max(AGENT_ARTIFACT_LIMITS.sourceBytes),
    body: base64,
    /** Optional rename in the same publish (needs `expectedHeaderVersion`). */
    header: base64.optional(),
    expectedHeaderVersion: z.number().int().min(1).optional(),
}).strict().superRefine((value, ctx) => {
    if ((value.header === undefined) !== (value.expectedHeaderVersion === undefined)) {
        ctx.addIssue({ code: 'custom', message: 'header and expectedHeaderVersion must be supplied together' });
    }
});
export type AgentArtifactPublishRequest = z.infer<typeof AgentArtifactPublishRequestSchema>;

export const AgentArtifactHeaderUpdateRequestSchema = z.object({
    header: base64,
    expectedHeaderVersion: z.number().int().min(1),
}).strict();
export type AgentArtifactHeaderUpdateRequest = z.infer<typeof AgentArtifactHeaderUpdateRequestSchema>;

export const AgentArtifactListQuerySchema = z.object({
    sessionId: sessionIdField.optional(),
    limit: z.coerce.number().int().min(1).max(AGENT_ARTIFACT_LIMITS.listPageMax).optional(),
    /** Opaque cursor from the previous page's `nextCursor`. */
    cursor: z.string().max(200).optional(),
}).strict();
export type AgentArtifactListQuery = z.infer<typeof AgentArtifactListQuerySchema>;

/** One artifact without any body. Everything a list row or card needs. */
export const AgentArtifactSummarySchema = z.object({
    id: z.string(),
    sessionId: z.string().nullable(),
    kind: z.string(),
    sizeBytes: z.number(),
    latestVersion: z.number(),
    header: z.string(),
    headerVersion: z.number(),
    dataEncryptionKey: z.string(),
    activeShareLinks: z.number(),
    seq: z.number(),
    createdAt: z.number(),
    updatedAt: z.number(),
});
export type AgentArtifactSummary = z.infer<typeof AgentArtifactSummarySchema>;

export const AgentArtifactVersionMetaSchema = z.object({
    version: z.number(),
    kind: z.string(),
    sizeBytes: z.number(),
    sessionId: z.string().nullable(),
    createdAt: z.number(),
});
export type AgentArtifactVersionMeta = z.infer<typeof AgentArtifactVersionMetaSchema>;

export const AgentArtifactVersionSchema = AgentArtifactVersionMetaSchema.extend({ body: z.string() });
export type AgentArtifactVersion = z.infer<typeof AgentArtifactVersionSchema>;

export const AgentArtifactListResponseSchema = z.object({
    items: z.array(AgentArtifactSummarySchema),
    nextCursor: z.string().nullable(),
});
export type AgentArtifactListResponse = z.infer<typeof AgentArtifactListResponseSchema>;

/** POST /v2/artifacts (create, idempotent per id) and POST /v2/artifacts/:id/versions (publish). */
export const AgentArtifactWriteResponseSchema = z.object({
    artifact: AgentArtifactSummarySchema,
    version: AgentArtifactVersionMetaSchema,
    /** false when the create was a retry of an id this account already owns (nothing written). */
    created: z.boolean(),
    prunedVersions: z.array(z.number()),
});
export type AgentArtifactWriteResponse = z.infer<typeof AgentArtifactWriteResponseSchema>;

export const AgentArtifactVersionListResponseSchema = z.object({ items: z.array(AgentArtifactVersionMetaSchema) });
export type AgentArtifactVersionListResponse = z.infer<typeof AgentArtifactVersionListResponseSchema>;

// Share links (human-only; machine/session tokens get 403 owner_login_required).

export const AgentArtifactShareLinkCreateRequestSchema = z.object({
    /** null / absent = always latest; a number pins that version. */
    pinnedVersion: z.number().int().min(1).nullable().optional(),
    /** null = never expires. Default 30. */
    expiresInDays: z.union([z.literal(1), z.literal(7), z.literal(30), z.null()]).optional(),
}).strict();
export type AgentArtifactShareLinkCreateRequest = z.infer<typeof AgentArtifactShareLinkCreateRequestSchema>;

export const AgentArtifactShareLinkViewSchema = z.object({
    id: z.string(),
    artifactId: z.string(),
    pinnedVersion: z.number().nullable(),
    expiresAt: z.number().nullable(),
    revokedAt: z.number().nullable(),
    accessCount: z.number(),
    lastAccessedAt: z.number().nullable(),
    createdAt: z.number(),
});
export type AgentArtifactShareLinkView = z.infer<typeof AgentArtifactShareLinkViewSchema>;

/** `secret` is returned once, only here; the URL is `/a/<id>#<secret>`. */
export const AgentArtifactShareLinkCreateResponseSchema = z.object({
    link: AgentArtifactShareLinkViewSchema,
    secret: z.string(),
    path: z.string(),
});
export type AgentArtifactShareLinkCreateResponse = z.infer<typeof AgentArtifactShareLinkCreateResponseSchema>;

export const AgentArtifactShareLinkListResponseSchema = z.object({ items: z.array(AgentArtifactShareLinkViewSchema) });

/** Header carrying the link secret on public requests (same as session share links). */
export const AGENT_ARTIFACT_SHARE_SECRET_HEADER = 'x-share-secret';

/** GET /v2/public/artifact-links/:linkId — the server decrypts; plaintext is served. */
export const AgentArtifactPublicViewSchema = z.object({
    title: z.string(),
    kind: z.string(),
    version: z.number(),
    sizeBytes: z.number(),
    encoding: z.enum(['utf8', 'base64']),
    mime: z.string().nullable(),
    content: z.string(),
    sharedBy: z.string().nullable(),
    updatedAt: z.number(),
});
export type AgentArtifactPublicView = z.infer<typeof AgentArtifactPublicViewSchema>;

/** GET /v2/public/artifact-links/:linkId/status — poll every 10 s; 410 clears the page. */
export const AgentArtifactPublicStatusSchema = z.object({ ok: z.literal(true), version: z.number() });

export function agentArtifactSharePath(linkId: string, secret: string): string {
    return `/a/${encodeURIComponent(linkId)}#${secret}`;
}

/** Owner-side Web route of one artifact (cards, CLI output, tool receipts). */
export function agentArtifactWebPath(artifactId: string): string {
    return `/artifacts/${encodeURIComponent(artifactId)}`;
}

// ---------------------------------------------------------------------------
// Socket `update` bodies (persistent, with the account update seq). New `t`
// values: an old Web fails `ApiUpdateSchema` and drops them (logged, no
// state change); a new Web handles them leniently before that schema, like
// plugin updates. The v1 `new-artifact` / `update-artifact` /
// `delete-artifact` bodies are not used by v2.

export const UpdateAgentArtifactBodySchema = z.object({
    t: z.literal('agent-artifact'),
    artifact: AgentArtifactSummarySchema,
    /** Present when this update is a publish: the new version's metadata. */
    version: AgentArtifactVersionMetaSchema.optional(),
});
export const UpdateAgentArtifactDeleteBodySchema = z.object({
    t: z.literal('agent-artifact-delete'),
    artifactId: z.string(),
});
export const UpdateAgentArtifactShareLinkBodySchema = z.object({
    t: z.literal('agent-artifact-share-link'),
    link: AgentArtifactShareLinkViewSchema,
});
export const AgentArtifactUpdateBodySchema = z.discriminatedUnion('t', [
    UpdateAgentArtifactBodySchema,
    UpdateAgentArtifactDeleteBodySchema,
    UpdateAgentArtifactShareLinkBodySchema,
]);
export type AgentArtifactUpdateBody = z.infer<typeof AgentArtifactUpdateBodySchema>;
export const AGENT_ARTIFACT_UPDATE_TYPES = ['agent-artifact', 'agent-artifact-delete', 'agent-artifact-share-link'] as const;

/** Lenient pre-parse for the Web: null when the body is not a v2 artifact update. */
export function parseAgentArtifactUpdate(body: unknown): AgentArtifactUpdateBody | null {
    const t = (body as { t?: unknown } | null)?.t;
    if (typeof t !== 'string' || !(AGENT_ARTIFACT_UPDATE_TYPES as readonly string[]).includes(t)) return null;
    const parsed = AgentArtifactUpdateBodySchema.safeParse(body);
    return parsed.success ? parsed.data : null;
}

// ---------------------------------------------------------------------------
// MCP tools (happy MCP server, Codex stdio bridge, `very-happy mcp`). Raw zod
// shapes like `PROJECT_TOOL_SCHEMAS`; the Codex bridge must register every
// field or the arguments get stripped.

export const AGENT_ARTIFACT_TOOL_NAMES = ['artifact_publish', 'artifact_get', 'artifact_list'] as const;
export type AgentArtifactToolName = typeof AGENT_ARTIFACT_TOOL_NAMES[number];

export const AGENT_ARTIFACT_TOOL_SCHEMAS: Record<AgentArtifactToolName, { title: string; description: string; readOnly: boolean; inputSchema: Record<string, z.ZodTypeAny> }> = {
    artifact_publish: {
        title: 'Publish Artifact',
        readOnly: false,
        description: 'Publish a self-contained HTML, Markdown, SVG or image file (≤6 MB) as a Very Happy artifact the user can open on any device. Pass artifact_id to publish a new version of an existing artifact instead of creating another one. Only the user can share it publicly; never claim it is shared.',
        inputSchema: {
            path: z.string().min(1).max(4096).describe('File to publish, relative to the session working directory'),
            title: z.string().min(1).max(AGENT_ARTIFACT_LIMITS.titleChars).optional().describe('Name, not a sentence. Defaults to the file name; kept on later versions unless given'),
            artifact_id: AgentArtifactIdSchema.optional().describe('Publish a new version of this artifact'),
            kind: AgentArtifactKindSchema.optional().describe('Override the kind inferred from the extension'),
        },
    },
    artifact_get: {
        title: 'Read Artifact',
        readOnly: true,
        description: 'Read an artifact: title, kind, latest version and content (truncated at 64 KB; use `very-happy artifact get <id> --out <file>` for the full body).',
        inputSchema: {
            artifact_id: AgentArtifactIdSchema.describe('Artifact id'),
            version: z.number().int().min(1).optional().describe('A retained version (latest 20); default latest'),
        },
    },
    artifact_list: {
        title: 'List Artifacts',
        readOnly: true,
        description: 'List recent artifacts (newest first, up to 50). By default only this session\'s.',
        inputSchema: {
            session_only: z.boolean().optional().describe('Only artifacts published from this session (default true)'),
        },
    },
};

/** Structured receipts (tool result `structuredContent`; the Web card parses the publish one). */
export const AgentArtifactPublishReceiptSchema = z.object({
    artifactId: z.string(),
    version: z.number(),
    title: z.string(),
    kind: z.string(),
    sizeBytes: z.number(),
    url: z.string(),
    created: z.boolean(),
    prunedVersions: z.array(z.number()),
});
export type AgentArtifactPublishReceipt = z.infer<typeof AgentArtifactPublishReceiptSchema>;

export const AgentArtifactGetReceiptSchema = z.object({
    artifactId: z.string(),
    version: z.number(),
    latestVersion: z.number(),
    title: z.string(),
    kind: z.string(),
    sizeBytes: z.number(),
    encoding: z.enum(['utf8', 'base64']),
    content: z.string(),
    truncated: z.boolean(),
});
export type AgentArtifactGetReceipt = z.infer<typeof AgentArtifactGetReceiptSchema>;

export const AgentArtifactListReceiptSchema = z.object({
    items: z.array(z.object({
        artifactId: z.string(),
        title: z.string(),
        kind: z.string(),
        latestVersion: z.number(),
        sessionId: z.string().nullable(),
        updatedAt: z.number(),
    })),
});
export type AgentArtifactListReceipt = z.infer<typeof AgentArtifactListReceiptSchema>;

// ---------------------------------------------------------------------------
// CLI receipt line: the last stdout line of `very-happy artifact publish`, so
// the Web can render a card for a shell-run publish (pi/dsh, terminal agents).

const CLI_RECEIPT_RE = /^artifact: ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}) v([1-9][0-9]{0,8})$/;

export function formatAgentArtifactCliReceipt(artifactId: string, version: number): string {
    return `artifact: ${artifactId} v${version}`;
}

/** Finds the receipt on the LAST non-empty line of a shell output; null otherwise. */
export function parseAgentArtifactCliReceipt(output: string): { artifactId: string; version: number } | null {
    const lines = output.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    const last = lines[lines.length - 1];
    const match = last ? CLI_RECEIPT_RE.exec(last) : null;
    return match ? { artifactId: match[1], version: Number(match[2]) } : null;
}
