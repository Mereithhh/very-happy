import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('./toolgroup.css', import.meta.url), 'utf8');

function rule(selector: string): string {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = css.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`));
    expect(match, `missing CSS rule ${selector}`).not.toBeNull();
    return match?.[1] ?? '';
}

describe('toolgroup.css layout contracts', () => {
    it('keeps the group header elapsed/status badge on a single non-shrinking line', () => {
        const elapsed = rule('.tg-elapsed');
        expect(elapsed).toContain('flex: none;');
        expect(elapsed).toContain('white-space: nowrap;');
        expect(rule('.tg-elapsed > svg')).toContain('flex: none;');
    });

    it('lets expanded tool rows shrink to the column width so long commands ellipsize', () => {
        expect(rule('.tg-rows')).toContain('min-width: 0;');
        expect(rule('.tg-row')).toContain('min-width: 0;');
    });

    it('lets .tg-head stretch with its negative inline bleed instead of pinning width: 100%', () => {
        const head = rule('.tg-head');
        expect(head).toContain('min-width: 0;');
        expect(head).not.toMatch(/\bwidth\s*:\s*100%/);
    });
});
