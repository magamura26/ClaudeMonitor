import { atom, read, update } from 'claude-code'
import type { EngineInterface, RenderInput } from 'claude-code'

import type { MonitorAgent, MonitorSample, MonitorUsage } from '../../types'
import { svgSize } from './kit'
import { MAIN, OWN_ENV } from '../core/state'
import type { Switches } from '../core/switches'
import { clip, fmtAge, fmtTokens, modelColor, rowText, shortModel, totalTokens } from '../core/style'
import { loopAt, onceAt, steady } from '../core/timeline'
import type { Motion } from '../core/timeline'

const agents = atom({ plugin: 'definitive-monitor', key: 'agents' } as const, {} as Record<string, MonitorAgent>)
const usage = atom({ plugin: 'definitive-monitor', key: 'usage' } as const, { rateLimits: [] } as MonitorUsage)
const samples = atom({ plugin: 'definitive-monitor', key: 'samples' } as const, [] as MonitorSample[])
const cctopSort = atom({ plugin: 'definitive-monitor', key: 'cctopSort' } as const, 'tokens' as 'tokens' | 'calls')

const KEEP = 120
const SPARK = ' ▁▂▃▄▅▆▇█'

// The Claude process: found once, as the parent of a child the plugin runs.
let pid: number | undefined
let isWindows = false
let lastSampleAt = 0
let lastCpu: { t: number; byPid: ReadonlyMap<number, number> } | undefined
let isSampling = false

export async function cctopStart($: EngineInterface) {
  isWindows = (await $.env.get('OS')) === 'Windows_NT'
}

export function spark(values: readonly number[], width: number): string {
  const tail = values.slice(-width)
  const max = Math.max(...tail, 0)
  return tail.map(v => SPARK[max === 0 ? 0 : Math.round((v / max) * (SPARK.length - 1))]).join('').padStart(width, ' ')
}

async function findPid($: EngineInterface): Promise<number | undefined> {
  const argv = isWindows
    ? ['powershell', '-NoProfile', '-Command', '(Get-CimInstance Win32_Process -Filter "ProcessId=$PID").ParentProcessId']
    : ['sh', '-c', 'ps -o ppid= -p $$']
  const ran = await $.process.run(argv, { timeoutMs: 10_000, env: OWN_ENV })
  const n = Number(ran.stdout.trim())
  return Number.isInteger(n) && n > 0 ? n : undefined
}

type Measured = { cpuByPid?: ReadonlyMap<number, number>; cpuPct?: number; memMb?: number; hostPct?: number }

const finite = (n: number | undefined) => (n !== undefined && Number.isFinite(n) ? n : undefined)
// A field of the sampler's output; an empty one (a figure Windows does not give out) is no figure, not 0.
const field = (text: string | undefined) => (text === undefined || text.trim() === '' ? undefined : finite(Number(text)))

// One Windows sample: CPU seconds per process, the working set in MB and the host's CPU %, the sampler itself left out.
export type WinSample = { cpu: Map<number, number>; memMb?: number; hostPct?: number }

// Reads the sampler's lines: `self <pid>`, then `p <pid> <cpu s> <bytes>` per process, then `load <pct>`.
export function parseWinSample(stdout: string): WinSample {
  let self: number | undefined
  let hostPct: number | undefined
  const rows: { pid: number; cpu?: number; mem?: number }[] = []
  for (const line of stdout.split(/\r?\n/)) {
    // Split on single spaces, so an empty field keeps its place.
    const [tag, ...rest] = line.trim().split(' ')
    if (tag === 'self') self = field(rest[0])
    else if (tag === 'load') hostPct = field(rest[0])
    else if (tag === 'p') {
      const pid = field(rest[0])
      if (pid !== undefined) rows.push({ pid, cpu: field(rest[1]), mem: field(rest[2]) })
    }
  }
  const mine = rows.filter(r => r.pid !== self)
  const cpu = new Map(mine.flatMap(r => (r.cpu === undefined ? [] : [[r.pid, r.cpu] as const])))
  const mems = mine.flatMap(r => (r.mem === undefined ? [] : [r.mem]))
  return { cpu, memMb: mems.length === 0 ? undefined : mems.reduce((n, m) => n + m, 0) / 1_048_576, hostPct }
}

