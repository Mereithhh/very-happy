// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ContextDocsEditor } from './ContextDocsEditor';
import { orgCopy } from './orgCopy';

const api = vi.hoisted(() => ({
    listContextDocs: vi.fn(), getContextDoc: vi.fn(), putContextDoc: vi.fn(),
}));
vi.mock('@/sync/apiOrgs', () => ({ apiOrgs: api, OrgApiError: class extends Error {} }));
vi.mock('@/i18n/useTranslation', () => ({ useTranslation: () => ({ lang: 'en' }) }));
vi.mock('@/ui', () => ({ Button: 'button', Input: 'input', Spinner: 'span', toast: { success: vi.fn(), error: vi.fn() } }));

const copy = orgCopy('en');
const empty = { slug: 'index', version: 0, title: 'Personal Global Context', content: '' };
let host: HTMLElement;
let root: Root;
const button = (label: string) => [...host.querySelectorAll('button')].find(el => el.textContent?.includes(label));
const mount = (scope: 'personal' | 'org' = 'personal', canEdit = true) => act(async () => {
    root.render(<ContextDocsEditor scope={scope} scopeId="me" heading="Test" description="" canEdit={canEdit} />);
});
async function typeText(value: string) {
    const field = host.querySelector('textarea')!;
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value);
        field.dispatchEvent(new Event('input', { bubbles: true }));
    });
}

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    vi.resetAllMocks();
    api.listContextDocs.mockResolvedValue({ docs: [] });
    api.getContextDoc.mockResolvedValue({ doc: empty });
});
afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
});

describe('personal preference starter', () => {
    it('fills an editable draft, then saves only the edited version with a version check', async () => {
        await mount();
        await act(async () => button(copy.ctxTryExample)!.click());
        expect(host.querySelector('textarea')?.value).toBe(copy.ctxExample);
        expect(document.activeElement).toBe(host.querySelector('textarea'));
        expect(button(copy.ctxTryExample)).toBeUndefined();
        expect(host.textContent).toContain(copy.ctxUnsaved);
        await typeText('my rule');
        expect(api.putContextDoc).not.toHaveBeenCalled();
        api.putContextDoc.mockResolvedValue({ doc: { ...empty, version: 1, content: 'my rule' } });
        await act(async () => button(copy.save)!.click());
        expect(api.putContextDoc).toHaveBeenCalledWith('personal', 'me', 'index', {
            title: empty.title, content: 'my rule', expectedVersion: 0,
        });
        expect(host.textContent).not.toContain(copy.ctxUnsaved);
        expect(host.textContent).toContain('v1');
    });

    it('uses UTF-8 bytes at the first-turn boundary without cutting the draft', async () => {
        await mount();
        const text = '界'.repeat(1365) + 'x';
        await typeText(text);
        expect(host.textContent).not.toContain(copy.ctxTooLong);
        await typeText(text + 'y');
        expect(host.textContent).toContain(copy.ctxTooLong);
        expect(host.querySelector('textarea')?.value).toBe(text + 'y');
    });

    it('never offers a starter over an existing document, even after clearing the draft', async () => {
        api.getContextDoc.mockResolvedValue({ doc: { ...empty, content: 'existing', version: 3 } });
        await mount();
        await typeText('');
        expect(button(copy.ctxTryExample)).toBeUndefined();
    });

    it.each([['org', true], ['personal', false]] as const)('excludes %s when canEdit=%s', async (scope, edit) => {
        await mount(scope, edit);
        expect(button(copy.ctxTryExample)).toBeUndefined();
    });

    it('fails closed on a read error and allows an explicit retry', async () => {
        api.getContextDoc.mockRejectedValueOnce(new Error('offline'));
        await mount();
        expect(button(copy.ctxTryExample)).toBeUndefined();
        expect(host.querySelector('textarea')).toBeNull();
        expect(button(copy.save)).toBeUndefined();
        await act(async () => button('Retry')!.click());
        expect(button(copy.ctxTryExample)).toBeDefined();
    });
});
