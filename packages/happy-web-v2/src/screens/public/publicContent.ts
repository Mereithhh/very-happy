import { BROWSER_STORE_URL } from '@slopus/happy-wire';
import { PUBLIC_DOCS_ZH_HANS } from './publicContent.zhHans';

const agentTeamsDiagram = '/architecture/agent-teams.svg';
const dualPathRuntimeDiagram = '/architecture/dual-path-runtime.svg';
const regionalRealtimeDiagram = '/architecture/regional-realtime-plane.svg';
const sessionDataFlowDiagram = '/architecture/session-data-flow.svg';
const systemTopologyDiagram = '/architecture/system-topology.svg';

import { REPO_URL } from '@/app/attribution';
export const GITHUB_URL = REPO_URL;
export const INSTALL_COMMAND = 'npm install -g very-happy-cli';
export const BOOTSTRAP_COMMAND = `(\n  set -eu\n  vh_installer=$(mktemp)\n  trap 'rm -f "$vh_installer"' \\\n    EXIT HUP INT TERM\n  curl -fsSL \\\n    https://veryhappy.dev/install.sh \\\n    -o "$vh_installer"\n  sh "$vh_installer"\n)`;
export const LOGIN_COMMAND = 'very-happy auth login';
export const DAEMON_START_COMMAND = 'very-happy daemon start';
export const PROVIDER_KEY_COMMAND = `printf 'Anthropic API key: '
if [ -n "\${ZSH_VERSION:-}" ]; then
  read -rs "ANTHROPIC_API_KEY?Anthropic API key: "
else
  read -rsp "Anthropic API key: " ANTHROPIC_API_KEY
fi
printf '\\n'
export ANTHROPIC_API_KEY
very-happy doctor`;
export const PUBLIC_COMMAND_PROOF_EVENT = 'vh:public-command-proof-open';

export type DocBlock =
  | { type: 'p'; text: string }
  | { type: 'code'; code: string }
  | { type: 'list'; items: string[] }
  | { type: 'link'; href: string; label: string }
  | { type: 'image'; src: string; alt: string; caption: string }
  | { type: 'note'; text: string };

export type DocGroup = 'start' | 'work' | 'extend' | 'operate' | 'understand';
export const DOC_GROUP_ORDER: readonly DocGroup[] = ['start', 'work', 'extend', 'operate', 'understand'];

export type DocSection = { heading: string; blocks: DocBlock[] };
export type PublicDoc = {
  slug: string;
  label: string;
  summary: string;
  sections: DocSection[];
};

