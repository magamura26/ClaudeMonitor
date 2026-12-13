// The activity timeline: an animated SVG for the desktop, a strip of colored cells for the terminal.
import type { MonitorAgent, MonitorOp, MonitorPlan, Phase } from '../../types'
import { MAIN } from './state'
import { clip, fmtAge, KIND_COLOR, modelColor, PHASE_COLOR, shortModel } from './style'

export type Lane = { id: string; name: string; agent: MonitorAgent; ops: readonly MonitorOp[] }

// How much the drawings move: everything, the quiet pulses and slides only, or not at all.
export type Motion = 'off' | 'subtle' | 'full'

export type Hud = {
  phase: Phase
  title: string
  detail: string
  plan: MonitorPlan
  counters: string
  // The pieces the compact card lays out on its own.
  label: string
  op?: string
  elapsed: string
  model?: string
  stats: { label: string; value: string }[]
  // When the last turn ended, while nothing runs: the moment the finish burst starts from.
  doneAt?: number
  // When the running turn began: present only while its time counts, so a drawing can count it by itself.
  since?: number
  // `detail` without the elapsed time.
  tail?: string
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const r1 = (n: number) => Math.round(n * 10) / 10
const r2 = (n: number) => Math.round(n * 100) / 100

const SANS = 'Segoe UI Variable, Segoe UI, system-ui, -apple-system, sans-serif'
const MONO = 'Cascadia Code, JetBrains Mono, ui-monospace, Consolas, monospace'

// The drawings' own dark, for the box a surface draws behind one: what shows while a new drawing is swapped in.
export const BACKDROP = '#10141c'

// How long the drawing keeps sliding and counting on its own after a render, until the next redraw replaces it.
const DRIFT_S = 60
// How long one drawing may stand before it is drawn afresh: a little less than it can move by itself.
export const HOLD_MS = (DRIFT_S - 6) * 1000

// A surface that is handed a new drawing swaps the old one out, and the swap shows as a blink. So a drawing is kept,
// string for string, while what it shows (`sig`) stays the same: the slide, the loops and the counting time run on
// the drawing's own clock, and the surface has nothing to swap until the data changes or `holdMs` is up.
const kept = new Map<string, { sig: string; source: string; at: number }>()
export function steady(slot: string, sig: string, now: number, holdMs: number, make: () => string): string {
  const was = kept.get(slot)
  if (was !== undefined && was.sig === sig && now >= was.at && now - was.at < holdMs) return was.source
  const source = make()
  kept.set(slot, { sig, source, at: now })
  return source
}

// What an activity drawing shows, apart from the moment it is drawn at: the same string, the same drawing.
// Calls and spans count from a whole minute before the window, so one that slides out changes it once a minute at most.
export function activitySig(hud: Hud, lanes: readonly Lane[], now: number, windowMs: number): string {
  const from = Math.floor((now - windowMs) / 60_000) * 60_000
  return JSON.stringify([
    hud.phase,
    hud.title,
    hud.label,
    hud.op,
    hud.model,
    hud.counters,
    hud.stats,
    hud.doneAt,
    hud.since === undefined ? [hud.detail, hud.elapsed] : [hud.since, hud.tail],
    hud.plan.items.map(i => [i.content, i.status]),
    lanes.map(l => [
      l.id,
      l.name,
      l.agent.model,
      l.agent.status,
      l.agent.startedAt,
      (l.agent.spans ?? []).filter(sp => sp.t1 === undefined || sp.t1 >= from).map(sp => [sp.phase, sp.t0, sp.t1]),
      l.ops.filter(o => o.endedAt === undefined || o.endedAt >= from).map(o => [o.id, o.startedAt, o.endedAt, o.status, o.kind, o.tool, o.label]),
    ]),
  ])
}

// A time that counts by itself: one <text> for each second ahead, shown for that second alone, so the drawing
// tells the time without being redrawn. `text` gets the elapsed time and gives the whole (escaped) line.
function countSvg(place: string, style: string, since: number, now: number, text: (elapsed: string) => string): string {
  const e = Math.max(0, now - since)
  const r = Math.round(e / 1000)
  // When the k-th next second shows, from now, in whole hundredths: each text ends exactly where the next begins.
  const at = (k: number) => Math.max(0, Math.round(((r + k - 0.5) * 1000 - e) / 10) / 100)
  const out: string[] = []
  let label = text(fmtAge(r * 1000))
  let from = 0
  const put = (to?: number) => {
    const show = from === 0 ? '' : `<set attributeName="visibility" to="visible" begin="${from}s"${to === undefined ? '' : ` dur="${r2(to - from)}s"`}/>`
    const hide = from === 0 && to !== undefined ? `<set attributeName="visibility" to="hidden" begin="${to}s"/>` : ''
    out.push(`<text ${place}${from === 0 ? '' : ' visibility="hidden"'}>${label}${show}${hide}</text>`)
  }
  for (let k = 1; k <= DRIFT_S; k++) {
    const next = text(fmtAge((r + k) * 1000))
    if (next === label) continue
    put(at(k))
    label = next
    from = at(k)
  }
  put()
  return `<g ${style}>${out.join('')}</g>`
}

// A drawing is replaced when its data changes. A repeating animation therefore begins
// where the clock says it is, not at its start, so it carries on across redraws instead of stuttering.
export const loopAt = (now: number, dur: number, delay = 0) => `${r2(-((((now / 1000 - delay) % dur) + dur) % dur))}s`
// A one-off effect that began at `t0`: its begin offset while it still plays, undefined once it is over.
export const onceAt = (now: number, t0: number, dur: number, delay = 0) => (now >= t0 && now - t0 < (dur + delay) * 1000 ? `${r2(delay - (now - t0) / 1000)}s` : undefined)

const FLASH_S = 1.2
const ENTER_S = 0.9

// The status orb: still, breathing, or moving in the way of its phase (orbiting while thinking, spinning while a tool runs,
// rippling while writing, a slow ring while waiting); a green burst when the turn has just ended.
export function orbSvg(cx: number, cy: number, phase: Phase, now: number, motion: Motion, id: string, reach: number, doneAt?: number): string {
  const color = PHASE_COLOR[phase]
  const busy = phase !== 'idle'
  const core = (inner = '') => `<circle cx="${cx}" cy="${cy}" r="7" fill="url(#${id}o)" filter="url(#${id}g)">${inner}</circle>`
  if (motion === 'off') return core()
  if (!busy) {
    if (motion !== 'full' || doneAt === undefined) return core()
    const rings = [0, 0.3]
      .map(delay => {
        const begin = onceAt(now, doneAt, 1.4, delay)
        if (begin === undefined) return ''
        return (
          `<circle cx="${cx}" cy="${cy}" r="7" fill="none" stroke="#34d399" stroke-width="2" stroke-opacity="0">` +
          `<animate attributeName="r" values="7;${reach + 7}" dur="1.4s" begin="${begin}" fill="freeze"/>` +
          `<animate attributeName="stroke-opacity" values=".95;0" dur="1.4s" begin="${begin}" fill="freeze"/></circle>`
        )
      })
      .join('')
    return rings + core()
  }
  const breathe = `<animate attributeName="r" values="6;7.5;6" dur="1.2s" begin="${loopAt(now, 1.2)}" repeatCount="indefinite"/>`
  const ripple = (delay: number) => {
    const begin = loopAt(now, 1.8, delay)
    return (
      `<circle cx="${cx}" cy="${cy}" r="7" fill="none" stroke="${color}" stroke-width="1.5">` +
      `<animate attributeName="r" values="7;${reach}" dur="1.8s" begin="${begin}" repeatCount="indefinite"/>` +
      `<animate attributeName="stroke-opacity" values=".9;0" dur="1.8s" begin="${begin}" repeatCount="indefinite"/></circle>`
    )
  }
  if (motion === 'subtle' || phase === 'writing') return ripple(0) + ripple(0.9) + core(breathe)
  const spin = (dur: number, reverse = false) =>
    `<animateTransform attributeName="transform" type="rotate" from="${reverse ? 360 : 0} ${cx} ${cy}" to="${reverse ? 0 : 360} ${cx} ${cy}" dur="${dur}s" begin="${loopAt(now, dur)}" repeatCount="indefinite"/>`
  if (phase === 'thinking') {
    // Three dots in orbit, each fainter than the one ahead of it.
    const R = Math.min(13, reach - 3)
    const dot = (deg: number, opacity: number, r: number) => `<circle cx="${cx + R}" cy="${cy}" r="${r}" fill="${color}" fill-opacity="${opacity}" transform="rotate(${deg} ${cx} ${cy})"/>`
    return (
      `<circle cx="${cx}" cy="${cy}" r="${R}" fill="none" stroke="${color}" stroke-opacity=".16"/>` +
      `<g>${dot(0, 1, 2.2)}${dot(-34, 0.6, 1.8)}${dot(-66, 0.3, 1.4)}${spin(2.2)}</g>` +
      core(breathe)
    )
  }
  if (phase === 'tool') {
    // Two arcs turning against each other.
    const a = Math.min(12, reach - 5)
    const b = Math.min(16.5, reach - 1)
    const arc = (r: number, share: number, width: number, opacity: number, turn: string) => {
      const c = 2 * Math.PI * r
      return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${color}" stroke-width="${width}" stroke-opacity="${opacity}" stroke-linecap="round" stroke-dasharray="${r1(c * share)} ${r1(c * (1 - share))}">${turn}</circle>`
    }
    return arc(a, 0.3, 2, 0.95, spin(1.1)) + arc(b, 0.18, 1.2, 0.5, spin(1.9, true)) + core(breathe)
  }
  // Waiting for the model: one slow ring.
  return (
    `<circle cx="${cx}" cy="${cy}" r="${Math.min(12, reach - 4)}" fill="none" stroke="${color}" stroke-width="1.5">` +
    `<animate attributeName="stroke-opacity" values=".15;.65;.15" dur="2.4s" begin="${loopAt(now, 2.4)}" repeatCount="indefinite"/></circle>` +
    core(`<animate attributeName="r" values="6;7.2;6" dur="2.4s" begin="${loopAt(now, 2.4)}" repeatCount="indefinite"/>`)
  )
}

function lanesSvg(lanes: readonly Lane[], now: number, windowMs: number, x0: number, x1: number, y0: number, y1: number, id: string, gutter: number, motion: Motion): string {
  const w = x1 - x0
  const pps = w / (windowMs / 1000)
  const n = Math.max(1, lanes.length)
  const gap = n > 1 ? 4 : 0
  const laneH = Math.min(14, (y1 - y0 - gap * (n - 1)) / n)
  const top = y0 + (y1 - y0 - (laneH * n + gap * (n - 1))) / 2
  const xOf = (t: number) => x1 - ((now - t) / windowMs) * w
  const moves = motion !== 'off'
  const full = motion === 'full'
  // With motion off the drawing stands still: nothing slides, so nothing is drawn past the playhead.
  const drift = moves ? DRIFT_S : 0
  const out: string[] = []

  out.push(`<clipPath id="${id}c"><rect x="${r1(x0)}" y="${r1(y0 - 2)}" width="${r1(w)}" height="${r1(y1 - y0 + 4)}" rx="4"/></clipPath>`)
  // Faint ticks every 10 seconds, sliding with the content.
  const ticks: string[] = []
  const first = Math.ceil((now - windowMs) / 10_000) * 10_000
  for (let t = first; t <= now + drift * 1000; t += 10_000) {
    ticks.push(`<line x1="${r1(xOf(t))}" x2="${r1(xOf(t))}" y1="${r1(y0)}" y2="${r1(y1)}" stroke="#ffffff" stroke-opacity=".05"/>`)
  }

  // A lane that has only just appeared slides up into place.
  const entering = (lane: Lane) => (moves && lane.id !== MAIN ? onceAt(now, lane.agent.startedAt, ENTER_S) : undefined)

  const rows = lanes.map((lane, k) => {
    const y = top + k * (laneH + gap)
    const parts: string[] = [`<rect x="${r1(x0)}" y="${r1(y)}" width="${r1(w + drift * pps)}" height="${r1(laneH)}" rx="3" fill="#ffffff" fill-opacity=".035"/>`]
    for (const sp of lane.agent.spans ?? []) {
      const end = sp.t1 ?? now
      if (end < now - windowMs || sp.phase === 'tool' || sp.phase === 'idle') continue
      const xa = Math.max(x0 - 4, xOf(sp.t0))
      const xb = xOf(end)
      const op = sp.phase === 'waiting' ? 0.18 : 0.5
      const grow = moves && sp.t1 === undefined ? `<animate attributeName="width" from="${r1(Math.max(1, xb - xa))}" to="${r1(Math.max(1, xb - xa) + DRIFT_S * pps)}" dur="${DRIFT_S}s" fill="freeze"/>` : ''
      parts.push(`<rect x="${r1(xa)}" y="${r1(y + laneH * 0.2)}" width="${r1(Math.max(1, xb - xa))}" height="${r1(laneH * 0.6)}" rx="2" fill="${PHASE_COLOR[sp.phase]}" fill-opacity="${op}">${grow}</rect>`)
    }
    for (const o of lane.ops) {
      const end = o.endedAt ?? now
      if (end < now - windowMs) continue
      const xa = Math.max(x0 - 4, xOf(o.startedAt))
      const width = Math.max(2.5, xOf(end) - xa)
      const failed = o.status === 'error' || o.status === 'denied'
      const color = failed ? '#f87171' : KIND_COLOR[o.kind]
      const live = o.endedAt === undefined
      const flash = !live && moves ? onceAt(now, o.endedAt!, FLASH_S) : undefined
      let anim = ''
      if (live && moves) {
        anim =
          `<animate attributeName="width" from="${r1(width)}" to="${r1(width + DRIFT_S * pps)}" dur="${DRIFT_S}s" fill="freeze"/>` +
          `<animate attributeName="fill-opacity" values=".65;1;.65" dur="1.1s" begin="${loopAt(now, 1.1)}" repeatCount="indefinite"/>`
      } else if (flash !== undefined && failed && full) {
        // A call that just failed shakes once.
        anim = `<animateTransform attributeName="transform" type="translate" values="0 0;-2.5 0;2.5 0;-1.5 0;1.5 0;0 0" dur=".45s" begin="${flash}"/>`
      }
      parts.push(`<rect x="${r1(xa)}" y="${r1(y)}" width="${r1(width)}" height="${r1(laneH)}" rx="2.5" fill="${color}" fill-opacity="${live ? 1 : 0.85}"${live && moves ? ` filter="url(#${id}g)"` : ''}><title>${esc(`${o.tool}: ${o.label}`)}</title>${anim}</rect>`)
      if (flash !== undefined) {
        // A call that just ended lights up and settles.
        parts.push(
          `<rect x="${r1(xa - 1)}" y="${r1(y - 1)}" width="${r1(width + 2)}" height="${r1(laneH + 2)}" rx="3" fill="${failed ? '#fecaca' : '#ffffff'}" fill-opacity="0"><animate attributeName="fill-opacity" values=".9;0" dur="${FLASH_S}s" begin="${flash}" fill="freeze"/></rect>`,
        )
      }
      if (live && full) {
        // A running call: a light sweeping along it, and a spark at its head that stays on the playhead.
        const sw = Math.min(16, width * 0.4)
        if (width > 12) {
          parts.push(
            `<rect x="${r1(xa)}" y="${r1(y + 1)}" width="${r1(sw)}" height="${r1(laneH - 2)}" rx="2" fill="#ffffff" fill-opacity=".38"><animate attributeName="x" values="${r1(xa)};${r1(xa + width - sw)}" dur="1.3s" begin="${loopAt(now, 1.3)}" repeatCount="indefinite"/><animate attributeName="fill-opacity" values="0;.4;0" dur="1.3s" begin="${loopAt(now, 1.3)}" repeatCount="indefinite"/></rect>`,
          )
        }
        const hx = xa + width
        parts.push(
          `<circle cx="${r1(hx)}" cy="${r1(y + laneH / 2)}" r="2" fill="#ffffff" filter="url(#${id}g)"><animate attributeName="cx" from="${r1(hx)}" to="${r1(hx + DRIFT_S * pps)}" dur="${DRIFT_S}s" fill="freeze"/><animate attributeName="r" values="1.4;3.2;1.4" dur=".9s" begin="${loopAt(now, 0.9)}" repeatCount="indefinite"/></circle>`,
        )
      }
    }
    const begin = entering(lane)
    if (begin === undefined) return parts.join('')
    return (
      `<g opacity="1"><animate attributeName="opacity" values="0;1" dur="${ENTER_S}s" begin="${begin}" fill="freeze"/>` +
      `<animateTransform attributeName="transform" type="translate" values="0 ${r1(laneH + gap)};0 0" dur="${ENTER_S}s" begin="${begin}" fill="freeze"/>${parts.join('')}</g>`
    )
  })

  // Lane names sit in a gutter left of the tracks, right-aligned against them.
  const labels = lanes.map((lane, k) => {
    const y = top + k * (laneH + gap) + laneH / 2 + 3.2
    const c = modelColor(lane.agent.model)
    const begin = entering(lane)
    const fade = begin === undefined ? '' : `<animate attributeName="opacity" values="0;1" dur="${ENTER_S}s" begin="${begin}" fill="freeze"/>`
    return (
      `<g>${fade}<rect x="${r1(x0 - 4)}" y="${r1(top + k * (laneH + gap) + 1)}" width="2" height="${r1(laneH - 2)}" rx="1" fill="${c}"/>` +
      `<text x="${r1(x0 - 9)}" y="${r1(y)}" text-anchor="end" font-family="${MONO}" font-size="${laneH >= 11 ? 9.5 : 8.5}" fill="${c}" fill-opacity=".9">${esc(clip(lane.name, Math.max(4, Math.floor(gutter / 5.6))))}</text></g>`
    )
  })

  const slide = moves ? `<animateTransform attributeName="transform" type="translate" from="0 0" to="${r1(-DRIFT_S * pps)} 0" dur="${DRIFT_S}s" fill="freeze"/>` : ''
  out.push(`<g clip-path="url(#${id}c)"><g>${ticks.join('')}${rows.join('')}${slide}</g></g>`)
  if (gutter > 0) out.push(labels.join(''))

  // Delegation: from the main lane down to each subagent still working, dashes and a dot flow just past the playhead.
  if (full && lanes[0]?.id === MAIN) {
    const ya = top + laneH / 2
    lanes.forEach((lane, k) => {
      if (k === 0 || lane.agent.status !== 'running') return
      const yb = top + k * (laneH + gap) + laneH / 2
      const x = x1 + 4 + ((k - 1) % 3) * 3
      const c = modelColor(lane.agent.model)
      out.push(
        `<line x1="${r1(x)}" x2="${r1(x)}" y1="${r1(ya)}" y2="${r1(yb)}" stroke="${c}" stroke-opacity=".5" stroke-dasharray="1.5 3"><animate attributeName="stroke-dashoffset" values="9;0" dur=".7s" begin="${loopAt(now, 0.7)}" repeatCount="indefinite"/></line>` +
          `<circle cx="${r1(x)}" cy="${r1(ya)}" r="1.8" fill="${c}"><animate attributeName="cy" values="${r1(ya)};${r1(yb)}" dur="1s" begin="${loopAt(now, 1, k * 0.23)}" repeatCount="indefinite"/><animate attributeName="fill-opacity" values="1;1;0" dur="1s" begin="${loopAt(now, 1, k * 0.23)}" repeatCount="indefinite"/></circle>`,
      )
    })
  }

  // The playhead: now.
  const blink = moves ? `<animate attributeName="stroke-opacity" values=".35;1;.35" dur="1.4s" begin="${loopAt(now, 1.4)}" repeatCount="indefinite"/>` : ''
  out.push(`<line x1="${r1(x1)}" x2="${r1(x1)}" y1="${r1(y0 - 3)}" y2="${r1(y1 + 3)}" stroke="#f8fafc" stroke-width="1.5" filter="url(#${id}g)">${blink}</line>`)
  return out.join('')
}

function planSvg(plan: MonitorPlan, phase: Phase, x0: number, x1: number, y: number, now: number, motion: Motion): string {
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
    else if (it.status === 'in_progress') out.push(stepNow(x, by, pw, PHASE_COLOR[phase === 'idle' ? 'writing' : phase], now, motion))
    else out.push(`<rect x="${r1(x + 0.5)}" y="${r1(by + 0.5)}" width="${r1(Math.max(1, pw - 1))}" height="5" rx="2.5" fill="none" stroke="#ffffff" stroke-opacity=".22"/>`)
  })
  const text = current?.content ?? (done === n ? 'All steps done' : items.find(i => i.status === 'pending')?.content ?? '')
  out.push(`<text x="${r1(x0)}" y="${r1(by + 20)}" font-family="${SANS}" font-size="11" fill="#cbd5e1">${esc(clip(text, Math.floor(w / 5.6)))}</text>`)
  return out.join('')
}

