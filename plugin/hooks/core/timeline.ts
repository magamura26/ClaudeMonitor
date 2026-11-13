// The activity timeline: an animated SVG for the desktop, a strip of colored cells for the terminal.
import type { DeckAgent, DeckOp, DeckPlan, Phase } from '../../types'
import { clip, KIND_COLOR, modelColor, PHASE_COLOR, shortModel } from './style'

export type Lane = { id: string; name: string; agent: DeckAgent; ops: readonly DeckOp[] }

export type Hud = {
  phase: Phase
  title: string
  detail: string
  plan: DeckPlan
  counters: string
  // The pieces the compact card lays out on its own.
  label: string
  op?: string
  elapsed: string
  model?: string
  stats: { label: string; value: string }[]
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const r1 = (n: number) => Math.round(n * 10) / 10

const SANS = 'Segoe UI Variable, Segoe UI, system-ui, -apple-system, sans-serif'
const MONO = 'Cascadia Code, JetBrains Mono, ui-monospace, Consolas, monospace'

// How long the drawing keeps sliding on its own after a render, until the next redraw replaces it.
const DRIFT_S = 30

function lanesSvg(lanes: readonly Lane[], now: number, windowMs: number, x0: number, x1: number, y0: number, y1: number, id: string, gutter: number): string {
  const w = x1 - x0
  const pps = w / (windowMs / 1000)
  const n = Math.max(1, lanes.length)
  const gap = n > 1 ? 4 : 0
  const laneH = Math.min(14, (y1 - y0 - gap * (n - 1)) / n)
  const top = y0 + (y1 - y0 - (laneH * n + gap * (n - 1))) / 2
  const xOf = (t: number) => x1 - ((now - t) / windowMs) * w
  const out: string[] = []

  out.push(`<clipPath id="${id}c"><rect x="${r1(x0)}" y="${r1(y0 - 2)}" width="${r1(w)}" height="${r1(y1 - y0 + 4)}" rx="4"/></clipPath>`)
  // Faint ticks every 10 seconds, sliding with the content.
  const ticks: string[] = []
  const first = Math.ceil((now - windowMs) / 10_000) * 10_000
  for (let t = first; t <= now + DRIFT_S * 1000; t += 10_000) {
    ticks.push(`<line x1="${r1(xOf(t))}" x2="${r1(xOf(t))}" y1="${r1(y0)}" y2="${r1(y1)}" stroke="#ffffff" stroke-opacity=".05"/>`)
  }

  const rows = lanes.map((lane, k) => {
    const y = top + k * (laneH + gap)
    const parts: string[] = [`<rect x="${r1(x0)}" y="${r1(y)}" width="${r1(w + DRIFT_S * pps)}" height="${r1(laneH)}" rx="3" fill="#ffffff" fill-opacity=".035"/>`]
    for (const sp of lane.agent.spans ?? []) {
      const end = sp.t1 ?? now
      if (end < now - windowMs || sp.phase === 'tool' || sp.phase === 'idle') continue
      const xa = Math.max(x0 - 4, xOf(sp.t0))
      const xb = xOf(end)
      const op = sp.phase === 'waiting' ? 0.18 : 0.5
      const grow = sp.t1 === undefined ? `<animate attributeName="width" from="${r1(Math.max(1, xb - xa))}" to="${r1(Math.max(1, xb - xa) + DRIFT_S * pps)}" dur="${DRIFT_S}s" fill="freeze"/>` : ''
      parts.push(`<rect x="${r1(xa)}" y="${r1(y + laneH * 0.2)}" width="${r1(Math.max(1, xb - xa))}" height="${r1(laneH * 0.6)}" rx="2" fill="${PHASE_COLOR[sp.phase]}" fill-opacity="${op}">${grow}</rect>`)
    }
    for (const o of lane.ops) {
      const end = o.endedAt ?? now
      if (end < now - windowMs) continue
      const xa = Math.max(x0 - 4, xOf(o.startedAt))
      const width = Math.max(2.5, xOf(end) - xa)
      const color = o.status === 'error' || o.status === 'denied' ? '#f87171' : KIND_COLOR[o.kind]
      const live = o.endedAt === undefined
      const anim = live
        ? `<animate attributeName="width" from="${r1(width)}" to="${r1(width + DRIFT_S * pps)}" dur="${DRIFT_S}s" fill="freeze"/><animate attributeName="fill-opacity" values=".65;1;.65" dur="1.1s" repeatCount="indefinite"/>`
        : ''
      parts.push(`<rect x="${r1(xa)}" y="${r1(y)}" width="${r1(width)}" height="${r1(laneH)}" rx="2.5" fill="${color}" fill-opacity="${live ? 1 : 0.85}"${live ? ` filter="url(#${id}g)"` : ''}><title>${esc(`${o.tool}: ${o.label}`)}</title>${anim}</rect>`)
    }
    return parts.join('')
  })

  // Lane names sit in a gutter left of the tracks, right-aligned against them.
  const labels = lanes.map((lane, k) => {
    const y = top + k * (laneH + gap) + laneH / 2 + 3.2
    const c = modelColor(lane.agent.model)
    return (
      `<rect x="${r1(x0 - 4)}" y="${r1(y + 1)}" width="2" height="${r1(laneH - 2)}" rx="1" fill="${c}"/>` +
      `<text x="${r1(x0 - 9)}" y="${r1(y)}" text-anchor="end" font-family="${MONO}" font-size="${laneH >= 11 ? 9.5 : 8.5}" fill="${c}" fill-opacity=".9">${esc(clip(lane.name, Math.max(4, Math.floor(gutter / 5.6))))}</text>`
    )
  })

  out.push(
    `<g clip-path="url(#${id}c)"><g>${ticks.join('')}${rows.join('')}<animateTransform attributeName="transform" type="translate" from="0 0" to="${r1(-DRIFT_S * pps)} 0" dur="${DRIFT_S}s" fill="freeze"/></g></g>`,
  )
  if (gutter > 0) out.push(labels.join(''))
  // The playhead: now.
  out.push(
    `<line x1="${r1(x1)}" x2="${r1(x1)}" y1="${r1(y0 - 3)}" y2="${r1(y1 + 3)}" stroke="#f8fafc" stroke-width="1.5" filter="url(#${id}g)"><animate attributeName="stroke-opacity" values=".35;1;.35" dur="1.4s" repeatCount="indefinite"/></line>`,
  )
  return out.join('')
}

function planSvg(plan: DeckPlan, phase: Phase, x0: number, x1: number, y: number): string {
  const items = plan.items
  const done = items.filter(i => i.status === 'completed').length
  const current = items.find(i => i.status === 'in_progress')
  const w = x1 - x0
  const out: string[] = []
  out.push(`<text x="${r1(x0)}" y="${r1(y)}" font-family="${SANS}" font-size="9.5" letter-spacing="1.2" fill="#94a3b8">PLAN</text>`)
  out.push(`<text x="${r1(x1)}" y="${r1(y)}" text-anchor="end" font-family="${MONO}" font-size="10.5" fill="#e2e8f0">${done}/${items.length}</text>`)
  const by = y + 7
  const n = items.length
  const g = n > 16 ? 1 : 3
  const pw = (w - g * (n - 1)) / n
  items.forEach((it, k) => {
    const x = x0 + k * (pw + g)
    if (it.status === 'completed') out.push(`<rect x="${r1(x)}" y="${r1(by)}" width="${r1(pw)}" height="6" rx="3" fill="#34d399"/>`)
    else if (it.status === 'in_progress') {
      out.push(
        `<rect x="${r1(x)}" y="${r1(by)}" width="${r1(pw)}" height="6" rx="3" fill="${PHASE_COLOR[phase === 'idle' ? 'writing' : phase]}"><animate attributeName="fill-opacity" values=".45;1;.45" dur="1.3s" repeatCount="indefinite"/></rect>`,
      )
    } else out.push(`<rect x="${r1(x + 0.5)}" y="${r1(by + 0.5)}" width="${r1(Math.max(1, pw - 1))}" height="5" rx="2.5" fill="none" stroke="#ffffff" stroke-opacity=".22"/>`)
  })
  const text = current?.content ?? (done === n ? 'All steps done' : items.find(i => i.status === 'pending')?.content ?? '')
  out.push(`<text x="${r1(x0)}" y="${r1(by + 20)}" font-family="${SANS}" font-size="11" fill="#cbd5e1">${esc(clip(text, Math.floor(w / 5.6)))}</text>`)
  return out.join('')
}

// The band's drawing: the live phase on the left, a lane per working agent, the plan on the right.
export function bandSvg(hud: Hud, lanes: readonly Lane[], now: number, width: number, height = 64, windowMs = 60_000): string {
  const W = Math.round(width)
  const H = height
  // Ids unique per size, so two drawings in one document never borrow each other's clip.
  const id = `ad${W}x${H}`
  const color = PHASE_COLOR[hud.phase]
  const left = Math.min(290, Math.max(170, W * 0.27))
  const hasPlan = hud.plan.items.length > 0
  const right = W < 560 ? 0 : Math.min(250, Math.max(150, W * 0.24))
  const gutter = W >= 520 ? Math.min(96, W * 0.08) : 0
  const x0 = left + 12 + gutter
  const x1 = W - (right > 0 ? right + 20 : 14)

  const busy = hud.phase !== 'idle'
  const ripple = (delay: number) =>
    `<circle cx="24" cy="${H / 2}" r="7" fill="none" stroke="${color}" stroke-width="1.5"><animate attributeName="r" values="7;19" dur="1.8s" begin="${delay}s" repeatCount="indefinite"/><animate attributeName="stroke-opacity" values=".9;0" dur="1.8s" begin="${delay}s" repeatCount="indefinite"/></circle>`

  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`,
    `<defs>`,
    `<linearGradient id="${id}b" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0d1017"/><stop offset="1" stop-color="#151a24"/></linearGradient>`,
    `<linearGradient id="${id}s" x1="0" x2="1"><stop offset="0" stop-color="${color}" stop-opacity="0"/><stop offset=".5" stop-color="${color}" stop-opacity=".55"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient>`,
    `<radialGradient id="${id}o"><stop offset="0" stop-color="#ffffff" stop-opacity=".95"/><stop offset=".35" stop-color="${color}"/><stop offset="1" stop-color="${color}" stop-opacity=".25"/></radialGradient>`,
    `<filter id="${id}g" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="2.2" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>`,
    `</defs>`,
    `<rect x=".5" y=".5" width="${W - 1}" height="${H - 1}" rx="10" fill="url(#${id}b)" stroke="#ffffff" stroke-opacity=".08"/>`,
    // A light that runs along the top edge while work goes on.
    busy
      ? `<rect x="0" y="0" width="${r1(W * 0.3)}" height="1.5" fill="url(#${id}s)"><animate attributeName="x" values="${r1(-W * 0.3)};${W}" dur="2.6s" repeatCount="indefinite"/></rect>`
      : '',
    busy ? ripple(0) + ripple(0.9) : '',
    `<circle cx="24" cy="${H / 2}" r="7" fill="url(#${id}o)" filter="url(#${id}g)">${busy ? `<animate attributeName="r" values="6;7.5;6" dur="1.2s" repeatCount="indefinite"/>` : ''}</circle>`,
    `<text x="46" y="${r1(H / 2 - 4)}" font-family="${SANS}" font-size="13.5" font-weight="600" fill="#f1f5f9">${esc(clip(hud.title, Math.floor((left - 50) / 7.4)))}</text>`,
    `<text x="46" y="${r1(H / 2 + 13)}" font-family="${MONO}" font-size="10" fill="#94a3b8">${esc(clip(hud.detail, Math.floor((left - 50) / 6.1)))}</text>`,
    `<line x1="${r1(left)}" x2="${r1(left)}" y1="12" y2="${H - 12}" stroke="#ffffff" stroke-opacity=".07"/>`,
    lanes.length > 0
      ? lanesSvg(lanes, now, windowMs, x0, x1, 12, H - 12, id, gutter)
      : `<text x="${r1(x0 + 6)}" y="${r1(H / 2 + 4)}" font-family="${SANS}" font-size="11" fill="#64748b">No activity yet</text>`,
  ]
  if (right > 0) {
    parts.push(`<line x1="${r1(W - right - 12)}" x2="${r1(W - right - 12)}" y1="12" y2="${H - 12}" stroke="#ffffff" stroke-opacity=".07"/>`)
    if (hasPlan) parts.push(planSvg(hud.plan, hud.phase, W - right, W - 14, 21))
    else {
      parts.push(`<text x="${r1(W - right)}" y="21" font-family="${SANS}" font-size="9.5" letter-spacing="1.2" fill="#94a3b8">ACTIVITY</text>`)
      parts.push(`<text x="${r1(W - right)}" y="42" font-family="${MONO}" font-size="11" fill="#e2e8f0">${esc(clip(hud.counters, Math.floor(right / 6.4)))}</text>`)
    }
  }
  parts.push('</svg>')
  return parts.join('')
}

