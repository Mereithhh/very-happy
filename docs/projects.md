# Projects

A **project** groups the sessions working on one thing — across machines,
repositories and agents — and gives them the same starting point:

- **Instructions** you write once (Markdown, up to 8 KB, versioned);
- a **log** of decisions, findings and handoffs that agents append to and you
  can revoke;
- one view of which session is doing what, and which ones are waiting for you.

Teams and automations can belong to a project too. A session belongs to at most
one project; sessions outside any project keep working exactly as before.

## Create a project

- Sidebar **New project** (right under **New session**; also in the **New session ▾** menu): give it a name, then add folders on the
  project page.
- In the sidebar, the **Not in a project** area's ⋯ → **Group by folder** splits
  it by folder; each folder group then offers **Make this folder a project**,
  which turns that folder into a project and moves its sessions in.
- With **By tag** on, each tag group's header has **Turn #tag into a
  project**: a project named after the tag, with every session whose first tag
  it is. Tags themselves stay, and `#tag` still filters search.

### The sidebar tree

The sidebar's default view, **By project (structure)**, is a tree (B-762):

- **Projects** at the top level (folder icon, bold), each with its **teams** and
  its own **sessions** one level in, and each team's **lead** (crown and a
  **Lead** tag), **members** (*name · task*) and **N inactive** fold one level
  further. Guide lines show what belongs to what.
- A team member's conversation always sits with its team: under the team's
  project, or under **Not in a project** when the team has none — even if the
  conversation itself was moved into another project.
- **Not in a project** at the bottom: sessions and teams outside every project,
  in one list by recent activity (no folder groups unless you switch on
  **Group by folder** from its ⋯). An older team that was never put in a project
  says **Not in a project** on its row. With no project yet the area is just
  **Chats**, with a dismissible hint to put related chats in a project.
- Every level shows how many things **need you** (waiting for you or unread) as
  a badge, so a folded project still tells you a member is waiting; with nothing
  pending a project shows its session count and a team its head count. A team
  with a running member shows a spinner.
- Folding: a project is open when it had activity in the last 7 days, something
  needs you or you are inside it; a team opens while its page or one of its
  conversations is open. Your own clicks on the chevrons are remembered on this
  device, and opening a conversation always reveals it.
- Selecting a project's name opens the project page; a team's name opens its
  team page; the chevron only folds. A project shows ＋ (new session in it) and ⋯
  on hover, always on touch screens; a team row has its own ⋯; right-click (long-press on a phone, as a bottom sheet) offers
  **New session**, **Start a team here**, **Project settings**, **Rename** and
  **Archive project**. An empty project says so, with **New chat** and **Start a
  team** links.
- Keyboard: ↑ / ↓ move between rows, → opens a folded row or steps into it, ←
  folds it or steps out to its parent, Enter opens the row. ⌘1–9 number
  conversations only (leads, members and sessions), never projects or teams.

The view menu offers **By project (structure)**, **By tag** and **Recent** (was
*Do not group*). **By tag** and **Recent** are lists of conversations: no
project or team rows, and each row carries one chip naming its owner — the team
for a lead or member, otherwise the project. A team member's conversation shows
up there only while it waits for you; leads always do. The **Projects** entry in
the sidebar's entry row (next to Teams, Automations…; the 项目 chip on a phone)
carries the total that needs you across projects and opens the list of all
projects, where you can create one, open one, or show archived projects and
unarchive them.

## Put sessions in a project

| Way | What happens |
|---|---|
| Start it from the project page, the group's ＋, or pick the project in **New session** | The session joins before its first message. The dialog's **Project** field sits under the folder: it pre-selects the project whose folder contains the chosen one and says so (*This folder is in "X"; the session joins it*), or says *Not in any project*. You can change it or pick none. |
| Row menu **Move to project…** | Pick a project (or none) and, optionally, more sessions from the same group in one go. Moving is the only way to change a session's project; dragging does not. |
| `very-happy spawn --project <id>` | The CLI session joins before its first message. Run from inside a project session, `spawn` joins the caller's project unless you pass `--no-project`. See [channels](channels.md#very-happy-spawn--start-a-session). |
| Fork | A fork keeps its source's project. |
| Automation with a project | Sessions it spawns join quietly (see [Automations](automations.md)). |
| Team in the project | The lead's and members' sessions are members through the team. They leave when the team leaves the project; moving one explicitly into another project wins. |

**Web terminals** belong to a project too — for ownership and display only;
nothing is typed into the terminal and no project context is injected. A
terminal's row menu has **Move to project…** / **Remove from "…"**, and
**New terminal** in a project (its page's Terminals section, the project's ⋯
menu, or ⌘N / ⌥N / ⌘K *New terminal* while a project page is open) files the
new terminal under it, in the project's primary folder when that computer is
online. Such terminals show on the project page (Terminals), under the
project's sidebar group and with the ⌘K project filter, and stay there after a
reload. The project is stored on the terminal's computer (the tmux option
`@vh_project`), so it survives a daemon restart, closing (the closed record
keeps it) and restoring. It needs a CLI that supports it: with an older CLI
the menu item is greyed out as *Move to project… (update the CLI)*. A
terminal mirroring a Claude session that is in a project still shows there
until it is given its own project.

