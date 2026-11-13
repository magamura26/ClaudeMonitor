# ClaudeMonitor

Claude-Monitor for the Claude app, and a standalone replay viewer for its session logs.

| Folder | What |
|---|---|
| `plugin/` | The Claude-Monitor mod (plugin name `agentdeck`): activity band above the prompt and the Claude-Monitor pane (Live, Agents, Procs, Cmds, Files, Top). Optional session recorder (`record` option) writes `session_<name>.log`. |
| `replay/` | `replay.html`: a single-file viewer that replays a session log. Open it in a browser and drop the log on it. See `replay/README.md`. |

## Install the mod

Point the Claude app at the `plugin` folder, for example in `~/.claude/settings.json`:

```json
{ "env": { "CLAUDE_CODE_PLUGIN_DIRS": "<path to this repo>/plugin" } }
```

Options are set under `agentdeck@inline.options` in the same file, or in the app's plugin settings.

## Record and replay

1. Turn on recording: set the `record` option, or run `/deck record on` in a session.
2. Logs go to `%USERPROFILE%\.claude\claude-monitor\session_<name>.log` (`~/.claude/claude-monitor/` elsewhere). The `recordDir` and `recordName` options change the folder and name.
3. Open `replay/replay.html` and drop the log on it.