// CPU % between two samples, from each process's own CPU seconds: one that exited takes nothing away,
// one that started in between counts whole. No figure before the second sample.
export function cpuPercent(prev: ReadonlyMap<number, number> | undefined, cur: ReadonlyMap<number, number>, dtMs: number): number | undefined {
  if (prev === undefined || dtMs <= 0) return undefined
  let seconds = 0
  for (const [pid, s] of cur) seconds += Math.max(0, s - (prev.get(pid) ?? 0))
  return (seconds / (dtMs / 1000)) * 100
}

// Windows: CPU seconds per process (Claude and its child shells) to be turned into a % between samples, working set MB, host CPU %.
// The sampler is itself a child of Claude: it names its own pid so its figures stay out.
// POSIX: ps gives the CPU % itself and resident KB.
async function measure($: EngineInterface, id: number): Promise<Measured> {
  if (isWindows) {
    const script = [
      `$ids = @(${id}) + @(Get-CimInstance Win32_Process -Filter "ParentProcessId=${id}" | ForEach-Object { $_.ProcessId })`,
      '"self $PID"',
      'Get-Process -Id $ids -ErrorAction SilentlyContinue | ForEach-Object { "p $($_.Id) $($_.CPU) $($_.WorkingSet64)" }',
      '"load $((Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average)"',
    ].join('; ')
    const ran = await $.process.run(['powershell', '-NoProfile', '-Command', script], { timeoutMs: 10_000, env: OWN_ENV })
    const sample = parseWinSample(ran.stdout)
    return { cpuByPid: sample.cpu, memMb: sample.memMb, hostPct: sample.hostPct }
  }
  const ran = await $.process.run(['ps', '-o', '%cpu=,rss=', '-p', String(id)], { timeoutMs: 10_000, env: OWN_ENV })
  const [cpu, rss] = ran.stdout.trim().split(/\s+/).map(Number)
  return { cpuPct: finite(cpu), memMb: finite(rss === undefined ? undefined : rss / 1024) }
}

// Called by register's clock while the Monitor pane shows the Top tab.
export async function cctopTick($: EngineInterface, s: Switches, now: number) {
  if (isSampling || now - lastSampleAt < s.cctopSampleMs) return
  isSampling = true
  lastSampleAt = now
  try {
    pid ??= await findPid($)
    const all = Object.values(await read($, agents))
    const proc: Measured = pid === undefined ? {} : await measure($, pid)

    let cpuPct = proc.cpuPct
    if (proc.cpuByPid !== undefined) {
      cpuPct = cpuPercent(lastCpu?.byPid, proc.cpuByPid, now - (lastCpu?.t ?? now))
      lastCpu = { t: now, byPid: proc.cpuByPid }
    }

    const sample: MonitorSample = {
      t: now,
      cpuPct,
      memMb: proc.memMb,
      hostPct: proc.hostPct,
      tokens: all.reduce((n, a) => n + totalTokens(a.tokens), 0),
      tools: all.reduce((n, a) => n + a.toolCalls, 0),
    }
    await update($, samples, list => [...list, sample].slice(-KEEP))
  } finally {
    isSampling = false
  }
}

// Per-minute rates between consecutive cumulative samples.
function rates(list: readonly MonitorSample[], pick: (s: MonitorSample) => number): number[] {
  const out: number[] = []
  for (let i = 1; i < list.length; i++) {
    const a = list[i - 1]!
    const b = list[i]!
    const minutes = (b.t - a.t) / 60_000
    out.push(minutes > 0 ? Math.max(0, (pick(b) - pick(a)) / minutes) : 0)
  }
  return out
}

