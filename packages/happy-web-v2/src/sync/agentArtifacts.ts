/**
 * B-994 Artifacts v2 — Web store (spec §4/§5, 实施拆分 d).
 *
 * Holds artifact summaries with decrypted titles, the account's share links
 * and whether this server supports `/v2/artifacts` at all (a 404 hides every
 * entry point). Fed by REST (`agentArtifactsApi.ts`) and by the lenient
 * `agent-artifact*` socket updates (`handleAgentArtifactUpdate`, called at
 * the top of `sync.handleUpdate`). Deliberately separate from the v1
 * `storage.artifacts` (guarded by `agentArtifactsV1Guard.test.ts`).
 */
import { create } from 'zustand';
import {
    parseAgentArtifactUpdate,
    type AgentArtifactBody,
    type AgentArtifactHeader,
    type AgentArtifactShareLinkCreateRequest,
    type AgentArtifactShareLinkCreateResponse,
    type AgentArtifactShareLinkView,
    type AgentArtifactSummary,
    type AgentArtifactVersionMeta,
} from '@slopus/happy-wire';
import {
    AgentArtifactApiError,
    createAgentArtifactShareLink,
    deleteAgentArtifact,
    getAgentArtifact,
    getAgentArtifactVersion,
    isAgentArtifactsUnsupported,
    listAgentArtifactShareLinks,
    listAgentArtifactVersions,
    listAgentArtifacts,
    listAllAgentArtifactShareLinks,
    patchAgentArtifactHeader,
    revokeAgentArtifactShareLink,
} from './agentArtifactsApi';
import { decryptAgentArtifactBody, decryptAgentArtifactHeader, encryptAgentArtifactHeaderB64 } from './agentArtifactsCrypto';

export type AgentArtifactsSupport = 'unknown' | 'supported' | 'unsupported';

export type AgentArtifactItem = {
    summary: AgentArtifactSummary;
    /** Decrypted header; null while decrypting or when the key cannot be opened. */
    header: AgentArtifactHeader | null;
};

type State = {
    support: AgentArtifactsSupport;
    items: Record<string, AgentArtifactItem>;
    /** Ids deleted in this tab (a late update must not resurrect them). */
    deleted: Record<string, true>;
    listLoaded: boolean;
    /** Share links by id (account-wide list + per-artifact fetches + updates). */
    links: Record<string, AgentArtifactShareLinkView>;
    linksLoaded: boolean;
    /** Retained versions per artifact (newest first), fetched on demand. */
    versions: Record<string, AgentArtifactVersionMeta[]>;
};

const initial = (): State => ({ support: 'unknown', items: {}, deleted: {}, listLoaded: false, links: {}, linksLoaded: false, versions: {} });

export const useAgentArtifactsStore = create<State>(() => initial());

/** Test-only. */
export function resetAgentArtifactsStore(): void {
    useAgentArtifactsStore.setState(initial(), true);
    dekCache.clear();
    keyOpener = defaultKeyOpener;
}

// ---------------------------------------------------------------------------
// DEK: the account content key opens the wrapped DEK (same layout as session
// DEKs, so `Encryption.decryptEncryptionKey` is the opener). Injected so tests
// do not boot the whole sync.

export type AgentArtifactKeyOpener = (wrappedB64: string) => Promise<Uint8Array | null>;

const defaultKeyOpener: AgentArtifactKeyOpener = async (wrapped) => {
    const { sync } = await import('./sync');
    return (await sync.encryption?.decryptEncryptionKey(wrapped)) ?? null;
};
let keyOpener: AgentArtifactKeyOpener = defaultKeyOpener;
export function setAgentArtifactKeyOpener(opener: AgentArtifactKeyOpener): void {
    keyOpener = opener;
    dekCache.clear();
}

