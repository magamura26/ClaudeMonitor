// The run graph drawn in layers, for a narrow pane: a card per group, a row per dependency wave, read top to
// bottom. It is drawn at the pane's own width, never scaled down, so its text keeps its size; a wave with more
// groups than fit takes several rows. Links another link already implies are not drawn.
// An Svg runs no script, so tracing what a card needs and unlocks is done with style rules alone.
import type { RailState } from '../../types'
import type { GroupState, GroupView, RailView } from './railgraph'
import { GROUP_COLOR, GROUP_MARK, railAlt, STATE_COLOR, STATE_MARK } from './railmap'
import { clip } from './style'
import { BACKDROP } from './timeline'
import type { Motion } from './timeline'

// What an Svg element takes at most.
const MAX_SOURCE = 131_072

const MARGIN = 8
const GAP = 8
const LANE = 7
const MIN_CARD = 112
const MAX_CARD = 250
// From this width a card lists its phases by title; a narrower one shows their ids.
const LISTS_AT = 150

const SANS = 'Segoe UI Variable, Segoe UI, system-ui, -apple-system, sans-serif'
const INK = '#f1f5f9'
const INK2 = '#b6c0d1'
const INK3 = '#8b96aa'
const HOT = '#fb923c'

const FILL: Record<GroupState, string> = { done: '#161e27', running: '#2a1d14', failed: '#2a1618', ready: '#15253a', waiting: '#181d28' }
const WORD: Record<GroupState, string> = { done: 'done', running: 'running', failed: 'failed', ready: 'can run now', waiting: 'waiting' }

// How much is drawn: everything, then without the tracing and the tooltips, then the cards' heads alone.
type Detail = 2 | 1 | 0

type Node = { x: number; w: number; row: number; i: number; key: number; up: Node[]; down: Node[]; card?: Card }
type Card = { g: GroupView; direct: string[]; y: number; h: number; body: (x: number, y: number) => string }
type Link = { from: Node; to: Node; chain: Node[] }

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const r1 = (n: number) => Math.round(n * 10) / 10
const mean = (a: number[]) => a.reduce((s, n) => s + n, 0) / a.length

const text = (x: number, y: number, said: string, size: number, fill: string, extra = '') => `<text x="${r1(x)}" y="${r1(y)}" font-size="${size}" fill="${fill}"${extra}>${esc(said)}</text>`

// Words set in lines of at most `chars`; a word longer than a line breaks after a hyphen or where it must.
function wrap(said: string, chars: number, lines: number): string[] {
  const max = Math.max(4, chars)
  const out: string[] = []
  let cur = ''
  for (const word of said.split(/\s+/).filter(Boolean)) {
    let rest = word
    if (cur !== '' && cur.length + 1 + rest.length <= max) {
      cur = `${cur} ${rest}`
      continue
    }
    if (cur !== '') out.push(cur)
    while (rest.length > max) {
      const dash = rest.lastIndexOf('-', max - 1)
      const cut = dash > max / 3 ? dash + 1 : max
      out.push(rest.slice(0, cut))
      rest = rest.slice(cut)
    }
    cur = rest
  }
  if (cur !== '') out.push(cur)
  return out.length <= lines ? out : [...out.slice(0, lines - 1), clip(`${out[lines - 1]!}…`, max)]
}

// How many characters of a size fit a width, in a proportional face.
const fits = (width: number, size: number) => Math.floor(width / (size * 0.56))

