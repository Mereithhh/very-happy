# GPU & Job Monitor: official Very Happy plugin

A zero-dependency Node 20+ plugin (`vh-plugin/v1`) that turns `nvidia-smi` (or host CPU/RAM telemetry when no GPU is present) into a live mobile-friendly dashboard and **Needs you** alert feed inside Very Happy—with no public port exposure or Grafana setup.

| Extension point | What it does |
| --- | --- |
| **Sidebar badge** | Displays peak GPU utilization % (or active alert count with `tone: "attention"`). |
| **Full-page panel** | Per-GPU utilization, VRAM, temperature, power draw, SVG utilization sparklines, and active compute processes. |
| **Decision cards** | Pushes a **Needs you** card (`Acknowledge` / `Snooze 30m`) when VRAM or temperature exceeds your threshold, or when a watched PID exits. |

## Quick start

1. Start the plugin (`GPU_MONITOR_DEMO=1` simulates a 2× H100 training node on any machine):
   ```bash
   GPU_MONITOR_DEMO=1 node server.mjs
   ```
2. Register it on the same computer:
   ```bash
   very-happy plugin add ./vh-plugin.json
   ```
3. Approve it in **Needs you** or **Settings → Plugins**, then open **GPU Monitor** in the sidebar.

## Options

| Variable | Default | Meaning |
| --- | --- | --- |
| `GPU_MONITOR_PORT` | `4312` | Must match `upstream` and `callback.url` in `vh-plugin.json`. |
| `GPU_VRAM_ALERT_PCT` | `92` | Push a VRAM warning decision card at or above this percentage. |
| `GPU_TEMP_ALERT_C` | `85` | Push a temperature warning decision card at or above this °C. |
| `GPU_WATCH_PID` | unset | Optional local PID to watch; pushes a **Needs you** alert when it exits. |
| `GPU_MONITOR_INTERVAL_MS` | `15000` | Sampling interval in ms (minimum `5000`). |
| `GPU_MONITOR_DEMO` | unset | `1` = emit simulated 2× H100 telemetry for previewing without NVIDIA hardware. |
| `GPU_MONITOR_INSECURE_LOCAL` | unset | `1` = allow unsigned local reads/writes when testing directly on `http://127.0.0.1:4312`. |

## Test

```bash
node --test server.test.mjs
```
