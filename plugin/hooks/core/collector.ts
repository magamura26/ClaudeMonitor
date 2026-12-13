import { atom, read, update } from 'claude-code'
import type { EngineInterface, On } from 'claude-code'

import type { MonitorAgent, MonitorBaseline, MonitorFile, MonitorOp, MonitorPlan, MonitorTask, MonitorTurn, MonitorUsage, Phase } from '../../types'
import { notifyTasks, notifyTurn } from '../features/notify'
import { watchCall } from '../features/watchdog'
import { BASELINE_MAX_FILE, hasBaseline, keepBaseline } from './baseline'
import { markGitDirty } from './gitfiles'
import { classify, isCommand, planAfter } from './ops'
import { railCall, railCares } from './rail'
import { recordStep, recordTurnEnd } from './recorder'
import { statsCall, statsStop, statsTurnEnd, statsTurnStart } from './stats'
import { MAIN } from './state'
import { needs } from './switches'
import type { Switches } from './switches'

type FileHit = { path: string; op: MonitorFile['op'] }

const agents = atom({ plugin: 'definitive-monitor', key: 'agents' } as const, {} as Record<string, MonitorAgent>)
const ops = atom({ plugin: 'definitive-monitor', key: 'ops' } as const, [] as MonitorOp[])
const files = atom({ plugin: 'definitive-monitor', key: 'files' } as const, {} as Record<string, MonitorFile>)
const usage = atom({ plugin: 'definitive-monitor', key: 'usage' } as const, { rateLimits: [] } as MonitorUsage)
const plan = atom({ plugin: 'definitive-monitor', key: 'plan' } as const, { items: [] } as MonitorPlan)
const turn = atom({ plugin: 'definitive-monitor', key: 'turn' } as const, { isRunning: false, startedAt: 0, spawned: 0, finished: 0 } as MonitorTurn)
const tasks = atom({ plugin: 'definitive-monitor', key: 'tasks' } as const, [] as MonitorTask[])
const bandHidden = atom({ plugin: 'definitive-monitor', key: 'bandHidden' } as const, false)

const FILE_TOOLS: Record<string, { op: MonitorFile['op']; field: string }> = {
  Read: { op: 'read', field: 'file_path' },
  Edit: { op: 'write', field: 'file_path' },
  Write: { op: 'write', field: 'file_path' },
  NotebookEdit: { op: 'write', field: 'notebook_path' },
  Glob: { op: 'search', field: 'path' },
  Grep: { op: 'search', field: 'path' },
}

const KEEP_OPS = 300
// Shell commands are kept apart from the other calls' cap, so a long session's commands stay in the Cmds tab.
const KEEP_CMDS = 1_000
const KEEP_SPANS = 80
const SPAN_WINDOW_MS = 10 * 60_000
// While a reply streams in one phase, its loop counts as active again at most this often (for the watchdog).
const TOUCH_MS = 15_000

// The newest KEEP_CMDS shell commands and KEEP_OPS other calls, in their order.
export function keepOps(list: readonly MonitorOp[]): MonitorOp[] {
  const cmds = list.filter(o => o.kind === 'bash').length
  let dropCmds = Math.max(0, cmds - KEEP_CMDS)
  let dropOthers = Math.max(0, list.length - cmds - KEEP_OPS)
  if (dropCmds === 0 && dropOthers === 0) return [...list]
  return list.filter(o => (o.kind === 'bash' ? dropCmds-- <= 0 : dropOthers-- <= 0))
}

export function fileOf(tool: string, input: Record<string, unknown>): FileHit | undefined {
  const spec = FILE_TOOLS[tool]
  const path = spec && input[spec.field]
  if (spec === undefined || typeof path !== 'string' || path === '') return undefined
  return { path: path.replace(/\\/g, '/'), op: spec.op }
}

function blankAgent(now: number): MonitorAgent {
  return {
    type: 'main',
    description: '',
    status: 'running',
    phase: 'waiting',
    phaseAt: now,
    step: 0,
    tokens: { in: 0, out: 0, cacheR: 0, cacheW: 0 },
    toolCalls: 0,
    startedAt: now,
    lastActivityAt: now,
    spans: [],
  }
}

