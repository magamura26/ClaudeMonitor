// One card of the layered railmap: its tone, badge, times, wrapped text and drawing. A card is measured and drawn
// from the same lines, in its own coordinates; where it stands is the layout's affair (raillayers.ts).
import type { RailState } from '../../types'
import type { GroupView, RailView } from './railgraph'

export const INSET_SMALL = 140
export const INSET_LARGE = 174

export const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
export const r1 = (n: number) => Math.round(n * 10) / 10

// The most of one string a card sets: a plan is read as it comes, and no drawing may stall on it.
const MAX_ID = 24
const MAX_TEXT = 400
const MAX_NEEDS = 2000
const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s)
export const clipId = (s: string) => clip(s, MAX_ID)

// --- Text measured as Arial sets it: advance widths in thousandths of the size, from the space on. ---

const REGULAR = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
]
const BOLD = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611,
  975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556,
  333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
]

export function textWidth(said: string, size: number, isBold: boolean): number {
  const table = isBold ? BOLD : REGULAR
  let sum = 0
  for (const c of said) {
    const code = c.codePointAt(0)!
    sum += table[code - 32] ?? (code >= 0x2e80 ? 1000 : 750)
  }
  return (sum * size) / 1000
}

// Words set in lines no wider than `max`; a word wider than a line breaks after a hyphen or where it must.
export function wrapText(said: string, size: number, isBold: boolean, max: number): string[] {
  const fits = (s: string) => textWidth(s, size, isBold) <= max
  const out: string[] = []
  let cur = ''
  for (const word of said.split(/\s+/).filter(Boolean)) {
    if (cur !== '' && fits(`${cur} ${word}`)) {
      cur = `${cur} ${word}`
      continue
    }
    if (cur !== '') out.push(cur)
    let rest = [...word]
    while (rest.length > 1 && !fits(rest.join(''))) {
      let n = 1
      while (n < rest.length && fits(rest.slice(0, n + 1).join(''))) n++
      const dash = rest.lastIndexOf('-', n - 1)
      const cut = dash > n / 3 ? dash + 1 : n
      out.push(rest.slice(0, cut).join(''))
      rest = rest.slice(cut)
    }
    cur = rest.join('')
  }
  if (cur !== '') out.push(cur)
  return out
}

// --- Tones. ---

export type Tone = 'running' | 'direct' | 'two' | 'ready' | 'other' | 'failed'

type Palette = { face: string; edge: string; ink: string; soft: string; id: string; idInk: string; panel: string; done: string; needs: string }

export const PALETTE: Record<Tone, Palette> = {
  running: { face: '#073e89', edge: '#59baff', ink: '#ffffff', soft: '#c2e4ff', id: '#60deff', idInk: '#05223e', panel: '#092f66', done: '#80f5c2', needs: '#60deff' },
  direct: { face: '#0d3156', edge: '#4d94cc', ink: '#f2faff', soft: '#b9d8f6', id: '#83ceff', idInk: '#091e37', panel: '#0a2747', done: '#6ce7b9', needs: '#ffe495' },
  two: { face: '#102640', edge: '#365c86', ink: '#dbedff', soft: '#b0c9e6', id: '#88bce8', idInk: '#071e35', panel: '#091f36', done: '#83d6be', needs: '#ffe495' },
  ready: { face: '#0b2335', edge: '#399d9e', ink: '#e2f5ff', soft: '#afcde2', id: '#61e6d7', idInk: '#0a2a3c', panel: '#0a1e2e', done: '#7edec4', needs: '#afcde2' },
  other: { face: '#131e2d', edge: '#344459', ink: '#d7e3ef', soft: '#a2b7ce', id: '#a4bed9', idInk: '#102137', panel: '#0e1928', done: '#85c7b5', needs: '#a2b7ce' },
  failed: { face: '#2a1618', edge: '#ef4444', ink: '#ffe2e2', soft: '#e0b4b4', id: '#ff8f8f', idInk: '#2a0d0d', panel: '#1e0f11', done: '#85c7b5', needs: '#e0b4b4' },
}

const BAD = '#ff8f8f'

