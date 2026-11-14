import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { unifiedDiff } from './core/linediff'
import { buildLive } from './core/live'
import { classify, planAfter } from './core/ops'
import { FrameDiff, logFileName, STRING_MAX, toJson } from './core/recorder'
import { fluid, isCompact } from './core/layout'
import { modelColor } from './core/style'
import { bandSvg, cardSvg, runs, strip } from './core/timeline'
import { spark, tilesSvg } from './features/cctop'
import { classifyTurn } from './core/stats'
import { svgSize } from './features/kit'
import { shareBar } from './features/usage'
import { planBar } from './features/progress'
import type { DeckAgent, DeckOp } from '../types'

const ALL_ON = { progress: true, agents: true, filetree: true, diff: true, cctop: true, watchdog: true, notify: true }
const SURFACES = ['terminal', 'desktop'] as const

const HUD = {
  phase: 'tool' as const,
  title: '$ npm test',
  detail: '12s · step 3',
  plan: { items: [{ content: 'a', status: 'completed' as const }, { content: 'b', status: 'in_progress' as const }, { content: 'c', status: 'pending' as const }] },
  counters: '',
  label: 'Running',
  op: '$ npm test',
  elapsed: '12s',
  model: 'claude-opus-5-5',
  stats: [{ label: 'tokens', value: '1k' }],
}

const agent = (patch: Partial<DeckAgent> = {}): DeckAgent => ({
  type: 'main',
  description: '',
  status: 'running',
  phase: 'thinking',
  phaseAt: 0,
  tokens: { in: 0, out: 0, cacheR: 0, cacheW: 0 },
  toolCalls: 0,
  startedAt: 0,
  lastActivityAt: 0,
  spans: [{ phase: 'thinking', t0: 50_000 }],
  ...patch,
})