// Closes the open span and opens one for `phase`; a same-phase call only touches the agent.
function withPhase(a: MonitorAgent, phase: Phase, now: number): Partial<MonitorAgent> {
  if (a.phase === phase) return {}
  const spans = (a.spans ?? []).map(sp => (sp.t1 === undefined ? { ...sp, t1: now } : sp)).filter(sp => (sp.t1 ?? now) >= now - SPAN_WINDOW_MS)
  if (phase !== 'idle') spans.push({ phase, t0: now })
  return { phase, phaseAt: now, spans: spans.slice(-KEEP_SPANS) }
}

function patchAgent(id: string, now: number, patch: (a: MonitorAgent) => Partial<MonitorAgent>) {
  return (all: Record<string, MonitorAgent>) => {
    const one = all[id] ?? blankAgent(now)
    return { ...all, [id]: { ...one, ...patch(one), lastActivityAt: now } }
  }
}

const setPhase = ($: EngineInterface, id: string, phase: Phase, now: number, extra: Partial<MonitorAgent> | ((a: MonitorAgent) => Partial<MonitorAgent>) = {}) =>
  update($, agents, patchAgent(id, now, a => ({ ...withPhase(a, phase, now), ...(typeof extra === 'function' ? extra(a) : extra) })))

// Fills type, description and parent of subagents from the engine's own list.
async function describeAgent($: EngineInterface, id: string) {
  if (id === MAIN) return
  const info = (await $.agent.list().catch(() => [])).find(a => a.id === id)
  if (info === undefined) return
  await update($, agents, all => {
    const one = all[id]
    if (one === undefined) return all
    return {
      ...all,
      [id]: { ...one, type: info.type ?? 'agent', description: info.description ?? '', parentId: info.parentId ?? MAIN },
    }
  })
}

// Keeps a file's text from before its first change this session, for the diff view.
async function captureBaseline($: EngineInterface, path: string) {
  if (await hasBaseline($, path)) return
  let row: MonitorBaseline
  if (!(await $.fs.exists(path))) row = { isNew: true, isTooLarge: false }
  else if ((await $.fs.stat(path)).size > BASELINE_MAX_FILE) row = { isNew: false, isTooLarge: true }
  else row = { text: await $.fs.read(path), isNew: false, isTooLarge: false }
  await keepBaseline($, path, row)
}

// The background task a call left running: a Bash/PowerShell run in the background, or a Monitor.
function backgroundOf(tool: string, result: unknown): { id: string; type: string } | undefined {
  if (typeof result !== 'object' || result === null) return undefined
  const r = result as Record<string, unknown>
  if (tool === 'Monitor' && typeof r.taskId === 'string') return { id: r.taskId, type: 'monitor' }
  if (typeof r.backgroundTaskId === 'string') return { id: r.backgroundTaskId, type: 'shell' }
  return undefined
}

