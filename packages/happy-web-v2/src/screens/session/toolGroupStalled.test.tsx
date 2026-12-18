import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { beforeAll, describe, expect, it } from 'vitest';
import type { ToolCallMessage } from '@/sync/typesMessage';
import { installBrowserTestGlobals } from '@/testing/browserTestGlobals';

/**
 * B-295 behaviour, not source text: a tool call whose wrapper died keeps
 * `state: 'running'` forever, and the group used to render it as a live,
 * ticking, phosphor-teal run — "耗时 2094 分钟" on a session that had been
 * restarted a day earlier.
 *
 * `ToolGroupView` is imported lazily so the browser globals exist first —
 * see `@/testing/browserTestGlobals`.
 */
let ToolGroupView: typeof import('./ToolGroupView').ToolGroupView;

beforeAll(async () => {
    installBrowserTestGlobals();
    ({ ToolGroupView } = await import('./ToolGroupView'));
});

function runningTool(id: string, name: string): ToolCallMessage {
    return {
        kind: 'tool-call',
        id,
        localId: null,
        createdAt: 1_700_000_000_000,
        children: [],
        tool: {
            name,
            state: 'running',
            input: {},
            createdAt: 1_700_000_000_000,
            startedAt: 1_700_000_000_000,
            completedAt: null,
            description: null,
        },
    };
}

function render(node: React.ReactNode): string {
    return renderToStaticMarkup(<MemoryRouter>{node}</MemoryRouter>);
}

describe('ToolGroupView stalled state', () => {
    const tools = [runningTool('t1', 'Bash'), runningTool('t2', 'Read')];

    it('a live group keeps the running accent and the elapsed timer', () => {
        const html = render(<ToolGroupView tools={tools} />);
        expect(html).toContain('tg--running');
        expect(html).toContain('tg-elapsed--live');
        expect(html).not.toContain('tg--stalled');
        expect(html).not.toContain('Unfinished');
    });

    it('a stalled group drops the accent and the timer, and says unfinished', () => {
        const html = render(<ToolGroupView tools={tools} stalled />);
        expect(html).toContain('tg--stalled');
        expect(html).toContain('Unfinished');
        expect(html).not.toContain('tg--running');
        expect(html).not.toContain('tg-elapsed--live');
    });

    it('a single stalled tool row loses its pulse too', () => {
        const live = render(<ToolGroupView tools={[tools[0]]} />);
        const stalled = render(<ToolGroupView tools={[tools[0]]} stalled />);
        expect(live).toContain('tg--running');
        expect(stalled).toContain('tg--stalled');
        expect(stalled).toContain('tg-tool-stalled');
        expect(stalled).not.toContain('tg--running');
        // the pulse is the phosphor-teal "live" accent — it must be gone
        expect(live).toContain('vh-dot--pulse');
        expect(stalled).not.toContain('vh-dot--pulse');
    });

    it('completed tools are untouched by the flag', () => {
        const done: ToolCallMessage = {
            ...tools[0],
            tool: { ...tools[0].tool, state: 'completed', completedAt: 1_700_000_000_100 },
        };
        expect(render(<ToolGroupView tools={[done]} stalled />)).not.toContain('tg--stalled');
    });

    it('B-1091: backgrounded running tool shows Background badge and defaults collapsed inside turn activity', () => {
        const bgIds = new Set(['t1']);
        const collapsed = render(<ToolGroupView tools={[tools[0]]} collapseCompleted backgroundToolIds={bgIds} />);
        const foreground = render(<ToolGroupView tools={[tools[0]]} collapseCompleted />);
        expect(collapsed).toContain('tg-tool-background');
        expect(collapsed).toContain('aria-expanded="false"');
        expect(foreground).not.toContain('tg-tool-background');
        expect(foreground).toContain('aria-expanded="true"');
    });
});