function pane() {
  return {
    component: 'Pane',
    requestId: 'deck',
    props: { title: 'Deck', isFocused: true, bodyColumns: 90, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
  } as const
}

const band = (bodyColumns = 100) =>
  ({ component: 'AbovePrompt', props: { hasSurvey: false, isWorking: true, maxRows: 4, bodyColumns, view: {} } }) as const

// Stands beneath the plugin for the events it raises; returns the toasts it showed.
function answerTools(on: On, result: (tool: string) => unknown = () => ({})) {
  const toasts: string[] = []
  mock.clock(on, { now: 60_000 })
  on('tool.call', ($, e) => ({ result: result(String(e.tool)) }) as never)
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('turn.complete', ($, e) => ({ text: e.answer }))
  on('agent.list', () => ({ value: [] }) as never)
  on('session.cwd', () => ({ value: '/p' }) as never)
  on('ui.toast', ($, e) => {
    toasts.push(e.text)
    return { value: undefined } as never
  })
  return toasts
}

test('unifiedDiff gives hunks with context and nothing for equal text', () => {
  expect(unifiedDiff('a\nb\nc\n', 'a\nb\nc\n', 'x.ts')).toBe('')
  const diff = unifiedDiff('a\nb\nc\nd\n', 'a\nB\nc\nd\ne\n', 'x.ts', 1)
  expect(diff).toBe(['--- a/x.ts', '+++ b/x.ts', '@@ -1,4 +1,5 @@', ' a', '-b', '+B', ' c', ' d', '+e'].join('\n'))
  expect(unifiedDiff('', 'new\n', 'n.ts')).toContain('@@ -0,0 +1,1 @@')
})

test('classify names the work of each tool', () => {
  expect(classify('Bash', { command: 'npm test' })).toEqual({ kind: 'bash', label: 'npm test' })
  expect(classify('Read', { file_path: 'D:\\x\\register.tsx' })).toEqual({ kind: 'read', label: 'register.tsx' })
  expect(classify('Grep', { pattern: 'foo' }).kind).toBe('search')
  expect(classify('mcp__ccd_turn__update_plan', {}).kind).toBe('plan')
  expect(classify('mcp__github__create_issue', {})).toEqual({ kind: 'mcp', label: 'github · create issue' })
})

test('planAfter follows update_plan, TodoWrite and TaskCreate/TaskUpdate', () => {
  const set = planAfter('mcp__ccd_turn__update_plan', { items: [{ content: 'a', status: 'in_progress' }, { content: 'b', status: 'pending' }, { content: 'c', status: 'pending' }] }, { items: [] })!
  const advanced = planAfter('mcp__ccd_turn__update_plan', { advance: true }, set)!
  expect(advanced.items.map(i => i.status)).toEqual(['completed', 'in_progress', 'pending'])
  const jumped = planAfter('mcp__ccd_turn__update_plan', { done: [2], start: 3 }, advanced)!
  expect(jumped.items.map(i => i.status)).toEqual(['completed', 'completed', 'in_progress'])
  expect(planAfter('TodoWrite', { todos: [{ content: 'x', activeForm: 'Doing x', status: 'in_progress' }] }, { items: [] })!.items[0]).toEqual({ content: 'Doing x', status: 'in_progress' })
  const created = planAfter('TaskCreate', { subject: 'one' }, { items: [] })!
  expect(planAfter('TaskUpdate', { taskId: '1', status: 'completed' }, created)!.items[0]!.status).toBe('completed')
  expect(planAfter('Read', {}, { items: [] })).toBeUndefined()
})

test('planBar, strip and spark draw to width', () => {
  const b = planBar(1, 4, 8)
  expect(b.done + b.current + b.left).toHaveLength(8)
  expect(b.done).toBe('━━')
  expect(planBar(0, 0, 6).left).toBe('──────')
  const op: DeckOp = { id: 'o', agentId: 'main', tool: 'Bash', kind: 'bash', label: 'ls', startedAt: 30_000, status: 'running' }
  const cells = strip([{ id: 'main', name: 'main', agent: agent(), ops: [op] }], 60_000, 30)
  expect(cells).toHaveLength(30)
  expect(cells[cells.length - 1]!.glyph).toBe('█')
  expect(runs(cells).map(r => r.text).join('')).toHaveLength(30)
  expect(spark([0, 4, 8], 3)).toBe(' ▄█')
})

test('bandSvg is one animated svg and stays under the element limit with many ops', () => {
  const ops: DeckOp[] = Array.from({ length: 300 }, (_, i) => ({ id: `o${i}`, agentId: 'main', tool: 'Read', kind: 'read', label: `f${i}.ts`, startedAt: i * 200, endedAt: i * 200 + 150, status: 'ok' }))
  const svg = bandSvg(HUD, [{ id: 'main', name: 'main', agent: agent(), ops }], 60_000, 900)
  expect(svg.startsWith('<svg')).toBe(true)
  expect(svg).toContain('<animate')
  expect(svg).toContain('PLAN')
  expect(svg.length).toBeLessThan(131_072)
})

test('cardSvg stacks status, timeline and plan, the model named in its color', () => {
  const lanes = [
    { id: 'main', name: 'main', agent: agent({ model: 'claude-opus-5-5' }), ops: [] },
    { id: 'a1', name: 'implementation', agent: agent({ model: 'claude-haiku-5-5' }), ops: [] },
  ]
  const svg = cardSvg(HUD, lanes, 60_000, 420)
  const at = (text: string) => svg.indexOf(text)
  expect(at('Running')).toBeGreaterThan(0)
  expect(at('TIMELINE')).toBeGreaterThan(at('Running'))
  expect(at('PLAN')).toBeGreaterThan(at('TIMELINE'))
  expect(svg).toContain('opus-5-5')
  expect(svg).toContain(modelColor('claude-haiku-5-5'))
  expect(svg).toContain('implementation')
  expect(svg).toContain('next')
  expect(cardSvg({ ...HUD, plan: { items: [] } }, lanes, 60_000, 420)).toContain('ACTIVITY')
})

test('layout: auto goes compact below 640px; a pick wins', () => {
  expect(isCompact('auto', 500)).toBe(true)
  expect(isCompact('auto', 900)).toBe(false)
  expect(isCompact('compact', 1400)).toBe(true)
  expect(isCompact('wide', 300)).toBe(false)
  expect(modelColor('claude-sonnet-5-5')).not.toBe(modelColor('claude-opus-5-5'))
  expect(modelColor(undefined)).toBe('#94a3b8')
})

test('tilesSvg draws a tile per metric, a gauge for a percentage', () => {
  const svg = tilesSvg(
    [
      { label: 'tokens / min', value: '1.2k', values: [1, 3, 2], color: '#d97757' },
      { label: 'context', value: '40%', values: [], color: '#a78bfa', gauge: 40 },
    ],
    500,
  )
  expect(svg).toContain('TOKENS / MIN')
  expect(svg).toContain('CONTEXT')
  expect(svg).toContain('<path')
})

test('watchdog flags the same call made repeatCount times', { options: { ...ALL_ON, repeatCount: 3 } }, async ($, on) => {
  const toasts = answerTools(on)
  for (let i = 0; i < 3; i++) await $.tool.call({ tool: 'Read', file_path: '/x/same.ts' } as never)
  expect(toasts.join('\n')).toContain('same Read call 3 times')
})

test('Files tab shows the session diff of a changed file', { options: ALL_ON }, async ($, on) => {
  answerTools(on)
  let disk: string | undefined = 'one\ntwo\n'
  on('fs.exists', () => ({ value: disk !== undefined }) as never)
  on('fs.stat', () => ({ value: { kind: 'file', size: 8, mtimeMs: 0, isLink: false } }) as never)
  on('fs.read', () => ({ value: disk }) as never)

  await $.tool.call({ tool: 'Edit', file_path: '/p/a.txt', old_string: 'two', new_string: 'TWO' } as never)
  disk = 'one\nTWO\n'

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ plugin: 'agentdeck', surface, ...pane() } as never)
    await ui.press({ key: 'tab:files' })
    await ui.press({ key: 'a:/p/a.txt' })
    const code = await ui.find({ type: 'Code' })
    expect(code).toBeDefined()
    expect(JSON.stringify(code)).toContain('+TWO')
    await ui.press({ key: 'back' })
    await ui.press({ key: 'tab:live' })
    await ui.unmount()
  }
})

