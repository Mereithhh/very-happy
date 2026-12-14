export type Platform = 'GitHub' | 'GitLab';
type Kind = 'pull' | 'merge' | 'issue' | 'file';
export type Reference = {
    platform: Platform; origin: string; project: string; kind: Kind; id: string;
    url: string; ref?: string; path?: string; line?: number;
};
export type Query = { platform: Platform; reference?: Reference; unsupported?: boolean };
type Reviews = { approved: number; changes?: number; remaining?: number } | 'unknown';
export type Preview = { reviews?: Reviews; title: string; state: string; ci?: string; text?: string; updated?: string };

// Trust an explicit setting, never an origin inferred from message text.
export function gitLabOrigin(raw: string): string {
    const value = raw.trim().replace(/\/$/, '');
    if (!/^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}(?::[0-9]{1,5})?$/i.test(value)) return '';
    try {
        const u = new URL(value);
        if (u.hostname === 'github.com' || u.hostname.endsWith('.localhost')) return '';
        return u.origin;
    } catch { return ''; }
}
export const defaultGitLab = gitLabOrigin(import.meta.env.VITE_VH_GITLAB_ORIGIN ?? '');
const hub = 'https://github.com';
const safePart = (s: string) => /^[a-zA-Z0-9_.-]+$/.test(s) && s !== '.' && s !== '..';

