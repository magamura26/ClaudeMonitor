// The run graph drawn in layers, for a narrow pane: a card per group, a row per dependency wave, read top to
// bottom. It is drawn at the pane's own width, never scaled down, so its text keeps its size; a wave with more
// groups than fit takes several rows. Links another link already implies are not drawn.
// An Svg runs no script, so tracing what a card needs and unlocks, and enlarging one, are done with style rules alone.
import { cardFace, clipId, esc, headerNeed, r1, Sheet, tonesOf, word } from './railcard'
import type { Tone } from './railcard'
import type { GroupView, RailView } from './railgraph'
import { railAlt } from './railmap'
import type { Motion } from './timeline'

export const RAIL_CANVAS = '#09111d'

// What an Svg element takes at most.
const MAX_SOURCE = 131_072

// No card head and no phase row is drawn in fewer characters than these.
const CARD_FLOOR = 400
const PHASE_FLOOR = 100

const MARGIN = 17
const GAP = 8
const MIN_CARD = 118
const MAX_CARD = 280
const ZOOM = 1.8
const HOT = '#ffa45c'

// How much is drawn when a plan is too large for all of it: first the movement goes, then the tracing, then the
// enlarged copies, and only then anything a card says beyond its head.
type Plan = { isAnimated: boolean; isTraced: boolean; isZoomed: boolean; isHeadOnly: boolean }

type Card = { g: GroupView; k: number; tone: Tone; direct: string[]; row: number; x: number; y: number; w: number; h: number; face: string }
type Link = { from: Card; to: Card }
type Row = { wave: number; isFirst: boolean; count: number; isRunning: boolean; cards: Card[] }

// Each wave's groups ordered to cross as few links as possible. A link that passes a wave holds a place in it, so
// the order is settled with every line in view.
function ordered(view: RailView): GroupView[][] {
  type Node = { g?: GroupView; i: number; key: number; up: Node[]; down: Node[] }
  const waves: Node[][] = Array.from({ length: view.layers }, () => [])
  const add = (wave: number, g?: GroupView) => {
    const n: Node = { i: 0, key: 0, up: [], down: [], ...(g !== undefined ? { g } : {}) }
    waves[wave]!.push(n)
    return n
  }
  const join = (a: Node, b: Node) => {
    if (a.down.includes(b)) return
    a.down.push(b)
    b.up.push(a)
  }
  const nodes = view.groups.map(g => [g, add(g.layer, g)] as const)
  for (const [from, start] of nodes) {
    const lane = [start]
    for (const [to, end] of nodes) {
      if (!to.group.needs.includes(from.group.id) || to.implied.includes(from.group.id)) continue
      while (lane.length < to.layer - from.layer) {
        const d = add(from.layer + lane.length)
        join(lane[lane.length - 1]!, d)
        lane.push(d)
      }
      join(lane[to.layer - from.layer - 1]!, end)
    }
  }

  const index = () => waves.forEach(row => row.forEach((n, i) => (n.i = i)))
  const crossings = () => {
    let count = 0
    for (const row of waves) {
      const ends = row.flatMap(a => a.down.map(b => [a.i, b.i] as const))
      for (let i = 0; i < ends.length; i++) for (let j = i + 1; j < ends.length; j++) if ((ends[i]![0] - ends[j]![0]) * (ends[i]![1] - ends[j]![1]) < 0) count++
    }
    return count
  }
  index()
  let best = waves.map(row => [...row])
  let low = crossings()
  for (let it = 0; it < 24; it++) {
    const isDown = it % 2 === 0
    for (const row of isDown ? waves : [...waves].reverse()) {
      for (const n of row) {
        const near = isDown ? n.up : n.down
        n.key = near.length > 0 ? near.reduce((sum, m) => sum + m.i, 0) / near.length : n.i
      }
      row.sort((a, b) => a.key - b.key)
      row.forEach((n, i) => (n.i = i))
    }
    const count = crossings()
    if (count >= low) continue
    low = count
    best = waves.map(row => [...row])
  }
  return best.map(row => row.flatMap(n => (n.g !== undefined ? [n.g] : [])))
}

const widthOf = (columns: number, avail: number) => Math.min(MAX_CARD, Math.round((avail - (columns - 1) * GAP) / columns))

// A wave's columns: as many as the pane holds and every card's header has room in.
function columnsOf(groups: GroupView[], avail: number): number {
  let columns = Math.min(groups.length, Math.max(1, Math.floor((avail + GAP) / (MIN_CARD + GAP))))
  while (columns > 1 && groups.some(g => headerNeed(g, widthOf(columns, avail)) > widthOf(columns, avail))) columns--
  return columns
}

