import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { planInText, doArgs } from './core/rail'
import { FrameDiff } from './core/recorder'
import { blockLines, blockTail, deriveGraph, findBlock, graphOf, parseStatus, railView } from './core/railgraph'
import { badgeOf, headerNeed, textWidth, timingOf, tonesOf } from './core/railcard'
import { railLayered } from './core/raillayers'
import { railSvg, railText } from './core/railmap'

const ALL_ON = { progress: true, agents: true, filetree: true, diff: true, cctop: true, watchdog: true, notify: true }
const SURFACES = ['terminal', 'desktop'] as const

// Seven groups, twelve phases: A and B start, C joins them, D follows B, E follows C, F waits for C, D and E, G for all.
const BLOCK = `# run-graph v1
plan: identity and flags
groups:
  - id: A
    title: identity core
    model: opus
    effort: high
    needs: []            # ids of the groups that must be done first
    phases:
      - {id: "1", title: one function}
      - {id: "2", title: stamp it}
  - id: B
    title: flag module
    model: opus
    effort: high
    needs: []
    phases:
      - {id: "3", title: lib/args.py}
  - id: C
    title: wire both in
    model: fable
    effort: high
    needs: [A, B]
    phases:
      - {id: "4", title: migrate the parsers}
      - {id: "5", title: emitters}
      - {id: "6", title: show it at runtime}
  - id: D
    title: docs
    model: opus
    effort: medium
    needs: [B]
    phases:
      - {id: "7", title: write the flags the same way}
  - id: E
    title: wizard
    model: fable
    effort: xhigh
    needs: [C]
    phases:
      - {id: "8", title: fetch and confirm}
      - {id: "9", title: more values}
  - id: F
    title: context help
    model: fable
    effort: xhigh
    needs: [C, D, E]
    phases:
      - {id: "10", title: "codes, tags, index and lookup"}
      - {id: "11", title: coverage report}
  - id: G
    title: final verification
    model: opus
    effort: high
    needs: [A, B, C, D, E, F]
    phases:
      - {id: "12", title: verify}`

const PLAN = `# Plan: identity and flags\n\nSome prose.\n\n\`\`\`yaml\n${BLOCK}\n\`\`\`\n`

// The same plan as an older one: its groups in prose, no block.
const PROSE = `# Plan: identity and flags

## Execution Groups

### Group A: identity core (parallel branch)

- **Target subagent:** Opus / High effort (every later group prints this string)
- **Dependencies:** none (runs alongside Group B)
- **Phases:** Phase 1, then Phase 2

#### Phase 1: one function

#### Phase 2: stamp it

### Group B: flag module (parallel branch)

- **Target Subagent:** Opus / High Effort
- **Dependencies:** None
- **Phases:** Phase 3

#### Phase 3: \`lib/args.py\`

### Group C: wire both in (sequential, barrier)

- **Target subagent:** Fable / High effort
- **Dependencies:** Group A and Group B
- **Phases:** Phase 4 -> Phase 5 -> Phase 6

#### Phase 4: migrate the parsers

#### Phase 5: emitters

#### Phase 6: show it at runtime

### Group D: final verification (join step)

- **Target subagent:** Sonnet / Medium effort.
- **Dependencies:** Requires completion of Groups A, B and C.
- **Phases:** Phase 7.

#### Phase 7: verify
`

const graph = () => graphOf(PLAN).graph!

test('the block reads as seven groups and twelve phases, F waiting for C, D and E', async () => {
  const g = graph()
  expect(g.plan).toBe('identity and flags')
  expect(g.groups.map(x => x.id).join('')).toBe('ABCDEFG')
  expect(g.groups.flatMap(x => x.phases).length).toBe(12)
  expect(g.groups.find(x => x.id === 'F')).toMatchObject({ model: 'fable', effort: 'xhigh', needs: ['C', 'D', 'E'] })
  expect(g.groups.find(x => x.id === 'F')?.phases[0]).toEqual({ id: '10', title: 'codes, tags, index and lookup' })
  const view = railView(g)
  expect(view.groups.map(x => `${x.group.id}${x.layer}`).join(' ')).toBe('A0 B0 C1 D1 E2 F3 G4')
  // Without a status every phase is pending, and only the groups that need nothing can run.
  expect(view.counts.pending).toBe(12)
  expect(view.groups.filter(x => x.state === 'ready').map(x => x.group.id)).toEqual(['A', 'B'])
  expect(view.groups.find(x => x.group.id === 'F')).toMatchObject({ state: 'waiting', waitsFor: ['C', 'D', 'E'], implied: ['C'] })
  // A phase never stands left of the last phase of a group it waits for.
  const f = view.groups.find(x => x.group.id === 'F')!
  for (const id of ['C', 'D', 'E']) {
    const n = view.groups.find(x => x.group.id === id)!
    expect(f.column).toBeGreaterThanOrEqual(n.column + n.group.phases.length)
  }
})

test('a block that cannot be right is refused with the reason', async () => {
  expect(graphOf('# no block here').hasBlock).toBe(false)
  const bad = (body: string) => graphOf(`\`\`\`yaml\n# run-graph v1\nplan: x\ngroups:\n${body}\n\`\`\``).error
  expect(bad('  - id: A\n    needs: [B]\n    phases:\n      - {id: "1", title: t}')).toContain('B, which is not a group')
  expect(bad('  - id: A\n    needs: [B]\n    phases:\n      - {id: "1", title: t}\n  - id: B\n    needs: [A]\n    phases:\n      - {id: "2", title: t}')).toContain('circle')
  expect(bad('  - id: A\n    phases:\n      - {id: "1", title: t}\n      - {id: "1", title: u}')).toContain('phase 1 is listed twice')
  // An example of the block inside the plan's prose is not the plan's block: the last one counts.
  expect(findBlock(`\`\`\`yaml\n# run-graph v1\nplan: old\n\`\`\`\ntext\n\`\`\`yaml\n# run-graph v1\nplan: new\n\`\`\`\n`)).toContain('plan: new')
})

