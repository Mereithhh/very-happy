import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// B-994 guard: Artifacts v2 lives in new tables and `/v2` routes. The legacy
// `/v1/artifacts` surface is used by an older client and must not change at
// all (Owner 11-29). Every v1 file, or the v1 block inside a shared file, must
// stay byte-identical to main `ac711b784`. If this fails you changed v1:
// revert it and put the change in the v2 code instead. Only update a hash
// when the Owner explicitly approves changing the v1 surface.

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const BASELINE = 'ac711b784';

/** Whole files that are v1-only: [sha256, file]. Hash first so secret scanners do not pair it with a path. */
const V1_FILES: Array<[string, string]> = [
    ['b8fff4074b8a79e0d54f86c8acf3f3b836efa233995eb47d9109c4464e67f2e3', 'packages/happy-server/sources/app/api/routes/artifactsRoutes.ts'],
    ['915d11aa840a82e97a3d1b944e875ac490a91163e045745ffcdf8ac1579b66c2', 'packages/happy-server/sources/app/artifacts/artifactStore.ts'],
    ['192c887a82784fb16871b88197d756609b47b4ee472dd09b5e260e73e852bf85', 'packages/happy-server/sources/app/api/socket/artifactUpdateHandler.ts'],
    ['cf475b55ae1842d4cdb0c350098411f54ac0ea55eaf88fd94021a058e9a72136', 'packages/happy-server/prisma/migrations/20250917052000_add_artefacts/migration.sql'],
    ['eab1a057181bb2eabfb3ee4fb2605d2c051709ed9de361b1d5936023d58e4a36', 'packages/happy-web-v2/src/sync/artifactTypes.ts'],
    ['f32417c62c050f6904eee0f37157d124ca153170d89a8e097ee82cb044770e73', 'packages/happy-web-v2/src/sync/apiArtifacts.ts'],
    ['3ce3fec56c71804513edd23a3edaf5ff5dbbcab803d36ce0b1f09a2bc23b0f54', 'packages/happy-web-v2/src/sync/encryption/artifactEncryption.ts'],
];

/** v1 blocks inside shared files: [sha256, file, anchor text] → hash of the anchor through its balanced `{…}`. */
const V1_BLOCKS: Array<[string, string, string]> = [
    ['ab400e1cc1f8f7fa7fb8cc7ec6933f4c7c89aac68f04a58a859b7252ef31cbfb', 'packages/happy-server/prisma/schema.prisma', 'model Artifact {'],
    ['7b158a76a7c42f7264ab3f31e76366999a5a9573107fee371b5a4c7a6f5d4153', 'packages/happy-server/sources/app/events/eventRouter.ts', 'export function buildNewArtifactUpdate('],
    ['964967fc76d6bc21a8c08f8e61eb75ed9e65cf0dfadb9a177db3a0e31e591720', 'packages/happy-server/sources/app/events/eventRouter.ts', 'export function buildUpdateArtifactUpdate('],
    ['c4ed8fd0643cf7735dbd8cf945a1e391020531b5c45471709aeef43513b8231a', 'packages/happy-server/sources/app/events/eventRouter.ts', 'export function buildDeleteArtifactUpdate('],
    ['e10ea5492ca7d5fef06359d7d2e1541c8b2fc310cf538091c87ff902e8537d55', 'packages/happy-web-v2/src/sync/apiTypes.ts', 'export const ApiNewArtifactSchema = '],
    ['e579a8220d7140cfaba76f22b18bdb4511f4e0f70e95bf1a57b2bb8ec014270a', 'packages/happy-web-v2/src/sync/apiTypes.ts', 'export const ApiUpdateArtifactSchema = '],
    ['5c8f02603e0b91de50c63e30d12b6e2479007c5cd1ddbe4c311137234e4d66b2', 'packages/happy-web-v2/src/sync/apiTypes.ts', 'export const ApiDeleteArtifactSchema = '],
    ['c6fabb3e73a6329a2dfabadf4195e416ae40252bd263104c98af2498d67697c0', 'packages/happy-web-v2/src/sync/sync.ts', 'public fetchArtifactsList = '],
    ['d6b7a04f2cd35f1ff4015676f2e36d8630609a1a165ea8c8e49f1a32f1946e17', 'packages/happy-web-v2/src/sync/sync.ts', 'public async fetchArtifactWithBody('],
    ['5c44313cb9c34d3c3496520ae1554de140fc9d7f3ad75954d47d16ecf69e8739', 'packages/happy-web-v2/src/sync/sync.ts', 'public async createArtifact('],
    ['627f04b269fa1c47aaf217f49350acae819d289d6673b842c0c2e9f637b5de09', 'packages/happy-web-v2/src/sync/sync.ts', 'public async updateArtifact('],
    ['3797d53de2ade841c803401eb00bd5c1639470287d71aa9d38ddc12cfd201e3d', 'packages/happy-web-v2/src/sync/sync.ts', "} else if (updateData.body.t === 'new-artifact') {"],
    ['9813d9bc3ba44264d7b0a0a5d9a8ee6f3df97ea0bd5c3eefc730b35f2b5a9075', 'packages/happy-web-v2/src/sync/sync.ts', "} else if (updateData.body.t === 'update-artifact') {"],
    ['43c765608cf97288a45f05c39d103bd848fbd96e0eee14edaa1bcfd354f15dd2', 'packages/happy-web-v2/src/sync/storage.ts', 'applyArtifacts: (artifacts: DecryptedArtifact[]) => set('],
    ['586bdf634c99e9bfbe4cd733459da8e4f215f966335e7e7bfe5cf8de7788f364', 'packages/happy-web-v2/src/sync/storage.ts', 'addArtifact: (artifact: DecryptedArtifact) => set('],
    ['5a57e6e56ee273076ca127be7e72da894f07dd11bd0f73fbf267835c6171f2b1', 'packages/happy-web-v2/src/sync/storage.ts', 'updateArtifact: (artifact: DecryptedArtifact) => set('],
    ['97ec3c2278f8697b206f16929600d9c0cc97ef0f220b3c1824af8d6bc3ea6e46', 'packages/happy-web-v2/src/sync/storage.ts', 'deleteArtifact: (artifactId: string) => set('],
];

