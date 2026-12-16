# Definitive Claude Monitor Lite

Shows what a Claude session is doing while it does it. An activity band sits above the prompt; a pane holds the tabs Live, Agents, Procs, Cmds, Files, Top, Usage and Railmap. Each part has its own on/off option.

Lite only watches. It logs nothing, runs no programs and sends nothing anywhere. The full version, with session recording, an offline replay viewer and live CPU and memory, is at https://github.com/magamura26/ClaudeMonitor.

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

Tokens and calls per minute, context and rate limits, and agents sorted by tokens or calls. CPU and memory are in the full version only.

### Usage

Totals by activity, model, tool and agent, and the slowest calls.

![Usage](assets/usage.png)

### Railmap

The plan being executed as a metro map: a line per group, a station per phase, trains on the running phases.

![Railmap](assets/railmap.png)

## Commands

| Command | Opens |
|---|---|
| `/monitor` | Live tab. `/monitor status` lists the switches, `/monitor <feature> on\|off` changes one |
| `/crew`, `/flow` | Agents |
| `/procs` | Background shells, monitors, agents, crons |
| `/cmds` | Every shell command this session |
| `/files` | Files read, changed and searched |
| `/cctop` | Tokens, calls, context, rate limits |
| `/monitorusage` | Usage by activity, model, tool and agent |
| `/railmap [plan.md \| auto]` | Run graph of the implementation plan being executed |

## Railmap

The tab draws the `yaml` block of a plan whose first line is `# run-graph v1`, and reads progress from `<plan name>.status.json` beside it. With `railGenerate` on (default), a plan you named (with a `do` command, `/railmap` or the `railPlan` option) that has no block gets one appended, made from its group headers. Nothing else in the file changes, and a plan the model only points at is never written.

## What each hook does

Every hook watches and passes the event on unchanged. None answers a permission check, changes a request or a reply, or adds or changes a tool call.

| Hook | What it reads | What it changes |
|---|---|---|
| `tool.call` | Tool name, input and result, for the Live, Agents, Cmds and Files tabs and the watchdog | Nothing |
| `turn.start`, `turn.complete` | Start and end of each turn; the finished turn's token usage | Nothing |
| `session.measure` | Context use and rate limits | Nothing |
| `classic.Stop` | The engine's list of background tasks and scheduled crons, for the Procs tab | Nothing |
| `prompt.submit` | A typed `do` command, to find the plan the Railmap shows | Nothing |
| `session.start` | Registers the commands above and starts a one-second clock for redraws | Nothing |
| `command.run` | Its own commands only | Nothing |
| `ui.render` | Draws the pane and the band | Nothing |

## What it reads, writes and sets

- **Reads:** files the session reads and edits (for the Files tab diff), the plan and its status file (Railmap). Nothing read is sent anywhere.
- **Writes:** only the run-graph block at the end of a plan you named, as described above.
- **Sets:** its own on/off options, when you run `/monitor <feature> on|off`.
- **Notifications:** `ui.notify` (an engine call) when long work finishes, and for watchdog alerts if `watchdogNotify` is on.
- **Runs:** no programs. **Network:** none.

## License

MIT, see [LICENSE](LICENSE).
