// The Usage tab: where this session's tokens, calls and time went, CodeBurn-style.
import { atom, read } from 'claude-code'
import type { EngineInterface, RenderInput } from 'claude-code'

import type { MonitorAgent, MonitorOp, MonitorStats, MonitorUsage } from '../../types'
import { agentName } from '../core/live'
import { MAIN } from '../core/state'
import { fmtAge, fmtCount, KIND_COLOR, KIND_TAG, modelColor, rowText, shortModel, totalTokens } from '../core/style'
import type { Switches } from '../core/switches'
import { gaugeStates, tilesSvg, tween, tweenState, TWEEN_S } from './cctop'
import type { Fx, Tile } from './cctop'
import { loopAt, steady } from '../core/timeline'
import { kit, svgSize } from './kit'

const stats = atom({ plugin: 'definitive-monitor-lite', key: 'stats' } as const, { byTool: {}, byModel: {}, byActivity: {}, turns: 0 } as MonitorStats)
const agents = atom({ plugin: 'definitive-monitor-lite', key: 'agents' } as const, {} as Record<string, MonitorAgent>)
const ops = atom({ plugin: 'definitive-monitor-lite', key: 'ops' } as const, [] as MonitorOp[])
const usage = atom({ plugin: 'definitive-monitor-lite', key: 'usage' } as const, { rateLimits: [] } as MonitorUsage)

export const ACTIVITY_COLOR: Record<string, string> = {
  coding: '#fbbf24',
  debugging: '#f87171',
  testing: '#34d399',
  exploration: '#60a5fa',
  research: '#f472b6',
  delegation: '#fb923c',
  planning: '#e2e8f0',
  shell: '#22d3ee',
  conversation: '#a78bfa',
}

// A share of the whole as a bar of `width` cells.
export function shareBar(part: number, whole: number, width = 10): string {
  const n = whole <= 0 ? 0 : Math.round((part / whole) * width)
  return '█'.repeat(n) + '·'.repeat(Math.max(0, width - n))
}

