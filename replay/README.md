# Claude Replay

A standalone viewer for Claude-Monitor session logs. Replay the monitor state, model conversation, and engine events on one timeline.

Double-click `replay.html` in a modern Edge, Chrome, or Firefox browser, then drop a recording onto the page or choose **Open recording**. Try `samples/session_sample.log` first. The viewer is a single HTML file: it needs no server, installation, or internet connection. Recordings stay on your device.

## Record a session

Enable the Claude-Monitor plugin's `record` option. By default, recordings are written to:

```text
%USERPROFILE%\.claude\claude-monitor\session_<name>.log
```

On other systems the default directory is `~/.claude/claude-monitor/`. The plugin's `recordDir` and `recordName` options override the directory and recording name. This viewer reads version 2 and 3 NDJSON recordings; it does not read Claude Code's own conversation JSONL files.

Version 3 (plugin 0.8.0) adds `http` lines (one per HTTP call: both request ids, status, retry count, and the size and SHA-256 of the exact request body, whose text is whole in the call's `in` line), `git` lines, and a link from each model step's `stop` line to its HTTP calls. Repeated event data is written once and referred to by `same`, the `seq` of the line that has it. The viewer shows all of it: the **HTTP** tab, the Waterfall's time to first piece and request-id, the run's plugin version, engine, model and git state in the header, and markers for toasts and notices on the timeline. A log written with the plugin's **Session log: include Claude-Monitor** option off has no `frame` lines. It still opens: the timeline, graph, waterfall, tokens, loops, time, 3D and HTTP views are built from the other lines, and the monitor panel says the log was recorded without the monitor and lists what each agent was doing at the playhead. `samples/session_sample_nomonitor.log` is the sample session written that way.

## Find what you did

Plugin 0.8.0 writes `<log name>.journal.jsonl` beside each log: one short line per finished turn with the prompt, the answer's start, files changed, commands run, agents started, tokens and where the turn is in the log. Search every session at once:

```sh
node tools/find.mjs login bug --dir "D:\logs"          # all words must match, any case
node tools/find.mjs "npm test" --since 7d --limit 5
node tools/find.mjs --index --dir "D:\logs"            # build journals for older logs, once
```

Without `--dir` it looks in the default log folder. Each hit shows when, the session's title, what was asked, where the words matched, and the log file with the `seq` range to open in the viewer. `--json` prints the matching journal lines.

## Controls

- The **Timeline** shows one lane per agent: model phases (thinking, writing, waiting, tool run) on top, tool calls below, coloured by kind, with failed calls outlined. Wheel zooms around the pointer, drag or shift+wheel pans, double-click or **Fit** (or **0**) shows the whole session, **+**/**-** zoom. Hover a bar for its tool, label, duration and status; click it to jump there and expand its `tool.call` event. **Follow playhead** keeps the playhead in view during playback. Dashed lines mark where a subagent started; peach marks are main-agent turns. Bars after the playhead are dimmed.
- The middle panel has two tabs. **Graph** shows the agents on the left, indented under the agent that started them, and what they worked on on the right: files grouped by folder (relative to the session folder), shell programs, web hosts, MCP servers and other tools. Counts and colours are as of the playhead: files turn amber once edited, a moving dashed edge is a call running at that moment, and things first used later are faint outlines. **All so far / Last 10 min / Last 1 min** keeps edges used in that window bright and dims older ones. Hover a node for details; click a file or program to jump to its last call, click an agent to show only its engine events (click again to clear). Wheel scrolls, Ctrl+wheel or pinch zooms, drag pans, **Fit** or double-click fits the width. Sessions with more than 400 files show folders instead of files.
- **Waterfall** (third tab) shows one turn at a time, labelled with its prompt: total time, requests, tool calls and tokens, and a bar of where the time went (waiting for the model, thinking, writing, tool input, tool calls, and time between). Below, each model request is a row split into those phases, the tool calls it asked for sit under it, and an Agent call holds the subagent's own turns. Rows after the playhead are dimmed and a white line marks it. Click a row to jump there (a tool row also selects its `tool.call` event). **Follow** shows the turn at the playhead; picking a turn from the list or with ‹ › turns it off.
- **Tokens** (fourth tab) charts token use over the timeline's time window, so zooming or panning the timeline zooms them. It has three charts. The first shows the context each model request sent (new input plus cache reads and writes), as a line per agent with subagents dashed; the line breaks at compactions (dashed orange) and across long pauses between turns. The second shows output tokens per request with the running total. The third shows the monitor's own context percentage and rate limits. A summary row gives requests, output, new input, cache reads and writes, peak context and compactions. Hover a request for its numbers; click to jump there. Times after the playhead are dimmed.
- **Loops** are found automatically: an agent making the same tool call with the same input again and again. Red: three or more identical calls in a row. Orange: a cycle of two or three calls repeated three or more times (edit, test, edit, test, edit, test). Yellow: the same call four or more times within 15 minutes, not in a row. Fields that change between otherwise identical calls (description, timeout, call id) are ignored, and plan updates are never loops. The **⟳ N loops** button in the timeline header lists them, worst first. Picking one zooms the timeline to it and selects its first call. On the timeline a coloured band over the lane marks each loop and its calls get a dashed outline; hover the band for details, click it to zoom. In the Waterfall, looped calls carry a ⟳×N badge.
- **Time** (fifth tab) shows where time went over the timeline's time window. Every moment goes to exactly one thing, the most specific when several overlap: the model thinking, writing, writing tool input or being waited for; else a tool running, by kind; else inside a turn with nothing recorded; else idle between turns. The main agent gets one bar with a legend of times and percentages, plus a busy-time-only bar when idle time is large. Each agent gets a bar on the same scale. Tool time is listed by tool (calls, total, average, longest, failed); click a row to jump to its longest call. The ten slowest calls are listed; click one to jump to it.
- **3D** (sixth tab) is an overview of the whole session in space, for getting the shape of a run at a glance rather than for exact reading. Time runs left to right, and with **Compress idle** on, gaps longer than 30 seconds shrink to a short dark strip labelled with their length. Each agent is a lane going back. Every tool call is a box: its height is how long the call took, its colour its kind, and failed or looped calls are outlined. Model phases are coloured strips on the floor, subagent starts are orange arcs from the parent's lane, the main agent's context is a white line above its lane, and a translucent plane marks the playhead, with later calls faded. Drag to rotate, shift-drag or right-drag to pan, wheel to zoom; double-click or **Reset view** goes back to the starting view, and **Rotate** turns it slowly. Hover a box for its call; click it to jump there. It is drawn on a plain canvas with no libraries, and only redrawn when something changes.
- **HTTP** (seventh tab, version 3 logs) lists every HTTP call up to the playhead, oldest first: when it started, method, host and path, status, duration, and under it the model, the size of the request body, the request-id and the agent, turn and request it belongs to. Failed calls (an error, or a status of 400 and up) are red; a retry carries an amber **retry N** badge. The count beside the tab name is the calls so far, and the summary row gives calls, model requests, failures, retries and bytes sent. **All calls / Model requests / Failed or retried** filters the list. Click a row to jump to the call, select its `http.fetch` event (its `in` line has the request body whole) and open its details: full URL, request-id, client request id, request class, body size and SHA-256, each with a **Copy** button. **CSV** and **JSON** save every `http` line in the log, not only those up to the playhead, to set against a proxy's own log: join on `request_id`, on `client_request_id`, or on `body_sha256` with `body_bytes`. The CSV has one row per call in time order; the JSON is the lines as logged.
- The **Waterfall** also shows, for version 3 logs, each request's time to the first piece of the reply (**first 1.2s** in the row, a white mark on its bar) and its request-id (whole in the row's tooltip). When a request was refused or retried, its HTTP attempts are listed under it, the failed one in red; click one to select its `http.fetch` event.
- Triangles under the timeline's time axis mark toasts (blue), notices (amber) and notifications (green) the person was shown. Hover one for its text; click it to jump there and select its event.
- Beside the wall clock, the header shows the run at the playhead: plugin version, engine version and model from its `head` line, and the git branch, commit and number of changed files as last logged before the playhead. Hover it for the details.
- An engine event whose data was logged as `same` shows the data of the line it points at, with a purple **↺ #N** mark naming that line; search covers it like any other data. If that line is not in the file (the file was cut), the mark says so.
- Drag the overview strip's slider to seek; the blue box on it is the timeline's window. Blue ticks mark engine events, peach ticks mark main-agent turn boundaries, and pink ticks mark errors.
- Play or pause with the button or **Space**. Choose **1×**, **4×**, **16×**, or **60×** speed. Playback stops at the end; Play starts it again.
- Use the previous/next buttons or **Left/Right arrow** to step through engine events. Keyboard shortcuts leave form controls alone.
- Expand thinking, tool calls, tool results, and reply usage in the conversation. **Follow** scrolls to the latest entry as playback advances.
- Filter engine events by name or agent, or search their full JSON data. Click an event to seek to its time and expand its JSON; click again to collapse it.
- Conversation and event panels initially show the most recent 160/150 entries up to the playhead. Use **Show earlier** to inspect older entries.

Files are decoded incrementally with loading progress. Malformed or truncated lines are skipped and counted. Seeking uses recorded keyframes and deltas, including agent removal and operation updates. Large recordings avoid rendering every row at once, but parsed records are kept in memory, so memory use grows with file size.

## Check a recording

With Node.js installed, run from this directory:

```sh
node tools/check-log.mjs samples/session_sample.log
node tools/test-core.mjs samples/session_sample.log
```

The first command streams and validates the recording's order, event links, and initial keyframe. The second extracts the viewer's DOM-free core, tests parsing and seeking, and compares sample states against an independent sequential fold. Neither needs packages. The checker rejects malformed lines that the viewer would skip. Each plugin instance numbers its lines from 1: a reload, or a second host process writing the same file, starts a new writer. The checker follows each writer's sequence, and the viewer shows the monitor state of the writer that wrote the most frames in the last minute. Logs from recorder 0.5.0 can have a few lines before `head` and times that step back; the checker reports these as warnings.

For version 3 lines the checker also fails a log when an `http` line's `of` is not an earlier `http.fetch` `in` line, or when a `same` does not point at an earlier line of the same side and event that has the data. Both are looked up in the line's own writer first. A file whose first line is not `seq` 1 was cut while its writer ran (deleted or emptied): the checker says so and counts, rather than fails, references to lines before the cut. Lines before a run's `head` are counted, not failed.

`node tools/make-sample.mjs` regenerates the two included three-minute examples: `session_sample.log` (version 3, with a refused and retried model request, a failed call, git changes, toasts and repeated event data) and `session_sample_nomonitor.log` (the same session without frames). `ref/` contains read-only copies of the recorder format, monitor state types, HUD behavior, and colors used to implement playback.

For optional browser checks, install Playwright in your development environment and run `node tools/test-browser.mjs` with Edge installed. Add `--large` to exercise a generated 105 MiB recording. Set `BROWSER_CHANNEL=chrome` to use Chrome; `PLAYWRIGHT_MODULE_ROOT` may point at an existing directory containing the Playwright package. Screenshots go to `.test-output/`.
