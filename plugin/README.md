# Definitive Claude Monitor

Shows what a Claude session is doing while it does it, and replays the session afterwards. An activity band sits above the prompt; a pane holds the tabs Live, Agents, Procs, Cmds, Files, Top, Usage and Railmap. Each part has its own on/off option.

## Pane

### Live

Current call, timeline, plan progress and recent calls.

![Live](assets/live.png)

### Agents

One card per agent: model, status, current action, tokens, calls, time.

![Agents](assets/agents.png)

### Procs

Background and foreground work with status and age.

![Procs](assets/procs.png)

### Cmds

Every shell command of the session, with its agent. Filter for failed ones, copy any.

![Cmds](assets/cmds.png)

### Top

Tokens and calls per minute, context, CPU, memory, and agents sorted by tokens or calls.

![Top](assets/top.png)

### Usage

Totals by activity, model, tool and agent, and the slowest calls.

![Usage](assets/usage.png)

### Railmap

The plan as a metro map: a line per group, a station per phase, trains on the running phases.

![Railmap](assets/railmap.png)

## Replay viewer

### Overview

Playback controls, per-agent timeline, monitor panel and engine events.

![Overview](assets/replay.webp)

### Conversation

Messages, tool calls and tool results up to the playhead.

![Conversation](assets/replay-conversation.png)

### Graph

Which agent touched which file.

![Graph](assets/replay-graph.png)

### Waterfall

One turn: each model request and its tool calls on a time axis.

![Waterfall](assets/replay-waterfall.png)

### Tokens

Context sent and output tokens per request.

![Tokens](assets/replay-tokens.png)

### Time

Where the time went, per agent and per tool.

![Time](assets/replay-time.png)

### 3D

The whole session: agents as lanes, tool calls as boxes.

![3D](assets/replay-3d.png)

### HTTP

Every HTTP call with status, size and duration. Export as CSV or JSON.

![HTTP](assets/replay-http.png)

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

The tab shows the run graph in one of two drawings. **Layered** (first shown) has a card per group and a row per dependency wave, at the pane's own width. Each card shows its model and effort, state, needs, phases, and start, end and duration. The running card is cobalt blue; the finished cards it waited for are toned two steps back. Point at a card to trace what it needs and unlocks; click it to enlarge it until the pointer leaves. **Metro** has a line per group and a station per phase.

It draws the `yaml` block of a plan whose first line is `# run-graph v1`, and reads progress from `<plan name>.status.json` beside it. With `railGenerate` on (default), a plan you name that has no block gets one appended, made from its group headers. Nothing else in the file changes.

## What it reads, runs and writes

The plugin sends nothing over the network. Everything stays on the machine.

- **Watches:** session events, including prompts, model replies, tool calls and HTTP calls, to draw the views.
- **Reads:** files the session touches (for diffs), the plan and its status file.
- **Runs:** `git` (status and diff of the session folder); `powershell` on Windows or `ps`/`sh` elsewhere (CPU and memory for the Top tab, appending to the log); `explorer.exe`, `open` or `xdg-open` for `/replay`.
- **Writes:** the session log and its `.journal.jsonl` when recording is on; the run-graph block described above; its own settings when you run `/monitor <feature> on|off`.

**A session log is sensitive.** It holds prompts, replies, tool input and output, and whole HTTP request bodies. Values of headers, URL parameters, settings and environment variables with credential-like names are replaced with `[redacted]`. Secrets written inside prompts, files or command output are not detected. Read a log before you share it.

## License

MIT, see [LICENSE](LICENSE).