// A card's height and drawing at its width.
function card(g: GroupView, direct: string[], w: number, detail: Detail): Pick<Card, 'h' | 'body'> {
  const inner = w - 14
  const isList = w >= LISTS_AT
  const rows: ((x: number, y: number) => string)[] = []
  let h = 7
  const line = (step: number, draw: (x: number, y: number) => string) => {
    h += step
    const at = h
    rows.push((x, y) => draw(x + 7, y + at))
  }

  const color = GROUP_COLOR[g.state]
  const word = `${GROUP_MARK[g.state]} ${WORD[g.state]}`
  line(12, (x, y) => text(x, y, g.group.id, 14, INK, ' font-weight="700"') + (isList ? text(x + inner, y, word, 11, color, ' font-weight="600" text-anchor="end"') : ''))
  if (!isList) line(14, (x, y) => text(x, y, word, 10.5, color, ' font-weight="600"'))
  h += 2
  for (const said of wrap(g.group.title, fits(inner, 12), 4)) line(15, (x, y) => text(x, y, said, 12, INK, ' font-weight="600"'))
  if (detail > 0) {
    for (const said of wrap(`${g.group.model || 'model ?'} · ${g.group.effort || 'effort ?'}`, fits(inner, 10.5), 2)) line(14, (x, y) => text(x, y, said, 10.5, INK3))
    if (g.group.needs.length > 0) for (const said of wrap(`needs ${g.group.needs.join(', ')}`, fits(inner, 10.5), 3)) line(13, (x, y) => text(x, y, said, 10.5, INK2))

    h += 3
    const markOf = (state: RailState) => `<tspan fill="${STATE_COLOR[state]}" font-weight="700">${STATE_MARK[state]}</tspan>`
    if (isList) {
      const idWidth = Math.max(...g.phases.map(p => p.phase.id.length)) * 6 + 6
      for (const p of g.phases) {
        wrap(p.phase.title, fits(inner - 14 - idWidth, 11), 2).forEach((said, i) =>
          line(14, (x, y) => (i === 0 ? `<text x="${r1(x)}" y="${r1(y)}" font-size="11">${markOf(p.state)}</text>` + text(x + 14, y, p.phase.id, 10, INK3) : '') + text(x + 14 + idWidth, y, said, 11, INK2)),
        )
      }
    } else {
      // Marks and ids, flowing.
      const chips: (typeof g.phases)[] = [[]]
      let used = 0
      for (const p of g.phases) {
        const width = (p.phase.id.length + 2) * 6.2 + 6
        if (used + width > inner && used > 0) {
          chips.push([])
          used = 0
        }
        chips[chips.length - 1]!.push(p)
        used += width
      }
      for (const row of chips) line(14, (x, y) => `<text x="${r1(x)}" y="${r1(y)}" font-size="11" fill="${INK2}">${row.map((p, i) => `${i > 0 ? '<tspan dx="7">' : '<tspan>'}${markOf(p.state)} ${esc(p.phase.id)}</tspan>`).join('')}</text>`)
    }
  }
  return { h: h + 8, body: (x, y) => rows.map(draw => draw(x, y)).join('') }
}

// Rows of nodes: a wave per row, or several when it has more groups than fit; a link that passes a row gets a lane in it.
function lay(view: RailView, width: number) {
  const avail = width - MARGIN * 2
  const perRow = Math.max(1, Math.floor((avail + GAP) / (MIN_CARD + GAP)))
  const rows: Node[][] = []
  const waves: { wave: number; count: number; isFirst: boolean }[] = []
  const byId = new Map<string, Node>()
  const node = (row: number, g?: GroupView): Node => {
    const n: Node = { x: 0, w: 0, row, i: 0, key: 0, up: [], down: [] }
    if (g !== undefined) n.card = { g, direct: g.group.needs.filter(id => !g.implied.includes(id)), y: 0, h: 0, body: () => '' }
    rows[row]!.push(n)
    return n
  }
  for (let wave = 0; wave < view.layers; wave++) {
    const groups = view.groups.filter(g => g.layer === wave)
    for (let at = 0; at < groups.length; at += perRow) {
      rows.push([])
      waves.push({ wave, count: groups.length, isFirst: at === 0 })
      for (const g of groups.slice(at, at + perRow)) byId.set(g.group.id, node(rows.length - 1, g))
    }
  }

  const links: Link[] = []
  const join = (a: Node, b: Node) => {
    if (a.down.includes(b)) return
    a.down.push(b)
    b.up.push(a)
  }
  for (const [id, from] of byId) {
    const kids = [...byId.values()].filter(n => n.card!.direct.includes(id)).sort((a, b) => a.row - b.row)
    // One lane per source, shared by all it unlocks.
    const lane = [from]
    for (const to of kids) {
      while (lane.length < to.row - from.row) {
        const d = node(from.row + lane.length)
        join(lane[lane.length - 1]!, d)
        lane.push(d)
      }
      const chain = lane.slice(0, to.row - from.row)
      join(chain[chain.length - 1]!, to)
      links.push({ from, to, chain: [...chain, to] })
    }
  }
  return { rows, waves, links, byId }
}

