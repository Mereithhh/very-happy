// @vitest-environment happy-dom
/**
 * B-762 (spec B-760 §5): the real <Sidebar/> in its three lenses over the
 * prototype's Atlas scene (src/dev/sidebarTreeScene.ts).
 *  - 按项目: a tree — project › team › lead / members, sessions beside the
 *    team, then ONE flat 不在项目中 area (D2); badges on every level; default
 *    folds; ↑/↓/←/→.
 *  - 按标签 / 最近: conversations only, one owner chip each; members only while
 *    they wait for the user (D3); no 「项目」 area (D1) — the 项目 capability
 *    row carries the badge instead.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, MemoryRouter, RouterProvider } from 'react-router-dom';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectMemberView, ProjectView, TeamState } from '@slopus/happy-wire';
import { sidebarTreeScene, type SceneKind } from '@/dev/sidebarTreeScene';

const h = vi.hoisted(() => ({
  rowRendered: vi.fn<(sessionId: string | undefined) => void>(),
  teams: [] as TeamState[],
  projects: { status: 'ready', projects: [] as ProjectView[], members: [] as ProjectMemberView[] },
}));
vi.mock('./useTeamNavigation', () => ({ useTeamNavigation: () => h.teams, isTeamNavigationLoaded: () => true }));
vi.mock('@/sync/projects', async (orig) => ({
  ...(await orig<typeof import('@/sync/projects')>()),
  useProjects: () => h.projects,
  refreshProjects: () => Promise.resolve(),
}));
vi.mock('@/sync/automationsStore', async (orig) => ({ ...(await orig<typeof import('@/sync/automationsStore')>()), useAutomationsPoll: () => {} }));
// The decorative ASCII field is irrelevant here (its engine needs a real canvas).
vi.mock('@/ui/asciiField/AsciiField', () => ({ AsciiField: () => null }));
vi.mock('@/app/useMediaQuery', async (orig) => ({ ...(await orig<typeof import('@/app/useMediaQuery')>()), useIsDesktop: () => true }));

vi.mock('@/app/sessionRestore', async (orig) => {
  const actual = await orig<typeof import('@/app/sessionRestore')>();
  return {
    ...actual,
    canOfferRestore: (...args: Parameters<typeof actual.canOfferRestore>) => {
      const session = args[0];
      h.rowRendered(session && 'id' in session && typeof session.id === 'string' ? session.id : undefined);
      return actual.canOfferRestore(...args);
    },
  };
});

const { storage } = await import('@/sync/storage');
const { setLanguage } = await import('@/text');
const { ThemeProvider } = await import('@/ui/theme');
const { Sidebar } = await import('./Sidebar');
const { useSessionSelect } = await import('./sessionSelect');
const { planSidebarOrder } = await import('./sidebarOrder');
const { COLLAPSED_GROUPS_STORAGE_KEY, resetCollapsedGroupsForTest } = await import('./sidebarCollapsedGroups');
const pristine = storage.getState();

// B-828: the 能力 rows now re-measure once the list is mounted; happy-dom has no
// layout, so give the list a tall desktop height (every capability row fits).
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get(this: HTMLElement) { return this.classList.contains('sb-list') ? 2000 : 0; },
  });
});
afterAll(() => { delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientHeight; });

let root: Root | null = null;
let host: HTMLElement | null = null;
beforeEach(async () => {
  await setLanguage('zh-Hans');
  storage.setState(pristine, true);
  localStorage.removeItem(COLLAPSED_GROUPS_STORAGE_KEY);
  resetCollapsedGroupsForTest();
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  host?.remove();
  root = null;
  host = null;
});

async function mount(
  kind: SceneKind,
  lens: 'project' | 'tag' | 'none',
  path = '/',
  projectsStatus: 'ready' | 'unavailable' = 'ready',
  dataRouter?: (router: ReturnType<typeof createMemoryRouter>) => void,
) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const scene = sidebarTreeScene(kind);
  h.teams = scene.teams;
  h.projects = projectsStatus === 'ready' ? { status: 'ready', projects: scene.projects, members: scene.members } : { status: projectsStatus, projects: [], members: [] };
  const st = storage.getState();
  st.applyLocalSettings({ sidebarView: 'list', sidebarGrouping: lens, sidebarProjectHintDismissed: false, sidebarUnassignedByFolder: false });
  st.applySessions(scene.sessions);
  st.applyReady();
  for (const id of scene.unread) st.markSessionUnread(id);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  const router = dataRouter && createMemoryRouter([{ path: '*', element: <Sidebar /> }], { initialEntries: [path] });
  if (router) dataRouter?.(router);
  await act(async () => root!.render(<ThemeProvider>{router
    ? <RouterProvider router={router} />
    : <MemoryRouter initialEntries={[path]}><Sidebar /></MemoryRouter>
  }</ThemeProvider>));
  return host;
}

const list = (el: HTMLElement) => el.querySelector<HTMLElement>('.sb-list')!;
/** Every tree node as `depth|text` — the shape of the tree on screen. */
function treeShape(el: HTMLElement): string[] {
  return [...list(el).querySelectorAll<HTMLElement>('[data-tree-node]')].map((n) => `${n.dataset.depth}|${(n.querySelector('.sb-tree-project-name, .sb-team-name, .sb-row-title, .sb-team-archived, .sb-team-empty, .sb-tree-empty, .sb-tree-area-toggle, .sb-tree-area-label')?.textContent ?? '').trim()}`);
}

