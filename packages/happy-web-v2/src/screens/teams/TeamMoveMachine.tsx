import { useId, useState } from "react";
import { ArrowRightLeft, FolderOpen } from "lucide-react";
import type { TeamState } from "@slopus/happy-wire";
import { actOnTeam, TeamsApiError } from "@/sync/teams";
import { useAllMachines } from "@/sync/storage";
import { isMachineOnline, machineLabel } from "@/utils/machineUtils";
import { refreshTeamNavigation } from "@/screens/sessions/useTeamNavigation";
import { toast } from "@/ui/Toast";
import { Combobox } from "@/ui/Combobox";
import { FsBrowser } from "@/screens/files/FsBrowser";
import { TeamDialog } from "./TeamDialog";
import { teamMoveDefaultDirectory, teamMoveDirectoryValid, teamMoveRelaunchCount, teamMoveTargets, useTeamMoveCopy } from "./teamMove";

/**
 * B-1006 (C-154): 「执行电脑离线」+「换到另一台电脑」 on the team page. Shown while the team's computer
 * is offline; the ⋯ menu opens the same dialog any time.
 */
export function TeamMoveNotice({ offline, onOpen }: { offline: boolean; onOpen: () => void }) {
  const copy = useTeamMoveCopy();
  if (!offline) return null;
  return (
    <section className="team-launch-state team-move" role="status" aria-labelledby="team-move-title" data-testid="team-move-notice">
      <h2 id="team-move-title">{copy.noticeTitle}</h2>
      <p>{copy.noticeBody}</p>
      <button type="button" className="teams-primary" onClick={onOpen}><ArrowRightLeft size={16} aria-hidden />{copy.menu}</button>
    </section>
  );
}

export function TeamMoveDialog({ team, currentOnline, onClose, onMoved }: { team: TeamState; currentOnline: boolean; onClose: () => void; onMoved: () => void }) {
  const copy = useTeamMoveCopy();
  const fieldId = useId();
  const machines = useAllMachines();
  const targets = teamMoveTargets(team, machines, isMachineOnline);
  const [machineId, setMachineId] = useState(targets.length === 1 ? targets[0].id : "");
  const [directory, setDirectory] = useState(() => teamMoveDefaultDirectory(team));
  const [picking, setPicking] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const target = targets.find(m => m.id === machineId);
  const validDirectory = teamMoveDirectoryValid(directory);
  const relaunch = teamMoveRelaunchCount(team);
  async function move() {
    if (!target || !validDirectory) return;
    setSending(true); setError("");
    try {
      await actOnTeam(team.id, { type: "move-machine", machineId: target.id, directory: directory.trim() }, crypto.randomUUID());
      toast.success(copy.moved(machineLabel(target)));
      void refreshTeamNavigation();
      onMoved();
    } catch (e) {
      setError(e instanceof TeamsApiError ? copy.refusals[e.code] ?? e.code : e instanceof Error ? e.message : String(e));
    } finally { setSending(false); }
  }
  return (
    <TeamDialog title={copy.title} onClose={onClose}>
      <form className="team-move-form" data-testid="team-move-dialog" onSubmit={e => { e.preventDefault(); void move(); }}>
        {targets.length === 0 ? <p role="status">{copy.noTargets}</p> : <>
          <div className="teams-field">
            <span id={`${fieldId}-machine`}>{copy.target}</span>
            <Combobox variant="soft" size="md" label={copy.target} labelledBy={`${fieldId}-machine`} placeholder={copy.target} required value={machineId || null}
              options={targets.map(m => ({ value: m.id, label: machineLabel(m) }))}
              onChange={value => { setMachineId(value); setPicking(false); }} />
          </div>
          <label>{copy.directory}
            <div className="team-folder-input">
              <input name="directory" value={directory} onChange={e => setDirectory(e.target.value)} required maxLength={4096} placeholder="/path/to/project" aria-invalid={directory.trim() !== "" && !validDirectory} aria-describedby={`${fieldId}-dir-hint`} />
              <button type="button" disabled={!target} onClick={() => setPicking(p => !p)} aria-label={copy.directory}><FolderOpen size={16} aria-hidden /></button>
            </div>
          </label>
          <p id={`${fieldId}-dir-hint`} className="team-start-assurance">{directory.trim() !== "" && !validDirectory ? copy.directoryInvalid : copy.directoryHint}</p>
          {picking && target && <div className="team-folder-browser"><FsBrowser machineId={target.id} initialPath={(target.metadata as { homeDir?: string } | null)?.homeDir || "/"} onPickDir={path => { setDirectory(path); setPicking(false); }} /></div>}
          <ul className="team-move-effects">
            <li>{team.archivedAt !== undefined ? copy.archived : copy.relaunch(relaunch)}</li>
            <li>{copy.lost}</li>
            <li>{copy.account}</li>
            {currentOnline && <li className="teams-error">{copy.online}</li>}
          </ul>
        </>}
        {error && <p className="teams-error" role="alert">{error}</p>}
        {targets.length > 0 && <button type="submit" className="teams-primary" disabled={sending || !target || !validDirectory} aria-busy={sending}><ArrowRightLeft size={16} aria-hidden />{copy.confirm}</button>}
      </form>
    </TeamDialog>
  );
}
