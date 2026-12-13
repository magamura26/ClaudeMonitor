// The session log: everything the session does, as it happens, in one append-only file.
//
// File: <log folder>/session_<name>.log (or the recordName pattern, e.g. cmom_[name].log), NDJSON (JSON Lines): UTF-8, one JSON object per line,
// appended as the session runs, so a crash loses at most the last few seconds, any line can
// be read alone, and grep, jq or a replay script can stream it without loading it whole.
// Every line has `k` (its kind), `seq` (order across the file) and `t` (epoch milliseconds).
//
//   head   {k,seq,t,v,ver,session,title,cwd,plugin,engine,     a run starts (again after a reload)
//           model,os,options}
//   in     {k,seq,t,ev,agent?,data | same}                     an engine event starts: its input. `same` is the seq
//                                                              of an earlier `in` of this event with equal data
//   out    {k,seq,t,of,ev,dur,data | same}                     that event's result (`of` = its in's seq)
//   err    {k,seq,t,of,ev,dur,error}                           that event failed
//   http   {k,seq,t,of,url,method,status,ok,id,cid,retry,      one HTTP call, short: `id` is the response's request-id,
//           cls,model,chars,bytes,sha256,dur,stream,           `cid` the request's x-client-request-id, sha256 and bytes
//           agent?,turn?,step?,error?}                         are of the exact request body (whole in its `in` line)
//   step   {k,seq,t,agent,turn,step,model,effort?,msgs}        a model request goes out
//   block  {k,seq,t,t0,agent,turn,step,i,kind,text|tool}       one finished block of the reply: thinking,
//                                                              text, or a tool call with its whole input
//   stop   {k,seq,t,agent,turn,step,reason,usage,first,        the reply ended: ms to its first piece, how many
//           chunks,http?,req?}                                 pieces, its http lines' `of` and its request-id
//   msg    {k,seq,t,agent,i,role,content}                      a message of the conversation the model is
//                                                              sent (prompts, tool results, subagent tasks
//                                                              and answers), each logged once
//   git    {k,seq,t,branch?,commit?,dirty}                     the working copy, when it changed
//   frame  {k,seq,t,key?,set?,agents?,ops?,say?}               what Definitive Claude Monitor shows: a keyframe every
//                                                              minute, else what changed that second. `set.rail`
//                                                              is the Railmap's plan: {path, graph, status?}
//
// Strings over STRING_MAX characters are cut, with the cut length noted in place; an HTTP request body never is.
// Credentials are kept out: the values of headers, URL parameters, environment variables and settings named like
// one (authorization, api-key, token, cookie, secret, password…) are written as [redacted], and so are such fields
// in the body of any call that is not a model request. A model request's body is logged exactly as sent.
// Beside the log, <same name>.journal.jsonl has one short line per finished turn (prompt, files, commands, answer),
// small enough to search every session at once.
import { atom, read } from 'claude-code'
import type { EngineInterface, On, TurnCompleteInput, TurnStepChunk, TurnStepInput } from 'claude-code'

import type { MonitorAgent, MonitorOp, MonitorPlan, MonitorRail, MonitorSample, MonitorTask, MonitorTurn, MonitorUsage, RailGraph, RailStatus } from '../../types'
import type { MonitorState } from './live'
import { buildLive } from './live'
import { MAIN, OWN_ENV, PLUGIN_VERSION } from './state'
import type { Switches } from './switches'

const agents = atom({ plugin: 'definitive-monitor', key: 'agents' } as const, {} as Record<string, MonitorAgent>)
const ops = atom({ plugin: 'definitive-monitor', key: 'ops' } as const, [] as MonitorOp[])
const plan = atom({ plugin: 'definitive-monitor', key: 'plan' } as const, { items: [] } as MonitorPlan)
const turn = atom({ plugin: 'definitive-monitor', key: 'turn' } as const, { isRunning: false, startedAt: 0, spawned: 0, finished: 0 } as MonitorTurn)
const tasks = atom({ plugin: 'definitive-monitor', key: 'tasks' } as const, [] as MonitorTask[])
const usage = atom({ plugin: 'definitive-monitor', key: 'usage' } as const, { rateLimits: [] } as MonitorUsage)
const samples = atom({ plugin: 'definitive-monitor', key: 'samples' } as const, [] as MonitorSample[])
const rail = atom({ plugin: 'definitive-monitor', key: 'rail' } as const, {} as MonitorRail)