function lay(view: RailView, width: number, plan: Plan, sheet: Sheet) {
  const tones = tonesOf(view)
  const avail = width - MARGIN * 2
  const rows: Row[] = []
  const cards: Card[] = []
  for (const [wave, groups] of ordered(view).entries()) {
    const columns = columnsOf(groups, avail)
    const w = widthOf(columns, avail)
    for (let at = 0; at < groups.length; at += columns) {
      const part = groups.slice(at, at + columns)
      const left = Math.floor((width - (part.length * w + (part.length - 1) * GAP)) / 2)
      const row: Row = { wave, isFirst: at === 0, count: groups.length, isRunning: groups.some(g => g.state === 'running'), cards: [] }
      part.forEach((g, i) => {
        const tone = tones.get(g.group.id)!
        const made = cardFace(g, w, { tone, sheet, isAnimated: plan.isAnimated, hasTitle: plan.isZoomed, isHeadOnly: plan.isHeadOnly })
        const card: Card = { g, k: cards.length, tone, direct: g.group.needs.filter(id => !g.implied.includes(id)), row: rows.length, x: left + i * (w + GAP), y: 0, w, ...made }
        cards.push(card)
        row.cards.push(card)
      })
      rows.push(row)
    }
  }
  return { rows, cards }
}

// The longest run of unfinished groups: what still has to happen one after another.
function openChain(cards: Card[], links: Link[]): Card[] {
  const isOpen = (c: Card) => c.g.state !== 'done'
  const after = new Map<Card, Card[]>(cards.map(c => [c, []]))
  for (const l of links) if (isOpen(l.to)) after.get(l.from)!.push(l.to)
  const memo = new Map<Card, Card[]>()
  const tail = (c: Card): Card[] => {
    const known = memo.get(c)
    if (known !== undefined) return known
    const next = after.get(c)!.map(tail).sort((a, b) => b.length - a.length)[0]
    const chain = [c, ...(next ?? [])]
    memo.set(c, chain)
    return chain
  }
  return cards.filter(isOpen).map(tail).sort((a, b) => b.length - a.length)[0] ?? []
}

// For each card and link, the cards that light it: those it needs and those it unlocks, however far.
function tracing(cards: Card[], links: Link[]): Map<Card | Link, string[]> {
  const classes = new Map<Card | Link, string[]>()
  const out = new Map<Card, Link[]>(cards.map(c => [c, []]))
  const into = new Map<Card, Link[]>(cards.map(c => [c, []]))
  for (const l of links) {
    out.get(l.from)!.push(l)
    into.get(l.to)!.push(l)
  }
  for (const start of cards) {
    const lit = new Set<Card | Link>([start])
    for (const [next, far] of [[out, 'to'], [into, 'from']] as const) {
      const queue = [start]
      for (let c = queue.pop(); c !== undefined; c = queue.pop()) {
        for (const l of next.get(c)!) {
          lit.add(l)
          if (lit.has(l[far])) continue
          lit.add(l[far])
          queue.push(l[far])
        }
      }
    }
    for (const item of lit) {
      const list = classes.get(item)
      if (list === undefined) classes.set(item, [`k${start.k}`])
      else list.push(`k${start.k}`)
    }
  }
  return classes
}

// A link to the row below is one curve. A longer one runs down a lane in the margin, so it passes behind no card.
function paths(rows: Row[], links: Link[], width: number) {
  const bottom = rows.map(r => Math.max(...r.cards.map(c => c.y + c.h)))
  const top = rows.map(r => r.cards[0]!.y)
  const lanes: { left: [number, number][][]; right: [number, number][][] } = { left: [[], [], [], [], []], right: [[], [], [], [], []] }
  return links.map(({ from, to }) => {
    const sx = r1(from.x + from.w / 2)
    const ex = r1(to.x + to.w / 2)
    const sy = from.y + from.h
    const leave = bottom[from.row]! + 9
    const arrive = top[to.row]! - 9
    if (to.row === from.row + 1) return { d: `M${sx} ${sy}V${leave}C${sx} ${arrive} ${ex} ${leave} ${ex} ${arrive}V${to.y}`, ex, ey: to.y }
    const side = from.x + from.w / 2 < width / 2 ? 'left' : 'right'
    const free = lanes[side].findIndex(used => used.every(([a, b]) => to.row <= a || from.row >= b))
    const lane = free >= 0 ? free : (from.k % lanes[side].length)
    lanes[side][lane]!.push([from.row, to.row])
    const rail = side === 'left' ? 3 + lane * 3 : width - 3 - lane * 3
    return { d: `M${sx} ${sy}V${leave}H${rail}V${arrive}H${ex}V${to.y}`, ex, ey: to.y }
  })
}

// How far a card is enlarged: less where the drawing is too small to hold it at full.
const zoomOf = (c: Card, width: number, height: number) => Math.floor(Math.min(ZOOM, width / c.w, height / c.h) * 100) / 100

