import { NewProjectChat } from '@/app/NewProjectChat';
import { useWorkspaceStore } from '@/sync/workspaceStore';
/**
 * B-516: header + body of an optimistic pending session page. The layout
 * slots are SessionDetailScreen's own (single tree), so the composer below
 * stays mounted when the page turns into the real session.
 */
import { useEffect, useMemo, useState } from 'react';
import { projectSettingsPath } from '@/screens/projects/projectSettings';
import { useNavigate } from 'react-router-dom';
import { flushPendingDrafts } from '@/app/draftFlush';
import { Summary } from '@/ui/Summary';
import { Bookmark, Bot, Check, ListEnd, Paperclip, Trash2 } from 'lucide-react';
import { BackButton } from '@/app/BackButton';
import { storage, useAllMachines, useSetting } from '@/sync/storage';
import { sync } from '@/sync/sync';
import { Button, Combobox, Spinner, SuggestInput, toast } from '@/ui';
import type { SelectOption } from '@/ui';
import { useTranslation } from '@/i18n/useTranslation';
import type { PendingAgent, PendingSessionRecord } from '@/sync/pendingSessions';
import { pendingDraft, pendingSessions, useAdoptableSession } from '@/sync/pendingSessionsRuntime';
import { mainAgentCopy } from '@/assistant/mainAgentCopy';
import { askOrOpenMainAgent, draftArrangeText } from '@/assistant/mainAgentEntries';
import { isMachineOnline } from '@/utils/machineUtils';
import { sessionAgentLabel } from './sessionAgentLabel';
import { launchIssue, isAgentOffered, SESSION_AGENTS } from '@/utils/agentAvailability';
import { resolveNewSessionPermissionMode } from '@/sync/agentDefaults';
import { launcherReportsRunFacts } from '@/sync/followLatestDisplay';
import { machineCliVersion } from '@/app/staleWrapperPolicy';
import { useProjects } from '@/sync/projects';
import { suggestProjectFor } from '@/screens/projects/projectSuggestion';
import { draftDirectorySuggestions, draftProjectHint, resolveHomePath } from './draftTarget';
import { SpawnAccountPicker } from '@/components/accounts/SpawnAccountPicker';
import { accountErrorText } from '@/components/accounts/accountText';
import { agentProfileSetDefault } from '@/sync/agentProfileOps';
import { projectSpawnAccount, readMachineAgentProfiles } from '@/sync/agentProfiles';
import { accountSettingsHref } from './sessionAccount';
import { projectAccountsOf } from '@/sync/accountChoice';
import {
    computeNewSessionDefaultsPlan,
    isDirectoryBookmarked,
    toggleDirectoryBookmark,
    type PathPresetItem,
} from './newSessionDefaults';
import './header.css';
import './input.css';
import './pendingSession.css';

function basename(path: string): string {
    const trimmed = path.replace(/\/+$/, '');
    return trimmed.slice(trimmed.lastIndexOf('/') + 1) || trimmed;
}

function newPresetId(): string {
    const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
    return c?.randomUUID ? c.randomUUID().replace(/-/g, '').slice(0, 12) : Math.random().toString(36).slice(2, 14);
}

export function PendingSessionHeader({ record }: { record: PendingSessionRecord }) {
    const { t } = useTranslation();
    const machineName = storage((s) => {
        const meta = s.machines[record.machineId]?.metadata;
        return meta?.displayName || meta?.host || record.machineId.slice(0, 8);
    });
    const status = record.state === 'draft'
        ? t('pendingSession.draft')
        : record.state === 'failed'
        ? t('pendingSession.sidebarFailed')
        : record.state === 'needs-approval'
            ? t('pendingSession.sidebarNeedsApproval')
            : record.state === 'landed'
                ? t('pendingSession.connecting')
                : record.waitingForModels
                    ? t('pendingSession.waitingForModels', { machine: machineName })
                    : t('pendingSession.starting');
    const busy = record.state === 'spawning' || record.state === 'landing' || record.state === 'landed';
    return (
        <header className="ch ps-head" data-pending-state={record.state}>
            <BackButton />
            <div className="ch-main">
                <span className="ch-title">{basename(record.path) || t('newSessionModal.chatTitle')}</span>
                <span className="ps-head-sub mono" title={`${machineName} · ${record.path}`}>{sessionAgentLabel(record.agent, record.agent)} · {machineName} · {record.path}</span>
            </div>
            <div className="ch-status ps-head-status" role="status">
                {busy && <Spinner size={14} />}
                <span>{status}</span>
            </div>
        </header>
    );
}