// Each group's tone. A finished group is toned by the shortest way down to any running one, over every declared need.
export function tonesOf(view: RailView): Map<string, Tone> {
  const byId = new Map(view.groups.map(g => [g.group.id, g]))
  const isRunning = (g: GroupView) => g.phases.some(p => p.state === 'running')
  let at = view.groups.filter(isRunning)
  const away = new Map<string, number>(at.map(g => [g.group.id, 0]))
  for (let step = 1; step <= 2; step++) {
    at = at.flatMap(g => g.group.needs.filter(id => !away.has(id)).map(id => (away.set(id, step), byId.get(id)!)))
  }
  return new Map(
    view.groups.map((g): [string, Tone] => {
      if (g.state === 'failed') return [g.group.id, 'failed']
      if (g.state === 'running') return [g.group.id, 'running']
      if (g.state === 'ready') return [g.group.id, 'ready']
      const d = g.state === 'done' ? away.get(g.group.id) : undefined
      return [g.group.id, d === 1 ? 'direct' : d === 2 ? 'two' : 'other']
    }),
  )
}

// --- The model and effort badge: what was set, never a guess. ---

const MODEL: Record<string, [string, string]> = { opus: ['O', '#88ddff'], sonnet: ['S', '#ffc583'], fable: ['F', '#ffc0df'], haiku: ['H', '#b6f0a2'] }
const EFFORT: Record<string, string> = { low: 'LOW', medium: 'MED', high: 'HIG', xhigh: 'XTR', max: 'MAX', ultracode: 'ULTRACODE' }

export function badgeOf(model: string, effort: string): { initial: string; color: string; code: string; title: string } {
  const known = Object.hasOwn(MODEL, model) ? MODEL[model] : undefined
  const [initial, color] = known ?? ['?', '#a2b7ce']
  const name = known !== undefined ? model[0]!.toUpperCase() + model.slice(1) : clip(model, MAX_ID) || 'model ?'
  return { initial, color, code: (Object.hasOwn(EFFORT, effort) ? EFFORT[effort] : undefined) ?? '?', title: `${name} · ${clip(effort, MAX_ID) || 'effort ?'}` }
}

// --- Times. ---

export type Timing = { start: string; end: string; duration: string }

type Stamp = { at: number; iso: string }
const stamp = (iso: string | undefined): Stamp | undefined => {
  const at = iso === undefined ? Number.NaN : Date.parse(iso)
  return iso !== undefined && /^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(iso) && Number.isFinite(at) ? { at, iso } : undefined
}
const two = (n: number) => String(n).padStart(2, '0')
// The clock time as the file writes it, in its own offset; a UTC stamp is read on this machine's clock.
const clock = ({ iso, at }: Stamp) => (/z$/i.test(iso) ? `${two(new Date(at).getHours())}:${two(new Date(at).getMinutes())}` : iso.slice(11, 16))

// A group's first start and last end, and the time from one to the other. `…`: not there yet. `?`: not recorded.
export function timingOf(g: GroupView): Timing {
  const stamps = (key: 'started' | 'ended') => g.phases.map(p => stamp(p.row?.[key])).filter((s): s is Stamp => s !== undefined).sort((a, b) => a.at - b.at)
  const from = stamps('started')[0]
  const isOver = g.state === 'done'
  const hasRun = g.phases.some(p => p.state === 'done' || p.state === 'failed' || Boolean(p.row?.started))
  const to = isOver ? stamps('ended').pop() : undefined
  const minutes = from !== undefined && to !== undefined && to.at >= from.at ? Math.round((to.at - from.at) / 60_000) : undefined
  return {
    start: from !== undefined ? clock(from) : hasRun || isOver ? '?' : '…',
    end: !isOver ? '…' : to !== undefined ? clock(to) : '?',
    duration: !isOver ? '…' : minutes !== undefined ? `${two(Math.floor(minutes / 60))}:${two(minutes % 60)}` : '?',
  }
}

// --- Styles: each text look is one short class, made as it is used. ---

export class Sheet {
  private readonly seen = new Map<string, string>()

  text(size: number, fill: string, isBold = true, anchor = ''): string {
    const rule = `font-size:${size}px;${isBold ? 'font-weight:700;' : ''}fill:${fill}${anchor === '' ? '' : `;text-anchor:${anchor}`}`
    let name = this.seen.get(rule)
    if (name === undefined) this.seen.set(rule, (name = `f${this.seen.size}`))
    return name
  }

  css(): string {
    return [...this.seen].map(([rule, name]) => `.${name}{${rule}}`).join('')
  }
}

export const word = (x: number, y: number, said: string, cls: string) => `<text x="${r1(x)}" y="${r1(y)}" class="${cls}">${esc(said)}</text>`

