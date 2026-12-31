// The run graph of an implementation plan: the `# run-graph v1` block at its end, the status file its
// executor keeps beside it, and what they say together. No engine calls here: text in, values out.
//
//   ```yaml
//   # run-graph v1
//   plan: <plan title>
//   groups:
//     - id: A
//       title: <group name>
//       model: fable | opus | sonnet | haiku
//       effort: low | medium | high | xhigh | max | ultracode
//       needs: []            # ids of the groups that must be done first
//       phases:
//         - {id: "1", title: <phase name>}
//   ```
//
// There is no serial or parallel field: groups whose `needs` are all done may run together.
// The status file, <plan name>.status.json:
//   {"plan", "updated", "phases": {"<id>": {"group", "state", "started", "ended", "commit"}}}
import type { RailGraph, RailGroup, RailPhase, RailState, RailStatus, RailStatusPhase } from '../../types'

export const RAIL_MARK = '# run-graph v1'
export const MODELS = ['fable', 'opus', 'sonnet', 'haiku'] as const
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max', 'ultracode'] as const
const STATES: readonly RailState[] = ['pending', 'running', 'done', 'failed', 'skipped']

export type Parsed = { graph: RailGraph; error?: undefined } | { graph?: undefined; error: string }

// A code fence line: its marks, then what follows them (nothing on a closing one).
const FENCE = /^\s{0,3}(`{3,}|~{3,})([^`]*)$/

