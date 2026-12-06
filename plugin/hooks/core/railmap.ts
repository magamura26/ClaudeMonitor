// The run graph drawn as a metro map: a line per group in its own colour, a station per phase, the lines a group
// waits for running into it (several of them meet in a junction), and a train on the running phase.
// A phase's state is its station's shape and mark, never its colour alone.
import type { RailState } from '../../types'
import type { GroupState, GroupView, RailView } from './railgraph'
import { clip } from './style'
import { BACKDROP } from './timeline'
import type { Motion } from './timeline'

const LINE_COLORS = ['#60a5fa', '#fbbf24', '#34d399', '#c084fc', '#f472b6', '#22d3ee', '#fb923c', '#a3e635']
export const lineColor = (row: number) => LINE_COLORS[row % LINE_COLORS.length]!

export const STATE_MARK: Record<RailState, string> = { pending: '○', running: '▶', done: '✓', failed: '✗', skipped: '–' }
export const STATE_COLOR: Record<RailState, string> = { pending: '#94a3b8', running: '#d97757', done: '#34d399', failed: '#f87171', skipped: '#64748b' }
export const GROUP_MARK: Record<GroupState, string> = { done: '✓', running: '●', failed: '✗', ready: '▸', waiting: '…' }
export const GROUP_COLOR: Record<GroupState, string> = { done: '#94a3b8', running: '#d97757', failed: '#f87171', ready: '#34d399', waiting: '#64748b' }