// No fetched URL is derived from an arbitrary host, query string or path traversal.
function parseUrl(raw: string, lab: string, expected?: Platform): Query | null {
    let u: URL;
    try { u = new URL(raw); } catch { return null; }
    const platform = u.origin === hub ? 'GitHub' : 'GitLab';
    if (u.hostname === 'github.com' && u.origin !== hub) return { platform: 'GitHub', unsupported: true };
    const pieces = u.pathname.split('/').filter(Boolean);
    const idx = platform === 'GitHub' ? 2 : pieces.indexOf('-');
    if (idx < 2) return null;
    const projectParts = pieces.slice(0, idx);
    const [action, id, ...file] = pieces.slice(idx + (platform === 'GitHub' ? 0 : 1));
    const kind = action === 'issues' ? 'issue' : action === 'blob' ? 'file'
        : platform === 'GitHub' && action === 'pull' ? 'pull'
        : platform === 'GitLab' && action === 'merge_requests' ? 'merge' : null;
    if (!kind) return null;
    if (u.username || u.password || (platform === 'GitLab' && u.origin !== lab && u.origin !== 'https://gitlab.com')
        || (expected && expected !== platform) || !projectParts.every(safePart)) return { platform, unsupported: true };
    const project = projectParts.join('/');
    const base = u.origin + '/' + project + (platform === 'GitLab' ? '/-/' : '/') + action + '/';
    if (kind === 'file') {
        if (!id || !safePart(id) || !file.length || !file.every(safePart)) return { platform };
        const line = Number(u.hash.match(/^#L(\d+)/)?.[1]) || 1;
        return { platform, reference: { platform, origin: u.origin, project, kind, id, ref: id, line,
            path: file.join('/'), url: base + id + '/' + file.join('/') + '#L' + line } };
    }
    if (!/^[1-9]\d{0,12}$/.test(id)) return { platform };
    return { platform, reference: { platform, origin: u.origin, project, kind, id, url: base + id } };
}

export function codeQuery(text: string, requireMention = false, lab = defaultGitLab): Query | null {
    if (!/@git|https?:/i.test(text)) return null;
    const plain = text.replace(/```[\s\S]*?```|`[^`\n]*`/g, ' ');
    const name = plain.match(/(?:^|[\s(（[【{"'，。！？、：；])@(github|gitlab)(?![\w-]|\.[\w-])/i)?.[1]?.toLowerCase();
    if (requireMention && !name) return null;
    const platform = name === 'github' ? 'GitHub' : name === 'gitlab' ? 'GitLab' : undefined;
    for (const match of plain.matchAll(/https?:\/\/[^\s<>"'，。！？、；）)\]]+/gi)) {
        const result = parseUrl(match[0].replace(/[.,;]+$/, ''), lab, platform);
        if (result) return result;
    }
    if (!platform) return null;
    const short = plain.match(/@git(?:hub|lab)\s+([\w.-]+(?:\/[\w.-]+)+)([#!])(\d+)\b/i);
    if (!short) return { platform };
    const [, project, symbol, id] = short;
    if (!project.split('/').every(safePart) || (platform === 'GitHub' && project.split('/').length !== 2)) return { platform };
    if (platform === 'GitLab' && !lab) return { platform };
    const prefix = platform === 'GitHub' ? hub + '/' + project + '/' : lab + '/' + project + '/-/';
    const action = symbol === '#' ? 'issues' : platform === 'GitHub' ? 'pull' : 'merge_requests';
    return parseUrl(prefix + action + '/' + id, lab, platform) ?? { platform };
}

type Data = Record<string, unknown>;
const str = (s: unknown) => typeof s === 'string' ? s : '';
const object = (s: unknown): Data => typeof s === 'object' && s ? s as Data : {};

// Show individual decisions, never infer merge eligibility from votes or CI.
function reviewCounts(github: boolean, payload: Data): Reviews {
    if (!github) {
        const left = payload.approvals_left;
        if (!Array.isArray(payload.approved_by)) return 'unknown';
        return { approved: payload.approved_by.length,
            ...(typeof left === 'number' && Number.isInteger(left) && left >= 0 ? { remaining: left } : {}) };
    }
    // GitHub orders reviews chronologically. Never use a potentially incomplete page.
    if (!Array.isArray(payload) || payload.length >= 100) return 'unknown';
    const votes = new Map<number, string>();
    for (const row of payload) {
        const state = str(object(row).state);
        if (state === 'COMMENTED' || state === 'PENDING') continue;
        const id = object(object(row).user).id;
        if (typeof id !== 'number' || !['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(state)) return 'unknown';
        votes.set(id, state);
    }
    const latest = [...votes.values()];
    return { approved: latest.filter(v => v === 'APPROVED').length,
        changes: latest.filter(v => v === 'CHANGES_REQUESTED').length };
}

export async function loadPreview(r: Reference, token: string, signal: AbortSignal, lab = defaultGitLab): Promise<Preview> {
    const github = r.platform === 'GitHub';
    if ((github && r.origin !== hub) || (!github && (!r.origin || ![gitLabOrigin(lab), 'https://gitlab.com'].includes(r.origin)))) throw Error('host');
    const root = github ? 'https://api.github.com/repos/' + r.project : r.origin + '/api/v4/projects/' + encodeURIComponent(r.project);
    const get = async (suffix: string) => {
        const headers: Record<string, string> = { Accept: 'application/json' };
        if (token) {
            if (github) headers.Authorization = 'Bearer ' + token;
            else headers['PRIVATE-TOKEN'] = token;
        }
        const res = await fetch(root + suffix, { method: 'GET', signal, headers, redirect: 'error', credentials: 'omit',
            referrerPolicy: 'no-referrer', cache: 'no-store' });
        if (!res.ok) throw Error(res.status === 429 ? 'rate' : [401,403,404].includes(res.status) ? 'access' : 'network');
        return object(await res.json());
    };
    if (r.kind === 'file' && r.path) {
        const path = github ? '/contents/' + r.path : '/repository/files/' + encodeURIComponent(r.path);
        const data = await get(path + '?ref=' + encodeURIComponent(r.id));
        if (data.encoding !== 'base64' || !str(data.content) || str(data.content).length > 1_500_000) throw Error('file');
        const decoded = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(atob(str(data.content)), c => c.charCodeAt(0)));
        if (decoded.includes('\0')) throw Error('file');
        const start = (r.line || 1) - 1;
        const text = decoded.split('\n').slice(start, start + 12).map((l, i) => (start + i + 1) + '  ' + l.slice(0, 220)).join('\n');
        if (!text) throw Error('file');
        return { title: r.path, state: r.id, text };
    }
    let data = await get((r.kind === 'issue' ? '/issues/' : github ? '/pulls/' : '/merge_requests/') + r.id);
    const issueIsPull = github && r.kind === 'issue' && !!data.pull_request;
    if (issueIsPull) data = await get('/pulls/' + r.id);
    let ci = str(object(data.head_pipeline).status);
    const sha = str(object(data.head).sha);
    if (github && /^[0-9a-f]{40}$/i.test(sha)) {
        try {
            const checks = await get('/commits/' + sha + '/check-runs?per_page=100');
            const runs = Array.isArray(checks.check_runs) ? checks.check_runs.map(object) : [];
            if (runs.length) ci = runs.some(run => ['failure','timed_out','cancelled','action_required'].includes(str(run.conclusion)))
                ? 'failed' : runs.some(run => run.status !== 'completed') ? 'running'
                : checks.total_count === runs.length && runs.every(run => ['success','neutral','skipped'].includes(str(run.conclusion))) ? 'passed' : 'unknown';
        } catch { ci = 'unknown'; }
    }
    let reviews: Reviews | undefined;
    if (r.kind === 'pull' || r.kind === 'merge' || issueIsPull) {
        try {
            const path = github ? '/pulls/' + r.id + '/reviews?per_page=100' : '/merge_requests/' + r.id + '/approvals';
            reviews = reviewCounts(github, await get(path));
        } catch { reviews = 'unknown'; }
    }
    const title = str(data.title);
    if (!title || !str(data.state)) throw Error('network');
    const state = str(data.state);
    return { title: title.slice(0, 240), reviews, state: data.merged || data.merged_at ? 'merged'
        : data.draft && ['open', 'opened'].includes(state) ? 'draft' : state,
        updated: str(data.updated_at), ci: ci || undefined };
}