// `alarm`: a gauge where full is bad (context, a rate limit, errors), which pulses once nearly full.
export type Tile = { label: string; value: string; values: readonly number[]; color: string; gauge?: number; alarm?: boolean }

const esc = (x: string) => x.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const r1 = (n: number) => Math.round(n * 10) / 10
const SANS = 'Segoe UI Variable, Segoe UI, system-ui, -apple-system, sans-serif'
const MONO = 'Cascadia Code, JetBrains Mono, ui-monospace, Consolas, monospace'

// What moves in a drawing, and the time it is drawn at.
export type Fx = { now: number; motion: Motion }

// Where each gauge stood, so a new value sweeps there from the old one instead of jumping.
const tweens = new Map<string, { from: number; to: number; at: number }>()
export const TWEEN_S = 0.7

export function tween(key: string, to: number, now: number): { from: number; begin?: string } {
  const was = tweens.get(key)
  let cur = was ?? { from: 0, to, at: now }
  if (was !== undefined && Math.abs(was.to - to) > 1e-6) {
    const age = (now - was.at) / 1000
    cur = { from: age >= TWEEN_S ? was.to : was.from + (was.to - was.from) * Math.max(0, age / TWEEN_S), to, at: now }
  }
  tweens.set(key, cur)
  return { from: cur.from, begin: onceAt(now, cur.at, TWEEN_S) }
}

// Where a one-time sweep or reveal stands: not begun, playing, or done. A drawing kept for later redraws
// carries this in its signature, so the one kept once it is done no longer holds the sweep: a surface that
// reloads the drawing then shows it as it is, instead of playing the sweep again.
export function tweenState(key: string, now: number): 'none' | 'playing' | 'done' {
  const t = tweens.get(key)
  if (t === undefined) return 'none'
  return now >= t.at && now - t.at < TWEEN_S * 1000 ? 'playing' : 'done'
}

// The sweep states of a row of tiles' gauges.
export const gaugeStates = (tiles: readonly Tile[], now: number) => tiles.flatMap(t => (t.gauge === undefined ? [] : [tweenState(`g:${t.label}`, now)]))

