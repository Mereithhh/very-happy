# Keyboard and touch navigation

Very Happy is keyboard-first on a desk and touch-reachable on a phone. The Web
client keeps application shortcuts above the terminal input path without
pretending the browser can surrender every reserved key.

## Flow mode

In a personal chat or terminal, press **Command+Shift+Enter** to toggle flow
mode. Use Ctrl in place of Command on Windows or Linux. You can also search
for “flow” in the command palette. If the browser blocks fullscreen, the
single column stays available. The tools button brings the sidebars back.

| Keys | In flow mode |
| --- | --- |
| Command+K, Enter | Return to the previous available session. Type to search. |
| Command+Shift+K | Show or hide your default panel, or pick one. Use **Change panel** to set or clear the default for this account in this browser. |
| Space / Shift+Space, PageDown / PageUp | In conversation preview, scroll one page with overlap. |
| Ctrl+D / Ctrl+U, gg / G | In conversation preview, scroll down / up half a page, or jump to the start / end. |
| j / k, gg / G | In chat, move between rendered messages or jump to the first or last. |
| /, n / N | Find text in the loaded conversation and move between matches. |
| Enter, y | Expand details where available or copy the selected message. |
| i, Esc | Write in the composer or return to browsing. |
| h / l | Move between workspace tabs. Confirm before entering a terminal. |
| t / w | Ask a compatible panel for tasks or decisions. |
| ?, q | Show shortcuts or leave flow while browsing. |

Single keys apply only when browsing a chat. Editors and terminal programs
retain ordinary typing, Escape and their own shortcuts. Closing the quick
panel preserves its frame during the same flow. Reloading, changing panels
or leaving flow ends that temporary state.

## Command palette — the one search entry

Press `Command+K` on macOS or `Ctrl+K` on Windows/Linux. `Command+Shift+F` /
`Ctrl+Shift+F` and the sidebar search button open the **same** palette (B-865).
It searches shipped actions, chats, terminals, settings, and what was said in
every conversation. It supports the same `#tag` query grammar as sidebar search.

- `Arrow Up` / `Arrow Down`: move through matches. Only the bare keys do;
  with `Shift`, `Command`/`Ctrl` or `Alt` they move the caret or extend the
  selection in the search box, as in any text field. The same holds for the
  `Command+P` / `Ctrl+P` file finder (B-655).
- `Enter`: run the highlighted action or open the selected work.
- `Escape`: close the palette (an open filter menu closes first).
- Touch: the sidebar search button opens this palette, so it never needs a
  hardware keyboard. On a phone it fills the screen.

Current actions include new chat, new terminal, new terminal in a chosen
directory, voice assistant, clipboard history, notes, todo list, and settings.
The result index also contains chats and terminals, and — once you type —
the conversation content described below.

On macOS the application chord is `Command`, not `Control`. This is deliberate:
`Ctrl+K`, `Ctrl+J`, `Ctrl+N`, and `Ctrl+R` continue to reach readline and the
actual agent TUI in a Very Happy terminal.

## Searching what was said

Type two or more characters in the palette and a **Conversation content** group
joins the results (about 250 ms after you stop typing; the other groups answer
at once and never wait for it). It searches every session of the account:

- titles, folders, machines, agents, projects and tags — instantly, in the
  browser (`#tag` filters by tag, as in the sidebar);
- what was said — every online machine searches its own Claude Code / Codex
  history index in parallel (CLI 0.2.166 or newer); a conversation no session
  owns yet shows as **Importable** and opens the machine's history import;
- messages this tab has already loaded, for every agent (pi and Gemini included).

A session appears once. When its title already matched, its highlighted snippets
(up to three) sit under its row in **Chats**, and `Enter` simply opens it;
otherwise the session is a row of **Conversation content**, and `Enter` opens it
on the first hit. Clicking a snippet opens the session on that message (older
history is loaded when needed) and highlights the terms. Typing again drops the
answers to the previous query.

A filter row under the search box narrows chats and content alike: status (not
archived — the default —, waiting for you, include archived, archived only),
project, machine, agent and time. **Reset** returns to the default.

When a machine is offline, runs an older CLI, does not answer within 5 seconds
or is still building its index, the **Conversation content** header says so —
for example "Searching 1 machine… · 2 machines offline" — with the machine names
underneath. Offline machines are never reported as "no results".

Inside a web terminal on Windows/Linux, `Ctrl+Shift+F` stays the terminal's own
find; use `Ctrl+K` or the sidebar button there.

## Shortcut reference