test('a comma or an apostrophe in a title does not cost the phase its id', async () => {
  const read = (phases: string) => graphOf(`\`\`\`yaml\n# run-graph v1\nplan: x\ngroups:\n  - id: A\n    title: Parse, then draw\n    phases:\n${phases}\n\`\`\``)
  const phases = (text: string) => read(text).graph?.groups[0]!.phases
  // The title runs to the next `key:` of the line, commas and all.
  expect(phases('      - {id: "1", title: Read the block, the status file, and the plan}')).toEqual([{ id: '1', title: 'Read the block, the status file, and the plan' }])
  expect(phases('      - {title: Draw lines, stations, id: "2"}')).toEqual([{ id: '2', title: 'Draw lines, stations' }])
  expect(phases('      - {id: "3", title: Step 2: wire it, part 2: test it}')).toEqual([{ id: '3', title: 'Step 2: wire it, part 2: test it' }])
  // An apostrophe inside a word opens no quote: the id after it is still read.
  expect(phases(`      - {title: Don't guess, id: "4"}`)).toEqual([{ id: '4', title: "Don't guess" }])
  // Quoted titles and several phases on one line read as before.
  expect(phases('      - {id: "5", title: "Quoted, with a comma"}')).toEqual([{ id: '5', title: 'Quoted, with a comma' }])
  const flow = graphOf('```yaml\n# run-graph v1\nplan: x\ngroups:\n  - id: A\n    phases: [{id: "1", title: One, two}, {id: "2", title: Three}]\n```').graph
  expect(flow?.groups[0]!.phases).toEqual([{ id: '1', title: 'One, two' }, { id: '2', title: 'Three' }])
  expect(read('      - {id: "1", title: Read, then draw}').graph?.groups[0]!.title).toBe('Parse, then draw')
  // What the tab writes for a title with a comma reads back the same.
  const made = { plan: 'x', groups: [{ id: 'A', title: 'a, b', model: 'opus', effort: 'high', needs: [], phases: [{ id: '1', title: 'c, d: e' }] }] }
  expect(graphOf(['```yaml', ...blockLines(made), '```'].join('\n')).graph).toEqual(made)
})

test('the status file sets each phase, and a group can run once what it needs is done', async () => {
  const status = parseStatus(JSON.stringify({ plan: 'p.md', updated: '2026-12-06T10:00:00Z', phases: { '1': { group: 'A', state: 'done', commit: 'a1b2c3d' }, '2': { group: 'A', state: 'done' }, '3': { group: 'B', state: 'skipped' }, '4': { group: 'C', state: 'running', started: '2026-12-06T09:50:00Z' }, '9': { state: 'no such state' } } })).status!
  const view = railView(graph(), status)
  const state = Object.fromEntries(view.groups.map(x => [x.group.id, x.state]))
  expect(state).toEqual({ A: 'done', B: 'done', C: 'running', D: 'ready', E: 'waiting', F: 'waiting', G: 'waiting' })
  expect(view.counts).toMatchObject({ done: 2, skipped: 1, running: 1, pending: 8 })
  expect(parseStatus('{"plan": "p.md", "phases": {"1": {"sta').error).toContain('not whole JSON')
  // The drawing marks state by shape, and names the junction of C, D and E into F.
  const map = railSvg('identity and flags', view, 420, 'off')
  expect(map.source).toContain('Junction: F needs C, D, E')
  expect(map.alt).toContain('7 groups, 12 phases')
  expect(map.alt).toContain('Can run now: group D')
  expect(railText(view).find(r => r.id === 'C')?.text).toContain('▶━━○━━○')
})

test('a phase the file leaves pending after the run went past it counts as done, marked not recorded', async () => {
  const g = (id: string, needs: string[], ...phases: string[]) => ({ id, title: id, model: 'opus', effort: 'high', needs, phases: phases.map(p => ({ id: p, title: p })) })
  const plan = { plan: 'guide', groups: [g('A', [], 'A1'), g('B', [], 'B1', 'B2', 'B3'), g('C', ['A'], 'C1', 'C2', 'C3'), g('D', [], 'D1', 'D2'), g('E', ['A', 'B', 'C', 'D'], 'E1', 'E2'), g('F', ['E'], 'F1')] }
  const ids = plan.groups.flatMap(x => x.phases.map(p => p.id))
  const view = (states: Record<string, string>) => railView(plan, parseStatus(JSON.stringify({ phases: Object.fromEntries(ids.map(id => [id, { state: states[id] ?? 'done', started: '', ended: '', commit: '' }])) })).status!)
  // A finished plan whose executor never wrote E2: F waits for E and is done, so E2 was passed.
  const finished = view({ E2: 'pending' })
  expect(finished.counts).toMatchObject({ done: 12, pending: 0 })
  expect(finished.unrecorded).toEqual(['E2'])
  expect(finished.groups.find(x => x.group.id === 'E')).toMatchObject({ state: 'done', phases: [{ state: 'done' }, { state: 'done', isUnrecorded: true }] })
  expect(railSvg('guide', finished, 420, 'off').source).toContain('not recorded')
  // An earlier phase of a group whose later phase runs, and everything the group waits for.
  const later = view({ A1: 'pending', C2: 'pending', E1: 'pending', E2: 'running', F1: 'pending' })
  expect(later.unrecorded).toEqual(['A1', 'C2', 'E1'])
  expect(later.counts).toMatchObject({ done: 10, running: 1, pending: 1 })
  // The plan's last phase: nothing ran after it, so nothing says it was passed.
  const last = view({ F1: 'pending' })
  expect(last.counts).toMatchObject({ done: 11, pending: 1 })
  expect(last.unrecorded).toEqual([])
  // Running and failed are the file's own word: kept as written.
  const kept = view({ E1: 'failed', E2: 'running' })
  expect(kept.counts).toMatchObject({ done: 10, running: 1, failed: 1 })
  expect(kept.unrecorded).toEqual([])
  // Without a status file nothing ran: all pending.
  expect(railView(plan).counts.pending).toBe(12)
})

test('an older plan gives the same graph from its prose, and anything unclear gives none', async () => {
  const made = deriveGraph(PROSE)
  expect(made.error).toBeUndefined()
  expect(made.graph?.plan).toBe('identity and flags')
  expect(made.graph?.groups.map(g => `${g.id}:${g.model}/${g.effort}:${g.needs.join('')}:${g.phases.map(p => p.id).join('')}`)).toEqual(['A:opus/high::12', 'B:opus/high::3', 'C:fable/high:AB:456', 'D:sonnet/medium:ABC:7'])
  expect(made.graph?.groups[1]?.phases[0]?.title).toBe('lib/args.py')
  // Added at the end, the plan before it untouched, and it reads back as the same graph.
  const tail = blockTail(PROSE, made.graph!)
  expect(graphOf(PROSE + tail).graph).toEqual(made.graph!)
  expect(tail.startsWith('\n```yaml\n# run-graph v1\n')).toBe(true)
  expect(deriveGraph(PROSE.replace('Group A and Group B', 'Decisions D1 and D2 confirmed')).error).toContain('group C')
  expect(deriveGraph(PROSE.replace('Fable / High effort', 'the strongest model')).error).toContain('model and an effort')
  expect(deriveGraph(PROSE.replace('#### Phase 5: emitters', '')).error).toContain('phase 5 has no heading')
  expect(deriveGraph('# A plan\n\nNo groups at all.').error).toContain('no "Group X" headings')
  // A sentence after the answer is commentary; a condition inside it is not.
  expect(deriveGraph(PROSE.replace('- **Dependencies:** None\n', '- **Dependencies:** None. It works in the main folder and commits nothing.\n')).graph?.groups[1]?.needs).toEqual([])
  expect(deriveGraph(PROSE.replace('- **Phases:** Phase 3\n', '- **Phases:** Phase 3. It ends at the review.\n')).graph?.groups[1]?.phases.map(p => p.id)).toEqual(['3'])
  expect(deriveGraph(PROSE.replace('- **Dependencies:** None\n', '- **Dependencies:** none to start; B2 waits for Group A\n')).error).toContain('group B')
})

