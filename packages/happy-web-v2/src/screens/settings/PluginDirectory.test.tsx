// @vitest-environment happy-dom
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { officialManifest, pluginManifestHash } from '@slopus/happy-wire';
import { apiSocket } from '@/sync/apiSocket';
import { installOfficialPlugin } from '@/sync/apiPlugins';
import type { Machine } from '@/sync/storageTypes';
import { describe, expect, it, vi } from 'vitest';
import { cloneExamples, officialPlugins, PluginDirectory } from './PluginDirectory';

vi.mock('@/sync/apiSocket', () => ({ apiSocket: { machineRPC: vi.fn() } }));
vi.mock('@/sync/apiPlugins', () => ({ installOfficialPlugin: vi.fn() }));
vi.mock('@/sync/pluginStore', () => ({ applyInstall: vi.fn(), loadPluginInstalls: vi.fn() }));

describe('Official plugin directory', () => {
  it('checks machine support, prevents writes after a failed check and opens the approved install once', async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    const host = document.createElement('div');
    const root = createRoot(host);
    const open = vi.fn();
    const machine = { id: 'm', active: true, metadata: { host: 'my machine', officialPluginsVersion: 1 } } as Machine;
    const render = (m: Machine) => act(async () => root.render(<PluginDirectory machines={[m]} openInstall={open} />));
    const button = () => host.querySelector<HTMLButtonElement>('.plg-install > button')!;
    try {
      await render({ ...machine, active: false });
      await act(async () => host.querySelectorAll<HTMLButtonElement>('.plg-example > button')[3].click());
      expect(button().disabled).toBe(true);
      await render({ ...machine, metadata: null });
      expect(button().disabled).toBe(true);
      await render({ ...machine, legacyKey: true });
      expect(button().disabled).toBe(true);
      await render(machine);
      expect(host.textContent).toContain('v0.1.0');
      await render({ ...machine, metadata: { ...machine.metadata!, officialPluginsVersion: 2 } });
      expect(host.textContent).toContain('v0.2.0');
      expect(button().disabled).toBe(false);
      vi.mocked(apiSocket.machineRPC).mockResolvedValueOnce({ ok: false, error: 'port_busy' });
      await act(async () => button().click());
      expect(host.querySelector('[role=alert]')?.textContent).toContain('port');
      expect(installOfficialPlugin).not.toHaveBeenCalled();
      vi.mocked(apiSocket.machineRPC).mockResolvedValueOnce({ ok: true });
      vi.mocked(installOfficialPlugin).mockResolvedValueOnce({ id: 'approved' } as Awaited<ReturnType<typeof installOfficialPlugin>>);
      await act(async () => host.querySelectorAll<HTMLInputElement>('.plg-grants input')[3].click());
      await act(async () => button().click());
      expect(installOfficialPlugin).toHaveBeenCalledWith({
        machineId: 'm', pluginId: 'hello-board', manifestHash: pluginManifestHash(officialManifest({ pluginId: 'hello-board' })!),
        grants: ['sidebar', 'panel', 'decisions'],
      });
      expect(open).toHaveBeenCalledExactlyOnceWith({ id: 'approved' });
    } finally { await act(async () => root.unmount()); }
  });

  it('matches the shipped examples and discloses exactly their requested permissions', () => {
    const folder = resolve(process.cwd(), '../../examples/plugins');
    const dirs = readdirSync(folder, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name);
    expect(officialPlugins.map(p => p.id).sort()).toEqual(dirs.sort());
    for (const { id, name, permissions } of officialPlugins) {
      const manifest = JSON.parse(readFileSync(resolve(folder, id, 'vh-plugin.json'), 'utf8'));
      expect({ id, name, permissions }).toEqual({ id: manifest.id, name: manifest.name, permissions: manifest.permissions });
    }
  });

  it('only exposes commands for the selected example, with matching source and registration paths', async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    const host = document.createElement('div');
    const root = createRoot(host);
    try {
      await act(async () => root.render(<PluginDirectory />));
      expect(host.querySelector('code, a')).toBeNull();
      const rows = host.querySelectorAll<HTMLButtonElement>('button[aria-expanded]');
      expect(rows.length).toBe(4);
      for (const [i, { id, permissions }] of officialPlugins.entries()) {
        await act(async () => rows[i].click());
        expect(host.querySelectorAll('[aria-expanded=true]')).toHaveLength(1);
        const panel = host.querySelector('#plg-' + id)!;
        expect(panel.querySelector('a')?.getAttribute('rel')).toContain('noopener');
        expect(panel.querySelector('a')?.href).toContain('/examples/plugins/' + id);
        const commands = Array.from(panel.querySelectorAll('code'), e => e.textContent!);
        expect(commands[0]).toBe(cloneExamples);
        expect(commands[1]).toContain('/' + id + '/server.mjs');
        expect(commands[2]).toMatch(/^very-happy plugin add /);
        expect(commands[2]).toContain('/' + id + '/vh-plugin.json');
        expect(panel.textContent?.includes('Session widget')).toBe(permissions.length === 4);
      }
      await act(async () => rows[3].click());
      expect(host.querySelector('code, a')).toBeNull();
    } finally {
      await act(async () => root.unmount());
    }
  });
});