// The plan step in progress: a segment that pulses, with a light running along it.
function stepNow(x: number, y: number, w: number, color: string, now: number, motion: Motion): string {
  if (motion === 'off') return `<rect x="${r1(x)}" y="${r1(y)}" width="${r1(w)}" height="6" rx="3" fill="${color}"/>`
  const pulse = `<animate attributeName="fill-opacity" values=".45;1;.45" dur="1.3s" begin="${loopAt(now, 1.3)}" repeatCount="indefinite"/>`
  const base = `<rect x="${r1(x)}" y="${r1(y)}" width="${r1(w)}" height="6" rx="3" fill="${color}">${pulse}</rect>`
  if (motion !== 'full' || w < 14) return base
  const sw = Math.min(10, w * 0.35)
  return (
    base +
    `<rect x="${r1(x)}" y="${r1(y + 1)}" width="${r1(sw)}" height="4" rx="2" fill="#ffffff" fill-opacity="0"><animate attributeName="x" values="${r1(x)};${r1(x + w - sw)}" dur="1.6s" begin="${loopAt(now, 1.6)}" repeatCount="indefinite"/><animate attributeName="fill-opacity" values="0;.55;0" dur="1.6s" begin="${loopAt(now, 1.6)}" repeatCount="indefinite"/></rect>`
  )
}

