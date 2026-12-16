// The Railmap's plan: which file it is, its run graph, and the status file its executor keeps beside it.
// The plan is found from what the session does (a do command, a touched status file, a plan it reads),
// named with /railmap, or given by the railPlan option; both files are read again whenever they change.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, On } from 'claude-code'

import type { MonitorRail } from '../../types'
import { blockTail, deriveGraph, findBlock, graphOf, hasOpenFence, parseStatus, statusStrays } from './railgraph'
import type { Switches } from './switches'

const rail = atom({ plugin: 'definitive-monitor-lite', key: 'rail' } as const, {} as MonitorRail)

type Source = NonNullable<MonitorRail['source']>
// A plan found a stronger way replaces one found a weaker way; equal ways, the newer one.
const RANK: Record<Source, number> = { option: 0, read: 1, status: 2, skill: 3, do: 4, command: 5 }
// The ways the user names a plan. Only such a plan is ever written to: one that the model's tool calls
// point at is drawn and left alone.
const NAMED_BY_USER: ReadonlySet<Source> = new Set<Source>(['option', 'do', 'command'])
const CHECK_EVERY_MS = 2_000

// What the files looked like when last read ("mtime:size"), so an unchanged file is not read again.
let seenPath: string | undefined
let planSeen: string | undefined
let statusSeen: string | undefined
let checkedAt = Number.NEGATIVE_INFINITY
let isChecking = false
let hasRunning = false

// Whether a phase is running: the tab's elapsed times then move with the clock.
export const railIsRunning = () => hasRunning

const slashes = (p: string) => p.replace(/\\/g, '/')
const isAbsolute = (p: string) => /^(?:[A-Za-z]:)?\//.test(p)
// A network path (//host/share/x.md): looking at one signs in to its host.
const isNetwork = (p: string) => p.startsWith('//')

async function absolute($: EngineInterface, path: string): Promise<string> {
  const p = slashes(path.trim().replace(/^@/, ''))
  if (isAbsolute(p)) return p
  const cwd = slashes(await $.session.cwd()).replace(/\/+$/, '')
  return `${cwd}/${p.replace(/^\.\//, '')}`
}

// The status file that goes with a plan: its name with .status.json in place of .md.
export const statusPathOf = (plan: string) => `${plan.replace(/\.[A-Za-z0-9]+$/, '')}.status.json`

// The first Markdown file a command's arguments name.
export function planInText(text: string): string | undefined {
  const m = /"([^"\n]+\.md)"|'([^'\n]+\.md)'|(\S+\.md)(?![\w.-])/i.exec(text)
  return m === null ? undefined : (m[1] ?? m[2] ?? m[3])
}

// The arguments of a do command, when the prompt is one: "/do plans/x.md", "/claude-mem:do plans/x.md".
export function doArgs(prompt: string): string | undefined {
  return /^\s*\/(?:[\w.-]+:)?do(?:\s+([\s\S]*))?$/.exec(prompt)?.[1]
}

async function fileSeen($: EngineInterface, path: string): Promise<string | undefined> {
  const st = await $.fs.stat(path).catch(() => undefined)
  return st === undefined || st.kind !== 'file' ? undefined : `${st.mtimeMs}:${st.size}`
}

// A plan the session points at: taken when it is a file and no stronger find stands.
async function offer($: EngineInterface, s: Switches, path: string, source: Source) {
  const full = await absolute($, path)
  // A network path is followed only under the session's own folder; any other is named with /railmap or the option.
  if (isNetwork(full) && !full.startsWith(`${slashes(await $.session.cwd()).replace(/\/+$/, '')}/`)) return
  const cur = await read($, rail)
  if (cur.path !== undefined && cur.source !== undefined && RANK[cur.source] > RANK[source]) return
  if (cur.path === full) {
    // The same plan, found a stronger way: a plan first only read is now being run.
    if (cur.source !== source && RANK[source] > RANK[cur.source ?? 'option']) {
      await update($, rail, r => ({ ...r, source }))
      seenPath = undefined
      await railCheck($, s, true)
    }
    return
  }
  if ((await fileSeen($, full)) === undefined) return
  await update($, rail, () => ({ path: full, source }))
  await railCheck($, s, true)
}

