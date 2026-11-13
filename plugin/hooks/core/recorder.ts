// The session log: everything the session does, as it happens, in one append-only file.
//
// File: <log folder>/session_<name>.log (or the recordName pattern, e.g. cmom_[name].log), NDJSON (JSON Lines): UTF-8, one JSON object per line,
// appended as the session runs, so a crash loses at most the last few seconds, any line can
// be read alone, and grep, jq or a replay script can stream it without loading it whole.
// Every line has `k` (its kind), `seq` (order across the file) and `t` (epoch milliseconds).
//
//   head   {k,seq,t,v,session,title,cwd,plugin}            a run starts (again after a reload)
//   in     {k,seq,t,ev,agent?,data}                        an engine event starts: its input
//   out    {k,seq,t,of,ev,dur,data}                        that event's result (`of` = its in's seq)
//   err    {k,seq,t,of,ev,dur,error}                       that event failed
//   step   {k,seq,t,agent,turn,step,model,effort?,msgs}    a model request goes out
//   block  {k,seq,t,t0,agent,turn,step,i,kind,text|tool}   one finished block of the reply: thinking,
//                                                          text, or a tool call with its whole input
//   stop   {k,seq,t,agent,turn,step,reason,usage}          the reply ended
//   msg    {k,seq,t,agent,i,role,content}                  a message of the conversation the model is
//                                                          sent (prompts, tool results, subagent tasks
//                                                          and answers), each logged once
//   frame  {k,seq,t,key?,set?,agents?,ops?,say?}           what Claude-Monitor shows: a keyframe every
//                                                          minute, else what changed that second
//
// Strings over STRING_MAX characters are cut, with the cut length noted in place.
import { atom, read } from 'claude-code'
import type { EngineInterface, On, TurnStepChunk, TurnStepInput } from 'claude-code'

import type { DeckAgent, DeckOp, DeckPlan, DeckTask, DeckTurn, DeckUsage } from '../../types'
import type { DeckState } from './live'
import { buildLive } from './live'
import { MAIN } from './state'
import type { Switches } from './switches'

const agents = atom({ plugin: 'agentdeck', key: 'agents' } as const, {} as Record<string, DeckAgent>)
const ops = atom({ plugin: 'agentdeck', key: 'ops' } as const, [] as DeckOp[])
const plan = atom({ plugin: 'agentdeck', key: 'plan' } as const, { items: [] } as DeckPlan)
const turn = atom({ plugin: 'agentdeck', key: 'turn' } as const, { isRunning: false, startedAt: 0, spawned: 0, finished: 0 } as DeckTurn)
const tasks = atom({ plugin: 'agentdeck', key: 'tasks' } as const, [] as DeckTask[])
const usage = atom({ plugin: 'agentdeck', key: 'usage' } as const, { rateLimits: [] } as DeckUsage)

export const LOG_VERSION = 2
const KEY_EVERY_MS = 60_000
const FRAME_EVERY_MS = 1_000
const FLUSH_EVERY_MS = 2_000
const FLUSH_AT_CHARS = 1_000_000
export const STRING_MAX = 1_000_000

// Events not logged: the drawing, the plugin's own plumbing (state, files, processes, clock),
// and read-only queries the monitor makes every second. turn.step has its own lines.
const SKIP = /^(ui\.|state\.|fs\.|store\.|clock\.|env\.|process\.|config\.|settings\.read|command\.describe|audio\.|plugin\.|engine\.|agent\.list|turn\.step|session\.(id|cwd|root|model|turns|repo|surface|surfaces|identity|usage|authorize|messages)$)/
// Events whose result repeats from call to call: logged only when it differs from the last.
const DEDUPE = new Set(['prompt.compose'])

export type Recorded = DeckState & { usage: DeckUsage }

// JSON that never throws: long strings cut, cycles and functions dropped, bigints as text.
export function toJson(value: unknown): string {
  const seen = new WeakSet<object>()
  return JSON.stringify(value, (_k, v: unknown) => {
    if (typeof v === 'string') return v.length > STRING_MAX ? `${v.slice(0, STRING_MAX)}…[cut ${v.length - STRING_MAX} chars]` : v
    if (typeof v === 'bigint') return v.toString()
    if (typeof v === 'function' || typeof v === 'symbol') return undefined
    if (typeof v === 'object' && v !== null) {
      if (seen.has(v)) return '[cycle]'
      seen.add(v)
      if (Symbol.asyncIterator in v) return '[stream]'
    }
    return v
  }) ?? 'null'
}

