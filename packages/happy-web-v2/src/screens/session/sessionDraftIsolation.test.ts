import { composerDraftWriter } from '@/app/draftFlush';
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

const detail = readFileSync(new URL('./SessionDetailScreen.tsx', import.meta.url), 'utf8');
const input = readFileSync(new URL('./AgentInput.tsx', import.meta.url), 'utf8');

describe('session composer draft isolation', () => {
    it('remounts the composer when the route switches sessions', () => {
        // B-516: keyed by the pending alias — the only id change without a
        // remount is a pending id -> its own real id (behaviour: pendingSessions.test.ts).
        expect(detail).toContain('key={composerKey(id, pendingSessions.aliasOf)}');
        expect(detail).toContain('sessionId={id}');
    });

    it('flushes a sub-debounce draft when that composer unmounts', () => {
        expect(input).toContain('useEffect(() => () => {\n        flushDraft();');
        expect(input).toContain('saveDraft(sessionId, next);');
        expect(input).toContain('codeQuery(draftRef.current, !lookupEnabled.current)');
    });

    it('an idle tab never clears an edited draft, including after another tab saves', () => {
        const write = vi.fn();
        const idle = composerDraftWriter('session', '', write);
        const active = composerDraftWriter('session', '', write);
        active('session', 'last character');
        idle('session', '');
        active('session', 'last character');
        expect(write.mock.calls).toEqual([['session', 'last character']]);
    });

    it('saves on pending-id promotion and accepts the same text again after sending', () => {
        const write = vi.fn();
        const save = composerDraftWriter('pending', 'text', write);
        save('real', 'text');
        save('real', '', true);
        save('real', 'text');
        expect(write.mock.calls).toEqual([['real', 'text'], ['real', null], ['real', 'text']]);
    });
});
