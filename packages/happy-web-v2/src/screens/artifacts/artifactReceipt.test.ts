import { describe, expect, it } from 'vitest';
import { formatAgentArtifactCliReceipt } from '@slopus/happy-wire';
import { artifactCardReceipt, isArtifactPublishTool, parseArtifactPublishResult } from './artifactReceipt';

const ID = '0a1b2c3d-1111-4222-8333-444455556666';
const receipt = { artifactId: ID, version: 3, title: 'Weekly board', kind: 'html', sizeBytes: 48_128, url: `/artifacts/${ID}`, created: false, prunedVersions: [] };
const tool = (name: string, input: unknown, result: unknown, state: 'completed' | 'running' | 'error' = 'completed') => ({ name, input, result, state });

describe('B-994 artifact card receipts', () => {
    it('recognises artifact_publish in every runner name shape, only from our servers', () => {
        for (const name of ['mcp__happy__artifact_publish', 'mcp__very-happy__artifact_publish', 'happy__artifact_publish', 'artifact_publish']) {
            expect(isArtifactPublishTool({ name, input: { path: 'a.html' } })).toBe(true);
        }
        expect(isArtifactPublishTool({ name: 'McpTool', input: { server: 'happy', tool: 'artifact_publish' } })).toBe(true);
        expect(isArtifactPublishTool({ name: 'piTool', input: { piTool: 'artifact_publish' } })).toBe(true);
        expect(isArtifactPublishTool({ name: 'mcp__unhappy__artifact_publish', input: {} })).toBe(false);
        expect(isArtifactPublishTool({ name: 'McpTool', input: { server: 'other', tool: 'artifact_publish' } })).toBe(false);
    });

    it('reads structuredContent, a JSON text block, or the model sentence', () => {
        expect(parseArtifactPublishResult({ content: [{ type: 'text', text: 'x' }], structuredContent: receipt })).toMatchObject({ artifactId: ID, version: 3, title: 'Weekly board', sizeBytes: 48_128 });
        expect(parseArtifactPublishResult([{ type: 'text', text: JSON.stringify(receipt) }])).toMatchObject({ artifactId: ID, version: 3 });
        const sentence = `Published "周报 \\"看板\\"" v7 (markdown, 12 KB). Artifact id ${ID}. Only the user can share it.`;
        expect(parseArtifactPublishResult([{ type: 'text', text: sentence }])).toMatchObject({ artifactId: ID, version: 7, kind: 'markdown' });
    });

    it('a failed publish gets no card', () => {
        expect(parseArtifactPublishResult({ isError: true, content: [{ type: 'text', text: 'This Very Happy server does not support artifacts yet.' }] })).toBeNull();
        expect(artifactCardReceipt(tool('mcp__happy__artifact_publish', {}, { structuredContent: receipt }, 'error'))).toBeNull();
        expect(artifactCardReceipt(tool('mcp__happy__artifact_publish', {}, { structuredContent: receipt }, 'running'))).toBeNull();
    });

    it('a shell run whose LAST line is the CLI receipt gets a card (pi / dsh / terminal)', () => {
        const out = `Uploading…\nPublished "Board" v2\n${formatAgentArtifactCliReceipt(ID, 2)}\n`;
        expect(artifactCardReceipt(tool('Bash', { command: 'very-happy artifact publish board.html' }, out))).toEqual({ artifactId: ID, version: 2, source: 'cli' });
        expect(artifactCardReceipt(tool('bash', { rawInput: { command: 'x' } }, { output: out }))).toMatchObject({ artifactId: ID });
        expect(artifactCardReceipt(tool('CodexBash', { command: ['bash', '-lc', 'x'] }, { stdout: out }))).toMatchObject({ version: 2 });
    });

    it('the receipt line anywhere but last, or in a non-shell tool, is not a card', () => {
        const out = `${formatAgentArtifactCliReceipt(ID, 2)}\nthen something else`;
        expect(artifactCardReceipt(tool('Bash', { command: 'cat log' }, out))).toBeNull();
        expect(artifactCardReceipt(tool('Read', { file_path: '/x' }, formatAgentArtifactCliReceipt(ID, 2)))).toBeNull();
    });
});
