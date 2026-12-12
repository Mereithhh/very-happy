// @vitest-environment happy-dom
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { cloneExamples, officialPlugins, PluginDirectory } from './PluginDirectory';

describe('Official plugin directory', () => {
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
