// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ModeMenu } from './ModeMenu';

describe('B-1063 ModeMenu inline new-session default footer', () => {
    let host: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        host = document.createElement('div');
        document.body.append(host);
        root = createRoot(host);
    });

    afterEach(() => {
        act(() => root.unmount());
        host.remove();
    });

    it('renders the scope note and set-default footer action inside the permission dropdown', () => {
        const onChange = vi.fn();
        const onSetDefault = vi.fn();
        act(() => {
            root.render(
                <ModeMenu
                    label="Permission"
                    options={[
                        { key: 'plan', name: 'Plan mode' },
                        { key: 'bypassPermissions', name: 'Auto-approve' },
                    ]}
                    value="plan"
                    onChange={onChange}
                    footer={{
                        note: 'Applies to this session only',
                        action: { label: 'Use for new sessions…', onSelect: onSetDefault },
                    }}
                />,
            );
        });

        const trigger = host.querySelector<HTMLButtonElement>('.mm-trigger')!;
        expect(trigger.textContent).toContain('Plan mode');

        // TouchSafeDropdownTrigger opens on pointerdown with mouse
        act(() => {
            trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse', button: 0 }));
            trigger.click();
        });

        const footerNote = document.querySelector('.mm-footer-note');
        expect(footerNote?.textContent).toBe('Applies to this session only');
        const actionItem = document.querySelector<HTMLElement>('.mm-footer-action')!;
        expect(actionItem).not.toBeNull();
        expect(actionItem.textContent).toBe('Use for new sessions…');

        act(() => {
            actionItem.click();
        });
        expect(onSetDefault).toHaveBeenCalledOnce();
    });
});
