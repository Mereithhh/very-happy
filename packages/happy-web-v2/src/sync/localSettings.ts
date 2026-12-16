import * as z from 'zod';

//
// Schema
//

export const LocalSettingsSchema = z.object({
    // Developer settings (device-specific)
    debugMode: z.boolean().describe('Enable debug logging'),
    devModeEnabled: z.boolean().describe('Enable developer menu in settings'),
    voiceUpsellOverride: z.enum(['control', 'show-paywall-before-first-voice-chat', 'voice-onboarding-and-upsell']).nullable().describe('Developer-only local override for the voice-upsell PostHog flag'),
    happyBotEntryVisible: z.boolean().describe('Show the optional Happy Bot navigation entry on this device'),
    commandPaletteEnabled: z.boolean().describe('Enable CMD+K command palette (web only)'),
    themePreference: z.enum(['light', 'dark', 'adaptive']).describe('Theme preference: light, dark, or adaptive (follows system)'),
    markdownCopyV2: z.boolean().describe('Replace native paragraph selection with long-press modal for full markdown copy'),
    consoleLoggingEnabled: z.boolean().describe('Enable console output in production builds'),
    verboseLogging: z.boolean().describe('Log all network requests and responses'),
    zenMode: z.boolean().describe('Hide all sidebars and non-essential UI for focused work'),
    assistantTranscriptPinned: z.boolean().describe('Keep the /assistant text transcript open (desktop: right side panel)'),
    filesSidebarCollapsed: z.boolean().describe('Collapse the desktop files sidebar to a thin rail to save space'),
    // Safety: when on, new sessions default to a review-first permission mode
    // (the agent proposes changes before they are applied) instead of an
    // auto-apply mode. Device-local on purpose — it is a per-machine safety
    // preference, not a synced setting, so it carries no zod .default() footgun.
    newSessionReviewFirst: z.boolean().describe('Default new sessions to a review-first permission mode instead of auto-applying changes'),
    // CLI version acknowledgments - keyed by machineId
    acknowledgedCliVersions: z.record(z.string(), z.string()).describe('Acknowledged CLI versions per machine'),
    // One-time UI hints the user dismissed, keyed by hint id → dismissed-at (ms).
    // Device-local like acknowledgedCliVersions; no zod .default() (defaults
    // live in localSettingsDefaults only).
    dismissedHints: z.record(z.string(), z.number()).describe('Dismissed one-time UI hints (hint id → ms epoch)'),
    // Desktop sidebar width override (px) set by dragging the divider. null = use
    // the responsive default. Per-device (local).
    sidebarWidth: z.number().nullable().describe('User-dragged desktop sidebar width in px (null = responsive default)'),
    // Files-panel width override (px) set by dragging its divider — shared by
    // BOTH hosts (session FilesPanel sidebar + terminal file browser, B-088).
    // null = responsive default. Per-device (local) like sidebarWidth: panel
    // width is a screen-geometry preference, not account state.
    roomListWidth: z.number().nullable(),
    roomListCollapsed: z.boolean(),
    roomDrawerWidth: z.number().nullable(),
    roomPeekWidth: z.number().nullable(),
    filesPanelWidth: z.number().nullable().describe('User-dragged files panel width in px, shared by session and terminal hosts (null = responsive default)'),
    // What `/` shows when nothing is open: the classic empty-detail placeholder
    // ('normal') or the global Task Board ('board'). Device-local on purpose.
    homeView: z.enum(['normal', 'board']).describe('Home screen when nothing is open: empty detail or the task board'),
    // Task board layout: 'lifecycle' (default: running / waiting-on-me / done)
    // or 'tasks' (per-task swimlanes). 'status' is the RETIRED V1 four-state
    // layout — it must stay in the enum: localSettings is parsed as one blob
    // (safeParse below), so dropping a stored value would reset EVERY local
    // setting on that device. Renderers treat 'status' as 'lifecycle'.
    // Device-local like homeView — a view preference, not account state.
    boardLayout: z.enum(['status', 'tasks', 'lifecycle']).describe('Task board layout: lifecycle columns or per-task swimlanes (status = legacy alias of lifecycle)'),
    // Sidebar display mode: 'list' (full manual order) or 'status' (lifecycle
    // groups fed by the board classifier). The sidebar's third segment —
    // archived — is deliberately NOT representable here: it's a filter over a
    // different data set, not a display mode, and remembering it would strand
    // users in the archive view on every reload. Device-local like boardLayout.
    // Enum values are only ever ADDED (safeParse parses the whole blob — see
    // the boardLayout note above).
    sidebarView: z.enum(['list', 'status']).describe('Sidebar display mode: manual-order list or lifecycle status groups'),
    // B-208: one device-local lens over the already ordered list. `tag` keeps
    // B-091; the legacy boolean remains below so old saved blobs and rollbacks
    // stay readable. UI resolution gives an explicit legacy true precedence.
    sidebarGroupMode: z.enum(['none', 'workspace', 'tag']).describe('Sidebar list grouping lens'),
    // B-091: 列表 view only — render the list grouped by each row's first tag
    // (untagged rows in a trailing 未分组 section). Device-local like
    // sidebarView: a display-mode preference, not account state. NO .default()
    // (localSettings is device-local so the synced-settings footgun doesn't
    // apply, but the schema stays uniform: defaults live in
    // localSettingsDefaults only).
    sidebarGroupByTag: z.boolean().describe('Group the sidebar list view by each session\'s first tag'),
    // B-647: the list lens since projects — 'project' (default; unassigned
    // sessions sub-grouped by folder) or 'none'. A NEW field rather than a new
    // `sidebarGroupMode` value: saved blobs carry the old default 'none', so
    // reusing that field could not move existing devices to the new default.
    // `sidebarGroupMode` / `sidebarGroupByTag` stay readable (add-only) and are
    // mirrored for an old-Web rollback; tag grouping is gone from the menu.
    // B-675 (Owner 2026-10-21): tag grouping is back beside projects — 'tag'
    // is an ADDED value. Rolling the Web back past B-675 on a device that
    // picked it resets that device's local settings (whole-blob safeParse —
    // see boardLayout), the accepted cost of every enum addition here.
    // Default stays 'project'; nothing switches a device's lens automatically.
    sidebarViewButtons: z.boolean().describe('Show conversation view buttons on this device'),
    sidebarGrouping: z.enum(['project', 'tag', 'none']).describe('Sidebar list grouping: by project (default), by first tag, or flat'),
    // B-647: one-time 「标签分组已合并到项目」 notice — retired by B-675; kept readable (add-only).
    projectsTagNoticeDismissed: z.boolean().describe('The tag-grouping-merged-into-projects notice was dismissed'),
    // B-675: one-time 「按标签分组回来了」 notice for devices that used tag grouping before B-647.
    tagGroupingBackNoticeDismissed: z.boolean().describe('The tag-grouping-is-back notice was dismissed'),
    // B-762 (B-760 D2): 不在项目中 is one flat area by default; folder sub-groups are an opt-in from its ⋯.
    sidebarUnassignedByFolder: z.boolean().describe('Sub-group sessions outside every project by folder'),
    // B-762: the 「放进同一个项目」 hint above a project-less sidebar was dismissed.
    sidebarProjectHintDismissed: z.boolean().describe('The put-chats-in-a-project hint was dismissed'),
    // Web terminal (mobile): line-input mode — a plain textarea below the key
    // bar composes whole lines (IME/dictation-friendly, no xterm composition
    // quirks) and sends them to the pty on Enter, instead of per-key input
    // through xterm's hidden textarea. Device-local on purpose: it's an
    // input-hardware preference (phone vs desktop), not an account preference.
    terminalInputBarMode: z.boolean().describe('Use the line-input bar (compose + send) instead of per-key input in the mobile web terminal'),
    // Web terminal: WHO owns the keyboard/IME state machine (B-093, spec
    // `specs/2026-08-terminal-input-ownership.md`).
    //   'xterm' — today's path: xterm's hidden helper textarea receives keys
    //             and composition events (+ the imeStuckGuard patch on top).
    //   'own'   — our own controlled input element owns them; xterm degrades
    //             to a renderer + key encoder, and its CompositionHelper can
    //             never be reached (the stuck-composition state that broke CJK
    //             input three times becomes UNREACHABLE by construction).
    // Device-local, like terminalInputBarMode: input hardware is a device
    // trait — and rolling back must not require a release. Enum values are
    // only ever ADDED (the whole blob is safeParse'd; dropping a stored value
    // would reset EVERY local setting on that device — see boardLayout).
    terminalInputOwnership: z.enum(['xterm', 'own']).describe('Who owns the web terminal keyboard/IME state machine: xterm (legacy) or our own input element'),
    // B-105 terminal mirror, two-level view preference (M-3③). Device-local on
    // purpose: "phone lives in structured, desktop lives in xterm" is the
    // intended shape, so the preference belongs to the device, not the account.
    // Level 1 — device default for terminals that have a mirror session.
    // Enum values are only ever ADDED (whole-blob safeParse — see boardLayout).
    terminalViewDefault: z.enum(['xterm', 'structured']).describe('Default face of a mirrored web terminal on this device: raw xterm or the structured chat view'),
    // B-110: file browser display order. Enum is safe here (ships with its
    // writer, unlike the per-terminal record above).
    fsBrowserSort: z.enum(['mtime', 'name']).describe('File browser ordering: newest-first by modification time, or by name'),
    // Level 2 — per-terminal override (terminalId → view), the
    // acknowledgedCliVersions record precedent. Values kept as plain strings
    // (NOT an enum) so one junk value can never fail the whole-blob safeParse
    // and reset every local setting; terminalViewPref.ts validates on read.
    // Pruned against daemonState.closedTerminals so it can't grow forever.
    terminalViewOverrides: z.record(z.string(), z.string()).describe('Per-terminal override of terminalViewDefault, keyed by terminalId'),
    // copy_to_clipboard pushes: silently write into this device's clipboard on
    // arrival (toast only). Off = every push lands in history + a clickable
    // "tap to copy" toast instead. Device-local on purpose: whether a browser
    // may auto-write its clipboard is a per-device trust/capability choice.
    clipboardAutoCopy: z.boolean().describe('Auto-copy incoming clipboard pushes into this device\'s clipboard'),
    // open_preview pushes (B-131): pop the file-preview overlay when a session
    // asks this account's web clients to look at a file. Device-local on
    // purpose — "every web client receives the push" is the delivery rule, so
    // whether a given screen may be interrupted by it is a per-device choice
    // (the phone in a pocket vs the desktop next to the terminal). NO
    // .default() here either: defaults live only in localSettingsDefaults.
    filePreviewReceive: z.boolean().describe('Open the file-preview overlay when an agent pushes a preview to this device'),
    // ⌘W/⌥W close-session guard, layer 1 (B-089): ask before the shortcut
    // archives the open chat session / closes the open terminal; OFF = act
    // immediately without a dialog. Device-local on purpose — whether the chord
    // even reaches the page depends on THIS device's client (installed PWA vs
    // browser tab), so the preference belongs to the device, not the account.
    closeViewConfirm: z.boolean().describe('Ask for confirmation before ⌘W/⌥W archives the open chat session or closes the open terminal'),
    // Layer 2: arm the browser's native beforeunload dialog while a session view
    // is open — the only thing that can interrupt ⌘W closing a real browser TAB.
    // Separate switch because it is a different mechanism with different costs
    // (it also fires on ⌘R / window close, and its UI belongs to the browser).
    closeTabWarning: z.boolean().describe('Ask the browser to confirm closing/reloading the tab while a session view is open'),
    // Prompt-notes dock (B-094). All device-local like filesPanelWidth: which
    // panel is open / how wide / which tabs are showing is screen geometry,
    // not account state — note CONTENT syncs via account KV (notesStore.ts).
    notesPanelOpen: z.boolean().describe('Notes dock visible (right-side panel on every route)'),
    notesPanelWidth: z.number().nullable().describe('User-dragged notes dock width in px (null = responsive default)'),
    notesOpenTabs: z.array(z.string()).describe('Note ids open as tabs in the notes dock, in tab order'),
    notesActiveTab: z.string().nullable().describe('Note id of the active notes-dock tab (null = list view)'),
    // B-117: the note open in the dock's split view (list on top, editor
    // below) — device-local selection, independent of pinned tabs.
    notesSplitNote: z.string().nullable().describe('Note id shown in the notes-dock split editor (null = none)'),
    // External todo panel (B-007). Device-local on purpose: the todo provider
    // is configured per MACHINE, and "which machine this browser looks at" is a
    // view preference, not account state. Nothing about the provider itself is
    // ever writable from the web (spec risk 1) — this is only an id pointer.
    todoMachineId: z.string().nullable().describe('Machine the /todos panel reads from (null = pick the first online machine)'),
    // 分组维度：'group'（provider 给的分组）| 'priority'（按优先级 = 四象限）。
    // ⚠️ 铁律：schema 里不写 .default()，默认值只放 localSettingsDefaults。
    todoGroupBy: z.enum(['group', 'priority']).describe('How the /todos panel buckets rows'),
    // B-613: tool/turn diff layout on wide containers. Device-local on purpose:
    // side-by-side only exists at ≥720px container width, so it is a screen
    // preference (desktop vs phone), not account state. Enum values are only
    // ever ADDED (whole-blob safeParse — see boardLayout). No .default().
    diffLayout: z.enum(['unified', 'split']).describe('Diff layout on wide containers: unified or side-by-side'),
    // B-1063: per-space desktop workbench tab bar visibility. Personal space
    // defaults OFF (the left sidebar already lists active sessions/projects);
    // Organization spaces default ON (multi-room + issue + shared-session work).
    // Two booleans avoid enum safeParse rollback resets. No .default().
    workbenchTabsPersonal: z.boolean().describe('Show the desktop workbench tab bar in Personal space'),
    workbenchTabsOrg: z.boolean().describe('Show the desktop workbench tab bar in Organization spaces'),
    // B-1069: show the per-turn changed-files summary ("Changed N files · Prepare commit / Review all")
    // below each finished reply. Defaults OFF so multi-turn chats stay quiet; the session header's
    // files/changes panel still lists every uncommitted change. No .default().
    showTurnDiffSummary: z.boolean().describe('Show the per-turn changed-files summary below each finished reply'),
});