test('a do command and a quoted path name the plan', async () => {
  expect(planInText(doArgs('/claude-mem:do plans/2026-12-05-build.md now') ?? '')).toBe('plans/2026-12-05-build.md')
  expect(planInText(doArgs('/do "D:/my plans/a b.md"') ?? '')).toBe('D:/my plans/a b.md')
  expect(doArgs('please do plans/x.md')).toBeUndefined()
})

const pane = () =>
  ({
    component: 'Pane',
    requestId: 'monitor',
    props: { title: 'Monitor', isFocused: true, bodyColumns: 90, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
  }) as const

// A disk under the plugin: files by path, each with the time it was last written; appends go through process.run.
function disk(on: On, files: Record<string, string>) {
  const clock = mock.clock(on, { now: 60_000 })
  const mtime: Record<string, number> = Object.fromEntries(Object.keys(files).map(k => [k, 1]))
  const appended: { path: string; text: string }[] = []
  // The engine hands a path over as the machine spells it (D:\p\plans\x.md on Windows): back to /p/plans/x.md.
  const at = (path: string) => path.replace(/\\/g, '/').replace(/^[A-Za-z]:/, '')
  on('tool.call', () => ({ result: {} }) as never)
  on('agent.list', () => ({ value: [] }) as never)
  on('session.cwd', () => ({ value: '/p' }) as never)
  on('env.get', () => ({ value: undefined }) as never)
  on('ui.toast', () => ({ value: undefined }) as never)
  on('ui.open', () => ({ value: { isPlaced: true } }) as never)
  on('ui.panes', () => ({ value: [{ id: 'monitor' }] }) as never)
  on('session.start', ($, e) => e)
  on('command.register', ($, e) => ({ value: { command: e.name } }) as never)
  let stats = 0
  on('fs.exists', ($, e) => ({ value: files[at(e.path)] !== undefined }) as never)
  on('fs.stat', ($, e) => {
    stats++
    const text = files[at(e.path)]
    if (text === undefined) throw new Error('ENOENT')
    return { value: { kind: 'file', size: text.length, mtimeMs: mtime[at(e.path)], isLink: false } } as never
  })
  on('fs.read', ($, e) => {
    const text = files[at(e.path)]
    if (text === undefined) throw new Error('ENOENT')
    return { value: text } as never
  })
  on('process.run', ($, e) => {
    const path = at(String(e.init?.env?.CM_LOG ?? ''))
    if (path !== '') {
      appended.push({ path, text: e.init?.stdin ?? '' })
      files[path] = (files[path] ?? '') + (e.init?.stdin ?? '')
      mtime[path] = (mtime[path] ?? 0) + 1
    }
    return { value: { exitCode: path === '' ? 1 : 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } } as never
  })
  const write = (path: string, text: string) => {
    files[path] = text
    mtime[path] = (mtime[path] ?? 0) + 1
  }
  return { clock, appended, write, files, stats: () => stats }
}

test('the Railmap tab draws the plan, all pending without a status file, and follows the file once it is written', { options: ALL_ON }, async ($, on) => {
  const d = disk(on, { '/p/plans/build.md': PLAN })
  const ran = await $.command.run({ command: 'railmap', args: 'plans/build.md' } as never)
  expect(ran.text).toContain('7 groups')
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ plugin: 'definitive-monitor', surface, ...pane() } as never)
    await ui.press({ key: 'tab:rail' })
    expect(await ui.find({ type: 'Text', text: /written no status yet \(build\.status\.json\)/ })).toBeDefined()
    expect((await ui.findAll({ type: 'Box' })).filter(b => String(b.key).startsWith('rg:')).length).toBe(7)
    expect(await ui.find({ type: 'Text', text: /waits for C, D, E/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /fable · xhigh/ })).toBeDefined()
    if (surface === 'desktop') {
      const svg = await ui.find({ type: 'Svg' })
      expect(String(svg?.props.alt)).toContain('7 groups, 12 phases. 0 done')
      // The layered view is the one shown first; the metro map is a button away.
      expect(String(svg?.props.source)).toContain('data-view="layered"')
      await ui.press({ key: 'rail:metro' })
      expect(String((await ui.find({ type: 'Svg' }))?.props.source)).toContain('Junction: F needs C, D, E')
      await ui.press({ key: 'rail:layered' })
      expect(String((await ui.find({ type: 'Svg' }))?.props.source)).toContain('data-view="layered"')
    } else expect(await ui.find({ key: 'rail:text' })).toBeDefined()
    await ui.unmount()
  }

  // The executor writes its status: within a few seconds the tab shows it.
  d.write('/p/plans/build.status.json', JSON.stringify({ plan: 'build.md', updated: new Date(50_000).toISOString(), phases: { '1': { group: 'A', state: 'done', started: new Date(10_000).toISOString(), ended: new Date(40_000).toISOString(), commit: 'a1b2c3d' }, '2': { group: 'A', state: 'running', started: new Date(40_000).toISOString() } } }))
  await $.session.start({ cwd: '/p', surface: null, isInteractive: false } as never)
  await d.clock.advance(3_000)
  const ui = await $.ui.mount({ plugin: 'definitive-monitor', surface: 'desktop', ...pane() } as never)
  expect(await ui.find({ key: 'tab:rail' })).toMatchObject({ props: { label: 'Railmap 1/12' } })
  expect(await ui.find({ type: 'Text', text: /written no status yet/ })).toBeUndefined()
  // The done phase carries its commit and how long it took; the running one how long it has run.
  expect(await ui.find({ type: 'Text', text: /a1b2c3d · 30s/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /running 2[0-9]s/ })).toBeDefined()
  expect(String((await ui.find({ type: 'Svg' }))?.props.alt)).toContain('Running: phase 2')
  await ui.unmount()

  // A status caught half written leaves the last good one in place, and says so.
  d.write('/p/plans/build.status.json', '{"plan": "build.md", "phases": {"1": {"sta')
  await d.clock.advance(3_000)
  const half = await $.ui.mount({ plugin: 'definitive-monitor', surface: 'terminal', ...pane() } as never)
  expect(await half.find({ type: 'Text', text: /status file was skipped/ })).toBeDefined()
  expect(await half.find({ type: 'Text', text: /a1b2c3d/ })).toBeDefined()
  await half.unmount()
  expect(d.appended.length).toBe(0)
})

