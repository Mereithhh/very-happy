// @vitest-environment happy-dom
/**
 * B-993: the old /assistant voice form is folded into the main agent — the
 * real route table sends /assistant to /main-agent (replace, so Back does not
 * bounce), and nothing renders the old full-screen form any more.
 */
import { act, isValidElement, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation, type RouteObject } from 'react-router-dom';
import { expect, it } from 'vitest';
import { appRoutes } from './AppRoot';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function find(routes: RouteObject[], path: string): RouteObject | null {
    for (const r of routes) {
        if (r.path === path) return r;
        const hit = r.children ? find(r.children, path) : null;
        if (hit) return hit;
    }
    return null;
}

it('/assistant redirects to /main-agent', async () => {
    const route = find(appRoutes, '/assistant');
    expect(route).not.toBeNull();
    expect(isValidElement(route!.element)).toBe(true);
    let seen = '';
    function Probe() {
        const location = useLocation();
        seen = location.pathname;
        return <div data-main-agent />;
    }
    const el = document.createElement('div');
    document.body.append(el);
    const root = createRoot(el);
    await act(async () => root.render(
        <MemoryRouter initialEntries={['/assistant']}>
            <Routes>
                <Route path="/assistant" element={route!.element as ReactElement} />
                <Route path="/main-agent" element={<Probe />} />
            </Routes>
        </MemoryRouter>,
    ));
    expect(seen).toBe('/main-agent');
    expect(el.querySelector('[data-main-agent]')).not.toBeNull();
    expect((route!.element as ReactElement<{ replace?: boolean }>).props.replace).toBe(true);
    await act(async () => root.unmount());
});
