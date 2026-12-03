/**
 * B-1022: a hand-set title (summary.source === 'user') blocks agent / auto titles.
 * Source assertions verified with scripts/dev/mutation-check.mjs.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { shouldApplyAgentTitle, titleLockedToolText, userLockedTitle } from './titleLock';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8').replace(/^\s*\/\/.*$/gm, '');

describe('B-1022 manual title lock', () => {
    it('only a summary stamped source "user" locks the title', () => {
        expect(shouldApplyAgentTitle(null)).toBe(true);
        expect(shouldApplyAgentTitle({})).toBe(true);
        expect(shouldApplyAgentTitle({ summary: { text: 'agent', updatedAt: 1 } })).toBe(true);
        expect(shouldApplyAgentTitle({ summary: { text: 'x', updatedAt: 1, source: 'agent' } })).toBe(true);
        expect(shouldApplyAgentTitle({ summary: { text: '主线', updatedAt: 1, source: 'user' } })).toBe(false);
        expect(userLockedTitle({ summary: { text: '主线', updatedAt: 1, source: 'user' } })).toBe('主线');
    });

    it('the refusal names the kept title and tells the model not to retry', () => {
        const text = titleLockedToolText('主线');
        expect(text).toContain('Title not changed');
        expect(text).toContain('"主线"');
        expect(text).toContain('do not call change_title again');
    });

    it('change_title checks the lock before writing and answers with the refusal (not an error)', () => {
        const source = read('../claude/utils/startHappyServer.ts');
        expect(source).toContain('const lockedTitle = userLockedTitle(client.getMetadata());\n                if (lockedTitle !== null) return { success: false, lockedTitle };');
        expect(source).toContain("return { content: [{ type: 'text', text: titleLockedToolText(response.lockedTitle) }], isError: false };");
    });

    it('every agent title goes through the guarded funnel', () => {
        const source = read('./apiSession.ts');
        expect(source).toContain("if (body.type === 'summary' && 'summary' in body && 'leafUuid' in body) {\n            this.applyAgentTitle(body.summary);");
        expect(source).toContain('if (!shouldApplyAgentTitle(metadata)) {');
    });
});