// Soft light in the phase's color drifting behind the drawing while work goes on.
function auroraSvg(W: number, H: number, id: string, now: number): string {
  return (
    `<g clip-path="url(#${id}r)">` +
    `<ellipse cx="${r1(W * 0.2)}" cy="${r1(H * 0.2)}" rx="${r1(Math.max(120, W * 0.3))}" ry="${r1(H * 0.95)}" fill="url(#${id}a)"><animate attributeName="cx" values="${r1(W * 0.1)};${r1(W * 0.9)};${r1(W * 0.1)}" dur="13s" begin="${loopAt(now, 13)}" repeatCount="indefinite"/></ellipse>` +
    `<ellipse cx="${r1(W * 0.8)}" cy="${r1(H * 0.9)}" rx="${r1(Math.max(90, W * 0.22))}" ry="${r1(H * 0.8)}" fill="url(#${id}a)" opacity=".7"><animate attributeName="cx" values="${r1(W * 0.85)};${r1(W * 0.25)};${r1(W * 0.85)}" dur="19s" begin="${loopAt(now, 19)}" repeatCount="indefinite"/></ellipse>` +
    `</g>`
  )
}

// The band's drawing: the live phase on the left, a lane per working agent, the plan on the right.
export function bandSvg(hud: Hud, lanes: readonly Lane[], now: number, width: number, height = 64, windowMs = 60_000, motion: Motion = 'full'): string {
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
  const moves = motion !== 'off'

  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`,
    `<defs>`,
    `<linearGradient id="${id}b" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0d1017"/><stop offset="1" stop-color="#151a24"/></linearGradient>`,
    `<linearGradient id="${id}s" x1="0" x2="1"><stop offset="0" stop-color="${color}" stop-opacity="0"/><stop offset=".5" stop-color="${color}" stop-opacity=".55"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient>`,
    `<radialGradient id="${id}o"><stop offset="0" stop-color="#ffffff" stop-opacity=".95"/><stop offset=".35" stop-color="${color}"/><stop offset="1" stop-color="${color}" stop-opacity=".25"/></radialGradient>`,
    `<radialGradient id="${id}a"><stop offset="0" stop-color="${color}" stop-opacity=".2"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></radialGradient>`,
    `<clipPath id="${id}r"><rect x=".5" y=".5" width="${W - 1}" height="${H - 1}" rx="10"/></clipPath>`,
    `<filter id="${id}g" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="2.2" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>`,
    `</defs>`,
    `<rect x=".5" y=".5" width="${W - 1}" height="${H - 1}" rx="10" fill="url(#${id}b)" stroke="#ffffff" stroke-opacity=".08"/>`,
    busy && motion === 'full' ? auroraSvg(W, H, id, now) : '',
    // A light that runs along the top edge while work goes on.
    busy && moves
      ? `<rect x="0" y="0" width="${r1(W * 0.3)}" height="1.5" fill="url(#${id}s)"><animate attributeName="x" values="${r1(-W * 0.3)};${W}" dur="2.6s" begin="${loopAt(now, 2.6)}" repeatCount="indefinite"/></rect>`
      : '',
    orbSvg(24, H / 2, hud.phase, now, motion, id, 19, hud.doneAt),
    `<text x="46" y="${r1(H / 2 - 4)}" font-family="${SANS}" font-size="13.5" font-weight="600" fill="#f1f5f9">${esc(clip(hud.title, Math.floor((left - 50) / 7.4)))}</text>`,
    hud.since !== undefined && moves
      ? countSvg(`x="46" y="${r1(H / 2 + 13)}"`, `font-family="${MONO}" font-size="10" fill="#94a3b8"`, hud.since, now, t => esc(clip([t, hud.tail].filter(Boolean).join(' · '), Math.floor((left - 50) / 6.1))))
      : `<text x="46" y="${r1(H / 2 + 13)}" font-family="${MONO}" font-size="10" fill="#94a3b8">${esc(clip(hud.detail, Math.floor((left - 50) / 6.1)))}</text>`,
    `<line x1="${r1(left)}" x2="${r1(left)}" y1="12" y2="${H - 12}" stroke="#ffffff" stroke-opacity=".07"/>`,
    lanes.length > 0
      ? lanesSvg(lanes, now, windowMs, x0, x1, 12, H - 12, id, gutter, motion)
      : `<text x="${r1(x0 + 6)}" y="${r1(H / 2 + 4)}" font-family="${SANS}" font-size="11" fill="#64748b">No activity yet</text>`,
  ]
  if (right > 0) {
    parts.push(`<line x1="${r1(W - right - 12)}" x2="${r1(W - right - 12)}" y1="12" y2="${H - 12}" stroke="#ffffff" stroke-opacity=".07"/>`)
    if (hasPlan) parts.push(planSvg(hud.plan, hud.phase, W - right, W - 14, 21, now, motion))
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

export function cardSvg(hud: Hud, lanes: readonly Lane[], now: number, width: number, windowMs = 60_000, motion: Motion = 'full'): string {
  const W = Math.round(Math.max(280, width))
  const H = cardHeight(hud, lanes.length)
  const id = `ac${W}x${H}`
  const color = PHASE_COLOR[hud.phase]
  const busy = hud.phase !== 'idle'
  const moves = motion !== 'off'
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
    `<radialGradient id="${id}a"><stop offset="0" stop-color="${color}" stop-opacity=".13"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></radialGradient>`,
    `<clipPath id="${id}r"><rect x=".5" y=".5" width="${W - 1}" height="${H - 1}" rx="12"/></clipPath>`,
    `<filter id="${id}g" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="2.2" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>`,
    `</defs>`,
    `<rect x=".5" y=".5" width="${W - 1}" height="${H - 1}" rx="12" fill="url(#${id}b)" stroke="#ffffff" stroke-opacity=".09"/>`,
    busy && motion === 'full' ? auroraSvg(W, H, id, now) : '',
    busy && moves
      ? `<rect x="0" y="0" width="${r1(W * 0.35)}" height="1.5" fill="url(#${id}s)"><animate attributeName="x" values="${r1(-W * 0.35)};${W}" dur="2.6s" begin="${loopAt(now, 2.6)}" repeatCount="indefinite"/></rect>`
      : '',
  )

  // Row 1: status.
  const cy = 10 + 24
  parts.push(orbSvg(P + 9, cy, hud.phase, now, motion, id, 17, hud.doneAt))
  const model = shortModel(hud.model)
  const mColor = modelColor(hud.model)
  const pillW = model === '' ? 0 : Math.min(140, 16 + model.length * 6.2)
  const textW = W - P - 34 - P - Math.max(pillW, 60) - 10
  parts.push(
    `<text x="${P + 28}" y="${cy - 3}" font-family="${SANS}" font-size="14" font-weight="600" fill="#f1f5f9">${esc(clip(hud.label, Math.floor(textW / 7.6)))}</text>`,
    `<text x="${P + 28}" y="${cy + 13}" font-family="${MONO}" font-size="10" fill="${hud.op !== undefined ? '#cbd5e1' : '#94a3b8'}">${esc(clip(hud.op ?? (hud.since !== undefined && moves ? hud.tail : undefined) ?? hud.detail, Math.floor(textW / 6.1)))}</text>`,
    hud.since !== undefined && moves
      ? countSvg(`x="${W - P}" y="${cy - 2}" text-anchor="end"`, `font-family="${MONO}" font-size="15" font-weight="600" fill="#f8fafc"`, hud.since, now, esc)
      : `<text x="${W - P}" y="${cy - 2}" text-anchor="end" font-family="${MONO}" font-size="15" font-weight="600" fill="#f8fafc">${esc(hud.elapsed)}</text>`,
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
      ? lanesSvg(lanes, now, windowMs, P + gutter, W - P, top, bottom, id, gutter, motion)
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
      else if (it.status === 'in_progress') parts.push(stepNow(x, by, pw, PHASE_COLOR[busy ? hud.phase : 'writing'], now, motion))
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

// A thin strip under a working agent's card: a light in its model's color running along a track.
// Nothing in it depends on the clock, so it is the same string at every redraw and is never swapped.
export function pulseSvg(color: string, width: number, motion: Motion = 'full'): string {
  const W = Math.round(Math.max(60, width))
  const id = `ap${W}${color.replace('#', '')}`
  const sw = Math.max(30, W * 0.28)
  const run = motion === 'off' ? '' : `<animate attributeName="x" values="${r1(-sw)};${W}" dur="1.7s" repeatCount="indefinite"/>`
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="4" viewBox="0 0 ${W} 4">` +
    `<defs><linearGradient id="${id}" x1="0" x2="1"><stop offset="0" stop-color="${color}" stop-opacity="0"/><stop offset=".6" stop-color="${color}"/><stop offset="1" stop-color="#ffffff"/></linearGradient>` +
    `<clipPath id="${id}c"><rect x="0" y="1" width="${W}" height="2" rx="1"/></clipPath></defs>` +
    `<rect x="0" y="1" width="${W}" height="2" rx="1" fill="${color}" fill-opacity=".18"/>` +
    `<g clip-path="url(#${id}c)"><rect x="${motion === 'off' ? r1(W * 0.3) : r1(-sw)}" y="1" width="${r1(sw)}" height="2" fill="url(#${id})">${run}</rect></g></svg>`
  )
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