export const LOG_VERSION = 3
export const JOURNAL_VERSION = 1
const KEY_EVERY_MS = 60_000
const FRAME_EVERY_MS = 1_000
const FLUSH_EVERY_MS = 2_000
const FLUSH_AT_CHARS = 1_000_000
export const STRING_MAX = 1_000_000

// Events not logged: the drawing, the plugin's own plumbing (state, files read, the clock),
// and read-only queries the monitor makes every second. turn.step has its own lines.
// Of `ui.` the log keeps what the person was shown or pressed; of `fs.`, writes; of `config.`, changes.
const SKIP = /^(ui\.(?!toast$|notify$|notice$|status$|press$|open$|close$|copy$)|state\.|fs\.(?!write$)|store\.|clock\.|env\.get$|config\.(?!set$)|settings\.read|command\.describe|audio\.|plugin\.|engine\.|agent\.list|turn\.step|session\.(id|cwd|root|model|turns|repo|surface|surfaces|identity|usage|authorize|messages|version)$)/
// Events whose input repeats from call to call (the same tool described before every prompt):
// logged whole once, then as `same`, the seq of the line that has the data.
const ONCE_IN = new Set(['tool.describe', 'agent.offer', 'command.register', 'prompt.section', 'attribution.text', 'ui.status'])
// Events whose result repeats from call to call: the same.
const ONCE_OUT = new Set(['prompt.compose', 'tool.describe', 'agent.offer', 'command.register', 'prompt.section', 'attribution.text'])
const ONCE_MAX = 5_000

// What is Definitive Claude Monitor's own doing rather than the session's: left out when the log excludes the monitor.
const OWN_COMMANDS = new Set(['monitor', 'crew', 'flow', 'procs', 'cmds', 'files', 'cctop', 'monitorusage', 'railmap', 'replay'])
const OWN_TOAST = /^(definitive-monitor:|Definitive Claude Monitor|Claude-Monitor|Session log:|Command copied$)/
const OWN_NOTIFY = /^(Done: |Agent done: |Background )/

const obj = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {})

// Names that carry a credential, whether a header, a URL parameter, an environment variable, a setting or a body field.
// `tokens` is a count (anthropic-ratelimit-tokens-remaining), not a credential.
const SECRET_NAME = /(auth|api[-_]?key|(^|[-_.])key$|token(?!s)|secret|password|passwd|cookie|credential|signature)/i
export const REDACTED = '[redacted]'

// A record with the values of its credential-named keys replaced.
function safeRecord(v: unknown): unknown {
  if (typeof v !== 'object' || v === null) return v
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, SECRET_NAME.test(k) && x !== undefined && x !== '' ? REDACTED : x]))
}