// The monitor's state as frames: a keyframe when one is due, else only what changed.
export class FrameDiff {
  private last: Record<string, string> = {}
  private agentJson = new Map<string, string>()
  private opJson = new Map<string, string>()
  private said = ''
  private keyAt = Number.NEGATIVE_INFINITY

  forceKey() {
    this.keyAt = Number.NEGATIVE_INFINITY
  }

  frame(st: Recorded, now: number, say: string): Record<string, unknown> | undefined {
    const set: Record<string, unknown> = {}
    for (const k of ['turn', 'plan', 'tasks', 'usage'] as const) {
      const j = JSON.stringify(st[k])
      if (j !== this.last[k]) {
        set[k] = st[k]
        this.last[k] = j
      }
    }
    const ag: Record<string, DeckAgent | null> = {}
    for (const [id, a] of Object.entries(st.agents)) {
      const j = JSON.stringify(a)
      if (j !== this.agentJson.get(id)) {
        ag[id] = a
        this.agentJson.set(id, j)
      }
    }
    for (const id of [...this.agentJson.keys()]) {
      if (st.agents[id] === undefined) {
        ag[id] = null
        this.agentJson.delete(id)
      }
    }
    const changedOps = st.ops.filter(o => {
      const j = JSON.stringify(o)
      if (j === this.opJson.get(o.id)) return false
      this.opJson.set(o.id, j)
      return true
    })
    const sayChanged = say !== this.said
    this.said = say
    if (Object.keys(set).length === 0 && Object.keys(ag).length === 0 && changedOps.length === 0 && !sayChanged) return undefined
    if (now - this.keyAt >= KEY_EVERY_MS) {
      this.keyAt = now
      this.opJson = new Map(st.ops.map(o => [o.id, JSON.stringify(o)]))
      return { key: true, set: { turn: st.turn, plan: st.plan, tasks: st.tasks, usage: st.usage }, agents: st.agents, ops: st.ops, say }
    }
    return {
      ...(Object.keys(set).length > 0 ? { set } : {}),
      ...(Object.keys(ag).length > 0 ? { agents: ag } : {}),
      ...(changedOps.length > 0 ? { ops: changedOps } : {}),
      ...(sayChanged ? { say } : {}),
    }
  }
}

export const sanitizeName = (name: string) =>
  name
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 60) || 'session'

// The log's file name from the name option: empty, session_<name>.log; a pattern with [name]
// (cmom_[name].log), that pattern with the session's name in it; any other text, session_<text>.log.
export function logFileName(option: string, sessionName: string): string {
  const pattern = option.trim()
  if (pattern === '') return `session_${sanitizeName(sessionName)}.log`
  if (!pattern.includes('[name]')) return `session_${sanitizeName(pattern.replace(/\.log$/i, ''))}.log`
  const stem = pattern
    .replace(/\.log$/i, '')
    .split('[name]')
    .map(part => part.replace(/[^A-Za-z0-9._-]+/g, '-'))
    .join(sanitizeName(sessionName))
    .replace(/^[-.]+|[-.]+$/g, '')
  return `${stem.slice(0, 100) || 'session'}.log`
}

export async function logDir($: EngineInterface, s: Switches): Promise<string> {
  if (s.recordDir !== '') return s.recordDir.replace(/[\\/]+$/, '')
  const home = (await $.env.get('USERPROFILE')) || (await $.env.get('HOME')) || '.'
  return `${home.replace(/\\/g, '/')}/.claude/claude-monitor`
}

// The writer: lines wait in memory and go to the end of the file every couple of seconds.
let seq = 0
let lastT = 0
let frameAt = Number.NEGATIVE_INFINITY
let isFraming = false
let frameError = ''
let pending: string[] = []
let pendingChars = 0
let path: string | undefined
let opening: Promise<string> | undefined
let isFlushing = false
let flushedAt = 0
let failures = 0
let title: string | undefined
let isWindows: boolean | undefined
const diff = new FrameDiff()
const lastOut = new Map<string, string>()
const seenMessages = new Map<string, number>()

function push(line: Record<string, unknown>) {
  seq++
  // Lines are pushed in file order; a time read before an await never steps the file back.
  const t = typeof line.t === 'number' ? Math.max(line.t, lastT) : lastT
  lastT = t
  const text = toJson({ seq, ...line, t })
  pending.push(text)
  pendingChars += text.length + 1
}

export function noteTitle(t: unknown) {
  if (typeof t === 'string' && t.trim() !== '') title = t.trim()
}