// Each row ordered to cross as few links as possible, then set near its neighbours inside the width.
function place(rows: Node[][], width: number) {
  const index = () => rows.forEach(row => row.forEach((n, i) => (n.i = i)))
  const crossings = () => {
    let count = 0
    for (const row of rows) {
      const ends = row.flatMap(a => a.down.map(b => [a.i, b.i] as const))
      for (let i = 0; i < ends.length; i++) for (let j = i + 1; j < ends.length; j++) if ((ends[i]![0] - ends[j]![0]) * (ends[i]![1] - ends[j]![1]) < 0) count++
    }
    return count
  }
  const sweep = (times: number, visit: (row: Node[], near: (n: Node) => Node[]) => void, after?: () => void) => {
    for (let it = 0; it < times; it++) {
      const isDown = it % 2 === 0
      for (const row of isDown ? rows : [...rows].reverse()) visit(row, n => (isDown ? n.up : n.down))
      after?.()
    }
  }

  index()
  let best = rows.map(row => [...row])
  let low = crossings()
  sweep(
    24,
    (row, near) => {
      for (const n of row) n.key = near(n).length > 0 ? mean(near(n).map(m => m.i)) : n.i
      row.sort((a, b) => a.key - b.key)
      row.forEach((n, i) => (n.i = i))
    },
    () => {
      const count = crossings()
      if (count >= low) return
      low = count
      best = rows.map(row => [...row])
    },
  )
  best.forEach((row, i) => (rows[i] = row))

  // Widths: the lanes of a row share at most a third of it, the cards the rest.
  const avail = width - MARGIN * 2
  for (const row of rows) {
    const cards = row.filter(n => n.card !== undefined)
    const lanes = row.length - cards.length
    const step = lanes === 0 ? 0 : Math.min(LANE, (avail * 0.34) / lanes)
    const w = cards.length === 0 ? 0 : Math.min(MAX_CARD, Math.floor((avail - lanes * step - (cards.length - 1) * GAP) / cards.length))
    for (const n of row) n.w = n.card !== undefined ? w : step
  }

  const gap = (a: Node, b: Node) => (a.w + b.w) / 2 + (a.card !== undefined && b.card !== undefined ? GAP : 0)
  const inside = (row: Node[]) => {
    row.forEach((n, i) => (n.x = Math.max(n.x, i === 0 ? MARGIN + n.w / 2 : row[i - 1]!.x + gap(row[i - 1]!, n))))
    for (let i = row.length - 1; i >= 0; i--) {
      const n = row[i]!
      n.x = Math.min(n.x, i === row.length - 1 ? width - MARGIN - n.w / 2 : row[i + 1]!.x - gap(n, row[i + 1]!))
    }
  }
  // Nearest to where each wants to be, without overlap (pool adjacent violators).
  const settle = (row: Node[], want: number[]) => {
    const blocks: { sum: number; weight: number; count: number }[] = []
    let off = 0
    row.forEach((n, i) => {
      off += i > 0 ? gap(row[i - 1]!, n) : 0
      const weight = n.card === undefined ? 2 : 1
      let block = { sum: (want[i]! - off) * weight, weight, count: 1 }
      while (blocks.length > 0 && blocks[blocks.length - 1]!.sum / blocks[blocks.length - 1]!.weight > block.sum / block.weight) {
        const p = blocks.pop()!
        block = { sum: p.sum + block.sum, weight: p.weight + block.weight, count: p.count + block.count }
      }
      blocks.push(block)
    })
    let i = 0
    off = 0
    for (const block of blocks) {
      for (let k = 0; k < block.count; k++, i++) {
        off += i > 0 ? gap(row[i - 1]!, row[i]!) : 0
        row[i]!.x = block.sum / block.weight + off
      }
    }
    inside(row)
  }
  for (const row of rows) settle(row, row.map(() => width / 2))
  sweep(40, (row, near) =>
    settle(
      row,
      row.map(n => (near(n).length > 0 ? mean(near(n).map(m => m.x)) : n.x)),
    ),
  )
}