export function collect(on: On, s: Switches) {
  const need = needs(s)

  if (need.files || need.agents || need.ops || need.plan || need.baselines || need.tasks || s.watchdog || s.railmap) {
    on('tool.call', async ($, e, next) => {
      const tool = String(e.tool)
      const id = e.agentId ?? MAIN
      const input = e as unknown as Record<string, unknown>
      const hit = fileOf(tool, input)
      const isSpawn = tool === 'Agent' && e.agentId === undefined
      const startedAt = await $.clock.now()
      const what = classify(tool, input)
      const opId = String(e.tool_use_id ?? `${id}:${startedAt}`)

      if (need.baselines && hit?.op === 'write') {
        try {
          await captureBaseline($, hit.path)
        } catch {
          // An unreadable file just has no diff.
        }
      }
      if (need.files && hit !== undefined) {
        await update($, files, all => {
          const one = all[hit.path]
          // A write outranks a read or search of the same file.
          const op = one?.op === 'write' ? 'write' : hit.op
          const row: MonitorFile = { path: hit.path, op, state: 'active', agentId: e.agentId, count: (one?.count ?? 0) + 1, lastAt: startedAt }
          return { ...all, [hit.path]: row }
        })
      }
      if (need.ops) {
        const op: MonitorOp = { id: opId, agentId: id, tool, kind: what.kind, label: what.label, startedAt, status: 'running' }
        await update($, ops, list => keepOps([...list.filter(o => o.id !== opId), op]))
      }
      if (need.agents) await setPhase($, id, 'tool', startedAt, { status: 'running', currentTool: what.label === tool ? tool : `${tool} · ${what.label}` })
      if (isSpawn) await update($, turn, t => ({ ...t, spawned: t.spawned + 1 }))

      const ran = await next(e)
      const endedAt = await $.clock.now()
      const status: MonitorOp['status'] = ran.deny !== undefined ? 'denied' : ran.isError === true ? 'error' : 'ok'
      const bg = status === 'ok' ? backgroundOf(tool, ran.result) : undefined
      // A shell command may have changed files no file tool saw: the next tick asks git.
      if (need.files && isCommand(tool)) markGitDirty()

      if (need.files && hit !== undefined) {
        await update($, files, all => {
          const one = all[hit.path]
          return one === undefined ? all : { ...all, [hit.path]: { ...one, state: 'done' as const, lastAt: endedAt } }
        })
      }
      if (need.ops) await update($, ops, list => list.map(o => (o.id === opId ? { ...o, endedAt, status, bgId: bg?.id } : o)))
      if (need.agents) await setPhase($, id, 'waiting', endedAt, a => ({ currentTool: undefined, toolCalls: a.toolCalls + 1 }))
      if (isSpawn) await update($, turn, t => ({ ...t, finished: t.finished + 1 }))
      if (need.plan && status === 'ok') {
        const after = planAfter(tool, input, await read($, plan))
        if (after !== undefined) await update($, plan, () => after)
      }
      if (need.tasks && bg !== undefined) {
        const row: MonitorTask = { id: bg.id, type: bg.type, status: 'running', description: what.label, command: typeof input.command === 'string' ? input.command : undefined, startedAt: endedAt }
        await update($, tasks, list => [...list.filter(t => t.id !== bg.id), row])
      }
      if (need.tasks && tool === 'TaskStop' && status === 'ok') {
        const stopped = String(input.task_id ?? input.shell_id ?? '')
        await update($, tasks, list => list.map(t => (t.id === stopped ? { ...t, status: 'killed', endedAt } : t)))
      }
      if (s.watchdog) await watchCall($, s, id, tool, input, status === 'error')
      // The plan the session runs or reads is the Railmap's.
      if (s.railmap && status === 'ok' && railCares(tool, input)) await railCall($, s, tool, input).catch(() => undefined)
      if (need.ops) await statsCall($, tool, what.kind, what.label, endedAt - startedAt, status !== 'ok', e.agentId === undefined)
      return ran
    }).catch(($, e, next) => next(e))
  }

  if (need.agents) {
    // The model's stream: the phase changes as its thinking, text and tool calls arrive.
    on('turn.step', async function* ($, e, next) {
      const id = e.agentId ?? MAIN
      const begun = await $.clock.now()
      await setPhase($, id, 'waiting', begun, { status: 'running', model: e.model, step: e.index + 1 })
      if (e.agentId === undefined) await update($, turn, t => ({ ...t, steps: (t.steps ?? 0) + 1 }))
      let phase: Phase = 'waiting'
      let touchedAt = begun
      for await (const chunk of s.record ? recordStep($, e, next(e)) : next(e)) {
        const now = chunk.kind === 'thinking' ? 'thinking' : chunk.kind === 'text' ? 'writing' : chunk.kind === 'tool' ? 'tool' : undefined
        const at = await $.clock.now()
        if (now !== undefined && now !== phase) {
          phase = now
          touchedAt = at
          await setPhase($, id, now, at, chunk.kind === 'tool' ? { currentTool: `${chunk.name} · composing` } : {})
        } else if (at - touchedAt >= TOUCH_MS) {
          // Still streaming in the same phase: the loop is active, not stalled.
          touchedAt = at
          await update($, agents, patchAgent(id, at, () => ({})))
        }
        if (chunk.kind === 'stop' && chunk.usage !== null) {
          const u = chunk.usage
          await statsStop($, u.model ?? e.model, u, e.agentId === undefined)
          await update($, agents, patchAgent(id, await $.clock.now(), a => ({
            model: u.model ?? a.model,
            tokens: {
              in: a.tokens.in + u.input_tokens,
              out: a.tokens.out + u.output_tokens,
              cacheR: a.tokens.cacheR + u.cache_read_input_tokens,
              cacheW: a.tokens.cacheW + u.cache_creation_input_tokens,
            },
          })))
        }
        yield chunk
      }
    })
  }

  if (need.turns) {
    on('turn.start', async ($, e, next) => {
      const id = e.agentId ?? MAIN
      const now = await $.clock.now()
      await setPhase($, id, 'waiting', now, { status: 'running' })
      if (e.agentId === undefined) {
        await update($, turn, () => ({ isRunning: true, startedAt: now, spawned: 0, finished: 0, steps: 0 }))
        statsTurnStart()
        // A finished plan from an earlier turn is not this turn's progress.
        await update($, plan, p => (p.items.length > 0 && p.items.every(i => i.status === 'completed') ? { items: [] } : p))
        // Hide lasts for one turn.
        if (s.progress) await update($, bandHidden, () => false)
      }
      void describeAgent($, id)
      return next(e)
    }).catch(($, e, next) => next(e))

    on('turn.complete', async ($, e, next) => {
      const id = e.agentId ?? MAIN
      const now = await $.clock.now()
      await setPhase($, id, 'idle', now, { status: 'idle', currentTool: undefined, model: e.usage?.model ?? (await read($, agents))[id]?.model })
      if (e.agentId === undefined) {
        await update($, turn, t => ({ ...t, isRunning: false, endedAt: now }))
        await statsTurnEnd($, now - (await read($, turn)).startedAt)
        // A call still open when the turn ended was cut off.
        await update($, ops, list => (list.some(o => o.status === 'running' && o.agentId === MAIN) ? list.map(o => (o.status === 'running' && o.agentId === MAIN ? { ...o, status: 'error' as const, endedAt: now } : o)) : list))
      }
      if (s.notify) {
        const description = e.agentId === undefined ? undefined : (await read($, agents))[id]?.description
        await notifyTurn($, s, e, description)
      }
      const out = await next(e)
      if (s.record) await recordTurnEnd($, s, e)
      return out
    }).catch(($, e, next) => next(e))
  }

  if (need.usage) {
    on('session.measure', async ($, e, next) => {
      await update($, usage, () => ({
        contextPct: e.context.percent,
        rateLimits: e.rateLimits.map(r => ({ kind: r.kind, percentUsed: r.percentUsed })),
      }))
      return next(e)
    }).catch(($, e, next) => next(e))
  }

  if (need.tasks) {
    // The engine's list of background work still in flight, and the crons that will wake the session.
    on('classic.Stop', async ($, e, next) => {
      const now = await $.clock.now()
      const before = await read($, tasks)
      const live: MonitorTask[] = (e.background_tasks ?? []).map(t => {
        const known = before.find(b => b.id === t.id)
        return { id: t.id, type: t.type, status: t.status, description: t.description, command: t.command ?? known?.command, startedAt: known?.startedAt ?? now }
      })
      const crons: MonitorTask[] = (e.session_crons ?? []).map(c => ({ id: `cron:${c.id}`, type: 'cron', status: c.recurring ? 'recurring' : 'scheduled', description: c.prompt, command: c.schedule }))
      const ended = before
        .filter(b => b.type !== 'cron' && !live.some(l => l.id === b.id))
        .map(b => (b.endedAt === undefined ? { ...b, status: /running|pending/i.test(b.status) ? 'completed' : b.status, endedAt: now } : b))
        .slice(-30)
      const after = [...live, ...crons, ...ended]
      await update($, tasks, () => after)
      if (s.notify) await notifyTasks($, before, after)
      return next(e)
    }).catch(($, e, next) => next(e))
  }
}
