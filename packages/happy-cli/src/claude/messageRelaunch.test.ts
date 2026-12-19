import { describe, expect, it } from 'vitest';
import { isolateRequiresRelaunch, promptText } from './messageRelaunch';

describe('isolateRequiresRelaunch (C-692)', () => {
    it('keeps /compact on the live Query (including instructions and full-width slash)', () => {
        expect(isolateRequiresRelaunch('/compact')).toBe(false);
        expect(isolateRequiresRelaunch('/compact 保留测试结论')).toBe(false);
        expect(isolateRequiresRelaunch('／compact')).toBe(false);
        expect(isolateRequiresRelaunch([{ type: 'text', text: '/compact' }])).toBe(false);
    });

    it('still relaunches for /clear and ordinary isolated messages', () => {
        expect(isolateRequiresRelaunch('/clear')).toBe(true);
        expect(isolateRequiresRelaunch('please /compact')).toBe(true);
        expect(isolateRequiresRelaunch('a normal message')).toBe(true);
    });

    it('reads the first text block of a block-array prompt', () => {
        expect(promptText([{ type: 'image' }, { type: 'text', text: '/compact' }])).toBe('/compact');
        expect(promptText([{ type: 'image' }])).toBe('');
        expect(promptText('/compact')).toBe('/compact');
    });
});
