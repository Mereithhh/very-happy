import { afterEach, describe, expect, it, vi } from 'vitest';
import { codeQuery, gitLabOrigin, loadPreview } from './reference';

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
describe('private platform lookups', () => {
    it('keeps file mentions, ordinary people, emails and fenced examples intact', () => {
        for (const text of ['@README.md', '@github-bot', '@github.ts', '@hub', 'qa@github.com', '`@GitHub org/repo#71`', '```\n@GitLab a/b!12\n```']) {
            expect(codeQuery(text)).toBeNull();
        }
    });
    it('recognizes a provider at the beginning or in a sentence and strips tracking data', () => {
        expect(codeQuery('请看，@GitHub demo/repo#12')?.reference).toMatchObject({ kind: 'issue', id: '12' });
        expect(codeQuery('https://github.com/a/b/pull/7?tab=checks#issuecomment-7')?.reference?.url).toBe('https://github.com/a/b/pull/7');
        expect(codeQuery('@GitLab dev/svc/client!31', false, '')?.reference).toBeUndefined();
        expect(codeQuery('@GitLab dev/svc/client!31', false, 'https://gitlab.com')?.reference).toMatchObject({ kind: 'merge', project: 'dev/svc/client' });
        expect(codeQuery('@github https://gitlab.com/a/b/-/issues/3')?.reference).toBeUndefined();
        expect(codeQuery('https://gitlab.example.invalid/a/b/-/merge_requests/2')?.unsupported).toBe(true);
        expect(codeQuery('https://a@github.com/x/y/issues/3')?.reference).toBeUndefined();
    });
    it('rejects paths, embedded credentials and insecure or local addresses', () => {
        expect(gitLabOrigin('https://Git.EXAMPLE.com:9443/')).toBe('https://git.example.com:9443');
        for (const bad of ['http://git.example.com', 'https://user@git.example.com', 'https://git.example.com/team',
            'https://git.example.com?code=a', 'https://127.0.0.1', 'https://localhost', 'https://github.com']) {
            expect(gitLabOrigin(bad)).toBe('');
        }
    });
    it('uses the configured GitLab instance, personal authorization and an encoded project path', async () => {
        vi.stubEnv('VITE_VH_GITLAB_ORIGIN', 'https://lab.example.invalid');
        vi.resetModules();
        const local = await import('./reference');
        const fetch = vi.fn().mockResolvedValueOnce(Response.json({ title: 'Delivery', state: 'opened', head_pipeline: { status: 'running' } }))
            .mockResolvedValueOnce(Response.json({ approved_by: [{ user: { id: 1 } }], approvals_left: 1 }));
        vi.stubGlobal('fetch', fetch);
        const ref = local.codeQuery('@gitlab demo/group/repo!41')!.reference!;
        const result = await local.loadPreview(ref, 'sample-only', new AbortController().signal);
        expect(result).toMatchObject({ title: 'Delivery', ci: 'running', reviews: { approved: 1, remaining: 1 } });
        expect(fetch.mock.calls[1][0]).toBe('https://lab.example.invalid/api/v4/projects/demo%2Fgroup%2Frepo/merge_requests/41/approvals');
        expect(fetch).toHaveBeenCalledWith('https://lab.example.invalid/api/v4/projects/demo%2Fgroup%2Frepo/merge_requests/41',
            expect.objectContaining({ method: 'GET', credentials: 'omit', cache: 'no-store', redirect: 'error',
                headers: expect.objectContaining({ 'PRIVATE-TOKEN': 'sample-only' }) }));
        await expect(local.loadPreview({ ...ref, origin: 'https://unrelated.example.invalid' }, 'sample-only', new AbortController().signal)).rejects.toThrow('host');
        expect(fetch).toHaveBeenCalledTimes(2);
    });
    it('resolves pull requests and reports CI only if the checks API confirms it', async () => {
        const fetch = vi.fn().mockResolvedValueOnce(Response.json({ pull_request: {} }))
            .mockResolvedValueOnce(Response.json({ title: 'Date fix', merged: true, state: 'closed', head: { sha: 'a'.repeat(40) } }))
            .mockResolvedValueOnce(Response.json({ total_count: 1, check_runs: [{ status: 'completed', conclusion: 'success' }] }))
            .mockResolvedValueOnce(Response.json([
                { user: { id: 1 }, state: 'CHANGES_REQUESTED' }, { user: { id: 1 }, state: 'APPROVED' },
                { user: { id: 2 }, state: 'APPROVED' }, { user: { id: 2 }, state: 'DISMISSED' },
                { user: { id: 3 }, state: 'CHANGES_REQUESTED' }, { user: { id: 3 }, state: 'COMMENTED' },
            ]));
        vi.stubGlobal('fetch', fetch);
        const result = await loadPreview(codeQuery('@github a/b#1')!.reference!, '', new AbortController().signal);
        expect(result).toMatchObject({ title: 'Date fix', state: 'merged', ci: 'passed', reviews: { approved: 1, changes: 1 } });
        expect(fetch.mock.calls[3][0]).toBe('https://api.github.com/repos/a/b/pulls/1/reviews?per_page=100');
        expect(fetch.mock.calls.every(([, options]) => !options.headers.Authorization && !options.headers['PRIVATE-TOKEN'])).toBe(true);
    });
    it('does not label inaccessible or truncated review history as approved', async () => {
        for (const response of [new Response(null, { status: 403 }), Response.json(Array(100).fill({ user: { id: 1 }, state: 'APPROVED' }))]) {
            vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ title: 'Open', state: 'open' })).mockResolvedValueOnce(response));
            const result = await loadPreview(codeQuery('https://github.com/a/b/pull/2')!.reference!, '', new AbortController().signal);
            expect(result).toMatchObject({ state: 'open', reviews: 'unknown' });
        }
    });
    it('bounds file previews and hides whether an inaccessible resource exists', async () => {
        const fetch = vi.fn().mockResolvedValueOnce(Response.json({ encoding: 'base64', content: btoa('header\nvisible') }))
            .mockResolvedValueOnce(new Response(null, { status: 404 })).mockResolvedValueOnce(new Response(null, { status: 403 }));
        vi.stubGlobal('fetch', fetch);
        const ref = codeQuery('https://github.com/a/b/blob/main/index.ts#L2')!.reference!;
        const signal = new AbortController().signal;
        expect((await loadPreview(ref, '', signal)).text).toBe('2  visible');
        for (let i = 0; i < 2; i++) await expect(loadPreview(ref, '', signal)).rejects.toThrow('access');
    });
});