const PUBLIC_DOCS_SOURCE: PublicDoc[] = [
  {
    slug: 'context', label: 'Continue your work', summary: 'Switch screens, change coding agents or bring in an existing conversation. Start with whichever task you need.',
    sections: [
      { heading: 'Open the same session on your phone', blocks: [
        { type: 'p', text: 'Connect your computer and start a session. On your phone, sign in to the same server and account, select the same workspace and open that session. Check the last message before replying.' },
        { type: 'note', text: 'Your computer runs the task. Keep it awake and connected. If it goes offline, reconnect it before sending more work.' },
        { type: 'link', href: '/docs/quickstart', label: 'Connect your first machine' },
      ] },
      { heading: 'Change agents in a project', blocks: [
        { type: 'p', text: 'Open Projects and add the test command to the project instructions. Record a decision such as “Keep the existing API”. Anyone with access to that project may see these notes.' },
        { type: 'p', text: 'After Codex finishes editing, start a new Claude Code session in the same project and working directory. Ask “Which API decision applies here? Review the diff without editing files.” Compare the reply with the saved decision.' },
        { type: 'note', text: 'Each conversation has its own history. A different checkout needs the changes too. OpenClaw and mirrored terminals can belong to a project without receiving its instructions.' },
        { type: 'link', href: '/docs/projects', label: 'Check what a project session receives' },
      ] },
      { heading: 'Try a personal preference', blocks: [
        { type: 'p', text: 'Open Settings → Global Context. In the primary index, try “Start each review with the highest risk and one way to check it.” Use the example when the index is empty, edit it and save. Keep secrets out.' },
        { type: 'link', href: '/settings/context', label: 'Open Global Context' },
        { type: 'p', text: 'Start a fresh personal session in a supported agent and ask for a review. Try another agent with the same request. Check how each answers. The version shows what you saved. Delivery can fail and each model can respond differently.' },
        { type: 'p', text: 'To undo, remove the line or load a previous revision from History and save again. Existing messages stay unchanged. Keep the index short. The first turn can include up to 4 KiB of personal text. Agents with context_read can request sub-documents.' },
        { type: 'note', text: 'Delegated Bot runs exclude personal context by default. Keep native skills in their original tools and copy only the rules you choose. This editor does not sync local files, credentials or tool permissions.' },
      ] },
      { heading: 'Import a Claude Code or Codex chat', blocks: [
        { type: 'p', text: 'On the machine with the original conversation, open the machine page and choose Import a Claude Code conversation or Import a Codex conversation. Check the folder and title, then select the chat you want.' },
        { type: 'p', text: 'Claude Code imports a copy. Codex forks the thread. Check the latest exchange in the new chat. The original stays available and subsequent replies stay separate. Both can edit the same files, so let one finish before continuing in the other.' },
        { type: 'note', text: 'Import sends conversation history to your configured server. Review sensitive material first. Only import history you can share with its operator.' },
        { type: 'link', href: '/docs/security', label: 'Check the server trust model' },
        { type: 'link', href: '/docs/sessions', label: 'More about conversations and recovery' },
      ] },
    ],
  },
{
  "slug": "agent-teams",
  "label": "Very Happy Teams",
  "summary": "One goal, parallel coding agents, and results you can review.",
  "sections": [
    { heading: 'One goal. A team of coding agents.', blocks: [
      { type: 'p', text: 'Give a goal to a lead, let it delegate up to 32 parallel tasks to Claude Code, Codex, Antigravity (agy), or pi teammates in isolated Git worktrees, and follow the results in one workspace. Open "Just me & the lead" for a clean summary, or step into any member conversation when you want the detail.' },
      { type: 'image', src: agentTeamsDiagram, alt: 'Very Happy Teams: a goal reaches the lead, teammates work in parallel, and submitted results return for review', caption: 'SET A GOAL · DELEGATE · WORK IN PARALLEL · REVIEW RESULTS' },
      { type: 'list', items: ['Set the goal and choose a computer and Git project. The app prepares the lead with official collaboration instructions.', 'The lead can delegate independent assignments; the team view keeps tasks, member conversations, and results together—and if a host computer goes offline, you can move the team to another online machine.', 'Inspect the submitted work, accept it or return it for changes. Cleanup preserves unmerged code.'] },
    ] },
    {
      "heading": "Availability",
      "blocks": [
        {
          "type": "p",
          "text": "Teams is optional. Ordinary conversations, terminals, and history work without it. Each team uses one account and one execution machine. Your operator must enable it for your account, and that machine must run a compatible online daemon. Older servers or daemons do not silently fall back to a different agent."
        },
        {
          "type": "list",
          "items": [
            "Use managed Claude Code, Codex, Antigravity (agy), or pi sessions with each agent’s normal credentials. Teams does not include provider access.",
            "Choose the default agent, model, and concurrent work limit for new assignments. Existing members retain their current configuration.",
            "A teammate can delegate within its assignment. Automatic cross-machine routing and a guarantee of long-term unattended completion are not provided."
          ]
        }
      ]
    },
    {
      "heading": "Start a team in the app",
      "blocks": [
        {
          "type": "p",
          "text": "Choose Teams → New team, select a working folder and computer, and describe your goal. The team gets a project with its name unless you pick another. Very Happy starts the lead, provides the official collaboration instructions, and opens its conversation. By default the lead delegates rather than coding itself, runs independent tasks in parallel, keeps overlapping work apart, and records decisions with project_note in the team's project; link the team to a project so this context survives compaction and members can read it. No manual skill installation is needed in the app. To lead from an existing conversation, choose Start a team from this conversation in its More menu. The command below is only for terminal setup. Reading a skill alone does not connect an unmanaged terminal."
        },
        {
          "type": "code",
          "code": "very-happy teams install --host claude\n# Review the preview before applying:\nvery-happy teams install --host claude --apply\n# Use --host codex or --host pi for another host."
        },
        {
          "type": "note",
          "text": "The installer writes one shared skill under ~/.local/share/very-happy/skills/very-happy-teams and returns its absolute path. It does not edit host discovery settings or write through your personal skills tree. Preview the destination first. Managed sessions receive team tools from Very Happy. For pi, use the managed very-happy pi entry rather than assuming a plain pi terminal can receive background messages."
        }
      ]
    },
    {
      "heading": "Delegate, inspect, and review",
      "blocks": [
        {
          "type": "list",
          "items": [
            "In the sidebar's project tree a team sits inside its project, beside the project's own sessions. Select a team for its page, or expand it and select the lead (crown) or a member (name · task) to open that conversation; the row shows how many members need you, and a spinner while one runs. By tag and Recent list the lead with a team chip, and a member only while it waits for you. Members with no open task whose conversation is archived, stopped or idle for 7 days fold into one “N inactive” row in the sidebar and on the team page; open it to see them, their history, and reassign work (this device remembers the choice). Every conversation a team has had stays under it — the lead, sub-members, adopted leads and earlier sessions of a reused member, which fold into the same row. On the team page's workspace the Finished lane folds into one “Finished · N” row; open it to see the 20 most recently finished tasks, then Show more (this device remembers the choice per team). Task cards, the team goal, task details and the task pill in chat share one status: Running only while the member's session is in a turn; Idle · awaiting reply when the turn ended without a submission, Needs approval on a permission prompt, and Stopped · needs attention when its session is gone but the task was never submitted (details open the member's conversation, Transfer to or Cancel). Hide the Teams entry in Appearance settings if you do not use it.",
            "Delegation includes a goal, acceptance criteria, working directory, and agent. A teammate can delegate child tasks within its assignment.",
            "New teams default to No approvals for the lead and newly delegated members. Choose Ask when needed in team settings to enable routine approvals. Existing teams, sessions and queued operations keep their current mode. Open the linked session to inspect work; team messages use expandable cards. Delivery is not proof that the agent processed a message.",
            "A submitted result still needs acceptance. Accept, return for changes, cancel, or hand off in Teams; cancelling closes the unfinished subtree."
          ]
        },
        {
          "type": "note",
          "text": "Connecting an existing conversation establishes its scope and delivers the official instructions in the background. Team options choose the default agent/model and concurrent leaf work limit. Waiting parents yield to children; unmerged results remain preserved. Members whose work was accepted or cancelled and whose cleanup finished become inactive: they no longer count as members, and new work with the same agent, model and folder reuses them. Work delegated to a member still being cleaned up queues until the cleanup completes; if the cleanup fails after stopping the member, the work starts in a fresh worktree, and if it fails while still holding the member, the task shows Waiting for cleanup until you retry or mark it handled."
        }
      ]
    },
{
  "heading": "Schedule a message",
  "blocks": [
    {
      "type": "p",
      "text": "In Teams, create a one-time or recurring schedule for a specific teammate on the team machine. Enter the first local time and optionally an interval in whole minutes. Schedules persist on the server; the compatible daemon delivers to that recipient."
    },
    {
      "type": "note",
      "text": "Pause, resume, or cancel from the schedule list. These actions cannot recall a message whose delivery has already started. An offline bot keeps its pending message; it is not rerouted to a recent session. Cancel unfinished schedules before archiving a team."
    }
  ]
},
    {
      "heading": "Recovery and resource ownership",
      "blocks": [
        {
          "type": "p",
          "text": "Acceptance and cleanup are separate. Teams stops only its own managed workers. A worktree whose branch is pushed or merged (including squash merges) and that has no uncommitted files is removed, keeping the branch; one already removed counts as cleaned; uncommitted files or unpushed commits keep it, with the next step shown. Retry cleanup after pushing, or mark the entry as handled; handled entries fold away. Inspect the results, integrate the branch, and verify the old process stopped before recording a manual reconciliation. That action records your verification; it does not stop a process, delete files, or restart work."
        },
        {
          "type": "note",
          "text": "An unknown execution outcome must be checked before a new attempt. Do not interpret a timeout, idle event, or cancelled ledger entry as proof of process exit. Archive the team only after tasks, operations, and cleanup are resolved; its direct link remains readable."
        },
        {
          "type": "p",
          "text": "A member that fails to start shows the real cause. When the computer has confirmed the failed process is gone, it relaunches the same task with backoff, up to five attempts; if it still fails, fix the cause and choose Retry launch in the task details. An unconfirmed launch never relaunches by itself: confirm the old process stopped, then retry or cancel. Sending a message never restarts the agent. Reactivating a member always creates a fresh worktree from its original repository, even after its previous worktree was removed. A goal cannot be accepted while its lead still has open tasks; if a lead was already stopped that way, the team page offers Bring the lead back, which restarts it on the same computer and repository."
        }
      ]
    },
    {
      "heading": "Migrate from a private supervisor",
      "blocks": [
        {
          "type": "code",
          "code": "very-happy teams migration-preview --file /absolute/path/to/ledger.json"
        },
        {
          "type": "list",
          "items": [
            "Back up the original ledger, schedules, mappings, and worktrees. The preview is offline and never imports, spawns, or completes external tasks.",
            "Replace scheduled triggers and external Todo mappings before retiring them. Freeze old dispatch and verify in-flight sessions before enabling the new writer.",
            "Finished legacy rows remain history; review is not accepted, and done/stopped is not evidence of cleanup. Verify live sessions and results one by one.",
            "The manual task board remains independent. It is not the Teams scheduler, and neither system double-writes its tasks into the other.",
            "Retain old artifacts read-only until the replacement has been observed. Never run both dispatchers against the same task source."
          ]
        }
      ]
    }
  ]
},
  {
    slug: 'quickstart', label: 'Quick start', summary: 'Connect one machine, then use the Web/PWA as your daily workspace.',
    sections: [
      { heading: 'Recommended way to work', blocks: [
        { type: 'link', href: '/docs/context', label: 'Already connected? Switch devices, reuse instructions or import a chat' },
        { type: 'p', text: 'Treat the Web or installable PWA as the product surface you use every day. The CLI is the machine-side companion: install it once, pair the machine, start the background daemon, and return to it for diagnostics, automation, or an intentional local launch.' },
        { type: 'note', text: 'The Web still needs a connected daemon to reach local processes and files. “Web first” means the browser is the default interface, not that the machine-side CLI is optional.' },
      ] },
      { heading: 'Fast path: one command', blocks: [
        { type: 'p', text: 'On macOS or Linux, the Cloud bootstrap installs one exact published CLI version, runs local diagnostics, opens the normal one-time Web approval, and starts the detached machine daemon. It requires a supported Node.js runtime with npm.' },
        { type: 'code', code: BOOTSTRAP_COMMAND },
        { type: 'note', text: 'No node or npm command? Install a supported Node.js release first; npm is included with Node.js. Then rerun the same bootstrap. The script deliberately stops with this instruction instead of invoking sudo or silently installing a system runtime.' },
        { type: 'link', href: 'https://nodejs.org/en/download', label: 'Download Node.js from the official site' },
        { type: 'note', text: 'The command downloads the complete script to a random temporary file before execution and removes it afterward. Review the version-controlled install.sh before running remote code; hosted bytes can change with a Web release. It never invokes sudo, installs tmux, writes provider credentials, or enables optional Claude hooks. Run the downloaded script with --dry-run for an offline, no-mutation command preview. If you add a structured Claude credential afterward, restart the daemon so it inherits the new environment. Windows, self-hosted endpoints, and users who prefer explicit control should follow the manual steps below.' },
      ] },
      { heading: '1. Choose a relay', blocks: [
        { type: 'p', text: 'Use Very Happy Cloud at veryhappy.dev for the shortest path, or deploy your own relay first. A browser account and every connected CLI must use the same relay.' },
        { type: 'note', text: 'Very Happy Cloud is the fastest path. Self-hosting gives you control of the operator, access policy, storage, backups, and upgrades. Read Security & privacy when choosing a deployment for sensitive work.' },
      ] },
      { heading: '2. Check the machine', blocks: [
        { type: 'list', items: ['Required: Node.js 20.19+ within 20.x, 22.13+ within 22.x, or 24+, with npm. If both commands are missing, install Node.js first; npm is included.', 'Structured Claude: the CLI bundles the Agent SDK; configure Claude provider credentials for the daemon user. Native Claude terminal/mirror, Codex, Antigravity (agy), Gemini CLI, pi, DeepSeek Harness (dsh), OpenCode, and OpenClaw need their local command or gateway.', 'Recommended: tmux keeps Web terminals alive across browser disconnects. Without it, terminals use a non-durable direct shell.', 'Optional Claude terminal mirror: tmux 3.2 or newer. The normal structured Claude path does not require tmux or hooks.'] },
        { type: 'code', code: 'node --version\ntmux -V            # recommended; may be absent\nclaude --version  # or codex / agy / gemini / pi / dsh / opencode / openclaw' },
        { type: 'note', text: 'The CLI bundles ripgrep and difftastic on supported platforms. Provider credentials stay agent-local by default. If you explicitly run very-happy connect, the selected OpenAI, Anthropic, or Gemini OAuth credential is stored on your chosen deployment so Web-launched integrations can use it; this is currently used primarily by the Gemini path.' },
      ] },
      { heading: '3. Configure Claude credentials', blocks: [
        { type: 'p', text: 'Very Happy bundles the Claude Agent SDK, not Claude usage or a Claude account. For structured sessions, configure ANTHROPIC_API_KEY or a supported Bedrock, Vertex AI, or Foundry environment for the same OS user and startup environment that runs the daemon.' },
        { type: 'code', code: PROVIDER_KEY_COMMAND },
        { type: 'note', text: 'Doctor reports only the source category captured from the daemon, never the credential value. A service manager needs the credential in its own secret store or private environment file. Restart the daemon after changing credentials; exporting a value in an unrelated shell does not update an already-running service. The normal path keeps provider credentials local. very-happy connect is a separate relay-upload flow and is not required here.' },
      ] },
      { heading: '4. Create an account', blocks: [
        { type: 'p', text: 'Create an account with an email verification code (the recommended default), Google, or—when the relay enables it—a username and password. Registration may be closed, invite-only, or at capacity; existing accounts can still sign in when registration is paused.' },
        { type: 'p', text: 'On a phone or tablet, the site proactively offers to install Very Happy on your Home Screen. Android/Chromium opens its native install dialog after you tap Install; iPhone/iPad and browsers without that event show Share/browser-menu instructions. The same responsive UI remains available without installing.' },
      ] },
      { heading: '5. Connect a machine', blocks: [
        { type: 'code', code: `${INSTALL_COMMAND}\nvery-happy doctor\n${LOGIN_COMMAND}` },
        { type: 'p', text: 'The CLI opens a one-time browser approval page. Confirm it only if you started the command on the machine in front of you. Public and non-loopback deployments should use HTTPS.' },
      ] },
      { heading: '6. Start the machine daemon', blocks: [
        { type: 'code', code: DAEMON_START_COMMAND },
        { type: 'p', text: 'This starts a detached background process. The machine appears in Web while its daemon is connected. Run it again after a reboot unless your service manager starts it automatically. Run very-happy daemon status to see the non-secret Claude credential source captured at daemon startup. Install tmux for durable Web terminals; tmux 3.2 or newer is required for the optional Claude terminal mirror. Without tmux, Web terminals use a non-persistent direct-shell fallback.' },
      ] },
      { heading: '7. Start work', blocks: [
        { type: 'p', text: 'Return to Web and choose New session on the connected machine. That is the recommended daily path. Start structured Claude through the bundled Agent SDK, or open a Web terminal for a real shell or ordinary xterm-256color-compatible text TUI such as vim, lazygit, ssh, or a database console. The raw terminal path is not tied to a coding agent.' },
        { type: 'note', text: 'The Web terminal is an xterm.js surface with TERM=xterm-256color. Most common text TUIs work, but terminal-specific graphics or extensions such as sixel and Kitty graphics are not a compatibility promise.' },
        { type: 'code', code: 'cd /path/to/your/project\nvery-happy          # local Claude TUI; requires external claude\nvery-happy codex    # Codex\nvery-happy gemini   # Gemini CLI (--acp)\nvery-happy acp opencode  # OpenCode (ACP beta)\nvery-happy openclaw # OpenClaw gateway\nvery-happy acp -- your-agent --agent-specific-acp-flag' },
        { type: 'p', text: 'Local CLI modes require their matching command or gateway. Antigravity (agy), Gemini CLI, pi, and DeepSeek Harness (dsh) have built-in adapters; the beta Agent Client Protocol runner covers OpenCode and custom commands exposing a compatible ACP endpoint over stdio. OpenClaw uses its own local gateway protocol, not ACP. Run very-happy daemon status if the machine remains offline.' },
        { type: 'note', text: 'In a Web terminal, paste a clipboard image/file or drop a file to hand it to the selected machine. Terminal uploads are capped at 8 MB, staged under ~/.happy/uploads/terminal/, and return a path quoted for the daemon default shell at the cursor without pressing Enter. Larger uploads and native Windows path insertion require the current daemon.' },
        { type: 'p', text: 'Already have conversations from the claude CLI, the Claude Code desktop app, or claude.ai on that machine? Choose Import a Claude Code conversation from the + menu to continue one of them here; the Claude conversations guide explains what is copied.' },
      ] },
      { heading: '8. Learn the workspace', blocks: [
        { type: 'p', text: 'After the first machine connects, an account with no conversation or terminal opens the compact Help & getting started page automatically, including on mobile. Return any time from the top-left Very Happy mark or Settings. Start both a structured AI conversation and a real Web terminal; The guide shows Teams collaboration, My todos, and the official Teams skill installation command without expanding a topic. Other workspace tools remain in the detailed tour.' },
        { type: 'list', items: ['Command/Ctrl K searches actions, chats, and terminals; Command/Ctrl . opens saved prompts; Command/Ctrl J toggles scratch notes.', 'The top of the sidebar holds search and New session (one click starts a chat; ▾ lists projects, teams, terminals, imports and the rest), then the entries as labelled rows: Issues, Agent board (every agent that is running), Projects and Teams (without Issues: Projects, Teams, Automations and Todos), and More ▾ with Automations, Contacts and Feedback. Click a row to open it; More ▾ → Edit entries chooses which rows stay. Every entry can also be found by name in Command/Ctrl K. An account without a project or team also sees New project and New team rows. On the phone the entries sit under More ▾ next to Project and Team. A count appears at the end of the row (or on More ▾) when something needs you. Help is at the bottom of the sidebar, next to Settings.', 'The sidebar groups sessions by project. A folder group becomes a project in one click, and sessions in a project start with its instructions and decisions. Command/Ctrl Shift F, or the search button at the top of the sidebar, searches every session, including what was said on each online machine.', 'Files opens from conversation and terminal headers. File paths emitted by structured agent tools are clickable previews.', 'Teams is optional: create a team to prepare its lead and collaboration instructions automatically, or start from an existing managed conversation. Ordinary conversations remain unchanged. The Teams guide includes optional terminal skill setup.', 'My todos works immediately and syncs tasks with your account. External source optionally reads a provider configured on a machine. Saving a todo does not automatically delegate it to a team.', 'With optional Claude terminal hooks, a Claude process started in a Web terminal can switch between its native TUI and structured text transcript. This is Claude-specific.', 'Paste a clipboard image/file or drag a file onto a terminal to upload it to the selected machine and insert a safely quoted path without executing it.', 'Ask a managed agent to use copy_to_clipboard to send text to the browser. Settings → Channels controls automatic copy and clipboard history.'] },
        { type: 'note', text: 'Every keyboard path in this tour has a visible touch entry in the sidebar or session header. The full Keyboard & touch guide documents browser-reserved shortcut boundaries.' },
      ] },
      { heading: 'Main agent and briefing', blocks: [
        { type: 'p', text: 'Select Main agent in the sidebar or Open main agent in Command/Ctrl K to go to its full-page conversation. On desktop, the workspace sidebar stays available. On a phone, open the page from the top of the session list.' },
        { type: 'p', text: 'Select the waiting count in the session list to go straight to the briefing. When the briefing cannot fit beside the conversation, select Waiting in the page header to open it. Pick an option, reply, or mark a card handled. Cards from other sessions link to their source. Cards from the main agent show its name, and any that need your attention appear under Waiting on you.' },
        { type: 'p', text: 'Open board on a main agent card opens the full-page briefing. In a wide session, the temporary main agent panel and the session workspace take turns. Closing the main agent panel restores the workspace tab you were using.' },
      ] },
      { heading: 'Optional: use your browser', blocks: [
        { type: 'p', text: 'Preview a site in a chat or terminal without setup. For an agent to interact with a signed-in Chrome tab, install Very Happy Browser on the computer running the browser.' },
        { type: 'link', href: BROWSER_STORE_URL, label: 'Install Very Happy Browser for Chrome' },
        { type: 'link', href: '/docs/browser', label: 'Connect a tab or preview a site' },
      ] },
      { heading: 'Optional: mirror a hand-started Claude terminal', blocks: [
        { type: 'code', code: 'very-happy install-terminal-hooks\n# rollback\nvery-happy install-terminal-hooks --remove' },
        { type: 'p', text: 'SDK-backed Claude conversations work without this. The install command merges Very Happy SessionStart/SessionEnd entries into ~/.claude/settings.json (or $CLAUDE_CONFIG_DIR/settings.json) without removing foreign hooks. It only mirrors Claude started by hand inside a Very Happy Web terminal while the daemon is running.' },
      ] },
    ],
  },
  {
    slug: 'keyboard', label: 'Keyboard & touch', summary: 'Move between work, run commands, and keep native terminal shortcuts intact.',
    sections: [
      { heading: 'Command palette', blocks: [
        { type: 'p', text: 'Press Command K on macOS or Ctrl K on Windows and Linux to search actions, chats, terminals, and what was said in every conversation. Use Arrow Up and Arrow Down to move, Enter to run, and Escape to close. Chat and supported-terminal #tag filters use the same grammar as sidebar search.' },
        { type: 'list', items: ['Create a chat or terminal, including a terminal in a chosen directory.', 'Jump to a chat or terminal by name, machine, path, or session tag.', 'Open teams, clipboard history, notes, todo list, or settings.', 'Type two or more characters and a Conversation content group searches what was said in every session (a session whose title already matched shows its snippets under that row instead of appearing twice); a snippet opens the session at that message.', 'A filter row at the top narrows chats: status (archived left out by default; include archived, archived only, or waiting for you), project, machine, agent, and time.', 'Command/Ctrl Shift F and the sidebar search button open this same palette, so touch screens need no hardware keyboard.'] },
        { type: 'note', text: 'The palette does not send terminal input. On macOS, application-level shortcuts use Command so Ctrl K, Ctrl J, Ctrl N, and Ctrl R remain available to readline and the real agent TUI.' },
      ] },
      { heading: 'High-value shortcuts', blocks: [
        { type: 'list', items: ['Command/Ctrl Shift F: opens the same palette — search every session by title, project, #tag, or what was said; a snippet opens the session at the matching message.', 'Command/Ctrl P on a session page: find a file in the session’s folder. Typing @ in the message box searches the same list and inserts @path.', 'Command/Ctrl 1–9: switch to the corresponding visible sidebar row while the sidebar is mounted.', 'Command/Ctrl .: open saved shortcuts in the current chat or terminal; while open, 1–9 selects a preset.', 'Command/Ctrl J: toggle the notes panel from workspace routes.', 'Command/Ctrl R: edit the title and tags of the current chat or supported terminal when its visible sidebar row is mounted; otherwise the browser keeps Reload.', 'Command [ on macOS, or Alt Left Arrow outside an editable field: go back.', 'Command N in the installed macOS PWA, or Ctrl N on Windows/Linux outside editable and terminal input: create a terminal. Alt N is the browser-tab fallback outside editable fields.', 'Command W in the installed macOS PWA archives the current chat or closes the open terminal. By default, the first press opens the confirmation, which names the chat even right after a switch. If you turn confirmation off in Settings → Appearance, the first press right after a chat switch shows the new chat’s name and the second archives it. Alt W is the cross-platform fallback. Ctrl W remains browser/window behavior.'] },
        { type: 'note', text: 'Browsers reserve Command/Ctrl N and Command/Ctrl W in normal tabs, so the page cannot reliably intercept them. Very Happy does not pretend otherwise: install the PWA for those native-feeling chords, or use the documented Alt fallback. On routes without a closable session, close shortcuts remain browser behavior.' },
      ] },
      { heading: 'Caret keys in the message box', blocks: [
        { type: 'p', text: 'The message box leaves caret and selection keys to the browser, so they behave like any other text box — and the platforms differ.' },
        { type: 'list', items: ['macOS: Command Left / Right moves to the start or end of the line, Command Up / Down to the start or end of the text, and Shift Command Left / Right selects to the line start or end.', 'Windows and Linux: Home / End, Ctrl Home / Ctrl End, and Shift Home / Shift End do the same.'] },
        { type: 'note', text: 'On macOS, Home and End scroll instead of moving the caret (Safari leaves the caret where it is). While the / command list, the command palette or the file finder is open, only a bare Arrow Up / Arrow Down moves through results; with Shift or Command/Ctrl they edit the text.' },
      ] },
      { heading: 'Touch and mobile', blocks: [
        { type: 'p', text: 'Every keyboard-only workflow has a visible touch path: the sidebar search button for the command palette (search and commands in one place); header controls for files, notes and structured/terminal handoff, the New button for sessions, and Back controls plus edge swipe for navigation. The mobile terminal also exposes touch-first input controls rather than requiring a hardware keyboard.' },
        { type: 'p', text: 'In the ungrouped session list, open the row’s ⋯ menu or long-press it on a touch screen to move it up, down, or to the top of its priority level. The row menu also offers Copy title.' },
        { type: 'p', text: 'On phones the sidebar header collapses into search, new, and more icons, so the session list keeps most of the screen. Wide or long tables in a reply open full screen with the header row and first column pinned, and every dropdown row is a 44px touch target.' },
        { type: 'p', text: 'If updates stall on a touch device, pull down from the top of the session list or from the session header. Release when prompted to reconnect and catch up. Scroll to the top of the conversation itself to load older messages.' },
        { type: 'p', text: 'Installing as a PWA removes browser chrome and makes browser-reserved application chords available where the operating system delivers them. Installation is optional; the responsive Web UI remains fully usable in a normal tab.' },
        { type: 'p', text: 'The empty workspace, sidebar footer and page headers sit on a slow, layered ASCII field; conversations get a much fainter version that stays in the side margins, pauses while you scroll and slows down while the agent is working (a still texture on phones). On phones and low-power devices it draws fewer layers without live blur; it pauses in background tabs and off-screen, and shows a still frame when the system asks for reduced motion. Turn it off for this device in Settings → Appearance → Background motion.' },
      ] },
    ],
  },
  {
    slug: 'projects-teams-sessions', label: 'How projects, teams and sessions are organized', summary: 'What each one is, how they fit together, and which one to start with.',
    sections: [
      { heading: 'Three building blocks', blocks: [
        { type: 'p', text: 'A session does the work. A project holds what several sessions share. A team takes one goal, splits it into tasks, and returns results for review.' },
        { type: 'list', items: ['Session: one agent conversation — Claude Code, Codex, Gemini, pi or another supported agent — running on one machine in one working folder, with its own history, permissions and status.', 'Project: one long-running piece of work. It holds instructions you write, a log of decisions, findings and handoffs that agents record, one or more folders on any machine or repository, and the sessions and teams working on it.', 'Team: a lead session that delegates tasks to member sessions on one machine. Each member works in its own Git worktree and submits its result; the result is then accepted or returned for changes.'] },
      ] },
      { heading: 'How they fit together', blocks: [
        { type: 'list', items: ['A session belongs to at most one project, or to none. Sessions and teams outside every project appear under Not in a project.', 'A project can have several teams; a team belongs to at most one project.', 'Team leads and members are ordinary sessions. They join the team’s project through the team, so they read the same instructions and decisions as the project’s other sessions. Unlink the team and they leave the project; sessions you added directly stay.', 'A team has no context of its own: its shared context is its project’s. A team without a project still runs, but its members get no project instructions or decisions.', 'A project can span machines and repositories. A team runs on one machine under one account.', 'Web terminals can be filed in a project too; they are listed there but receive no project context.'] },
      ] },
      { heading: 'Which one to use', blocks: [
        { type: 'list', items: ['A one-off question or small change: a plain session. You do not need a project.', 'Ongoing work that many sessions touch over days, such as a feature, a migration or an area of a product: a project, so every new session starts with the same instructions and recorded decisions instead of being briefed again.', 'One goal that splits into independent pieces you want done in parallel and reviewed: a team, normally inside the project the work belongs to.', 'A second, separate goal in the same project: another team in that project. A team ends with its goal; the project and its log stay.', 'Scheduled or triggered work: an automation can start its sessions inside a project.'] },
        { type: 'link', href: '/docs/projects', label: 'Projects in detail' },
        { type: 'link', href: '/docs/agent-teams', label: 'Teams in detail' },
      ] },
      { heading: 'Common misconceptions', blocks: [
        { type: 'list', items: ['“Creating a team doesn’t create a project.” It does by default: New team creates a project with the team’s name unless you pick an existing project or No project. A team started from a conversation that is already in a project joins that project. If you have reached your project limit, the team is created without one.', '“A project is a folder or a repository.” A project lives on the server. Its folders only say where its sessions work and where new ones start. Creating a project, moving sessions into it or writing its log does not touch your files, branches or Git history, and one repository can hold several projects.', '“Working in a project’s folder puts a session in the project.” It does not. You are offered to join; nothing is added automatically.', '“Joining a project merges conversations.” Each session keeps its own history. Sessions in a project share the instructions and log, can look up what the others are doing with project_context, and can message each other. A project update never wakes an idle session.', '“Accepting a team result merges it.” Acceptance only records the review. The work stays on the member’s branch until it is integrated, and cleanup keeps any worktree with uncommitted or unpushed work.', '“Move to project… changes a team member’s project.” A member follows its team. Change the team’s project in its settings instead.', '“Archiving or deleting a project deletes its sessions.” Sessions are kept. Archiving hides the project; deleting removes the project and its log, and its sessions simply leave it.'] },
      ] },
    ],
  },
  {
    slug: 'sessions', label: 'Agent conversations', summary: 'Start, import, steer, fork, and recover structured conversations across Claude Code, Codex, Antigravity, Gemini, pi, and DeepSeek Harness.',
    sections: [
      { heading: 'Start or import a conversation', blocks: [
        { type: 'p', text: 'New session spawns a structured conversation on a connected machine: pick the machine, working directory (or an isolated Git worktree), and agent — Claude Code (bundled Agent SDK), Codex (native app-server), Antigravity (agy native ACP), Gemini CLI (--acp), pi (managed RPC/ACP runner), DeepSeek Harness (dsh), or OpenClaw. If Claude Code, Codex, Gemini CLI, or pi is missing on that machine, you can install or update it in one click from the Web dialog or machine page (user-level npm, never sudo). Claude sessions remain ordinary Claude Code transcripts under ~/.claude/projects.' },
        { type: 'p', text: 'Conversations that were not started here can be imported. Choose Import a Claude Code conversation from the + menu, the command palette, or the machine page: the daemon lists the transcripts stored on the machine by the claude CLI, the Claude Code desktop app, claude.ai remote sessions, or SDK runs, newest first, hiding the ones Very Happy already tracks. Clicking one copies the transcript and opens a new chat that continues from its full history in the same directory.' },
        { type: 'list', items: ['Import is a copy, not a move: the original file stays untouched for the tool that wrote it, and the two conversations diverge from that point.', 'The list shows the title Claude Code recorded (or the first prompt), the directory, the git branch, where the conversation came from, its size, and how long ago it was last active. Search narrows the listed rows; only the most recent transcripts are scanned.', 'Importing needs the current Very Happy CLI on that machine. An older daemon shows an upgrade hint instead of a list.'] },
        { type: 'note', text: 'Claude Code stores transcripts per working directory. If that directory is gone — a checkout that moved, a temporary workspace — the import asks before recreating it, and the agent still will not find the files that used to be there.' },
      ] },
      { heading: 'Models and effort', blocks: [
        { type: 'p', text: 'The model picker in the composer and under Settings → Agents mirrors Claude Code’s own /model aliases: default follows whatever claude on that machine is configured with, and fable 5.1, opus 5, sonnet 5, and haiku 4.5 pass the matching alias so the machine’s Claude Code decides the exact model and provider. The 1M-context variants, best available, and opus plan (Opus for planning, Sonnet for execution) are offered the same way.' },
        { type: 'list', items: ['The meta line under each assistant reply shows the model that actually answered, the effort level, token usage, and an estimated cost from published Anthropic rates.', 'Effort ranges from low to max; leave it on the machine default unless a task needs more depth.', 'Context usage is shown as a percentage of the real window (200K, or 1M for 1M-context models); compacting is one click when it gets high.', 'Codex sessions can switch their context window between Standard (Codex’s own default: 258,400 tokens, 475,000 for the sol family) and Extended (the model’s maximum, ~828,400); new sessions start on Extended where the model supports it, and both compact at 90% of the window.', 'Settings → Agents sets per-agent defaults for permission mode, model, and effort; a session can override them without changing the defaults.', 'A new pi session offers the models the chosen computer’s pi reports (pi --list-models), with its thinking levels, in the same picker as Codex and DeepSeek Harness. Needs CLI 0.2.232; older daemons show only the machine default.'] },
        { type: 'note', text: 'Very Happy never pins a model id itself. When Claude Code moves an alias to a newer model, existing sessions follow it after their next turn, and the label in the picker is updated with the next Web release.' },
      ] },
      { heading: 'Permission modes', blocks: [
        { type: 'p', text: 'Claude sessions run in one of Claude Code’s permission modes: default asks before tools run, plan only plans, accept edits auto-applies file changes, and yolo skips approvals. The mode shown in the selector is the one the CLI has confirmed, synced live across devices; changing it mid-conversation applies immediately and becomes the default for new sessions.' },
        { type: 'list', items: ['A fresh browser starts new sessions in Review Changes First mode; turn it off under Settings → Agents when you intentionally want auto-apply.', 'In yolo, Claude Code itself skips tool approvals on current CLIs; questions and plan approvals still wait for you.', 'Approving a plan continues in the mode you chose, so post-plan commands do not start prompting again.', 'Permission cards support approving several requests at once, and every approval, question, and answer stays in the conversation.'] },
      ] },
      { heading: 'Queue, steer, stop', blocks: [
        { type: 'p', text: 'Sending while Claude is working queues the message as the next turn. Steer injects it into the running turn as a course correction instead, and Stop ends the turn. Queued messages stay editable and can be cancelled on current daemons.' },
        { type: 'p', text: 'Side chat asks something without touching the main conversation: type /btw, press the side chat button in the session header, or — while a turn is running — the Side chat button next to Stop. The answer comes from the session context in one reply, with no tools, in a right-hand panel; the running turn is not interrupted and nothing is added to it. Claude and Codex sessions both have it (Codex answers on a throwaway copy of the thread). The side chat is kept in this browser across reloads, not synced to other devices. Continue as fork turns it into a full forked session that can use tools, with your last side question in the composer. Sessions started before the current CLI show an upgrade hint instead.' },
        { type: 'p', text: 'pi sessions support Steer as well, show extension select prompts as answerable question cards, and show their sub-agents as cards. These pi features need CLI 0.2.179 or newer on that machine.' },
      ] },
      { heading: 'Sub-agents, tools, files', blocks: [
        { type: 'list', items: ['Tool calls from Claude, Codex, pi, Gemini and MCP servers render as cards built for each tool: the verb and key argument up top, results as a diff, code, a list or command output (a result over 32 KB is cut and marked truncated). Unknown tools show a key/value table, and the raw JSON stays under a folded Raw data. Thinking is shown as a collapsible trace that survives navigation and reloads.', 'Sub-agent cards carry the real state of each background agent — running, finished, failed — with its tool count, latest action, duration, and final report.', 'Attach any file from the picker, clipboard, or drag-and-drop (up to 50 MB per file). Files land in a private machine-local directory and the agent receives the exact path.', 'File paths emitted by tools open a preview that can be pinned to the workspace. The Files browser supports downloads up to 50 MiB, separate text/path copying, and local Excel/CSV previews (10 MiB, up to 50 sheets with 500 rows and 100 columns each).', 'Sessions can be renamed, tagged, and pinned. The sidebar shows them as a project tree, with sessions outside a project in one Not in a project area; the Projects guide covers what a project adds.'] },
      ] },
      { heading: 'Editable drafts', blocks: [
        { type: 'p', text: 'When the agent writes something for you to send — a reply, an email, release notes — it marks it as a draft, and the conversation shows it as an editable box with a Copy button that copies the current text. Edits save as you type and sync to your other devices and tabs; an edited draft is marked as edited and can be restored to the original.' },
        { type: 'p', text: 'Editing never interrupts the agent. On your next message, your final text and a compact diff are attached for the agent to use, shown as a removable chip above the composer. Send on the draft is the same as replying “send”: it posts one message to this conversation with the draft’s title (and your edited version attached), then shows Send requested. The agent still does the actual sending under its own rules; the web never sends anything anywhere else. Shared read-only conversations have no Send button.' },
        { type: 'note', text: 'Drafts are the text inside a fenced block whose info string is draft. Claude, Codex, and Gemini sessions are told to use it; a pi session gets an editable box when it writes the fence on its own. While a reply is still streaming, the draft looks like an ordinary code block.' },
      ] },
      { heading: 'Fork a session', blocks: [
        { type: 'p', text: 'Choose Fork session from the ⋯ menu in the header or next to the session in the sidebar. Both sessions use the same machine and working directory, so they share files.' },
        { type: 'p', text: 'In your own regular Antigravity (agy) sessions, message forks require Very Happy CLI 0.2.272 or later and an agy version with fork points. If the cut cannot be verified, no branch opens. The branch uses the original account and default permissions. Open the original session to read earlier messages.' },
        { type: 'p', text: 'For Claude, Codex and Antigravity, Fork from here, in the actions under one of your messages, starts a new session with everything before that message and puts the message itself in the new message box, so you can change it and send it again.' },
        { type: 'p', text: 'You can fork while Claude or Codex is still working. Fork session then takes the turns that have finished: the turn in progress stays out of the new session, its message is put in the new message box, and a notice says so. Fork from here works as usual. The original session keeps running and is not interrupted.' },
        { type: 'p', text: 'A forked session shows “Forked from” and the original session’s title under its header; the title opens the original.' },
        { type: 'note', text: 'Claude, Codex, and Antigravity (agy) sessions can be forked; other agents show no fork action. Forking runs on the machine that owns the session, so it must be online. Forking a session while it works needs the current very-happy CLI on that machine. Fork from here does not work on messages with attachments yet. With Codex 0.154 or newer on the machine, Fork from here needs the current very-happy CLI; when a machine’s CLI is too old the app says so instead of failing silently.' },
      ] },
      { heading: 'Mention files with @', blocks: [
        { type: 'p', text: 'Type @ in the message box to search the session’s files — the same list as the Command/Ctrl P file finder, with the same ranking and recent files. Enter or Tab inserts @path, and Claude reads the mentioned file automatically.' },
        { type: 'note', text: 'The list comes from the session’s machine: it needs the machine online and a git repository folder. Otherwise the list says why it is empty.' },
      ] },
      { heading: 'Search every session', blocks: [
        { type: 'p', text: 'Press Command/Ctrl K or Command/Ctrl Shift F, or tap the search button at the top of the sidebar — all three open the same command palette. It searches every session’s title, folder, project, and #tags plus the conversation history on each online machine (the Conversation content group, from two characters). Filter by status (archived left out by default), project, agent, machine, and time; a snippet opens the session at the matching message.' },
        { type: 'note', text: 'Conversation content is searched on the machines themselves. When a machine is offline, did not answer, or runs an older CLI, the Conversation content group names it, so an incomplete result never passes for a complete one.' },
      ] },
      { heading: 'Share a conversation', blocks: [
        { type: 'p', text: 'Open Share from the session header’s ⋯ menu. The People tab gives another account on this server access to the conversation — view only, able to send under their own name, or able to operate (Can operate: also this session’s terminal, files in its folder, /btw, approvals and interrupts on your machine) — and the share can expire after 1, 7 or 30 days. The Link tab creates a read-only web link that anyone with the link can open without an account.' },
        { type: 'list', items: ['A link shows the conversation up to now (a snapshot you can update) or live, and expires after 1, 7 (the default) or 30 days, or never. A session can have up to 5 active links.', 'The secret part of the link lives after the #, so it never reaches server logs; the server keeps only its hash, so a lost link cannot be shown again — create a new one.', 'Viewers see replies and tool results, not thinking, attachments, terminals, files, costs or permissions. Common secret formats (API keys, tokens, passwords, private keys) and home folders are masked before anything leaves the server — but no filter catches everything, so check the conversation before you share it.', 'Revoke a link or a people share at any time from the dialog or from Settings → Shared, which lists everything you have shared and how often each link was opened. An open page clears itself within seconds of a revoke or expiry.', 'Can operate hands over a shell on your machine: the other person can read every file you can, including your Very Happy account credentials, and run any command as you; background processes they start keep running after you revoke. It always expires (1, 7 or 30 days), needs two confirmations, and shows a red “is operating” chip in your session header with their activity log and End their operation, which disconnects them and closes the terminals they opened.'] },
        { type: 'note', text: 'A link is read-only: nobody can send messages through it. To let someone take part, share with them under People.' },
      ] },
      { heading: 'Archive, restore, restart', blocks: [
        { type: 'p', text: 'Archiving is reversible: an archived chat has a Restore action in its row, its detail banner, and the command palette, and comes back at the same URL with its history intact. Typing into an archived chat restores it first and queues the message.' },
        { type: 'list', items: ['Restart relaunches the session process on the machine when it is stuck; Restore reattaches a session whose process is gone, resuming the recorded Claude conversation.', 'pi sessions pick their conversation back up after the agent crashes or the wrapper restarts, and can be restored from the Web like Claude and Codex sessions.', 'One session is driven by exactly one CLI process: a restart replaces the previous process instead of running beside it, which is what used to duplicate messages.', 'Fork continues a conversation in a new session from its current state; rewind duplicates it up to an earlier message so you can try a different path.'] },
      ] },
      { heading: 'Control a browser from a chat', blocks: [
        { type: 'link', href: BROWSER_STORE_URL, label: 'Install Very Happy Browser for Chrome' },
        { type: 'link', href: '/docs/browser', label: 'Preview, connect and troubleshoot' },
        { type: 'p', text: 'Install Very Happy Browser on a computer running a compatible daemon. In a new personal chat, choose ⋯ → Browser, select the computer and browser and click Connect. In the extension, compare both halves of the connection code. Check the titles and addresses before allowing individual tabs, or allow a new blank tab. Ask the agent to fill a form, inspect console logs or network activity, or record a GIF. Use the paperclip to select a file for upload or open the latest result. Each file is limited to 8 MiB.' },
        { type: 'note', text: 'Shared tabs and their pop-ups are limited to selected or allowed sites. Use the extension to remember or block sites. Content and screenshots can appear in chat. Use a private chat. Take over from the chat or the extension to disconnect and keep the pages open.' },
      ] },
      { heading: 'Continuity across devices', blocks: [
        { type: 'p', text: 'Returning to Very Happy from the background re-syncs the session list, the open conversation, and every terminal on its own, and replaces a connection the OS silently dropped within seconds. Web push notifications report completed turns and permission requests; on iOS, install the app to the Home Screen first.' },
        { type: 'note', text: 'Release notes appear in the app after each Web release and stack every version you missed. When a change needs a newer CLI, the notice shows the exact update command for the machines that are behind.' },
      ] },
    ],
  },
  {
    slug: 'browser', label: 'Preview and control a browser', summary: 'See a page alongside your work, or let an agent interact with tabs you choose on a computer.',
    sections: [
      { heading: 'Preview a page without an extension', blocks: [
        { type: 'p', text: 'In a chat, open ⋯ → Web preview. In a terminal, open Web preview from the workspace tools. Enter an HTTP or HTTPS address. Move between submitted addresses, reload, check a phone-width layout or open the site in another tab.' },
        { type: 'note', text: 'Only your device renders the preview. The agent cannot see it. Localhost points to the device showing the page. For a remote server, use a forwarded URL. If the site blocks embedding or sign-in, open it in a new window.' },
      ] },
      { heading: 'Connect your desktop Chrome', blocks: [
        { type: 'link', href: BROWSER_STORE_URL, label: 'Install Very Happy Browser from the Chrome Web Store' },
        { type: 'list', items: [
          'Install in the Chrome profile you use on the target computer. Update Very Happy CLI on both the chat and browser computers. Start the daemon under the same account. Open a new personal chat or restart the existing one.',
          'From the chat on your phone or desktop, choose ⋯ → Browser. Select the online computer and Chrome, then Connect.',
          'On the computer, match both halves of the code within 90 seconds. Select specific tabs or start with a blank one. Never approve an unexpected request.',
          'Try asking “Read the title of the shared tab without changing anything.” Check the device and tab count in chat. Take over from the chat or extension to disconnect and leave your tabs open.',
        ] },
        { type: 'note', text: 'Page content, files and screenshots can enter the conversation. Share only trusted tabs. You can allow or block sites in the extension. Take over for passwords and payments. A guest message disconnects the browser. Use a new personal chat to reconnect.' },
      ] },
      { heading: 'Choose your defaults', blocks: [
        { type: 'p', text: 'In Settings → Browser, show the connection bar automatically in compatible chats or open external chat links in the workspace. Both preferences sync and can be turned off independently. Neither grants access.' },
        { type: 'link', href: '/settings/browser', label: 'Open browser settings' },
      ] },
      { heading: 'Files, diagnostics and skills', blocks: [
        { type: 'p', text: 'Use the paperclip on the connected bar to stage a file for upload or retrieve the latest download (8 MiB per file). Request a screenshot, console errors, a network summary or a short silent GIF. The agent can read the bundled guide on demand.' },
        { type: 'code', code: 'very-happy skill browser' },
      ] },
      { heading: 'If the controls are missing', blocks: [
        { type: 'p', text: 'Use an active personal session with the browser tool. Plain terminals, mirrors, shared guests and OpenClaw cannot control Chrome. If no approval page opens, check the computer has a desktop, the daemon is online and Chrome opened the profile with the extension. Retry from chat.' },
        { type: 'link', href: '/docs/upgrades', label: 'Update the CLI and daemon' },
      ] },
    ],
  },
  {
    slug: 'projects', label: 'Projects', summary: 'Give the sessions working on one thing shared instructions, a decision log, and one place to see who is doing what.',
    sections: [
      { heading: 'What a project is', blocks: [
        { type: 'p', text: 'A project is one long-running piece of work that several sessions share. It holds instructions you write once, a log of what agents decided and found, its folders, and the sessions and teams working on it. Each session belongs to at most one project.' },
        { type: 'list', items: ['Instructions: stable rules in Markdown, versioned, with history.', 'Log: decisions, findings, and handoffs written by agents. Entries take effect immediately; you can review or revoke any of them.', 'Folders: one primary folder where new sessions start, plus others on any machine or repository.', 'Sessions and teams: everything working on the project, with each session’s status.'] },
      ] },
      { heading: 'The sidebar as a project tree', blocks: [
        { type: 'p', text: 'By default (By project) the sidebar is a tree: each project, then its teams and its own sessions one level in, then each team’s lead and members. Sessions and teams outside every project sit in one Not in a project area at the bottom; its ⋯ can group them by folder, and a folder group becomes a project in one click. Every level shows how many things need you (waiting or unread), so a folded project still tells you. Projects with recent activity, something waiting or the page you are on start open; teams open while you are inside them; your own folding is remembered on this device. Arrow keys move through the tree: ↑ ↓ move, → opens, ← folds or steps out.' },
        { type: 'p', text: 'By tag and Recent (formerly Do not group) are plain lists of conversations: each row carries one chip naming its team or project, and team members appear only while they wait for you. The Projects entry in the sidebar carries the total that needs you.' },
        { type: 'p', text: 'Click a project name to open its page: start a session in it, see each session’s status and whether it received the project context, edit the instructions, review or revoke log entries, and manage its folders and teams.' },
        { type: 'p', text: 'Projects in the sidebar’s entry row lists every project. Hover a project for + (new session) and ⋯ — on a touch screen they are always shown, and a team row has its own ⋯; right-click it (long-press on a phone, as a bottom sheet) to start a session or a team in it, open its settings, rename or archive it. A session’s menu — in the sidebar or its header — offers Share…, Rename, Tags…, Move to project…, Copy link, Stop and Archive.' },
      ] },
      { heading: 'How sessions join a project', blocks: [
        { type: 'list', items: ['Start a session from the project: its page, the + on its sidebar group, or the project picker in the new-session dialog.', 'Move existing sessions with Move to project…, which works on several sessions at once (Shift+click picks a run). Or multi-select in the session list (⌘/Ctrl+click, Shift+click, ⌘/Ctrl+A) and use Move to project… in the selection bar.', 'Web terminals join a project the same way — the terminal row’s Move to project… / Remove from…, or New terminal on the project page (or ⌘N while a project page is open). They show on the project page, under its sidebar group and with the ⌘K project filter; nothing is typed into the terminal. Needs an up-to-date CLI.', 'From the CLI, very-happy spawn --project <id> puts the new session in a project before its first message.', 'Sessions spawned from inside a project session, forks, and sessions started by an automation that names a project join the same project. Pass --no-project to opt out from the CLI.', 'A session started inside a project folder is offered to join; it is never added automatically.'] },
        { type: 'code', code: 'very-happy spawn --dir ~/code/app --project <project-id> --prompt-file task.md\nvery-happy spawn --dir ~/code/app --no-project --prompt "One-off check"' },
      ] },
      { heading: 'Teams and projects', blocks: [
        { type: 'p', text: 'A project says what is being done; a team says who does it. A team has no context of its own: its context is its project’s. The lead and every member start with the project instructions and decisions; the lead records the team’s decisions, assignments and handoffs with project_note, and members record findings and handoffs the same way.' },
        { type: 'list', items: ['New team creates a project with the team’s name by default. Pick an existing project instead, or No project.', 'On a project page, Teams lists its teams with New team in this project and Link a team.', 'Team settings → Project, or Move to another project… in the menu of the sidebar team row and of the team page (⋯), changes or removes the team’s project; the team page shows its project under the title.', 'A team created before projects shows Put this team in a project on its overview: one click creates the same-name project.', 'Session header menu: Move to project… and Remove from the project.', 'Where am I: the session header shows the path — Project › Team › member and task — and the team and project pages show theirs (Project › Team, Projects › Project). Every earlier step is a link; on a phone only the step just above is shown.', 'A lead’s conversation has a switch, All messages | Just me & the lead, and opens on Just me & the lead: your messages and every paragraph the lead writes stay (also mid-turn and while it is still working), member and system turns fold into one line that opens in place, the newest member messages show a six-line preview with Show full text, and a message the lead answered shows Answered ↗ to jump to the reply. The choice is remembered per conversation on this device.', 'A member going idle does not wake the lead. Idle members are summed up on the lead’s next team message (and in team_inspect); the lead is reminded only after a member has been idle for 30 minutes without submitting.'] },
      ] },
      { heading: 'What a session in a project receives', blocks: [
        { type: 'p', text: 'A session in a project starts its first turn with the instructions, the decisions in effect, a snapshot of the other sessions, and any messages left for it. Later turns carry a short digest only when something changed. A project update never wakes an idle session.' },
        { type: 'list', items: ['Agents can read more with project_context and record a decision, finding, or handoff with project_note. If no title is given, the first line of the body becomes the title.', 'Pass to and body to session_message. It also accepts sessionId or session_id for the target and message or text for the content. A message to a project session that is not running is kept until its next turn.', 'Claude, Codex, Antigravity (agy), Gemini, pi, and DeepSeek Harness (dsh) sessions receive the project context. OpenClaw and mirrored terminal sessions only show their membership; the project page marks them as not injected.'] },
        { type: 'note', text: 'Project context needs CLI 0.2.179 or newer on the session’s machine; an older session is marked on the project page until it is restarted on a current CLI. Notes and messages from other sessions are claims, not your instructions: agents are told to follow you when they conflict.' },
      ] },
    ],
  },
  {
    slug: 'terminals', label: 'Web terminals', summary: 'Real tmux-backed shells and TUIs in the browser, from any device.',
    sections: [
      { heading: 'What a Web terminal is', blocks: [
        { type: 'p', text: 'A Web terminal is a real TTY on the machine: the daemon runs a tmux session under a pseudo-terminal and streams its bytes through the relay to xterm.js in the browser. Shells, vim, lazygit, ssh, database consoles, and agent CLIs all use the same transport; the terminal is not a screenshot or a browser reimplementation.' },
        { type: 'list', items: ['With tmux installed, a terminal keeps running while the browser is closed or disconnected, and reconnects to the live screen.', 'Without tmux, the direct-shell fallback works but is not durable across disconnects.', 'TERM is xterm-256color. Terminal-specific graphics such as sixel or Kitty images are not a compatibility promise.', 'The header shows the regional relay in use and the browser-to-relay round-trip time.'] },
      ] },
      { heading: 'More space and CLI access', blocks: [
        { type: 'p', text: 'Choose Enter immersive mode in the toolbar or the More menu on a phone. The toolbar and copy history disappear. Use the top-right button to restore them.' },
        { type: 'p', text: 'Choose Copy CLI attach command and run it on another computer signed into the same account. Or run very-happy terminal list, then very-happy terminal attach MACHINE/TERMINAL. Both machines need CLI 0.2.273 or later. The two views share one shell and its size. Ctrl+] detaches without closing the shell. Ctrl+C goes to the shell.' },
      ] },
      { heading: 'Create, attach, restore', blocks: [
        { type: 'p', text: 'New terminal opens a shell in the machine home; New terminal in a directory asks for the working directory first so the configured startup command runs inside the project. Attach a tmux session lists the machine’s own tmux sessions and connects a Web terminal to one of them without restarting anything.' },
        { type: 'list', items: ['Closing a terminal (sidebar row ⋯, ⌘W, or on a phone the terminal page’s ⋯ → Close terminal) moves it to the archive; Restore brings it back with the same id, title, and tags, and resumes a recorded claude conversation in that directory.', 'After a machine reboot, the daemon restores the most recent terminals automatically (defaults: up to 6 within 24 hours; tune terminalAutoRestore, terminalAutoRestoreMax, and terminalAutoRestoreWindowHours in ~/.happy/settings.json). Scrollback is not restored.', 'Disconnecting an attached tmux session leaves it running on the machine; Kill session ends it together with everything inside.', 'Terminals can be renamed and tagged; rows, search, and the command palette use the same #tag grammar as chats.'] },
      ] },
      { heading: 'Multiple devices and width', blocks: [
        { type: 'p', text: 'One terminal can be open on several devices. The terminal takes the size of the device you last interacted with, so switching from a phone back to a desktop widens it again on the first click or keypress; the refit-width button in the header does the same on demand. Lines already scrolled above keep the width they were printed at, because terminals cannot reflow history.' },
        { type: 'p', text: 'The first paint waits for the terminal font to load before measuring, so a new session renders its first output at the correct width instead of freezing a narrow copy into the scrollback.' },
      ] },
      { heading: 'Chinese, block art, and fonts', blocks: [
        { type: 'list', items: ['The terminal uses a dual-width CJK font (Maple Mono CN) loaded on demand, so Chinese and other ideographs occupy exactly two cells and never overlap. The first open shows a short "loading terminal font" hint while it downloads; later opens use the cached font.', 'The daemon forces a UTF-8 locale for tmux (C.UTF-8 on Linux, en_US.UTF-8 on macOS) so CJK is counted as width-2 even on minimal hosts started with LC_ALL=C.', 'Line height is 1.0 so the Claude Code startup logo and TUI frame borders tile seamlessly.'] },
      ] },
      { heading: 'Claude and files inside a terminal', blocks: [
        { type: 'p', text: 'With the optional very-happy install-terminal-hooks, a claude process started by hand inside a Web terminal is mirrored into a read-only structured conversation, and the header toggles between the native TUI and the transcript. SDK-backed chats do not need the hooks.' },
        { type: 'list', items: ['Paste a clipboard image or file, or drop a file on the terminal, to upload it to the machine (8 MB per file, staged under ~/.happy/uploads/terminal/) and insert a safely quoted path at the cursor without pressing Enter.', 'Open Files from the terminal header to browse and preview the working directory.', 'On touch devices the terminal offers modifier keys, arrows, and paste controls; the sidebar and header expose every keyboard-only action.'] },
      ] },
    ],
  },
  {
    slug: 'cli', label: 'CLI & daemon', summary: 'Connect and operate the machine-side companion to the Web/PWA workspace.',
    sections: [
      { heading: 'Role in the product', blocks: [
        { type: 'p', text: 'The Web/PWA is the recommended daily interface. The CLI pairs a machine, starts and diagnoses the background daemon, launches local agent modes when you explicitly want them, and exposes automation commands. It is not a second UI you must live in.' },
      ] },
      { heading: 'Install', blocks: [
        { type: 'p', text: 'Very Happy requires Node.js 20.19+ within 20.x, 22.13+ within 22.x, or 24+, with npm. Durable Web terminals additionally require tmux; version 3.2 or newer is required for the optional Claude mirror. Windows or another environment without tmux uses a non-persistent direct-shell fallback. Install the published CLI globally:' },
        { type: 'code', code: `${INSTALL_COMMAND}\nvery-happy doctor` },
        { type: 'p', text: 'Doctor reports the active relay and approval UI, Node version, tmux capability, bundled Claude SDK, visible external agent commands, authentication, and daemon state. A missing tmux is an explicit degraded mode, not an authentication failure.' },
      ] },
      { heading: 'Authenticate', blocks: [
        { type: 'code', code: LOGIN_COMMAND },
        { type: 'p', text: 'The command prints a short-lived approval URL. Only approve it when you started the command yourself on a machine you trust.' },
      ] },
      { heading: 'Operate', blocks: [
        { type: 'code', code: 'very-happy daemon status\nvery-happy daemon start\nvery-happy daemon stop' },
        { type: 'p', text: 'The daemon must be online for remote actions. Web-created structured Claude uses the bundled Agent SDK plus provider credentials. Install each external/local agent path you intend to run and keep its command or gateway resolvable for the daemon user. Codex has a dedicated app-server runner, Antigravity (agy), Gemini CLI, pi, and DeepSeek Harness (dsh) have built-in adapters, OpenClaw uses its local gateway, and beta generic ACP covers OpenCode and compatible custom stdio commands.' },
      ] },
      { heading: 'Optional Claude terminal mirror', blocks: [
        { type: 'code', code: 'very-happy install-terminal-hooks\nvery-happy install-terminal-hooks --remove' },
        { type: 'p', text: 'The first command adds only Very Happy SessionStart/SessionEnd entries to ~/.claude/settings.json or $CLAUDE_CONFIG_DIR/settings.json. It enables the structured mirror for a hand-started Claude process inside a Very Happy Web terminal while the daemon runs. The --remove form removes only those entries. Normal SDK-backed Claude sessions do not require the hooks.' },
      ] },
    ],
  },
  {
    slug: 'cloud', label: 'Very Happy Cloud', summary: 'Understand the hosted public relay, registration policy, and operational boundary.',
    sections: [
      { heading: 'What Cloud provides', blocks: [
        { type: 'p', text: 'veryhappy.dev hosts the web client, account service, sync storage, and relay. It is convenient for trying Very Happy without operating a server.' },
        { type: 'list', items: ['Public registration can be open, invite-only, paused, or capped globally.', 'No uptime or durability SLA is promised for the community service.', 'The operator can access relay-held content and account recovery material.'] },
      ] },
      { heading: 'When to self-host', blocks: [
        { type: 'p', text: 'Self-host when you need your own access policy, retention controls, network boundary, or operator trust. Self-hosting moves trust to your operator; it does not make the protocol end-to-end encrypted.' },
      ] },
    ],
  },
  {
    slug: 'self-hosting', label: 'Self-hosting', summary: 'Run a relay you control and point the web client and CLI at it.',
    sections: [
      { heading: 'Deployment shape', blocks: [
        { type: 'p', text: 'Deploy happy-server behind HTTPS and persist /data. Before serving, the Docker image migrates embedded PGlite by default or an explicitly configured external Postgres database. Set an explicit signup policy and account cap before exposing it.' },
        { type: 'code', code: "export HANDY_MASTER_SECRET=\"$(openssl rand -hex 32)\"\n# Keep HANDY_MASTER_SECRET backed up alongside /data\ndocker volume create very-happy-data\ndocker run -d --name very-happy-server --restart unless-stopped \\\n  -p 127.0.0.1:3005:3005 \\\n  -e HANDY_MASTER_SECRET=\"$HANDY_MASTER_SECRET\" \\\n  -e SIGNUP_MODE=invite -e SIGNUP_INVITE_CODES='<bootstrap-code>' \\\n  -e SIGNUP_MAX_ACCOUNTS=10 -v very-happy-data:/data \\\n  ghcr.io/mereithhh/very-happy-server:latest\ncurl -fsS --retry 10 --retry-delay 1 --retry-connrefused http://127.0.0.1:3005/health" },
        { type: 'note', text: 'Register the first operator with the bootstrap code, then recreate the container with the SAME HANDY_MASTER_SECRET, SIGNUP_MODE=closed, and without SIGNUP_INVITE_CODES. A plain docker restart keeps the old environment. Invite codes are not consumed automatically. Keep the service loopback-only until HTTPS and proxy trust are configured. Building from source via Dockerfile.server is covered in docs/deployment.md.' },
        { type: 'link', href: `${GITHUB_URL}/blob/main/docs/deployment.md`, label: 'Open the complete deployment and environment guide ↗' },
      ] },
      { heading: 'Loopback evaluation', blocks: [
        { type: 'p', text: 'Use the Docker shape above, bound to 127.0.0.1, for local evaluation. Do not install the upstream-owned happy-server-self-host package: it serves a different product build. The very-happy-server workspace package is intentionally private while its Prisma build tooling is not an approved public production dependency surface.' },
      ] },
      { heading: 'Connect a CLI', blocks: [
        { type: 'code', code: 'export HAPPY_HOME_DIR="$HOME/.very-happy-relay.example.com"\nexport HAPPY_SERVER_URL=https://relay.example.com\nexport HAPPY_WEBAPP_URL=https://relay.example.com\nvery-happy auth login\nvery-happy daemon start' },
        { type: 'note', text: 'Use a separate HAPPY_HOME_DIR for each relay and keep all three variables in the environment that starts the daemon. Tokens and machine IDs are relay-specific; use auth login --force only when intentionally replacing an existing home. Use HTTPS in production.' },
      ] },
      { heading: 'Production operations', blocks: [
        { type: 'p', text: 'Back up persistent volumes, pin versions, health-check the server, and rehearse rollback before upgrades. Configure only the login providers you operate; never disable password login until a real email-code or Google login has passed.' },
        { type: 'p', text: 'Plugins are off by default. VH_PLUGINS_ENABLED, VH_PLUGIN_HOST and VH_OWNER_BOARD_ENABLED turn them on.' },
        { type: 'link', href: '/docs/plugins', label: 'Turn on Plugins' },
      ] },
      { heading: 'Teams & AI labs', blocks: [
        { type: 'p', text: 'Self-hosted deployments include built-in governance and model-evaluation hooks configured through environment variables and hot-reloaded VH_INSTANCE_CONFIG_FILE.' },
        { type: 'list', items: [
          'OIDC single sign-on: configure OIDC_* (PKCE, JWKS verification, and email-domain allowlists) alongside or instead of email codes.',
          'Global model channels: distribute read-only gateway channels to member daemons via globalModelChannels so gateway API keys stay on the host and never reach the browser.',
          'Request-tagged feedback flywheel: stamp model requests routed through your internal gateway with unforgeable session and request ID headers, collect per-turn thumbs up/down ratings, forward via webhooks, and export JSONL/CSV for admins.',
          'Audit sink & guarded handover: stream stored messages, login attempts, archive/delete operations, and operator sharing events asynchronously to your own collector; Can operate terminal handover enforces expiration, server-side permission ceilings, and audit logs.',
        ] },
        { type: 'link', href: `${GITHUB_URL}/blob/main/specs/2026-11-model-feedback.md`, label: 'Read the request tagging and global channels spec ↗' },
      ] },
    ],
  },
  {
    slug: 'configuration', label: 'Configuration', summary: 'Keep web, relay, and daemon endpoints and policies aligned.',
    sections: [
      { heading: 'Client endpoints', blocks: [
        { type: 'list', items: ['Cloud users need no endpoint variables; both client URLs default to https://veryhappy.dev.', 'HAPPY_SERVER_URL selects the API and socket relay for the CLI.', 'HAPPY_WEBAPP_URL selects the browser origin opened for machine approval.', 'HAPPY_HOME_DIR selects machine-local credentials, settings, logs, and daemon state.', 'VH_SERVER_URL selects the Vite development proxy target for Web V2.'] },
        { type: 'code', code: 'export HAPPY_HOME_DIR="$HOME/.very-happy-happy.example.com"\nexport HAPPY_SERVER_URL=https://happy.example.com\nexport HAPPY_WEBAPP_URL=https://happy.example.com\nvery-happy doctor' },
        { type: 'note', text: 'The daemon inherits its environment at startup. Provider credentials and agent commands must be available to the daemon OS user and PATH by default. Running very-happy connect is an explicit exception: it uploads the chosen OAuth credential to the trusted relay.' },
        { type: 'p', text: 'OpenClaw reads OPENCLAW_GATEWAY_URL plus OPENCLAW_GATEWAY_TOKEN or OPENCLAW_GATEWAY_PASSWORD when set, or queries an already configured local openclaw command. Its paired device identity stays on the machine under $HAPPY_HOME_DIR/openclaw with private permissions.' },
      ] },
      { heading: 'Claude credentials', blocks: [
        { type: 'p', text: 'Structured Claude uses the bundled Agent SDK but still needs a provider account. The recommended third-party setup is ANTHROPIC_API_KEY, Amazon Bedrock, Google Vertex AI, or Microsoft Foundry, configured in the daemon startup environment. Very Happy does not broker Claude.ai login.' },
        { type: 'list', items: ['Claude API: ANTHROPIC_API_KEY.', 'Bedrock: normal AWS credentials plus CLAUDE_CODE_USE_BEDROCK=true.', 'Vertex AI: normal Google Cloud credentials plus CLAUDE_CODE_USE_VERTEX=true.', 'Foundry: normal Azure credentials plus CLAUDE_CODE_USE_FOUNDRY=true.', 'Existing apiKeyHelper, CLAUDE_CODE_OAUTH_TOKEN, or local Claude credential files may be detected; current Anthropic policy still applies. OS-keychain credentials are not inspected.'] },
        { type: 'code', code: 'very-happy daemon stop\nvery-happy daemon start\nvery-happy doctor\nvery-happy daemon status' },
        { type: 'note', text: 'Doctor prints source categories only. If the current process sees a source but daemon status does not, fix the service-manager secret/environment and restart. If the source is present but a session is rejected, validate provider account, region, model access, and billing as the daemon OS user.' },
        { type: 'link', href: `${GITHUB_URL}/blob/main/docs/configuration.md#claude-credentials-for-structured-sessions`, label: 'Open provider and service-manager details ↗' },
      ] },
      { heading: 'Machine web panels', blocks: [
        { type: 'p', text: 'A machine can declare local web pages a person may need to see — a remote desktop (noVNC), a browser dashboard, a dev server — in its own ~/.happy/settings.json. They open beside your session from the workspace + menu, on the machine page, and at /machine/<machineId>/panel/<id>. When an agent needs a person (a captcha, a QR code, an OAuth page), it can send a “Needs you” notification that opens the right panel. Needs CLI 0.2.179.' },
        { type: 'code', code: '"webPanels": [\n  { "id": "desktop", "title": "Desktop", "url": "https://dev.example.ts.net:6443/vnc.html?autoconnect=1" },\n  { "id": "grafana", "title": "Grafana", "url": "https://grafana.example.com/", "embed": false }\n]' },
        { type: 'note', text: 'Only that file can declare panels; the web and server cannot add one. Nothing is proxied: your browser loads the URL directly, so it must be reachable from your device. Use embed: false for sites that refuse to be framed, and very-happy panels check to test them.' },
        { type: 'p', text: 'Plugins are separate: pages forwarded through the daemon and approved per permission, so your device does not need to reach the address.' },
        { type: 'link', href: '/docs/plugins', label: 'Read about Plugins' },
      ] },
      { heading: 'Account policy', blocks: [
        { type: 'p', text: 'The server controls email-code, password, and Google registration, invite requirements, global account capacity, and rate limits. SIGNUP_MODE defaults to closed; opening registration must be explicit. Set SIGNUP_MAX_ACCOUNTS to a small reviewed capacity on a public relay.' },
        { type: 'list', items: ['HANDY_MASTER_SECRET protects server-held account recovery and service secrets.', 'SIGNUP_MODE / SIGNUP_MAX_ACCOUNTS / SIGNUP_INVITE_CODES control registration.', 'MAX_MACHINES_PER_ACCOUNT, MAX_SESSIONS_PER_ACCOUNT, message, attachment, artifact, and KV limits bound stored data.', 'SOCKET_MAX_PAYLOAD_BYTES, RPC limits, and TERMINAL_RELAY_* token buckets bound realtime relay traffic.'] },
      ] },
      { heading: 'Operations and metrics', blocks: [
        { type: 'p', text: 'Metrics are disabled unless METRICS_ENABLED=true and bind to 127.0.0.1 by default. Set METRICS_HOST only for a protected scrape network; do not publish port 9090 to the Internet. Database, S3, Redis, proxy trust, and Google OAuth settings are documented in the complete configuration reference.' },
        { type: 'link', href: `${GITHUB_URL}/blob/main/docs/configuration.md`, label: 'Open every server and CLI variable ↗' },
      ] },
      { heading: 'Secrets', blocks: [
        { type: 'p', text: 'Keep master secrets, OAuth secrets, push credentials, and storage credentials outside Git. Use distinct values per environment and restrict access to backups and server logs.' },
      ] },
    ],
  },
  {
    slug: 'architecture', label: 'Architecture & data flow', summary: 'See which component owns identity, state, relay traffic, and execution.',
    sections: [
      { heading: 'Components', blocks: [
        { type: 'image', src: systemTopologyDiagram, alt: 'Very Happy system topology with multiple machines, local daemons, the control and data plane, and one account workspace', caption: 'ACCOUNT-LEVEL FLEET · CONTROL / DATA · ONE WEB WORKSPACE' },
        { type: 'p', text: 'The browser is the unified command surface for every machine connected to the account. Its sidebar and board aggregate sessions and attention state across those machines; creating work explicitly targets a machine and agent. The control/data server authenticates accounts and stores synchronized state. A database-free regional relay carries latency-sensitive machine/session RPC, committed structured-message delivery, and terminal traffic; each daemon probes configured candidates and anchors to the lowest measured healthy RTT, then the browser follows that machine assignment.' },
      ] },
      { heading: 'Teams: from a goal to reviewed results', blocks: [
        { type: 'image', src: agentTeamsDiagram, alt: 'Very Happy Teams coordination across a lead, parallel members, server-owned state, and machine execution', caption: 'AGENTS ORGANIZE · SERVER REMEMBERS · DAEMON EXECUTES · YOU REVIEW' },
        { type: 'p', text: 'A managed Claude Code, Codex, Antigravity (agy), or pi lead uses the official skill and scoped team tools to delegate work and review child results. Members can coordinate children within their assignments. The server persists tasks, attempts, messages, and decisions; the daemon launches sessions and worktrees and reconciles cleanup. The Web/PWA brings goals, progress, conversations, and results together.' },
        { type: 'note', text: 'One account and one selected computer per team. Acceptance is separate from cleanup, and unmerged work is preserved. Ordinary sessions remain available without Teams. Automatic cross-machine routing is not shipped.' },
      ] },
      { heading: 'Regional relay selection', blocks: [
        { type: 'image', src: regionalRealtimeDiagram, alt: 'Regional realtime relay architecture separating central durable state from latency-sensitive machine RPC and terminal traffic', caption: 'CENTRAL DURABLE STATE · MEASURED RELAY RTT · SCOPED TOKENS · FALLBACK' },
        { type: 'list', items: ['The operator configures the candidate relay origins; no client can inject a relay URL.', 'The daemon probes health endpoints in parallel and selects the lowest measured RTT, using configuration order as a stable tie-break.', 'The control server verifies ownership and mints short-lived machine tokens; a runner token additionally binds one session. Relays do not receive database or account bearer credentials.', 'The terminal header shows the active relay and browser-to-relay RTT. Discovery or relay failure falls back to the compatible control-server path.'] },
        { type: 'note', text: 'This is machine-anchored routing, not a global-SLA claim. Self-hosted operators decide which regions exist. WebRTC direct browser-to-daemon transport is a future path; regional relay remains its fallback.' },
      ] },
      { heading: 'Session flow', blocks: [
        { type: 'image', src: sessionDataFlowDiagram, alt: 'Session lifecycle with commands flowing through server planes and the daemon to runner adapters while normalized events return to browsers', caption: 'MACHINE-SCOPED COMMANDS · RUNNER NORMALIZATION · DURABLE CONVERGENCE' },
        { type: 'list', items: ['The user authenticates the browser to the control/data server.', 'A one-time approval connects a CLI identity to the same account.', 'Structured messages remain centrally durable, while their live delivery, machine/session RPC, and terminal bytes prefer the assigned regional relay.', 'The session runner persists input before agent execution and sends output with the central server’s authoritative id/seq; central updates remain the recovery path.', 'The daemon invokes local terminal or agent processes and streams results back.'] },
      ] },
      { heading: 'Structured and native terminal paths', blocks: [
        { type: 'image', src: dualPathRuntimeDiagram, alt: 'Two execution paths in one workspace: structured Claude Agent SDK semantics and a universal tmux-backed terminal', caption: 'TWO EXECUTION PATHS · ONE WORKSPACE · TWO SOURCES OF TRUTH' },
        { type: 'p', text: "Upstream Happy's core Claude flow is an SDK-backed structured session. Very Happy keeps that path and, when tmux is installed, also carries the actual TTY from a process on the user's machine. The terminal transport is agent-neutral: a shell, vim, lazygit, ssh, database console, ordinary xterm-256color-compatible text TUI, or agent CLI all use the same byte stream. The daemon carries pane output and input through the trusted relay, and xterm renders the terminal in the browser; it is not a screenshot or a browser reimplementation." },
        { type: 'list', items: ['SDK path: Claude Agent SDK events become structured messages, tools, diffs, permissions, usage, and resume state.', 'Terminal path: tmux keeps the real TTY/TUI alive across browser disconnects and supports reconnect, scrollback, search, files, and mobile input.', 'Fallback: without tmux, Web terminals are non-persistent direct shells; tmux 3.2 or newer is required for the optional Claude mirror.', 'Parity is not implied: a terminal-backed process does not automatically expose Claude-style structured messages or agent controls.'] },
      ] },
      { heading: 'Agent adapters', blocks: [
        { type: 'p', text: 'Claude Code and Codex have dedicated integration paths, and OpenClaw uses its own local gateway adapter. Antigravity (agy) runs per-session native ACP (agy acp) with native session/fork and custom agy-api profiles, while Gemini CLI streams over --acp with session recovery and custom gemini-api accounts. pi runs through the managed pi-acp runner: it supports Steer, shows extension select prompts as question cards and sub-agents as cards, and picks its conversation back up after the agent crashes or the wrapper restarts. DeepSeek Harness (dsh) runs through its built-in ACP server on Node.js 24.9+ with a per-machine DeepSeek key or custom gateway URL and automatic ~80% context compaction. Under Settings → Models & accounts, paste your key and select Add and test. Enter a Messages API root for gateway keys. The default follows Flash. Expand Models to pin a version. The beta OpenCode / generic ACP adapter uses Agent Client Protocol over local stdio through the official SDK; it is distinct from the older Agent Communication Protocol that shares the ACP acronym. Custom ACP commands must implement a compatible Agent Client Protocol endpoint.' },
      ] },
      { heading: 'Optional terminal mirror', blocks: [
        { type: 'p', text: 'SDK-backed Claude sessions stream structured events directly. A hand-started Claude process inside a Very Happy Web terminal is different: the optional very-happy install-terminal-hooks command adds scoped SessionStart/SessionEnd entries so the daemon can bind that process to a structured shadow session and return to the same TUI. The --remove form rolls back only those entries. This mirror is Claude-specific.' },
      ] },
      { heading: 'Compatibility', blocks: [
        { type: 'p', text: 'Protocol changes are designed so older clients ignore new fields. Deploy server, web, and CLI versions according to the release notes when a change includes a compatibility matrix.' },
      ] },
    ],
  },
  {
    slug: 'integrations', label: 'Integrations & automation', summary: 'Connect IM, schedulers, and task systems without putting private policy in the core.',
    sections: [
      { heading: 'Official skills: start in the workspace', blocks: [
        { type: 'p', text: 'Help & getting started links the team installer and official todo skills. Teams created in the app receive collaboration instructions automatically. For terminal setup, select your agent in the guide, install the shared skill and ask the managed conversation to read the returned path; installation does not change host discovery settings.' },
        { type: 'p', text: 'In Todos → My todos, choose Let AI use my todos to copy the complete instructions and current server address. You can also run very-happy todo skill on the connected computer. Reading instructions grants no account access; verify the CLI login and server before reading existing todos.' },
        { type: 'link', href: '/skills/very-happy-todo-provider/SKILL.md', label: 'Preview external todo-provider skill' },
        { type: 'link', href: '/docs/automations', label: 'Schedule or trigger sessions with Automations' },
        { type: 'link', href: '/docs/plugins', label: 'Add panels, badges and cards with Plugins' },
      ] },
      { heading: 'MCP handoffs into the Web workspace', blocks: [
        { type: 'p', text: 'Base managed Claude sessions receive change_title, copy_to_clipboard, open_preview, report_progress, and artifact_publish / artifact_get / artifact_list. The managed Codex, Antigravity, Gemini, and pi bridge exposes those workspace tools too. These handoffs let an agent turn local work into visible Web state and versioned Artifacts instead of merely printing another terminal line. Managed sessions also receive project_context and project_note for the project they belong to.' },
        { type: 'list', items: ['Voice Assistant / legacy assistant variant only: sessions_list, session_read, session_send, session_spawn, session_kill, session_archive, terminals_list, terminal_read, terminal_send, memory_update, and journal_append.', 'Those assistant-only tools can mutate local sessions, terminals, memory, and journals. Treat the assistant and its prompt/tool permissions as a high-privilege machine control surface.'] },
        { type: 'code', code: 'claude mcp add --scope user very-happy-clipboard -- very-happy mcp' },
        { type: 'note', text: 'This --scope user registration gives every Claude session for that OS user copy_to_clipboard; it is not bound to a Very Happy Web terminal. Inside a Very Happy terminal, it also provides title and preview tools through the local daemon. For native Pi, run very-happy install-pi-tools once, then launch pi directly inside a Very Happy terminal (or /reload an existing Pi). Use --remove to uninstall; very-happy pi --terminal also supports temporary loading. Copy and preview history is available inside each conversation and terminal; long content is marked as an excerpt. Tool availability varies by runner and is not a universal MCP promise.' },
      ] },
      { heading: 'Configure an external Todo provider', blocks: [
        { type: 'p', text: 'My todos needs no setup. The optional External source view reads a machine-local provider command. Add todoProvider to ~/.happy/settings.json on the machine whose daemon will run it. This setting cannot be changed from Web because it grants local code execution.' },
        { type: 'code', code: '{\n  "todoProvider": {\n    "command": "/absolute/path/to/your-provider",\n    "args": ["--source", "work"],\n    "timeoutMs": 20000\n  }\n}' },
        { type: 'p', text: 'The command receives list, complete <id>, or create <title>. list prints JSON; complete/create report success by exit code. A zero-dependency example ships at packages/happy-cli/examples/todo-provider-jsonfile.mjs.' },
        { type: 'link', href: `${GITHUB_URL}/blob/main/docs/channels.md#inbound-todo-provider-external-task-lists-in-the-web-ui`, label: 'Open the Todo provider contract and example ↗' },
      ] },
      { heading: 'Configure the account webhook', blocks: [
        { type: 'p', text: 'Open Settings → Channels, enter one HTTPS endpoint, choose completion and/or permission events, then save. Saving replaces the account’s previous webhook. A temporary receiver failure is retried up to 3 times, and Settings → Diagnostics counts delivered, retried, and failed deliveries. Private, loopback, link-local, and redirect targets are rejected.' },
        { type: 'note', text: 'Use the webhook for notifications, not as a guaranteed job queue. The canonical contract includes the payload, session trailer, event filters, HTTPS/SSRF rules, timeout, and management API.' },
        { type: 'link', href: `${GITHUB_URL}/blob/main/docs/channels.md#outbound-account-webhook`, label: 'Open the webhook contract ↗' },
      ] },
      { heading: 'Dispatch other sessions through Assistant', blocks: [
        { type: 'p', text: 'Open Settings → Main agent, select a machine that can run Claude, review Skip permission approvals, then open Main agent (/main-agent; legacy Assistant (/assistant) redirects here). Ask it to dispatch work in an absolute directory, for example: “Dispatch a Claude session in /srv/project to fix the login tests.”' },
        { type: 'list', items: ['Voice Assistant retains its existing session controls on one selected machine. For official multi-agent tasks and acceptance, use Teams.', 'session_spawn returns immediately; use session_read or session_send to follow up.', 'This path currently spawns Claude on one selected machine. Automatic cross-machine or cross-provider routing is not shipped.'] },
        { type: 'note', text: 'Assistant tools are a high-privilege machine-control surface. Keep approvals enabled unless you intentionally accept unattended local actions.' },
        { type: 'link', href: `${GITHUB_URL}/blob/main/docs/channels.md#inbound-web-assistant--meta-agent`, label: 'Open the Assistant dispatch setup ↗' },
        { type: 'p', text: 'The main agent shows the latest 30 turns with date dividers. Choose View earlier for older turns or tap a system notice to expand it. Use ⋯ → View the full conversation in the session for tool details, or Open full screen from the dock.' },
      ] },
      { heading: 'The composition boundary', blocks: [
        { type: 'p', text: 'Very Happy keeps organization-specific integrations outside the core. Your adapter decides which messages are trusted, which machine and directory may run a task, and which agent to start. The product exposes generic HTTPS notifications and local authenticated CLI commands.' },
        { type: 'note', text: 'An IM message is untrusted input, not authorization. Use explicit sender and room allowlists, fixed directory mappings, least-privilege daemon users, and confirmation for destructive actions.' },
      ] },
      { heading: 'A deployment pattern', blocks: [
        { type: 'p', text: 'An IM adapter can accept an authorized task marker, invoke very-happy spawn through a local daemon in a fixed allowed workspace, forward completion or permission events to a configured conversation, and map an authorized quote-reply back through very-happy send. The contract is intentionally independent of any chat vendor.' },
        { type: 'note', text: 'The chat adapter and the Claude-powered Web/voice coordinator are separate extension paths today. The adapter does not require or pass through the coordinator. Execution follows the configured agent permission mode.' },
        { type: 'code', code: 'very-happy spawn --dir /allowed/project --prompt-file request.txt --json\nvery-happy send --session <id> --prompt-file reply.txt --json' },
        { type: 'link', href: `${GITHUB_URL}/blob/main/docs/channels.md`, label: 'Read the webhook, spawn, send, MCP, and todo-provider contracts ↗' },
      ] },
      { heading: 'Personal agent systems', blocks: [
        { type: 'p', text: 'A useful agent system separates durable operating rules from credentials and company-specific knowledge. Keep small, reviewable skills and routing policy in version control; render secrets only at runtime; connect them to Very Happy through documented adapters. We plan to publish a scrubbed reference kit, not a dump of a private operator environment.' },
      ] },
    ],
  },
  {
    slug: 'automations', label: 'Automations', summary: 'Schedule or trigger agent sessions and scripts on one machine, and decide on what needs you from the task board.',
    sections: [
      { heading: 'One trigger, one action, one machine', blocks: [
        { type: 'p', text: 'An automation pairs a trigger with an action on one execution computer. Triggers: a cron schedule with an IANA time zone, a fixed interval (1 minute or more), a single moment, or trigger only (fired by an event). Actions: spawn a new agent session in a directory (Claude Code, Codex, Antigravity (agy), Gemini, pi, DeepSeek Harness (dsh), or OpenClaw), send a prompt into an existing session, or run a script as argv without a shell.' },
        { type: 'list', items: ['Every execution is a run with a status (queued → claimed → running → done / failed / skipped / expired / cancelled), a session link, a summary and an attention flag.', 'A spawned session carries the #automation tag and VH_AUTOMATION_RUN_ID / VH_AUTOMATION_NAME in its environment; scripts also receive VH_AUTOMATION_PAYLOAD.', 'Prompts, argv and sticky keys accept {{payload}}, {{payload.field}} (JSON payload), {{run.id}}, {{automation.name}} and {{now}}.', 'An automation can name a project: the sessions it spawns join that project and receive its instructions, without messaging other sessions or writing log entries unless the task asks for it.'] },
        { type: 'note', text: 'Automations are feature gated: the server sets VH_AUTOMATIONS_ENABLED=true and every account on it can use them (each account holds at most 100 automations, active and paused together). When the gate is off, the sidebar entry stays hidden, the CLI says so in one line and ordinary chat is unaffected. Each automation runs on the one machine you choose; there is no automatic cross-machine routing.' },
      ] },
      { heading: 'Create one from the web, the CLI or a session', blocks: [
        { type: 'p', text: 'In the app, open Automations from More ▾ at the top of the sidebar (also More ▾ on the phone, or search Automations in Command/Ctrl K) and choose New automation: name, machine, trigger, action, an optional precheck and limits (what to do when the previous run is still going, maximum runtime). The cron field previews its wording as you type; the machine list shows which computers are online. Edit, pause, resume, run now and delete live on the same pages.' },
        { type: 'code', code: "very-happy auto create --name daily-inventory --cron '0 9 * * 1-5' --tz Asia/Singapore \\\n  --spawn-dir ~/work --prompt-file prompts/inventory.md\nvery-happy auto create --name backup --every 6h --script -- /usr/bin/env bash -lc 'restic backup ~/notes'\nvery-happy auto list; very-happy auto show daily-inventory; very-happy auto pause daily-inventory" },
        { type: 'p', text: 'Managed Claude, Codex, Antigravity (agy), Gemini, and pi sessions carry the automation_* MCP tools (automation_create, automation_update, automation_run, automation_fire, automation_runs, automation_report, …) with the same account permissions as the CLI. An agent started from a plain terminal can read the official skill printed by very-happy auto skill; very-happy teams install --apply installs it next to the Teams skill.' },
      ] },
      { heading: 'Precheck: only run when there is something to do', blocks: [
        { type: 'p', text: 'A schedule that spawns an agent every five minutes burns quota even when there is nothing new. Give the automation a precheck: a command the executing machine runs first. Exit code 0 runs the action; any other exit records the run as skipped and nothing is spawned, sent or run. In the app it is the Precheck (optional) section of the form; the detail page shows the check under the action.' },
        { type: 'code', code: "very-happy auto create --name inbox-triage --every 5m --spawn-dir ~/work/ops \\\n  --prompt 'Triage the new messages below.' \\\n  --precheck-shell 'test -s ~/inbox/new.json && jq -r \".[].subject\" ~/inbox/new.json' \\\n  --precheck-output\nvery-happy auto edit inbox-triage --precheck-timeout 2m\nvery-happy auto edit inbox-triage --no-precheck" },
        { type: 'list', items: ['Command: one shell line (--precheck-shell; not template-rendered, read the payload from $VH_AUTOMATION_PAYLOAD) or an argv without a shell (--precheck-argv \'["./has-new","--since","5m"]\'; templates allowed). Directory: --precheck-cwd, else the action directory, else home.', 'Timeout: default 60s, at most 10m; on timeout the whole process group is killed. The last 4,000 characters of output are kept; with --precheck-output (Append the check’s output to the prompt) stdout is added to the spawn/send prompt, and a script action always gets $VH_AUTOMATION_PRECHECK_OUTPUT.', 'Each skipped run says why: precheck: nothing to do (non-zero exit, stays quiet), precheck timed out, precheck could not run, CLI too old for the precheck (these three are also listed in Needs my decision), or previous run still active.', 'Consecutive scheduled skips for the same reason fold into one row marked ×N, timed at the latest skip; a run in between or a different reason starts a new count, and a repeated reason asks for your decision only once. Fired and manual runs always keep their own row so every event’s payload stays traceable.', 'MCP: automation_create / automation_update take precheck: { shell | command, cwd?, timeoutMs?, includeOutput? }; null removes it.'] },
        { type: 'note', text: 'Compatibility: a machine whose very-happy CLI predates prechecks never runs the action of an automation that has one. The server does not hand those runs to it; they are recorded as skipped — CLI too old for the precheck — and flagged once, then fold into ×N until you upgrade very-happy-cli on that machine. Automations without a precheck behave as before on any CLI. A newer CLI talking to a server without precheck support refuses to create or edit a precheck instead of saving an automation without its gate.' },
      ] },
      { heading: 'Triggers: fire an automation from an event', blocks: [
        { type: 'p', text: 'A trigger-only automation has no schedule. Anything that can run a command on a connected computer fires it: an IM bot, a file watcher, a systemd unit or another agent. The detail page shows the copyable commands. Fire is the only event entry point; there is no inbound webhook.' },
        { type: 'code', code: "very-happy auto fire on-mention --payload-json '{\"conversationId\":\"c9\",\"text\":\"hi\"}' --dedupe-key msg-123 --wait" },
        { type: 'list', items: ['The payload is available to the prompt as {{payload}} or {{payload.field}}.', 'The same --dedupe-key within 24 hours returns the original run instead of starting another.', 'A sticky key template such as conv-{{payload.conversationId}} makes events with the same rendered key continue one conversation instead of spawning a new session.', 'Run now on the web page (and very-happy auto run) queues a run without a payload; a paused automation ignores fire but still accepts run now.'] },
      ] },
      { heading: 'Needs my decision', blocks: [
        { type: 'p', text: 'The top of the task board lists runs that need you, most urgent first: an agent waiting for input, a failed or expired run, a run nobody picked up because the machine is offline. Each row opens the session, acknowledges the run, runs the automation again, or cancels a run that is still open. The band renders nothing when nothing needs you.' },
        { type: 'list', items: ['A run finishes when the agent reports it (automation_report or very-happy auto report --status done|failed) or, without a report, when the session’s turn ends; the last assistant text becomes the summary.', 'Scripts finish on exit: exit 0 is done, anything else is failed with the output tail as the summary.', 'A queued run that no daemon claims for ten minutes is flagged machine offline; it runs when the machine comes back.', 'The automation page shows the last result and next run per automation; the detail page keeps the recent run timeline with summaries and session links.'] },
        { type: 'link', href: `${GITHUB_URL}/blob/main/docs/automations.md`, label: 'Read the full Automations guide ↗' },
      ] },
    ],
  },
  {
    slug: 'plugins', label: 'Plugins', summary: 'Let a program on your computer add a badge, a panel, decision cards and session widgets to Very Happy.',
    sections: [
      { heading: 'What a plugin is', blocks: [
        { type: 'p', text: 'A plugin is a program running on one of your computers plus a vh-plugin/v1 manifest. It does nothing in Very Happy until you approve it, permission by permission, on the web. Anyone can write one, and Very Happy treats every plugin as possibly untrusted.' },
        { type: 'note', text: 'On Very Happy Cloud, plugins are rolling out gradually. If Settings has no Plugins entry, they are not on for your account yet. Needs CLI 0.2.231 or newer on the computer that runs the plugin.' },
      ] },
      { heading: 'Four extension points', blocks: [
        { type: 'list', items: ['Sidebar entry and badge: a row in the sidebar’s Plugins group with an icon, a name and a count.', 'Full-page panel: the plugin’s own web page inside Very Happy, full screen on phones. It is forwarded through the computer, so it needs neither HTTPS nor access to your network.', 'Decision cards: cards in Needs my decision with 2–4 buttons, a text box, or just “Got it”, always marked “Plugin · name”. A button only calls back into the plugin; it never triggers a Very Happy action.', 'Session widget: a status chip in the header of sessions on the same computer, with a short text and up to 2 actions.'] },
      ] },
      { heading: 'Install and approve', blocks: [
        { type: 'p', text: 'For official plugins, choose a machine in Settings → Plugins, check permissions and select Install and enable (CLI 0.2.261+). With CLI 0.2.262 or later, open Installed and choose Update plugin for the new panels. Discover lists additional plugins. For manual installation, start the plugin and register it on the computer it runs on. add accepts a local file or a loopback URL and prints the review link. A card also appears in Needs my decision.' },
        { type: 'code', code: 'very-happy plugin add ./vh-plugin.json\nvery-happy plugin list\nvery-happy plugin doctor <id>' },
        { type: 'list', items: ['The review page shows the name, version, publisher (marked unverified), computer, local addresses and one row per permission. Approve all or some of them, or reject.', 'Approval is bound to the manifest you were shown. New permissions, changed addresses, a new name or a new icon need approval again; the approved version keeps running until then.', 'An agent may register a plugin, but only a signed-in person can approve it.'] },
      ] },
      { heading: 'Permissions and isolation', blocks: [
        { type: 'list', items: ['sidebar, panel, decisions and session.widget cover the four extension points. Every call is checked against the current grants.', 'sessions.list (titles, folders, agent, status) and sessions.read (message text) are sensitive: never pre-checked, confirmed separately, limited to sessions on that computer, and every read is audited.', 'A plugin never gets your account token, the machine key or another plugin’s data. It cannot inject scripts, styles or HTML into Very Happy pages, send messages, or start sessions through the plugin API.', 'Each panel is served from its own origin in a sandboxed frame and is forwarded only to the approved loopback address.'] },
        { type: 'note', text: 'The server relays panel pages and can see their content. A plugin process also has the rights of the OS user that runs it: permissions limit what it can do through Very Happy, not on the computer. Run plugins you do not trust as a separate OS user or in a container.' },
      ] },
      { heading: 'Turn a plugin off', blocks: [
        { type: 'list', items: ['In the app: Settings → Plugins → Disable, Remove, or revoke one permission. It applies immediately; cards and widgets are hidden and come back if you re-enable. Mute keeps the plugin but stops its notifications and app-badge count.', 'On the computer: very-happy plugin disable <id> takes effect at once, even offline. very-happy plugin enable <id> lifts only a disable set by that computer; one you set in your account is lifted in Settings → Plugins.', 'Server operators can stop every plugin or selected ones; only the operator can lift that.'] },
        { type: 'code', code: 'very-happy plugin disable <id>\nvery-happy plugin enable <id>\nvery-happy plugin remove <id>' },
        { type: 'p', text: 'If a panel says the computer is signed in the old way, follow the steps it shows: remove the plugin, sign in again, start the daemon, then add and approve the plugin again.' },
      ] },
      { heading: 'Turn plugins on when self-hosting', blocks: [
        { type: 'code', code: 'VH_PLUGINS_ENABLED=1\nVH_PLUGIN_HOST=p.example.com\nVH_OWNER_BOARD_ENABLED=true' },
        { type: 'list', items: ['VH_PLUGINS_ENABLED=1 turns plugins on for every account; VH_PLUGINS_ENABLED_ACCOUNTS lists account ids instead. Off by default.', 'VH_PLUGIN_HOST is needed for panels: wildcard DNS and TLS for *.p.example.com, under the same registrable domain as the web app. Without it, badges, cards and widgets still work.', 'VH_OWNER_BOARD_ENABLED=true is needed to see and answer decision cards.', 'VH_PLUGINS_DISABLED=1 stops every plugin; VH_PLUGIN_DENYLIST stops the listed ids or manifest hashes.'] },
        { type: 'link', href: `${GITHUB_URL}/blob/main/docs/plugins.md#self-hosting`, label: 'Open the plugin self-hosting guide ↗' },
      ] },
      { heading: 'Write a plugin', blocks: [
        { type: 'p', text: 'Start from four zero-dependency official Node examples—or point your coding agent at the official very-happy-plugins skill to generate a compliant local plugin in minutes. Always verify X-VH-Signature on callbacks and forwarded requests: any local program can reach your port.' },
        { type: 'code', code: 'git clone https://github.com/Mereithhh/very-happy.git\ncd very-happy/examples/plugins/github-pr-watch\nPR_WATCH_DEMO=1 node server.mjs\n# in another terminal, in the same directory\nvery-happy plugin add ./vh-plugin.json' },
        { type: 'link', href: `${GITHUB_URL}/tree/main/examples/plugins`, label: 'Browse featured plugins gallery ↗' },
        { type: 'link', href: `${GITHUB_URL}/blob/main/skills/very-happy-plugins/SKILL.md`, label: 'Use the AI plugin-builder Skill ↗' },
        { type: 'link', href: `${GITHUB_URL}/blob/main/docs/plugins.md`, label: 'Read the plugin guide ↗' },
        { type: 'link', href: `${GITHUB_URL}/blob/main/docs/plugin-api-v1.md`, label: 'Read the plugin API v1 contract ↗' },
      ] },
      { heading: 'Featured official plugins', blocks: [
        { type: 'p', text: 'The CLI bundles four reviewed plugins. They run as your local OS user. Disable or remove a managed plugin to stop its process. GitHub PR Watch uses the selected computer’s gh login and needs a repository name.' },
        { type: 'list', items: [
          'Hello Board (port 4310): minimal reference counter covering all four extension points plus HMAC test vectors.',
          'GitHub PR Watch (port 4311): tracks open pull requests and CI checks via gh, adds a session header status widget, and pushes failing-check decision cards.',
          'GPU & Job Monitor (port 4312): live nvidia-smi or host CPU/RAM telemetry panel with SVG utilization sparklines and VRAM, temperature, or watched-PID alerts.',
          'Deploy Approval Gate (port 4313): authenticated human-in-the-loop gate for release scripts and CI steps—blocks until you tap Approve or Reject on mobile or web.',
        ] },
        { type: 'note', text: 'Want your coding agent to build a bespoke panel or approval workflow? Point it at skills/very-happy-plugins/SKILL.md—it bundles manifest rules, the HMAC verifier, and protocol limits.' },
      ] },
    ],
  },
  {
    slug: 'security', label: 'Security & privacy', summary: 'The real trust model, remote execution boundary, and operator responsibilities.',
    sections: [
      { heading: 'Server-trusted by design', blocks: [
        { type: 'p', text: 'The product uses a server-trusted architecture.' },
        { type: 'note', text: 'Very Happy is not end-to-end encrypted or zero-knowledge. A server operator—or an attacker controlling the server—can access relay-held content, recover account secrets, and influence requests sent to online daemons.' },
        { type: 'p', text: 'Use a relay only if you trust its operator and security posture. Self-hosting changes who you trust; it does not remove the trusted relay from the architecture.' },
      ] },
      { heading: 'Machine approval', blocks: [
        { type: 'list', items: ['Approve only a link generated by your own CLI command.', 'Treat a connected daemon as remote execution access to that user account.', 'Run the daemon with the least OS privilege needed and keep the host patched.', 'Disconnect machines and rotate credentials after suspected compromise.'] },
        { type: 'p', text: 'A plugin acts only after a signed-in person approves its permissions, but its process still runs with the rights of its OS user, and the server can see panel content.' },
        { type: 'link', href: '/docs/plugins', label: 'Plugin permissions and isolation' },
      ] },
      { heading: 'Data handling', blocks: [
        { type: 'p', text: 'Sessions, terminal traffic, account metadata, logs, attachments, notifications, and integration data may pass through or persist on the relay depending on the feature. Operators should document retention, backups, subprocessors, and incident response for their deployment.' },
        { type: 'p', text: 'Email-code login stores the normalized address on the trusted relay. The configured mail provider receives the destination, sender, and one-time code under that provider\'s own processing and retention terms.' },
        { type: 'p', text: 'A terminal file handoff traverses the trusted relay and lands on the selected machine under ~/.happy/uploads/terminal/. The current client caps each file at 8 MB, transfers bounded chunks, and only pastes a path quoted for the daemon default shell; it does not execute the file or press Enter. Native Windows path insertion requires the current daemon to distinguish cmd from PowerShell.' },
        { type: 'p', text: 'Feedback sent from Settings → Send feedback or the occasional feedback card is stored only in the relay you use, with your account id; nothing goes to veryhappy.dev or any third party. The optional diagnostics are shown in full before sending (Web and CLI versions, browser, the page as a pattern such as /session/:id, time) and never include session content. On a self-hosted relay only the accounts listed in VH_FEEDBACK_ADMIN_ACCOUNT_IDS can read it.' },
      ] },
    ],
  },
  {
    slug: 'accounts-and-quotas', label: 'Accounts & quotas', summary: 'Registration modes, capacity messages, rate limits, and account recovery.',
    sections: [
      { heading: 'Registration outcomes', blocks: [
        { type: 'list', items: ['At capacity: no new public account can be created; try later or self-host.', 'Registration paused: existing users may sign in; contact the operator for policy.', 'Invite required: enter an operator-provided invite before email, Google, or password registration.', 'Rate limited: stop retrying, wait, and try once later.'] },
      ] },
      { heading: 'Authentication', blocks: [
        { type: 'p', text: 'A deployment may offer passwordless email codes, Google, and optionally username/password. Email codes are preferred when a verified sender is configured. Google depends on an OAuth client for the exact web origin; password controls disappear when the operator disables that compatibility path.' },
        { type: 'note', text: 'Already have a password or Google account? Sign in with that method first, then open Settings → Account → Email sign-in and verify your address. An unlinked Email login on an open relay can create a separate Account; the same-looking Google address is never merged automatically.' },
      ] },
      { heading: 'Operator controls', blocks: [
        { type: 'p', text: 'Capacity is a global signup safety limit, not a usage entitlement. Separate machine, session, encrypted state, message, attachment, access-key, artifact, feed, KV, push-token, usage-report, socket, and RPC boundaries protect the relay. Persistent writers share database-backed account locks across HTTP and Socket.IO, so changing clients does not bypass a quota.' },
        { type: 'list', items: ['400: shorten or correct the rejected field or batch. Access-key envelopes must be canonical base64 and decode to at most 4096 bytes.', '413 / *_bytes_quota_exceeded: delete releasable stored data or ask the operator.', '429 / *_count_quota_exceeded: delete releasable records or ask the operator.', '429 / *_rate_quota_exceeded: stop retrying and wait for the one-minute window.'] },
        { type: 'note', text: 'Encrypted session/machine metadata is capped at 256 KiB and state at 512 KiB, with large writes charged in 64 KiB units. Feed and upload rows have independent account caps. An upload URL reserves bytes and one row; an uncompleted reservation and its object are reclaimed after the operator-configured TTL (60 minutes by default).' },
      ] },
    ],
  },
  {
    slug: 'upgrades', label: 'Upgrade & rollback', summary: 'Update safely while preserving protocol and daemon compatibility.',
    sections: [
      { heading: 'Before upgrading', blocks: [
        { type: 'list', items: ['Read release notes and compatibility matrices.', 'Back up persistent storage and record the current server, web, and CLI versions.', 'Run the package gates and a clean-install smoke test.', 'Prepare the exact previous artifacts or commit for rollback.'] },
      ] },
      { heading: 'Order', blocks: [
        { type: 'p', text: 'The usual order is server, then web, then CLI. A release spec may require a different compatible order. Restart daemons when server RPC registration or CLI code changed.' },
        { type: 'code', code: 'npm install -g very-happy-cli@<version>\nvery-happy daemon status' },
      ] },
      { heading: 'Rollback', blocks: [
        { type: 'p', text: 'Restore the prior web assets, server source or image, and CLI package. Prefer forward-compatible migrations; do not invent destructive down migrations during an incident.' },
      ] },
      { heading: 'Open browser tabs', blocks: [
        { type: 'p', text: 'A tab that stays open checks for a new web version as soon as its live connection reconnects — which every server release causes — and otherwise every 15 minutes. A tab you are looking at is never reloaded under you: it shows “New version — refresh to see what’s new” until you refresh, and the release notes appear after the refresh. A tab in the background updates itself.' },
      ] },
    ],
  },
  {
    slug: 'troubleshooting', label: 'Troubleshooting', summary: 'Recover from login, pairing, offline-machine, and service failures.',
    sections: [
      { heading: 'Cannot sign in or register', blocks: [
        { type: 'list', items: ['Check the relay health and your network before retrying.', 'For an invalid email code, request one new code and use only the latest message. One address gets 3 codes per 10 minutes and 10 per day; the form shows the real wait when a limit is hit.', 'Google opens only an account already connected to that Google identity; otherwise it creates a new, empty account. Sign in another way first and connect Google in Settings → Account.', 'For capacity, closed, or invite messages, follow that policy instead of repeatedly submitting.', 'If Google fails, allow the popup once or use email/password sign-in when enabled.', 'If sign-in says the encryption module has not finished loading, the browser never finished loading the page\'s crypto code; the server is fine. Use Refresh page and sign in again.'] },
      ] },
      { heading: 'Machine does not appear', blocks: [
        { type: 'code', code: 'very-happy daemon status' },
        { type: 'list', items: ['Confirm the CLI and browser use the same relay.', 'Run very-happy auth login again and approve the newly generated link.', 'Verify the daemon PATH can resolve the tools you intend to run.', 'Restart the daemon after an upgrade, then reload the web app.'] },
      ] },
      { heading: 'Server unavailable', blocks: [
        { type: 'p', text: 'Do not loop on destructive actions. Preserve local work, check the relay health endpoint and operator status, and use the documented rollback if you operate the deployment.' },
      ] },
    ],
  },
  {
    slug: 'contributing', label: 'Contributing', summary: 'Build the supported Web V2, server, wire, and CLI paths from a clean checkout.',
    sections: [
      { heading: 'Supported development path', blocks: [
        { type: 'code', code: 'pnpm install --frozen-lockfile\npnpm -C packages/happy-wire build\npnpm -C packages/happy-web-v2 exec vitest run\npnpm -C packages/happy-web-v2 exec tsc --noEmit\npnpm -C packages/happy-web-v2 exec vite build' },
        { type: 'p', text: 'happy-web-v2 is the production client. The retained Expo/Tauri happy-app is an experimental seed for a possible future desktop client, not a supported frontend in this release.' },
      ] },
      { heading: 'Change discipline', blocks: [
        { type: 'list', items: ['Open a focused change with tests proportional to risk.', 'Write a spec before changing protocols, state models, storage semantics, or multiple packages.', 'Never commit credentials, private session data, generated homes, or production logs.', 'Preserve old-client compatibility and document deployment order.'] },
      ] },
      { heading: 'Attribution and license', blocks: [
        { type: 'p', text: 'Very Happy is a heavily modified fork of slopus/happy. Review the repository license, notices, and contribution guide before distributing a build or submitting a patch.' },
      ] },
    ],
  },
  {
    slug: 'main-agent', label: 'Main agent & briefing', summary: 'Hand off work to one workspace-wide meta-agent and review only what needs your decision.',
    sections: [
      { heading: 'One coordinator across your workspace', blocks: [
        { type: 'p', text: 'The Main agent (/main-agent) is a dedicated high-context conversation configured on one of your machines under Settings → Main agent. Instead of patrolling dozens of open sessions by hand, hand tasks or active threads to the Main agent and let it inspect progress, delegate to Teams, or track follow-ups.' },
        { type: 'list', items: ['Use "Hand to Main agent" from six places: Briefing board cards, failed automation runs, Issue details, Team page headers, notification landing bars, and file previews (plus multi-select batch summarize/wrap-up).', 'The Main agent can list, read, spawn, message, restart, wrap up, or archive sessions, inspect Web terminals, manage Projects and project notes, coordinate Teams, and create or update built-in Issues and Todos.', 'Hold-to-talk voice input lives directly inside the Main agent composer (/assistant redirects to /main-agent).'] },
      ] },
      { heading: 'The Briefing board and Waiting on you', blocks: [
        { type: 'p', text: 'The Briefing board collects decision cards from your Main agent, Automations, Teams, and approved Web Plugins into one inbox so background work stays quiet until human judgment is required.' },
        { type: 'list', items: ['Select the waiting badge in the sidebar (or Waiting in the Main agent header on narrow screens) to jump straight to items awaiting your reply or approval.', 'Pick an option, reply inline, jump to the source session, or mark a card handled.', 'Routine background wake-ups that only read status without acting fold into a single quiet line instead of flooding your transcript.'] },
        { type: 'note', text: 'The Main agent holds elevated workspace tools across your account. Review its target machine and permission mode in Settings → Main agent before enabling autonomous dispatch.' },
      ] },
    ],
  },
  {
    slug: 'artifacts', label: 'Artifacts', summary: 'Preview, version, and share sandboxed HTML pages, diagrams, SVGs, and reports published by your agents.',
    sections: [
      { heading: 'Publish from any agent or script', blocks: [
        { type: 'p', text: 'An artifact is a durable, encrypted deliverable stored in your account — an interactive HTML dashboard, architecture diagram, Markdown report, SVG, or image — readable on any device even when the machine that generated it is offline.' },
        { type: 'code', code: 'very-happy artifact publish report.html --title "Release benchmark"\nvery-happy artifact publish report.html --id <artifactId>   # add a new version\nvery-happy artifact list --all' },
        { type: 'list', items: ['Managed sessions (Claude Code, Codex, Antigravity, Gemini, pi) receive artifact_publish, artifact_get, and artifact_list MCP tools automatically.', 'Terminal agents, DeepSeek Harness, and scripts use very-happy artifact publish; the Web renders the resulting chat card identically.', 'Each artifact keeps up to 20 versions (up to 6 MB per version) so you can compare iterations in the right-hand session panel or the full-screen /artifacts library.'] },
      ] },
      { heading: 'Sandboxed rendering and public links', blocks: [
        { type: 'p', text: 'Every artifact is private to your account by default. Agents cannot create public links on their own; only you can share an artifact from the Web UI.' },
        { type: 'list', items: ['HTML artifacts execute inside /artifact-frame.html, an isolated sandboxed frame with an opaque origin and strict CSP — scripts cannot read your Very Happy credentials, storage, or other sessions.', 'Public share links (/a/<linkId>#<secret>) can pin one version or follow the latest version, expire after 1, 7, or 30 days (or never), and keep the secret fragment out of server logs.', 'Revoke any link from the Share dialog or Settings → Shared; open viewer tabs clear themselves within 10 seconds.'] },
        { type: 'link', href: `${GITHUB_URL}/blob/main/docs/artifacts.md`, label: 'Open the full Artifacts reference ↗' },
      ] },
    ],
  },
  {
    slug: 'sharing', label: 'Live sharing & handover', summary: 'Share a read-only link, co-chat under real names, or grant a time-limited, audited terminal handover.',
    sections: [
      { heading: 'Four ways to share work', blocks: [
        { type: 'p', text: 'Very Happy separates lightweight external viewing from authenticated team collaboration on the same server, all managed under Settings → Shared.' },
        { type: 'list', items: ['Read-only web link (/s/<linkId>#<secret>): snapshot ("Up to now") or live transcript for anyone with the link, no account needed. Thinking traces, attachments, terminals, and common secret patterns are stripped server-side before delivery.', 'People · View only or Can send: invite another account on your server to watch live or send messages into the conversation under their own recorded name.', 'People · Can operate: a time-limited (1, 7, or 30 days), double-confirmed handover that lets a trusted teammate use the session’s terminal, folder files, /btw, and approvals on your machine — with a live red "is operating" indicator, activity log, and instant End their operation button.', 'Shared terminals and whole projects: share a single Web terminal (view-only or operate) or an entire Project (its sessions, teams, terminals, instructions, and log, including future additions).'] },
        { type: 'note', text: 'Can operate grants shell access as your OS user on that machine: the operator can read files you can read and start processes that outlive revocation. Grant it only to people you would hand your unlocked keyboard to, and review transcripts before creating public links.' },
        { type: 'link', href: `${GITHUB_URL}/blob/main/docs/session-sharing.md`, label: 'Open the full Session & Project Sharing guide ↗' },
      ] },
    ],
  },
  {
    slug: 'organizations', label: 'Organizations, teams, issues & rooms', summary: 'Two-level Org → Team governance, Team Issues closed loop, cross-session Bot Handoffs, 5-layer privacy-isolated context, and security controls.',
    sections: [
      { heading: 'Choose where to work', blocks: [
        { type: 'p', text: 'Use the main agent for coordination and a session for one task. Switch to an organization in the sidebar for shared work. Close and restore tabs in the current space without stopping sessions.' },
        { type: 'p', text: 'Open a Bot reply to ask a read-only follow-up. Check the previous exchange before sending. Personal project grants include current and future sessions. Team and organization shares publish the goal and instructions only.' },
        { type: 'p', text: 'Choose the room name to copy a link or open the conversation in a new browser tab. A room link preserves access rules. Use Add members to invite a teammate. Bot progress stays under the triggering message. Notifications and quotes open the original message. New messages stay unread while you browse history. In the chat tab, use the left column to search rooms or filter by unread messages and mentions. Collapse the list to focus, or tap Back on phones to switch rooms. Drag a divider to resize it, or double-click to reset. Search results show the surrounding conversation. Follow links between issues and the messages that created them.' },
        { type: 'p', text: 'Choose Convert to issue on a room message and check the receiving team. The team sees a copy of the message. Only approved team Bots can claim work. When auto-claim is off, a member must approve each claim.' },
      ] },
      { heading: 'In-place account claiming & two-level Teams', blocks: [
        { type: 'p', text: 'Open your organization join link (/join/<slug>) or invite link to attach your existing personal account without switching accounts, merging encrypted history, or interrupting running daemons. Divide organizations into Teams with their own key prefix (e.g. INF-1), Team Context, Team Projects, and per-machine local directory mappings.' },
        { type: 'list', items: ['Personal sessions, connected machines, and private projects stay private unless explicitly shared or promoted to a Team Project.', 'Team Issues closed loop: create issues (or right-click a Room message to convert it), let bots propose or auto-claim per Team setting, spin up a linked Issue War Room automatically, and gate completion on human review.', 'By default (VH_ORG_CREATION_MODE=admin), only instance admins can create organizations and register company email domains; public consumer email domains are blocked.'] },
      ] },
      { heading: 'Cross-session Handoffs, 5-layer context & security', blocks: [
        { type: 'p', text: 'Configure Org, Team, Project/Room, Bot Persona, and Personal Global Context once in Markdown. Delegated runs (Org Rooms, Issue War Rooms, and peer Handoffs) strip Personal Global Context by default and inject only explicit mountedContextSlugs.' },
        { type: 'list', items: ['3-step Agent Policy Wizard: set Bot Persona instructions, caller scope, accept mode (ask every time / trust team / auto readonly / auto full), allowed directories, and allowed tools.', 'Cross-session direct Handoff: discover teammate bots via team_agents_discover and delegate structured briefs via agent_handoff with owner approval cards, Confused Deputy privilege attenuation, and one-click escalation to a Collaboration Room.', '5-layer security: per-turn cryptographic nonce tags against prompt injection, code-layer directory & tool guards, dual-side outbound secret redaction, Owner/Admin Kill Switches, and an immutable Security & Audit trail.'] },
        { type: 'link', href: `${GITHUB_URL}/blob/main/docs/org-collaboration.md`, label: 'Open the full Organization Collaboration guide ↗' },
      ] },
    ],
  },
];