test('a plan with only prose gets its block added at the end, once, and nothing else changes', { options: ALL_ON }, async ($, on) => {
  const d = disk(on, { '/p/plans/old.md': PROSE })
  const ran = await $.command.run({ command: 'railmap', args: '/p/plans/old.md' } as never)
  expect(ran.text).toContain('4 groups')
  expect(d.appended.length).toBe(1)
  expect(d.appended[0]?.path).toBe('/p/plans/old.md')
  expect(d.files['/p/plans/old.md']?.startsWith(PROSE)).toBe(true)
  expect(graphOf(d.files['/p/plans/old.md']!).graph?.groups.length).toBe(4)
  // Read again later, the plan has its block: nothing more is added.
  await $.session.start({ cwd: '/p', surface: null, isInteractive: false } as never)
  await d.clock.advance(5_000)
  expect(d.appended.length).toBe(1)
  const ui = await $.ui.mount({ plugin: 'definitive-monitor', surface: 'terminal', ...pane() } as never)
  await ui.press({ key: 'tab:rail' })
  expect(await ui.find({ type: 'Text', text: /one was made from its group headers and added/ })).toBeDefined()
  await ui.unmount()
})

test('with railGenerate off a prose-only plan is reported and not touched', { options: { ...ALL_ON, railGenerate: false } }, async ($, on) => {
  const d = disk(on, { '/p/plans/old.md': PROSE })
  const ran = await $.command.run({ command: 'railmap', args: '/p/plans/old.md' } as never)
  expect(ran.text).toContain('switched off')
  expect(d.appended.length).toBe(0)
  expect(d.files['/p/plans/old.md']).toBe(PROSE)
  const ui = await $.ui.mount({ plugin: 'definitive-monitor', surface: 'desktop', ...pane() } as never)
  await ui.press({ key: 'tab:rail' })
  expect(await ui.find({ type: 'Text', text: /switched off \(the railGenerate option\)/ })).toBeDefined()
  expect(await ui.find({ type: 'Svg' })).toBeUndefined()
  await ui.unmount()
})

test('prose that cannot be read with confidence writes nothing and gives the reason', { options: ALL_ON }, async ($, on) => {
  const unclear = PROSE.replace('Group A and Group B', 'Phase 0 and the user\'s commit')
  const d = disk(on, { '/p/plans/old.md': unclear })
  const ran = await $.command.run({ command: 'railmap', args: '/p/plans/old.md' } as never)
  expect(ran.text).toContain('group C')
  expect(ran.text).toContain('Nothing was written')
  expect(d.appended.length).toBe(0)
  expect(d.files['/p/plans/old.md']).toBe(unclear)
})

test('the session finds its plan: a do command names it, a plan it only reads is drawn and left alone', { options: ALL_ON }, async ($, on) => {
  const d = disk(on, { '/p/plans/old.md': PROSE, '/p/plans/build.md': PLAN })
  on('prompt.submit', ($, e) => ({ text: e.text }) as never)
  // Read by the session: shown from its prose, the file not written.
  await $.tool.call({ tool: 'Read', file_path: '/p/plans/old.md' } as never)
  expect(d.appended.length).toBe(0)
  let ui = await $.ui.mount({ plugin: 'definitive-monitor', surface: 'terminal', ...pane() } as never)
  await ui.press({ key: 'tab:rail' })
  expect(await ui.find({ type: 'Text', text: /read from its group headers/ })).toBeDefined()
  expect((await ui.findAll({ type: 'Box' })).filter(b => String(b.key).startsWith('rg:')).length).toBe(4)
  await ui.unmount()
  // Run with a do command: that plan takes over, and a plan read afterwards does not replace it.
  await $.prompt.submit({ text: '/do plans/build.md' } as never)
  await $.tool.call({ tool: 'Read', file_path: '/p/plans/old.md' } as never)
  ui = await $.ui.mount({ plugin: 'definitive-monitor', surface: 'terminal', ...pane() } as never)
  expect((await ui.findAll({ type: 'Box' })).filter(b => String(b.key).startsWith('rg:')).length).toBe(7)
  expect(await ui.find({ type: 'Text', text: /the plan of the do command/ })).toBeDefined()
  await ui.unmount()
  expect(d.appended.length).toBe(0)
})

test('only a plan the user named is written: one the model points at is drawn and left alone', { options: ALL_ON }, async ($, on) => {
  const d = disk(on, { '/p/plans/old.md': PROSE, '/p/plans/old.status.json': '{"phases": {}}' })
  on('prompt.submit', ($, e) => ({ text: e.text }) as never)
  // The do skill called by the model, and a status file it wrote: the map, no write.
  await $.tool.call({ tool: 'Skill', skill: 'claude-mem:do', args: 'plans/old.md' } as never)
  await $.tool.call({ tool: 'Write', file_path: '/p/plans/old.status.json', content: '{"phases": {}}' } as never)
  expect(d.appended.length).toBe(0)
  expect(d.files['/p/plans/old.md']).toBe(PROSE)
  const ui = await $.ui.mount({ plugin: 'definitive-monitor', surface: 'terminal', ...pane() } as never)
  await ui.press({ key: 'tab:rail' })
  expect(await ui.find({ type: 'Text', text: /the plan of the do skill/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /read from its group headers/ })).toBeDefined()
  await ui.unmount()
  // A network path in a tool call is not looked at.
  const looked = d.stats()
  await $.tool.call({ tool: 'Skill', skill: 'do', args: '//host/share/plans/x.md' } as never)
  await $.tool.call({ tool: 'Read', file_path: '\\\\host\\share\\plans\\x.status.json' } as never)
  expect(d.stats()).toBe(looked)
  // The user's own do command names the same plan: now the block is added.
  await $.prompt.submit({ text: '/do plans/old.md' } as never)
  expect(d.appended.length).toBe(1)
  expect(d.files['/p/plans/old.md']?.startsWith(PROSE)).toBe(true)
})

test('the railPlan option names the plan when the session has pointed at none', { options: { ...ALL_ON, railPlan: 'plans/build.md' } }, async ($, on) => {
  const d = disk(on, { '/p/plans/build.md': PLAN })
  await $.session.start({ cwd: '/p', surface: null, isInteractive: false } as never)
  await d.clock.advance(3_000)
  const ui = await $.ui.mount({ plugin: 'definitive-monitor', surface: 'terminal', ...pane() } as never)
  await ui.press({ key: 'tab:rail' })
  expect(await ui.find({ type: 'Text', text: /the railPlan option/ })).toBeDefined()
  expect((await ui.findAll({ type: 'Box' })).filter(b => String(b.key).startsWith('rg:')).length).toBe(7)
  await ui.unmount()
})

test('with the railmap switch off there is no tab and no plan is looked for', { options: { ...ALL_ON, railmap: false } }, async ($, on) => {
  const d = disk(on, { '/p/plans/build.md': PLAN })
  await $.tool.call({ tool: 'Read', file_path: '/p/plans/build.md' } as never)
  await $.session.start({ cwd: '/p', surface: null, isInteractive: false } as never)
  await d.clock.advance(5_000)
  const ui = await $.ui.mount({ plugin: 'definitive-monitor', surface: 'desktop', ...pane() } as never)
  expect(await ui.find({ key: 'tab:rail' })).toBeUndefined()
  expect(await ui.find({ key: 'tab:usage' })).toBeDefined()
  await ui.unmount()
  expect(d.stats()).toBe(0)
})