// The compact card: three stacked rows, sized for a narrow pane or band.
//   1. status: the phase orb, what it is doing, the elapsed time and the model.
//   2. timeline: one lane per agent, named in its model's color.
//   3. plan: the steps as segments, the current one and the next; with no plan, the counters.
export function cardHeight(hud: Hud, lanes: number): number {
  return 10 + 48 + 12 + 18 + Math.max(1, lanes) * 18 + 12 + (hud.plan.items.length > 0 ? 58 : 44) + 6
}

export function cardSvg(hud: Hud, lanes: readonly Lane[], now: number, width: number, windowMs = 60_000): string {
  const W = Math.round(Math.max(280, width))
  const H = cardHeight(hud, lanes.length)
  const id = `ac${W}x${H}`
  const color = PHASE_COLOR[hud.phase]
  const busy = hud.phase !== 'idle'
  const P = 14
  const parts: string[] = []
  const label = (x: number, y: number, text: string, anchor = 'start') =>
    `<text x="${r1(x)}" y="${r1(y)}" text-anchor="${anchor}" font-family="${SANS}" font-size="9" font-weight="600" letter-spacing="1.3" fill="#64748b">${esc(text)}</text>`
  const rule = (y: number) => `<line x1="${P}" x2="${W - P}" y1="${r1(y)}" y2="${r1(y)}" stroke="#ffffff" stroke-opacity=".07"/>`

  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`,
    `<defs>`,
    `<linearGradient id="${id}b" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#121722"/><stop offset="1" stop-color="#0b0e14"/></linearGradient>`,
    `<linearGradient id="${id}s" x1="0" x2="1"><stop offset="0" stop-color="${color}" stop-opacity="0"/><stop offset=".5" stop-color="${color}" stop-opacity=".6"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient>`,
    `<radialGradient id="${id}o"><stop offset="0" stop-color="#ffffff" stop-opacity=".95"/><stop offset=".35" stop-color="${color}"/><stop offset="1" stop-color="${color}" stop-opacity=".25"/></radialGradient>`,
    `<filter id="${id}g" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="2.2" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>`,
    `</defs>`,
    `<rect x=".5" y=".5" width="${W - 1}" height="${H - 1}" rx="12" fill="url(#${id}b)" stroke="#ffffff" stroke-opacity=".09"/>`,
    busy ? `<rect x="0" y="0" width="${r1(W * 0.35)}" height="1.5" fill="url(#${id}s)"><animate attributeName="x" values="${r1(-W * 0.35)};${W}" dur="2.6s" repeatCount="indefinite"/></rect>` : '',
  )

  // Row 1: status.
  const cy = 10 + 24
  const ripple = (delay: number) =>
    `<circle cx="${P + 9}" cy="${cy}" r="7" fill="none" stroke="${color}" stroke-width="1.5"><animate attributeName="r" values="7;17" dur="1.8s" begin="${delay}s" repeatCount="indefinite"/><animate attributeName="stroke-opacity" values=".9;0" dur="1.8s" begin="${delay}s" repeatCount="indefinite"/></circle>`
  if (busy) parts.push(ripple(0), ripple(0.9))
  parts.push(`<circle cx="${P + 9}" cy="${cy}" r="7" fill="url(#${id}o)" filter="url(#${id}g)">${busy ? `<animate attributeName="r" values="6;7.5;6" dur="1.2s" repeatCount="indefinite"/>` : ''}</circle>`)
  const model = shortModel(hud.model)
  const mColor = modelColor(hud.model)
  const pillW = model === '' ? 0 : Math.min(140, 16 + model.length * 6.2)
  const textW = W - P - 34 - P - Math.max(pillW, 60) - 10
  parts.push(
    `<text x="${P + 28}" y="${cy - 3}" font-family="${SANS}" font-size="14" font-weight="600" fill="#f1f5f9">${esc(clip(hud.label, Math.floor(textW / 7.6)))}</text>`,
    `<text x="${P + 28}" y="${cy + 13}" font-family="${MONO}" font-size="10" fill="${hud.op !== undefined ? '#cbd5e1' : '#94a3b8'}">${esc(clip(hud.op ?? hud.detail, Math.floor(textW / 6.1)))}</text>`,
    `<text x="${W - P}" y="${cy - 2}" text-anchor="end" font-family="${MONO}" font-size="15" font-weight="600" fill="#f8fafc">${esc(hud.elapsed)}</text>`,
  )
  if (pillW > 0) {
    parts.push(
      `<rect x="${r1(W - P - pillW)}" y="${cy + 4}" width="${r1(pillW)}" height="15" rx="7.5" fill="${mColor}" fill-opacity=".14" stroke="${mColor}" stroke-opacity=".55"/>`,
      `<text x="${r1(W - P - pillW / 2)}" y="${cy + 14.5}" text-anchor="middle" font-family="${MONO}" font-size="9.5" fill="${mColor}">${esc(clip(model, Math.floor((pillW - 10) / 6)))}</text>`,
    )
  }
  let y = 10 + 48 + 6
  parts.push(rule(y))

  // Row 2: timeline.
  y += 14
  parts.push(label(P, y, 'TIMELINE'), label(W - P, y, `${Math.round(windowMs / 1000)}s`, 'end'))
  const gutter = Math.min(110, Math.max(64, W * 0.26))
  const top = y + 6
  const bottom = top + Math.max(1, lanes.length) * 18 - 4
  parts.push(
    lanes.length > 0
      ? lanesSvg(lanes, now, windowMs, P + gutter, W - P, top, bottom, id, gutter)
      : `<text x="${P}" y="${r1(top + 11)}" font-family="${SANS}" font-size="11" fill="#64748b">No activity yet</text>`,
  )
  y = bottom + 10
  parts.push(rule(y))

  // Row 3: plan, or the counters.
  y += 14
  const items = hud.plan.items
  if (items.length > 0) {
    const done = items.filter(i => i.status === 'completed').length
    const k = items.findIndex(i => i.status === 'in_progress')
    const cur = k >= 0 ? items[k] : undefined
    const next = items.find((i, j) => i.status === 'pending' && j > k)
    parts.push(label(P, y, 'PLAN'), `<text x="${W - P}" y="${y}" text-anchor="end" font-family="${MONO}" font-size="10.5" fill="#e2e8f0">${done}/${items.length}</text>`)
    const n = items.length
    const g = n > 16 ? 1.5 : 3
    const pw = (W - 2 * P - g * (n - 1)) / n
    const by = y + 7
    items.forEach((it, j) => {
      const x = P + j * (pw + g)
      if (it.status === 'completed') parts.push(`<rect x="${r1(x)}" y="${by}" width="${r1(pw)}" height="6" rx="3" fill="#34d399"/>`)
      else if (it.status === 'in_progress')
        parts.push(`<rect x="${r1(x)}" y="${by}" width="${r1(pw)}" height="6" rx="3" fill="${PHASE_COLOR[busy ? hud.phase : 'writing']}"><animate attributeName="fill-opacity" values=".45;1;.45" dur="1.3s" repeatCount="indefinite"/></rect>`)
      else parts.push(`<rect x="${r1(x + 0.5)}" y="${by + 0.5}" width="${r1(Math.max(1, pw - 1))}" height="5" rx="2.5" fill="none" stroke="#ffffff" stroke-opacity=".22"/>`)
    })
    const max = Math.floor((W - 2 * P - 40) / 6)
    const head = cur?.content ?? (done === n ? 'All steps done' : (next?.content ?? ''))
    parts.push(
      `<text x="${P}" y="${by + 21}" font-family="${SANS}" font-size="11.5" font-weight="600" fill="#e2e8f0">${cur !== undefined ? `<tspan fill="${color}">${k + 1}.</tspan> ` : ''}${esc(clip(head, max))}</text>`,
    )
    if (cur !== undefined && next !== undefined) {
      parts.push(`<text x="${P}" y="${by + 36}" font-family="${SANS}" font-size="10.5" fill="#64748b">next  ${esc(clip(next.content, max))}</text>`)
    }
  } else {
    parts.push(label(P, y, 'ACTIVITY'))
    const cells = hud.stats.slice(0, 4)
    const cw = (W - 2 * P) / Math.max(1, cells.length)
    cells.forEach((c, j) => {
      const x = P + j * cw
      parts.push(
        `<text x="${r1(x)}" y="${y + 20}" font-family="${MONO}" font-size="14" font-weight="600" fill="#f1f5f9">${esc(c.value)}</text>`,
        `<text x="${r1(x)}" y="${y + 32}" font-family="${SANS}" font-size="9.5" fill="#64748b">${esc(c.label)}</text>`,
      )
    })
  }
  parts.push('</svg>')
  return parts.join('')
}

