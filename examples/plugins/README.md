# Featured Very Happy Plugins (`vh-plugin/v1`)

Official zero-dependency Node 20+ plugins you can audit, copy, run locally, and register with `very-happy plugin add ./vh-plugin.json`. Every plugin verifies `X-VH-Signature` on callbacks and forwarded panel writes using the shared reference verifier ([`hello-board/verify.mjs`](hello-board/verify.mjs)).

> [!TIP]
> **Build your own plugin with any coding agent in 2 minutes.** Point Claude Code, Codex, Antigravity, Gemini CLI, or pi at [`skills/very-happy-plugins/SKILL.md`](../../skills/very-happy-plugins/SKILL.md) and describe the local dashboard, monitor, or approval gate you want.

Open **Settings → Plugins → Official plugins**, choose a connected computer with CLI 0.2.261 or later, review permissions and click **Install and enable**. The daemon verifies and starts its bundled copy, stops it on disable or removal, and starts it again after reconnecting if still approved. GitHub PR Watch needs a repository and a signed-in GitHub CLI on that computer. For custom configuration, expand **Manual installation**.

## Official plugins

| Plugin | Port | Permissions | What it adds | Quick preview |
| --- | --- | --- | --- | --- |
| [**Hello Board**](hello-board/) | `4310` | `sidebar`, `panel`, `decisions`, `session.widget` | Minimal reference counter demonstrating all four extension points and HMAC verification. | `cd hello-board && node server.mjs` |
| [**GitHub PR Watch**](github-pr-watch/) | `4311` | `sidebar`, `panel`, `decisions`, `session.widget` | Tracks open PRs & CI checks via `gh`, attaches a status chip to a session header, and pushes failing-check decision cards. | `cd github-pr-watch && PR_WATCH_DEMO=1 node server.mjs` |
| [**GPU & Job Monitor**](gpu-job-monitor/) | `4312` | `sidebar`, `panel`, `decisions` | Live `nvidia-smi` (or host CPU/RAM) telemetry panel with SVG utilization sparklines and VRAM/heat/PID-exit alerts. | `cd gpu-job-monitor && GPU_MONITOR_DEMO=1 node server.mjs` |
| [**Deploy Approval Gate**](deploy-approval-gate/) | `4313` | `sidebar`, `panel`, `decisions` | Human-in-the-loop release approval gate: CI/deploy scripts submit requests and block until you tap Approve/Reject on mobile or web. | `cd deploy-approval-gate && node server.mjs` |

## Register any plugin

```bash
# 1. Start the plugin on your machine (loopback only)
node server.mjs

# 2. Register its manifest in another terminal
very-happy plugin add ./vh-plugin.json

# 3. Approve its permissions in Very Happy (Needs you card or Settings → Plugins)
# 4. Verify callback and daemon health
very-happy plugin doctor <id>
```

## Run all plugin tests

```bash
node --test \
  examples/plugins/hello-board/verify.test.mjs \
  examples/plugins/github-pr-watch/server.test.mjs \
  examples/plugins/gpu-job-monitor/server.test.mjs \
  examples/plugins/deploy-approval-gate/server.test.mjs \
  examples/plugins/examples.test.mjs
```

## Designing a panel

Use the [plugin UI design guide](../../docs/plugin-ui.md) to plan the main task, match the host theme and test embedded, mobile and desktop layouts.

## Contributing a community plugin

One-click installation is limited to reviewed code distributed with the CLI. Each plugin runs with the rights of the local OS user ([security boundary](../../docs/plugins.md#security-boundary-read-this)). To propose a new example or community listing:

1. Include a valid `vh-plugin.json` manifest (unique `id` and loopback port `1024..65535`).
2. Verify `X-VH-Signature` on `/vh/callback` and every non-GET panel API route (`verify.mjs`).
3. Include automated `node --test` coverage and clear security notes in `README.md`.
4. Open a PR against `Mereithhh/very-happy`.
