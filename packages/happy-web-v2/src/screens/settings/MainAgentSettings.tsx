import { supportsAgentRoles } from '@/utils/agentAvailability';
import { isMainAgentEngine } from '@slopus/happy-wire';
import { MainEngineFields } from '@/screens/mainAgent/MainEngineFields';
import { launchOnMachine, mainEngineLabels, mainLaunchProblem, type MainAgentLaunch } from '@/assistant/mainAgentLaunch';
/**
 * Settings → Main agent (B-916a): which machine runs the account's one main
 * agent, its mounted skills folders, and additions to the outbound deny list.
 *
 * Machine = the KV pointer `vh.main-agent.v1` (moving spawns a fresh session
 * on the new machine and archives the old one). skillRoots / deniedTools =
 * KV `vh.main-agent-config.v1`; unknown fields in that blob are preserved on
 * write (later phases add quietHours etc.). Old CLIs are listed but disabled
 * with the upgrade reason — never a blind spawn.
 *
 * B-991 (P2-2): before it is enabled the page is just 「选机器 → 启用」; the
 * rest folds into 「高级」 (a search / ⌘K deep link to one of those rows opens
 * it). Once enabled: 「打开 app 先进主 agent」 (synced account setting).
 */

import { useEffect, useMemo, useState, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import * as Switch from '@radix-ui/react-switch';
import { Check, ChevronDown, Server } from 'lucide-react';
import { SettingsPage as Page, SettingsHeader as Header } from './SettingsLayout';
import { Button, ItemGroup, ItemList, Item, Spinner, toast } from '@/ui';
import { Modal } from '@/modal';
import { useAuth } from '@/auth/AuthContext';
import { useTranslation } from '@/i18n/useTranslation';
import { useAllMachines, useSetting } from '@/sync/storage';
import { sync } from '@/sync/sync';
import { machineLabel } from '@/utils/machineUtils';
import { mainAgentCopy } from '@/assistant/mainAgentCopy';
import { checkConfigLines, hasMainAgentGates, mainAgentSupported, rankMainAgentCandidates, DENIED_TOOLS_MAX, SKILL_ROOTS_MAX, type ConfigLinesCheck } from '@/assistant/mainAgent';
import { loadMainAgentConfig, saveMainAgentConfig, useMainAgentStore } from '@/assistant/mainAgentStore';
import { useMainAgentActions, useMainAgentPointerSync, useMainAgentState } from '@/assistant/useMainAgent';
import { MainAgentAutomationsSection } from './MainAgentAutomationsSection';
import '@/screens/mainAgent/mainAgent.css';
import { MainAgentSafetySection } from './MainAgentSafetySection';
import { MainAgentProactiveSettings } from './MainAgentProactiveSettings';
import { mainAgentAdvancedVisible } from './mainAgentSettingsModel';

export function MainAgentSettings() {
    const { lang, t } = useTranslation();
    const copy = mainAgentCopy(lang);
    const { credentials } = useAuth();
    useMainAgentPointerSync();
    const state = useMainAgentState();
    const actions = useMainAgentActions();
    const machines = useAllMachines({ includeOffline: true });
    const recommended = useMemo(() => rankMainAgentCandidates(machines)[0] ?? null, [machines]);
    const currentMachineId = state.kind === 'ready' ? state.machine?.id ?? state.session.metadata?.machineId ?? null
        : state.kind === 'upgrade' || state.kind === 'starting' ? state.machine.id : null;
    const currentSessionId = state.kind === 'ready' ? state.session.id : null;
    const activeMachine = machines.find(m => m.id === currentMachineId);
    const savedLaunch = useSetting('mainAgentLaunch');
    const [draft, setDraft] = useState<(MainAgentLaunch & { machineId: string }) | null>(null);
    const [destination, setDestination] = useState<(MainAgentLaunch & { machineId: string }) | null>(null);
    const activeFlavor = state.kind === 'ready' ? state.session.metadata?.flavor : null;
    const currentLaunch = launchOnMachine(currentMachineId ?? '', savedLaunch, isMainAgentEngine(activeFlavor) ? activeFlavor : undefined);
    const launch = draft && draft.machineId === currentMachineId ? draft : currentLaunch;
    const changed = currentLaunch.engine !== launch.engine || currentLaunch.agentProfileId !== launch.agentProfileId;
    const zh = lang.startsWith('zh');
    const [params] = useSearchParams();
    const [advancedOpen, setAdvancedOpen] = useState(false);
    const enabled = currentMachineId !== null;
    const showAdvanced = mainAgentAdvancedVisible({ enabled, open: advancedOpen, target: params.get('setting'), loading: state.kind === 'loading' });
    const startup = useSetting('mainAgentStartup') === true;

    const configStatus = useMainAgentStore((s) => s.configStatus);
    const config = useMainAgentStore((s) => s.config);
    const [roots, setRoots] = useState('');
    const [denied, setDenied] = useState('');
    const [saving, setSaving] = useState(false);
    useEffect(() => { if (credentials) void loadMainAgentConfig(credentials); }, [credentials]);
    useEffect(() => {
        if (configStatus !== 'ready') return;
        setRoots(config.skillRoots.join('\n'));
        setDenied(config.deniedTools.join('\n'));
    }, [configStatus, config]);
    // spec §6: validate before writing — invalid lines block the save and are named inline
    const rootsCheck = useMemo(() => checkConfigLines(roots, 'skillRoots'), [roots]);
    const deniedCheck = useMemo(() => checkConfigLines(denied, 'deniedTools'), [denied]);
    const valid = rootsCheck.invalid.length === 0 && !rootsCheck.tooMany && deniedCheck.invalid.length === 0 && !deniedCheck.tooMany;
    const dirty = configStatus === 'ready'
        && (rootsCheck.values.join('\n') !== config.skillRoots.join('\n') || deniedCheck.values.join('\n') !== config.deniedTools.join('\n'));
    const gates = state.kind === 'ready' ? hasMainAgentGates(state.session) : null;
    const problem = (c: ConfigLinesCheck, max: number) => c.invalid.length
        ? copy.invalidLines(c.invalid.slice(0, 3).join(', ') + (c.invalid.length > 3 ? ' …' : ''))
        : c.tooMany ? copy.tooMany(max) : null;
    const rootsProblem = problem(rootsCheck, SKILL_ROOTS_MAX);
    const deniedProblem = problem(deniedCheck, DENIED_TOOLS_MAX);

    const onSave = async () => {
        if (!credentials) return;
        setSaving(true);
        try {
            const ok = await saveMainAgentConfig(credentials, { skillRoots: rootsCheck.values, deniedTools: deniedCheck.values });
            if (ok) toast.success(copy.settingsSaved);
            else toast.error(copy.settingsSaveFailed);
        } catch {
            toast.error(copy.settingsSaveFailed);
        } finally {
            setSaving(false);
        }
    };

    const target = machines.find(m => m.id === destination?.machineId && m.id !== currentMachineId);
    const destinationBox = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (target) destinationBox.current?.scrollIntoView?.({ block: 'nearest' });
    }, [target?.id]);
    const onPickMachine = (machineId: string) => {
        if (machineId === currentMachineId || actions.spawning) return;
        setDestination({ machineId, ...launchOnMachine(machineId, savedLaunch, currentLaunch.engine) });
    };
    const needsRoleUpgrade = !!currentSessionId && !!target && !supportsAgentRoles(target.metadata);
    const confirmDestination = async () => {
        if (!destination || !target?.active || needsRoleUpgrade || actions.spawning || mainLaunchProblem(target, destination, zh)) return;
        const { machineId, ...next } = destination;
        const label = machineLabel(target);
        if (currentSessionId && !(await Modal.confirm(copy.settingsMoveConfirm(label)))) return;
        const opened = currentSessionId ? await actions.replace(machineId, currentSessionId, next) : await actions.enable(machineId, { launch: next });
        if (opened) { setDestination(null); setDraft(null); }
    };

    return (
        <Page>
            <Header title={copy.settingsTitle} subtitle={t('settingsMainAgent.subtitle')} />
            <ItemList>
                <ItemGroup settingId="mainAgent.machine" title={copy.settingsMachine} footer={copy.settingsMachineHint}>
                    {machines.length === 0 && <Item title={copy.noMachine} />}
                    {machines.map((m) => {
                        const supported = mainAgentSupported(m);
                        const current = m.id === currentMachineId;
                        const cannotMove = !current && !!currentSessionId && !supportsAgentRoles(m.metadata);
                        const reason = !supported
                            ? copy.upgradeBody(machineLabel(m), m.metadata?.happyCliVersion ?? copy.unknownVersion)
                            : !m.active ? copy.statusOffline : cannotMove ? t('newSessionModal.updateMachineCli') : undefined;
                        const disabled = !current && (!supported || cannotMove || !m.active || actions.spawning);
                        return (
                            <Item
                                key={m.id}
                                title={<>{machineLabel(m)}{recommended?.id === m.id && <span className="ma-machine-badge ma-machine-badge--inline">{copy.recommended}</span>}</>}
                                subtitle={reason ?? m.metadata?.platform}
                                left={<Server size={16} />}
                                right={current ? <Check size={16} aria-label={copy.settingsMachine} /> : actions.spawning ? <Spinner size={14} /> : undefined}
                                onClick={disabled || current ? undefined : () => void onPickMachine(m.id)}
                                disabled={disabled}
                            />
                        );
                    })}
                    {target && destination && (
                        <div className="ma-engine-settings" data-testid="ma-destination" ref={destinationBox}>
                            <strong>{machineLabel(target)}</strong>
                            <MainEngineFields machine={target} value={destination} change={next => setDestination({ ...next, machineId: target.id })} />
                            <div className="ma-destination-actions">
                                <Button variant="ghost" disabled={actions.spawning} onClick={() => setDestination(null)}>{zh ? '取消' : 'Cancel'}</Button>
                                <Button variant="primary" loading={actions.spawning}
                                    disabled={!target.active || needsRoleUpgrade || !!mainLaunchProblem(target, destination, zh)}
                                    onClick={confirmDestination}>
                                    {currentSessionId ? (zh ? '迁移主对话' : 'Move main chat') : (zh ? '启用主 Agent' : 'Enable main agent')}
                                </Button>
                            </div>
                        </div>
                    )}
                    {actions.spawnError && <Item title={<span className="tg-error">{actions.spawnError}</span>} />}
                </ItemGroup>


                {!enabled && state.kind !== 'loading' && (
                    <button type="button" className="ma-settings-advanced" aria-expanded={showAdvanced} aria-controls="main-agent-advanced-body" data-testid="main-agent-advanced"
                        onClick={() => setAdvancedOpen((v) => !v)}>
                        <span className="ma-settings-advanced-title">{copy.settingsAdvanced}</span>
                        <span className="ma-settings-advanced-hint">{copy.settingsAdvancedHint}</span>
                        <ChevronDown size={16} aria-hidden className="ma-settings-advanced-chevron" />
                    </button>
                )}
                {/* folded rows stay mounted (search anchors, config load); `hidden` keeps them off screen */}
                <div id="main-agent-advanced-body" className="ma-settings-advanced-body" hidden={!showAdvanced} data-testid="main-agent-advanced-body">
                {activeMachine && !target && <ItemGroup title={zh ? '执行器与账号' : 'Agent and account'}>
                    <div className="ma-engine-settings">
                        <MainEngineFields machine={activeMachine} value={launch} change={next => setDraft({ ...next, machineId: activeMachine.id })} />
                        {changed && <Button variant="primary" loading={actions.spawning}
                            disabled={!activeMachine.active || !!mainLaunchProblem(activeMachine, launch, zh)}
                            onClick={async () => {
                                const label = mainEngineLabels[launch.engine];
                                if (!await Modal.confirm(zh ? `用 ${label} 新建主对话？原对话会在启动成功后归档。` : `Start a new main chat with ${label}? The previous chat will be archived after launch.`)) return;
                                if (await actions.replace(activeMachine.id, currentSessionId, launch)) setDraft(null);
                            }}>{zh ? '切换并新建对话' : 'Switch and start a new chat'}</Button>}
                    </div>
                </ItemGroup>}
                <ItemGroup settingId="mainAgent.startup" title={copy.settingsStartup} footer={copy.settingsStartupHint}>
                    <Item title={copy.settingsStartup}
                        right={<Switch.Root className="set-switch vh-hit" checked={startup} aria-label={copy.settingsStartup}
                            onCheckedChange={(v) => sync.applySettings({ mainAgentStartup: v })}><Switch.Thumb className="set-switch__thumb" /></Switch.Root>} />
                </ItemGroup>

                <MainAgentProactiveSettings />

                <ItemGroup settingId="mainAgent.skillRoots" title={copy.settingsSkillRoots} footer={copy.settingsSkillRootsHint}>
                    <div className="ma-settings-field">
                        <textarea className="ma-settings-textarea mono" rows={3} value={roots} spellCheck={false}
                            aria-label={copy.settingsSkillRoots} placeholder="~/skills"
                            disabled={configStatus !== 'ready'} aria-invalid={!!rootsProblem} onChange={(e) => setRoots(e.target.value)} />
                        {rootsProblem && <p className="tg-error ma-settings-error">{rootsProblem}</p>}
                    </div>
                </ItemGroup>

                <ItemGroup settingId="mainAgent.deniedTools" title={copy.settingsDenied} footer={<>{copy.settingsDeniedHint}{gates !== null && <span className="ma-settings-gates" data-gates={gates ? 'active' : 'missing'}> {gates ? copy.gatesActive : copy.gatesMissing}</span>}</>}>
                    <div className="ma-settings-field">
                        <textarea className="ma-settings-textarea mono" rows={3} value={denied} spellCheck={false}
                            aria-label={copy.settingsDenied} placeholder="mcp__*__*send*"
                            disabled={configStatus !== 'ready'} aria-invalid={!!deniedProblem} onChange={(e) => setDenied(e.target.value)} />
                        {deniedProblem && <p className="tg-error ma-settings-error">{deniedProblem}</p>}
                    </div>
                </ItemGroup>

                <MainAgentSafetySection machine={machines.find((m) => m.id === currentMachineId) ?? null} />
                <MainAgentAutomationsSection />

                <div className="ma-settings-actions">
                    {configStatus === 'error' && <span className="tg-error">{copy.settingsLoadFailed}</span>}
                    {configStatus === 'loading' && <Spinner size={14} />}
                    <span className="ma-settings-note">{copy.settingsStoredIn}</span>
                    <Button variant="primary" loading={saving} disabled={!dirty || !valid} onClick={() => void onSave()}>{copy.settingsSave}</Button>
                </div>
                </div>
            </ItemList>
        </Page>
    );
}

