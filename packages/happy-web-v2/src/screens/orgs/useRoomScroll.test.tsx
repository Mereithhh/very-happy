// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { useRoomScroll } from './useRoomScroll';

it('keeps the visible card in place when its sibling grows and counts out-of-order arrivals', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    let resize!: () => void;
    vi.stubGlobal('ResizeObserver', class {
        constructor(cb: () => void) { resize = cb; }
        observe() {}
        disconnect() {}
    });
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    let page!: ReturnType<typeof useRoomScroll>['loadingHistory'];
    function Stream({ seq }: { seq: number[] }) {
        const { loadingHistory, contentRef, scrollContainerRef, unseenCount, handleScroll, scrollToBottom } = useRoomScroll(seq.map(n => ({ seq: n })));
        page = loadingHistory;
        return <div ref={scrollContainerRef} onScroll={handleScroll}>
            <div ref={contentRef}><div><span data-agent-work-card="a" /><span data-agent-work-card="b" /></div></div>
            <button onClick={scrollToBottom}>{unseenCount}</button>
        </div>;
    }
    try {
        await act(() => root.render(<Stream seq={[1, 2]} />));
        const el = host.firstElementChild as HTMLDivElement;
        let extra = 0;
        Object.defineProperties(el, { scrollHeight: { value: 900 }, clientHeight: { value: 300 } });
        const row = el.firstElementChild!.firstElementChild!;
        const rect = (from: number, to: number) => new DOMRect(0, from - el.scrollTop, 100, to - from);
        row.getBoundingClientRect = () => rect(0, 480 + extra);
        row.children[0].getBoundingClientRect = () => rect(60, 180 + extra);
        row.children[1].getBoundingClientRect = () => rect(180 + extra, 480 + extra);
        el.scrollTop = 210;
        await act(() => { el.dispatchEvent(new Event('scroll')); });
        extra = 80;
        await act(() => resize());
        expect(el.scrollTop).toBe(290);
        await act(() => root.render(<Stream seq={[1, 2, 4]} />));
        await act(() => root.render(<Stream seq={[1, 2, 3, 4]} />));
        expect(el.scrollTop).toBe(290);
        expect(el.textContent).toBe('2');
        await act(() => root.render(<Stream seq={[1, 2, 3, 4, 6]} />));
        page({ messages: [{ seq: 5 }] } as Parameters<typeof page>[0]);
        await act(() => root.render(<Stream seq={[1, 2, 3, 4, 5, 6]} />));
        expect(el.textContent).toBe('3');
        await act(() => el.querySelector('button')!.click());
        expect(el.textContent).toBe('0');
    } finally {
        await act(() => root.unmount());
        host.remove();
        vi.unstubAllGlobals();
    }
});