// The shares of a whole as one bar: a colored segment each, revealed from the left the first time, a light crossing it after.
export function sharesSvg(parts: readonly { label: string; value: number; color: string }[], width: number, fx?: Fx): string {
  const W = Math.round(Math.max(120, width))
  const H = 12
  const whole = parts.reduce((n, p) => n + Math.max(0, p.value), 0)
  const id = `us${W}`
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`]
  const moves = fx !== undefined && fx.motion !== 'off'
  const reveal = moves ? tween('shares', 1, fx.now).begin : undefined
  out.push(
    `<defs><clipPath id="${id}"><rect x="0" y="1" width="${W}" height="${H - 2}" rx="5">${reveal === undefined ? '' : `<animate attributeName="width" from="0" to="${W}" dur="${TWEEN_S}s" begin="${reveal}" fill="freeze"/>`}</rect></clipPath></defs>`,
    `<rect x="0" y="1" width="${W}" height="${H - 2}" rx="5" fill="#ffffff" fill-opacity=".07"/>`,
    `<g clip-path="url(#${id})">`,
  )
  let x = 0
  for (const p of parts) {
    const w = whole <= 0 ? 0 : (Math.max(0, p.value) / whole) * W
    if (w <= 0) continue
    out.push(`<rect x="${Math.round(x * 10) / 10}" y="1" width="${Math.max(1, Math.round((w - 1) * 10) / 10)}" height="${H - 2}" fill="${p.color}"><title>${p.label.replace(/[&<>]/g, '')}</title></rect>`)
    x += w
  }
  if (moves && fx.motion === 'full' && whole > 0) {
    const sw = Math.max(40, W * 0.18)
    out.push(`<rect x="${-sw}" y="1" width="${Math.round(sw)}" height="${H - 2}" fill="#ffffff" fill-opacity=".28"><animate attributeName="x" values="${-Math.round(sw)};${W}" dur="3.2s" begin="${loopAt(fx.now, 3.2)}" repeatCount="indefinite"/></rect>`)
  }
  out.push('</g></svg>')
  return out.join('')
}

const pct = (part: number, whole: number) => (whole <= 0 ? '—' : `${Math.round((part / whole) * 100)}%`)

export async function usageBody($: EngineInterface, e: RenderInput<'Pane'>, s: Switches) {
  const ui = $.ui.resolve(e)
  const { Box, Text } = ui
  const Svg = 'Svg' in ui ? ui.Svg : undefined
  const t = rowText(e.surface, s.density)
  const k = kit(ui, e.surface, t)
  const cols = e.props.bodyColumns
  const st = await read($, stats)
  const known = await read($, agents)
  const list = await read($, ops)
  const u = await read($, usage)

  const models = Object.entries(st.byModel).map(([m, x]) => ({ m, ...x, total: x.in + x.out + x.cacheR + x.cacheW })).sort((a, b) => b.total - a.total)
  const tokens = models.reduce((n, x) => n + x.total, 0)
  const input = models.reduce((n, x) => n + x.in + x.cacheR + x.cacheW, 0)
  const cacheR = models.reduce((n, x) => n + x.cacheR, 0)
  const out = models.reduce((n, x) => n + x.out, 0)
  const tools = Object.entries(st.byTool).map(([tool, x]) => ({ tool, ...x })).sort((a, b) => b.calls - a.calls)
  const calls = tools.reduce((n, x) => n + x.calls, 0)
  const errors = tools.reduce((n, x) => n + x.errors, 0)
  const toolMs = tools.reduce((n, x) => n + x.ms, 0)
  const acts = Object.entries(st.byActivity).map(([a, x]) => ({ a, ...x })).sort((a, b) => b.tokens - a.tokens || b.turns - a.turns)
  const turnMs = acts.reduce((n, x) => n + x.ms, 0)

  const tiles: Tile[] = [
    { label: 'tokens', value: fmtCount(tokens), values: [], color: '#d97757' },
    { label: 'output', value: fmtCount(out), values: [], color: '#a78bfa' },
    { label: 'cache hit', value: pct(cacheR, input), values: [], color: '#34d399', gauge: input === 0 ? 0 : (cacheR / input) * 100 },
    { label: 'tool calls', value: String(calls), values: [], color: '#60a5fa' },
    { label: 'errors', value: pct(errors, calls), values: [], color: '#f87171', gauge: calls === 0 ? 0 : (errors / calls) * 100, alarm: true },
    { label: 'turns', value: String(st.turns), values: [], color: '#fbbf24' },
    { label: 'avg turn', value: st.turns === 0 ? '—' : fmtAge(turnMs / st.turns), values: [], color: '#22d3ee' },
    { label: 'context', value: u.contextPct === undefined ? '—' : `${u.contextPct.toFixed(0)}%`, values: [], color: '#a78bfa', gauge: u.contextPct ?? 0, alarm: true },
  ]
  const fx: Fx = { now: await $.clock.now(), motion: s.motion }
  const px = Math.max(280, Math.min(1600, (cols - 1) * 7.8))
  // Both drawings are kept string for string until their figures change, so a redraw with the same figures swaps nothing.
  const tilesSrc = steady(`tiles:usage:${e.surface}`, JSON.stringify([tiles, px, s.motion, gaugeStates(tiles, fx.now)]), fx.now, Number.POSITIVE_INFINITY, () => tilesSvg(tiles, px, fx))
  const size = svgSize(tilesSrc)
  const shares = acts.map(x => ({ label: x.a, value: x.tokens || x.turns, color: ACTIVITY_COLOR[x.a] ?? '#94a3b8' }))
  const sharesSrc = steady(`shares:${e.surface}`, JSON.stringify([shares, px, s.motion, tweenState('shares', fx.now)]), fx.now, Number.POSITIVE_INFINITY, () => sharesSvg(shares, px, fx))

  // The slowest finished calls and the calls made most often with the same input, from the recent list.
  const slow = list.filter(o => o.endedAt !== undefined).sort((a, b) => b.endedAt! - b.startedAt - (a.endedAt! - a.startedAt)).slice(0, 6)
  const counts = new Map<string, { o: MonitorOp; n: number }>()
  for (const o of list) {
    const key = `${o.tool}\u0000${o.label}`
    const one = counts.get(key)
    counts.set(key, { o, n: (one?.n ?? 0) + 1 })
  }
  const repeated = [...counts.values()].filter(x => x.n >= 3).sort((a, b) => b.n - a.n).slice(0, 6)
  const agentRows = Object.entries(known).sort(([, a], [, b]) => totalTokens(b.tokens) - totalTokens(a.tokens))
  const bar = Math.max(6, Math.min(14, cols - 60))

  return (
    <Box flexDirection="column" gap={1}>
      {Svg !== undefined ? (
        <Svg source={tilesSrc} width={size?.width} height={size?.height} alt={tiles.map(x => `${x.label} ${x.value}`).join(', ')} />
      ) : (
        <Text {...t}>{tiles.map(x => `${x.label} ${x.value}`).join(' · ')}</Text>
      )}
      {tokens === 0 && calls === 0 && k.notice('nousage', 'Usage builds up from the next model reply and tool call on. Figures cover this session since Definitive Claude Monitor loaded.')}

      {k.label('By activity', `${st.turns} turns`)}
      {Svg !== undefined && acts.length > 0 && <Svg key="shares" source={sharesSrc} width={svgSize(sharesSrc)?.width} height={svgSize(sharesSrc)?.height} alt={acts.map(x => `${x.a} ${pct(x.tokens || x.turns, tokens || st.turns)}`).join(', ')} />}
      {k.grid({
        key: 'acts',
        empty: 'Each finished turn is filed under what it mostly did: coding, debugging, testing, exploration…',
        cols: [
          { key: 'a', label: 'activity', grow: true },
          { key: 'turns', label: 'turns', width: 6, align: 'right' },
          { key: 'tok', label: 'tokens', width: 8, align: 'right' },
          { key: 'time', label: 'time', width: 8, align: 'right' },
          { key: 'share', label: 'share', width: bar },
        ],
        rows: acts.map(x => ({
          key: x.a,
          cells: {
            a: { text: x.a, color: ACTIVITY_COLOR[x.a], bold: true },
            turns: { text: String(x.turns) },
            tok: { text: fmtCount(x.tokens) },
            time: { text: fmtAge(x.ms), dim: true },
            share: { text: shareBar(x.tokens || x.turns, tokens || st.turns, bar), color: ACTIVITY_COLOR[x.a] },
          },
        })),
      })}

      {k.label('By model', `${models.length}`)}
      {k.grid({
        key: 'models',
        empty: 'No model replies yet.',
        cols: [
          { key: 'm', label: 'model', grow: true },
          { key: 'steps', label: 'steps', width: 6, align: 'right' },
          { key: 'in', label: 'in', width: 7, align: 'right' },
          { key: 'out', label: 'out', width: 7, align: 'right' },
          { key: 'hit', label: 'cache', width: 6, align: 'right' },
          { key: 'share', label: 'share', width: bar },
        ],
        rows: models.map(x => ({
          key: x.m,
          cells: {
            m: { text: shortModel(x.m) || x.m, color: modelColor(x.m), bold: true },
            steps: { text: String(x.steps) },
            in: { text: fmtCount(x.in + x.cacheR + x.cacheW) },
            out: { text: fmtCount(x.out) },
            hit: { text: pct(x.cacheR, x.in + x.cacheR + x.cacheW), dim: true },
            share: { text: shareBar(x.total, tokens, bar), color: modelColor(x.m) },
          },
        })),
      })}

      {k.label('By tool', `${calls} calls · ${fmtAge(toolMs)}`)}
      {k.grid({
        key: 'tools',
        empty: 'No tool calls yet.',
        cols: [
          { key: 'tool', label: 'tool', grow: true },
          { key: 'kind', label: 'kind', width: 6 },
          { key: 'calls', label: 'calls', width: 6, align: 'right' },
          { key: 'time', label: 'time', width: 8, align: 'right' },
          { key: 'avg', label: 'avg', width: 6, align: 'right' },
          { key: 'err', label: 'err', width: 4, align: 'right' },
        ],
        rows: tools.slice(0, 15).map(x => ({
          key: x.tool,
          cells: {
            tool: { text: x.tool.replace(/^mcp__([^_]+(?:_[^_]+)*)__/, 'mcp:'), bold: true },
            kind: { text: KIND_TAG[x.kind], color: KIND_COLOR[x.kind] },
            calls: { text: String(x.calls) },
            time: { text: fmtAge(x.ms), dim: true },
            avg: { text: fmtAge(x.ms / Math.max(1, x.calls)), dim: true },
            err: { text: x.errors === 0 ? '' : String(x.errors), color: '#f87171' },
          },
        })),
      })}

      {k.label('By agent', `${agentRows.length}`)}
      {k.grid({
        key: 'agents',
        cols: [
          { key: 'name', label: 'agent', grow: true },
          { key: 'model', label: 'model', width: 11 },
          { key: 'tok', label: 'tokens', width: 8, align: 'right' },
          { key: 'calls', label: 'calls', width: 6, align: 'right' },
        ],
        rows: agentRows.map(([id, a]) => ({
          key: id,
          cells: {
            name: { text: agentName(id, a), bold: id === MAIN },
            model: { text: shortModel(a.model) || '—', color: modelColor(a.model) },
            tok: { text: fmtCount(totalTokens(a.tokens)) },
            calls: { text: String(a.toolCalls) },
          },
        })),
      })}

      {slow.length > 0 && k.label('Slowest calls')}
      {slow.length > 0 &&
        k.grid({
          key: 'slow',
          cols: [
            { key: 'kind', label: 'kind', width: 6 },
            { key: 'what', label: 'call', grow: true },
            { key: 'time', label: 'time', width: 7, align: 'right' },
          ],
          rows: slow.map(o => ({
            key: o.id,
            cells: { kind: { text: KIND_TAG[o.kind], color: KIND_COLOR[o.kind] }, what: { text: o.label, mono: o.kind === 'bash' }, time: { text: fmtAge(o.endedAt! - o.startedAt), bold: true } },
          })),
        })}

      {repeated.length > 0 && k.label('Repeated calls', 'same tool, same input')}
      {repeated.length > 0 &&
        k.grid({
          key: 'rep',
          cols: [
            { key: 'kind', label: 'kind', width: 6 },
            { key: 'what', label: 'call', grow: true },
            { key: 'n', label: 'times', width: 6, align: 'right' },
          ],
          rows: repeated.map(x => ({
            key: x.o.id,
            cells: { kind: { text: KIND_TAG[x.o.kind], color: KIND_COLOR[x.o.kind] }, what: { text: x.o.label, mono: x.o.kind === 'bash' }, n: { text: `×${x.n}`, color: '#fbbf24', bold: true } },
          })),
        })}
      <Text dimColor size="footnote">
        Tokens count every model reply this session, subagents included. Slowest and repeated calls cover the last 300 calls and 1,000 shell commands.
      </Text>
    </Box>
  )
}
