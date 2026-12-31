import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { planInText, doArgs } from './core/rail'
import { FrameDiff } from './core/recorder'
import { blockLines, blockTail, deriveGraph, findBlock, graphOf, parseStatus, railView } from './core/railgraph'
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

const drawn = (source: string) =>
  [...source.matchAll(/<rect class="c c\d+" data-id="([^"]+)" x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)"/g)].map(m => ({ id: m[1]!, x: Number(m[2]), y: Number(m[3]), w: Number(m[4]), h: Number(m[5]) }))

const wide = (roots: number, phases: number, title = 'a title of ordinary length') => ({
  plan: 'wide',
  groups: Array.from({ length: roots }, (_, i) => ({ id: `R${i}`, title, model: 'opus', effort: 'high', needs: i < 6 ? [] : [`R${i - 6}`], phases: Array.from({ length: phases }, (_, j) => ({ id: `${i}.${j}`, title })) })),
})

test('the layered view is exactly as wide as the pane, with no card outside it or over another', async () => {
  for (const width of [320, 560, 1200]) {
    for (const g of [graph(), wide(14, 3)]) {
      const map = railLayered(g.plan, railView(g), width)
      expect(map.width).toBe(width)
      expect(map.source).toContain(`viewBox="0 0 ${width} ${map.height}"`)
      const cards = drawn(map.source)
      expect(cards.length).toBe(g.groups.length)
      for (const c of cards) expect(c.x >= 0 && c.x + c.w <= width).toBe(true)
      for (const a of cards) for (const b of cards) if (a !== b) expect(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y).toBe(true)
      for (const size of map.source.matchAll(/font-size="([\d.]+)"/g)) expect(Number(size[1])).toBeGreaterThanOrEqual(10)
    }
  }
})

test('the layered view puts a group under what it needs and leaves out links another link implies', async () => {
  const map = railLayered('identity and flags', railView(graph()), 560)
  const y = new Map(drawn(map.source).map(c => [c.id, c.y]))
  for (const g of graph().groups) for (const n of g.needs) expect(y.get(g.id)!).toBeGreaterThan(y.get(n)!)
  const links = [...map.source.matchAll(/data-a="([^"]+)" data-b="([^"]+)"/g)].map(m => `${m[1]}>${m[2]}`).sort()
  expect(links).toEqual(['A>C', 'B>C', 'B>D', 'C>E', 'D>F', 'E>F', 'F>G'])
  expect(map.source).toContain('needs A, B, C, D, E, F')
  expect(map.source).toContain('open chain: A → C → E → F → G')
  expect(map.alt).toContain('7 groups, 12 phases')
})

test('the layered view traces a card by style alone and escapes what the plan says', async () => {
  const g = wide(2, 1, '<b> & "x"')
  const map = railLayered('<p>', railView(g), 560)
  expect(map.source).toContain(':has(.c0:hover)')
  expect(map.source).not.toContain('<script')
  expect(map.source).not.toContain('<b>')
  expect(map.source).toContain('&lt;b&gt;')
})

test('the layered view of a very large plan stays within what an Svg takes', async () => {
  const g = wide(90, 8, 'a long title that goes on and on for a while longer')
  const map = railLayered(g.plan, railView(g), 560)
  expect(map.source.length).toBeLessThanOrEqual(131_072)
  expect(drawn(map.source).length).toBe(90)
})

test('the layered view keeps plan text out of its style rules', async () => {
  const g = wide(2, 1)
  g.groups[0]!.id = 'X\n"]{}*{display:none}\f'
  const map = railLayered(g.plan, railView(g), 560)
  const style = /<style>([\s\S]*?)<\/style>/.exec(map.source)![1]!
  expect(style).not.toContain('display:none')
  expect(style).not.toContain('X')
})

// The app removes every data-* attribute from a drawing before showing it, so no style rule may lean on one.
test('the layered view still lights the pointed card once the app has removed data attributes', async () => {
  const map = railLayered('identity and flags', railView(graph()), 560)
  const shown = map.source.replace(/ data-[\w-]+="[^"]*"/g, '')
  const style = /<style>([\s\S]*?)<\/style>/.exec(shown)![1]!
  expect(style).not.toContain('[data-')
  const restores = [...style.matchAll(/svg:has\(\.(c\d+):hover\) \.(k\d+)\{opacity:1\}/g)]
  expect(restores.length).toBe(7)
  for (const [, hovered, lit] of restores) {
    expect(shown).toMatch(new RegExp(`<rect class="c ${hovered}"`))
    expect(shown).toMatch(new RegExp(`<g class="n[^"]* ${lit}[ "]`))
  }
})