test('the session log keeps the run graph in a keyframe and a phase change as a delta', async () => {
  const d = new FrameDiff()
  const st = { turn: { isRunning: false, startedAt: 0, spawned: 0, finished: 0 }, agents: {}, ops: [], plan: { items: [] }, tasks: [], usage: { rateLimits: [] } }
  const g = graph()
  const key = d.frame({ ...st, rail: { path: '/p/plans/build.md', graph: g } }, 1_000, 'Idle')
  expect(key?.key).toBe(true)
  expect((key?.set as { rail?: { graph: { groups: unknown[] } } }).rail?.graph.groups.length).toBe(7)
  expect(d.frame({ ...st, rail: { path: '/p/plans/build.md', graph: g } }, 2_000, 'Idle')).toBe(undefined)
  const delta = d.frame({ ...st, rail: { path: '/p/plans/build.md', graph: g, status: { phases: { '1': { state: 'running' } } } } }, 3_000, 'Idle')
  expect(delta?.key).toBe(undefined)
  expect((delta?.set as { rail?: { status?: { phases: Record<string, { state: string }> } } }).rail?.status?.phases['1']?.state).toBe('running')
})

// --- The layered view: one card per group, a row per dependency wave, drawn at the pane's own width. ---

// Each card's face as drawn: where it stands, its size, its colors and its markup.
const drawn = (source: string) =>
  [...source.matchAll(/<g transform="translate\((\d+) (\d+)\)"><g class="n z(\d+)[^"]*"><g class="face" id="rm\d+">(<rect data-id="([^"]*)" width="(\d+)" height="(\d+)" rx="7" fill="(#\w+)" stroke="(#\w+)" stroke-width="([\d.]+)"\/>[\s\S]*?)<\/g><\/g><\/g>/g)].map(m => ({
    x: Number(m[1]), y: Number(m[2]), k: Number(m[3]), body: m[4]!, id: m[5]!, w: Number(m[6]), h: Number(m[7]), fill: m[8]!, edge: m[9]!, border: Number(m[10]),
  }))
const cardAt = (source: string, id: string) => drawn(source).find(c => c.id === id)!
const words = (body: string) => [...body.matchAll(/<text [^>]*>([^<]*)<\/text>/g)].map(m => m[1]!)
const styleOf = (source: string) => /<style>([\s\S]*?)<\/style>/.exec(source)?.[1] ?? ''

// Every tag closes in order, no bare ampersand, and every local reference has its target.
function sound(source: string) {
  const open: string[] = []
  const rest = source.replace(/<style>[\s\S]*?<\/style>/, '').replace(/<(\/?)([a-zA-Z]+)(?:\s+[\w:-]+="[^"<>]*")*\s*(\/?)>/g, (_m, end: string, name: string, self: string) => {
    if (end === '/') expect(open.pop()).toBe(name)
    else if (self !== '/') open.push(name)
    return ''
  })
  expect(open).toEqual([])
  expect(rest).not.toContain('<')
  expect(/&(?!amp;|lt;|gt;|quot;)/.test(rest)).toBe(false)
  const ids = new Set([...source.matchAll(/ id="([^"]+)"/g)].map(m => m[1]!))
  for (const m of source.matchAll(/href="#([^"]+)"/g)) expect(ids.has(m[1]!)).toBe(true)
  expect(source).not.toMatch(/<script|<foreignObject|<a[ >]|<image| on[a-z]+=|https?:\/\/(?!www\.w3\.org)/)
}

type Spec = [id: string, needs: string[], state: string | string[], extra?: { model?: string; effort?: string; title?: string; started?: string; ended?: string }]

// A plan and its status from one line per group.
function scene(specs: Spec[]) {
  const groups = specs.map(([id, needs, state, extra]) => ({
    id, title: extra?.title ?? `group ${id}`, model: extra?.model ?? 'opus', effort: extra?.effort ?? 'high', needs,
    phases: (Array.isArray(state) ? state : [state]).map((_s, i) => ({ id: `${id}${i + 1}`, title: `phase ${i + 1} of ${id}` })),
  }))
  const phases: Record<string, object> = {}
  for (const [id, , state, extra] of specs)
    (Array.isArray(state) ? state : [state]).forEach((s, i) => (phases[`${id}${i + 1}`] = { state: s, started: s === 'pending' ? '' : (extra?.started ?? ''), ended: s === 'done' ? (extra?.ended ?? '') : '' }))
  return railView({ plan: 'scene', groups }, parseStatus(JSON.stringify({ phases })).status!)
}

const wide = (roots: number, phases: number, title = 'a title of ordinary length') => ({
  plan: 'wide',
  groups: Array.from({ length: roots }, (_, i) => ({ id: `R${i}`, title, model: 'opus', effort: 'high', needs: i < 6 ? [] : [`R${i - 6}`], phases: Array.from({ length: phases }, (_, j) => ({ id: `${i}.${j}`, title })) })),
})

test('the layered view is exactly as wide as the pane, with no card outside it or over another', async () => {
  for (const width of [320, 560, 812, 1200]) {
    for (const g of [graph(), wide(14, 3)]) {
      const map = railLayered(g.plan, railView(g), width)
      expect(map.width).toBe(width)
      expect(map.source).toContain(`viewBox="0 0 ${width} ${map.height}"`)
      sound(map.source)
      const cards = drawn(map.source)
      expect(cards.length).toBe(g.groups.length)
      for (const c of cards) expect(c.x >= 0 && c.x + c.w <= width && c.y + c.h <= map.height).toBe(true)
      for (const a of cards) for (const b of cards) if (a !== b) expect(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y).toBe(true)
      for (const size of map.source.matchAll(/font-size:([\d.]+)px/g)) expect(Number(size[1])).toBeGreaterThanOrEqual(8)
    }
  }
  // At the reference width six cards stand side by side, at the reference size and margin.
  const six = drawn(railLayered('scene', scene(['A', 'B', 'C', 'R', 'D', 'F'].map((id): Spec => [id, [], 'done', { title: 'short' }])), 812).source)
  expect(six.map(c => [c.x, c.w])).toEqual([[17, 123], [148, 123], [279, 123], [410, 123], [541, 123], [672, 123]])
})

test('the layered view puts a group under what it needs and leaves out links another link implies', async () => {
  const map = railLayered('identity and flags', railView(graph()), 560)
  const y = new Map(drawn(map.source).map(c => [c.id, c.y]))
  for (const g of graph().groups) for (const n of g.needs) expect(y.get(g.id)!).toBeGreaterThan(y.get(n)!)
  const links = [...map.source.matchAll(/data-a="([^"]+)" data-b="([^"]+)"/g)].map(m => `${m[1]}>${m[2]}`).sort()
  expect(links).toEqual(['A>C', 'B>C', 'B>D', 'C>E', 'D>F', 'E>F', 'F>G'])
  // The card lists every need, drawn or not.
  expect(words(cardAt(map.source, 'G').body)).toContain('Needs A, B, C, D, E, F')
  expect(words(cardAt(map.source, 'A').body)).toContain('Needs \u2014')
  // The longest unfinished chain is orange and flows.
  const hot = [...map.source.matchAll(/data-a="([^"]+)" data-b="([^"]+)"><path [^>]*stroke="#ffa45c"[^>]*class="hot"/g)].map(m => `${m[1]}>${m[2]}`).sort()
  expect(hot).toEqual(['A>C', 'C>E', 'E>F', 'F>G'])
  expect(words(map.source)).toContain('WAVE 01')
  expect(words(map.source)).toContain('2 parallel')
  expect(map.alt).toContain('7 groups, 12 phases')
})