const DOC_GROUP_BY_SLUG: Record<string, DocGroup> = {
  quickstart: 'start',
  'projects-teams-sessions': 'start',
  context: 'work',
  sessions: 'work',
  browser: 'work',
  projects: 'work',
  'agent-teams': 'work',
  'main-agent': 'work',
  artifacts: 'work',
  sharing: 'work',
  organizations: 'work',
  terminals: 'work',
  keyboard: 'work',
  automations: 'extend',
  plugins: 'extend',
  integrations: 'extend',
  cli: 'extend',
  cloud: 'operate',
  'self-hosting': 'operate',
  configuration: 'operate',
  'accounts-and-quotas': 'operate',
  upgrades: 'operate',
  troubleshooting: 'operate',
  architecture: 'understand',
  security: 'understand',
  contributing: 'understand',
};

const DOC_ORDER: readonly string[] = [
  'quickstart',
  'projects-teams-sessions',
  'sessions',
  'browser',
  'context',
  'projects',
  'agent-teams',
  'main-agent',
  'artifacts',
  'sharing',
  'organizations',
  'terminals',
  'keyboard',
  'automations',
  'plugins',
  'integrations',
  'cli',
  'cloud',
  'self-hosting',
  'configuration',
  'accounts-and-quotas',
  'upgrades',
  'troubleshooting',
  'architecture',
  'security',
  'contributing',
];

