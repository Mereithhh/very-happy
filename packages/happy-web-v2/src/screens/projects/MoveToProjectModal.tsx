import { reportProjectUx } from '@/sync/projectUx';
import { useEffect, useRef, useState } from 'react';
import { Button, Checkbox } from '@/ui';
import { useTranslation } from '@/i18n/useTranslation';
import { applyLocalMembership, projectsApi, refreshProjects, useProjects } from '@/sync/projects';
import { useTerminalSessions } from '@/sync/terminalSessions';
import { toast } from '@/ui/Toast';
import { planMove, shiftRange, tagQuickPicks } from './moveToProject';
import { ProjectPicker } from './ProjectPicker';
import { DialogHead } from '@/ui/DialogHead';
import '@/screens/sessions/newsession.css';
import './projects.css';
import { DialogBackdrop } from '@/ui/DialogBackdrop';

/**
 * B-649 「移到项目…」: pick a project (or 无项目) and, optionally, more sessions
 * from the same group in one go (multi-select). Moving is the only way a
 * session changes project — dragging never does (spec §6.1).
 */
export function MoveToProjectModal({ initialSessionId, candidates, initialSelected, onMoved, onClose }: {
  initialSessionId: string;
  /** Sessions shown as extra checkboxes (same sidebar group), with titles (and tags for 「选中 #tag」). */
  candidates: { sessionId: string; title: string; tags?: string[] }[];
  /** B-1027: pre-checked sessions (the sidebar 多选 bar hands over everything it picked). Default: just the initial one. */
  initialSelected?: string[];
  /** Called after a successful move, before onClose. */
  onMoved?: () => void;
  onClose: () => void;
}) {
  const zh = useTranslation().lang.startsWith('zh');
  const initialIds = initialSelected?.length ? initialSelected : [initialSessionId];
  const initialTitle = initialIds.length > 1
    ? (zh ? `${initialIds.length} 个会话` : `${initialIds.length} sessions`)
    : candidates.find((c) => c.sessionId === initialSessionId)?.title;
  const snap = useProjects();
  const projects = snap.projects.filter((p) => !p.archivedAt);
  const currentMember = snap.members.find((m) => m.sessionId === initialSessionId);
  const current = currentMember?.projectId ?? '';
  const viaTeam = currentMember?.via === 'team';
  const [target, setTarget] = useState<string>(current);
  const [selected, setSelected] = useState<Set<string>>(() => new Set(initialIds));
  // B-1027: Shift+click a checkbox ticks (or unticks) the whole run from the last one clicked.
  const anchor = useRef<string | null>(initialSessionId);
  const shiftHeld = useRef(false);
  const [busy, setBusy] = useState(false);
  // initial focus on the project picker trigger (the old field was autoFocus)
  useEffect(() => { document.getElementById('mtp-project')?.focus(); }, []);
  // B-1021: 全选 / 清空 and 「选中 #tag」 for long lists (a batch of dispatched sub-agents).
  const allIds = candidates.map((c) => c.sessionId);
  const allSelected = allIds.length > 0 && allIds.every((id) => selected.has(id));
  const quickPicks = tagQuickPicks(candidates);
  const selectMany = (ids: string[]) => setSelected((prev) => new Set([...prev, ...ids]));
  const toggle = (id: string, checked: boolean) => {
    const run = shiftHeld.current ? shiftRange(allIds, anchor.current, id) : [id];
    anchor.current = id;
    setSelected((prev) => { const next = new Set(prev); for (const x of run) { if (checked) next.add(x); else next.delete(x); } return next; });
  };
  const apply = async () => {
    const plan = planMove([...selected], target || null, snap.members);
    setBusy(true);
    try {
      if (plan.add) await projectsApi.addMembers(plan.add.projectId, plan.add.sessionIds);
      for (const r of plan.remove) await projectsApi.removeMember(r.projectId, r.sessionId);
      applyLocalMembership(target || null, [...selected]);
      onMoved?.();
      // B-651 ①: a move is a dispatch decision too (entry 'move').
      for (let i = 0; i < selected.size; i++) reportProjectUx({ kind: 'dispatch', entry: 'move', inProject: !!target });
      onClose();
    } catch {
      toast.error(zh ? '移动失败' : 'Could not move');
    } finally {
      setBusy(false);
      void refreshProjects();
    }
  };
  return (
    <DialogBackdrop className="ns-backdrop vh-dialog-overlay" onClose={onClose}>
      <div className="ns-card vh-dialog" role="dialog" aria-modal="true" aria-labelledby="mtp-dialog-title" onClick={(e) => e.stopPropagation()}>
        {/* B-728 (P2-03): a real title, and which session is moving */}
        <DialogHead title={zh ? '移到项目' : 'Move to project'} titleId="mtp-dialog-title" description={initialTitle} onClose={onClose} />
        <label className="ns-label" htmlFor="mtp-project">{zh ? '项目' : 'Project'}</label>
        <ProjectPicker id="mtp-project" value={target ? { kind: 'existing', projectId: target } : { kind: 'none' }} onChange={(next) => setTarget(next.kind === 'existing' ? next.projectId : '')} projects={projects} noneLabel={zh ? '无项目（移出项目）' : 'No project (remove)'} />
        {/* B-726: a team member follows its team — choosing 无项目 cannot take it out (team settings can). */}
        {!target && viaTeam && <p className="pj-muted mtp-note">{zh ? '这个会话因所在团队属于项目；要移出，请在团队设置里修改所属项目。' : 'This session is in the project through its team; change the team’s project in team settings to remove it.'}</p>}
        {candidates.length > 1 && (
          <>
            <label className="ns-label">{zh ? `会话（已选 ${selected.size}）` : `Sessions (${selected.size} selected)`}</label>
            <div className="mtp-quick" role="group" aria-label={zh ? '快速选择' : 'Quick select'}>
              <Button size="sm" variant="ghost" onClick={() => (allSelected ? setSelected(new Set([initialSessionId])) : selectMany(allIds))}>
                {allSelected ? (zh ? '只留当前' : 'Only this one') : (zh ? `全选（${allIds.length}）` : `Select all (${allIds.length})`)}
              </Button>
              {quickPicks.map((p) => (
                <Button key={p.tag} size="sm" variant="ghost" onClick={() => selectMany(p.sessionIds)}>
                  {zh ? `选中 #${p.tag}（${p.sessionIds.length}）` : `Select #${p.tag} (${p.sessionIds.length})`}
                </Button>
              ))}
            </div>
            <div
              className="mtp-list"
              onPointerDownCapture={(e) => { shiftHeld.current = e.shiftKey; }}
              onKeyDownCapture={(e) => { shiftHeld.current = e.shiftKey; }}
            >
              {candidates.map((c) => (
                <Checkbox key={c.sessionId} className="mtp-item" checked={selected.has(c.sessionId)} onCheckedChange={(checked) => toggle(c.sessionId, checked)}>
                  {c.title}
                </Checkbox>
              ))}
            </div>
          </>
        )}
        <div className="ns-actions vh-dialog-foot">
          <Button variant="ghost" onClick={onClose}>{zh ? '取消' : 'Cancel'}</Button>
          <Button variant="primary" disabled={busy || selected.size === 0} aria-busy={busy || undefined} onClick={() => void apply()}>{zh ? '移动' : 'Move'}</Button>
        </div>
      </div>
    </DialogBackdrop>
  );
}