test('every card shows its badge, state, needs, title, phases and timing', async () => {
  const view = scene([
    ['AE', [], 'done', { started: '2026-12-31T06:00:00+01:00', ended: '2026-12-31T07:30:00+01:00' }],
    ['AQ', ['AE'], ['done', 'running', 'pending'], { started: '2026-12-31T09:24:00+01:00', ended: '2026-12-31T10:00:00+01:00' }],
    ['AR', ['AQ'], 'pending'],
    ['AB', ['AE'], 'pending', { model: 'sonnet', effort: 'medium' }],
    ['H', ['AE'], 'failed', { model: 'fable', effort: 'xhigh' }],
    ['S', [], 'skipped'],
  ])
  const source = railLayered('scene', view, 812).source
  sound(source)
  const aq = cardAt(source, 'AQ')
  const said = words(aq.body)
  for (const w of ['AQ', 'O', 'HIG', 'RUNNING', 'Needs AE', 'group AQ', 'AQ1', 'AQ2', 'AQ3', 'START', 'END', 'DURATION', '09:24', '\u2026']) expect(said).toContain(w)
  expect(aq.body).toContain('<title>Opus \u00b7 high</title>')
  // Running: cobalt face, static thick border, red word, a dot that pulses, a pale row under the active phase.
  expect([aq.fill, aq.edge, aq.border]).toEqual(['#073e89', '#59baff', 2.4])
  expect(aq.body).toContain('class="rdot"')
  expect(aq.body).toContain('fill="#ffea81"')
  expect(aq.body).not.toContain('<animate')
  expect(styleOf(source)).toContain('fill:#ff0000')
  expect(words(cardAt(source, 'AE').body)).toContain('DONE')
  expect(words(cardAt(source, 'AE').body)).toContain('01:30')
  expect(words(cardAt(source, 'AR').body)).toContain('WAITING')
  expect(words(cardAt(source, 'AB').body)).toEqual(expect.arrayContaining(['READY', 'S', 'MED']))
  expect(words(cardAt(source, 'H').body)).toEqual(expect.arrayContaining(['FAILED', 'F', 'XTR']))
  expect(words(cardAt(source, 'S').body)).toContain('DONE')
  expect(words(source)).not.toContain('Model')
})

// The status badge never meets the model badge: a wave takes fewer columns instead.
test('a header that does not fit takes the wave to fewer columns', async () => {
  const view = scene(['AA', 'AB', 'AC', 'AD', 'AE', 'AF'].map((id, i): Spec => [id, [], i === 0 ? 'running' : 'done', { effort: 'xhigh' }]))
  const cards = drawn(railLayered('scene', view, 812).source)
  expect(cards.length).toBe(6)
  expect(new Set(cards.map(c => c.y)).size).toBeGreaterThan(1)
  for (const c of cards) expect(headerNeed(view.groups.find(g => g.group.id === c.id)!, c.w)).toBeLessThanOrEqual(c.w)
})

test('a long title, long ids and long phase names are all on the card, wrapped', async () => {
  const long = 'one-very-long-unbroken-name-that-has-to-break-somewhere-or-leave-the-card-and-go-on-and-on'
  const view = scene([['58b', [], 'done', { title: long }]])
  view.groups[0]!.phases[0]!.phase.title = long
  const source = railLayered('scene', view, 320).source
  sound(source)
  expect(words(cardAt(source, '58b').body).join('').split(long).length - 1).toBe(2)
})

test('card times are the file\'s own, the duration is elapsed between them', async () => {
  const of = (rows: [string, string, string][]) => {
    const groups = [{ id: 'A', title: 'a', model: 'opus', effort: 'high', needs: [], phases: rows.map((_r, i) => ({ id: `${i}`, title: 't' })) }]
    const phases = Object.fromEntries(rows.map(([state, started, ended], i) => [`${i}`, { state, started, ended }]))
    return timingOf(railView({ plan: 't', groups }, parseStatus(JSON.stringify({ phases })).status!).groups[0]!)
  }
  const at = (d: string, t: string) => `2026-12-${d}T${t}:00+01:00`
  // Across midnight, over a day, gaps counted, rows out of order.
  expect(of([['done', at('30', '23:19'), at('31', '04:34')]])).toEqual({ start: '23:19', end: '04:34', duration: '05:15' })
  expect(of([['done', at('29', '08:00'), at('29', '09:00')], ['done', at('30', '09:00'), at('30', '10:05')]])).toEqual({ start: '08:00', end: '10:05', duration: '26:05' })
  expect(of([['done', at('31', '10:00'), at('31', '12:00')], ['done', at('31', '09:00'), at('31', '11:00')]])).toEqual({ start: '09:00', end: '12:00', duration: '03:00' })
  // Not finished: only the start is known.
  expect(of([['done', at('31', '09:24'), at('31', '10:00')], ['running', at('31', '10:00'), '']])).toEqual({ start: '09:24', end: '\u2026', duration: '\u2026' })
  expect(of([['done', at('31', '09:24'), at('31', '10:00')], ['pending', '', '']])).toEqual({ start: '09:24', end: '\u2026', duration: '\u2026' })
  expect(of([['pending', '', '']])).toEqual({ start: '\u2026', end: '\u2026', duration: '\u2026' })
  // Finished with nothing to show for it, or with something that is no time: unknown, never zero.
  expect(of([['done', '', '']])).toEqual({ start: '?', end: '?', duration: '?' })
  expect(of([['done', 'soon', at('31', '10:00')]])).toEqual({ start: '?', end: '10:00', duration: '?' })
})

test('the badge names the model and effort set, and never guesses one', async () => {
  const of = (model: string, effort: string) => {
    const b = badgeOf(model, effort)
    return `${b.initial}/${b.code} ${b.color} ${b.title}`
  }
  expect(of('opus', 'high')).toBe('O/HIG #88ddff Opus \u00b7 high')
  expect(of('sonnet', 'medium')).toBe('S/MED #ffc583 Sonnet \u00b7 medium')
  expect(of('fable', 'xhigh')).toBe('F/XTR #ffc0df Fable \u00b7 xhigh')
  expect(of('haiku', 'low')).toBe('H/LOW #b6f0a2 Haiku \u00b7 low')
  expect(of('opus', 'max')).toBe('O/MAX #88ddff Opus \u00b7 max')
  expect(of('opus', 'ultracode')).toBe('O/ULTRACODE #88ddff Opus \u00b7 ultracode')
  expect(of('', '')).toBe('?/? #a2b7ce model ? \u00b7 effort ?')
  expect(of('gemini', 'extreme')).toBe('?/? #a2b7ce gemini \u00b7 extreme')
})