export function PendingSessionBody({ record }: { record: PendingSessionRecord }) {
    const { t } = useTranslation();
    const navigate = useNavigate();
    const adoptable = useAdoptableSession(record);
    const id = record.pendingId;
    const machineOffline = storage((s) => {
        const machine = s.machines[record.machineId];
        return !!machine && !isMachineOnline(machine);
    });

    // Another tab owns this record (and runs its spawn): show, don't act.
    if (!pendingSessions.isOwnedHere(id) && record.state !== 'landed') {
        return (
            <div className="ps-body">
                <section className="ps-card" role="status">
                    <p className="ps-card-text">{t('pendingSession.otherTab')}</p>
                </section>
                <PendingOutbox record={record} />
            </div>
        );
    }

    if (record.state === 'needs-approval') {
        return (
            <div className="ps-body">
                <section className="ps-card" role="alertdialog" aria-labelledby={`${id}-title`}>
                    <div className="ps-card-title" id={`${id}-title`}>{t('pendingSession.needsApprovalTitle')}</div>
                    <p className="ps-card-text">{t('pendingSession.needsApprovalMessage', { directory: record.approvalDirectory ?? record.path })}</p>
                    <div className="ps-card-actions">
                        <Button variant="ghost" onClick={() => pendingSessions.declineDirectory(id)}>{t('common.cancel')}</Button>
                        <Button variant="primary" onClick={() => pendingSessions.approveDirectory(id)}>{t('pendingSession.createAndStart')}</Button>
                    </div>
                </section>
                <PendingOutbox record={record} />
            </div>
        );
    }

    if (record.state === 'failed') {
        const title = record.failure === 'interrupted'
            ? t('pendingSession.interruptedTitle')
            : record.failure === 'directory-declined'
                ? t('pendingSession.declinedTitle')
                : t('pendingSession.failedTitle');
        const detail = record.failure === 'interrupted' ? t('pendingSession.interruptedMessage') : record.error;
        return (
            <div className="ps-body">
                <section className="ps-card ps-card--failed" role="alert">
                    <div className="ps-card-title">{title}</div>
                    {detail && <p className="ps-card-text ps-card-error">{detail}</p>}
                    {machineOffline && record.failure !== 'directory-declined' && <p className="ps-card-text">{t('pendingSession.machineOffline')}</p>}
                    {record.textReturned && <p className="ps-card-text">{t('pendingSession.textKept')}</p>}
                    {record.deferred && record.outbox.length > 0 && <p className="ps-card-text">{t('pendingSession.failedDraftKept')}</p>}
                    {adoptable && (
                        <div className="ps-adopt">
                            <span>{t('pendingSession.adoptFound')}</span>
                            <Button variant="secondary" onClick={() => pendingSessions.adopt(id, adoptable)}>{t('pendingSession.adopt')}</Button>
                        </div>
                    )}
                    <div className="ps-card-actions">
                        {record.deferred
                            ? <Button variant="ghost" onClick={() => pendingSessions.backToDraft(id)}>{t('pendingSession.backToDraft')}</Button>
                            : <Button variant="ghost" onClick={() => navigate('/')}>{t('common.back')}</Button>}
                        <Button variant="primary" onClick={() => pendingSessions.retry(id)}>{t('common.retry')}</Button>
                    </div>
                </section>
                <PendingOutbox record={record} />
            </div>
        );
    }

    if (record.state === 'draft') {
        return (
            <div className="ps-body">
                <DraftTarget record={record} />
            </div>
        );
    }

    return (
        <div className="ps-body">
            <PendingOutbox record={record} />
        </div>
    );
}

function machineLabel(meta: { displayName?: string; host?: string } | null | undefined, id: string): string {
    return meta?.displayName || meta?.host || id.slice(0, 8);
}

/**
 * B-801: the draft page's 「发到哪里」 — agent, machine and directory stay
 * editable until the first send (model / permission / effort sit in the
 * composer as on any session), plus where the session lands project-wise.
 */
