import { describe, expect, it } from 'vitest';
import { OFFICIAL_CATALOG, OfficialInstallRequestSchema, officialManifest, type OfficialPluginId } from './officialPlugins';
import { pluginManifestHash, pluginPrivilegedHash } from './plugins';

describe('official distribution', () => {
    it('pins each manifest, program and repository in the approval', () => {
        for (const pluginId of Object.keys(OFFICIAL_CATALOG) as OfficialPluginId[]) {
            const manifest = officialManifest({ pluginId, repository: pluginId === 'github-pr-watch' ? 'org/repo' : undefined })!;
            expect(manifest.id).toBe(pluginId);
            expect(manifest.official?.digest).toMatch(/^[0-9a-f]{64}$/);
            expect(pluginPrivilegedHash(manifest)).not.toEqual(pluginPrivilegedHash({ ...manifest, official: undefined }));
        }
        const pluginId = 'github-pr-watch';
        const a = officialManifest({ pluginId, repository: 'org/repo' })!;
        const b = officialManifest({ pluginId, repository: 'org/other' })!;
        expect(pluginManifestHash(a)).not.toEqual(pluginManifestHash(b));
        expect(pluginPrivilegedHash(a)).not.toEqual(pluginPrivilegedHash(b));
        for (const repository of [undefined, 'https://github.com/x/y', '-R/r', 'bad/..', 'a/b/c', 'a/ab\n', 'a/b?x', 'a:b/c']) {
            expect(officialManifest({ pluginId, repository })).toBeNull();
        }
        expect(officialManifest({ pluginId: 'hello-board', repository: 'a/b' })).toBeNull();
    });
    it('only takes a fixed catalog selection and explicit nonempty grants', () => {
        const valid = { machineId: 'm', pluginId: 'hello-board', manifestHash: 'a'.repeat(64), grants: ['sidebar'] };
        expect(OfficialInstallRequestSchema.safeParse(valid).success).toBe(true);
        for (const patch of [{ pluginId: 'constructor' }, { pluginId: '../hello' }, { env: {} }, { command: 'run' }, { port: 80 }, { grants: [] }]) {
            expect(OfficialInstallRequestSchema.safeParse({ ...valid, ...patch }).success).toBe(false);
        }
    });
});
