# ClaudeMonitor

Claude-Monitor for the Claude app, and a standalone replay viewer for its session logs.

| Folder | What |
|---|---|
| `plugin/` | The Claude-Monitor mod (plugin name `definitive-monitor`): activity band above the prompt and the Claude-Monitor pane (Live, Agents, Procs, Cmds, Files, Top, Usage, Railmap). Optional session recorder (`record` option) writes `session_<name>.log`. |
| `plugin/replay/` | `replay.html`: single-file viewer for session logs, shipped with the plugin; `/replay` opens it. |
| `replay/` | Viewer development only: docs, samples, tools. See `replay/README.md`. |

## Install from the marketplace

In the Claude desktop app, open Plugins, select **Add marketplace** and enter `https://github.com/magamura26/ClaudeMonitor`. Then install `definitive-monitor`.

In the CLI:

```
claude plugin marketplace add magamura26/ClaudeMonitor
claude plugin install definitive-monitor@definitive
```

## Install from a local folder

Point the Claude app at the `plugin` folder, for example in `~/.claude/settings.json`:

```json
{ "env": { "CLAUDE_CODE_PLUGIN_DIRS": "<path to this repo>/plugin" } }
```

Options are set under `definitive-monitor@inline.options` in the same file, or in the app's plugin settings.

## Record and replay

1. Turn on recording: set the `record` option, or run `/monitor record on` in a session.
2. Logs go to `%USERPROFILE%\.claude\claude-monitor\session_<name>.log` (`~/.claude/claude-monitor/` elsewhere). The `recordDir` and `recordName` options change the folder and name.
3. Open `plugin/replay/replay.html` and drop the log on it.

## Railmap

The Railmap tab draws the run graph of the implementation plan being executed as a metro map: a line per group, a station per phase, the lines a group waits for running into it (several meet in a junction), a train on the running phase.

- The graph is the fenced `yaml` block at the end of the plan whose first line is `# run-graph v1` (`plan`, `groups[]` with `id`, `title`, `model`, `effort`, `needs[]`, `phases[]` of `{id, title}`). Groups whose `needs` are all done can run now. A phase title with a comma belongs in double quotes; one written plain is still read whole, up to the next `key:` of its line.
- Progress is read from `<plan name>.status.json` beside the plan, every two seconds: `{"plan", "updated", "phases": {"<id>": {"group", "state", "started", "ended", "commit"}}}`, `state` one of `pending`, `running`, `done`, `failed`, `skipped`. Without the file every phase is pending; state is never guessed from commits. One case is read from the graph: a phase the file leaves `pending` while a later phase of its group, or a group that waits for its group, has started was passed. It counts as done and is marked "not recorded". The last phase of a plan has nothing after it, so the executor must write its end.
- The plan is the one a `do` command names (typed, or the do skill called by the model), the one whose status file the session writes, or a plan the session reads. A network path (`\\host\share\…`) outside the session's folder is followed only when named with `/railmap` or `railPlan`. `/railmap <plan.md>` names one for the session, `/railmap auto` goes back to finding it, and the `railPlan` option names a fallback file.
- A plan without the block (`railGenerate`, on by default): the graph is derived from the `Group X` headings and their `Target subagent`, `Dependencies` and `Phases` lines, and the block is added at the end of the plan. Nothing else in the file changes. Only a plan you named is written: with a typed `do` command, `/railmap` or `railPlan`. A plan found from the model's tool calls (a read, a status file, a do skill call) is drawn but not written. When the prose is unclear nothing is written and the tab says why.
- `railmap` switches the tab off. With `record` on, the session log keeps the graph and status in its frames (`set.rail`), and `plugin/replay/replay.html` shows them in its Railmap tab.
