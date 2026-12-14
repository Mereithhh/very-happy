// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { LookupSetting, useCodeLookup } from './CodeLookup';
import { hasPickedMention } from '../orgs/roomDrafts';

it('keeps the target tied to the actual selected name', () => {
    expect(hasPickedMention('@GitHub hi', { kind: 'agent', id: 'bot', handle: 'github', displayName: 'Demo' })).toBe(true);
    expect(hasPickedMention('@GitHub-bot hi', { kind: 'agent', id: 'bot', handle: 'github', displayName: 'Demo' })).toBe(false);
    expect(hasPickedMention('@Test Person hi', { kind: 'human', id: 'user', handle: 'test', displayName: 'Test Person' })).toBe(true);
});

it('uses private lookups only on demand and clears sensitive results across viewers, errors and opt-out', async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const request = vi.fn().mockResolvedValueOnce(Response.json({ title: 'Private ticket', state: 'opened' }))
        .mockResolvedValueOnce(Response.json({ approved_by: [], approvals_left: 2 }))
        .mockResolvedValueOnce(new Response(null, { status: 404 }));
    vi.stubGlobal('fetch', request);
    function Panel({ viewer, text = '@GitLab g/a!42' }: { viewer: string; text?: string }) {
        const lookup = useCodeLookup(text, true, viewer, 'one', () => {});
        return <><LookupSetting account={viewer} zh />{lookup.panel}</>;
    }
    const click = (text: string) => act(async () => { [...host.querySelectorAll('button')].find(b => b.textContent === text)!.click(); });
    try {
        await act(async () => root.render(<Panel viewer="alpha" />));
        expect(request).not.toHaveBeenCalled();
        expect(host.textContent).not.toContain('连接私库');
        const site = host.querySelector<HTMLInputElement>('[data-code-lookup] [placeholder="https://gitlab.example.com"]')!;
        site.value = 'https://team.example.com';
        await act(async () => { host.querySelector<HTMLButtonElement>('[data-code-lookup] details button')!.click(); });
        expect(request).not.toHaveBeenCalled();
        await click('连接私库');
        host.querySelector<HTMLInputElement>('[type=password]')!.value = 'fixture';
        await click('查询');
        expect(host.textContent).toContain('Private ticket');
        expect(host.textContent).toContain('还需批准 2');
        expect(request.mock.calls[1][0]).toMatch(/\/approvals$/);
        expect(request.mock.calls[0][0]).toBe('https://team.example.com/api/v4/projects/g%2Fa/merge_requests/42');
        expect(request.mock.calls[1][1].headers['PRIVATE-TOKEN']).toBe('fixture');
        expect(JSON.stringify(localStorage)).not.toContain('fixture');
        await act(async () => root.render(<Panel viewer="beta" />));
        expect(host.textContent).not.toContain('Private ticket');
        expect(host.textContent).not.toContain('team.example.com');
        await click('使用 GitLab.com');
        await click('查询');
        expect(request.mock.calls[2][0]).toMatch(/^https:\/\/gitlab\.com\//);
        expect(request.mock.calls[2][1].headers['PRIVATE-TOKEN']).toBeUndefined();
        expect(host.textContent).not.toContain('还需批准 2');
        expect(host.textContent).toContain('无法读取');
        await act(async () => host.querySelector<HTMLInputElement>('[type=checkbox]')!.click());
        expect(host.textContent).toContain('查询已关闭');
        expect(host.querySelector('[type=password]')).toBeNull();
        await act(async () => root.render(<Panel viewer="beta" text="https://gitlab.com/g/a/-/issues/42" />));
        expect(host.querySelector('[data-code-lookup]')).toBeNull();
        expect(request).toHaveBeenCalledTimes(3);
    } finally {
        await act(async () => root.unmount());
        vi.unstubAllGlobals();
        localStorage.clear();
        host.remove();
    }
});