// A card's header as drawn: the badge with its two words, and the status word with the room its mark takes.
function headerOf(source: string, card: { body: string }) {
  const size = (cls: string) => Number(new RegExp(`\\.${cls}\\{font-size:([\\d.]+)px`).exec(styleOf(source))![1])
  const badge = /<g transform="translate\(([\d.]+) 6\)">(?:<title>[^<]*<\/title>)?<rect width="([\d.]+)"[^>]*\/><path [^>]*d="M([\d.]+) 1H[^>]*\/><text x="([\d.]+)" y="[\d.]+" class="(f\d+)">([^<]*)<\/text><text x="([\d.]+)" y="[\d.]+" class="(f\d+)">([^<]*)<\/text>/.exec(card.body)!
  const status = /<text x="([\d.]+)" y="([\d.]+)" class="(f\d+)">(DONE|RUNNING|FAILED|READY|WAITING)<\/text>/.exec(card.body)!
  const [x, width, half] = [Number(badge[1]), Number(badge[2]), Number(badge[3])]
  const part = (at: number, cls: string, said: string, from: number, to: number) => ({ said, size: size(cls), room: Math.min(at - from, to - at) * 2 - textWidth(said, size(cls), true) })
  return {
    right: x + width,
    model: part(Number(badge[4]), badge[5]!, badge[6]!, 0, half),
    effort: part(Number(badge[7]), badge[8]!, badge[9]!, half, width - 1),
    // The mark reaches 13.6 left of the word.
    statusLeft: Number(status[1]) - textWidth(status[4]!, size(status[3]!), true) - 13.6,
    statusRight: Number(status[1]),
    statusY: Number(status[2]),
  }
}

const EFFORT_WORDS = [['low', 'LOW'], ['medium', 'MED'], ['high', 'HIG'], ['xhigh', 'XTR'], ['max', 'MAX'], ['ultracode', 'ULTRACODE']] as const

test('six finished cards with two-letter ids stand six across at the reference width, whatever the effort', async () => {
  for (const [effort, said] of EFFORT_WORDS.slice(0, 5)) {
    for (const ids of [['AA', 'AB', 'AC', 'AD', 'AE', 'AF'], ['WW', 'MM', 'WM', 'MW', 'QQ', 'OO']]) {
      const view = scene(ids.map((id): Spec => [id, [], 'done', { effort, title: 'short' }]))
      for (const g of view.groups) expect(headerNeed(g, 123)).toBeLessThanOrEqual(123)
      const source = railLayered('scene', view, 812).source
      expect(drawn(source).map(c => c.w)).toEqual([123, 123, 123, 123, 123, 123])
      for (const c of drawn(source)) expect(headerOf(source, c).effort.said).toBe(said)
    }
  }
})

test('the badge halves hold their words and never meet the status, at any card width', async () => {
  for (const [effort] of EFFORT_WORDS) {
    for (const state of ['done', 'running', 'failed', 'pending']) {
      for (const count of [1, 6]) {
        const view = scene(Array.from({ length: count }, (_, i): Spec => [`W${'WMABCD'[i]}`, [], state, { effort }]))
        // Pane widths that give small, medium and large cards, alone and six to a wave.
        for (const width of [160, 180, 210, 300, 420, 560, 812, 1000]) {
          const source = railLayered('scene', view, width).source
          sound(source)
          for (const c of drawn(source)) {
            const h = headerOf(source, c)
            for (const half of [h.model, h.effort]) {
              expect(half.size).toBeGreaterThanOrEqual(8)
              expect(half.room).toBeGreaterThanOrEqual(2)
            }
            expect(h.right).toBeLessThanOrEqual(c.w - 5)
            expect(h.statusRight).toBeLessThanOrEqual(c.w - 5)
            expect(h.statusLeft).toBeGreaterThanOrEqual(0)
            // On the badge's line the status stands clear to its right; on a narrower card it has a line of its own.
            if (h.statusY < 30) expect(h.statusLeft).toBeGreaterThan(h.right)
            else expect(h.statusY).toBeGreaterThanOrEqual(36)
          }
        }
      }
    }
  }
})

test('an older plan that asks for Ultracode is still read', async () => {
  const made = deriveGraph(PROSE.replace('Fable / High effort', 'Opus / Ultracode'))
  expect(made.error).toBeUndefined()
  expect(made.graph?.groups[2]).toMatchObject({ model: 'opus', effort: 'ultracode' })
})

test('finished prerequisites are toned by their distance from every running group', async () => {
  // A>B>C>run1, C also needed by D>run2 directly; X stands apart; Z failed; E waits.
  const specs: Spec[] = [['A', [], 'done'], ['B', ['A'], 'done'], ['C', ['B'], 'done'], ['R', ['C'], 'running'], ['D', ['A'], 'done'], ['S', ['D', 'B'], 'running'], ['X', [], 'done'], ['Z', [], 'failed'], ['Y', ['X'], 'pending'], ['E', ['R'], 'pending'], ['K', [], 'skipped']]
  const tones = Object.fromEntries(tonesOf(scene(specs)))
  expect(tones).toEqual({ A: 'two', B: 'direct', C: 'direct', R: 'running', D: 'direct', S: 'running', X: 'other', Z: 'failed', Y: 'ready', E: 'other', K: 'other' })
  // Nothing running: no card keeps a tone.
  const idle = Object.fromEntries(tonesOf(scene(specs.map(([id, needs, s, x]): Spec => [id, needs, s === 'running' ? 'done' : s, x]))))
  expect(Object.values(idle).filter(t => t === 'direct' || t === 'two' || t === 'running')).toEqual([])
  const source = railLayered('scene', scene(specs), 812).source
  const face = (id: string) => `${cardAt(source, id).fill} ${cardAt(source, id).edge}`
  expect([face('B'), face('A'), face('Y'), face('X')]).toEqual(['#0d3156 #4d94cc', '#102640 #365c86', '#0b2335 #399d9e', '#131e2d #344459'])
  // Links into a running card are cyan.
  expect(source).toMatch(/data-a="D" data-b="S"><path [^>]*stroke="#(60deff|ffa45c)"/)
  // A failure keeps its own color and is never faded.
  expect(cardAt(source, 'Z').edge).toBe('#ef4444')
  expect(source).toMatch(new RegExp(`<g class="n z${cardAt(source, 'Z').k} x[ "]`))
  expect(styleOf(source)).toContain('.n.x{opacity:1!important}')
})