// A URL with a user:password before its host and the values of its credential-named parameters replaced (?key=…, &X-Amz-Signature=…).
export function safeUrl(url: string): string {
  return url
    // Greedy: a password may itself hold an @, so everything up to the last one before the path goes.
    .replace(/^(\s*[a-z][a-z0-9+.-]*:\/\/)[^/?#]*@/i, `$1${REDACTED}@`)
    .replace(/([?&])([^=&#]+)=([^&#]*)/g, (m, sep: string, name: string, value: string) => (SECRET_NAME.test(name) && value !== '' ? `${sep}${name}=${REDACTED}` : m))
}

// A body that is not a model request (a token exchange, a webhook): JSON and form fields named like a credential lose their values.
export function safeBody(body: string): string {
  return body
    .replace(/"([^"\\]*)"(\s*:\s*)"(?:[^"\\]|\\.)*"/g, (m, name: string, sep: string) => (SECRET_NAME.test(name) ? `"${name}"${sep}"${REDACTED}"` : m))
    .replace(/(^|&)([A-Za-z0-9_.\-[\]]+)=([^&]*)/g, (m, sep: string, name: string, value: string) => (SECRET_NAME.test(name) && value !== '' ? `${sep}${name}=${REDACTED}` : m))
}

// Requests to the model: their body is the payload the log is for, and is kept byte for byte. Only these:
// a host known to serve the model API (Anthropic's, or the base URL the session is pointed at, such as a proxy),
// and a path that ends at the Messages or Complete endpoint. Any other URL, however it is spelled, gets its body's
// credential fields replaced.
const modelHosts = new Set(['api.anthropic.com'])

export function noteModelHost(baseUrl: unknown) {
  const host = typeof baseUrl === 'string' ? /^https?:\/\/([^/?#@]+)(?:[/?#]|$)/i.exec(baseUrl.trim())?.[1]?.toLowerCase() : undefined
  if (host !== undefined) modelHosts.add(host)
}

export function isModelUrl(url: string): boolean {
  const m = /^https?:\/\/([^/?#]+)([^?#]*)/i.exec(url)
  if (m === null) return false
  return modelHosts.has(m[1]!.toLowerCase()) && /\/v1\/(messages(\/count_tokens)?|complete)\/?$/.test(m[2]!)
}

// An HTTP call's input as the log keeps it: credentials out of the URL, the headers, the session's auth handle
// and, for anything but a model request, the body.
export function safeHttp(e: unknown): unknown {
  const d = obj(e)
  const init = obj(d.init)
  const url = String(d.url ?? '')
  const body = typeof init.body === 'string' && !isModelUrl(url) ? safeBody(init.body) : init.body
  return {
    ...d,
    url: safeUrl(url),
    ...(d.init === undefined ? {} : { init: { ...(safeRecord(init) as Record<string, unknown>), ...(init.headers !== undefined ? { headers: safeRecord(init.headers) } : {}), ...(init.body !== undefined ? { body } : {}) } }),
  }
}

// An HTTP call's result as the log keeps it: no set-cookie, and no credential fields in a non-model reply's text.
function safeHttpResult(out: unknown, isModel: boolean): unknown {
  const wrapped = 'value' in obj(out)
  const res = obj(wrapped ? obj(out).value : out)
  if (Object.keys(res).length === 0) return out
  const safe = { ...res, ...(res.headers !== undefined ? { headers: safeRecord(res.headers) } : {}), ...(typeof res.text === 'string' && !isModel ? { text: safeBody(res.text) } : {}) }
  return wrapped ? { ...obj(out), value: safe } : safe
}

// Any other event's input as the log keeps it: a child process's environment, an environment variable
// or a setting named like a credential has its value replaced.
export function safeInput(ev: string, e: unknown): unknown {
  const d = obj(e)
  if (ev === 'process.run' || ev === 'process.spawn') {
    const init = obj(d.init)
    if (d.env !== undefined) return { ...d, env: safeRecord(d.env) }
    if (init.env !== undefined) return { ...d, init: { ...init, env: safeRecord(init.env) } }
    return e
  }
  if (ev === 'env.set' && SECRET_NAME.test(String(d.name ?? '')) && d.value !== undefined) return { ...d, value: REDACTED }
  if (ev === 'config.set' && SECRET_NAME.test(String(d.key ?? '')) && d.value !== undefined) return { ...d, value: REDACTED }
  return e
}

export function isOwnEvent(ev: string, e: unknown): boolean {
  const d = obj(e)
  if (ev === 'command.register') return OWN_COMMANDS.has(String(d.name))
  if (ev === 'command.run') return OWN_COMMANDS.has(String(d.command))
  if (ev === 'ui.press') return d.plugin === 'definitive-monitor'
  if (ev === 'ui.open' || ev === 'ui.close') return d.id === 'monitor'
  if (ev === 'ui.toast') return OWN_TOAST.test(String(d.text ?? ''))
  if (ev === 'ui.notify') return d.title === 'Claude watchdog' || OWN_NOTIFY.test(String(d.text ?? ''))
  if (ev === 'config.set') return String(d.key ?? '').startsWith('definitive-monitor.')
  return false
}

// The Railmap's plan as the log keeps it: the file, its run graph, and the executor's status once there is one.
export type RecordedRail = { path: string; graph: RailGraph; status?: RailStatus }

export type Recorded = MonitorState & { usage: MonitorUsage; sample?: MonitorSample; rail?: RecordedRail }

// JSON that never throws: long strings cut, cycles and functions dropped, bigints as text.
export function toJson(value: unknown, max = STRING_MAX): string {
  const seen = new WeakSet<object>()
  return JSON.stringify(value, (_k, v: unknown) => {
    if (typeof v === 'string') return v.length > max ? `${v.slice(0, max)}…[cut ${v.length - max} chars]` : v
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

// The size and SHA-256 of a request body as it goes on the wire (UTF-8), to set against what a proxy received.
export async function bodyDigest(body: string): Promise<{ bytes: number; sha256?: string }> {
  const g = globalThis as { TextEncoder?: new () => { encode(s: string): Uint8Array }; crypto?: { subtle?: { digest(name: string, data: Uint8Array): Promise<ArrayBuffer> } } }
  if (g.TextEncoder === undefined) return { bytes: body.length }
  const bytes = new g.TextEncoder().encode(body)
  const subtle = g.crypto?.subtle
  if (subtle === undefined) return { bytes: bytes.length }
  const hash = new Uint8Array(await subtle.digest('SHA-256', bytes))
  return { bytes: bytes.length, sha256: [...hash].map(b => b.toString(16).padStart(2, '0')).join('') }
}

// `git status --porcelain=v2 --branch`, read: where the working copy is and how many paths differ.
export function parseGit(out: string): { branch?: string; commit?: string; dirty: number } {
  let branch: string | undefined
  let commit: string | undefined
  let dirty = 0
  for (const line of out.split('\n')) {
    if (line.startsWith('# branch.head ')) branch = line.slice(14).trim()
    else if (line.startsWith('# branch.oid ')) commit = line.slice(13).trim().slice(0, 12)
    else if (line.trim() !== '' && !line.startsWith('#')) dirty++
  }
  return { ...(branch !== undefined ? { branch } : {}), ...(commit !== undefined ? { commit } : {}), dirty }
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
    for (const k of ['turn', 'plan', 'tasks', 'usage', 'sample', 'rail'] as const) {
      if (st[k] === undefined) continue
      const j = JSON.stringify(st[k])
      if (j !== this.last[k]) {
        set[k] = st[k]
        this.last[k] = j
      }
    }
    const ag: Record<string, MonitorAgent | null> = {}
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
      return { key: true, set: { turn: st.turn, plan: st.plan, tasks: st.tasks, usage: st.usage, ...(st.sample !== undefined ? { sample: st.sample } : {}), ...(st.rail !== undefined ? { rail: st.rail } : {}) }, agents: st.agents, ops: st.ops, say }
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

// The journal that goes with a log: the same name, .journal.jsonl in place of .log.
export const journalFileName = (logFile: string) => `${logFile.replace(/\.log$/i, '')}.journal.jsonl`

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
let journalPending: string[] = []
let path: string | undefined
let opening: Promise<string> | undefined
let isFlushing = false
let flushedAt = 0
let failures = 0
let title: string | undefined
let isWindows: boolean | undefined
let hasBaseUrl = false
const diff = new FrameDiff()
const onceSeq = new Map<string, number>()
const seenMessages = new Map<string, number>()
// Files the monitor itself writes; an fs.write to one is plumbing, not the session's doing.
const ownPaths = new Set<string>()
const samePath = (p: string) => p.replace(/\\/g, '/').toLowerCase()

function push(line: Record<string, unknown>, max = STRING_MAX) {
  seq++
  // Lines are pushed in file order; a time read before an await never steps the file back.
  const t = typeof line.t === 'number' ? Math.max(line.t, lastT) : lastT
  lastT = t
  const text = toJson({ seq, ...line, t }, max)
  pending.push(text)
  pendingChars += text.length + 1
}

export function noteTitle(t: unknown) {
  if (typeof t === 'string' && t.trim() !== '') title = t.trim()
}

export function recordPath(): string | undefined {
  return path
}

// The lines not yet written to the file, oldest first.
export function pendingLines(): readonly string[] {
  return pending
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
  ownPaths.add(samePath(file))
  await $.fs.write(file, '')
  await $.store.set(`log:${session}`, file).catch(() => undefined)
  return file
}

// Adds text at the end of a file; what the file holds already is never rewritten. A log is kept to its owner
// (`isPrivate`); a file of the user's keeps the access it has.
export async function append($: EngineInterface, file: string, text: string, isPrivate = true) {
  isWindows ??= (await $.env.get('OS')) === 'Windows_NT'
  const argv = isWindows
    ? ['powershell', '-NoProfile', '-NonInteractive', '-Command', "$i=[Console]::OpenStandardInput(); $f=[IO.File]::Open($env:CM_LOG,'Append','Write','ReadWrite'); $i.CopyTo($f); $f.Close()"]
    : ['sh', '-c', isPrivate ? 'umask 077; chmod 600 "$CM_LOG" 2>/dev/null; cat >> "$CM_LOG"' : 'cat >> "$CM_LOG"']
  const ran = await $.process.run(argv, { stdin: text, env: { ...OWN_ENV, CM_LOG: file }, timeoutMs: 60_000 })
  if (ran.exitCode !== 0) throw new Error(`append exited ${ran.exitCode}`)
}

export async function recordFlush($: EngineInterface, s: Switches) {
  if (isFlushing || (pending.length === 0 && journalPending.length === 0)) return
  isFlushing = true
  const lines = pending
  pending = []
  pendingChars = 0
  try {
    try {
      opening ??= openFile($, s)
      path = await opening
      if (lines.length > 0) await append($, path, `${lines.join('\n')}\n`)
      failures = 0
    } catch (err) {
      // Keep the lines for the next try; say so once.
      pending = [...lines, ...pending]
      pendingChars = pending.reduce((n, l) => n + l.length + 1, 0)
      opening = undefined
      if (++failures === 3) $.ui.toast(`Session log: cannot write (${String(err)}). Lines are kept and retried.`)
    }
    // The journal goes to its own file; a failure keeps its lines for the next flush.
    if (path !== undefined && journalPending.length > 0) {
      const entries = journalPending
      journalPending = []
      try {
        await append($, journalFileName(path), `${entries.join('\n')}\n`)
      } catch {
        journalPending = [...entries, ...journalPending]
      }
    }
  } finally {
    flushedAt = await $.clock.now().catch(() => flushedAt)
    isFlushing = false
  }
}

async function recorded($: EngineInterface): Promise<Recorded> {
  const list = await read($, samples)
  const r = await read($, rail)
  const railNow: RecordedRail | undefined = r.path !== undefined && r.graph !== undefined ? { path: r.path, graph: r.graph, ...(r.status !== undefined ? { status: r.status } : {}) } : undefined
  return { turn: await read($, turn), agents: await read($, agents), ops: await read($, ops), plan: await read($, plan), tasks: await read($, tasks), usage: await read($, usage), sample: list[list.length - 1], ...(railNow !== undefined ? { rail: railNow } : {}) }
}

// The monitor's frame, then a flush when due. Called by register's clock every second and,
// at most once a second, after engine events: the clock's interval can end early (a refused
// period ends it), and frames must keep coming while the session works.
export async function recordTick($: EngineInterface, s: Switches, now: number) {
  if (isFraming || now - frameAt < FRAME_EVERY_MS) return
  isFraming = true
  frameAt = now
  try {
    if (s.recordSelf) {
      const st = await recorded($)
      const live = buildLive(st, now)
      const f = diff.frame(st, now, `${live.hud.title} · ${live.hud.detail}`)
      if (f !== undefined) push({ k: 'frame', t: now, ...f })
    }
  } catch (err) {
    // Said once per distinct failure, as an err line with no `in`.
    const message = String(err)
    if (message !== frameError) push({ k: 'err', t: now, ev: 'recorder.frame', dur: 0, error: message })
    frameError = message
  } finally {
    isFraming = false
  }
  if ((pending.length > 0 || journalPending.length > 0) && (now - flushedAt >= FLUSH_EVERY_MS || pendingChars >= FLUSH_AT_CHARS)) await recordFlush($, s)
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

// Model requests in flight, so an HTTP call can be filed under the step that made it.
type OpenStep = { agent: string; turn: string; step: number; model?: string; http: number[]; req?: string; hasFailed: boolean }
const openSteps: OpenStep[] = []

// The step a model call belongs to: one on that model still without a call, else (a retry) one whose call failed.
function stepFor(model: string | undefined, isRetry: boolean): OpenStep | undefined {
  const exact = openSteps.filter(o => model !== undefined && o.model === model)
  const pool = exact.length > 0 ? exact : openSteps
  return pool.find(o => o.http.length === 0) ?? (isRetry ? pool.find(o => o.hasFailed) : undefined)
}

// The turn in progress, for the journal: what was asked, what it touched, what it cost.
type Entry = { t0: number; seq0: number; prompt: string; files: string[]; reads: number; cmds: string[]; agents: string[]; tools: Record<string, number>; errors: number; tokens: number; model?: string }
let entry: Entry | undefined
let lastPrompt = ''
let turnCount = 0
const PROMPT_MAX = 4_000
const ANSWER_MAX = 1_200
const CMD_MAX = 300
const LIST_MAX = 100

const cut = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max)}…`)

// The person's own words of a prompt: the reminders the app wraps around them are in the log, not the journal.
export function plainPrompt(text: string): string {
  const plain = text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim()
  return plain === '' ? text.trim() : plain
}

// What the journal keeps of one event as it starts.
function journalIn(ev: string, e: unknown, t: number) {
  const d = obj(e)
  if (ev === 'prompt.submit' && typeof d.text === 'string') lastPrompt = d.text
  else if (ev === 'turn.start' && d.agentId === undefined) {
    entry = { t0: t, seq0: seq + 1, prompt: typeof d.text === 'string' && d.text !== '' ? d.text : lastPrompt, files: [], reads: 0, cmds: [], agents: [], tools: {}, errors: 0, tokens: 0 }
  } else if (ev === 'tool.call' && entry !== undefined) {
    const tool = String(d.tool)
    entry.tools[tool] = (entry.tools[tool] ?? 0) + 1
    const file = d.file_path ?? d.notebook_path
    if (tool === 'Read') entry.reads++
    else if (typeof file === 'string' && (tool === 'Edit' || tool === 'Write' || tool === 'NotebookEdit')) {
      const p = file.replace(/\\/g, '/')
      if (!entry.files.includes(p) && entry.files.length < LIST_MAX) entry.files.push(p)
    } else if (typeof d.command === 'string' && entry.cmds.length < LIST_MAX) entry.cmds.push(cut(d.command, CMD_MAX))
    else if (tool === 'Agent' && typeof d.description === 'string' && entry.agents.length < LIST_MAX) entry.agents.push(cut(d.description, CMD_MAX))
  }
}

// One journal line for the turn that just ended.
export function journalLine(x: Entry, e: { answer?: unknown; durationMs?: unknown; reason?: unknown; turnId?: unknown }, t1: number, meta: { session?: string; title?: string; log?: string; n: number; seq1: number }): Record<string, unknown> {
  return {
    v: JOURNAL_VERSION,
    session: meta.session,
    title: meta.title,
    n: meta.n,
    t0: x.t0,
    t1,
    ms: typeof e.durationMs === 'number' ? e.durationMs : t1 - x.t0,
    turn: e.turnId,
    reason: e.reason,
    prompt: cut(plainPrompt(x.prompt), PROMPT_MAX),
    answer: typeof e.answer === 'string' ? cut(e.answer, ANSWER_MAX) : '',
    files: x.files,
    reads: x.reads,
    cmds: x.cmds,
    agents: x.agents,
    tools: x.tools,
    errors: x.errors,
    tokens: x.tokens,
    model: x.model,
    log: meta.log,
    seq0: x.seq0,
    seq1: meta.seq1,
  }
}

// The model's stream, passed through: the request going out, each block of the reply whole, and how it stopped.
// The collector's turn.step hook runs its stream through this (one turn.step hook per plugin).
export async function* recordStep($: EngineInterface, e: TurnStepInput, stream: AsyncIterable<TurnStepChunk>): AsyncGenerator<TurnStepChunk> {
  const agent = e.agentId ?? MAIN
  const base = { agent, turn: e.turnId, step: e.index }
  const t0 = await $.clock.now()
  await logMessages($, e.agentId, t0).catch(() => undefined)
  push({ k: 'step', t: t0, ...base, model: e.model, effort: e.effort, msgs: e.messageCount })
  const open: OpenStep = { ...base, model: e.model, http: [], hasFailed: false }
  openSteps.push(open)
  let first: number | undefined
  let chunks = 0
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
  try {
    for await (const chunk of stream) {
      chunks++
      first ??= (await $.clock.now()) - t0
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
        push({ k: 'stop', t: await $.clock.now(), ...base, reason: chunk.stopReason, usage: chunk.usage, first, chunks, ...(open.http.length > 0 ? { http: open.http } : {}), ...(open.req !== undefined ? { req: open.req } : {}) })
        if (entry !== undefined && chunk.usage !== null) {
          const u = chunk.usage
          entry.tokens += u.input_tokens + u.output_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens
          if (e.agentId === undefined) entry.model = u.model ?? e.model
        }
      }
      yield chunk
    }
    await close()
  } finally {
    const at = openSteps.indexOf(open)
    if (at >= 0) openSteps.splice(at, 1)
  }
}

// The working copy's state, as a line when it differs from the last one logged. Not a repository: asked once.
let hasGit: boolean | undefined
let gitLast = ''
async function logGit($: EngineInterface) {
  if (hasGit === false) return
  const cwd = await $.session.cwd()
  const ran = await $.process.run(['git', '-C', cwd, 'status', '--porcelain=v2', '--branch'], { timeoutMs: 10_000, env: OWN_ENV })
  if (ran.exitCode !== 0) {
    hasGit = false
    return
  }
  hasGit = true
  const state = parseGit(ran.stdout)
  const j = JSON.stringify(state)
  if (j === gitLast) return
  gitLast = j
  push({ k: 'git', t: await $.clock.now(), ...state })
}

// A run of the log starts: called by the recorder as session.start begins, before its `in` line.
export async function recordHead($: EngineInterface, s?: Switches) {
  isWindows ??= (await $.env.get('OS').catch(() => undefined)) === 'Windows_NT'
  push({
    k: 'head',
    t: await $.clock.now(),
    v: LOG_VERSION,
    plugin: 'definitive-monitor',
    ver: PLUGIN_VERSION,
    session: await $.session.id(),
    cwd: await $.session.cwd().catch(() => undefined),
    title,
    engine: await $.session.version().then(v => v.version).catch(() => undefined),
    model: await $.session.model().catch(() => undefined),
    os: isWindows ? 'windows' : 'posix',
    options: s === undefined ? undefined : { self: s.recordSelf, name: s.recordName },
  })
  diff.forceKey()
  gitLast = ''
  void logGit($).catch(() => undefined)
}

// A turn ended: called from the collector's turn.complete. Its last reply is in the conversation only now.
export async function recordTurnEnd($: EngineInterface, s: Switches, e: Pick<TurnCompleteInput, 'agentId'> & { answer?: unknown; durationMs?: unknown; reason?: unknown; turnId?: unknown }) {
  const now = await $.clock.now()
  await logMessages($, e.agentId, now).catch(() => undefined)
  if (e.agentId !== undefined) return
  if (entry !== undefined) {
    const log = path ?? (await (opening ??= openFile($, s)).catch(() => undefined))
    journalPending.push(toJson(journalLine(entry, e, now, { session: await $.session.id().catch(() => undefined), title, log: log?.replace(/^.*[\\/]/, ''), n: ++turnCount, seq1: seq })))
    entry = undefined
  }
  void logGit($).catch(() => undefined)
  await recordFlush($, s)
}

// One HTTP call: its `in` line with the body whole, its `out`, and the short `http` line a proxy's log joins on.
export async function recordHttp($: Pick<EngineInterface, 'clock'>, e: unknown, next: (e: unknown) => unknown): Promise<unknown> {
  const d = obj(e)
  const init = obj(d.init)
  const headers = obj(init.headers)
  const sent = (name: string) => {
    for (const [k, v] of Object.entries(headers)) if (k.toLowerCase() === name) return String(v)
    return undefined
  }
  const url = String(d.url ?? '')
  const body = typeof init.body === 'string' ? init.body : undefined
  const t0 = await $.clock.now()
  const isModel = isModelUrl(url)
  const logged = safeHttp(e)
  push({ k: 'in', t: t0, ev: 'http.fetch', data: logged }, Number.POSITIVE_INFINITY)
  const of = seq
  const retry = Number(sent('x-stainless-retry-count') ?? 0) || 0
  const model = body === undefined ? undefined : /"model"\s*:\s*"([^"]+)"/.exec(body.slice(0, 4_000))?.[1]
  const step = isModel && /\/v1\/messages\/?(\?|$)/.test(url) ? stepFor(model, retry > 0) : undefined
  step?.http.push(of)
  const digest = body === undefined ? undefined : bodyDigest(body).catch(() => undefined)
  const line = async (t: number, more: Record<string, unknown>) => {
    const sum = await digest
    push({
      k: 'http',
      t,
      of,
      url: safeUrl(url),
      method: typeof init.method === 'string' ? init.method : 'GET',
      cid: sent('x-client-request-id'),
      retry,
      cls: sent('x-claude-code-request-class'),
      model,
      chars: body?.length,
      bytes: sum?.bytes,
      sha256: sum?.sha256,
      dur: t - t0,
      // The body in the `in` line had credential fields replaced: the hash and sizes are still of what was sent.
      ...(body !== undefined && obj(obj(logged).init).body !== body ? { redacted: true } : {}),
      ...(step !== undefined ? { agent: step.agent, turn: step.turn, step: step.step } : {}),
      ...more,
    })
  }
  try {
    const out = await next(e)
    const t = await $.clock.now()
    push({ k: 'out', t, of, ev: 'http.fetch', dur: t - t0, data: safeHttpResult(out, isModel) })
    const res = obj('value' in obj(out) ? obj(out).value : out)
    const got = obj(res.headers)
    const id = Object.entries(got).find(([k]) => k.toLowerCase() === 'request-id')?.[1]
    if (step !== undefined) {
      step.hasFailed = false
      if (typeof id === 'string') step.req = id
    }
    await line(t, { status: res.status, ok: res.ok, id, stream: res.isStreaming })
    return out
  } catch (err) {
    const t = await $.clock.now()
    push({ k: 'err', t, of, ev: 'http.fetch', dur: t - t0, error: String(err) })
    if (step !== undefined) step.hasFailed = true
    await line(t, { error: String(err) })
    throw err
  }
}

export function recorder(on: On, s: Switches) {
  // Every engine event: its input as it starts, its result or error as it ends.
  on('*', async ($, e, next) => {
    const ev = next.event
    if (SKIP.test(ev)) return next(e)
    const d = obj(e)
    // The monitor's own child processes and files: never logged (an append's input is the log itself).
    if (ev === 'process.run' || ev === 'process.spawn') {
      if (obj(obj(d.init).env).CM_OWN === '1' || obj(d.env).CM_OWN === '1') return next(e)
    } else if (ev === 'fs.write') {
      if (ownPaths.has(samePath(String(d.path ?? '')))) return next(e)
    }
    if (!s.recordSelf && isOwnEvent(ev, e)) return next(e)
    if (ev === 'http.fetch') {
      // The base URL the session sends model requests to (a proxy), read once: its /v1/messages is a model request too.
      if (!hasBaseUrl) {
        hasBaseUrl = true
        noteModelHost(await $.env.get('ANTHROPIC_BASE_URL').catch(() => undefined))
      }
      const out = await recordHttp($, e, next as (e: unknown) => unknown)
      await recordTick($, s, await $.clock.now()).catch(() => undefined)
      return out
    }
    const t0 = await $.clock.now()
    if (ev === 'session.start') await recordHead($, s)
    if (ev === 'classic.UserPromptSubmit') noteTitle(d.session_title)
    journalIn(ev, e, t0)
    const agent = typeof d.agentId === 'string' ? d.agentId : undefined
    const once = (side: 'in' | 'out', value: unknown): { same: number } | { data: unknown } => {
      const key = `${side}:${ev}\u0000${toJson(value)}`
      const first = onceSeq.get(key)
      if (first !== undefined) return { same: first }
      if (onceSeq.size >= ONCE_MAX) onceSeq.clear()
      onceSeq.set(key, seq + 1)
      return { data: value }
    }
    push({ k: 'in', t: t0, ev, ...(agent !== undefined ? { agent } : {}), ...(ONCE_IN.has(ev) ? once('in', e) : { data: safeInput(ev, e) }) })
    const of = seq
    try {
      const out = await next(e)
      const t = await $.clock.now()
      if (ev === 'tool.call' && entry !== undefined && (obj(out).isError === true || obj(out).deny !== undefined)) entry.errors++
      push({ k: 'out', t, of, ev, dur: t - t0, ...(ONCE_OUT.has(ev) ? once('out', out) : { data: out }) })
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