//
// NOTE: Local settings are device-specific and should NOT be synced.
// These are preferences that make sense to be different on each device.
//

const LocalSettingsSchemaPartial = LocalSettingsSchema.passthrough().partial();

export type LocalSettings = z.infer<typeof LocalSettingsSchema>;

//
// Defaults
//

export const localSettingsDefaults: LocalSettings = {
    debugMode: false,
    devModeEnabled: false,
    voiceUpsellOverride: null,
    // very-happy: CMD+K command palette on by default (web product feature).
    happyBotEntryVisible: true,
    commandPaletteEnabled: true,
    // very-happy: dark is the Console brand default (deck v2). Users can still
    // pick light/adaptive in Settings → Appearance.
    themePreference: 'dark',
    markdownCopyV2: false,
    consoleLoggingEnabled: false,
    verboseLogging: false,
    zenMode: false,
    assistantTranscriptPinned: false,
    // Default the desktop files sidebar to a thin rail so it doesn't eat ~25%
    // of width when there are no diffs; one click expands it (and it persists).
    filesSidebarCollapsed: true,
    // Fresh devices start conservatively. localSettingsParse preserves the
    // historical false value for any pre-existing settings blob that predates
    // this field, so established Owner/user workflows do not silently change.
    newSessionReviewFirst: true,
    acknowledgedCliVersions: {},
    dismissedHints: {},
    sidebarWidth: null,
    roomListWidth: null,
    roomListCollapsed: false,
    roomDrawerWidth: null,
    roomPeekWidth: null,
    filesPanelWidth: null,
    // Safe default: existing users keep the current home screen.
    homeView: 'normal',
    // Default = the lifecycle view (management by task completion).
    boardLayout: 'lifecycle',
    // Existing users keep the current sidebar (manual-order list).
    sidebarView: 'list',
    // Start with a flat, reorderable list; saved grouping choices remain intact.
    sidebarGroupMode: 'none',
    // Flat list by default; tag grouping is an opt-in lens.
    sidebarGroupByTag: false,
    // B-647: projects are the default organisation.
    sidebarViewButtons: false,
    sidebarGrouping: 'project',
    projectsTagNoticeDismissed: false,
    tagGroupingBackNoticeDismissed: false,
    sidebarUnassignedByFolder: false,
    sidebarProjectHintDismissed: false,
    // Default to per-key mode: it's the full-fidelity terminal; users who hit
    // IME pain opt into the line-input bar from the key bar toggle.
    terminalInputBarMode: false,
    // ⚠️ ROLLED BACK to 'xterm' the same day (2026-08-14). Owner field report on
    // the flipped default: Chinese IME still produced only English, plus a green
    // bar tracking the cursor (= the overlay itself, which must be invisible at
    // rest). Root cause not yet known.
    //
    // The process failure that let this ship: the hard gate
    // (`term-input-goldendiff.mjs`) covers NON-TEXT keys only — its README lists
    // "可打印字符与 IME 全线" as an explicit blind spot, and the spec's IME
    // replay scenarios (A–E) were never run. A gate that does not exercise the
    // very failure mode being fixed is not a gate for it. Do not flip this back
    // to 'own' until an IME replay harness reproduces real composition on the
    // new path and passes.
    terminalInputOwnership: 'xterm',
    // B-105: xterm stays the default face — structured is an opt-in lens.
    terminalViewDefault: 'xterm',
    // B-110: Owner-specified default — newest files on top.
    fsBrowserSort: 'mtime',
    terminalViewOverrides: {},
    // Default on: the tool exists to land text in the clipboard without
    // ceremony; the failure path degrades to the tap-to-copy toast.
    clipboardAutoCopy: true,
    // Default on: the tool only fires when the agent was asked to show
    // something, and the overlay never steals focus. One switch turns it off
    // per device (the phone case).
    filePreviewReceive: true,
    // Both close guards default ON (Owner request): losing the open view to a
    // stray ⌘W is the annoyance; one switch each turns them back off.
    closeViewConfirm: true,
    closeTabWarning: true,
    notesPanelOpen: false,
    notesPanelWidth: null,
    notesOpenTabs: [],
    notesActiveTab: null,
    notesSplitNote: null,
    todoMachineId: null,
    todoGroupBy: 'group',
    diffLayout: 'unified',
    workbenchTabsPersonal: false,
    workbenchTabsOrg: true,
    showTurnDiffSummary: false,
};
Object.freeze(localSettingsDefaults);

//
// Parsing
//

export function localSettingsParse(settings: unknown): LocalSettings {
    const parsed = LocalSettingsSchemaPartial.safeParse(settings);
    if (!parsed.success) {
        return { ...localSettingsDefaults };
    }
    const isLegacySavedDevice = !!settings
        && typeof settings === 'object'
        && !Array.isArray(settings)
        && !Object.prototype.hasOwnProperty.call(settings, 'newSessionReviewFirst');
    return {
        ...localSettingsDefaults,
        ...parsed.data,
        ...(isLegacySavedDevice ? { newSessionReviewFirst: false } : {}),
    };
}

//
// Applying changes
//

export function applyLocalSettings(settings: LocalSettings, delta: Partial<LocalSettings>): LocalSettings {
    return { ...localSettingsDefaults, ...settings, ...delta };
}