describe('按项目: the project tree', () => {
  it('projects › team › lead / members, sessions beside the team, empty project hint, then 不在项目中', async () => {
    const el = await mount('atlas', 'project', '/teams/t-atlas');
    const shape = treeShape(el);
    expect(shape.slice(0, 9)).toEqual([
      '0|Atlas 支付重构',
      '1|Atlas 研发队',
      '2|拆分网关并分派', // B-773: 「负责人」 is a prefix beside the title box
      '2|前端-1 · 结算页改造',
      '2|后端-1 · 退款接口迁移',
      '2|测试-1 · 回归用例',
      '2|已停用 2 个',
      '1|排查退款回调超时',
      '1|迁移脚本草稿',
    ]);
    expect(shape).toContain('0|移动端试验');
    expect(shape).toContain('1|还没有内容。 新建会话 或 组建团队');
    // 不在项目中: one flat area — the old team at depth 0, loose chats at 0, no folder heads (D2).
    const area = shape.indexOf('-1|不在项目中6');
    expect(area).toBeGreaterThan(0);
    expect(shape.slice(area + 1)).toEqual(['0|临时调研队', '0|Shell 别名整理', '0|正则写法速查', '0|写个周末计划', '0|论文阅读笔记']);
    expect(list(el).querySelector('.sb-section-head--workspace')).toBeNull();
  });

  it('badges on every level roll up 需要你 (waiting + unread); a count when nothing needs you; 项目 capability carries the total (D1)', async () => {
    const el = await mount('atlas', 'project', '/teams/t-atlas');
    const atlas = list(el).querySelector<HTMLElement>('.sb-tree-project')!;
    expect(atlas.querySelector('.sb-tree-badge')!.textContent).toBe('2'); // 后端-1 waiting + 排查退款回调超时 unread
    const team = list(el).querySelector<HTMLElement>('[data-team-id="t-atlas"]')!;
    expect(team.querySelector('.sb-tree-badge')!.textContent).toBe('1'); // 后端-1
    const web = [...list(el).querySelectorAll<HTMLElement>('.sb-tree-project')].find((p) => p.textContent?.includes('官网改版'))!;
    expect(web.querySelector('.sb-tree-badge')).toBeNull();
    expect(web.querySelector('.sb-tree-count')!.textContent).toBe('3');
    expect(list(el).querySelector('[data-team-id="t-web"] .sb-tree-count')!.textContent).toMatch(/^1 /);
    // 项目 capability row: the projects' total (D1); the old team outside every project says so.
    expect(el.querySelector('[data-cap="projects"] .sb-nav-attn')!.textContent).toBe('2');
    expect(list(el).querySelector('[data-team-id="t-scout"] .sb-team-unplaced')).not.toBeNull();
  });

  it('B-935: nav rows, the view bar and the list share one scroller; header and footer stay outside', async () => {
    const el = await mount('atlas', 'project', '/');
    const scroller = el.querySelector<HTMLElement>('.sb > .sb-scroll')!;
    expect(scroller).not.toBeNull();
    for (const sel of ['.sb-cap-nav', '.sb-actions', '.sb-list-controls', '.sb-list']) expect(scroller.querySelector(sel), sel).not.toBeNull();
    expect([...scroller.children].some((c) => c.classList.contains('sb-list-controls'))).toBe(true); // a direct child, so it can stick
    expect(scroller.querySelector('.sb-header, .sb-footer')).toBeNull();
    expect(list(el).classList.contains('vh-scroll-fade')).toBe(false); // the scroller fades, not the list
  });

  it('default folds: a team stays closed unless its page or a member is current', async () => {
    const el = await mount('atlas', 'project', '/');
    const shape = treeShape(el);
    expect(shape).toContain('1|Atlas 研发队');
    expect(shape).not.toContain('2|前端-1 · 结算页改造'); // folded: not on its page
    expect(list(el).querySelector('[data-team-id="t-atlas"] [data-tree-toggle]')!.getAttribute('aria-expanded')).toBe('false');
  });

  it('a member conversation opens its team (and the lead row reads 负责人 + task)', async () => {
    const el = await mount('atlas', 'project', '/session/be1');
    const shape = treeShape(el);
    expect(shape).toContain('2|后端-1 · 退款接口迁移');
    expect(list(el).querySelector('.sb-lead-tag')!.textContent).toBe('负责人');
  });

  it('B-773 (QA5): the 「负责人」 tag sits beside the title box, never inside its ellipsis box', async () => {
    const el = await mount('crowded', 'project', '/teams/t-atlas');
    const tag = list(el).querySelector<HTMLElement>('.sb-lead-tag')!;
    expect(tag.parentElement!.classList.contains('sb-row-title-line')).toBe(true);
    expect(tag.closest('.sb-row-title')).toBeNull();
    expect(tag.nextElementSibling!.className).toBe('sb-row-title');
    expect(tag.nextElementSibling!.textContent).toBe('Coordinate coding agents via Very Happy teams');
    // Layout (title text ≥ 6em or whole, chips drop or shrink first): CSS pinned in
    // sidebarTeamRowWiring.test.ts, measured in Chromium by tmp/vh-team-B-773/assert-titles.mjs.
  });

  it('keyboard: ↓ moves, → opens a folded team, ← folds it, ← again steps out to the project', async () => {
    const el = await mount('atlas', 'project', '/');
    const items = () => [...list(el).querySelectorAll<HTMLElement>('[data-tree-item]')];
    const key = (k: string) => act(async () => { (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); });
    items()[0].focus(); // Atlas 支付重构
    await key('ArrowDown');
    expect(document.activeElement?.textContent).toContain('Atlas 研发队');
    await key('ArrowRight');
    expect(treeShape(el)).toContain('2|前端-1 · 结算页改造');
    await key('ArrowLeft');
    expect(treeShape(el)).not.toContain('2|前端-1 · 结算页改造');
    await key('ArrowLeft');
    expect(document.activeElement?.textContent).toContain('Atlas 支付重构');
    await key('ArrowLeft'); // folds the project
    expect(treeShape(el)).not.toContain('1|Atlas 研发队');
  });

  it('only chats, no project yet: the area is 「会话」 with the put-in-a-project hint, flat, nothing folds', async () => {
    const el = await mount('solo', 'project', '/');
    expect(treeShape(el)).toEqual(['-1|会话', '0|Shell 别名整理', '0|正则写法速查', '0|写个周末计划', '0|论文阅读笔记']);
    expect(list(el).querySelector('.sb-tree-hint')!.textContent).toContain('相关的会话放进同一个项目');
    expect(list(el).querySelector('.sb-tree-area-toggle')).toBeNull();
  });

  describe('B-904: the area ⋯ (按目录分组) is there with or without projects', () => {
    const areaMenu = (el: HTMLElement) => list(el).querySelector<HTMLButtonElement>('.sb-tree-area-menu');
    async function toggleByFolder(el: HTMLElement) {
      await act(async () => { areaMenu(el)!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
      const items = [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')];
      expect(items.map((i) => i.textContent?.trim())).toEqual(['按目录分组']);
      await act(async () => items[0].click());
    }
    const byFolder = () => storage.getState().localSettings.sidebarUnassignedByFolder;
    const folderHeads = (el: HTMLElement) => [...list(el).querySelectorAll('.sb-section-head--workspace .sb-section-label')].map((n) => n.textContent);

    it('with projects: 不在项目中 keeps its ⋯ and the toggle groups by folder, then back', async () => {
      const el = await mount('atlas', 'project', '/');
      expect(areaMenu(el)!.getAttribute('aria-label')).toBe('「不在项目中」操作');
      await toggleByFolder(el);
      expect(byFolder()).toBe(true);
      expect(folderHeads(el).length).toBeGreaterThan(0);
      await toggleByFolder(el);
      expect(byFolder()).toBe(false);
      expect(folderHeads(el)).toEqual([]);
    });

    it('no project yet: 会话 gets the same ⋯ and the same per-device setting', async () => {
      const el = await mount('solo', 'project', '/');
      expect(areaMenu(el)!.getAttribute('aria-label')).toBe('「会话」操作');
      await toggleByFolder(el);
      expect(byFolder()).toBe(true);
      expect(treeShape(el)[0]).toBe('-1|会话');
      expect(folderHeads(el)).toEqual(['atlas']);
      await toggleByFolder(el);
      expect(byFolder()).toBe(false);
      expect(treeShape(el)).toEqual(['-1|会话', '0|Shell 别名整理', '0|正则写法速查', '0|写个周末计划', '0|论文阅读笔记']);
    });

    it('server without projects (projectsUnavailable): 会话 still has the ⋯, no project hint', async () => {
      const el = await mount('solo', 'project', '/', 'unavailable');
      expect(list(el).querySelector('.sb-tree-hint')).toBeNull();
      await toggleByFolder(el);
      expect(folderHeads(el)).toEqual(['atlas']);
    });

    it('1 project deleted down to 0: the area turns into 会话 and keeps its ⋯', async () => {
      const el = await mount('atlas', 'project', '/');
      expect(treeShape(el)).toContain('-1|不在项目中6');
      h.projects = { status: 'ready', projects: [], members: [] };
      await act(async () => root!.render(<ThemeProvider><MemoryRouter initialEntries={['/']}><Sidebar /></MemoryRouter></ThemeProvider>));
      expect(treeShape(el).find((r) => r.startsWith('-1|'))).toBe('-1|会话');
      expect(areaMenu(el)!.getAttribute('aria-label')).toBe('「会话」操作');
      await toggleByFolder(el);
      expect(byFolder()).toBe(true);
    });
  });

  it('new user: nothing to draw, the empty line only', async () => {
    const el = await mount('fresh', 'project', '/');
    expect(treeShape(el)).toEqual([]);
    expect(list(el).querySelector('.sb-empty')).not.toBeNull();
  });
});

describe('按标签 / 最近: conversation lists', () => {
  const titles = (el: HTMLElement) => [...list(el).querySelectorAll('.sb-row-title')].map((t) => t.textContent);
  const chipOf = (el: HTMLElement, title: string) => [...list(el).querySelectorAll<HTMLElement>('.sb-row')].find((r) => r.querySelector('.sb-row-title')?.textContent === title)?.querySelector('.sb-row-project')?.textContent ?? null;

  it('按标签: no project area (D1), no team rows, tag groups only; one owner chip per row', async () => {
    const el = await mount('atlas', 'tag', '/');
    expect(list(el).querySelector('.sb-tree-project, .sb-team-row, [data-tree-node]')).toBeNull();
    expect(list(el).textContent).not.toContain('Atlas 研发队负责人'); // no team head
    expect(chipOf(el, '排查退款回调超时')).toBe('Atlas 支付重构');
    expect(chipOf(el, '拆分网关并分派')).toBe('Atlas 研发队');
    expect(chipOf(el, '正则写法速查')).toBeNull();
    expect(el.querySelector('[data-cap="projects"] .sb-nav-attn')!.textContent).toBe('2');
  });

  it('D3: members only while they wait for the user; leads always', async () => {
    for (const lens of ['tag', 'none'] as const) {
      const el = await mount('atlas', lens, '/');
      const t = titles(el);
      expect(t).toContain('后端-1 · 退款接口迁移'); // waiting
      expect(t).not.toContain('前端-1 · 结算页改造'); // running, not waiting
      expect(t).not.toContain('测试-1 · 回归用例');
      expect(t).not.toContain('调研-1 · 整理报价');
      expect(t).toContain('拆分网关并分派');
      expect(t).toContain('评估首页需求');
      await act(async () => root!.unmount()); root = null; host!.remove();
    }
  });

  it('review: a long project name never eats the title — the name sits in its own ellipsis span, the chip’s title is the full name', async () => {
    const el = await mount('atlas', 'none', '/');
    const row = [...list(el).querySelectorAll<HTMLElement>('.sb-row')].find((r) => r.querySelector('.sb-row-title')?.textContent === '排查对账任务在月末批量重跑时的超时与重复入账')!;
    const chip = row.querySelector<HTMLElement>('.sb-row-project')!;
    expect(chip.getAttribute('title')).toBe('跨境结算与多币种对账平台迁移');
    expect(chip.querySelector('.sb-row-project-name')!.textContent).toBe('跨境结算与多币种对账平台迁移');
    // Layout (chip ≤ 40%, real ellipsis): CSS pinned in sidebarTeamRowWiring.test.ts, measured in Chromium by tmp/vh-team-B-762/assert-chips.mjs.
    // B-773: title widths are now 6em on lead/member rows and 5em on other rows (no longer 8em). assert-titles.mjs
    // (tmp/vh-team-B-773) supersedes assert-chips for title widths, so an 8em miss there is not a regression.
  });

  it('keeps the five views one click away on this device and can switch back', async () => {
    const el = await mount('atlas', 'project', '/');
    const toggle = async () => {
      await act(async () => { el.querySelector('.sb-lens-btn, .sb-views .sb-view:last-child')!
        .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
      const pin = [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')]
        .find(item => item.textContent?.includes('常驻视图按钮'));
      expect(pin).toBeTruthy();
      await act(async () => pin!.click());
    };
    await toggle();
    const views = [...el.querySelectorAll<HTMLButtonElement>('.sb-view[aria-pressed]')];
    expect(views.map(b => b.textContent)).toEqual(['项目', '标签', '最近', '状态', '归档']);
    for (const index of [4, 3, 1, 2, 0]) {
      await act(async () => views[index].click());
      expect(views[index].getAttribute('aria-pressed')).toBe('true');
      expect(storage.getState().localSettings.sidebarViewButtons).toBe(true);
    }
    await toggle();
    expect(el.querySelector('.sb-lens-btn')!.textContent).toBe('项目会话');
    expect(storage.getState().localSettings.sidebarViewButtons).toBe(false);
  });

  it('最近 (formerly 不分组): one flat list, the lens button says 最近', async () => {
    const el = await mount('atlas', 'none', '/');
    expect(list(el).querySelector('.sb-section-head')).toBeNull();
    expect(el.querySelector('.sb-lens-btn')!.textContent).toBe('最近');
    expect(chipOf(el, '后端-1 · 退款接口迁移')).toBe('Atlas 研发队');
  });
});

describe('B-1024 / B-1025: sidebar row menu', () => {
  const moveLabels = ['上移', '下移', '移到最上面'];
  const rowKeys = (el: HTMLElement) =>
    [...list(el).querySelectorAll<HTMLElement>('[data-reorderable]')].map((row) => row.dataset.dragkey!);

  async function openMenu(el: HTMLElement, index: number) {
    const trigger = list(el).querySelectorAll<HTMLButtonElement>('.sb-row-menu')[index]!;
    await act(async () => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
    const entries = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    expect(entries.some((item) => item.textContent?.trim() === '复制标题')).toBe(true);
    return entries.filter((item) => moveLabels.includes(item.textContent?.trim() ?? ''));
  }

  it.each(['project', 'tag'] as const)('hides reorder actions in the %s grouping', async (lens) => {
    const el = await mount('solo', lens);
    expect(rowKeys(el)).toEqual([]);
    expect(await openMenu(el, 0)).toEqual([]);
  });

  it.each([
    { from: 0, disabled: ['上移', '下移', '移到最上面'] }, // Only P1 row.
    { from: 1, disabled: ['上移', '移到最上面'] },
    { from: 2, disabled: [] },
    { from: 3, disabled: ['下移'] },
  ])('disables only the unavailable moves for row $from', async ({ from, disabled }) => {
    const el = await mount('solo', 'none');
    expect(rowKeys(el)).toHaveLength(4);
    const items = await openMenu(el, from);
    expect(items.map((item) => item.textContent?.trim())).toEqual(moveLabels);
    expect(items.filter((item) => item.hasAttribute('data-disabled')).map((item) => item.textContent?.trim())).toEqual(disabled);
  });

  it('finishing a pointer text selection preserves the selection and leaves the list open', async () => {
    let router!: ReturnType<typeof createMemoryRouter>;
    const el = await mount('solo', 'none', '/', 'ready', (value) => { router = value; });
    const button = list(el).querySelector<HTMLButtonElement>('button.sb-row-main')!;
    const title = button.querySelector('.sb-row-title')!;
    const selection = document.getSelection()!;
    const range = document.createRange();
    range.selectNodeContents(title);
    selection.removeAllRanges();
    selection.addRange(range);
    const click = (startX: number, endX: number) => act(async () => {
      button.dispatchEvent(new MouseEvent('mousedown', { clientX: startX, bubbles: true }));
      button.dispatchEvent(new MouseEvent('click', { detail: 1, clientX: endX, bubbles: true }));
    });

    await click(25, 85);
    expect(selection.toString()).toBe(title.textContent);
    expect(router.state.location.pathname).toBe('/');
    await click(50, 50);
    expect(router.state.location.pathname).toBe(button.dataset.href);
    selection.removeAllRanges();
  });

  it.each([
    { label: '上移', from: 2, drop: 1 },
    { label: '下移', from: 1, drop: 2 },
    { label: '移到最上面', from: 3, drop: 1 },
  ])('$label writes the same manual order as dropping at index $drop', async ({ label, from, drop }) => {
    const el = await mount('solo', 'none');
    const before = rowKeys(el);
    const key = before[from];
    const afterDrop = before.filter((other) => other !== key);
    afterDrop.splice(drop, 0, key);
    const expected = planSidebarOrder([], afterDrop, key);

    const item = (await openMenu(el, from)).find((entry) => entry.textContent?.trim() === label)!;
    await act(async () => item.click());

    expect(storage.getState().settings.sidebarOrder).toEqual(expected);
    expect(rowKeys(el)).toEqual(afterDrop);
  });
});

describe('B-1012: memoized conversation rows in the project tree', () => {
  it('skips unchanged rows when the sidebar rerenders and updates only the two selected rows', async () => {
    let router!: ReturnType<typeof createMemoryRouter>;
    const el = await mount('solo', 'project', '/', 'ready', (value) => { router = value; });
    const buttons = [...list(el).querySelectorAll<HTMLButtonElement>('.sb-row-main[data-href]')];
    const [first, second] = buttons.map((button) => button.dataset.href!);
    expect(buttons.length).toBeGreaterThan(2);
    expect(h.rowRendered).toHaveBeenCalled();

    expect(list(el).querySelector('.sb-tree-hint')).not.toBeNull();
    h.rowRendered.mockClear();
    await act(async () => storage.getState().applyLocalSettings({ sidebarProjectHintDismissed: true }));
    expect(list(el).querySelector('.sb-tree-hint')).toBeNull();
    expect(h.rowRendered).not.toHaveBeenCalled();

    await act(async () => router.navigate(first));
    expect(list(el).querySelector('.sb-row-main[aria-current]')).toBe(buttons[0]);
    h.rowRendered.mockClear();
    await act(async () => router.navigate(second));
    expect(list(el).querySelector('.sb-row-main[aria-current]')).toBe(buttons[1]);
    expect(h.rowRendered.mock.calls.flat().sort()).toEqual([first, second].map((href) => href.split('/').at(-1)).sort());
  });
});

it('B-1012: parking the phone list dismisses its portaled row menu without replacing the scroller', async () => {
  const el = await mount('solo', 'project');
  const scroller = el.querySelector('.sb-scroll');
  const menuButton = el.querySelector<HTMLButtonElement>('.sb-row-menu')!;
  await act(async () => {
    menuButton.focus();
    menuButton.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  });
  expect(document.body.querySelector('.vh-menu[data-state="open"]')).not.toBeNull();

  await act(async () => root!.render(<ThemeProvider><MemoryRouter><Sidebar hidden /></MemoryRouter></ThemeProvider>));
  expect(el.querySelector('.sb-scroll')).toBe(scroller);
  expect(el.querySelector('.sb')?.hasAttribute('inert')).toBe(true);
  expect(document.body.querySelector('.vh-menu[data-state="open"]')).toBeNull();
});

describe('B-1027 多选 like a desktop file list (the real rows)', () => {
  const rows = (el: HTMLElement) => [...list(el).querySelectorAll<HTMLButtonElement>('.sb-row-main[data-pick-id]')];
  const click = (b: HTMLElement, init: MouseEventInit = {}) => b.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1, ...init }));
  afterEach(() => useSessionSelect.getState().stop());

  it('⌘/Ctrl+click starts the mode with that row; Shift+click adds the run from it; plain clicks tick', async () => {
    const el = await mount('atlas', 'none');
    const r = rows(el);
    expect(r.length).toBeGreaterThanOrEqual(5);
    const ids = r.map((b) => b.dataset.pickId!);
    await act(async () => { click(r[1], { metaKey: true }); });
    expect(useSessionSelect.getState()).toMatchObject({ active: true, anchor: ids[1] });
    expect(useSessionSelect.getState().picked.map((p) => p.id)).toEqual([ids[1]]);
    await act(async () => { click(rows(el)[4], { shiftKey: true }); });
    expect(useSessionSelect.getState().picked.map((p) => p.id)).toEqual([ids[1], ids[2], ids[3], ids[4]]);
    await act(async () => { click(rows(el)[2]); });
    expect(useSessionSelect.getState().picked.map((p) => p.id)).toEqual([ids[1], ids[3], ids[4]]);
    // the bar offers 移到项目… for the selection
    expect(el.querySelector('[data-action="move-project"]')).not.toBeNull();
  });

  it('Shift+click outside the mode picks the run from the open session', async () => {
    const el0 = await mount('atlas', 'none');
    const ids = rows(el0).map((b) => b.dataset.pickId!);
    await act(async () => root!.unmount());
    host?.remove();
    const el = await mount('atlas', 'none', `/session/${ids[0]}`);
    await act(async () => { click(rows(el)[2], { shiftKey: true }); });
    expect(useSessionSelect.getState().picked.map((p) => p.id)).toEqual([ids[0], ids[1], ids[2]]);
  });
});

describe('Org Bot execution sessions section', () => {
  it('groups org-room sessions separately from 不在项目中, collapsed by default, and expands on toggle with clean fallback titles', async () => {
    const el = await mount('org-bot', 'project', '/');
    const shape = treeShape(el);
    expect(shape).toContain('-1|不在项目中4');
    expect(shape).toContain('-1|组织 Bot 会话3');
    // Collapsed by default: none of the 3 org Bot sessions are rendered in the personal list
    expect(shape).not.toContain('0|回答部署手册问题');
    expect(shape).not.toContain('0|组织 Bot · Codex');
    expect(shape).not.toContain('0|组织 Bot · payments-api');

    const section = list(el).querySelector<HTMLElement>('[data-org-bot-section]')!;
    expect(section).not.toBeNull();
    const toggle = section.querySelector<HTMLButtonElement>('[data-tree-toggle]')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');

    // Expand by clicking toggle
    await act(async () => { toggle.click(); });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const expandedShape = treeShape(el);
    expect(expandedShape).toContain('0|回答部署手册问题');
    expect(expandedShape).toContain('0|组织 Bot · Codex');
    expect(expandedShape).toContain('0|组织 Bot · payments-api');
    // Redundant `org-room` tag chip is hidden inside the Org Bot section while user tags (P1) remain
    const botRows = [...list(el).querySelectorAll<HTMLElement>('.sb-row')].filter((r) =>
      ['回答部署手册问题', '组织 Bot · Codex', '组织 Bot · payments-api'].includes(r.querySelector('.sb-row-title')?.textContent ?? ''),
    );
    expect(botRows).toHaveLength(3);
    for (const r of botRows) {
      const chipTexts = [...r.querySelectorAll('.vh-tag')].map((c) => c.textContent?.trim());
      expect(chipTexts).not.toContain('org-room');
    }
    const p1Row = botRows.find((r) => r.querySelector('.sb-row-title')?.textContent === '组织 Bot · payments-api')!;
    expect([...p1Row.querySelectorAll('.vh-tag')].map((c) => c.textContent?.trim())).toContain('P1');
  });

  it('auto-expands the Org Bot section when a session inside it is currently selected', async () => {
    const el = await mount('org-bot', 'project', '/session/bot-2');
    const toggle = list(el).querySelector<HTMLButtonElement>('[data-org-bot-section] [data-tree-toggle]')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(treeShape(el)).toContain('0|组织 Bot · Codex');
  });

  it('auto-expands the Org Bot section when a session inside it needs attention (unread)', async () => {
    const el = await mount('org-bot', 'project', '/');
    expect(list(el).querySelector<HTMLButtonElement>('[data-org-bot-section] [data-tree-toggle]')!.getAttribute('aria-expanded')).toBe('false');
    await act(async () => { storage.getState().markSessionUnread('bot-2'); });
    expect(list(el).querySelector<HTMLButtonElement>('[data-org-bot-section] [data-tree-toggle]')!.getAttribute('aria-expanded')).toBe('true');
  });

  it('keeps org Bot sessions out of personal list in 最近 (none) lens too', async () => {
    const el = await mount('org-bot', 'none', '/');
    const sec = list(el).querySelector<HTMLElement>('[data-org-bot-section]')!;
    expect(sec).not.toBeNull();
    expect(sec.querySelector<HTMLButtonElement>('.sb-section-toggle')!.getAttribute('aria-expanded')).toBe('false');
    const titles = [...list(el).querySelectorAll('.sb-row-title')].map((n) => n.textContent);
    expect(titles).toContain('正则写法速查');
    expect(titles).not.toContain('回答部署手册问题');
  });
});