// The text inside the plan's last fenced block whose first line is the mark; undefined when it has none.
export function findBlock(text: string): string | undefined {
  const lines = text.split(/\r?\n/)
  let found: string | undefined
  for (let i = 0; i < lines.length; i++) {
    const open = FENCE.exec(lines[i]!)
    if (open === null) continue
    // The fence closes at the next line of the same marks, at least as long.
    let end = i + 1
    while (end < lines.length && !(lines[end]!.trim().startsWith(open[1]!) && /^\s{0,3}[`~]+\s*$/.test(lines[end]!))) end++
    const body = lines.slice(i + 1, end)
    const first = body.find(l => l.trim() !== '')
    if (first !== undefined && first.trim() === RAIL_MARK) found = body.join('\n')
    i = end
  }
  return found
}

// Whether every code fence of the text is closed, so a block added at its end stands alone.
export function hasOpenFence(text: string): boolean {
  let open: string | undefined
  for (const line of text.split(/\r?\n/)) {
    const m = FENCE.exec(line)
    if (m === null) continue
    if (open === undefined) open = m[1]![0]!
    else if (m[1]![0] === open && m[2]!.trim() === '') open = undefined
  }
  return open !== undefined
}

// A line without its comment: a `#` at the start or after a space, outside quotes.
function uncomment(line: string): string {
  let quote = ''
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!
    if (quote !== '') {
      if (c === '\\' && quote === '"') i++
      else if (c === quote) quote = ''
    } else if (c === '"' || c === "'") quote = c
    else if (c === '#' && (i === 0 || /\s/.test(line[i - 1]!))) return line.slice(0, i)
  }
  return line
}

// One YAML scalar as text: "double" with escapes, 'single', or plain.
function scalar(raw: string): string {
  const s = raw.trim()
  if (s.length >= 2 && s[0] === '"' && s[s.length - 1] === '"') {
    return s.slice(1, -1).replace(/\\(.)/g, (_m, c: string) => (c === 'n' ? '\n' : c === 't' ? '\t' : c))
  }
  if (s.length >= 2 && s[0] === "'" && s[s.length - 1] === "'") return s.slice(1, -1).replace(/''/g, "'")
  return s
}

// A flow collection's inside as it stands between the commas that are not in quotes or brackets.
// A quote mark opens a quoted scalar only where a value starts: the one in "Don't" opens none.
function flowCuts(inner: string): string[] {
  const cuts: string[] = []
  let depth = 0
  let quote = ''
  let from = 0
  // The last character that was not a space.
  let before = ''
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i]!
    if (quote !== '') {
      if (c === '\\' && quote === '"') i++
      else if (c === quote) quote = ''
    } else if ((c === '"' || c === "'") && (before === '' || ',[{:'.includes(before))) quote = c
    else if (c === '[' || c === '{') depth++
    else if (c === ']' || c === '}') depth = Math.max(0, depth - 1)
    else if (c === ',' && depth === 0) {
      cuts.push(inner.slice(from, i))
      from = i + 1
    }
    if (!/\s/.test(c)) before = c
  }
  cuts.push(inner.slice(from))
  return cuts
}

// The parts of a flow collection's inside.
const flowParts = (inner: string): string[] =>
  flowCuts(inner)
    .map(p => p.trim())
    .filter(p => p !== '')

const inside = (s: string, open: string, close: string) => (s.startsWith(open) && s.endsWith(close) ? s.slice(1, -1) : undefined)

// `key: value` cut at its first colon outside quotes; the value may be empty.
function keyValue(s: string): [string, string] | undefined {
  const m = /^("[^"]*"|'[^']*'|[^:\s][^:]*?)\s*:(?:\s+(.*)|)$/.exec(s.trim())
  return m === null ? undefined : [scalar(m[1]!), (m[2] ?? '').trim()]
}

// Where a key of a one-line phase starts: one word (or a quoted one), a colon, then a space or the end.
const FLOW_KEY = /^\s*(?:"[^"]*"|'[^']*'|[A-Za-z_][\w-]*)\s*:(?:\s|$)/

// A phase on one line: `{id: "1", title: Read the block, then draw}`. A title is often written plain with
// commas in it, so a value runs to the next `key:` of the line: a comma alone does not end it.
function flowPhase(s: string): RailPhase | undefined {
  const inner = inside(s.trim(), '{', '}')
  if (inner === undefined) return undefined
  const pairs: [string, string][] = []
  for (const cut of flowCuts(inner)) {
    if (FLOW_KEY.test(cut)) {
      const kv = keyValue(cut)
      if (kv === undefined) return undefined
      pairs.push(kv)
    } else if (cut.trim() !== '') {
      const last = pairs[pairs.length - 1]
      if (last === undefined) return undefined
      last[1] += `,${cut}`
    }
  }
  const phase: RailPhase = { id: '', title: '' }
  for (const [key, value] of pairs) {
    if (key === 'id') phase.id = scalar(value)
    else if (key === 'title') phase.title = scalar(value)
  }
  return phase
}

// What is wrong with a graph, or undefined: ids, needs, cycles, phases.
export function graphError(graph: RailGraph): string | undefined {
  if (graph.groups.length === 0) return 'the block lists no groups'
  const ids = new Set<string>()
  const phases = new Set<string>()
  for (const g of graph.groups) {
    if (g.id === '') return 'a group has no id'
    if (ids.has(g.id)) return `group ${g.id} is listed twice`
    ids.add(g.id)
    if (g.phases.length === 0) return `group ${g.id} has no phases`
    for (const p of g.phases) {
      if (p.id === '') return `a phase of group ${g.id} has no id`
      if (phases.has(p.id)) return `phase ${p.id} is listed twice`
      phases.add(p.id)
    }
  }
  for (const g of graph.groups) {
    for (const n of g.needs) {
      if (n === g.id) return `group ${g.id} needs itself`
      if (!ids.has(n)) return `group ${g.id} needs ${n}, which is not a group`
    }
  }
  // Groups come off as their needs do; whatever stays is on a cycle.
  const left = new Map(graph.groups.map(g => [g.id, g]))
  for (let moved = true; moved; ) {
    moved = false
    for (const [id, g] of left) {
      if (g.needs.every(n => !left.has(n))) {
        left.delete(id)
        moved = true
      }
    }
  }
  return left.size > 0 ? `groups ${[...left.keys()].join(', ')} need each other in a circle` : undefined
}

// The block's text (without its fence) as a graph. The block has one small fixed shape, read line by line.
export function parseRunGraph(block: string): Parsed {
  const graph: RailGraph = { plan: '', groups: [] }
  let isInGroups = false
  let group: RailGroup | undefined
  let groupIndent = -1
  let list: 'needs' | 'phases' | undefined
  let phase: RailPhase | undefined
  let phaseIndent = -1
  const lines = block.split(/\r?\n/)

  const setGroup = (g: RailGroup, key: string, value: string, n: number): string | undefined => {
    list = undefined
    phase = undefined
    if (key === 'id') g.id = scalar(value)
    else if (key === 'title') g.title = scalar(value)
    else if (key === 'model') g.model = scalar(value).toLowerCase()
    else if (key === 'effort') g.effort = scalar(value).toLowerCase()
    else if (key === 'needs') {
      if (value === '') list = 'needs'
      else {
        const inner = inside(value, '[', ']')
        if (inner === undefined) return `line ${n}: needs is not a list`
        g.needs.push(...flowParts(inner).map(scalar))
      }
    } else if (key === 'phases') {
      if (value === '') list = 'phases'
      else {
        const inner = inside(value, '[', ']')
        if (inner === undefined) return `line ${n}: phases is not a list`
        for (const part of flowParts(inner)) {
          const p = flowPhase(part)
          if (p === undefined) return `line ${n}: cannot read a phase`
          g.phases.push(p)
        }
      }
    }
    // Any other key is a later version's: left alone.
    return undefined
  }

  for (let i = 0; i < lines.length; i++) {
    const n = i + 1
    const line = uncomment(lines[i]!).replace(/\s+$/, '')
    if (line.trim() === '') continue
    if (line.includes('\t')) return { error: `line ${n}: a tab in the indentation` }
    const indent = line.length - line.trimStart().length
    const content = line.trim()
    const isItem = content === '-' || content.startsWith('- ')
    const rest = isItem ? content.slice(1).trim() : content

    if (indent === 0 && !isItem) {
      const kv = keyValue(content)
      if (kv === undefined) return { error: `line ${n}: not "key: value"` }
      isInGroups = kv[0] === 'groups'
      if (kv[0] === 'plan') graph.plan = scalar(kv[1])
      group = undefined
      continue
    }
    if (!isInGroups) return { error: `line ${n}: outside "groups:"` }

    if (isItem && group !== undefined && list !== undefined && indent > groupIndent) {
      if (list === 'needs') {
        group.needs.push(scalar(rest))
        continue
      }
      const flow = flowPhase(rest)
      if (flow !== undefined) {
        group.phases.push(flow)
        phase = undefined
        continue
      }
      const kv = rest.startsWith('{') ? undefined : keyValue(rest)
      if (kv === undefined) return { error: `line ${n}: cannot read a phase` }
      phase = { id: '', title: '' }
      phaseIndent = indent
      group.phases.push(phase)
      if (kv[0] === 'id') phase.id = scalar(kv[1])
      else if (kv[0] === 'title') phase.title = scalar(kv[1])
      continue
    }
    if (isItem) {
      if (group !== undefined && indent !== groupIndent) return { error: `line ${n}: a list item at the wrong depth` }
      group = { id: '', title: '', model: '', effort: '', needs: [], phases: [] }
      groupIndent = indent
      list = undefined
      phase = undefined
      graph.groups.push(group)
      if (rest === '') continue
      const kv = keyValue(rest)
      if (kv === undefined) return { error: `line ${n}: not "key: value"` }
      const bad = setGroup(group, kv[0], kv[1], n)
      if (bad !== undefined) return { error: bad }
      continue
    }
    const kv = keyValue(content)
    if (kv === undefined || group === undefined) return { error: `line ${n}: not "key: value"` }
    if (phase !== undefined && list === 'phases' && indent > phaseIndent) {
      if (kv[0] === 'id') phase.id = scalar(kv[1])
      else if (kv[0] === 'title') phase.title = scalar(kv[1])
      continue
    }
    const bad = setGroup(group, kv[0], kv[1], n)
    if (bad !== undefined) return { error: bad }
  }

  const error = graphError(graph)
  return error === undefined ? { graph } : { error }
}

// The graph of a plan's text: its block, read. `error` says why not; `hasBlock` whether it has one at all.
export function graphOf(text: string): Parsed & { hasBlock: boolean } {
  const block = findBlock(text)
  if (block === undefined) return { error: 'the plan has no run-graph block', hasBlock: false }
  const parsed = parseRunGraph(block)
  return parsed.graph !== undefined ? { graph: parsed.graph, hasBlock: true } : { error: `the run-graph block cannot be read: ${parsed.error}`, hasBlock: true }
}

// --- Older plans: the groups are prose under "Group X" headings. ---
//   ### Group A: build identity core (parallel branch)
//   - **Target subagent:** Opus / High effort (why)
//   - **Dependencies:** Group A and Group B          | none (runs alongside Group B)
//   - **Phases:** Phase 4, then Phase 5              | Phase 1 -> Phase 2
// and each phase has a heading of its own: "#### Phase 4: migrate the product parsers".

const SEP = '[:.\\u2013\\u2014-]'
const ID = '[A-Za-z0-9](?:[\\w.-]*[A-Za-z0-9])?'
const GROUP_HEAD = new RegExp(`^(#{1,6})\\s+Group\\s+\`?(${ID})\`?\\s*(?:${SEP}\\s*(.+?))?\\s*$`)
const PHASE_HEAD = new RegExp(`^#{1,6}\\s+Phase\\s+\`?(${ID})\`?\\s*${SEP}\\s*(.+?)\\s*$`, 'i')
const BARE_HEAD = new RegExp(`^#{1,6}\\s+\`?(${ID})\`?\\s*${SEP}\\s+(.+?)\\s*$`)
const HEADING = /^(#{1,6})\s+\S/

const noParens = (s: string) => {
  let out = s
  for (let was = ''; was !== out; ) {
    was = out
    out = out.replace(/\([^()]*\)/g, ' ')
  }
  return out
}
// Markdown marks off a heading's words.
const plain = (s: string) => s.replace(/[`*_]+/g, '').replace(/\s+/g, ' ').trim()

// A bullet's text after its label: "- **Target subagent:** Opus / High" gives "Opus / High".
function labelled(line: string, label: string): string | undefined {
  const m = new RegExp(`^\\s*(?:[-*+]\\s+)?[*_]{0,2}\\s*${label}\\s*(?::\\s*[*_]{0,2}|[*_]{1,2}\\s*:)\\s*(.*)$`, 'i').exec(line)
  return m === null ? undefined : m[1]!.trim()
}

function needsOf(text: string, ids: readonly string[], group: string): string[] | string {
  const bare = noParens(text).trim()
  if (/^none\b/i.test(bare)) {
    const rest = bare.replace(/^none\b/i, '')
    // "None." ends the answer: what follows that sentence is commentary. "none to start; B2 waits for E1" is not an answer.
    if (/^\s*(?:\.(?:\s|$)|$)/.test(rest)) return []
    if (/^[\s,;]*(?:(?:it\s+)?runs?\s+(?:alongside|beside|concurrently|in parallel)\b[^.;]*)?[\s.]*$/i.test(rest)) return []
    return `group ${group}: cannot read its dependencies ("${text}")`
  }
  // The first sentence names them; what follows it is commentary.
  const first = bare.split(/[.;](?:\s|$)/)[0]!
  const words = first
    .replace(/\brequires?\s+(?:the\s+)?completion\s+of\b/gi, ' ')
    .replace(/\b(?:complete[ds]?|finished|done|merged|landed)\b/gi, ' ')
    .split(/[\s,&+]+/)
    .map(w => w.replace(/^`|`$/g, ''))
    .filter(w => w !== '' && !/^(?:groups?|and)$/i.test(w))
  if (words.length === 0) return `group ${group}: cannot read its dependencies ("${text}")`
  const unknown = words.find(w => !ids.includes(w))
  if (unknown !== undefined) return `group ${group}: its dependencies name "${unknown}", which is not a group ("${text}")`
  return [...new Set(words)]
}

function phasesOf(text: string, group: string): { id: string; isNamed: boolean }[] | string {
  // The first sentence lists them ("Phase 3. It ends at the review."); an id may hold a dot ("Phase 1.5").
  const parts = noParens(text)
    .split(/[.;]\s+(?=\S)/)[0]!
    .replace(/[.;]\s*$/, '')
    .split(/\s*(?:,|->|=>|→|\bthen\b|\band\b)\s*/i)
    .map(p => p.trim())
    .filter(p => p !== '')
  const out: { id: string; isNamed: boolean }[] = []
  for (const part of parts) {
    const m = new RegExp(`^(Phases?\\s+)?\`?(${ID})\`?$`, 'i').exec(part)
    if (m === null) return `group ${group}: cannot read its phases ("${text}")`
    out.push({ id: m[2]!, isNamed: m[1] !== undefined })
  }
  return out.length > 0 ? out : `group ${group}: cannot read its phases ("${text}")`
}

// The graph an older plan's prose describes. Every group must give a model, an effort, its dependencies and
// its phases in the known forms, and every phase must have a heading; anything unclear is an error, not a guess.
export function deriveGraph(text: string, fallbackTitle = ''): Parsed {
  const lines = text.split(/\r?\n/)
  // Headings inside code fences are examples, not the plan's own.
  const real: string[] = []
  let fence: string | undefined
  for (const line of lines) {
    const m = FENCE.exec(line)
    if (m !== null) {
      if (fence === undefined) fence = m[1]![0]!
      else if (m[1]![0] === fence && m[2]!.trim() === '') fence = undefined
      real.push('')
    } else real.push(fence === undefined ? line : '')
  }

  const heads: { at: number; level: number; id: string; title: string }[] = []
  real.forEach((line, at) => {
    const m = GROUP_HEAD.exec(line)
    if (m !== null) heads.push({ at, level: m[1]!.length, id: m[2]!, title: plain(noParens(m[3] ?? '')) || `Group ${m[2]!}` })
  })
  if (heads.length === 0) return { error: 'no "Group X" headings found' }
  const ids = heads.map(h => h.id)
  const twice = ids.find((id, i) => ids.indexOf(id) !== i)
  if (twice !== undefined) return { error: `group ${twice} has two headings` }

  const phaseTitle = new Map<string, string>()
  const bareTitle = new Map<string, string>()
  for (const line of real) {
    const p = PHASE_HEAD.exec(line)
    // "Phase 4: Bucket River canvas (Group B)": the group is the graph's to say.
    if (p !== null && !phaseTitle.has(p[1]!)) phaseTitle.set(p[1]!, plain(p[2]!.replace(/\s*\(Group\s+[^()]+\)\s*$/i, '')))
    const b = BARE_HEAD.exec(line)
    if (b !== null && !bareTitle.has(b[1]!)) bareTitle.set(b[1]!, plain(b[2]!))
  }

  const groups: RailGroup[] = []
  for (const [i, h] of heads.entries()) {
    // The group's own lines: to the next group, or the next heading that is not below this one.
    let end = heads[i + 1]?.at ?? real.length
    for (let j = h.at + 1; j < end; j++) {
      const m = HEADING.exec(real[j]!)
      if (m !== null && m[1]!.length <= h.level) end = j
    }
    const body = real.slice(h.at + 1, end)
    const pick = (label: string) => body.map(l => labelled(l, label)).find(v => v !== undefined)
    const target = pick('Target\\s+subagent')
    const deps = pick('Dependenc(?:y|ies)')
    const phases = pick('Phases?')
    if (target === undefined) return { error: `group ${h.id}: no "Target subagent" line` }
    if (deps === undefined) return { error: `group ${h.id}: no "Dependencies" line` }
    if (phases === undefined) return { error: `group ${h.id}: no "Phases" line` }
    const t = /^`?([A-Za-z]+)`?\s*\/\s*`?([A-Za-z]+)`?/.exec(target)
    const model = t?.[1]!.toLowerCase() ?? ''
    const effort = t?.[2]!.toLowerCase() ?? ''
    if (!(MODELS as readonly string[]).includes(model) || !(EFFORTS as readonly string[]).includes(effort)) return { error: `group ${h.id}: cannot read a model and an effort from "${target}"` }
    const needs = needsOf(deps, ids, h.id)
    if (typeof needs === 'string') return { error: needs }
    const phaseIds = phasesOf(phases, h.id)
    if (typeof phaseIds === 'string') return { error: phaseIds }
    const list: RailPhase[] = []
    for (const { id, isNamed } of phaseIds) {
      // "Phase 4" has a "Phase 4" heading; a bare id such as A1 may head its own ("#### A1: ...").
      const title = phaseTitle.get(id) ?? (isNamed ? undefined : bareTitle.get(id))
      if (title === undefined) return { error: `group ${h.id}: phase ${id} has no heading of its own` }
      list.push({ id, title })
    }
    groups.push({ id: h.id, title: h.title, model, effort, needs, phases: list })
  }

  const title = real.map(l => /^#\s+(.+?)\s*$/.exec(l)?.[1]).find(v => v !== undefined)
  // "# Plan: build identity" is the plan "build identity".
  const graph: RailGraph = { plan: plain(title ?? fallbackTitle).replace(/^(?:implementation\s+)?plan\s*[:–—-]\s*/i, ''), groups }
  const error = graphError(graph)
  return error === undefined ? { graph } : { error }
}

// A YAML scalar for a title or an id: plain where that reads back the same, double-quoted otherwise.
function yaml(text: string, isInFlow: boolean): string {
  const isPlain =
    /^[A-Za-z0-9]/.test(text) &&
    !/[\s:]$/.test(text) &&
    !/: | #|["\\\n\t]/.test(text) &&
    !(isInFlow && /[,[\]{}]/.test(text)) &&
    !/^(?:true|false|null|yes|no|on|off|[-+.\d][\d._eE+-]*)$/i.test(text)
  return isPlain ? text : `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\t/g, '\\t')}"`
}

// The block's lines for a graph, the mark first, in the contract's own layout.
export function blockLines(graph: RailGraph): string[] {
  const out = [RAIL_MARK, `plan: ${yaml(graph.plan, false)}`, 'groups:']
  for (const g of graph.groups) {
    out.push(
      `  - id: ${yaml(g.id, false)}`,
      `    title: ${yaml(g.title, false)}`,
      `    model: ${yaml(g.model, false)}`,
      `    effort: ${yaml(g.effort, false)}`,
      `    needs: [${g.needs.map(n => yaml(n, true)).join(', ')}]`,
      '    phases:',
      ...g.phases.map(p => `      - {id: "${p.id.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}", title: ${yaml(p.title, true)}}`),
    )
  }
  return out
}

// What to add at the end of a plan's text so that it ends with the fenced block; the text itself is not touched.
export function blockTail(text: string, graph: RailGraph): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const lead = text === '' || /\r?\n\r?\n$/.test(text) ? '' : text.endsWith('\n') ? eol : eol + eol
  return `${lead}${['```yaml', ...blockLines(graph), '```'].join(eol)}${eol}`
}

// --- The status file. ---

export function parseStatus(text: string): { status: RailStatus; error?: undefined } | { status?: undefined; error: string } {
  let raw: unknown
  try {
    raw = JSON.parse(text.replace(/^﻿/, ''))
  } catch {
    return { error: 'it is not whole JSON (being written?)' }
  }
  const obj = (v: unknown): Record<string, unknown> | undefined => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined)
  const str = (v: unknown) => (typeof v === 'string' && v !== '' ? v : undefined)
  const top = obj(raw)
  const rows = obj(top?.phases)
  if (top === undefined || rows === undefined) return { error: 'it has no "phases" object' }
  const phases: Record<string, RailStatusPhase> = {}
  for (const [id, value] of Object.entries(rows)) {
    const row = obj(value)
    if (row === undefined) continue
    const state = STATES.find(s => s === row.state)
    // A state this version does not know is shown as pending, never as progress.
    const one: RailStatusPhase = { state: state ?? 'pending' }
    for (const key of ['group', 'started', 'ended', 'commit'] as const) {
      const v = str(row[key])
      if (v !== undefined) one[key] = v
    }
    phases[id] = one
  }
  const status: RailStatus = { phases }
  for (const key of ['plan', 'updated'] as const) {
    const v = str(top[key])
    if (v !== undefined) status[key] = v
  }
  return { status }
}

// --- What the graph and the status say together. ---

export type GroupState = 'done' | 'running' | 'failed' | 'ready' | 'waiting'

export type GroupView = {
  group: RailGroup
  // Its place: the layer (0 = needs nothing), the row it is drawn on, the column of its first phase.
  layer: number
  row: number
  column: number
  state: GroupState
  // The needed groups not done yet.
  waitsFor: string[]
  // Needs another need already implies (drawn thin).
  implied: string[]
  // `isUnrecorded`: the file leaves it pending, the run went past it, and it is shown as done.
  phases: { phase: RailPhase; state: RailState; row?: RailStatusPhase; isUnrecorded?: true }[]
}

// `unrecorded`: the ids of the phases counted as done that the status file does not record.
export type RailView = { groups: GroupView[]; columns: number; layers: number; counts: Record<RailState, number>; total: number; unrecorded: string[] }

const isOver = (s: RailState) => s === 'done' || s === 'skipped'

// Groups in layers by their needs, each phase with its state, and which groups can run now.
// Without a status every phase is pending: nothing is guessed.
// One thing follows from the graph itself: a group starts only once what it needs is over, and a group's phases
// run in their order. So a phase the file still calls pending, while a later phase of its group or a group that
// waits for its group has started, was passed; the executor did not write it down. It counts as done.
export function railView(graph: RailGraph, status?: RailStatus): RailView {
  const byId = new Map(graph.groups.map(g => [g.id, g]))
  const layer = new Map<string, number>()
  const column = new Map<string, number>()
  const above = new Map<string, Set<string>>()
  const place = (id: string): void => {
    if (layer.has(id)) return
    const g = byId.get(id)!
    let depth = 0
    let col = 0
    const all = new Set<string>()
    for (const n of g.needs) {
      place(n)
      depth = Math.max(depth, layer.get(n)! + 1)
      col = Math.max(col, column.get(n)! + byId.get(n)!.phases.length)
      all.add(n)
      for (const a of above.get(n)!) all.add(a)
    }
    layer.set(id, depth)
    column.set(id, col)
    above.set(id, all)
  }
  graph.groups.forEach(g => place(g.id))

  const counts: Record<RailState, number> = { pending: 0, running: 0, done: 0, failed: 0, skipped: 0 }
  const written = (id: string): RailState => status?.phases[id]?.state ?? 'pending'
  const started = new Set(graph.groups.filter(g => g.phases.some(p => written(p.id) !== 'pending')).map(g => g.id))
  // The groups a started group waits for, however far up.
  const passed = new Set(graph.groups.filter(g => started.has(g.id)).flatMap(g => [...above.get(g.id)!]))
  const phasesOf = (g: RailGroup) =>
    g.phases.map((phase, i) => {
      const row = status?.phases[phase.id]
      const state = written(phase.id)
      const isUnrecorded = state === 'pending' && (passed.has(g.id) || g.phases.slice(i + 1).some(p => written(p.id) !== 'pending'))
      return { phase, state: isUnrecorded ? ('done' as RailState) : state, ...(row !== undefined ? { row } : {}), ...(isUnrecorded ? { isUnrecorded: true as const } : {}) }
    })
  const isDone = (id: string) => phasesOf(byId.get(id)!).every(p => isOver(p.state))

  const ordered = [...graph.groups].sort((a, b) => layer.get(a.id)! - layer.get(b.id)! || graph.groups.indexOf(a) - graph.groups.indexOf(b))
  const groups = ordered.map((group, row): GroupView => {
    const phases = phasesOf(group)
    for (const p of phases) counts[p.state]++
    const waitsFor = group.needs.filter(n => !isDone(n))
    const state: GroupState = phases.some(p => p.state === 'failed')
      ? 'failed'
      : phases.some(p => p.state === 'running')
        ? 'running'
        : phases.every(p => isOver(p.state))
          ? 'done'
          : waitsFor.length === 0
            ? 'ready'
            : 'waiting'
    const implied = group.needs.filter(n => group.needs.some(o => o !== n && above.get(o)!.has(n)))
    return { group, layer: layer.get(group.id)!, row, column: column.get(group.id)!, state, waitsFor, implied, phases }
  })
  return {
    groups,
    columns: Math.max(...groups.map(g => g.column + g.group.phases.length)),
    layers: Math.max(...groups.map(g => g.layer)) + 1,
    counts,
    total: groups.reduce((n, g) => n + g.phases.length, 0),
    unrecorded: groups.flatMap(g => g.phases.filter(p => p.isUnrecorded === true).map(p => p.phase.id)),
  }
}

// What the status says that the graph does not hold: phases it does not list.
export function statusStrays(graph: RailGraph, status: RailStatus): string[] {
  const known = new Set(graph.groups.flatMap(g => g.phases.map(p => p.id)))
  return Object.keys(status.phases).filter(id => !known.has(id))
}