test('Deck tabs show live work, agents, background processes and commands', { options: ALL_ON }, async ($, on) => {
  answerTools(on, tool => (tool === 'Bash' ? { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'bg1' } : {}))
  await $.turn.start({ text: 'go', turnId: 't1' } as never)
  await $.tool.call({ tool: 'mcp__ccd_turn__update_plan', items: [{ content: 'Look around', status: 'completed' }, { content: 'Fix the tabs', status: 'in_progress' }] } as never)
  await $.tool.call({ tool: 'Read', file_path: '/p/src/a.ts' } as never)
  await $.tool.call({ tool: 'Bash', command: 'npm run dev', run_in_background: true } as never)

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ plugin: 'agentdeck', surface, ...pane() } as never)
    await ui.press({ key: 'tab:live' })
    expect(await ui.find({ type: 'Text', text: /Fix the tabs/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /a\.ts/ })).toBeDefined()
    if (surface === 'desktop') expect(await ui.find({ type: 'Svg' })).toBeDefined()

    await ui.press({ key: 'tab:agents' })
    expect(await ui.find({ type: 'Text', text: 'main' })).toBeDefined()

    await ui.press({ key: 'tab:procs' })
    expect(await ui.find({ type: 'Text', text: /npm run dev/ })).toBeDefined()

    await ui.press({ key: 'tab:cmds' })
    expect(await ui.find({ type: 'Text', text: /npm run dev/ })).toBeDefined()
    await ui.press({ key: 'c:failed' })
    expect(await ui.find({ type: 'Text', text: /No failed commands/ })).toBeDefined()
    await ui.press({ key: 'c:all' })
    await ui.unmount()
  }
})

test('activity band shows while a turn runs and hides on Hide', { options: ALL_ON }, async ($, on) => {
  answerTools(on)
  // The engine's own band, drawn once the plugin hands the site on.
  on('ui.render', { component: 'AbovePrompt' }, ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine band</Text>
  })
  await $.turn.start({ text: 'go', turnId: 't1' } as never)
  await $.tool.call({ tool: 'TodoWrite', todos: [{ content: 'a', activeForm: 'Doing a', status: 'completed' }, { content: 'b', activeForm: 'Doing b', status: 'in_progress' }] } as never)

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ plugin: 'agentdeck', surface, ...band() } as never)
    expect(await ui.find({ key: 'bar' })).toBeDefined()
    if (surface === 'desktop') expect(await ui.find({ type: 'Svg' })).toBeDefined()
    else expect(await ui.find({ type: 'Text', text: /1\/2/ })).toBeDefined()
    await ui.press({ key: 'hide' })
    expect(await ui.find({ key: 'bar' })).toBeUndefined()
    await ui.unmount()
    await $.turn.start({ text: 'again', turnId: `t-${surface}` } as never)
  }
})

