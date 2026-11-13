import type { RenderSurface } from 'claude-code'

import type { OpKind, Phase, Tokens } from '../../types'
import type { Switches } from './switches'

export type Density = Switches['density']

// Props for Text in data rows. The terminal draws one size, monospaced, and ignores these.
export function rowText(surface: RenderSurface, density: Density) {
  if (surface === 'terminal' || density === 'normal') return {}
  return { size: 'footnote', mono: true, tabular: true } as const
}

// One color per kind of work, the same in the band, the timeline and the lists.
export const KIND_COLOR: Record<OpKind, string> = {
  read: '#60a5fa',
  edit: '#fbbf24',
  bash: '#34d399',
  search: '#22d3ee',
  web: '#f472b6',
  agent: '#fb923c',
  mcp: '#a3e635',
  plan: '#e2e8f0',
  other: '#94a3b8',
}

export const PHASE_COLOR: Record<Phase, string> = {
  waiting: '#64748b',
  thinking: '#a78bfa',
  writing: '#d97757',
  tool: '#34d399',
  idle: '#475569',
}

export const PHASE_LABEL: Record<Phase, string> = {
  waiting: 'Waiting for model',
  thinking: 'Thinking',
  writing: 'Writing',
  tool: 'Running',
  idle: 'Idle',
}

export const KIND_TAG: Record<OpKind, string> = {
  read: 'read',
  edit: 'edit',
  bash: 'shell',
  search: 'find',
  web: 'web',
  agent: 'agent',
  mcp: 'mcp',
  plan: 'plan',
  other: 'tool',
}

const SPIN = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'
export const spinner = (now: number) => SPIN[Math.floor(now / 100) % SPIN.length]!

export function totalTokens(t: Tokens): number {
  return t.in + t.out + t.cacheR + t.cacheW
}

export function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`
  return String(n)
}

export function fmtAge(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  return m < 60 ? `${m}m${String(s % 60).padStart(2, '0')}s` : `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m`
}

export const shortModel = (model?: string) => (model ?? '').replace(/^claude-/, '').replace(/-\d{8}$/, '')

export function clip(text: string, max: number): string {
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length <= max ? one : `${one.slice(0, Math.max(1, max - 1))}…`
}

// One color per model family, the same on a lane, an agent's card and a Top row.
const MODEL_FAMILY: [RegExp, string][] = [
  [/opus/i, '#d97757'],
  [/sonnet/i, '#60a5fa'],
  [/haiku/i, '#34d399'],
  [/fable/i, '#c084fc'],
]
export const MODEL_NONE = '#94a3b8'

export function modelColor(model?: string): string {
  if (model === undefined || model === '') return MODEL_NONE
  return MODEL_FAMILY.find(([re]) => re.test(model))?.[1] ?? '#f472b6'
}
