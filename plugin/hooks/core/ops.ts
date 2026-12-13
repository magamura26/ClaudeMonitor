import type { MonitorPlan, MonitorPlanItem, OpKind } from '../../types'

type Input = Record<string, unknown>

const str = (v: unknown) => (typeof v === 'string' ? v : '')
const base = (p: string) => p.replace(/\\/g, '/').split('/').filter(Boolean).pop() ?? p

const PLAN_TOOLS = new Set(['TodoWrite', 'TaskCreate', 'TaskUpdate', 'mcp__ccd_turn__update_plan'])

// What kind of work a tool call is, and the few words that say what it does.
export function classify(tool: string, input: Input): { kind: OpKind; label: string } {
  if (PLAN_TOOLS.has(tool)) return { kind: 'plan', label: 'update plan' }
  switch (tool) {
    case 'Read':
      return { kind: 'read', label: base(str(input.file_path)) }
    case 'Edit':
    case 'Write':
      return { kind: 'edit', label: base(str(input.file_path)) }
    case 'NotebookEdit':
      return { kind: 'edit', label: base(str(input.notebook_path)) }
    case 'Bash':
    case 'PowerShell':
      return { kind: 'bash', label: str(input.command) || str(input.description) || tool }
    case 'Monitor':
      return { kind: 'bash', label: str(input.description) || str(input.command) || 'monitor' }
    case 'Glob':
      return { kind: 'search', label: str(input.pattern) }
    case 'Grep':
      return { kind: 'search', label: `/${str(input.pattern)}/` }
    case 'ToolSearch':
      return { kind: 'search', label: str(input.query) }
    case 'WebFetch':
      return { kind: 'web', label: str(input.url) }
    case 'WebSearch':
      return { kind: 'web', label: str(input.query) }
    case 'Agent':
    case 'Task':
      return { kind: 'agent', label: str(input.description) || str(input.subagent_type) || 'subagent' }
    case 'SendMessage':
      return { kind: 'agent', label: `message ${str(input.to)}` }
    case 'Skill':
      return { kind: 'other', label: `skill ${str(input.skill)}` }
  }
  const mcp = /^mcp__(.+?)__(.+)$/.exec(tool)
  if (mcp) {
    const server = mcp[1]!.replace(/^[0-9a-f-]{20,}$/, 'docs').replace(/^plugin_/, '')
    return { kind: 'mcp', label: `${server} · ${mcp[2]!.replace(/_/g, ' ')}` }
  }
  return { kind: 'other', label: tool }
}

export const isCommand = (tool: string) => tool === 'Bash' || tool === 'PowerShell' || tool === 'Monitor'

type Status = MonitorPlanItem['status']
const STATUS = (v: unknown): Status => (v === 'completed' ? 'completed' : v === 'in_progress' ? 'in_progress' : 'pending')

// Applies one plan-tool call to the plan, as each tool defines it; undefined when it is no plan call.
export function planAfter(tool: string, input: Input, plan: MonitorPlan): MonitorPlan | undefined {
  const items = plan.items
  if (tool === 'TodoWrite' && Array.isArray(input.todos)) {
    return { items: (input.todos as Input[]).map(t => ({ content: str(t.activeForm) || str(t.content), status: STATUS(t.status) })) }
  }
  if (tool === 'TaskCreate') {
    return { items: [...items, { id: String(items.length + 1), content: str(input.subject), status: 'pending' }] }
  }
  if (tool === 'TaskUpdate') {
    const id = str(input.taskId)
    if (input.status === 'deleted') return { items: items.filter(i => i.id !== id) }
    return {
      items: items.map(i =>
        i.id !== id ? i : { ...i, content: str(input.subject) || i.content, status: input.status === undefined ? i.status : STATUS(input.status) },
      ),
    }
  }
  if (tool === 'mcp__ccd_turn__update_plan') {
    if (Array.isArray(input.items)) return { items: (input.items as Input[]).map(t => ({ content: str(t.content), status: STATUS(t.status) })) }
    const next = items.map(i => ({ ...i }))
    const current = next.findIndex(i => i.status === 'in_progress')
    if (input.advance === true) {
      if (current >= 0) next[current]!.status = 'completed'
      const pending = next.findIndex((i, k) => k > current && i.status === 'pending')
      if (pending >= 0) next[pending]!.status = 'in_progress'
      return { items: next }
    }
    for (const n of Array.isArray(input.done) ? (input.done as unknown[]) : []) {
      const one = typeof n === 'number' ? next[n - 1] : undefined
      if (one) one.status = 'completed'
    }
    if (typeof input.start === 'number') {
      for (const i of next) if (i.status === 'in_progress') i.status = 'pending'
      const one = next[input.start - 1]
      if (one) one.status = 'in_progress'
    }
    return { items: next }
  }
  return undefined
}

export function planCounts(plan: MonitorPlan) {
  const done = plan.items.filter(i => i.status === 'completed').length
  const current = plan.items.find(i => i.status === 'in_progress')
  return { done, total: plan.items.length, current }
}