// --- The card. ---

const STATUS = { done: 'DONE', running: 'RUNNING', failed: 'FAILED', ready: 'READY', waiting: 'WAITING' } as const

// The header's measures at a card's width.
function header(g: GroupView, w: number) {
  const small = w < INSET_SMALL
  const large = w >= INSET_LARGE
  const left = small ? 6 : 7
  const id = Math.max(small ? 22 : 30, Math.ceil(textWidth(clipId(g.group.id), 13, true)) + (small ? 4 : 6))
  const gap = small ? 3 : 6
  const badge = badgeOf(g.group.model, g.group.effort)
  // The model's half holds one letter; the effort's is as wide as its word, set smaller where room is short.
  const half = small ? 13 : large ? 22 : 20
  const initialSize = small ? 10.5 : large ? 12 : 11.5
  const codeSize = small ? 8 : badge.code.length > 3 ? 9.5 : large ? 11 : 10.5
  const right = Math.max(small ? 22 : half, Math.ceil(textWidth(badge.code, codeSize, true)) + (small ? 4 : large ? 8 : 6))
  const state = g.state
  const size = state === 'running' ? 11 : large ? 10.5 : 10
  const pad = small ? 5 : 8
  const said = textWidth(STATUS[state], size, true)
  // Between the badge and the status: clear space, then the status's mark.
  const need = left + id + gap + half + right + (small ? 2 : 4) + 13 + said + pad
  return { small, large, left, id, gap, badge, half, right, initialSize, codeSize, state, size, pad, said, need }
}

// The narrowest a card of this width's kind may be for its status to clear its badge.
export const headerNeed = (g: GroupView, w: number) => Math.ceil(header(g, w).need)

// The mark of a state, its left end at `x`, its middle at `y`.
function mark(state: GroupView['state'] | RailState, x: number, y: number, color: string): string {
  if (state === 'done') return `<path d="M${r1(x)} ${r1(y)}l2.7 2.8 5-6" fill="none" stroke="${color}" stroke-width="1.8"/>`
  if (state === 'ready' || state === 'running') return `<path d="M${r1(x + 1)} ${r1(y - 4)}l7 4-7 4Z" fill="${color}"/>`
  if (state === 'failed') return `<path d="M${r1(x)} ${r1(y - 3.5)}l7 7m0-7l-7 7" fill="none" stroke="${color}" stroke-width="1.8"/>`
  if (state === 'skipped') return `<path d="M${r1(x)} ${r1(y)}h8" fill="none" stroke="${color}" stroke-width="1.8"/>`
  return `<circle cx="${r1(x + 4)}" cy="${r1(y)}" r="3.5" fill="none" stroke="${color}" stroke-width="1.3"/>`
}

export type CardOptions = { tone: Tone; sheet: Sheet; isAnimated: boolean; hasTitle: boolean; isHeadOnly: boolean }