const dekCache = new Map<string, Promise<Uint8Array | null>>();
function artifactDek(summary: AgentArtifactSummary): Promise<Uint8Array | null> {
    const key = `${summary.id}:${summary.dataEncryptionKey}`;
    let hit = dekCache.get(key);
    if (!hit) {
        hit = keyOpener(summary.dataEncryptionKey).catch(() => null);
        dekCache.set(key, hit);
    }
    return hit;
}

// ---------------------------------------------------------------------------
// Pure helpers (exported for tests and screens).

export function agentArtifactTitle(item: AgentArtifactItem | undefined | null): string | null {
    return item?.header?.title ?? null;
}

/** Newest first; ties by id so the order is stable. */
export function sortAgentArtifacts(items: AgentArtifactItem[]): AgentArtifactItem[] {
    return [...items].sort((a, b) => b.summary.updatedAt - a.summary.updatedAt || a.summary.id.localeCompare(b.summary.id));
}

/** Client-side title search (titles are encrypted; the server cannot filter). */
export function filterAgentArtifacts(items: AgentArtifactItem[], query: string): AgentArtifactItem[] {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter((item) => (agentArtifactTitle(item) ?? '').toLowerCase().includes(q) || item.summary.kind.toLowerCase() === q);
}

/** A link is live while not revoked and not past its expiry. */
export function isAgentArtifactLinkActive(link: AgentArtifactShareLinkView, now: number = Date.now()): boolean {
    return link.revokedAt === null && (link.expiresAt === null || link.expiresAt > now);
}

/** Shared = has a live link. Links we hold win (they see revokes at once); else the summary's server count. */
export function isAgentArtifactShared(links: Record<string, AgentArtifactShareLinkView>, summary: AgentArtifactSummary, now: number = Date.now()): boolean {
    const own = Object.values(links).filter((l) => l.artifactId === summary.id);
    return own.length ? own.some((l) => isAgentArtifactLinkActive(l, now)) : summary.activeShareLinks > 0;
}

/** Should this summary replace the one we hold? Higher seq wins; equal seq keeps the newer updatedAt. */
export function isNewerAgentArtifactSummary(next: AgentArtifactSummary, current: AgentArtifactSummary | undefined): boolean {
    if (!current) return true;
    if (next.seq !== current.seq) return next.seq > current.seq;
    return next.updatedAt >= current.updatedAt;
}

// ---------------------------------------------------------------------------
// Mutations of the local state.

function markSupported(): void {
    if (useAgentArtifactsStore.getState().support !== 'supported') useAgentArtifactsStore.setState({ support: 'supported' });
}

function noteError(error: unknown): void {
    if (isAgentArtifactsUnsupported(error)) useAgentArtifactsStore.setState({ support: 'unsupported' });
}

async function upsertSummaries(summaries: AgentArtifactSummary[]): Promise<void> {
    const state = useAgentArtifactsStore.getState();
    const fresh = summaries.filter((s) => !state.deleted[s.id] && isNewerAgentArtifactSummary(s, state.items[s.id]?.summary));
    if (!fresh.length) return;
    // Keep the title we already know while the new header decrypts (no flicker).
    useAgentArtifactsStore.setState((s) => {
        const items = { ...s.items };
        for (const summary of fresh) {
            const prev = items[summary.id];
            items[summary.id] = { summary, header: prev && prev.summary.header === summary.header ? prev.header : prev?.header ?? null };
        }
        return { items };
    });
    await Promise.all(fresh.map(async (summary) => {
        const prev = state.items[summary.id];
        if (prev && prev.summary.header === summary.header && prev.header) return;
        const dek = await artifactDek(summary);
        const header = dek ? await decryptAgentArtifactHeader(summary.header, dek) : null;
        useAgentArtifactsStore.setState((s) => {
            const cur = s.items[summary.id];
            if (!cur || cur.summary.header !== summary.header) return {};
            return { items: { ...s.items, [summary.id]: { ...cur, header } } };
        });
    }));
}