function DraftTarget({ record }: { record: PendingSessionRecord }) {
    const { t, lang } = useTranslation();
    const navigate = useNavigate();
    const zh = lang.startsWith('zh');
    const id = record.pendingId;
    const machines = useAllMachines({ includeOffline: true });
    const defaultAgent = useSetting('newSessionAgent');
    const recents = useSetting('recentMachinePaths');
    const presets = useSetting('sessionPathPresets') as PathPresetItem[] | undefined;
    const projectsSnap = useProjects();
    const machine = machines.find((m) => m.id === record.machineId);
    const homeDir = (machine?.metadata as { homeDir?: string } | undefined)?.homeDir;
    // B-1063: target configuration is expanded by default; manual collapse stays respected while typing.
    const [settingsOpen, setSettingsOpen] = useState(true);
    const [savingDefault, setSavingDefault] = useState(false);
    // Typed text stays as typed (`~/x`); the record gets the resolved path.
    const [directory, setDirectory] = useState(record.path);
    useEffect(() => { setDirectory((typed) => (resolveHomePath(typed.trim(), homeDir) === record.path ? typed : record.path)); }, [record.path, homeDir]);

    // B-849a: a machine whose CLI cannot report what this agent runs is marked
    // in the list, and the card names where the session lands.
    const oldCli = (m: (typeof machines)[number]) => !launcherReportsRunFacts(record.agent, { cliVersion: machineCliVersion(m) });
    const machineOptions: SelectOption[] = useMemo(() => [
        ...machines.filter(isMachineOnline).map((m) => ({ value: m.id, label: machineLabel(m.metadata, m.id), meta: launchIssue(m.metadata, record.agent, t) ?? (oldCli(m) ? t('pendingSession.draftOldCliTag') : undefined) })),
        ...machines.filter((m) => !isMachineOnline(m)).map((m) => ({ value: m.id, label: machineLabel(m.metadata, m.id), meta: t('pendingSession.draftOffline'), disabled: true })),
        ...(machine ? [] : [{ value: record.machineId, label: record.machineId.slice(0, 8), meta: t('pendingSession.draftOffline'), disabled: true }]),
    ], [machines, machine, record.machineId, record.agent, t]);
    const machineName = machine ? machineLabel(machine.metadata, machine.id) : record.machineId.slice(0, 8);
    const machineVersion = machine ? machineCliVersion(machine) : null;
    const issue = machine && isMachineOnline(machine) && launchIssue(machine.metadata, record.agent, t);
    const agentOptions: SelectOption[] = SESSION_AGENTS
        .filter((a) => a === record.agent || isAgentOffered(machine?.metadata, a))
        .map((a) => {
            const meta = launchIssue(machine?.metadata, a, t);
            return { value: a, label: sessionAgentLabel(a, a), ...(meta ? { disabled: true, meta } : {}) };
        });
    const suggestions = useMemo(
        () => draftDirectorySuggestions(record.machineId, recents ?? [], presets ?? []),
        [record.machineId, recents, presets],
    );
    const liveProjects = projectsSnap.projects.filter((p) => !p.archivedAt);
    const personal = useWorkspaceStore((s) => s.activeWorkspace.kind === 'personal');
    const joining = record.onSpawnedProject ? liveProjects.find((p) => p.id === record.onSpawnedProject!.projectId) : undefined;
    const suggested = suggestProjectFor({ machineId: record.machineId, path: record.path }, liveProjects);
    const projectHint = projectsSnap.status === 'ready' ? draftProjectHint(joining, suggested, zh) : null;

    const setAgent = (agent: string) => {
        const state = storage.getState();
        const next = agent as PendingAgent;
        pendingSessions.setTarget(id, {
            agent: next,
            permissionMode: resolveNewSessionPermissionMode(state.settings.agentDefaultOverrides, next, state.localSettings.newSessionReviewFirst),
        });
    };
    const commitDirectory = (value: string) => {
        setDirectory(value);
        const resolved = resolveHomePath(value.trim(), homeDir);
        if (resolved) pendingSessions.setTarget(id, { path: resolved });
    };

    const projectAccounts = projectAccountsOf(record.onSpawnedProject?.projectId, projectsSnap.projects);
    const hasProjectAccountOverride = Boolean(projectSpawnAccount(record.agent, { project: projectAccounts, machineId: record.machineId }));
    const machineProfiles = useMemo(() => readMachineAgentProfiles(machine), [machine]);
    const machineOnline = Boolean(machine && isMachineOnline(machine));
    const resolvedDirectory = resolveHomePath(directory.trim(), homeDir) || record.path;
    const defaultsPlan = useMemo(
        () => computeNewSessionDefaultsPlan({
            agent: record.agent,
            machineId: record.machineId,
            path: resolvedDirectory,
            accountChoice: record.agentProfileId,
            currentNewSessionAgent: defaultAgent,
            currentRecents: recents,
            machineProfiles,
            machineOnline,
            hasProjectAccountOverride,
        }),
        [record.agent, record.machineId, resolvedDirectory, record.agentProfileId, defaultAgent, recents, machineProfiles, machineOnline, hasProjectAccountOverride],
    );
    const bookmarked = isDirectoryBookmarked(presets, directory);

    const handleToggleBookmark = () => {
        const toggled = toggleDirectoryBookmark(presets, directory, newPresetId);
        if (!toggled) return;
        sync.applySettings({ sessionPathPresets: toggled.next });
    };

    const handleSaveDefault = async () => {
        if (!defaultsPlan.hasChanges || savingDefault) return;
        if (Object.keys(defaultsPlan.settingsDelta).length > 0) {
            sync.applySettings(defaultsPlan.settingsDelta);
        }
        if (defaultsPlan.accountDefaultChange) {
            setSavingDefault(true);
            try {
                const res = await agentProfileSetDefault(
                    defaultsPlan.accountDefaultChange.machineId,
                    defaultsPlan.accountDefaultChange.agent,
                    defaultsPlan.accountDefaultChange.accountId,
                );
                if (!res.ok) {
                    toast.error(accountErrorText(res, t));
                    return;
                }
                pendingSessions.setTarget(id, { agentProfileId: undefined });
            } finally {
                setSavingDefault(false);
            }
        }
        toast.success(t('pendingSession.savedAsDefault'));
    };

    return (
        <section className="ps-card ps-draft" data-testid="draft-target" aria-labelledby={`${id}-draft-title`}>
            <div className="ps-draft-heading">
                <div className="ps-card-title" id={`${id}-draft-title`}>{joining?.name ?? t('pendingSession.draftTitle')}</div>
                {personal && <NewProjectChat draft={{ projectId: joining?.id, target: { machineId: record.machineId, path: record.path } }} />}
            </div>
            <p className="ps-card-text ps-draft-destination">{machineName} · {record.path || t('pendingSession.draftMachine')}</p>
            {issue && <p className="ps-card-text" role="status">{sessionAgentLabel(record.agent, record.agent)} · {issue}</p>}
            <details className="ps-settings" open={settingsOpen} onToggle={(e) => setSettingsOpen(e.currentTarget.open)}>
                <Summary>{t('pendingSession.sessionSettings')}</Summary>
            <div className="ps-draft-grid">
                <label className="ps-draft-label" id={`${id}-agent`}>{t('pendingSession.draftAgent')}</label>
                <Combobox label={t('pendingSession.draftAgent')} labelledBy={`${id}-agent`} value={record.agent} onChange={setAgent} options={agentOptions} searchable={false} />
                <label className="ps-draft-label" id={`${id}-machine`}>{t('pendingSession.draftMachine')}</label>
                <Combobox label={t('pendingSession.draftMachine')} labelledBy={`${id}-machine`} value={record.machineId} onChange={(machineId) => pendingSessions.setTarget(id, { machineId })} options={machineOptions} />
                <label className="ps-draft-label" htmlFor={`${id}-dir`}>{t('pendingSession.draftDirectory')}</label>
                <div className="ps-draft-dir-row">
                    <SuggestInput
                        id={`${id}-dir`}
                        className="ps-draft-dir mono"
                        value={directory}
                        onValueChange={commitDirectory}
                        suggestions={suggestions}
                        placeholder="~/code/project"
                        spellCheck={false}
                        autoCapitalize="off"
                        autoCorrect="off"
                    />
                    <button
                        type="button"
                        className={`ps-draft-bookmark${bookmarked ? ' is-saved' : ''}`}
                        title={bookmarked ? t('pendingSession.removeDirectoryPreset') : t('pendingSession.saveDirectoryPreset')}
                        aria-label={bookmarked ? t('pendingSession.removeDirectoryPreset') : t('pendingSession.saveDirectoryPreset')}
                        aria-pressed={bookmarked}
                        disabled={!directory.trim()}
                        onClick={handleToggleBookmark}
                        data-testid="draft-dir-bookmark"
                    >
                        {bookmarked ? <Check size={15} aria-hidden /> : <Bookmark size={15} aria-hidden />}
                    </button>
                </div>
                {/* B-850c: the account it starts on (Q3: an unusable one is stopped here, before the first send). */}
                <SpawnAccountPicker machine={machine} machineName={machineName} agent={record.agent} value={record.agentProfileId}
                    onChange={(agentProfileId) => pendingSessions.setTarget(id, { agentProfileId })}
                    onFix={() => navigate(accountSettingsHref(record.machineId))} labelId={`${id}-account`}
                    project={projectAccountsOf(record.onSpawnedProject?.projectId, projectsSnap.projects)}
                    machineNameOf={(machineId) => { const m = storage.getState().machines[machineId]; return machineLabel(m?.metadata, machineId); }}
                    {...(record.onSpawnedProject?.projectId ? { onSetProjectAccount: () => navigate(projectSettingsPath(record.onSpawnedProject!.projectId, 'accounts')) } : {})} />
            </div>
            <div className="ps-draft-defaults">
                <p className="ps-card-text ps-draft-landing" data-testid="draft-landing">{t('pendingSession.draftLanding', { machine: machineName })}</p>
                <div className="ps-draft-default-actions">
                    <Button
                        size="sm"
                        variant="secondary"
                        disabled={!defaultsPlan.hasChanges || savingDefault}
                        loading={savingDefault}
                        onClick={() => void handleSaveDefault()}
                        data-testid="draft-save-default"
                    >
                        {defaultsPlan.hasChanges ? t('pendingSession.saveAsDefault') : <><Check size={13} aria-hidden /> {t('pendingSession.currentDefault')}</>}
                    </Button>
                    <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => navigate('/settings/models-accounts')}
                        data-testid="draft-open-defaults"
                    >
                        {t('pendingSession.editAllDefaults')}
                    </Button>
                </div>
            </div>
            </details>
            {machine && !isMachineOnline(machine) && <p className="ps-draft-warn" role="status">{t('pendingSession.machineOffline')}</p>}
            {machine && machineVersion && oldCli(machine) && <p className="ps-card-text ps-draft-warn" role="status" data-testid="draft-old-cli">{t('pendingSession.draftOldCli', { machine: machineName, version: machineVersion })}</p>}
            {projectHint && (joining || suggested) && <p className="ps-card-text ps-draft-project" data-testid="draft-project-hint">{projectHint}</p>}
            {/* B-991: not sure where to start it — hand the draft to the main agent (prefilled, not sent) */}
            <button type="button" className="ps-draft-arrange" data-testid="draft-arrange"
                onClick={() => { flushPendingDrafts(); askOrOpenMainAgent(draftArrangeText(mainAgentCopy(lang), pendingDraft(id), { agent: record.agent, machine: machineName, path: record.path }), lang); }}>
                <Bot size={14} aria-hidden />{mainAgentCopy(lang).draftArrange}
            </button>
        </section>
    );
}

