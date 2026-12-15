import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { installSwUpdateReload } from './swUpdateReload';

function container() {
  const listeners: Array<() => void> = [];
  return {
    addEventListener: (type: string, listener: () => void) => { if (type === 'controllerchange') listeners.push(listener); },
    fire: () => listeners.forEach((l) => l()),
  };
}

describe('B-823 reload onto the new shell when a new worker takes over', () => {
  it('a page controlled at boot requests one guarded navigation', () => {
    const c = container();
    const order: string[] = [];
    installSwUpdateReload({ container: c as never, controlledAtBoot: true, defer: () => false, onDeferred: vi.fn(), reload: () => order.push('reload') });
    c.fire();
    c.fire();
    expect(order).toEqual(['reload']);
  });

  it('a first visit (no controller at boot: clients.claim adopts the page) never reloads', () => {
    const c = container();
    const reload = vi.fn();
    installSwUpdateReload({ container: c as never, controlledAtBoot: false, defer: () => false, onDeferred: vi.fn(), reload });
    c.fire();
    expect(reload).not.toHaveBeenCalled();
  });

  it('no service worker support: nothing to install', () => {
    expect(() => installSwUpdateReload({ container: undefined, controlledAtBoot: false, defer: () => false, onDeferred: vi.fn(), reload: vi.fn() })).not.toThrow();
  });

  it('main.tsx wires it with the boot controller and the update-reload preparation', () => {
    const main = readFileSync(resolve(__dirname, '../main.tsx'), 'utf8');
    expect(main).toContain('controlledAtBoot: Boolean(navigator.serviceWorker?.controller),');
    expect(main).toContain('reload: reloadForUpdate,');
    expect(main).toContain('onDeferred: checkForUpdateAfterReconnect');
  });
});

it('does not navigate away from an unsent first message when a worker claims the page', () => {
  const c = container();
  const reload = vi.fn();
  const offer = vi.fn();
  installSwUpdateReload({ container: c as never, controlledAtBoot: true, reload,
    defer: () => true, onDeferred: offer });
  c.fire();
  expect(reload).not.toHaveBeenCalled();
  expect(offer).toHaveBeenCalledOnce();
});
