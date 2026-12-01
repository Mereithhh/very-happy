// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatAnnotationEditor } from './ChatAnnotationEditor';
import { getAnnotationEditor, openAnnotationEditor } from './chatAnnotationsStore';

vi.mock('@/i18n/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const sessionId = 'sheet-test';
const anchor = { seq: 1, start: 0, quote: 'alpha', prefix: '', suffix: ' beta', excerpt: 'alpha' };

describe('ChatAnnotationEditor sheet', () => {
    let host: HTMLDivElement;
    let root: Root;
    let hit: Element;

    const open = (selection = anchor) => act(() => {
        openAnnotationEditor({ kind: 'new', sessionId, place: null, anchor: selection });
    });
    const backdrop = () => document.querySelector<HTMLElement>('.can-sheet-backdrop')!;
    const textarea = () => document.querySelector<HTMLTextAreaElement>('.can-editor-input')!;
    const pointer = (target: Element, type: string) => act(() => {
        target.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, pointerType: 'touch' }));
    });
    const click = () => act(() => backdrop().click());
    const tapBackdrop = () => {
        hit = backdrop();
        pointer(hit, 'pointerdown');
        pointer(hit, 'pointerup');
        click();
    };

    beforeEach(() => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: true, addEventListener() {}, removeEventListener() {} } as unknown as MediaQueryList);
        vi.spyOn(document, 'elementFromPoint').mockImplementation(() => hit);
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
        act(() => root.render(<ChatAnnotationEditor sessionId={sessionId} />));
        open();
    });

    afterEach(() => {
        act(() => root.unmount());
        openAnnotationEditor(null);
        host.remove();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('waits for click after a press and release on the backdrop', () => {
        hit = backdrop();
        pointer(hit, 'pointerdown');
        expect(getAnnotationEditor()).not.toBeNull();
        pointer(hit, 'pointerup');
        expect(getAnnotationEditor()).not.toBeNull();
        click();
        expect(getAnnotationEditor()).toBeNull();
    });

    it('ignores drags across the sheet boundary, including a captured touch released on the card', () => {
        pointer(textarea(), 'pointerdown');
        hit = backdrop();
        pointer(hit, 'pointerup');
        click();
        expect(getAnnotationEditor()).not.toBeNull();

        pointer(backdrop(), 'pointerdown');
        hit = textarea();
        pointer(backdrop(), 'pointerup'); // the initial target still has implicit pointer capture
        click();
        expect(getAnnotationEditor()).not.toBeNull();
    });

    it('ignores a cancelled touch', () => {
        hit = backdrop();
        pointer(hit, 'pointerdown');
        pointer(hit, 'pointercancel');
        pointer(hit, 'pointerup');
        click();
        expect(getAnnotationEditor()).not.toBeNull();
    });

    it('restores a dismissed draft only for the same selection and clears it on explicit cancellation', () => {
        const field = textarea();
        act(() => {
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, 'draft');
            field.dispatchEvent(new Event('input', { bubbles: true }));
        });
        tapBackdrop();
        expect(getAnnotationEditor()).toBeNull();

        open({ ...anchor, quote: 'alpha beta', excerpt: 'alpha beta' });
        expect(textarea().value).toBe('');
        tapBackdrop();

        open();
        expect(textarea().value).toBe('draft');
        act(() => document.querySelector<HTMLButtonElement>('.can-editor .vh-dialog-close')!.click());
        open();
        expect(textarea().value).toBe('');
    });
});
