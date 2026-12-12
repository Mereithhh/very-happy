import { z } from 'zod';
import { OFFICIAL_CATALOG } from './officialCatalog';
import { PluginManifestSchema, PLUGIN_PERMISSIONS, type PluginManifest } from './plugins';

export { OFFICIAL_CATALOG };
export type OfficialPluginId = keyof typeof OFFICIAL_CATALOG;
export function isOfficialPluginId(value: unknown): value is OfficialPluginId {
    return typeof value === 'string' && Object.prototype.hasOwnProperty.call(OFFICIAL_CATALOG, value);
}

// A github.com repository slug, never a file path, URL, host, or command flag.
export const OfficialRepository = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/[a-zA-Z0-9_.-]{1,100}$/)
    .refine(value => !['.', '..'].includes(value.split('/')[1]));
export const OfficialSelectionSchema = z.object({
    pluginId: z.custom<OfficialPluginId>(isOfficialPluginId),
    repository: OfficialRepository.optional(),
}).strict();
export type OfficialSelection = z.infer<typeof OfficialSelectionSchema>;
export const OfficialInstallRequestSchema = OfficialSelectionSchema.extend({
    machineId: z.string().min(1).max(128),
    grants: z.array(z.enum(PLUGIN_PERMISSIONS)).min(1).max(PLUGIN_PERMISSIONS.length),
    manifestHash: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
export type OfficialInstallRequest = z.infer<typeof OfficialInstallRequestSchema>;

/** Both the human approval and the daemon verify this exact parsed manifest. */
export function officialManifest({ pluginId, repository }: OfficialSelection): PluginManifest | null {
    if (!isOfficialPluginId(pluginId)) return null;
    if (pluginId === 'github-pr-watch' ? !OfficialRepository.safeParse(repository).success : repository !== undefined) return null;
    const { manifest, digest } = OFFICIAL_CATALOG[pluginId];
    return PluginManifestSchema.parse({ ...manifest, official: { digest, ...(repository ? { repository } : {}) } });
}