| Action | macOS | Windows / Linux | Touch |
|---|---|---|---|
| Command palette and search | `Command+K` or `Command+Shift+F` | `Ctrl+K`, or `Ctrl+Shift+F` outside a terminal | Sidebar Search |
| Switch visible sidebar rows 1–9 | `Command+1` … `Command+9` | `Ctrl+1` … `Ctrl+9` | Tap the row |
| Saved prompt menu | `Command+.` | `Ctrl+.` | Prompt shortcut button |
| Toggle notes | `Command+J` | `Ctrl+J` | Notes header button |
| Open the main agent, toggle its temporary panel from a wide ordinary session, or go back from the main agent page | `Command+Shift+E` | `Ctrl+Shift+E` | Sidebar **Main agent** (full-screen page) |
| Ask the main agent from the palette | `Command+Enter` in `Command+K` | `Ctrl+Enter` in `Ctrl+K` | Palette row **Ask main agent** |

From the main agent’s own session, the shortcut and **Ask main agent** open the full-page conversation. A docked main agent temporarily hides the session workspace. Close the dock to restore the workspace, or open a workspace tab to close the dock.
| Edit current title/tags | `Command+R` | `Ctrl+R` | Row menu → Rename / Tags |
| Go back | `Command+[` or `Alt+Left` outside editors | `Alt+Left` outside editors | Back button or left-edge swipe |
| New terminal in installed PWA | `Command+N` | `Ctrl+N` outside editable/terminal input | New button |
| New terminal in a browser tab | `Alt+N` outside editors | `Alt+N` outside editors | New button |
| Close current session in installed PWA | `Command+W` | `Alt+W` (`Ctrl+W` remains window behavior) | Row/header close action |
| Close current session in a browser tab | `Alt+W` | `Alt+W` | Row/header close action |

On the main agent page, select **Waiting** in the header to open the briefing
when it opens as a drawer. Press **Esc** or click outside the drawer to close it.

The row-switch and rename shortcuts depend on the sidebar being mounted: they
work with the visible desktop sidebar and on the mobile list, but not from a
collapsed-sidebar/mobile-detail surface. Use the visible title or row action in
those states.

If updates stall on a touch device, pull down from the top of the session list
or from the session header and release when prompted. The Web client reconnects
and catches up without reloading. Scroll to the top of the conversation itself
to load older messages.

While the saved shortcut menu is open, digits `1`–`9` choose the corresponding
entry. Chat entries are inserted for review. In a terminal, ordinary entries
are pasted without Enter, while entries explicitly marked with `$` are run
immediately; that distinction is visible in the shortcut editor and menu.

## Browser and input boundaries

Normal browser tabs reserve `Command/Ctrl+N` and `Command/Ctrl+W`. A page cannot
reliably prevent the browser from opening a window or closing its tab, so those
chords are advertised only for the installed PWA. `Alt+N` and `Alt+W` are the
normal-tab fallbacks. `Alt` fallbacks do not fire in ordinary editable fields;
terminal and text input must retain their native editing behavior.

On Windows and Linux, the installed-PWA `Ctrl+N` chord is likewise not
intercepted inside an input, textarea, contenteditable surface, or xterm. This
keeps editor and readline next-history behavior intact; use the visible New
button from those focused surfaces.

The close shortcut archives the current chat or closes the open terminal.
With confirmation enabled (the default), one press opens the dialog even
right after switching chats. The archive dialog names the chat, and additional
presses have no effect while the dialog is open. Turn confirmation off in
**Settings → Appearance** to skip the dialog. In that mode, right after
switching chats, the first press shows the new chat’s name and the second
archives it. On other routes the shortcut goes to the browser.

Saved-shortcut selection and the public command demo ignore navigation keys
while an IME composition is active.

Safari may reserve `Command+.` for stopping a load. Use `Ctrl+.` or the visible
Shortcuts button there.

## Caret keys in the message box

The composer never handles caret or selection keys itself, so they behave
exactly like any other text box in the same browser. The platforms differ:

| Move to | macOS | Windows / Linux |
|---|---|---|
| Start / end of line | `Command+Left` / `Command+Right` | `Home` / `End` |
| Start / end of text | `Command+Up` / `Command+Down` | `Ctrl+Home` / `Ctrl+End` |
| Select to start / end of line | `Shift+Command+Left` / `Right` | `Shift+Home` / `Shift+End` |

On macOS, `Home` and `End` scroll instead of moving the caret, and Safari leaves
the caret where it is. While the `/` command list is open, only a bare
`Arrow Up` / `Arrow Down` moves through it; with a modifier they edit the text
(B-640).

## Mention a file with `@`

Type `@` at the start of a word anywhere in the message box to search the
session's project files (the same list and ranking as `Command+P` /
`Ctrl+P`). Bare `Arrow Up` / `Arrow Down` move through matches; `Enter` or
`Tab` inserts `@path/relative/to/the/project` and a space; `Escape` closes the
list for that word. On a phone, tap a match. Paths with spaces are inserted as
`@"dir x/file.md"`.

Claude Code reads a mentioned file into the conversation itself (a folder gives
its listing); other agents receive the path as text. The list needs a git
repository and an online machine; otherwise it says so. `a@b` (an e-mail
address) never opens it (B-035).

See [Getting started](getting-started.md) for installation and first connection,
including `very-happy daemon start`.