// The Top tab's metric tiles: a value and an area sparkline each, or a gauge for a percentage of a whole.
// With `fx`, a gauge sweeps to a new value and pulses when nearly full, and a sparkline's newest point glows.
export function tilesSvg(tiles: readonly Tile[], width: number, fx?: Fx): string {
  const W = Math.round(Math.max(280, width))
  const per = W >= 760 ? 4 : W >= 480 ? 3 : 2
  const g = 8
  const tw = (W - g * (per - 1)) / per
  const th = 66
  const rows = Math.ceil(tiles.length / per)
  const H = rows * th + (rows - 1) * g
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`]
  tiles.forEach((tile, k) => {
    const x = (k % per) * (tw + g)
    const y = Math.floor(k / per) * (th + g)
    const id = `tt${W}k${k}`
    out.push(
      `<defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${tile.color}" stop-opacity=".35"/><stop offset="1" stop-color="${tile.color}" stop-opacity="0"/></linearGradient></defs>`,
      `<rect x="${r1(x + 0.5)}" y="${r1(y + 0.5)}" width="${r1(tw - 1)}" height="${th - 1}" rx="9" fill="#10141c" stroke="#ffffff" stroke-opacity=".08"/>`,
      `<text x="${r1(x + 11)}" y="${y + 17}" font-family="${SANS}" font-size="8.5" font-weight="600" letter-spacing="1.2" fill="#64748b">${esc(tile.label.toUpperCase())}</text>`,
      `<text x="${r1(x + 11)}" y="${y + 37}" font-family="${MONO}" font-size="16" font-weight="600" fill="#f1f5f9">${esc(tile.value)}</text>`,
    )
    const sx = x + 10
    const sw = tw - 20
    const sy = y + th - 8
    if (tile.gauge !== undefined) {
      const f = Math.max(0, Math.min(1, tile.gauge / 100))
      const c = f > 0.85 ? '#f87171' : f > 0.65 ? '#fbbf24' : tile.color
      out.push(
        `<rect x="${r1(sx)}" y="${sy - 6}" width="${r1(sw)}" height="5" rx="2.5" fill="#ffffff" fill-opacity=".07"/>`,
        `<rect x="${r1(sx)}" y="${sy - 6}" width="${r1(Math.max(2, sw * f))}" height="5" rx="2.5" fill="${c}">${gaugeMotion(tile.label, f, sw, fx, tile.alarm === true)}</rect>`,
      )
    } else if (tile.values.length > 1) {
      const vals = tile.values.slice(-40)
      const max = Math.max(...vals, 1e-9)
      const step = sw / (vals.length - 1)
      const h = 18
      const pts = vals.map((v, i) => `${r1(sx + i * step)},${r1(sy - (v / max) * h)}`)
      out.push(
        `<path d="M${r1(sx)},${sy} L${pts.join(' L')} L${r1(sx + sw)},${sy} Z" fill="url(#${id})"/>`,
        `<path d="M${pts.join(' L')}" fill="none" stroke="${tile.color}" stroke-width="1.4" stroke-linejoin="round"/>`,
      )
      if (fx !== undefined && fx.motion !== 'off') {
        const lx = r1(sx + (vals.length - 1) * step)
        const ly = r1(sy - (vals[vals.length - 1]! / max) * h)
        out.push(`<circle cx="${lx}" cy="${ly}" r="2" fill="${tile.color}"/>`)
        if (fx.motion === 'full') {
          const begin = loopAt(fx.now, 1.6)
          out.push(
            `<circle cx="${lx}" cy="${ly}" r="2" fill="none" stroke="${tile.color}"><animate attributeName="r" values="2;7.5" dur="1.6s" begin="${begin}" repeatCount="indefinite"/><animate attributeName="stroke-opacity" values=".85;0" dur="1.6s" begin="${begin}" repeatCount="indefinite"/></circle>`,
          )
        }
      }
    } else {
      out.push(`<line x1="${r1(sx)}" x2="${r1(sx + sw)}" y1="${sy - 1}" y2="${sy - 1}" stroke="#ffffff" stroke-opacity=".1" stroke-dasharray="2 3"/>`)
    }
  })
  out.push('</svg>')
  return out.join('')
}

// A gauge's motion: a sweep from where it stood to its new value, and a pulse once it is nearly full.
function gaugeMotion(label: string, f: number, sw: number, fx: Fx | undefined, alarm: boolean): string {
  if (fx === undefined || fx.motion === 'off') return ''
  const tw = tween(`g:${label}`, f, fx.now)
  const sweep = tw.begin === undefined ? '' : `<animate attributeName="width" from="${r1(Math.max(2, sw * tw.from))}" to="${r1(Math.max(2, sw * f))}" dur="${TWEEN_S}s" begin="${tw.begin}" fill="freeze"/>`
  const pulse = alarm && f > 0.85 ? `<animate attributeName="fill-opacity" values="1;.4;1" dur="1.1s" begin="${loopAt(fx.now, 1.1)}" repeatCount="indefinite"/>` : ''
  return sweep + pulse
}

