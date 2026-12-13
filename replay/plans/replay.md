# Plan: claude-replay

Reference (read-only, do not edit): `ref/recorder.ts` (header comment = NDJSON log format, LOG_VERSION 2; FrameDiff = keyframe + delta rules), `ref/types.d.ts` (MonitorAgent, MonitorOp, MonitorPlan, MonitorTurn, MonitorTask, MonitorUsage), `ref/live.ts` (buildLive: lanes, hud title/detail), `ref/style.ts` (colors, fmtAge, fmtTokens, modelColor). Main agent id is `main`. Never write author names or credits into files. Commit messages carry no Co-Authored-By or other attribution lines.

### Task 1: [sample-log]
- **Target Component:** `samples/`
- **Execution Mode:** `SEQUENTIAL`
- **Dependencies:** None
- **Assigned Tool & Model:** `claude` (`claude-sonnet-5-5`)
- **Effort Level:** `medium`
- **Max Retries:** 2
- **Verification:** `node tools/check-log.mjs samples/session_sample.log`

```text
Write samples/session_sample.log: a small realistic Claude-Monitor session log (about 60-120 NDJSON lines, ~3 minutes of epoch-ms time) exactly following the format in ref/recorder.ts: head; in/out/err engine events (e.g. classic.UserPromptSubmit, tool.call with agentId, one err); step/block(thinking, text, tool with full input)/stop lines for agent main and one subagent (model claude-sonnet-5-5) while main uses claude-opus-5-5; msg lines (user prompt, tool results, subagent task); frame lines: a keyframe (key:true with full set/agents/ops/say) at start, deltas each changed second, a second keyframe after 60s, one agent removed via null, plan items progressing pending->in_progress->completed. seq strictly increasing, t non-decreasing. Also write tools/check-log.mjs (Node, no deps): stream the file line by line, assert every line parses, has k/seq/t, seq increasing, known kinds (head,in,out,err,step,block,stop,msg,frame,compact), every out/err `of` points to an earlier in seq, first frame is a keyframe; print counts per kind; exit 1 on failure.
```

### Task 2: [viewer]
- **Target Component:** `replay.html`
- **Execution Mode:** `SEQUENTIAL`
- **Dependencies:** `sample-log`
- **Assigned Tool & Model:** `claude` (`claude-opus-5-5`)
- **Effort Level:** `high`
- **Max Retries:** 2
- **Verification:** `node tools/test-core.mjs samples/session_sample.log`

```text
Build replay.html: one self-contained HTML file (no external scripts, fonts or CSS; opens from file://) that replays a Claude-Monitor session_<name>.log. Load by drag-and-drop or file picker; stream-parse with File.stream() + TextDecoder line by line (works for 100MB+ files, show progress, skip bad lines with a count). Keep the parsing/state logic in a <script id="core"> block that defines plain functions with no DOM use (parseLine, buildIndex, stateAt(index, t) folding frames: latest keyframe at or before t then deltas; agents null = removed; ops merged by id; set fields replace). UI (dark theme like the monitor, bg #0f1115-ish, monospace data, colors from ref/style.ts): top transport bar with timeline scrubber over whole session (tick marks for events, turn boundaries), play/pause, speed 1x/4x/16x/60x, step previous/next event, clock showing elapsed and wall time. Panels: (1) Claude-Monitor view at scrub time: hud title + detail (see buildLive in ref/live.ts), status, per-agent lanes colored by model family opus #d97757 / sonnet #60a5fa / haiku #34d399 / fable #c084fc (else #94a3b8), each lane showing phase, current tool, tokens, calls, and op chips colored by KIND_COLOR; plan steps with status marks; background tasks; usage (context %, rate limits). (2) Conversation panel: msg, step, block (thinking collapsed, text, tool call with JSON input), stop (reason + usage) up to scrub time, grouped by agent/turn, auto-scroll to latest. (3) Event list of in/out/err lines up to scrub time with filter by event name (dropdown of seen names + text search) and agent; click a row to expand pretty JSON; clicking a row seeks there. Keyboard: space play/pause, left/right step. Also write tools/test-core.mjs (Node, no deps): extract the <script id="core"> text from replay.html, evaluate it with node:vm, feed the sample log, and assert stateAt at several times returns the expected agents/plan/turn derived independently from the raw lines; exit 1 on failure.
```

### Task 3: [readme]
- **Target Component:** `README.md`
- **Execution Mode:** `SEQUENTIAL`
- **Dependencies:** `viewer`
- **Assigned Tool & Model:** `claude` (`claude-sonnet-5-5`)
- **Effort Level:** `low`
- **Verification:** `node -e "require('fs').readFileSync('README.md','utf8').includes('replay.html')||process.exit(1)"`

```text
Write README.md: what claude-replay is (standalone viewer for Claude-Monitor session logs), how to record (enable the plugin's record option; logs in %USERPROFILE%\.claude\claude-monitor\session_<name>.log), how to open (double-click replay.html, drop the log), controls and keys, the two check scripts, and that ref/ holds read-only copies of the recorder format. Short, direct, no credits or author names.
```
