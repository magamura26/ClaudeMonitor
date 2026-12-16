import { atom, read } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { MonitorAgent, MonitorOp, MonitorPlan, MonitorTask, MonitorTurn, Phase } from '../../types'
import { planCounts } from './ops'
import { MAIN } from './state'
import { fmtAge, fmtCount, PHASE_LABEL, shortModel, totalTokens } from './style'
import type { Hud, Lane } from './timeline'

const agents = atom({ plugin: 'definitive-monitor-lite', key: 'agents' } as const, {} as Record<string, MonitorAgent>)
const ops = atom({ plugin: 'definitive-monitor-lite', key: 'ops' } as const, [] as MonitorOp[])
const plan = atom({ plugin: 'definitive-monitor-lite', key: 'plan' } as const, { items: [] } as MonitorPlan)
const turn = atom({ plugin: 'definitive-monitor-lite', key: 'turn' } as const, { isRunning: false, startedAt: 0, spawned: 0, finished: 0 } as MonitorTurn)
const tasks = atom({ plugin: 'definitive-monitor-lite', key: 'tasks' } as const, [] as MonitorTask[])

export type Live = {
  now: number
  turn: MonitorTurn
  agents: Record<string, MonitorAgent>
  ops: MonitorOp[]
  plan: MonitorPlan
  tasks: MonitorTask[]
  lanes: Lane[]
  hud: Hud
  running: MonitorOp[]
  subagentsRunning: number
  procsRunning: number
}

export const agentName = (id: string, a: MonitorAgent | undefined) => (id === MAIN ? 'main' : a?.description ? a.description : `${a?.type ?? 'agent'}:${id.slice(0, 4)}`)

const VERB: Record<MonitorOp['kind'], string> = {
  read: 'Reading',
  edit: 'Editing',
  bash: '$',
  search: 'Searching',
  web: 'Fetching',
  agent: 'Delegating:',
  mcp: '',
  plan: 'Updating plan',
  other: '',
}

// "Reading register.tsx", "$ npm test", "Delegating: map the repo".
export function opTitle(o: MonitorOp): string {
  if (o.kind === 'plan') return VERB.plan
  return [VERB[o.kind], o.label].filter(Boolean).join(' ')
}

export const isProcRunning = (t: MonitorTask) => t.endedAt === undefined && /running|pending|recurring|scheduled/i.test(t.status)

// Everything the band and the Live tab draw, read once (each read subscribes the drawing).
export async function snapshot($: EngineInterface, windowMs = 60_000, maxLanes = 4): Promise<Live> {
  const now = await $.clock.now()
  const state: MonitorState = { turn: await read($, turn), agents: await read($, agents), ops: await read($, ops), plan: await read($, plan), tasks: await read($, tasks) }
  return buildLive(state, now, windowMs, maxLanes)
}

// What the drawings read: the live atoms, or a recorded moment being replayed.
export type MonitorState = { turn: MonitorTurn; agents: Record<string, MonitorAgent>; ops: MonitorOp[]; plan: MonitorPlan; tasks: MonitorTask[] }

export function buildLive(state: MonitorState, now: number, windowMs = 60_000, maxLanes = 4): Live {
  const { turn: t, agents: all, ops: list, plan: p, tasks: bg } = state

  // Main first, then the agents that worked inside the window, busiest first.
  const ids = Object.keys(all)
    .filter(id => id === MAIN || all[id]!.status === 'running' || all[id]!.lastActivityAt >= now - windowMs)
    .sort((a, b) => (a === MAIN ? -1 : b === MAIN ? 1 : all[b]!.lastActivityAt - all[a]!.lastActivityAt))
    .slice(0, maxLanes)
  const lanes: Lane[] = ids.map(id => ({ id, name: agentName(id, all[id]), agent: all[id]!, ops: list.filter(o => o.agentId === id) }))

  const running = list.filter(o => o.status === 'running')
  const main = all[MAIN]
  const subagentsRunning = Object.entries(all).filter(([id, a]) => id !== MAIN && a.status === 'running').length
  const procsRunning = bg.filter(isProcRunning).length

  // The main loop's phase leads; with it idle, a running subagent's.
  const lead = main?.status === 'running' ? main : Object.values(all).find(a => a.status === 'running')
  const phase: Phase = lead?.phase ?? (t.isRunning ? 'waiting' : 'idle')
  const op = running.find(o => o.agentId === MAIN) ?? running[0]
  const title = phase === 'tool' && op !== undefined ? opTitle(op) : PHASE_LABEL[phase]
  const model = main?.model ?? lead?.model
  const tokens = Object.values(all).reduce((n, a) => n + totalTokens(a.tokens), 0)
  // No turn yet (startedAt 0): nothing has elapsed, not the time since 1970.
  const elapsed = t.startedAt > 0 ? Math.max(0, (t.isRunning ? now : (t.endedAt ?? now)) - t.startedAt) : 0
  const tail = [`step ${t.steps ?? 0}`, shortModel(main?.model), `${fmtCount(tokens)} tok`].filter(Boolean).join(' · ')
  const detail = `${fmtAge(elapsed)} · ${tail}`
  const { done, total } = planCounts(p)
  const calls = Object.values(all).reduce((n, a) => n + a.toolCalls, 0)
  const counters = [`${calls} calls`, `${subagentsRunning} agents`, `${procsRunning} procs`].join(' · ')

  return {
    now,
    turn: t,
    agents: all,
    ops: list,
    plan: p,
    tasks: bg,
    lanes,
    hud: {
      phase,
      title,
      detail,
      plan: p,
      counters: total > 0 ? `${done}/${total} · ${counters}` : counters,
      label: phase === 'tool' ? (running.length > 1 ? `Running ${running.length}` : 'Running') : PHASE_LABEL[phase],
      op: op !== undefined ? opTitle(op) : undefined,
      elapsed: fmtAge(elapsed),
      model,
      stats: [
        { label: 'tokens', value: fmtCount(tokens) },
        { label: 'calls', value: String(calls) },
        { label: 'agents', value: String(subagentsRunning) },
        { label: 'procs', value: String(procsRunning) },
      ],
      doneAt: t.isRunning ? undefined : t.endedAt,
      since: t.isRunning && t.startedAt > 0 ? t.startedAt : undefined,
      tail,
    },
    running,
    subagentsRunning,
    procsRunning,
  }
}
