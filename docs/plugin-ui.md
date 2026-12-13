# Plugin UI design guide

Design for someone opening Very Happy between two tasks. In the first screenful they should see **what needs attention, why it matters and what they can do next**. Keep setup and troubleshooting within reach.

Use this guide with the [v1 API](plugin-api-v1.md), the [host design language](design-language.md) and the [working examples](../examples/plugins/README.md). The dimensions below are design targets. A plugin runs in its own document and owns its CSS.

## Choose the surface

| User question | Where to answer | Example |
| --- | --- | --- |
| Should I open this? | Sidebar badge, counting distinct unresolved items | Three failing builds, even if each check retried twice |
| Does this affect my current session? | Session widget, a short status and up to two actions | Tests failed · View log |
| Do I need to decide now? | One decision per stable key, closed when resolved | Approve deploying a named revision to staging |
| What happened and what can I do? | Panel with details, controls and history | Inspect the changes, open the source, review past decisions |

Count the same population in the badge and its destination. Opening the panel should reveal the counted items. Keep informational updates out of the decision queue. Request only the permissions each surface needs.

## Start with the work

- **Queue or inbox.** Put requests for the user first. Show the subject, next step, person or source and time in each row. Use counts to jump to a group. Collapse quiet history when there is active work. When every open group is empty, show one clear empty state and useful recent activity. Preserve a board view when comparing stages matters.
- **Resource monitor.** Lead with the current reading, unit, capacity and time window. Pair a trend with exact values and a searchable process list. Distinguish zero from unavailable hardware, warming up and a stale sample. Label demo data. See [machine monitor](../examples/plugins/gpu-job-monitor/panel.html).
- **Approval.** Put the target, environment, revision, requester and consequences next to the decision. Show the final result and remove obsolete actions. See [release gate](../examples/plugins/deploy-approval-gate/).
- **Settings.** Give common actions a short path. Keep defaults and the effect of a change visible. Put optional routing, raw identifiers and diagnostics in a named disclosure. Keep search and filters available on long lists.

For example, a review panel could open like this. The sample counts and names are illustrative.

```text
Needs review  2       Running  1       History       Search
──────────────────────────────────────────────────────────────
Build #42 · payments       │ Build #42 · payments
Check failed · 2m ago      │ Integration tests failed on macOS
                           │ 2 failed of 34 · updated 10:14
Build #41 · docs           │
Approval needed · 8m ago   │ [Open failed tests]   View changes
                           │ ▸ Runner details
```

On a wide panel, selecting a row can open a neighboring detail pane. Keep the list usable, highlight the selected item and let each pane scroll. At phone width show one pane at a time with a visible Back action. Restore the filter, scroll position and focus to the initiating row. Use the panel's available width, since the host sidebar and a split screen can make a laptop narrow.

## Match the host

Map local variables to [Very Happy tokens](../packages/happy-web-v2/src/styles/tokens.css). The iframe cannot inherit the host stylesheet. Start with these pairs and keep contrast when changing theme.

| Role | Light | Dark |
| --- | --- | --- |
| Canvas / raised surface | `#fcfcfb` / `#ffffff` | `#151515` / `#1a1a19` |
| Text / secondary | `#171715` / `#555650` | `#ecede8` / `#b2b4ad` |
| Hover or selection | `#f3f3f1` | `#20201e` |
| Live signal | `#167d70` | `#56b8a7` |
| Warning / failure | `#845c09` / `#b52f35` | `#e6b450` / `#ff6b6b` |

- Use a native UI font, a 4 px spacing scale, 12 px metadata, 14 px rows and 16–20 px headings. Align numbers with tabular figures. Use a single divider between groups. Reserve elevation for overlays.
- Give each action area one high-contrast primary button with canvas text on ink. Keep teal for live activity. Pair every status color with text or an accessible label. Aim for 4.5:1 text contrast.
- Use native links and buttons, visible keyboard focus, labeled fields and accessible names for icon buttons. For coarse pointers allow at least 44 × 44 CSS px per action and 16 px inputs. Check the on-screen keyboard, safe areas, reduced motion and zoom.
- Let long values wrap. If a preview is shortened, make the full value available by touch and keyboard. Fold wide tables into labeled rows or give just the table its own scroller.

## Integrate the panel

Follow the host theme at startup and as it changes. Fall back to system preference when opened alone. This minimal example sends only non-sensitive requests and accepts theme values from the parent window.

```js
const os = matchMedia('(prefers-color-scheme: dark)')
let hostTheme
function paint() {
  const theme = hostTheme || (os.matches ? 'dark' : 'light')
  document.documentElement.dataset.theme = theme
  document.documentElement.style.colorScheme = theme
}
paint()
os.addEventListener('change', paint)
if (parent !== window) {
  const pending = new Set()
  window.addEventListener('message', ({ source, data }) => {
    if (source !== parent || data?.vh !== 1) return
    const theme = data.event === 'host.themeChanged'
      ? data.params?.theme
      : pending.delete(data.id) && data.ok && data.result?.theme
    if (theme !== 'light' && theme !== 'dark') return
    hostTheme = theme
    paint()
  })
  for (const method of ['host.hello', 'host.theme.subscribe']) {
    const id = method + '-' + Date.now()
    pending.add(id)
    parent.postMessage({ vh: 1, id, method, params: {} }, '*')
  }
}
```

`host.hello` also supplies locale and mobile hints. Respect the panel's actual viewport. Use `host.navigate` for eligible sessions and `host.openExternal` for HTTPS destinations. Handle denial, timeout and cancellation. The host owns the installation, machine identity and disable controls. See the [bridge contract](plugin-api-v1.md).

The sandbox blocks browser modal dialogs. Build confirmations in the page with a named dialog, focus inside, Cancel, Escape and focus restoration. Describe exactly what will change. Keep read-only views useful when permission is missing. Enforce authorization on the server and [verify signed requests](../examples/plugins/hello-board/verify.mjs).

## Design for real data

| State | Expected behavior |
| --- | --- |
| First load or missing setup | Show structure immediately, then the next setup action if needed |
| Empty or filtered to zero | Distinguish “All caught up” from “No matches” and offer Clear filters |
| Refresh | Poll JSON while visible in v1, ignore late responses, preserve selection, expanded groups, drafts, composition and scroll |
| Partial failure or offline | Keep the last good data, show its age and a targeted retry. Keep unrelated work usable |
| Write in progress | Block duplicate submits. On failure restore the item and draft, explain how to retry |
| Success | Reflect the result in the item, counts and host surfaces. Move focus predictably if the row disappears |

## Review before shipping

1. Start from a fresh install. Complete the primary task and find settings without reading a manual. Check every old action still has a path.
2. Test the standalone page and sandboxed panel. Toggle host theme against the OS preference. Check session navigation and cancellation.
3. Exercise narrow phone (320 and 390 px), tablet split view and wide desktop with coarse and fine pointers. Inspect overflow, keyboard visibility and focus return.
4. Try zero items, one item, a long list, long unbroken text, a failed request, a slow request finishing after navigation and an update while typing.
5. Test the actual write path with isolated fixtures. Confirm retry and double taps cannot duplicate effects. Include light and dark screenshots with synthetic data in review.