test('notify sends a native notification for a long turn only', { options: { ...ALL_ON, notifyAfterSeconds: 60 } }, async ($, on) => {
  answerTools(on)
  const sent: string[] = []
  on('ui.notify', ($, e) => {
    sent.push(e.text)
    return { value: { isSent: true, channel: 'test' } } as never
  })
  const usage = { model: 'm', input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
  await $.turn.complete({ answer: 'quick', durationMs: 5_000, isAborted: false, turnId: 'a', reason: 'answer', usage } as never)
  await $.turn.complete({ answer: '\nAll tests pass.\nmore', durationMs: 90_000, isAborted: false, turnId: 'b', reason: 'answer', usage } as never)
  await $.turn.complete({ answer: 'stopped', durationMs: 90_000, isAborted: true, turnId: 'c', reason: 'aborted', usage } as never)
  expect(sent).toEqual(['Done: All tests pass.'])
})

test('every tab and the band draw at 110 and 144 columns', { options: ALL_ON }, async ($, on) => {
  answerTools(on)
  await $.turn.start({ text: 'go', turnId: 't1' } as never)
  await $.tool.call({ tool: 'Read', file_path: '/p/src/a.ts' } as never)
  for (const columns of [110, 144]) {
    for (const surface of SURFACES) {
      const target = pane()
      const ui = await $.ui.mount({ plugin: 'agentdeck', surface, ...target, props: { ...target.props, bodyColumns: columns - 30 } } as never)
      for (const tab of ['live', 'agents', 'procs', 'cmds', 'files', 'top', 'usage']) {
        await ui.press({ key: `tab:${tab}` })
        expect(await ui.drawn()).toBeDefined()
      }
      await ui.unmount()
      const b = await $.ui.mount({ plugin: 'agentdeck', surface, ...band(columns) } as never)
      expect(await b.find({ key: 'bar' })).toBeDefined()
      await b.unmount()
    }
  }
})

test('toJson cuts long strings, drops cycles and never throws', () => {
  const o: Record<string, unknown> = { a: 'x'.repeat(STRING_MAX + 5), f: () => 1 }
  o.self = o
  const j = JSON.parse(toJson(o)) as Record<string, string>
  expect(j.a!.endsWith('…[cut 5 chars]')).toBe(true)
  expect(j.self).toBe('[cycle]')
  expect('f' in j).toBe(false)
})

test('elapsed time is zero before the first turn, not the time since 1970', () => {
  const now = 1_763_100_000_000
  const st = { turn: { isRunning: false, startedAt: 0, spawned: 0, finished: 0 }, agents: { main: agent() }, ops: [], plan: { items: [] }, tasks: [], usage: { rateLimits: [] } }
  expect(buildLive(st, now).hud.elapsed).toBe('0s')
  expect(buildLive({ ...st, turn: { ...st.turn, isRunning: true, startedAt: now - 12_000 } }, now).hud.elapsed).toBe('12s')
  expect(buildLive({ ...st, turn: { ...st.turn, startedAt: now - 60_000, endedAt: now - 30_000 } }, now).hud.elapsed).toBe('30s')
})

test('FrameDiff gives a keyframe, then only what changed, then nothing', () => {
  const d = new FrameDiff()
  const st = { turn: { isRunning: true, startedAt: 0, spawned: 0, finished: 0 }, agents: { main: agent() }, ops: [], plan: { items: [] }, tasks: [], usage: { rateLimits: [] } }
  expect(d.frame(st, 1000, 'Thinking')?.key).toBe(true)
  expect(d.frame(st, 2000, 'Thinking')).toBe(undefined)
  const op: DeckOp = { id: 'o1', agentId: 'main', tool: 'Bash', kind: 'bash', label: 'ls', startedAt: 2500, status: 'running' }
  const f = d.frame({ ...st, ops: [op] }, 3000, '$ ls')
  expect(f?.key).toBe(undefined)
  expect(f?.ops).toEqual([op])
  expect(f?.say).toBe('$ ls')
  expect(f?.set).toBe(undefined)
})

test('session log appends every event as NDJSON lines', { options: { ...ALL_ON, record: true, recordDir: '/logs', recordName: 'demo' } }, async ($, on) => {
  answerTools(on, () => 'file text')
  const written: string[] = []
  let created = ''
  on('session.id', () => ({ value: 'abcdef123456' }) as never)
  on('store.get', () => ({ value: undefined }) as never)
  on('store.set', () => ({ value: undefined }) as never)
  on('env.get', () => ({ value: undefined }) as never)
  on('fs.exists', () => ({ value: false }) as never)
  on('fs.write', ($, e) => {
    created = e.path
    return { value: undefined } as never
  })
  on('process.run', ($, e) => {
    written.push(e.init?.stdin ?? '')
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } } as never
  })
  on('session.messages', () => ({ value: [{ role: 'user', content: [{ type: 'text', text: 'hello there' }] }] }) as never)
  await $.tool.call({ tool: 'Read', file_path: '/p/a.ts' } as never)
  await $.turn.complete({ answer: 'done', durationMs: 1000, isAborted: false, turnId: 't1', reason: 'answer' } as never)
  expect(created.replace(/\\/g, '/').endsWith('/logs/session_demo.log')).toBe(true)
  const lines = written.join('').trim().split('\n').map(l => JSON.parse(l) as { k: string; ev?: string; seq: number; data?: unknown })
  const call = lines.find(l => l.k === 'in' && l.ev === 'tool.call')
  expect(call).toBeDefined()
  expect(JSON.stringify(call!.data)).toContain('/p/a.ts')
  const out = lines.find(l => l.k === 'out' && l.ev === 'tool.call')
  expect(JSON.stringify(out!.data)).toContain('file text')
  expect(lines.every((l, i) => i === 0 || l.seq > lines[i - 1]!.seq)).toBe(true)
  expect(lines.some(l => l.ev?.startsWith('fs.') || l.ev?.startsWith('process.'))).toBe(false)
  expect(JSON.stringify(lines.find(l => l.k === 'msg'))).toContain('hello there')
  // Frames come from engine events too, not only from the clock's interval.
  expect(lines.some(l => l.k === 'frame')).toBe(true)
  const times = lines.map(l => (l as unknown as { t: number }).t)
  expect(times.every((t, i) => i === 0 || t >= times[i - 1]!)).toBe(true)
})

