import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { DeckAgent } from '../../types'
import { MAIN } from '../core/state'
import type { Switches } from '../core/switches'

const agents = atom({ plugin: 'agentdeck', key: 'agents' } as const, {} as Record<string, DeckAgent>)
const alerts = atom({ plugin: 'agentdeck', key: 'alerts' } as const, {} as Record<string, string>)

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

function label(id: string, agent: DeckAgent | undefined): string {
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

// After each tool call: the same call repeatCount times in a row, or the same Bash command failing twice.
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

  const command = tool === 'Bash' && typeof input.command === 'string' ? input.command : undefined
  if (command !== undefined && isError) {
    const fail = failures.get(id)
    const n = fail?.command === command ? fail.count + 1 : 1
    failures.set(id, { command, count: n })
    if (n === 2) {
      await raise($, s, id, `${name} ran the same failing command twice: ${command.slice(0, 60)}`)
      return
    }
  } else if (tool === 'Bash') {
    failures.delete(id)
  }
  if (count === 1) await clear($, id)
}

// On the clock: running agents with no activity for stallMinutes.
export async function watchTick($: EngineInterface, s: Switches, now: number) {
  const all = await read($, agents)
  for (const [id, agent] of Object.entries(all)) {
    if (agent.status !== 'running' || stalled.has(id)) continue
    const idleMs = now - agent.lastActivityAt
    if (idleMs < s.stallMinutes * 60_000) continue
    stalled.add(id)
    const doing = agent.currentTool === undefined ? '' : ` (in ${agent.currentTool})`
    await raise($, s, id, `${label(id, agent)} has shown no activity for ${Math.round(idleMs / 60_000)} min${doing}.`)
  }
}
