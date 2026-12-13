// @vitest-environment happy-dom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ScopedApproval } from './ScopedApproval';

const spies = vi.hoisted(() => ({ confirm: vi.fn(), write: vi.fn(), error: vi.fn(), rooms: vi.fn() }));
vi.mock('@/modal', () => ({ Modal: { confirm: spies.confirm } }));
vi.mock('@/sync/apiOrgs', () => ({ apiOrgs: { listRooms: spies.rooms } }));
vi.mock('@/ui', () => ({
    ActionDropdownMenu: ({ items }: { items: { onSelect: () => void }[] }) => <button onClick={items[0].onSelect}>select</button>,
    Button: ({ children }: { children: ReactNode }) => <button>{children}</button>,
    toast: { error: spies.error },
}));

let root: Root;
let host: HTMLElement;
const props = { orgId: 'one', orgSlug: 'studio', id: 'i', zh: true, onConfirm: spies.write };
const archive = (updatedAt: number) => <ScopedApproval {...props} kind="archive" issueKey="A-1" roomId="r" updatedAt={updatedAt} />;
beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    vi.resetAllMocks();
    host = document.createElement('div');
    root = createRoot(host);
    spies.rooms.mockResolvedValue({ rooms: [{ id: 'r', name: 'Release' }] });
});
afterEach(() => { act(() => root.unmount()); });
const choose = () => act(async () => { host.querySelector('button')!.click(); });

it('describes the exact trust grant and cancels without a write', async () => {
    spies.confirm.mockResolvedValue(false);
    act(() => root.render(<ScopedApproval {...props} kind="trust" bot="beta" teamId="t" team="Design" />));
    await choose();
    expect(spies.confirm).toHaveBeenCalledWith('批准并信任团队', expect.stringMatching(/studio.*@beta[\s\S]*Design/), expect.objectContaining({ destructive: true }));
    expect(spies.write).not.toHaveBeenCalled();
});

it('invalidates an open approval when the reviewed delivery changes', async () => {
    let finish!: (ok: boolean) => void;
    spies.confirm.mockReturnValue(new Promise<boolean>((resolve) => { finish = resolve; }));
    act(() => root.render(archive(1)));
    await choose();
    expect(spies.confirm).toHaveBeenCalledWith('验收通过并归档群', expect.stringContaining('Release'), expect.anything());
    act(() => root.render(archive(2)));
    await act(async () => finish(true));
    expect(spies.write).not.toHaveBeenCalled();
    spies.confirm.mockResolvedValue(true);
    await choose();
    expect(spies.write).toHaveBeenCalledTimes(1);
});

it('never archives a room outside the returned group list', async () => {
    spies.rooms.mockResolvedValue({ rooms: [] });
    act(() => root.render(archive(1)));
    await choose();
    expect(spies.confirm).not.toHaveBeenCalled();
    expect(spies.write).not.toHaveBeenCalled();
});
