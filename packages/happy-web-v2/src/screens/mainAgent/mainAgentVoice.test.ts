import { describe, expect, it } from 'vitest';
import { mergeTranscript, micErrorKind } from './mainAgentVoice';

describe('mergeTranscript (B-993)', () => {
    it('fills an empty draft with the trimmed transcript', () => {
        expect(mergeTranscript('', '  check the build  ')).toBe('check the build');
        expect(mergeTranscript('   ', 'hi')).toBe('hi');
    });
    it('joins Latin words with one space, and nothing after existing whitespace', () => {
        expect(mergeTranscript('look at', 'the logs')).toBe('look at the logs');
        expect(mergeTranscript('look at\n', 'the logs')).toBe('look at\nthe logs');
    });
    it('adds no space around CJK text', () => {
        expect(mergeTranscript('帮我看看', '昨晚的自动化')).toBe('帮我看看昨晚的自动化');
        expect(mergeTranscript('check', '构建')).toBe('check构建');
        expect(mergeTranscript('看一下，', 'ok')).toBe('看一下，ok');
    });
    it('leaves the draft alone for an empty transcript', () => {
        expect(mergeTranscript('draft', '   ')).toBe('draft');
    });
});

describe('micErrorKind (B-993)', () => {
    it('reads a refused permission as denied', () => {
        expect(micErrorKind(new DOMException('no', 'NotAllowedError'))).toBe('denied');
        expect(micErrorKind({ name: 'SecurityError' })).toBe('denied');
    });
    it('reads anything else as unavailable', () => {
        expect(micErrorKind(new DOMException('none', 'NotFoundError'))).toBe('unavailable');
        expect(micErrorKind(undefined)).toBe('unavailable');
        expect(micErrorKind('boom')).toBe('unavailable');
    });
});