// A card's height and face at its width.
export function cardFace(g: GroupView, w: number, o: CardOptions): { h: number; face: string } {
  const c = PALETTE[o.tone]
  const { sheet } = o
  const at = header(g, w)
  const { left, id, badge, half, right, small, large } = at
  // A card too narrow for both on one line, even alone on its row, sets the status on a line of its own.
  const drop = at.need > w ? 21 : 0
  const out: string[] = []

  const badgeX = left + id + at.gap
  out.push(
    `<rect x="${left}" y="6" width="${id}" height="19" fill="${c.id}" rx="4"/>`,
    word(left + id / 2, 20, clipId(g.group.id), sheet.text(13, c.idInk, true, 'middle')),
    `<g transform="translate(${badgeX} 6)">${o.hasTitle ? `<title>${esc(badge.title)}</title>` : ''}<rect width="${half + right}" height="19" fill="${badge.color}" rx="4"/>`,
    `<path fill="#081a2e" d="M${half} 1H${half + right - 4}q3 0 3 3v11q0 3-3 3H${half}Z"/>`,
    word(half / 2, 13.4, badge.initial, sheet.text(at.initialSize, '#081a2e', true, 'middle')),
    word(half + (right - 1) / 2, small ? 12.8 : 13.4, badge.code, sheet.text(at.codeSize, badge.color, true, 'middle')),
    o.hasTitle ? `<rect width="${half + right}" height="19" fill="transparent" rx="4"/></g>` : '</g>',
  )

  const end = w - at.pad
  const start = end - at.said
  const color = at.state === 'running' ? '#ff0000' : at.state === 'done' ? c.done : at.state === 'failed' ? BAD : at.state === 'ready' ? c.id : c.soft
  if (at.state === 'running') out.push(`<circle cx="${r1(start - 8.7)}" cy="${16 + drop}" r="3.8" fill="#ff0000"${o.isAnimated ? ' class="rdot"' : ''}/>`)
  else out.push(mark(at.state === 'waiting' ? 'pending' : at.state, start - (at.state === 'waiting' ? 12.5 : 12.7), drop + (at.state === 'done' && !large ? 15.5 : 16), color))
  out.push(word(end, drop + (large || at.state === 'running' ? 19.5 : 19), STATUS[at.state], sheet.text(at.size, color, true, 'end')))

  // Each block's baselines run on from the one above.
  let y = 38 + drop
  const needs = g.group.needs.length > 0 ? clip(`Needs ${g.group.needs.map(clipId).join(', ')}`, MAX_NEEDS) : 'Needs —'
  wrapText(needs, 10.5, true, w - 16).forEach((said, i) => {
    y += i > 0 ? 13 : 0
    out.push(word(8, y, said, sheet.text(10.5, c.needs)))
  })
  const titleSize = large ? 13 : 12
  wrapText(clip(g.group.title, MAX_TEXT), titleSize, true, w - 16).forEach((said, i) => {
    y += i > 0 ? 15 : 16
    out.push(word(8, y, said, sheet.text(titleSize, c.ink)))
  })
  if (o.isHeadOnly) return { h: y + 10, face: faceOf(g, w, y + 10, c, o.tone, out) }

  const idSize = large ? 10.5 : 10
  const nameSize = large ? 11 : 10.5
  const idRight = Math.max(35, Math.ceil(17 + Math.max(...g.phases.map(p => textWidth(clipId(p.phase.id), idSize, true)))))
  const nameX = idRight + 4
  g.phases.forEach((p, n) => {
    y += n === 0 ? 20 : 17
    const isRunning = p.state === 'running'
    const lines = wrapText(clip(p.phase.title, MAX_TEXT), nameSize, isRunning, w - nameX - 14)
    if (lines.length === 0) lines.push('')
    const tint = p.state === 'done' ? c.done : p.state === 'failed' ? BAD : isRunning ? '#17253f' : c.soft
    if (isRunning) out.push(`<rect x="6" y="${y - 13}" width="${w - 12}" height="${18 + (lines.length - 1) * 13}" fill="#ffea81" rx="4"/>`)
    out.push(mark(p.state, 9, y - 4, tint), word(idRight, y, clipId(p.phase.id), sheet.text(idSize, tint, true, 'end')))
    lines.forEach((said, i) => {
      y += i > 0 ? 13 : 0
      const cls = sheet.text(nameSize, tint, isRunning)
      out.push(word(nameX, y, said, isRunning && o.isAnimated ? `${cls} phase` : cls))
    })
  })

  const time = timingOf(g)
  const inset = small ? 4 : 6
  const top = y + 9
  const tall = large ? 39 : 35
  const panel = w - inset * 2
  out.push(`<rect x="${inset}" y="${top}" width="${panel}" height="${tall}" fill="${c.panel}" rx="6"/>`)
  const label = small ? 8 : large ? 9.5 : 8.5
  const value = small ? 11 : large ? 13 : 12
  const columns = large ? [0.17, 0.48, 0.805] : [0.157, 0.455, 0.785]
  ;([['START', time.start], ['END', time.end], ['DURATION', time.duration]] as const).forEach(([name, said], i) => {
    const x = inset + Math.round(panel * columns[i]!)
    out.push(word(x, top + (large ? 14 : 13), name, sheet.text(label, c.soft, true, 'middle')), word(x, top + (large ? 30 : 27), said, sheet.text(value, c.ink, true, 'middle')))
  })
  const h = top + tall + inset
  return { h, face: faceOf(g, w, h, c, o.tone, out) }
}

function faceOf(g: GroupView, w: number, h: number, c: Palette, tone: Tone, inner: string[]): string {
  return `<rect data-id="${esc(clipId(g.group.id))}" width="${w}" height="${h}" rx="7" fill="${c.face}" stroke="${c.edge}" stroke-width="${tone === 'running' ? 2.4 : tone === 'failed' ? 2 : 1}"/>${inner.join('')}`
}