// The Top tab of the Monitor pane: metric tiles and a per-agent table.
export async function cctopBody($: EngineInterface, e: RenderInput<'Pane'>, s: Switches) {
  const ui = $.ui.resolve(e)
  const { Box, Button, Text } = ui
  const Svg = 'Svg' in ui ? ui.Svg : undefined
  const t = rowText(e.surface, s.density)
  const list = await read($, samples)
  const u = await read($, usage)
  const known = await read($, agents)
  const sort = await read($, cctopSort)
  const cols = e.props.bodyColumns
  const last = list[list.length - 1]
  const tokRate = rates(list, x => x.tokens)
  const callRate = rates(list, x => x.tools)
  const lastOf = (v: readonly number[]) => (v.length === 0 ? '-' : fmtTokens(Math.round(v[v.length - 1]!)))

  const tiles: Tile[] = [
    { label: 'tokens / min', value: lastOf(tokRate), values: tokRate, color: '#d97757' },
    { label: 'calls / min', value: lastOf(callRate), values: callRate, color: '#34d399' },
    { label: 'context', value: u.contextPct === undefined ? '-' : `${u.contextPct.toFixed(0)}%`, values: [], color: '#a78bfa', gauge: u.contextPct ?? 0, alarm: true },
    { label: 'claude cpu', value: last?.cpuPct === undefined ? '-' : `${last.cpuPct.toFixed(0)}%`, values: list.map(x => x.cpuPct ?? 0), color: '#60a5fa' },
    { label: 'claude mem', value: last?.memMb === undefined ? '-' : `${last.memMb.toFixed(0)} MB`, values: list.map(x => x.memMb ?? 0), color: '#22d3ee' },
    { label: 'host cpu', value: last?.hostPct === undefined ? '-' : `${last.hostPct.toFixed(0)}%`, values: list.map(x => x.hostPct ?? 0), color: '#fbbf24' },
    ...u.rateLimits.map(r => ({ label: r.kind, value: `${r.percentUsed.toFixed(0)}%`, values: [] as number[], color: '#f472b6', gauge: r.percentUsed, alarm: true })),
  ]

  const key = (a: MonitorAgent) => (sort === 'calls' ? a.toolCalls : totalTokens(a.tokens))
  const rows = Object.entries(known).sort(([, a], [, b]) => key(b) - key(a))

  // Columns in cells; the narrow pane drops model, then cache, before squeezing the name.
  const showModel = cols >= 60
  const showCache = cols >= 50
  const C = { model: 11, in: 7, out: 7, cache: 5, calls: 5, wall: 7 }
  const fixed = (showModel ? C.model : 0) + C.in + C.out + (showCache ? C.cache : 0) + C.calls + C.wall + 6
  const nameW = Math.max(10, Math.min(28, cols - fixed))
  const isGraphic = e.surface !== 'terminal'
  const cell = (k: string, w: number, text: string, opts: { right?: boolean; color?: string; dim?: boolean; bold?: boolean } = {}) => (
    <Box key={k} width={w} justifyContent={opts.right ? 'flex-end' : 'flex-start'}>
      <Text color={opts.color} dimColor={opts.dim} bold={opts.bold} {...t}>
        {text}
      </Text>
    </Box>
  )
  const header = (
    <Box key="th" flexDirection="row" gap={1} paddingX={1} backgroundColor={isGraphic ? '#1e2430' : undefined}>
      {cell('h:n', nameW + 2, 'AGENT', { dim: true, bold: true })}
      {showModel && cell('h:m', C.model, 'MODEL', { dim: true, bold: true })}
      {cell('h:i', C.in, 'IN', { right: true, dim: true, bold: true })}
      {cell('h:o', C.out, 'OUT', { right: true, dim: true, bold: true })}
      {showCache && cell('h:c', C.cache, 'CACHE', { right: true, dim: true, bold: true })}
      {cell('h:k', C.calls, 'CALLS', { right: true, dim: true, bold: true })}
      {cell('h:w', C.wall, 'WALL', { right: true, dim: true, bold: true })}
    </Box>
  )
  const totals = rows.reduce(
    (n, [, a]) => ({ in: n.in + a.tokens.in, out: n.out + a.tokens.out, calls: n.calls + a.toolCalls }),
    { in: 0, out: 0, calls: 0 },
  )

  // Kept string for string until a tile changes, so the surface swaps it once a sample, not at every redraw.
  const now = await $.clock.now()
  const px = Math.max(280, Math.min(1600, (cols - 1) * 7.8))
  const tilesSrc = steady(`tiles:top:${e.surface}`, JSON.stringify([tiles, px, s.motion, gaugeStates(tiles, now)]), now, Number.POSITIVE_INFINITY, () => tilesSvg(tiles, px, { now, motion: s.motion }))
  return (
    <Box flexDirection="column" gap={1}>
      {Svg !== undefined ? (
        <Svg source={tilesSrc} width={svgSize(tilesSrc)?.width} height={svgSize(tilesSrc)?.height} alt={tiles.map(x => `${x.label} ${x.value}`).join(', ')} />
      ) : (
        <Box flexDirection="column">
          {tiles.map(x => (
            <Text key={`s:${x.label}`} {...t}>
              <Text dimColor>{x.label.padEnd(12)}</Text> <Text color={x.color}>{spark(x.gauge !== undefined ? [x.gauge] : x.values, Math.max(10, Math.min(40, cols - 26)))}</Text> {x.value}
            </Text>
          ))}
        </Box>
      )}
      {list.length < 2 && <Text dimColor {...t}>Sampling every {Math.round(s.cctopSampleMs / 1000)}s while this tab is open…</Text>}
      <Box flexDirection="row" gap={1}>
        <Text dimColor {...t}>
          sort
        </Text>
        <Button key="sort-tokens" label="tokens" hotkey="t" variant={sort === 'tokens' ? 'primary' : undefined} onPress={() => update($, cctopSort, () => 'tokens')} />
        <Button key="sort-calls" label="calls" hotkey="c" variant={sort === 'calls' ? 'primary' : undefined} onPress={() => update($, cctopSort, () => 'calls')} />
      </Box>
      <Box flexDirection="column" borderStyle="round" borderDimColor>
        {header}
        {rows.length === 0 && (
          <Box paddingX={1}>
            <Text dimColor {...t}>
              No agents measured yet.
            </Text>
          </Box>
        )}
        {rows.map(([id, a], k) => {
          const input = a.tokens.in + a.tokens.cacheR + a.tokens.cacheW
          const hit = input === 0 ? 0 : (a.tokens.cacheR / input) * 100
          const isLive = a.status === 'running'
          const name = id === MAIN ? 'main' : a.description || `${a.type}:${id.slice(0, 4)}`
          const mc = modelColor(a.model)
          return (
            <Box key={`r:${id}`} flexDirection="row" gap={1} paddingX={1} backgroundColor={isGraphic && k % 2 === 1 ? '#141922' : undefined}>
              <Box key="n" width={nameW + 2}>
                <Text color={mc} {...t}>
                  {isLive ? '● ' : '○ '}
                </Text>
                <Text bold={isLive} {...t}>
                  {clip(name, nameW)}
                </Text>
              </Box>
              {showModel && cell('m', C.model, shortModel(a.model) || '—', { color: mc })}
              {cell('i', C.in, fmtTokens(a.tokens.in), { right: true })}
              {cell('o', C.out, fmtTokens(a.tokens.out), { right: true })}
              {showCache && cell('c', C.cache, `${hit.toFixed(0)}%`, { right: true, dim: hit === 0 })}
              {cell('k', C.calls, String(a.toolCalls), { right: true })}
              {cell('w', C.wall, fmtAge((isLive ? (last?.t ?? a.lastActivityAt) : a.lastActivityAt) - a.startedAt), { right: true, dim: !isLive })}
            </Box>
          )
        })}
        {rows.length > 1 && (
          <Box key="tf" flexDirection="row" gap={1} paddingX={1} backgroundColor={isGraphic ? '#1e2430' : undefined}>
            {cell('f:n', nameW + 2, `total · ${rows.length}`, { dim: true, bold: true })}
            {showModel && cell('f:m', C.model, '', {})}
            {cell('f:i', C.in, fmtTokens(totals.in), { right: true, bold: true })}
            {cell('f:o', C.out, fmtTokens(totals.out), { right: true, bold: true })}
            {showCache && cell('f:c', C.cache, '', {})}
            {cell('f:k', C.calls, String(totals.calls), { right: true, bold: true })}
            {cell('f:w', C.wall, '', {})}
          </Box>
        )}
      </Box>
      <Text dimColor {...t}>
        CPU and memory are for the Claude process and its child shells; subagents share that process.
      </Text>
    </Box>
  )
}
