export type Tokens = { in: number; out: number; cacheR: number; cacheW: number }

// What a loop is doing right now, read off the model's stream and its tool calls.
export type Phase = 'waiting' | 'thinking' | 'writing' | 'tool' | 'idle'

// One stretch of a phase on an agent's timeline; t1 absent while it lasts.
export type MonitorSpan = { phase: Phase; t0: number; t1?: number }

export type MonitorAgent = {
  parentId?: string
  type: string
  description: string
  model?: string
  status: 'running' | 'idle'
  phase?: Phase
  phaseAt?: number
  currentTool?: string
  step?: number
  tokens: Tokens
  toolCalls: number
  startedAt: number
  lastActivityAt: number
  spans?: MonitorSpan[]
}

export type OpKind = 'read' | 'edit' | 'bash' | 'search' | 'web' | 'agent' | 'mcp' | 'plan' | 'other'

// One tool call, from its start to its answer.
export type MonitorOp = {
  id: string
  agentId: string
  tool: string
  kind: OpKind
  label: string
  startedAt: number
  endedAt?: number
  status: 'running' | 'ok' | 'error' | 'denied'
  bgId?: string
}

export type MonitorFile = {
  path: string
  op: 'read' | 'write' | 'search'
  state: 'active' | 'done'
  agentId?: string
  count: number
  lastAt: number
}

export type MonitorUsage = {
  contextPct?: number
  rateLimits: { kind: string; percentUsed: number }[]
}

export type MonitorPlanItem = { id?: string; content: string; status: 'pending' | 'in_progress' | 'completed' }

// The plan the model keeps: the app's task list, TodoWrite, or TaskCreate/TaskUpdate.
export type MonitorPlan = { items: MonitorPlanItem[] }

// The main loop's current (or last) turn.
export type MonitorTurn = { isRunning: boolean; startedAt: number; endedAt?: number; spawned: number; finished: number; steps?: number }

export type MonitorBaseline = { text?: string; isNew: boolean; isTooLarge: boolean }

// Background work: shells, monitors, background agents, workflows, crons.
export type MonitorTask = { id: string; type: string; status: string; description: string; command?: string; startedAt?: number; endedAt?: number }

export type MonitorSample = { t: number; cpuPct?: number; memMb?: number; hostPct?: number; tokens: number; tools: number }

export type MonitorTab = 'live' | 'agents' | 'procs' | 'cmds' | 'files' | 'top' | 'usage' | 'rail'

// The run graph of an implementation plan: the `# run-graph v1` block at its end.
export type RailPhase = { id: string; title: string }
export type RailGroup = { id: string; title: string; model: string; effort: string; needs: string[]; phases: RailPhase[] }
export type RailGraph = { plan: string; groups: RailGroup[] }

// What the plan's executor writes beside it, in <plan name>.status.json.
export type RailState = 'pending' | 'running' | 'done' | 'failed' | 'skipped'
export type RailStatusPhase = { group?: string; state: RailState; started?: string; ended?: string; commit?: string }
export type RailStatus = { plan?: string; updated?: string; phases: Record<string, RailStatusPhase> }

// The Railmap tab's plan: where it is, how it was found, its graph and the executor's status.
export type MonitorRail = {
  path?: string
  // command: named with /railmap; do: the plan of a do command the user typed; skill: the plan of a do skill
  // the model called; status: its status file was touched; read: a plan the session read; option: the railPlan option.
  source?: 'command' | 'do' | 'skill' | 'status' | 'read' | 'option'
  graph?: RailGraph
  // Why there is no graph.
  error?: string
  // The plan had no block and its graph was derived from its prose: `added` to the plan as a block,
  // or only `shown` (a plan the session merely read is not written to).
  derived?: 'added' | 'shown'
  // Absent while the executor has written no status file.
  status?: RailStatus
  // Something off about the status file, said in the tab.
  statusNote?: string
}

// Cumulative usage for the Usage tab: per tool, per model, per kind of turn.
export type MonitorStats = {
  byTool: Record<string, { kind: OpKind; calls: number; ms: number; errors: number; maxMs: number }>
  byModel: Record<string, { in: number; out: number; cacheR: number; cacheW: number; steps: number }>
  byActivity: Record<string, { turns: number; tokens: number; ms: number }>
  turns: number
}

// How the activity drawing is laid out: one wide row, a compact three-row card, or chosen by width.
export type BandLayout = 'auto' | 'wide' | 'compact'

declare module 'claude-code' {
  interface PluginState {
    'definitive-monitor': {
      agents: Record<string, MonitorAgent>
      // Finished agents the person cleared from the Agents tab: kept off it until they run again.
      hiddenAgents: string[]
      ops: MonitorOp[]
      files: Record<string, MonitorFile>
      usage: MonitorUsage
      plan: MonitorPlan
      treeFilter: 'all' | 'modified'
      baselines: Record<string, MonitorBaseline>
      diffPath: string | null
      turn: MonitorTurn
      tasks: MonitorTask[]
      monitorTab: MonitorTab
      cmdFilter: 'all' | 'failed'
      bandHidden: boolean
      paneLayout: BandLayout | null
      wrapRows: boolean
      stats: MonitorStats
      alerts: Record<string, string>
      samples: MonitorSample[]
      cctopSort: 'tokens' | 'calls'
      rail: MonitorRail
      railStyle: 'layered' | 'metro'
    }
  }
}