// Where the enlarged copy grows from, in percent: its middle, or as near as keeps it inside the drawing.
function origin(at: number, size: number, zoom: number, whole: number): number {
  const grown = size * (zoom - 1)
  if (grown <= 0) return 50
  const least = Math.max(0, ((at + size + grown - whole) / grown) * 100)
  const most = Math.min(100, (at / grown) * 100)
  if (least > 50) return r1(Math.min(100, Math.ceil(least)))
  return most < 50 ? r1(Math.floor(most)) : 50
}

function styles(cards: Card[], plan: Plan, sheet: Sheet, zooms: number[]): string {
  const rules = [sheet.css(), '.n:hover .face>rect:first-child{stroke:#edf9ff;stroke-width:2}', 'text,.e{pointer-events:none}']
  if (plan.isTraced) {
    rules.push('svg:has(.n:hover) :is(.n,.e){opacity:.28}')
    for (const c of cards) rules.push(`svg:has(.z${c.k}:hover) .k${c.k}{opacity:1}`)
    if (cards.some(c => c.tone === 'failed')) rules.push('.n.x{opacity:1!important}')
  }
  if (plan.isZoomed) {
    const tween = plan.isAnimated
    rules.push(
      '.n{cursor:zoom-in}',
      '.pop{--z:1;--hit:none;--alpha:0;transition:none;cursor:default}',
      `.m{pointer-events:var(--hit);opacity:var(--alpha);transform-box:fill-box;transform:scale(var(--z))${tween ? ';transition:transform .25s ease-in-out,opacity .12s .13s' : ''}}`,
    )
    if (tween) rules.push('.pop:hover .m{transition:transform .25s ease-out,opacity 0s}')
    // A press sets the copy; the hover keeps it, by never letting it change back while the pointer stays.
    for (const c of cards) {
      const pop = `.pop.z${c.k}`
      rules.push(
        `svg:has(.z${c.k}:hover) ${pop}{transition:--z 0s 999999s allow-discrete,--alpha 0s 999999s allow-discrete,--hit 0s 999999s allow-discrete}`,
        `svg:has(.z${c.k}:active) ${pop}{--z:${zooms[c.k]};--alpha:1;--hit:auto;transition:none}`,
      )
      if (tween) rules.push(`svg:has(.z${c.k}:active) ${pop} .m{transition:transform .25s ease-out,opacity 0s}`)
    }
  }
  if (plan.isAnimated) {
    rules.push(
      '@keyframes redPulse{0%,100%{fill:#75194e}50%{fill:#ff0000}}.rdot{animation:redPulse 1.4s ease-in-out infinite}',
      '@keyframes breathe{50%{opacity:.42}}.beat{animation:breathe 1.4s ease-in-out infinite}',
      '@keyframes shine{50%{opacity:.72}}.phase{animation:shine 1.4s ease-in-out infinite}',
      '@keyframes flow{to{stroke-dashoffset:-24}}.hot{stroke-dasharray:7 5;animation:flow 1.75s linear infinite}',
      '@media(prefers-reduced-motion:reduce){*{animation:none!important}.m{transition:none!important}}',
    )
  } else rules.push('.hot{stroke-dasharray:7 5}')
  return `<style>${rules.join('')}</style>`
}