function dropArtifact(id: string): void {
    useAgentArtifactsStore.setState((s) => {
        const items = { ...s.items };
        delete items[id];
        const versions = { ...s.versions };
        delete versions[id];
        const links = Object.fromEntries(Object.entries(s.links).filter(([, l]) => l.artifactId !== id));
        return { items, versions, links, deleted: { ...s.deleted, [id]: true } };
    });
}

function upsertLinks(list: AgentArtifactShareLinkView[]): void {
    if (!list.length) return;
    useAgentArtifactsStore.setState((s) => {
        const links = { ...s.links };
        for (const link of list) links[link.id] = link;
        return { links };
    });
}

function recordVersion(id: string, meta: AgentArtifactVersionMeta): void {
    useAgentArtifactsStore.setState((s) => {
        const known = s.versions[id];
        if (!known) return {};
        if (known.some((v) => v.version === meta.version)) return {};
        return { versions: { ...s.versions, [id]: [meta, ...known].sort((a, b) => b.version - a.version) } };
    });
}

/**
 * Socket `update` bodies `agent-artifact*`. Returns true when the body was one
 * of ours (handled or not), so `handleUpdate` stops before `ApiUpdateSchema`.
 */
export function handleAgentArtifactUpdate(body: unknown): boolean {
    const update = parseAgentArtifactUpdate(body);
    if (!update) return false;
    markSupported();
    if (update.t === 'agent-artifact') {
        void upsertSummaries([update.artifact]);
        if (update.version) recordVersion(update.artifact.id, update.version);
    } else if (update.t === 'agent-artifact-delete') {
        dropArtifact(update.artifactId);
    } else {
        upsertLinks([update.link]);
    }
    return true;
}

// ---------------------------------------------------------------------------
// Fetches.

let probe: Promise<void> | null = null;
/** Settles `support` once (list page 1); screens call it on mount. */
export function ensureAgentArtifactsSupport(): Promise<void> {
    if (useAgentArtifactsStore.getState().support !== 'unknown') return Promise.resolve();
    probe ??= refreshAgentArtifacts().finally(() => { probe = null; });
    return probe;
}

/** The account list (all pages up to 1000 items, the count quota). */
export async function refreshAgentArtifacts(): Promise<void> {
    try {
        let cursor: string | undefined;
        for (let page = 0; page < 5; page++) {
            const res = await listAgentArtifacts({ limit: 200, cursor });
            markSupported();
            await upsertSummaries(res.items);
            if (!res.nextCursor) break;
            cursor = res.nextCursor;
        }
        useAgentArtifactsStore.setState({ listLoaded: true });
    } catch (error) {
        noteError(error);
        if (!isAgentArtifactsUnsupported(error)) throw error;
    }
}

export async function refreshSessionAgentArtifacts(sessionId: string): Promise<void> {
    try {
        const res = await listAgentArtifacts({ sessionId, limit: 200 });
        markSupported();
        await upsertSummaries(res.items);
    } catch (error) {
        noteError(error);
        if (!isAgentArtifactsUnsupported(error)) throw error;
    }
}

export async function fetchAgentArtifact(id: string): Promise<AgentArtifactItem | null> {
    try {
        const summary = await getAgentArtifact(id);
        markSupported();
        await upsertSummaries([summary]);
        return useAgentArtifactsStore.getState().items[id] ?? null;
    } catch (error) {
        noteError(error);
        if (error instanceof AgentArtifactApiError && error.code === 'agent_artifact_not_found') {
            dropArtifact(id);
            return null;
        }
        throw error;
    }
}

export async function fetchAgentArtifactVersions(id: string): Promise<AgentArtifactVersionMeta[]> {
    const items = (await listAgentArtifactVersions(id)).slice().sort((a, b) => b.version - a.version);
    useAgentArtifactsStore.setState((s) => ({ versions: { ...s.versions, [id]: items } }));
    return items;
}