// The longest run of unfinished groups: what still has to happen one after another.
function openChain(byId: Map<string, Node>, links: Link[]): Node[] {
  const isOpen = (n: Node) => n.card!.g.state !== 'done'
  const memo = new Map<Node, Node[]>()
  const tail = (n: Node): Node[] => {
    const known = memo.get(n)
    if (known !== undefined) return known
    const next = links
      .filter(l => l.from === n && isOpen(l.to))
      .map(l => tail(l.to))
      .sort((a, b) => b.length - a.length)[0]
    const chain = [n, ...(next ?? [])]
    memo.set(n, chain)
    return chain
  }
  return [...byId.values()].filter(isOpen).map(tail).sort((a, b) => b.length - a.length)[0] ?? []
}

// Pointing at a card leaves lit what it needs and what it unlocks, however far; every other card and line fades.
function tracing(byId: Map<string, Node>, links: Link[]) {
  const classes = new Map<Node | Link, string[]>()
  const rules = ['.n text{pointer-events:none}', 'svg:has(.c:hover) :is(.n,.e){opacity:.14}']
  // Rules name a card by a class with its number: nothing the plan says goes into the style block,
  // and the app removes data attributes from a drawing, so a rule cannot lean on one.
  Array.from(byId.values()).forEach((start, k) => {
    const lit = new Set<Node | Link>([start])
    for (const [near, far] of [['to', 'from'], ['from', 'to']] as const) {
      const queue = [start]
      for (let n = queue.pop(); n !== undefined; n = queue.pop()) {
        for (const l of links) {
          if (l[near] !== n) continue
          lit.add(l)
          if (lit.has(l[far])) continue
          lit.add(l[far])
          queue.push(l[far])
        }
      }
    }
    for (const item of lit) classes.set(item, [...(classes.get(item) ?? []), `k${k}`])
    rules.push(`svg:has(.c${k}:hover) .k${k}{opacity:1}`)
  })
  return { style: `<style>${rules.join('')}</style>`, classOf: (item: Node | Link) => ` ${(classes.get(item) ?? []).join(' ')}` }
}