export function recordPath(): string | undefined {
  return path
}

// Opens the file on first need: this session's earlier file, else the name logFileName gives, else that name with the id.
async function openFile($: EngineInterface, s: Switches): Promise<string> {
  const dir = await logDir($, s)
  const session = await $.session.id()
  const known = await $.store.get(`log:${session}`).catch(() => undefined)
  if (typeof known === 'string') return known
  const name = logFileName(s.recordName, title || session.slice(0, 8))
  let file = `${dir}/${name}`
  if (await $.fs.exists(file)) file = `${dir}/${name.replace(/\.log$/, `-${session.slice(0, 6)}.log`)}`
  await $.fs.write(file, '')
  await $.store.set(`log:${session}`, file).catch(() => undefined)
  return file
}

async function append($: EngineInterface, file: string, text: string) {
  isWindows ??= (await $.env.get('OS')) === 'Windows_NT'
  const argv = isWindows
    ? ['powershell', '-NoProfile', '-NonInteractive', '-Command', "$i=[Console]::OpenStandardInput(); $f=[IO.File]::Open($env:CM_LOG,'Append','Write','ReadWrite'); $i.CopyTo($f); $f.Close()"]
    : ['sh', '-c', 'cat >> "$CM_LOG"']
  const ran = await $.process.run(argv, { stdin: text, env: { CM_LOG: file }, timeoutMs: 60_000 })
  if (ran.exitCode !== 0) throw new Error(`append exited ${ran.exitCode}`)
}

export async function recordFlush($: EngineInterface, s: Switches) {
  if (isFlushing || pending.length === 0) return
  isFlushing = true
  const lines = pending
  pending = []
  pendingChars = 0
  try {
    opening ??= openFile($, s)
    path = await opening
    await append($, path, `${lines.join('\n')}\n`)
    failures = 0
  } catch (err) {
    // Keep the lines for the next try; say so once.
    pending = [...lines, ...pending]
    pendingChars = pending.reduce((n, l) => n + l.length + 1, 0)
    opening = undefined
    if (++failures === 3) $.ui.toast(`Session log: cannot write (${String(err)}). Lines are kept and retried.`)
  } finally {
    flushedAt = await $.clock.now()
    isFlushing = false
  }
}

async function recorded($: EngineInterface): Promise<Recorded> {
  return { turn: await read($, turn), agents: await read($, agents), ops: await read($, ops), plan: await read($, plan), tasks: await read($, tasks), usage: await read($, usage) }
}

// The monitor's frame, then a flush when due. Called by register's clock every second and,
// at most once a second, after engine events: the clock's interval can end early (a refused
// period ends it), and frames must keep coming while the session works.
export async function recordTick($: EngineInterface, s: Switches, now: number) {
  if (isFraming || now - frameAt < FRAME_EVERY_MS) return
  isFraming = true
  frameAt = now
  try {
    const st = await recorded($)
    const live = buildLive(st, now)
    const f = diff.frame(st, now, `${live.hud.title} · ${live.hud.detail}`)
    if (f !== undefined) push({ k: 'frame', t: now, ...f })
  } catch (err) {
    // Said once per distinct failure, as an err line with no `in`.
    const message = String(err)
    if (message !== frameError) push({ k: 'err', t: now, ev: 'recorder.frame', dur: 0, error: message })
    frameError = message
  } finally {
    isFraming = false
  }
  if (pending.length > 0 && (now - flushedAt >= FLUSH_EVERY_MS || pendingChars >= FLUSH_AT_CHARS)) await recordFlush($, s)
}

// The messages of one conversation the log has not had yet; after a compaction, all of them again.
async function logMessages($: EngineInterface, agentId: string | undefined, now: number) {
  const key = agentId ?? MAIN
  const got = agentId === undefined ? await $.session.messages({ as: 'api' }) : await $.session.messages({ as: 'api', agentId })
  if (!Array.isArray(got)) return
  let from = seenMessages.get(key) ?? 0
  if (got.length < from) {
    push({ k: 'compact', t: now, agent: key, before: from, after: got.length })
    from = 0
  }
  for (let i = from; i < got.length; i++) push({ k: 'msg', t: now, agent: key, i, role: got[i]!.role, content: got[i]!.content })
  seenMessages.set(key, got.length)
}