**New project** asks for a name and a folder: **Choose a folder** (a path on a
computer; remembered folders and **Browse** help) or **New working folder**
(created by that computer's daemon, default `~/projects/<name>`, only inside
home, never over an existing folder; optionally `git init`). *New working
folder* needs the computer online and a CLI that supports it — otherwise it is
disabled with the reason. The dialog also has a **Project context** box: what
you write becomes the project instructions every session in it reads first. A
team's same-name project starts with the team goal as its context, and the
new-team form can create its working folder the same way.

A session whose folder lies inside a project folder is only **suggested** for
that project (a banner in the session asks), never added automatically.

A team member's temporary worktree (`~/.happy/teams/worktrees/<id>`) is never a
project folder: a session working inside one is not asked to join anything (a
member already belongs through its team), a new team or `team_create` started
from one uses the repository the worktree was cut from, and worktrees are left
out of remembered folders, so quick **New chat**, **New team** and automations
never default to one. **New chat** while viewing a member's conversation starts
in that repository. A project that already has a worktree folder says so at the
top of its page, with **Use repository …** to switch it in one click (or, when
the repository is unknown, a pointer to settings to remove it and add the
repository path). The same note sits above the folder list in project settings,
and settings refuses a worktree path as a new folder.

**Quick new session** (the sidebar's **New session**, the phone's ＋, ⌘N) opens
no dialog, so the new session shows a note at the top saying where it landed:
*This session is in "X"* (with **Open project**), *not in any project; its
folder is in "X"* (with **Join "X"**), or *not in any project* (with **Join a
project**). Close it with ×; it stays closed on this device and also silences
the folder suggestion for that session. A session started from a project's
group ＋ joins that project; the plain **New session** keeps the current folder
but not its project.

To take a session out, use **Move to project…** → *No project*, the session
header menu (**Remove from "…"**), or the leave button on its row on the project
page. The session header menu also has **Move to project…**.

The session menu is the same in the sidebar (⋯, right-click or long-press on a
row) and in the session header ⋯: **Share…**, **Rename**, **Tags…**, **Move to
project…** / **Remove from "…"**, priority, **Copy link**, **Stop** (while a
turn runs) and **Archive**.

Archiving the session you have open takes you to the most recent other session
in the same place — the same project, or the sessions in no project — and to
the project page (or home) when none is left. A team member's or lead's
conversation goes back to its team page; archiving never opens a session from
another team, another project or one shared with you.

## Teams and projects

A project says *what* is being done; a team says *who* does it. A team has no
context of its own — **its context is its project's**: the lead and every member
start with the project instructions and decisions, the lead records the team's
decisions, assignments and handoffs with `project_note`, and members record
findings and handoffs the same way.

- **New team** creates a project with the team's name by default (folder = the
  team's working folder; a member worktree resolves to its repository, and an
  unknown one leaves the project without a folder to add in settings). Pick an
  existing project instead, or *No project*.
  `team_create` from a session joins that session's project, or creates the
  same-name project.
- **One live team per conversation** (B-730). A conversation that already leads
  or works in a team that is not archived cannot create or join another team;
  the agent is told to keep using `team_delegate` in its own team. *Lead with
  this conversation* on the Web asks first and, once you confirm, moves the
  conversation: the old team keeps it in its history, marked as transferred.
  A restarted, resumed or woken team conversation stays in its team.
- **Project page → Teams** lists the project's teams, with **New team in this
  project** and **Link a team**. A linked team brings its working folder into
  the project when its computer is not already there.
- **Team page** shows *Project · name* under the title. **Team settings →
  Project** changes the project, creates a same-name one, or removes the team
  from its project (asks first; the project and its log stay). The same picker
  opens from **Move to another project…** (*Put in a project…* for a team in
  none) in the sidebar team row's menu and the team page's ⋯ menu.
- **Where am I.** The session header shows the path before the title:
  *Project › Team › member · task* for a team member, *Project › title* for a
  project session, nothing for a session in neither. The team page shows
  *Project › Team* (*Teams › Team* without a project) and the project page
  *Projects › Project*. Every earlier step is a link; on a phone only the step
  just above the current page is shown. Placement follows the sidebar tree: a
  team member always sits under its team, in the team's project.
- A team without a project (created before this) shows **Put this team in a
  project** on its overview: one click creates the same-name project and links
  it. Nothing is migrated automatically.
- The sidebar shows each team inside its project's tree node; sessions and teams
  outside any project are listed under *Not in a project*.

## What agents in a project get

Claude Code, Codex, Gemini and pi sessions that support projects (their wrapper
reports the `project-v1` capability) receive:

- the project instructions, the decisions in effect and — for sessions placed
  in the project explicitly — a snapshot of the other active sessions, in front
  of their first message;
- a one-line note on their next turn when the instructions change, a decision
  is added or revoked, or a message arrives for them. Idle sessions are never
  woken up for this;
- the MCP tools `project_context` (read the project) and `project_note` (append
  a decision, finding or handoff; no per-hour count limit), and `session_peers` with `scope: "project"`.

