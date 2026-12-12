# GPU & Job Monitor: official Very Happy plugin

Open **Settings → Plugins** and choose **Machine Monitor** on a connected
computer running CLI 0.2.262 or later. For an existing official installation
choose **Update plugin** in its details. The plugin runs locally with Node 20+.

- Compare CPU, available memory, disk capacity, network rates, disk throughput
  and supported GPU usage over 1, 5 or 10 minutes. Rates need two samples.
  No history is stored on disk. A dash indicates an unavailable measurement.
- Click a metric for details such as per-core activity, swap, storage volumes,
  per-interface traffic, Apple GPU utilization or NVIDIA sensors. Memory on
  macOS estimates available pages from free, inactive and speculative counts.
- Search processes by executable name or PID. A single core is 100% in the
  process table. Linux process percentages are averages since process start.
  The panel receives executable basenames, PIDs, CPU and resident memory,
  without command arguments. Grant **Decisions** to watch one PID for exit.
  Changing the watch replaces the previous selection. Restarting the plugin
  restores the configured default. A PID alone cannot distinguish reuse.

| Extension point | What it does |
| --- | --- |
| **Sidebar badge** | Displays peak GPU utilization % (or active alert count with `tone: "attention"`). |
| **Full-page panel** | Per-GPU utilization, VRAM, temperature, power draw, SVG utilization sparklines, and active compute processes. |
| **Decision cards** | Pushes a **Needs you** card (`Acknowledge` / `Snooze 30m`) when VRAM or temperature exceeds your threshold, or when a watched PID exits. |

## Manual installation and demo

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
| `GPU_MONITOR_INTERVAL_MS` | `5000` (Windows `10000`) | Sampling interval in ms (minimum `5000`). |
| `GPU_MONITOR_DEMO` | unset | `1` = emit simulated 2× H100 telemetry for previewing without NVIDIA hardware. |
| `GPU_MONITOR_INSECURE_LOCAL` | unset | `1` = allow unsigned local reads/writes when testing directly on `http://127.0.0.1:4312`. |

## Test

```bash
node --test server.test.mjs telemetry.test.mjs
```