function draw(plan: string, view: RailView, width: number, motion: Motion, detail: Detail) {
  const { rows, waves, links, byId } = lay(view, width)
  place(rows, width)
  for (const n of byId.values()) Object.assign(n.card!, card(n.card!.g, n.card!.direct, n.w, detail))

  const chain = openChain(byId, links)
  const isHot = (l: Link) => chain.includes(l.from) && chain[chain.indexOf(l.from) + 1] === l.to
  const trace = detail === 2 ? tracing(byId, links) : { style: '', classOf: () => '' }

  const head: string[] = []
  let y = 4
  const widest = Math.max(...waves.map(w => w.count))
  const needs = view.groups.reduce((n, g) => n + g.group.needs.length, 0)
  for (const said of wrap(`${view.groups.length} groups · ${needs} links · ${view.layers} waves · widest ${widest}`, fits(width - MARGIN * 2, 11.5), 2)) head.push(text(MARGIN, (y += 15), said, 11.5, INK2))
  if (chain.length > 1) for (const said of wrap(`longest open chain: ${chain.map(n => n.card!.g.group.id).join(' → ')}`, fits(width - MARGIN * 2, 11.5), 3)) head.push(text(MARGIN, (y += 15), said, 11.5, HOT, ' font-weight="600"'))
  y += 8

  const bands: { top: number; bottom: number }[] = []
  const labels: string[] = []
  rows.forEach((row, i) => {
    const { wave, count, isFirst } = waves[i]!
    y += isFirst ? 36 : 22
    if (isFirst) {
      const said = count === 1 ? '' : ` · ${count} in parallel`
      labels.push(
        `<text x="${MARGIN}" y="${r1(y - 8)}" font-size="11" paint-order="stroke" stroke="${BACKDROP}" stroke-width="4" stroke-linejoin="round"><tspan font-weight="700" fill="${INK}">Wave ${wave + 1}</tspan><tspan fill="${INK3}">${said}</tspan></text>`,
      )
    }
    const h = Math.max(0, ...row.map(n => n.card?.h ?? 0))
    for (const n of row) if (n.card !== undefined) n.card.y = y
    bands.push({ top: y, bottom: y + h })
    y += h
  })
  const height = Math.ceil(y + MARGIN)

  const lines = links.map(l => {
    // Ends that arrive at one card are spread along its top edge, in the order they come.
    const into = links.filter(o => o.to === l.to).sort((a, b) => a.chain[a.chain.length - 2]!.x - b.chain[b.chain.length - 2]!.x)
    const endX = l.to.x + (into.indexOf(l) - (into.length - 1) / 2) * Math.min(14, (l.to.w - 20) / into.length)
    let px = l.from.x
    let d = `M${r1(px)} ${r1(l.from.card!.y + l.from.card!.h)}`
    for (let i = 1; i < l.chain.length; i++) {
      const n = l.chain[i]!
      const leave = bands[n.row - 1]!.bottom
      const top = bands[n.row]!.top
      const nx = n === l.to ? endX : n.x
      const mid = (leave + top) / 2
      d += `V${r1(leave)}C${r1(px)} ${r1(mid)} ${r1(nx)} ${r1(mid)} ${r1(nx)} ${r1(top)}`
      px = nx
    }
    const hot = isHot(l)
    const isMet = l.from.card!.g.state === 'done'
    const color = hot ? HOT : isMet ? '#64748b' : '#94a3b8'
    const top = bands[l.to.row]!.top
    return {
      hot,
      s:
        `<g class="e${trace.classOf(l)}" data-a="${esc(l.from.card!.g.group.id)}" data-b="${esc(l.to.card!.g.group.id)}">` +
        `<path d="${d}" fill="none" stroke="${color}" stroke-width="${hot ? 2.5 : 1.4}"${!hot && !isMet ? ' stroke-dasharray="4 3"' : ''}/>` +
        `<path d="M${r1(endX - 3.5)} ${r1(top - 6)}L${r1(endX)} ${r1(top)}L${r1(endX + 3.5)} ${r1(top - 6)}Z" fill="${color}"/></g>`,
    }
  })

  const cards = Array.from(byId.values(), (n, k) => {
    const { g, y: cy, h, body } = n.card!
    const x = r1(n.x - n.w / 2)
    const stroke = GROUP_COLOR[g.state]
    const pulse = g.state === 'running' && motion !== 'off' ? '<animate attributeName="stroke-opacity" values="1;.3;1" dur="1.8s" repeatCount="indefinite"/>' : ''
    const said = `${g.group.id}: ${g.group.title}${g.group.needs.length > 0 ? ` — needs ${g.group.needs.join(', ')}` : ''}`
    const phases = g.phases.map(p => `${STATE_MARK[p.state]} ${p.phase.id} ${p.phase.title}${p.isUnrecorded === true ? ' (not recorded)' : ''}`)
    return (
      `<g class="n${trace.classOf(n)}">` +
      (detail === 2 ? `<title>${esc([said, ...phases].join('\n'))}</title>` : '') +
      `<rect class="c c${k}" data-id="${esc(g.group.id)}" x="${x}" y="${r1(cy)}" width="${n.w}" height="${h}" rx="7" fill="${FILL[g.state]}" stroke="${stroke}" stroke-width="${g.state === 'done' || g.state === 'waiting' ? 1 : 2}"${g.state === 'done' ? ' stroke-opacity=".6"' : ''}${g.state === 'waiting' ? ' stroke-dasharray="5 4"' : ''}>${pulse}</rect>` +
      body(x, cy) +
      '</g>'
    )
  })

  const source =
    `<svg xmlns="http://www.w3.org/2000/svg" data-view="layered" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="${SANS}">` +
    trace.style +
    `<rect width="${width}" height="${height}" rx="8" fill="${BACKDROP}"/>` +
    head.join('') +
    lines.sort((a, b) => Number(a.hot) - Number(b.hot)).map(l => l.s).join('') +
    labels.join('') +
    cards.join('') +
    '</svg>'
  return { source, alt: railAlt(plan, view), width, height }
}

// The layered map at a pane's width. A very large plan drops detail until it fits what an Svg takes.
export function railLayered(plan: string, view: RailView, widthPx: number, motion: Motion = 'full'): { source: string; alt: string; width: number; height: number } {
  const width = Math.round(widthPx)
  let map = draw(plan, view, width, motion, 2)
  if (map.source.length > MAX_SOURCE) map = draw(plan, view, width, motion, 1)
  if (map.source.length > MAX_SOURCE) map = draw(plan, view, width, motion, 0)
  return map
}
