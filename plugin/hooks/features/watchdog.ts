import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { MonitorAgent } from '../../types'
import { isCommand } from '../core/ops'
import { MAIN } from '../core/state'
import type { Switches } from '../core/switches'

const agents = atom({ plugin: 'definitive-monitor-lite', key: 'agents' } as const, {} as Record<string, MonitorAgent>)
const alerts = atom({ plugin: 'definitive-monitor-lite', key: 'alerts' } as const, {} as Record<string, string>)

// Per agent: the last call signature and how many times in a row it came.
const repeats = new Map<string, { sig: string; count: number }>()
// Per agent: the last failing Bash command and how many times in a row it failed.
const failures = new Map<string, { command: string; count: number }>()
// Agents already alerted for the stall they are in now.
const stalled = new Set<string>()

const ENVELOPE = new Set(['tool', 'tool_use_id', 'agentId', 'requestMeta'])

function signature(tool: string, input: Record<string, unknown>): string {
  const fields = Object.keys(input).filter(k => !ENVELOPE.has(k)).sort()
  return `${tool}:${JSON.stringify(fields.map(k => [k, input[k]]))}`
}

function label(id: string, agent: MonitorAgent | undefined): string {
  if (id === MAIN) return 'Main loop'
  return agent?.description ? `${agent.type} "${agent.description}"` : `Agent ${id.slice(0, 6)}`
}

async function raise($: EngineInterface, s: Switches, id: string, text: string) {
  await update($, alerts, all => ({ ...all, [id]: text }))
  $.ui.toast(`Definitive Claude Monitor: ${text}`)
  if (s.watchdogNotify) await $.ui.notify(text, { title: 'Claude watchdog' })
}

async function clear($: EngineInterface, id: string) {
  if ((await read($, alerts))[id] === undefined) return
  await update($, alerts, all => {
    const { [id]: _, ...rest } = all
    return rest
  })
}

// After each tool call: the same call repeatCount times in a row, or the same shell command failing twice.
export async function watchCall($: EngineInterface, s: Switches, id: string, tool: string, input: Record<string, unknown>, isError: boolean) {
  stalled.delete(id)
  const sig = signature(tool, input)
  const last = repeats.get(id)
  const count = last?.sig === sig ? last.count + 1 : 1
  repeats.set(id, { sig, count })

  const name = label(id, (await read($, agents))[id])
  if (count === s.repeatCount) {
    await raise($, s, id, `${name} made the same ${tool} call ${count} times in a row.`)
    return
  }

  const command = isCommand(tool) && typeof input.command === 'string' ? input.command : undefined
  if (command !== undefined && isError) {
    const fail = failures.get(id)
    const n = fail?.command === command ? fail.count + 1 : 1
    failures.set(id, { command, count: n })
    if (n === 2) {
      await raise($, s, id, `${name} ran the same failing command twice: ${command.slice(0, 60)}`)
      return
    }
  } else if (isCommand(tool)) {
    failures.delete(id)
  }
  if (count === 1) await clear($, id)
}

// The longest a Bash or PowerShell call may run under its own timeout: a call past it is stuck, or waits on the person.
const CALL_CAP_MS = 10 * 60_000
// This build does not read the model's stream, so a long reply looks the same as a silent model until this long.
const MODEL_CAP_MS = 15 * 60_000
// Calls that wait on work watched by itself or on the person: a subagent has its own row and checks; a question waits for its answer.
const WAITS_ELSEWHERE = new Set(['Agent', 'Task', 'AskUserQuestion', 'ExitPlanMode'])

// The tool a loop is waiting on; undefined while the model has the turn, a call's input being written included.
function callOf(agent: MonitorAgent): string | undefined {
  if (agent.phase !== 'tool' || agent.currentTool === undefined || agent.currentTool.endsWith(' · composing')) return undefined
  return agent.currentTool.split(' · ')[0]
}

// On the clock: a running agent whose model has been silent for stallMinutes, or whose tool call has run past
// what any shell call may (and past stallMinutes). A loop waiting on its subagent or on the person is no stall.
export async function watchTick($: EngineInterface, s: Switches, now: number) {
  const all = await read($, agents)
  for (const [id, agent] of Object.entries(all)) {
    if (agent.status !== 'running' || stalled.has(id)) continue
    const idleMs = now - agent.lastActivityAt
    const minutes = Math.round(idleMs / 60_000)
    const tool = callOf(agent)
    if (tool === undefined) {
      if (idleMs < Math.max(s.stallMinutes * 60_000, MODEL_CAP_MS)) continue
      stalled.add(id)
      await raise($, s, id, `${label(id, agent)} has shown no activity for ${minutes} min.`)
    } else {
      if (WAITS_ELSEWHERE.has(tool) || idleMs < Math.max(s.stallMinutes * 60_000, CALL_CAP_MS)) continue
      stalled.add(id)
      await raise($, s, id, `${label(id, agent)} has waited on ${agent.currentTool} for ${minutes} min.`)
    }
  }
}