test('the layered view traces a card by style alone and escapes what the plan says', async () => {
  const g = wide(2, 1, '<b> & "x"')
  const map = railLayered('<p>', railView(g), 560)
  expect(styleOf(map.source)).toContain(':has(.z0:hover)')
  expect(map.source).not.toContain('<b>')
  expect(map.source).toContain('&lt;b&gt;')
  sound(map.source)
})

test('the layered view enlarges a copy of a card and hides none', async () => {
  const source = railLayered('wide', railView(wide(18, 1)), 812).source
  sound(source)
  const cards = drawn(source)
  expect(cards.length).toBe(18)
  // One copy each, after every face and link, pointing at its own face.
  const pops = [...source.matchAll(/<g class="pop z(\d+)"><g class="m" style="transform-origin:([\d.]+)% ([\d.]+)%"><use href="#rm(\d+)"\/>/g)]
  expect(pops.length).toBe(18)
  expect(pops.every(p => p[1] === p[4])).toBe(true)
  expect(source.indexOf('class="pop')).toBeGreaterThan(source.lastIndexOf('class="face"'))
  // The one at the left edge and in the top row grows mostly right and down.
  const first = pops.find(p => Number(p[1]) === cards[0]!.k)!
  expect(Number(first[2]) < 50 && Number(first[3]) < 50).toBe(true)
  const style = styleOf(source)
  expect(style).toContain('.pop.z0{transition:--z 0s 999999s allow-discrete')
  expect(style).toContain('svg:has(.z0:active) .pop.z0{--z:1.8')
  expect(style).toContain('prefers-reduced-motion')
  // No rule takes a neighbour away.
  expect(style).not.toMatch(/visibility|display:none/)
})

test('an enlarged card stays inside the drawing at any pane width', async () => {
  for (const width of [300, 360, 560, 812]) {
    const source = railLayered('identity and flags', railView(graph()), width).source
    const height = Number(/height="(\d+)"/.exec(source)![1])
    const style = styleOf(source)
    for (const c of drawn(source)) {
      const z = Number(new RegExp(`:active\\) \\.pop\\.z${c.k}\\{--z:([\\d.]+)`).exec(style)![1])
      const [, ox, oy] = new RegExp(`<g class="pop z${c.k}"><g class="m" style="transform-origin:([\\d.]+)% ([\\d.]+)%">`).exec(source)!
      const left = c.x - (c.w * (z - 1) * Number(ox)) / 100
      const top = c.y - (c.h * (z - 1) * Number(oy)) / 100
      expect(z).toBeGreaterThan(1)
      expect(left >= -1 && left + c.w * z <= width + 1).toBe(true)
      expect(top >= -1 && top + c.h * z <= height + 1).toBe(true)
    }
  }
})

test('with motion off nothing pulses or tweens, and the click still enlarges', async () => {
  const view = scene([['A', [], 'done'], ['B', ['A'], ['running', 'pending']], ['C', ['B'], 'pending']])
  const full = railLayered('scene', view, 560, 'full').source
  expect(full).toContain('@keyframes')
  const off = railLayered('scene', view, 560, 'off').source
  expect(off).not.toMatch(/@keyframes|animation:|<animate|transform \.25s/)
  expect(styleOf(off)).toContain('svg:has(.z0:active) .pop.z0{--z:1.8')
  sound(off)
})

test('a very large plan drops motion and zoom before data, and says so when nothing fits', async () => {
  const g = wide(60, 3)
  const map = railLayered(g.plan, railView(g), 812)
  expect(map.source.length).toBeLessThanOrEqual(131_072)
  expect(drawn(map.source).length).toBe(60)
  expect(words(cardAt(map.source, 'R59').body)).toContain('59.2')
  const big = wide(90, 8, 'a long title that goes on and on for a while longer')
  const small = railLayered(big.plan, railView(big), 560)
  expect(small.source.length).toBeLessThanOrEqual(131_072)
  expect(drawn(small.source).length).toBe(90)
  sound(small.source)
  const huge = wide(900, 8)
  const none = railLayered(huge.plan, railView(huge), 560)
  expect(none.source.length).toBeLessThanOrEqual(131_072)
  expect(words(none.source).join(' ')).toContain('900 groups')
  sound(none.source)
})

test('the layered view keeps plan text out of its style rules', async () => {
  const g = wide(2, 1)
  g.groups[0]!.id = 'X\n"]{}*{display:none}\f'
  const style = styleOf(railLayered(g.plan, railView(g), 560).source)
  expect(style).not.toContain('display:none')
  expect(style).not.toContain('X')
  expect(style).not.toContain('<')
})

// The app removes every data-* attribute from a drawing before showing it, so no style rule may lean on one.
test('the layered view still lights the pointed card once the app has removed data attributes', async () => {
  const map = railLayered('identity and flags', railView(graph()), 560)
  const shown = map.source.replace(/ data-[\w-]+="[^"]*"/g, '')
  const style = styleOf(shown)
  expect(style).not.toContain('[data-')
  const restores = [...style.matchAll(/svg:has\(\.(z\d+):hover\) \.(k\d+)\{opacity:1\}/g)]
  expect(restores.length).toBe(7)
  for (const [, hovered, lit] of restores) expect(shown).toMatch(new RegExp(`<g class="n ${hovered}[^"]* ${lit}[ "]`))
})

// Room by the Arial table is not room on screen: small type renders a little wider, so keep a margin.
test('the effort word keeps clear of the badge edge on a narrow card', async () => {
  for (const [effort, code] of EFFORT_WORDS.slice(0, 5)) {
    const source = railLayered('scene', scene(['A', 'B', 'C', 'R', 'D', 'F'].map((id): Spec => [id, [], 'done', { title: 'short', effort }])), 812).source
    for (const c of drawn(source)) {
      const edge = Number(/M\d+ 1H(\d+)q3 0 3 3/.exec(c.body)![1]) + 3
      const [, x, cls] = new RegExp(`<text x="([\\d.]+)" y="[\\d.]+" class="(f\\d+)">${code}</text>`).exec(c.body)!
      const size = Number(new RegExp(`\\.${cls}\\{font-size:([\\d.]+)px`).exec(styleOf(source))![1])
      expect(edge - Number(x) - textWidth(code, size, true) / 2).toBeGreaterThanOrEqual(1.5)
    }
  }
})

// A plan file is read as it comes: one huge string in it must not stall the drawing.
test('very long text in a plan is clipped and drawn quickly', async () => {
  const huge = 'x'.repeat(200_000)
  const groups = [{ id: huge, title: huge, model: huge, effort: huge, needs: [], phases: [{ id: huge, title: huge }] }]
  const source = railLayered('huge', railView({ plan: 'huge', groups }), 812).source
  sound(source)
  expect(source.length).toBeLessThanOrEqual(131_072)
  expect(drawn(source).length).toBe(1)
  expect(words(source).join('')).toContain('\u2026')
  expect(source).not.toContain('x'.repeat(1000))
  // A word that happens to name something on every object is still just an unknown one.
  expect(badgeOf('constructor', 'toString')).toMatchObject({ initial: '?', code: '?' })
})