/** v1 spans inside shared files: [sha256, file, start anchor, end anchor] (both unique) → hash of start..end inclusive. */
const V1_SPANS: Array<[string, string, string, string]> = [
    ['009d06f410643caf6e4d871d03cad4508b527df1832ee94917f5047e408e3047', 'packages/happy-server/sources/app/events/eventRouter.ts', "    type: 'new-artifact';", "    type: 'delete-artifact';\n    artifactId: string;"],
];

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const read = (path: string) => readFileSync(resolve(REPO, path), 'utf8');

/** From the anchor to the brace that closes the first `{` at or after it. */
export function extractV1Block(source: string, anchor: string): string | null {
    const start = source.indexOf(anchor);
    if (start < 0 || source.indexOf(anchor, start + 1) >= 0) return null; // missing or ambiguous
    const open = source.indexOf('{', start + (anchor.trimStart().startsWith('}') ? anchor.indexOf('{') : 0));
    if (open < 0) return null;
    let depth = 0;
    for (let i = open; i < source.length; i++) {
        if (source[i] === '{') depth++;
        else if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1);
    }
    return null;
}

export function extractV1Span(source: string, startAnchor: string, endAnchor: string): string | null {
    const start = source.indexOf(startAnchor);
    const end = source.indexOf(endAnchor);
    if (start < 0 || end < start) return null;
    if (source.indexOf(startAnchor, start + 1) >= 0 || source.indexOf(endAnchor, end + 1) >= 0) return null;
    return source.slice(start, end + endAnchor.length);
}

describe(`v1 artifact surface is byte-identical to ${BASELINE}`, () => {
    it.each(V1_FILES)('%s %s', (hash, path) => {
        expect(sha256(read(path))).toBe(hash);
    });

    it.each(V1_BLOCKS)('%s %s :: %s', (hash, path, anchor) => {
        const block = extractV1Block(read(path), anchor);
        expect(block, `anchor not found exactly once: ${anchor}`).not.toBeNull();
        expect(sha256(block!)).toBe(hash);
    });

    it.each(V1_SPANS)('%s %s :: %s … %s', (hash, path, startAnchor, endAnchor) => {
        const span = extractV1Span(read(path), startAnchor, endAnchor);
        expect(span, 'span anchors not found exactly once').not.toBeNull();
        expect(sha256(span!)).toBe(hash);
    });

    it('nothing but Account references the Artifact model (no new columns, no foreign keys into it)', () => {
        const schema = read('packages/happy-server/prisma/schema.prisma');
        const refs = schema.split('\n').filter(line => /\bArtifact\b/.test(line) && !/^\s*\/\//.test(line));
        expect(refs.map(line => line.trim())).toEqual([
            'Artifact            Artifact[]',
            'model Artifact {',
        ]);
    });

    it('the v1 quota and rate env names are untouched', () => {
        const store = read('packages/happy-server/sources/app/artifacts/artifactStore.ts');
        for (const env of ['MAX_ARTIFACTS_PER_ACCOUNT', 'MAX_ARTIFACT_BYTES_PER_ACCOUNT', 'MAX_ARTIFACT_WRITES_PER_ACCOUNT_PER_MINUTE']) {
            expect(store).toContain(`'${env}'`);
        }
        expect(store).toContain("resource: 'artifact'");
    });
});

describe('extractV1Block', () => {
    it('balances nested braces and refuses missing or duplicate anchors', () => {
        expect(extractV1Block('a\nfn x() { if (y) { z } }\nrest', 'fn x(')).toBe('fn x() { if (y) { z } }');
        expect(extractV1Block('} else if (q) { a { b } } tail', '} else if (q) {')).toBe('} else if (q) { a { b } }');
        expect(extractV1Block('fn x() {}', 'fn y(')).toBeNull();
        expect(extractV1Block('fn x() {} fn x() {}', 'fn x(')).toBeNull();
        expect(extractV1Span('a S b E c', 'S', 'E')).toBe('S b E');
        expect(extractV1Span('a E b S c', 'S', 'E')).toBeNull();
    });
});