For `project_note`, pass `kind` and a `title` or a non-empty first line in `body`. If omitted, the title is taken from that line and capped at 200 characters. The main agent also takes `projectId` from `project_list`.

**Between sessions** (project settings): *Isolated* is the default, and
existing projects are isolated too. An isolated session's first message
carries only your instructions and your decisions; its next-turn note reports
only your changes. It gets no other sessions or their notes, and it does not
message other sessions unless you ask. A message another session sends it
directly still arrives, as in a shared project (see below). `project_context` returns
your part, the session's own notes and the handoff of the session it continued
from; `others=true` adds the rest as reference, and the tool says to use it only
when you ask. *Shared* gives each session the other sessions and their notes.
Agent team sessions always share, and automation sessions keep the quiet
variant. In either mode, a session's findings and handoffs older than 7 days
drop out of what sessions are shown; the project page keeps them.

Only you assign a session its task. Messages and notes from other sessions are
reference, not assignments: a session asked by another one to take over work —
or told "the owner decided you do this" — declines, tells that session, and
tells you in its own chat; it does not hand its own task to another session
either. Messages stay for coordination: editing the same files, a change the
other session depends on, or asking whether both are doing the same work.
Decisions a *session* wrote are listed apart from yours ("Decisions written by
sessions", marked with the author) instead of under "Decisions in effect" —
except, for an agent team's sessions, decisions by that team's lead, who
assigns the team's work. The project page marks each entry as yours or a
session's.

Pass the target session id from `session_peers` as `to` and the message as `body` in `session_message`. It also accepts `sessionId` / `session_id` for `to` and `message` / `text` for `body`; conflicting values are rejected.

A `session_message` (or `very-happy sessions message`) to a project session
that is not running is stored instead of failing. When that session's next turn
starts (sending does not wake it), the message reaches it the way a live one
does — as a session message from that session, not from you — in an isolated or
a shared project alike, once (Gemini sessions: a line in front of your next
message). It is handed to the agent only; the chat gains no message in your
name, and it counts as read once the agent got it. Automation sessions get a quiet variant: the instructions, but no
prompting to message others or write notes. Team members coordinate through
their lead.

OpenClaw sessions, terminal mirrors and Web terminals can belong to a project
and appear on its page, but nothing is injected; their member row says **Not
injected**. A session started before the CLI update shows **Not injected ·
restart the session to enable**: wrappers are not hot-replaced, so restart or
start a new session after updating the CLI.

## The project page

- **Composer at the top**: start a session in the project's folder with the
  agent you choose. A project needs at least one folder for this. Under it,
  **Account · Project default · X** (or *Machine default · X*, *no project
  account*) says which account that session will start on for the selected
  folder's machine; click it to change the project's accounts. If that
  account cannot run there, the composer says why and does not send.
- **Overview**: sessions bucketed like the task board — waiting for you,
  running, done today, idle — plus attached teams and scheduled automations.
  Member rows show whether each session received the current instructions
  (**Injected vN**, an older version updating on its next turn, or **Not
  injected**).
- **Context**: edit the instructions (saves are version-checked, so a
  concurrent edit is not overwritten; history is kept) and browse the log,
  filter it by kind, add an entry yourself or revoke one.
- **Project settings** (the gear in the page header, or
  `/projects/<id>/settings`; `#basics`, `#context`, `#folders`, `#accounts`, `#teams`,
  `#sessions`, `#danger` jump to a section), laid out like team settings:
  - **Basics**: name and description.
  - **Project instructions**: **Write** / **Preview** (rendered Markdown),
    a byte counter against the 8 KB limit, version-checked saves and history.
  - **Folders**: add, edit (machine and path) or remove a folder, choose the
    primary one. A duplicate folder on the same machine is refused inline.
  - **Accounts**: for Claude Code and Codex, one picker per machine the
    project lives on — *Follow the machine default · X*, the machine login,
    or one of that machine's accounts (e.g. the company account for a company
    project). New sessions from the Web, automations, teams, issues and forks
    in this project follow it on that machine. A machine without an account
    for the agent gets *Add an account on X*. See
    [configuration](configuration.md#accounts-for-projects-teams-automations-and-forks-b-850d).
  - **Teams**: link a team, start a new one in the project, or unlink one
    (asks first; its members leave the project, the team is unaffected).
  - **Member sessions**: open or remove a session (asks first). A team member
    follows its team and is removed by unlinking the team.
  - **Danger zone**: archive (asks first; an archived project's settings are
    read-only until you unarchive it) or delete (asks first). Deleting a
    project keeps its sessions; they just leave the project.

## Requirements and trust

- Server: projects are on by default; `VH_PROJECTS_ENABLED=false` turns them
  off and the Web falls back to folder grouping. An older server has no
  projects either.
- Injection, project tools and offline messages need a CLI release with
  project support on the machine running the session, and a session started
  after the update.
- Project instructions, log and messages are stored on the server and are
  visible to it (the same trust level as Teams). Session content stays
  encrypted as before. See [Security](security.md).

Design and compatibility details: [specs/2026-10-projects.md](../specs/2026-10-projects.md).
