import { expect, it } from 'vitest';
import { canInlineMainAgentBriefing } from './mainAgentPageLayout';

it.each([
    [390, false, false],
    [880, false, false],
    [0, true, false],
    [879.99, true, false],
    [880, true, true],
    [1024, true, true],
    [1280, true, true],
    [1920, true, true],
])('for a %dpx container (desktop %s), inlines the briefing: %s', (width, desktop, inline) => {
    expect(canInlineMainAgentBriefing(width, desktop)).toBe(inline);
});