// What a group's state is called: a group that can run now says so.
export function groupWord(g: GroupView): string {
  if (g.state === 'ready') return 'can run now'
  if (g.state === 'waiting') return `waits for ${g.waitsFor.join(', ')}`
  return g.state
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const r1 = (n: number) => Math.round(n * 10) / 10
const SANS = 'Segoe UI Variable, Segoe UI, system-ui, -apple-system, sans-serif'
const MONO = 'Cascadia Code, JetBrains Mono, ui-monospace, Consolas, monospace'

const PAD = 14
const R = 7.5
const ROW = 48
const TOP = 6
// The room a junction takes ahead of each layer.
const GAP = 20
const INK = '#0b0e14'

const isOver = (s: RailState) => s === 'done' || s === 'skipped'

// One line of words for a reader that cannot see the map.
export function railAlt(plan: string, view: RailView): string {
  const c = view.counts
  const ready = view.groups.filter(g => g.state === 'ready').map(g => g.group.id)
  const running = view.groups.flatMap(g => g.phases.filter(p => p.state === 'running').map(p => p.phase.id))
  return [
    `Run graph of ${plan || 'the plan'}: ${view.groups.length} groups, ${view.total} phases.`,
    `${c.done} done${view.unrecorded.length > 0 ? ` (${view.unrecorded.length} not recorded in the status file)` : ''}, ${c.running} running, ${c.failed} failed, ${c.skipped} skipped, ${c.pending} pending.`,
    running.length > 0 ? `Running: phase ${running.join(', ')}.` : '',
    ready.length > 0 ? `Can run now: group ${ready.join(', ')}.` : '',
  ]
    .filter(Boolean)
    .join(' ')
}

function station(x: number, y: number, state: RailState, color: string, isDim: boolean, motion: Motion): string {
  const cx = r1(x)
  const cy = r1(y)
  if (state === 'done') {
    return `<circle cx="${cx}" cy="${cy}" r="${R}" fill="${color}" stroke="${INK}" stroke-width="1"/><path d="M${r1(x - 3.6)} ${r1(y + 0.3)}l2.5 2.7l4.7-5.6" fill="none" stroke="${INK}" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>`
  }
  if (state === 'failed') {
    return `<circle cx="${cx}" cy="${cy}" r="${R}" fill="#f87171" stroke="#fff" stroke-width="1.5"/><path d="M${r1(x - 3)} ${r1(y - 3)}l6 6m0-6l-6 6" fill="none" stroke="#2a0a0a" stroke-width="2.1" stroke-linecap="round"/>`
  }
  if (state === 'skipped') {
    return `<circle cx="${cx}" cy="${cy}" r="${R}" fill="${BACKDROP}" stroke="#94a3b8" stroke-width="2" stroke-dasharray="2.6 2.6"/><path d="M${r1(x - 3.2)} ${cy}h6.4" stroke="#94a3b8" stroke-width="2" stroke-linecap="round"/>`
  }
  if (state === 'running') {
    const halo =
      motion === 'off'
        ? `<circle cx="${cx}" cy="${cy}" r="13" fill="${color}" fill-opacity=".22"/>`
        : `<circle cx="${cx}" cy="${cy}" r="10" fill="${color}" fill-opacity=".3"><animate attributeName="r" values="10;16;10" dur="1.8s" repeatCount="indefinite"/><animate attributeName="fill-opacity" values=".34;.06;.34" dur="1.8s" repeatCount="indefinite"/></circle>`
    // The train: a car with two windows, on its wheels.
    return (
      halo +
      `<rect x="${r1(x - 11)}" y="${r1(y - 7.5)}" width="22" height="14" rx="4.5" fill="${color}" stroke="#fff" stroke-width="1.5"/>` +
      `<rect x="${r1(x - 7.5)}" y="${r1(y - 4.5)}" width="6" height="5" rx="1" fill="${INK}"/><rect x="${r1(x + 1.5)}" y="${r1(y - 4.5)}" width="6" height="5" rx="1" fill="${INK}"/>` +
      `<circle cx="${r1(x - 5.5)}" cy="${r1(y + 7.2)}" r="1.8" fill="#fff"/><circle cx="${r1(x + 5.5)}" cy="${r1(y + 7.2)}" r="1.8" fill="#fff"/>`
    )
  }
  return `<circle cx="${cx}" cy="${cy}" r="${R - 1}" fill="${BACKDROP}" stroke="${color}" stroke-width="2.5" stroke-opacity="${isDim ? 0.45 : 0.9}"/>`
}

// The map at a pane's width. Nothing in it counts time, so it stays the same drawing until the graph or a state changes.
export function railSvg(plan: string, view: RailView, widthPx: number, motion: Motion = 'full'): { source: string; alt: string; width: number; height: number } {
  const rows = view.groups.length
  const spare = widthPx - PAD * 2 - R * 2 - (view.layers - 1) * GAP
  const unit = view.columns > 1 ? Math.max(26, Math.min(64, spare / (view.columns - 1))) : 0
  const W = Math.max(widthPx, PAD * 2 + R * 2 + (view.columns - 1) * unit + (view.layers - 1) * GAP)
  const H = TOP + rows * ROW + 4
  const xOf = (g: GroupView, i: number) => PAD + R + (g.column + i) * unit + g.layer * GAP
  const yOf = (g: GroupView) => TOP + g.row * ROW + 26
  const byId = new Map(view.groups.map(g => [g.group.id, g]))
  const isDone = (g: GroupView) => g.state === 'done'

  const edges: string[] = []
  const lines: string[] = []
  const marks: string[] = []
  const labels: string[] = []

  for (const g of view.groups) {
    const color = lineColor(g.row)
    const y = yOf(g)
    const x0 = xOf(g, 0)
    const isDim = g.state === 'waiting'

    // The lines it waits for run into its first station, down one shared drop: the junction.
    // Groups that start at the same place get drops of their own, side by side.
    const beside = view.groups.filter(o => o.row < g.row && o.group.needs.length > 0 && Math.abs(xOf(o, 0) - x0) < 1).length
    const drop = x0 - R - 9 - beside * 5
    for (const id of g.group.needs) {
      const from = byId.get(id)!
      const fx = xOf(from, from.group.phases.length - 1)
      const fy = yOf(from)
      const dir = y > fy ? 1 : -1
      const c = 7
      const isThin = g.implied.includes(id)
      edges.push(
        `<path d="M${r1(fx)} ${r1(fy)}H${r1(drop - c)}Q${r1(drop)} ${r1(fy)} ${r1(drop)} ${r1(fy + dir * c)}V${r1(y - dir * c)}Q${r1(drop)} ${r1(y)} ${r1(drop + c)} ${r1(y)}H${r1(x0)}" fill="none" stroke="${lineColor(from.row)}" stroke-width="${isThin ? 1.4 : 3.5}" stroke-opacity="${isDone(from) ? 0.95 : 0.4}" stroke-linecap="round"${isThin ? ' stroke-dasharray="2 4"' : ''}><title>${esc(`${g.group.id} needs ${id}${isThin ? ' (already implied by its other needs)' : ''}`)}</title></path>`,
      )
    }
    if (g.group.needs.length > 1) {
      marks.push(`<circle cx="${r1(drop)}" cy="${r1(y)}" r="4.6" fill="${BACKDROP}" stroke="#e2e8f0" stroke-width="2"><title>${esc(`Junction: ${g.group.id} needs ${g.group.needs.join(', ')}`)}</title></circle>`)
    }

    g.phases.forEach((p, i) => {
      const x = xOf(g, i)
      if (i > 0) {
        const before = g.phases[i - 1]!
        lines.push(`<path d="M${r1(xOf(g, i - 1))} ${r1(y)}H${r1(x)}" stroke="${color}" stroke-width="5" stroke-linecap="round" stroke-opacity="${isOver(before.state) ? 1 : isDim ? 0.28 : 0.5}"/>`)
      }
      const said = [`Phase ${p.phase.id}: ${p.phase.title}`, p.isUnrecorded === true ? 'done, not recorded in the status file' : p.state, p.row?.commit !== undefined ? `commit ${p.row.commit}` : ''].filter(Boolean).join(' · ')
      marks.push(
        `<g><title>${esc(said)}</title>${station(x, y, p.state, color, isDim, motion)}` +
          `<text x="${r1(x)}" y="${r1(y + 19)}" text-anchor="middle" font-family="${MONO}" font-size="8.5" fill="${p.state === 'running' ? '#f1f5f9' : '#94a3b8'}"${p.state === 'running' ? ' font-weight="700"' : ''}>${esc(clip(p.phase.id, 5))}</text></g>`,
      )
    })

    // The line's name over it: id, title, model and effort, and the state in a word.
    const word = g.state === 'waiting' ? `waits ${g.waitsFor.join(', ')}` : g.state === 'ready' ? 'can run' : g.state
    const tail = `${g.group.model || '?'}/${g.group.effort || '?'}`
    const isRight = W - x0 < 200
    const room = isRight ? W - PAD * 2 : W - x0 - PAD
    const fixed = (g.group.id.length + tail.length + word.length + 8) * 5.9
    const title = clip(g.group.title, Math.max(4, Math.floor((room - fixed) / 5.6)))
    labels.push(
      `<text x="${r1(isRight ? W - PAD : x0 - R)}" y="${r1(y - 15)}"${isRight ? ' text-anchor="end"' : ''} font-family="${SANS}" font-size="10.5" paint-order="stroke" stroke="${BACKDROP}" stroke-width="3" stroke-linejoin="round">` +
        `<tspan font-weight="700" fill="${color}">${esc(g.group.id)}</tspan>` +
        `<tspan fill="#cbd5e1"${isDim ? ' fill-opacity=".7"' : ''}> ${esc(title)}</tspan>` +
        `<tspan fill="#8b97ab" font-family="${MONO}" font-size="9"> ${esc(tail)}</tspan>` +
        `<tspan fill="${GROUP_COLOR[g.state]}" font-weight="600" font-size="9.5"> ${GROUP_MARK[g.state]} ${esc(word)}</tspan></text>`,
    )
  }

  const scale = Math.min(1, widthPx / W)
  const width = Math.round(W * scale)
  const height = Math.round(H * scale)
  const source =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${r1(W)} ${H}">` +
    `<rect width="${r1(W)}" height="${H}" rx="8" fill="${BACKDROP}"/>` +
    edges.join('') +
    lines.join('') +
    marks.join('') +
    labels.join('') +
    '</svg>'
  return { source, alt: railAlt(plan, view), width, height }
}

// The map in text, for a surface without drawings: a row per group, its stations set at their columns.
export function railText(view: RailView): { id: string; row: number; text: string }[] {
  const idWidth = Math.max(...view.groups.map(g => g.group.id.length))
  return view.groups.map(g => ({
    id: g.group.id,
    row: g.row,
    text: `${g.group.id.padEnd(idWidth)}  ${'   '.repeat(g.column)}${g.phases.map(p => STATE_MARK[p.state]).join('━━')}`,
  }))
}
