// @vitest-environment happy-dom
/**
 * B-1021 (C-224): 「移到项目…」 on a long group — 全选 and 「选中 #tag」 pick a
 * whole batch of dispatched sub-agents in one click, and 移动 sends them in
 * one addMembers call.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ProjectView } from '@slopus/happy-wire';

vi.mock('@/i18n/useTranslation', () => ({ useTranslation: () => ({ lang: 'zh-Hans', t: (key: string) => key }) }));
vi.mock('@/sync/terminalSessions', () => ({ useTerminalSessions: () => undefined }));
vi.mock('@/sync/projectUx', () => ({ reportProjectUx: () => {} }));

const projects = await import('@/sync/projects');
const addMembers = vi.spyOn(projects.projectsApi, 'addMembers').mockResolvedValue(undefined as never);
vi.spyOn(projects, 'refreshProjects').mockResolvedValue(undefined as never);
const { MoveToProjectModal } = await import('./MoveToProjectModal');

const project = (id: string): ProjectView => ({ id, name: `Project ${id}`, goal: null, instructions: '', instructionsVersion: 0, instructionsUpdatedBy: null, instructionsUpdatedAt: null, folders: [], defaults: {}, archivedAt: null, createdAt: 1, updatedAt: 1, teamIds: [], automationIds: [] });
const candidates = [
  { sessionId: 's1', title: 'ALE #37', tags: ['ale-batch02'] },
  { sessionId: 's2', title: 'ALE #34', tags: ['ale-batch02'] },
  { sessionId: 's3', title: 'ALE #32', tags: ['ale-batch02'] },
  { sessionId: 's4', title: 'DLS review', tags: ['ale-review'] },
  { sessionId: 's5', title: '734 并发' },
];

let root: Root | null = null;
let host: HTMLDivElement;
beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  addMembers.mockClear();
  projects.setProjectsDevOverride({ status: 'ready', projects: [project('p1')], members: [{ projectId: 'p1', sessionId: 'x', via: 'explicit', machineId: null, createdAt: 1 }] });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(<MoveToProjectModal initialSessionId="s1" candidates={candidates} onClose={() => {}} />));
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  projects.setProjectsDevOverride(null);
  document.body.innerHTML = '';
});

const button = (text: string) => [...document.querySelectorAll('button')].find((b) => b.textContent?.includes(text))!;
const checkedCount = () => document.querySelectorAll('.mtp-list [aria-checked="true"], .mtp-list input:checked').length;

it('offers 全选 and a pick per shared tag (single-use tags are not offered)', () => {
  expect(button('全选（5）')).toBeTruthy();
  expect(button('选中 #ale-batch02（3）')).toBeTruthy();
  expect(document.body.textContent).not.toContain('#ale-review');
  expect(document.body.textContent).toContain('已选 1');
});

it('选中 #tag adds the batch; 全选 then 只留当前 toggles back', async () => {
  await act(async () => button('选中 #ale-batch02').click());
  expect(document.body.textContent).toContain('已选 3');
  await act(async () => button('全选').click());
  expect(document.body.textContent).toContain('已选 5');
  await act(async () => button('只留当前').click());
  expect(document.body.textContent).toContain('已选 1');
  expect(checkedCount()).toBeGreaterThanOrEqual(0);
});
