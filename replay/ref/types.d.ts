export type Tokens = { in: number; out: number; cacheR: number; cacheW: number }

// What a loop is doing right now, read off the model's stream and its tool calls.
export type Phase = 'waiting' | 'thinking' | 'writing' | 'tool' | 'idle'

// One stretch of a phase on an agent's timeline; t1 absent while it lasts.
export type DeckSpan = { phase: Phase; t0: number; t1?: number }

export type DeckAgent = {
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
  spans?: DeckSpan[]
}

export type OpKind = 'read' | 'edit' | 'bash' | 'search' | 'web' | 'agent' | 'mcp' | 'plan' | 'other'

// One tool call, from its start to its answer.
export type DeckOp = {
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

export type DeckFile = {
  path: string
  op: 'read' | 'write' | 'search'
  state: 'active' | 'done'
  agentId?: string
  count: number
  lastAt: number
}

export type DeckUsage = {
  contextPct?: number
  rateLimits: { kind: string; percentUsed: number }[]
}

export type DeckPlanItem = { id?: string; content: string; status: 'pending' | 'in_progress' | 'completed' }

// The plan the model keeps: the app's task list, TodoWrite, or TaskCreate/TaskUpdate.
export type DeckPlan = { items: DeckPlanItem[] }

// The main loop's current (or last) turn.
export type DeckTurn = { isRunning: boolean; startedAt: number; endedAt?: number; spawned: number; finished: number; steps?: number }

export type DeckBaseline = { text?: string; isNew: boolean; isTooLarge: boolean }

// Background work: shells, monitors, background agents, workflows, crons.
export type DeckTask = { id: string; type: string; status: string; description: string; command?: string; startedAt?: number; endedAt?: number }

export type DeckSample = { t: number; cpuPct?: number; memMb?: number; hostPct?: number; tokens: number; tools: number }

export type DeckTab = 'live' | 'agents' | 'procs' | 'cmds' | 'files' | 'top' | 'usage'

// Cumulative usage for the Usage tab: per tool, per model, per kind of turn.
export type DeckStats = {
  byTool: Record<string, { kind: OpKind; calls: number; ms: number; errors: number; maxMs: number }>
  byModel: Record<string, { in: number; out: number; cacheR: number; cacheW: number; steps: number }>
  byActivity: Record<string, { turns: number; tokens: number; ms: number }>
  turns: number
}

// How the activity drawing is laid out: one wide row, a compact three-row card, or chosen by width.
export type BandLayout = 'auto' | 'wide' | 'compact'

declare module 'claude-code' {
  interface PluginState {
    agentdeck: {
      agents: Record<string, DeckAgent>
      // Finished agents the person cleared from the Agents tab: kept off it until they run again.
      hiddenAgents: string[]
      ops: DeckOp[]
      files: Record<string, DeckFile>
      usage: DeckUsage
      plan: DeckPlan
      treeFilter: 'all' | 'modified'
      baselines: Record<string, DeckBaseline>
      diffPath: string | null
      turn: DeckTurn
      tasks: DeckTask[]
      deckTab: DeckTab
      cmdFilter: 'all' | 'failed'
      bandHidden: boolean
      bandLayout: BandLayout | null
      paneLayout: BandLayout | null
      wrapRows: boolean
      stats: DeckStats
      alerts: Record<string, string>
      samples: DeckSample[]
      cctopSort: 'tokens' | 'calls'
    }
  }
}