/** Messages sent before the session exists. Same row style as the composer queue. */
function PendingOutbox({ record }: { record: PendingSessionRecord }) {
    const { t } = useTranslation();
    if (record.outbox.length === 0) return null;
    // A draft's first message is what is being started (B-801): 返回修改 takes it back instead.
    const removable = !record.deferred && (record.state === 'spawning' || record.state === 'needs-approval') && pendingSessions.isOwnedHere(record.pendingId);
    return (
        <section className="ci-queue ps-outbox" aria-label={t('pendingSession.outboxTitle')}>
            <div className="ci-queue-list">
                {record.outbox.map((item) => (
                    <div className="ci-queue-item" key={item.id} data-pending-outbox-item>
                        <ListEnd className="ci-queue-index" size={17} aria-hidden />
                        <span className="ps-outbox-text">
                            <span className="ci-queue-text">{item.text || t('session.chat.attachmentOnly')}</span>
                            {(item.attachments?.length ?? 0) > 0 && (
                                <span className="ps-outbox-files" data-pending-outbox-files>
                                    <Paperclip size={12} aria-hidden />{t('pendingSession.filesCount', { count: item.attachments!.length })}
                                </span>
                            )}
                            <span className="ps-outbox-hint">{record.deferred
                                ? (record.state === 'failed' ? t('pendingSession.notSent') : t('pendingSession.sending'))
                                : t('pendingSession.sendAfterStart')}</span>
                        </span>
                        <div className="ci-queue-actions">
                            {removable && (
                                <button
                                    type="button"
                                    className="ci-queue-action"
                                    onClick={() => pendingSessions.removeOutboxItem(record.pendingId, item.id)}
                                    aria-label={t('pendingSession.removeQueued')}
                                    title={t('pendingSession.removeQueued')}
                                ><Trash2 size={15} /></button>
                            )}
                        </div>
                    </div>
                ))}
            </div>
        </section>
    );
}
