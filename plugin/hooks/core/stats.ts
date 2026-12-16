// Cumulative usage for the Usage tab: kept apart from the capped op list, so a long session still adds up.
import { atom, update } from 'claude-code'
import type { EngineInterface, ModelUsage } from 'claude-code'

import type { MonitorStats, OpKind } from '../../types'

const stats = atom({ plugin: 'definitive-monitor-lite', key: 'stats' } as const, { byTool: {}, byModel: {}, byActivity: {}, turns: 0 } as MonitorStats)

// What a main turn was mostly about, read off the kinds of work it did (CodeBurn-style categories).
export type Activity = 'delegation' | 'debugging' | 'coding' | 'testing' | 'research' | 'exploration' | 'planning' | 'shell' | 'conversation'

const TEST_RE = /\b(test|tests|jest|vitest|pytest|mocha|cargo test|go test|npm (run )?test|tsc|lint|eslint)\b/i

export function classifyTurn(kinds: ReadonlySet<OpKind>, hadError: boolean, ranTests: boolean): Activity {
  if (kinds.has('agent')) return 'delegation'
  if (kinds.has('edit') && hadError) return 'debugging'
  if (kinds.has('edit')) return 'coding'
  if (ranTests) return 'testing'
  if (kinds.has('web')) return 'research'
  if (kinds.has('read') || kinds.has('search')) return 'exploration'
  if (kinds.has('plan')) return 'planning'
  if (kinds.has('bash') || kinds.has('mcp') || kinds.has('other')) return 'shell'
  return 'conversation'
}

// The main turn in progress: what it did and what it cost, until turn.complete files it.
let kinds = new Set<OpKind>()
let hadError = false
let ranTests = false
let turnTokens = 0

export function statsTurnStart() {
  kinds = new Set()
  hadError = false
  ranTests = false
  turnTokens = 0
}

export async function statsCall($: EngineInterface, tool: string, kind: OpKind, label: string, ms: number, isError: boolean, isMain: boolean) {
  if (isMain) {
    kinds.add(kind)
    if (isError) hadError = true
    if (kind === 'bash' && TEST_RE.test(label)) ranTests = true
  }
  await update($, stats, st => {
    const one = st.byTool[tool] ?? { kind, calls: 0, ms: 0, errors: 0, maxMs: 0 }
    return { ...st, byTool: { ...st.byTool, [tool]: { ...one, calls: one.calls + 1, ms: one.ms + ms, errors: one.errors + (isError ? 1 : 0), maxMs: Math.max(one.maxMs, ms) } } }
  })
}

export async function statsStop($: EngineInterface, model: string, u: ModelUsage, isMain: boolean) {
  const total = u.input_tokens + u.output_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens
  if (isMain) turnTokens += total
  await update($, stats, st => {
    const one = st.byModel[model] ?? { in: 0, out: 0, cacheR: 0, cacheW: 0, steps: 0 }
    return {
      ...st,
      byModel: {
        ...st.byModel,
        [model]: {
          in: one.in + u.input_tokens,
          out: one.out + u.output_tokens,
          cacheR: one.cacheR + u.cache_read_input_tokens,
          cacheW: one.cacheW + u.cache_creation_input_tokens,
          steps: one.steps + 1,
        },
      },
    }
  })
}

export async function statsTurnEnd($: EngineInterface, ms: number) {
  const act = classifyTurn(kinds, hadError, ranTests)
  const tokens = turnTokens
  await update($, stats, st => {
    const one = st.byActivity[act] ?? { turns: 0, tokens: 0, ms: 0 }
    return { ...st, turns: st.turns + 1, byActivity: { ...st.byActivity, [act]: { turns: one.turns + 1, tokens: one.tokens + tokens, ms: one.ms + ms } } }
  })
  statsTurnStart()
}