test('fluid drawings drop their fixed size and stretch to the slot', () => {
  const svg = fluid('<svg xmlns="http://www.w3.org/2000/svg" width="420" height="300" viewBox="0 0 420 300"><rect/></svg>')
  expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" width="100%"')).toBe(true)
  expect(svg).toContain('viewBox="0 0 420 300"')
  expect(svg).not.toContain('height="300"')
})

test('svgSize reads the root box the drawing is given', () => {
  expect(svgSize('<svg xmlns="http://www.w3.org/2000/svg" width="420" height="188" viewBox="0 0 420 188"></svg>')).toEqual({ width: 420, height: 188 })
  expect(svgSize('<svg viewBox="0 0 1 1"></svg>')).toBe(undefined)
})

test('classifyTurn files a turn under what it mostly did', () => {
  expect(classifyTurn(new Set(['read', 'edit']), false, false)).toBe('coding')
  expect(classifyTurn(new Set(['edit', 'bash']), true, true)).toBe('debugging')
  expect(classifyTurn(new Set(['bash']), false, true)).toBe('testing')
  expect(classifyTurn(new Set(['read', 'search']), false, false)).toBe('exploration')
  expect(classifyTurn(new Set(['agent', 'edit']), false, false)).toBe('delegation')
  expect(classifyTurn(new Set(), false, false)).toBe('conversation')
  expect(shareBar(1, 4, 8)).toBe('██······')
})

test('Usage tab adds up calls by tool and turns by activity', { options: ALL_ON }, async ($, on) => {
  answerTools(on)
  await $.turn.start({ text: 'go', turnId: 't1' } as never)
  await $.tool.call({ tool: 'Edit', file_path: '/p/a.ts', old_string: 'a', new_string: 'b' } as never)
  await $.tool.call({ tool: 'Edit', file_path: '/p/b.ts', old_string: 'a', new_string: 'b' } as never)
  await $.turn.complete({ answer: 'done', durationMs: 1000, isAborted: false, turnId: 't1', reason: 'answer' } as never)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ plugin: 'agentdeck', surface, ...pane() } as never)
    await ui.press({ key: 'tab:usage' })
    expect(await ui.find({ type: 'Text', text: 'Edit' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'coding' })).toBeDefined()
    await ui.unmount()
  }
})

for (const tabStyle of ['underline', 'boxed'] as const) {
  test(`tabs work in the ${tabStyle} style`, { options: { ...ALL_ON, tabStyle } }, async ($, on) => {
    answerTools(on)
    for (const surface of SURFACES) {
      const ui = await $.ui.mount({ plugin: 'agentdeck', surface, ...pane() } as never)
      await ui.press({ key: 'tab:cmds' })
      expect(await ui.find({ type: 'Text', text: 'No commands run yet.' })).toBeDefined()
      await ui.unmount()
    }
  })
}

test('logFileName fills a [name] pattern with the session name', () => {
  expect(logFileName('', 'my session')).toBe('session_my-session.log')
  expect(logFileName('cmom_[name].log', 'thisSession')).toBe('cmom_thisSession.log')
  expect(logFileName('cmom_[name]', 'fix bug #2')).toBe('cmom_fix-bug-2.log')
  expect(logFileName('cmom', 'x')).toBe('session_cmom.log')
})
