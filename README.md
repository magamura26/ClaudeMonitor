# ClaudeMonitor, lite branch

This branch holds **Definitive Claude Monitor Lite** (`definitive-monitor-lite`), the watch-only build for the Claude plugin directory. It has no session recorder, no replay viewer, and runs no programs. The full version is on `main`.

| Folder | What |
|---|---|
| `plugin/` | The lite plugin. See `plugin/README.md`. |
| `replay/` | Replay viewer tools and samples, kept from `main`; the lite plugin does not ship the viewer. |

## Install from this branch

```
claude plugin marketplace add magamura26/ClaudeMonitor#lite
claude plugin install definitive-monitor-lite@definitive
```
