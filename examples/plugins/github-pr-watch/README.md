# GitHub PR Watch: official Very Happy plugin

A zero-dependency Node 20+ plugin (`vh-plugin/v1`) that monitors open GitHub pull requests and CI checks for a local Git checkout—giving you PR visibility right inside Very Happy without adding a heavy built-in GitHub GUI to the core workspace.

| Extension point | What it does |
| --- | --- |
| **Sidebar badge** | Shows the failing-PR count (`tone: "attention"`) or total open PRs. |
| **Full-page panel** | Mobile-first PR & CI check list with `All / Failing / Passing` filters, 1-click copyable agent fix prompt, and safe `host.openExternal` links. |
| **Decision cards** | Pushes a **Needs you** card when a PR's CI checks fail (`Mute this SHA`, `Got it`, or optional `Rerun failed checks`). |
| **Session widget** | With `PR_WATCH_SESSION_ID`, displays a live PR/CI status chip in the session header with **Refresh** and **Mute SHA** actions. |

## Quick start

1. Start the plugin (use `PR_WATCH_DEMO=1` to preview immediately without `gh` auth, or point `PR_WATCH_DIR` at your Git repo):
   ```bash
   PR_WATCH_DEMO=1 node server.mjs
   ```
2. Register it on the same computer:
   ```bash
   very-happy plugin add ./vh-plugin.json
   ```
3. Approve the permissions in **Needs you** or **Settings → Plugins**, then open **PR Watch** in the sidebar.

## Options

| Variable | Default | Meaning |
| --- | --- | --- |
| `PR_WATCH_PORT` | `4311` | Must match `upstream` and `callback.url` in `vh-plugin.json`. |
| `PR_WATCH_DIR` | current directory | Local Git repository directory passed to `gh pr list`. |
| `PR_WATCH_SESSION_ID` | unset | Optional session on this computer to attach the header status widget. |
| `PR_WATCH_DEMO` | unset | `1` = use built-in sanitized fixture PRs (no `gh` CLI required). |
| `PR_WATCH_ALLOW_RERUN` | unset | `1` = add a **Rerun failed checks** button on failing-PR decision cards (`gh run rerun --failed`). Off by default. |
| `PR_WATCH_INTERVAL_MS` | `60000` | Poll interval in ms (minimum `15000`). |
| `PR_WATCH_INSECURE_LOCAL` | unset | `1` = allow unsigned local reads/writes when previewing `http://127.0.0.1:4311` directly outside Very Happy. |

## Test

```bash
node --test server.test.mjs
```
