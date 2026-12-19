import { describe, expect, it } from 'vitest';
import { backgroundRelaunchNotice, isolateRequiresRelaunch, promptText, shouldRelaunchForMessage } from './messageRelaunch';

describe('messageRelaunch', () => {
    it('extracts plain text from string and block prompts', () => {
        expect(promptText('/compact')).toBe('/compact');
        expect(promptText([{ type: 'image' }, { type: 'text', text: '/compact keep plan' }])).toBe('/compact keep plan');
        expect(promptText([{ type: 'image' }])).toBe('');
    });

    it('keeps /compact in place on the live Query while /clear still relaunches', () => {
        expect(isolateRequiresRelaunch('/compact')).toBe(false);
        expect(isolateRequiresRelaunch('/compact focus on errors')).toBe(false);
        expect(isolateRequiresRelaunch('／compact')).toBe(false);
        expect(isolateRequiresRelaunch('/clear')).toBe(true);
        expect(isolateRequiresRelaunch('hello')).toBe(true);
    });

    it('never relaunches for /compact even when mode hash drifted', () => {
        expect(shouldRelaunchForMessage(true, '/compact')).toBe(false);
        expect(shouldRelaunchForMessage(true, '/clear')).toBe(true);
        expect(shouldRelaunchForMessage(true, 'hello')).toBe(true);
        expect(shouldRelaunchForMessage(false, 'hello')).toBe(false);
    });

    it('formats a clear waiting notice when a real relaunch hits active background tasks', () => {
        expect(backgroundRelaunchNotice(0)).toBeNull();
        expect(backgroundRelaunchNotice(1)).toBe('Waiting for 1 running background task to finish before restarting the session.');
        expect(backgroundRelaunchNotice(3)).toBe('Waiting for 3 running background tasks to finish before restarting the session.');
    });
});