/**
 * B-868 「移到项目…」 for a web terminal. The project is stored on the machine
 * (`@vh_project`, set over RPC), not as a server membership, so this is one
 * terminal at a time and needs no server call. Ownership and display only:
 * nothing is typed into the terminal.
 */
export function MoveTerminalToProjectModal({ terminalId, onClose }: { terminalId: string; onClose: () => void }) {
  const zh = useTranslation().lang.startsWith('zh');
  const terminal = useTerminalSessions((s) => s.terminals.find((t) => t.id === terminalId));
  const setProject = useTerminalSessions((s) => s.setProject);
  const snap = useProjects();
  const projects = snap.projects.filter((p) => !p.archivedAt);
  const current = terminal?.projectId && projects.some((p) => p.id === terminal.projectId) ? terminal.projectId : '';
  const [target, setTarget] = useState<string>(current);
  const [busy, setBusy] = useState(false);
  useEffect(() => { document.getElementById('mtp-project')?.focus(); }, []);
  const apply = async () => {
    if ((target || '') === current) { onClose(); return; }
    setBusy(true);
    const ok = await setProject(terminalId, target || null);
    setBusy(false);
    if (!ok) { toast.error(zh ? '移动失败（机器离线或 CLI 版本过旧）' : 'Could not move (machine offline or CLI too old)'); return; }
    reportProjectUx({ kind: 'dispatch', entry: 'move', inProject: !!target });
    onClose();
  };
  return (
    <DialogBackdrop className="ns-backdrop vh-dialog-overlay" onClose={onClose}>
      <div className="ns-card vh-dialog" role="dialog" aria-modal="true" aria-labelledby="mtp-dialog-title" onClick={(e) => e.stopPropagation()}>
        <DialogHead title={zh ? '移到项目' : 'Move to project'} titleId="mtp-dialog-title" description={terminal?.title} onClose={onClose} />
        <label className="ns-label" htmlFor="mtp-project">{zh ? '项目' : 'Project'}</label>
        <ProjectPicker id="mtp-project" value={target ? { kind: 'existing', projectId: target } : { kind: 'none' }} onChange={(next) => setTarget(next.kind === 'existing' ? next.projectId : '')} projects={projects} noneLabel={zh ? '无项目（移出项目）' : 'No project (remove)'} />
        <p className="pj-muted mtp-note">{zh ? '终端只归属和展示在项目里，不会向终端输入任何内容。' : 'The terminal is only filed and shown under the project; nothing is typed into it.'}</p>
        <div className="ns-actions vh-dialog-foot">
          <Button variant="ghost" onClick={onClose}>{zh ? '取消' : 'Cancel'}</Button>
          <Button variant="primary" disabled={busy || !terminal} aria-busy={busy || undefined} onClick={() => void apply()}>{zh ? '移动' : 'Move'}</Button>
        </div>
      </div>
    </DialogBackdrop>
  );
}
