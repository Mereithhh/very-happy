// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { TaskCompletionDialog } from './TaskCompletionDialog';

vi.mock('@/i18n/useTranslation', () => ({ useTranslation: () => ({ t: (k: string) => k, lang: 'en' }) }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let cleanup: () => void;
afterEach(() => { cleanup?.(); });

function mount() {
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  cleanup = () => { act(() => root.unmount()); host.remove(); };
  const archive = vi.fn(async (_id: string) => {});
  const finish = vi.fn();
  const cancel = vi.fn();
  const sessions = ['one', 'two'].map(key => ({ key, title: key }));
  act(() => root.render(<TaskCompletionDialog title="Release" sessions={sessions}
    archive={archive} onComplete={finish} onClose={cancel} />));
  const click = async (selector: string) => {
    await act(async () => { document.querySelector<HTMLElement>(selector)!.click(); });
  };
  return { archive, finish, cancel, click, submit: () => click('.bd-modal-actions button:last-child') };
}

it('keeps every session running by default', async () => {
  const ui = mount();
  await ui.submit();
  expect(ui.archive).not.toHaveBeenCalled();
  expect(ui.finish).toHaveBeenCalledWith(0);
});

it('cancel does not finish the task or archive any session', async () => {
  const ui = mount();
  await ui.click('input[type=checkbox]');
  const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
  document.querySelector('.bd-modal-actions button:last-child')!.dispatchEvent(enter);
  expect(enter.defaultPrevented).toBe(true);
  await ui.click('.bd-modal-actions button:first-child');
  expect(ui.cancel).toHaveBeenCalled();
  expect(ui.archive).not.toHaveBeenCalled();
  expect(ui.finish).not.toHaveBeenCalled();
});

it('keeps the task open after a partial failure and retries only the failed session', async () => {
  const ui = mount();
  ui.archive.mockRejectedValueOnce(new Error('offline'));
  await ui.click('input[type=checkbox]');
  await ui.submit();
  expect(ui.finish).not.toHaveBeenCalled();
  expect(document.querySelector('[role=alert]')).toBeTruthy();
  expect(document.querySelector('.bd-finish-sessions')?.textContent).toBe('one');
  await ui.submit();
  expect(ui.archive.mock.calls.flat()).toEqual(['one', 'two', 'one']);
  expect(ui.finish).toHaveBeenCalledWith(2);
});