// A prompt was sent: a do command the user typed names the plan it runs.
export async function railPrompt($: EngineInterface, s: Switches, text: string) {
  const args = doArgs(text)
  const plan = args === undefined ? undefined : planInText(args)
  if (plan !== undefined) await offer($, s, plan, 'do')
}

// Whether a tool call can point at a plan at all; every other call costs the Railmap nothing.
export function railCares(tool: string, input: Record<string, unknown>): boolean {
  if (tool === 'Skill') return true
  if (tool !== 'Read' && tool !== 'Write' && tool !== 'Edit') return false
  return typeof input.file_path === 'string' && /\.(?:md|status\.json)$/i.test(input.file_path)
}

// A tool call ended: the do skill names its plan, an executor touches the status file, a session reads its plan.
export async function railCall($: EngineInterface, s: Switches, tool: string, input: Record<string, unknown>) {
  if (tool === 'Skill') {
    if (!/(?:^|:)do$/.test(String(input.skill ?? ''))) return
    const plan = planInText(String(input.args ?? ''))
    if (plan !== undefined) await offer($, s, plan, 'skill')
    return
  }
  if (tool !== 'Read' && tool !== 'Write' && tool !== 'Edit') return
  const path = typeof input.file_path === 'string' ? slashes(input.file_path) : ''
  if (/\.status\.json$/i.test(path)) return offer($, s, path.replace(/\.status\.json$/i, '.md'), 'status')
  if (tool !== 'Read' || !/\.md$/i.test(path)) return
  const cur = await read($, rail)
  if (cur.source !== undefined && RANK[cur.source] > RANK.read) return
  // A plan by its folder, or by the block it carries.
  if (/(?:^|\/)plans?\//i.test(path)) return offer($, s, path, 'read')
  const text = await $.fs.read(await absolute($, path)).catch(() => '')
  if (findBlock(text) !== undefined) await offer($, s, path, 'read')
}

// /railmap <file> names the plan; /railmap auto goes back to finding it.
export async function railPin($: EngineInterface, s: Switches, arg: string): Promise<string> {
  if (arg === 'auto') {
    await update($, rail, () => ({}))
    seenPath = undefined
    await railCheck($, s, true)
    const now = (await read($, rail)).path
    return now === undefined ? 'Railmap: no plan named. It shows the next plan the session runs.' : `Railmap: back to the railPlan option (${now}).`
  }
  const full = await absolute($, planInText(arg) ?? arg.replace(/^["']|["']$/g, ''))
  if ((await fileSeen($, full)) === undefined) return `Railmap: no such file: ${full}`
  await update($, rail, () => ({ path: full, source: 'command' as const }))
  await railCheck($, s, true)
  const r = await read($, rail)
  return r.graph !== undefined ? `Railmap: ${full} (${r.graph.groups.length} groups).` : `Railmap: ${full}: ${r.error ?? 'no graph'}`
}

// Reads the plan and its status file when either changed; `force` reads them whatever they look like.
export async function railCheck($: EngineInterface, s: Switches, force = false) {
  if (isChecking) return
  isChecking = true
  try {
    const cur = await read($, rail)
    let path = cur.path
    let source = cur.source
    // With nothing found, the option's file; it follows the option when that changes.
    if (path === undefined || source === 'option' || source === undefined) {
      const named = s.railPlan === '' ? undefined : await absolute($, s.railPlan)
      if (named === undefined) {
        if (path !== undefined) await update($, rail, () => ({}))
        hasRunning = false
        return
      }
      path = named
      source = 'option'
    }
    const statusPath = statusPathOf(path)
    const planNow = await fileSeen($, path)
    const statusNow = await fileSeen($, statusPath)
    const isSamePlan = path === seenPath && planNow === planSeen
    if (!force && isSamePlan && statusNow === statusSeen) return

    const next: MonitorRail = { path, source }
    let planAfter = planNow
    if (planNow === undefined) next.error = 'The plan file is not there.'
    else if (!force && isSamePlan && cur.path === path) {
      if (cur.graph !== undefined) next.graph = cur.graph
      if (cur.error !== undefined) next.error = cur.error
      if (cur.derived !== undefined) next.derived = cur.derived
    } else {
      const text = await $.fs.read(path).catch(() => undefined)
      const got = text === undefined ? undefined : graphOf(text)
      if (text === undefined || got === undefined) next.error = 'The plan file cannot be read.'
      else if (got.graph !== undefined) next.graph = got.graph
      else if (got.hasBlock) next.error = `${got.error}.`
      else if (!s.railGenerate) next.error = 'The plan has no run-graph block, and making one from its group headers is switched off (the railGenerate option).'
      else {
        const made = deriveGraph(text, path.replace(/^.*\//, '').replace(/\.[A-Za-z0-9]+$/, ''))
        if (made.graph === undefined) next.error = `The plan has no run-graph block, and none could be made from its group headers: ${made.error}. Nothing was written.`
        else if (!NAMED_BY_USER.has(source)) {
          // Found from the model's tool calls, not named by the user: drawn from its prose, the file left as it is.
          next.graph = made.graph
          next.derived = 'shown'
        } else if (text.includes('�')) next.error = 'The plan has no run-graph block, and none was added: the file is not UTF-8 text.'
        else if (hasOpenFence(text)) next.error = 'The plan has no run-graph block, and none was added: a code fence in the plan is not closed.'
        else if ((await fileSeen($, path)) !== planNow) return
        else {
          // Added at the end of the file; what it held is written back unchanged before it.
          const version = (await $.fs.stat(path)).version
          const whole = text + blockTail(text, made.graph)
          if (version === undefined) await $.fs.write(path, whole)
          else if (!(await $.fs.write(path, whole, { ifVersion: version })).isSet) return
          planAfter = await fileSeen($, path)
          next.graph = made.graph
          next.derived = 'added'
        }
      }
    }

    let statusRead = statusNow
    if (statusNow !== undefined && next.graph !== undefined) {
      const text = await $.fs.read(statusPath).catch(() => undefined)
      const got = text === undefined ? { error: 'it cannot be read' } : parseStatus(text)
      if (got.status !== undefined) {
        next.status = got.status
        const strays = statusStrays(next.graph, got.status)
        if (strays.length > 0) next.statusNote = `The status file lists ${strays.length === 1 ? 'a phase' : 'phases'} the graph does not have: ${strays.slice(0, 8).join(', ')}.`
      } else {
        // Caught half written: the last good one stays, and the next tick reads it again.
        if (cur.path === path && cur.status !== undefined) next.status = cur.status
        next.statusNote = `The status file was skipped: ${got.error}.`
        statusRead = 'again'
      }
    }
    seenPath = path
    planSeen = planAfter
    statusSeen = statusRead
    hasRunning = Object.values(next.status?.phases ?? {}).some(p => p.state === 'running')
    if (JSON.stringify(next) !== JSON.stringify(cur)) await update($, rail, () => next)
  } finally {
    isChecking = false
  }
}

// On the clock: every couple of seconds, a look at both files.
export async function railTick($: EngineInterface, s: Switches, now: number) {
  if (now - checkedAt < CHECK_EVERY_MS) return
  checkedAt = now
  await railCheck($, s)
}

export function railWatch(on: On, s: Switches) {
  on('prompt.submit', async ($, e, next) => {
    await railPrompt($, s, e.text).catch(() => undefined)
    return next(e)
  }).catch(($, e, next) => next(e))
}
