# Definitive Claude Monitor

Shows what a Claude session is doing while it does it, and replays the session afterwards. An activity band sits above the prompt; a pane holds the tabs Live, Agents, Procs, Cmds, Files, Top, Usage and Railmap. Each part has its own on/off option.

## Commands

| Command | Opens |
|---|---|
| `/monitor` | Live tab. `/monitor status` lists the switches, `/monitor <feature> on\|off` changes one |
| `/crew`, `/flow` | Agents |
| `/procs` | Background shells, monitors, agents, crons |
| `/cmds` | Every shell command this session |
| `/files` | Files read, changed and searched |
| `/cctop` | Tokens, calls, CPU, memory |
| `/monitorusage` | Usage by activity, model, tool and agent |
| `/railmap [plan.md \| auto]` | Run graph of the implementation plan being executed |
| `/replay` | Replay viewer in the default browser |

## Record and replay

1. Run `/monitor record on`, or set the `record` option. It is off by default.
2. Logs go to `~/.claude/claude-monitor/session_<name>.log` (`%USERPROFILE%\.claude\claude-monitor\` on Windows). The `recordDir` and `recordName` options change the folder and name.
3. Run `/replay` and drop the log on the page. The viewer is one offline HTML file, `replay/replay.html`.

## Railmap

The tab draws the `yaml` block of a plan whose first line is `# run-graph v1`, and reads progress from `<plan name>.status.json` beside it. With `railGenerate` on (default), a plan you name that has no block gets one appended, made from its group headers. Nothing else in the file changes.

## What it reads, runs and writes

The plugin sends nothing over the network. Everything stays on the machine.

- **Watches:** session events, including prompts, model replies, tool calls and HTTP calls, to draw the views.
- **Reads:** files the session touches (for diffs), the plan and its status file.
- **Runs:** `git` (status and diff of the session folder); `powershell` on Windows or `ps`/`sh` elsewhere (CPU and memory for the Top tab, appending to the log); `explorer.exe`, `open` or `xdg-open` for `/replay`.
- **Writes:** the session log and its `.journal.jsonl` when recording is on; the run-graph block described above; its own settings when you run `/monitor <feature> on|off`.

**A session log is sensitive.** It holds prompts, replies, tool input and output, and whole HTTP request bodies. Values of headers, URL parameters, settings and environment variables with credential-like names are replaced with `[redacted]`. Secrets written inside prompts, files or command output are not detected. Read a log before you share it.

## License

MIT, see [LICENSE](LICENSE).