const open = (width: number, height: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" data-view="layered" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="Arial, sans-serif" stroke-linejoin="round" stroke-linecap="round">`

function draw(view: RailView, width: number, plan: Plan): { source: string; height: number } {
  const sheet = new Sheet()
  const { rows, cards } = lay(view, width, plan, sheet)

  // Down the page: a wave's label, then its rows.
  const labels: string[] = []
  const halo = (cls: string) => `${cls} halo`
  let y = 0
  for (const row of rows) {
    if (row.isFirst) {
      y += row.wave === 0 ? 16 : 32
      const at = row.isRunning ? MARGIN + 12 : MARGIN + 2
      if (row.isRunning) labels.push(`<circle cx="${MARGIN + 2}" cy="${y - 4}" r="4" fill="#60deff"${plan.isAnimated ? ' class="beat"' : ''}/>`)
      labels.push(word(at, y, `WAVE ${String(row.wave + 1).padStart(2, '0')}`, halo(sheet.text(11, row.isRunning ? '#60deff' : '#9cbbd9'))))
      if (row.count > 1) labels.push(word(width - MARGIN - 2, y, `${row.count} parallel`, halo(sheet.text(11, '#96adc7', false, 'end'))))
      y += 19
    } else y += 22
    for (const c of row.cards) c.y = y
    y += Math.max(...row.cards.map(c => c.h))
  }
  const height = y + MARGIN

  const byId = new Map(cards.map(c => [c.g.group.id, c]))
  const links: Link[] = cards.flatMap(from => cards.filter(to => to.direct.includes(from.g.group.id)).map(to => ({ from, to })))
  const chain = openChain(cards, links)
  const isHot = (l: Link) => chain.includes(l.from) && chain[chain.indexOf(l.from) + 1] === l.to
  const lit = plan.isTraced ? tracing(cards, links) : new Map<Card | Link, string[]>()
  const classOf = (item: Card | Link) => (lit.has(item) ? ` ${lit.get(item)!.join(' ')}` : '')

  const routes = paths(rows, links, width)
  const lines = links.map((l, i) => {
    const hot = isHot(l)
    const isRunningInput = l.to.tone === 'running'
    const isTrail = l.to.tone === 'direct' && l.from.g.state === 'done'
    const [color, stroke] = hot ? [HOT, 2.3] : isRunningInput ? ['#60deff', 2] : isTrail ? ['#548ab5', 1.5] : ['#415a75', 1.2]
    const { d, ex, ey } = routes[i]!
    return {
      rank: hot ? 3 : isRunningInput ? 2 : isTrail ? 1 : 0,
      s:
        `<g class="e${classOf(l)}" data-a="${esc(clipId(l.from.g.group.id))}" data-b="${esc(clipId(l.to.g.group.id))}">` +
        `<path d="${d}" fill="none" stroke="${color}" stroke-width="${stroke}"${hot ? ' class="hot"' : ''}/>` +
        `<path d="M${r1(ex - 3)} ${ey - 5}l3 4 3-4" fill="none" stroke="${color}" stroke-width="1.5"/></g>`,
    }
  })

  const faces = cards.map(c => {
    const failed = c.tone === 'failed' ? ' x' : ''
    return `<g transform="translate(${c.x} ${c.y})"><g class="n z${c.k}${failed}${classOf(c)}"><g class="face" id="rm${c.k}">${c.face}</g></g></g>`
  })
  const zooms = cards.map(c => zoomOf(c, width, height))
  // The copies come last, so an enlarged card lies over its neighbours and takes none of them away.
  const copies = !plan.isZoomed
    ? []
    : cards.map(c => `<g transform="translate(${c.x} ${c.y})"><g class="pop z${c.k}"><g class="m" style="transform-origin:${origin(c.x, c.w, zooms[c.k]!, width)}% ${origin(c.y, c.h, zooms[c.k]!, height)}%"><use href="#rm${c.k}"/></g></g></g>`)

  const body = lines.sort((a, b) => a.rank - b.rank).map(l => l.s).join('') + labels.join('') + faces.join('') + copies.join('')
  // Made after the labels, which add their looks to the sheet.
  const style = styles(cards, plan, sheet, zooms).replace('<style>', `<style>.halo{paint-order:stroke;stroke:${RAIL_CANVAS};stroke-width:4}`)
  return { source: `${open(width, height)}${style}<rect width="${width}" height="${height}" fill="${RAIL_CANVAS}"/>${body}</svg>`, height }
}

// A plan whose barest drawing is still too large: said, rather than cut.
function tooLarge(view: RailView, width: number): { source: string; height: number } {
  const sheet = new Sheet()
  const title = sheet.text(13, '#ffe495')
  const soft = sheet.text(11, '#a2b7ce', false)
  const said = [word(MARGIN, 24, 'Too large to draw', title), word(MARGIN, 44, `${view.groups.length} groups, ${view.total} phases.`, soft), word(MARGIN, 60, 'The list below has every group.', soft)]
  return { source: `${open(width, 76)}<style>${sheet.css()}</style><rect width="${width}" height="76" fill="${RAIL_CANVAS}"/>${said.join('')}</svg>`, height: 76 }
}

// The layered map at a pane's width.
export function railLayered(plan: string, view: RailView, widthPx: number, motion: Motion = 'full'): { source: string; alt: string; width: number; height: number } {
  const width = Math.round(widthPx)
  const full: Plan = { isAnimated: motion !== 'off', isTraced: true, isZoomed: true, isHeadOnly: false }
  const steps: Plan[] = [full, { ...full, isAnimated: false }]
  steps.push({ ...steps[1]!, isTraced: false }, { ...steps[1]!, isTraced: false, isZoomed: false }, { isAnimated: false, isTraced: false, isZoomed: false, isHeadOnly: true })
  // A step that cannot fit is not drawn at all: a very large plan would take seconds over each.
  const heads = view.groups.length * CARD_FLOOR
  const floor = (step: Plan) => heads + (step.isHeadOnly ? 0 : view.total * PHASE_FLOOR)
  let map: { source: string; height: number } | undefined
  for (const step of steps) {
    if (floor(step) > MAX_SOURCE) continue
    map = draw(view, width, step)
    if (map.source.length <= MAX_SOURCE) break
  }
  if (map === undefined || map.source.length > MAX_SOURCE) map = tooLarge(view, width)
  return { source: map.source, height: map.height, alt: railAlt(plan, view), width }
}