// The model's stream, passed through: the request going out, each block of the reply whole, and how it stopped.
// The collector's turn.step hook runs its stream through this (one turn.step hook per plugin).
export async function* recordStep($: EngineInterface, e: TurnStepInput, stream: AsyncIterable<TurnStepChunk>): AsyncGenerator<TurnStepChunk> {
  const agent = e.agentId ?? MAIN
  const base = { agent, turn: e.turnId, step: e.index }
  const t0 = await $.clock.now()
  await logMessages($, e.agentId, t0).catch(() => undefined)
  push({ k: 'step', t: t0, ...base, model: e.model, effort: e.effort, msgs: e.messageCount })
  let block: { i: number; kind: string; t0: number; text: string; tool?: { id: string; name: string; input?: unknown; json: string } } | undefined
  const close = async () => {
    if (block === undefined) return
    const t = await $.clock.now()
    if (block.tool !== undefined) {
      let input = block.tool.input
      if (block.tool.json !== '') {
        try {
          input = JSON.parse(block.tool.json)
        } catch {
          input = block.tool.json
        }
      }
      push({ k: 'block', t, t0: block.t0, ...base, i: block.i, kind: 'tool', tool: { id: block.tool.id, name: block.tool.name, input } })
    } else push({ k: 'block', t, t0: block.t0, ...base, i: block.i, kind: block.kind, text: block.text })
    block = undefined
  }
  for await (const chunk of stream) {
    if (chunk.kind === 'text' || chunk.kind === 'thinking') {
      if (block?.i !== chunk.index || block.kind !== chunk.kind) {
        await close()
        block = { i: chunk.index, kind: chunk.kind, t0: await $.clock.now(), text: '' }
      }
      block.text += chunk.text
    } else if (chunk.kind === 'tool') {
      await close()
      block = { i: chunk.index, kind: 'tool', t0: await $.clock.now(), text: '', tool: { id: chunk.id, name: chunk.name, input: 'input' in chunk ? (chunk as { input?: unknown }).input : undefined, json: '' } }
    } else if (chunk.kind === 'input') {
      if (block?.tool !== undefined && block.i === chunk.index) block.tool.json += chunk.json
    } else if (chunk.kind === 'stop') {
      await close()
      push({ k: 'stop', t: await $.clock.now(), ...base, reason: chunk.stopReason, usage: chunk.usage })
    }
    yield chunk
  }
  await close()
}

// A run of the log starts: called by the recorder as session.start begins, before its `in` line.
export async function recordHead($: EngineInterface) {
  push({ k: 'head', t: await $.clock.now(), v: LOG_VERSION, plugin: 'claude-monitor', session: await $.session.id(), cwd: await $.session.cwd().catch(() => undefined), title })
  diff.forceKey()
}

// A turn ended: called from the collector's turn.complete. Its last reply is in the conversation only now.
export async function recordTurnEnd($: EngineInterface, s: Switches, agentId: string | undefined) {
  await logMessages($, agentId, await $.clock.now()).catch(() => undefined)
  if (agentId === undefined) await recordFlush($, s)
}

export function recorder(on: On, s: Switches) {
  // Every engine event: its input as it starts, its result or error as it ends.
  on('*', async ($, e, next) => {
    const ev = next.event
    if (SKIP.test(ev)) return next(e)
    const t0 = await $.clock.now()
    if (ev === 'session.start') await recordHead($)
    if (ev === 'classic.UserPromptSubmit' && typeof e === 'object' && e !== null) noteTitle((e as { session_title?: unknown }).session_title)
    const agent = typeof e === 'object' && e !== null && typeof (e as { agentId?: unknown }).agentId === 'string' ? (e as { agentId: string }).agentId : undefined
    push({ k: 'in', t: t0, ev, ...(agent !== undefined ? { agent } : {}), data: e })
    const of = seq
    try {
      const out = await next(e)
      const t = await $.clock.now()
      if (DEDUPE.has(ev)) {
        const j = toJson(out)
        if (lastOut.get(ev) === j) push({ k: 'out', t, of, ev, dur: t - t0, same: true })
        else {
          lastOut.set(ev, j)
          push({ k: 'out', t, of, ev, dur: t - t0, data: out })
        }
      } else push({ k: 'out', t, of, ev, dur: t - t0, data: out })
      await recordTick($, s, t).catch(() => undefined)
      return out
    } catch (err) {
      const t = await $.clock.now()
      push({ k: 'err', t, of, ev, dur: t - t0, error: String(err) })
      throw err
    }
  })

  on('session.end', async ($, e, next) => {
    await recordFlush($, s)
    return next(e)
  }).catch(($, e, next) => next(e))
}