export class AgentArtifactDecryptError extends Error {
    constructor() { super('agent_artifact_decrypt_failed'); }
}

/** One version's decrypted body (`version` omitted = latest). */
export async function loadAgentArtifactBody(id: string, version?: number): Promise<{ version: number; body: AgentArtifactBody }> {
    let item: AgentArtifactItem | null = useAgentArtifactsStore.getState().items[id] ?? null;
    if (!item) item = await fetchAgentArtifact(id);
    if (!item) throw new AgentArtifactApiError('agent_artifact_not_found', 404);
    const v = version ?? item.summary.latestVersion;
    const res = await getAgentArtifactVersion(id, v);
    const dek = await artifactDek(item.summary);
    const body = dek ? await decryptAgentArtifactBody(res.body, dek) : null;
    if (!body) throw new AgentArtifactDecryptError();
    return { version: res.version, body };
}

/** Rename: merge the title into the decrypted header (unknown fields survive); one retry on a stale headerVersion. */
export async function renameAgentArtifact(id: string, title: string): Promise<void> {
    const clean = title.trim().slice(0, 200);
    if (!clean) return;
    for (let attempt = 0; attempt < 2; attempt++) {
        const item = attempt === 0 ? useAgentArtifactsStore.getState().items[id] ?? await fetchAgentArtifact(id) : await fetchAgentArtifact(id);
        if (!item) throw new AgentArtifactApiError('agent_artifact_not_found', 404);
        const dek = await artifactDek(item.summary);
        if (!dek || !item.header) throw new AgentArtifactDecryptError();
        const header: AgentArtifactHeader = { ...item.header, title: clean };
        try {
            const summary = await patchAgentArtifactHeader(id, { header: await encryptAgentArtifactHeaderB64(header, dek), expectedHeaderVersion: item.summary.headerVersion });
            await upsertSummaries([summary]);
            return;
        } catch (error) {
            if (attempt === 0 && error instanceof AgentArtifactApiError && error.code === 'agent_artifact_header_version_mismatch') continue;
            throw error;
        }
    }
}

export async function removeAgentArtifact(id: string): Promise<void> {
    try {
        await deleteAgentArtifact(id);
    } catch (error) {
        if (!(error instanceof AgentArtifactApiError && error.code === 'agent_artifact_not_found')) throw error;
    }
    dropArtifact(id);
}

export async function fetchAgentArtifactShareLinks(id: string): Promise<AgentArtifactShareLinkView[]> {
    const items = await listAgentArtifactShareLinks(id);
    upsertLinks(items);
    return items;
}

export async function refreshAllAgentArtifactShareLinks(): Promise<void> {
    try {
        const items = await listAllAgentArtifactShareLinks();
        markSupported();
        upsertLinks(items);
        useAgentArtifactsStore.setState({ linksLoaded: true });
    } catch (error) {
        noteError(error);
        if (!isAgentArtifactsUnsupported(error)) throw error;
    }
}

export async function shareAgentArtifact(id: string, request: AgentArtifactShareLinkCreateRequest): Promise<AgentArtifactShareLinkCreateResponse> {
    const res = await createAgentArtifactShareLink(id, request);
    upsertLinks([res.link]);
    return res;
}

export async function revokeAgentArtifactLink(id: string, linkId: string): Promise<void> {
    await revokeAgentArtifactShareLink(id, linkId);
    useAgentArtifactsStore.setState((s) => {
        const link = s.links[linkId];
        return link ? { links: { ...s.links, [linkId]: { ...link, revokedAt: link.revokedAt ?? Date.now() } } } : {};
    });
}

// ---------------------------------------------------------------------------
// Hooks.

export function useAgentArtifactsSupported(): boolean {
    return useAgentArtifactsStore((s) => s.support === 'supported');
}

export function useAgentArtifact(id: string | null | undefined): AgentArtifactItem | null {
    return useAgentArtifactsStore((s) => (id ? s.items[id] ?? null : null));
}