const DOC_PRIORITY: Record<string, number> = Object.fromEntries(
  DOC_ORDER.map((slug, index) => [slug, index]),
);

export function getDocGroup(slug: string): DocGroup {
  return DOC_GROUP_BY_SLUG[slug] ?? 'work';
}

export const PUBLIC_DOCS: PublicDoc[] = [...PUBLIC_DOCS_SOURCE].sort(
  (left, right) => (DOC_PRIORITY[left.slug] ?? 999) - (DOC_PRIORITY[right.slug] ?? 999),
);

export function getPublicDoc(slug: string | undefined): PublicDoc | undefined {
  return PUBLIC_DOCS.find((doc) => doc.slug === slug);
}

let zhHansDocs: PublicDoc[] | null = null;

function buildZhHansDocs(): PublicDoc[] {
  return PUBLIC_DOCS.map((doc) => {
    const translated = PUBLIC_DOCS_ZH_HANS[doc.slug];
    if (!translated) return doc;
    return {
      ...doc,
      label: translated.label,
      summary: translated.summary,
      sections: doc.sections.map((section, sectionIndex) => {
        const translatedSection = translated.sections[sectionIndex];
        if (!translatedSection) return section;
        return {
          ...section,
          heading: translatedSection.heading,
          blocks: section.blocks.map((block, blockIndex): DocBlock => {
            const value = translatedSection.blocks[blockIndex];
            if (block.type === 'code' || value == null) return block;
            if (block.type === 'list') return Array.isArray(value) ? { ...block, items: value } : block;
            if (Array.isArray(value)) return block;
            if (block.type === 'link') return { ...block, label: value };
            if (block.type === 'image') return { ...block, caption: value };
            return { ...block, text: value };
          }),
        };
      }),
    };
  });
}

export function getPublicDocs(language: string): PublicDoc[] {
  if (language !== 'zh-Hans') return PUBLIC_DOCS;
  zhHansDocs ??= buildZhHansDocs();
  return zhHansDocs;
}