export type Cell = { glyph: string; color?: string }

// The terminal's strip: one cell per slice of the window, the busiest thing in it winning.
export function strip(lanes: readonly Lane[], now: number, cells: number, windowMs = 60_000): Cell[] {
  const slice = windowMs / cells
  const out: Cell[] = []
  for (let i = 0; i < cells; i++) {
    const a = now - windowMs + i * slice
    const b = a + slice
    let cell: Cell = { glyph: '·', color: '#334155' }
    let rank = 0
    for (const lane of lanes) {
      for (const o of lane.ops) {
        if (o.startedAt < b && (o.endedAt ?? now) >= a && rank < 3) {
          cell = { glyph: '█', color: o.status === 'error' || o.status === 'denied' ? '#f87171' : KIND_COLOR[o.kind] }
          rank = 3
        }
      }
      for (const sp of lane.agent.spans ?? []) {
        if (sp.t0 < b && (sp.t1 ?? now) >= a) {
          const r = sp.phase === 'writing' ? 2 : sp.phase === 'thinking' ? 2 : sp.phase === 'waiting' ? 1 : 0
          if (r > rank) {
            cell = { glyph: sp.phase === 'waiting' ? '▁' : '▄', color: PHASE_COLOR[sp.phase] }
            rank = r
          }
        }
      }
    }
    out.push(cell)
  }
  return out
}

// Consecutive cells of one color become one run, so a strip is a handful of Texts.
export function runs(cells: readonly Cell[]): { text: string; color?: string }[] {
  const out: { text: string; color?: string }[] = []
  for (const c of cells) {
    const last = out[out.length - 1]
    if (last !== undefined && last.color === c.color) last.text += c.glyph
    else out.push({ text: c.glyph, color: c.color })
  }
  return out
}
