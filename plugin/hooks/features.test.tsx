import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { unifiedDiff } from './core/linediff'
import { buildLive } from './core/live'
import { classify, planAfter } from './core/ops'
import { bodyDigest, FrameDiff, isModelUrl, isOwnEvent, journalFileName, logFileName, noteModelHost, parseGit, pendingLines, plainPrompt, recordHttp, safeBody, safeHttp, safeInput, safeUrl, STRING_MAX, toJson } from './core/recorder'
import { activitySvg, fluid, isCompact } from './core/layout'
import { modelColor } from './core/style'
import { activitySig, bandSvg, cardSvg, HOLD_MS, loopAt, onceAt, pulseSvg, runs, steady, strip } from './core/timeline'
import { spark, tilesSvg, tween } from './features/cctop'
import { classifyTurn } from './core/stats'
import { svgSize } from './features/kit'
import { shareBar, sharesSvg } from './features/usage'
import { planBar } from './features/progress'
import type { MonitorAgent, MonitorOp } from '../types'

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

const agent = (patch: Partial<MonitorAgent> = {}): MonitorAgent => ({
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
    requestId: 'monitor',
    props: { title: 'Monitor', isFocused: true, bodyColumns: 90, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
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
  const op: MonitorOp = { id: 'o', agentId: 'main', tool: 'Bash', kind: 'bash', label: 'ls', startedAt: 30_000, status: 'running' }
  const cells = strip([{ id: 'main', name: 'main', agent: agent(), ops: [op] }], 60_000, 30)
  expect(cells).toHaveLength(30)
  expect(cells[cells.length - 1]!.glyph).toBe('█')
  expect(runs(cells).map(r => r.text).join('')).toHaveLength(30)
  expect(spark([0, 4, 8], 3)).toBe(' ▄█')
})

test('bandSvg is one animated svg and stays under the element limit with many ops', () => {
  const ops: MonitorOp[] = Array.from({ length: 300 }, (_, i) => ({ id: `o${i}`, agentId: 'main', tool: 'Read', kind: 'read', label: `f${i}.ts`, startedAt: i * 200, endedAt: i * 200 + 150, status: 'ok' }))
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
    const ui = await $.ui.mount({ plugin: 'definitive-monitor', surface, ...pane() } as never)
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

test('Monitor tabs show live work, agents, background processes and commands', { options: ALL_ON }, async ($, on) => {
  answerTools(on, tool => (tool === 'Bash' ? { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'bg1' } : {}))
  await $.turn.start({ text: 'go', turnId: 't1' } as never)
  await $.tool.call({ tool: 'mcp__ccd_turn__update_plan', items: [{ content: 'Look around', status: 'completed' }, { content: 'Fix the tabs', status: 'in_progress' }] } as never)
  await $.tool.call({ tool: 'Read', file_path: '/p/src/a.ts' } as never)
  await $.tool.call({ tool: 'Bash', command: 'npm run dev', run_in_background: true } as never)

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ plugin: 'definitive-monitor', surface, ...pane() } as never)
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
    const ui = await $.ui.mount({ plugin: 'definitive-monitor', surface, ...band() } as never)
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
      const ui = await $.ui.mount({ plugin: 'definitive-monitor', surface, ...target, props: { ...target.props, bodyColumns: columns - 30 } } as never)
      for (const tab of ['live', 'agents', 'procs', 'cmds', 'files', 'top', 'usage']) {
        await ui.press({ key: `tab:${tab}` })
        expect(await ui.drawn()).toBeDefined()
      }
      await ui.unmount()
      const b = await $.ui.mount({ plugin: 'definitive-monitor', surface, ...band(columns) } as never)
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
  const op: MonitorOp = { id: 'o1', agentId: 'main', tool: 'Bash', kind: 'bash', label: 'ls', startedAt: 2500, status: 'running' }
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
    const ui = await $.ui.mount({ plugin: 'definitive-monitor', surface, ...pane() } as never)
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
      const ui = await $.ui.mount({ plugin: 'definitive-monitor', surface, ...pane() } as never)
      await ui.press({ key: 'tab:cmds' })
      expect(await ui.find({ type: 'Text', text: 'No commands run yet.' })).toBeDefined()
      await ui.unmount()
    }
  })
}

// Stands beneath the recorder: the files it appends to, by path, and the working copy git reports.
function logSink(on: On) {
  const files: Record<string, string> = {}
  on('session.id', () => ({ value: 'abcdef123456' }) as never)
  on('store.get', () => ({ value: undefined }) as never)
  on('store.set', () => ({ value: undefined }) as never)
  on('env.get', () => ({ value: undefined }) as never)
  on('fs.exists', () => ({ value: false }) as never)
  on('fs.write', () => ({ value: undefined }) as never)
  on('session.messages', () => ({ value: [] }) as never)
  on('process.run', ($, e) => {
    const file = e.init?.env?.CM_LOG?.replace(/\\/g, '/')
    if (file !== undefined) files[file] = (files[file] ?? '') + (e.init?.stdin ?? '')
    return { value: { exitCode: 0, stdout: '# branch.oid abcdef0123456789\n# branch.head main\n1 .M N... a.ts\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } } as never
  })
  const lines = (suffix: string) =>
    Object.entries(files)
      .filter(([f]) => f.endsWith(suffix))
      .flatMap(([, text]) => text.trim().split('\n'))
      .filter(Boolean)
      .map(l => JSON.parse(l) as Record<string, unknown>)
  return { files, lines }
}

test('an HTTP call is logged with its body whole, its hash and both request ids', async () => {
  const body = JSON.stringify({ model: 'claude-opus-5-5', messages: [{ role: 'user', content: 'x'.repeat(STRING_MAX + 10) }] })
  let now = 5_000
  const clock = { now: async () => (now += 40) }
  const call = { url: 'https://api.anthropic.com/v1/messages?beta=true', init: { method: 'POST', headers: { 'X-Client-Request-Id': 'cid-1', 'x-stainless-retry-count': '1' }, body } }
  const before = pendingLines().length
  await recordHttp({ clock } as never, call, async () => ({ value: { status: 200, ok: true, headers: { 'request-id': 'req_42' }, text: '', isStreaming: true } }))
  await recordHttp({ clock } as never, call, async () => Promise.reject(new Error('ECONNRESET'))).catch(() => undefined)
  const lines = pendingLines().slice(before).map(l => JSON.parse(l) as Record<string, unknown>)
  expect(lines.map(l => l.k)).toEqual(['in', 'out', 'http', 'in', 'err', 'http'])
  const sent = lines[0] as { seq: number; data: { init: { body: string } } }
  expect(sent.data.init.body).toBe(body)
  const http = lines[2]!
  expect(http.of).toBe(sent.seq)
  expect(http.id).toBe('req_42')
  expect(http.cid).toBe('cid-1')
  expect(http.retry).toBe(1)
  expect(http.status).toBe(200)
  expect(http.stream).toBe(true)
  expect(http.model).toBe('claude-opus-5-5')
  expect(http.chars).toBe(body.length)
  expect(http.bytes).toBe(body.length)
  expect(http.sha256).toBe((await bodyDigest(body)).sha256)
  expect(String(http.sha256)).toMatch(/^[0-9a-f]{64}$/)
  expect(lines[5]!.error).toContain('ECONNRESET')
  expect(lines[5]!.status).toBe(undefined)
})

test('credentials never reach the log: headers, auth handle, URL, environment, and non-model bodies', async () => {
  const KEY = 'sk-live-0123456789abcdef'
  const model = { url: 'https://api.anthropic.com/v1/messages?beta=true', init: { method: 'POST', auth: 'sess_0123456789abcdef', headers: { Authorization: `Bearer ${KEY}`, 'X-Api-Key': KEY, Cookie: `sid=${KEY}`, 'anthropic-version': '2023-06-01' }, body: JSON.stringify({ model: 'm', messages: [{ role: 'user', content: 'my token is fine here' }], metadata: { api_key: 'kept: a model body is logged as sent' } }) } }
  const safe = safeHttp(model) as typeof model
  expect(JSON.stringify(safe)).not.toContain(KEY)
  expect(safe.init.auth).toBe('[redacted]')
  expect(safe.init.headers.Authorization).toBe('[redacted]')
  expect(safe.init.headers['anthropic-version']).toBe('2023-06-01')
  expect(safe.init.body).toBe(model.init.body)

  // Anything else (a token exchange) loses the credential fields of its body, and of its reply.
  const exchange = { url: `https://auth.example.com/oauth/token?client_secret=${KEY}&state=1`, init: { method: 'POST', body: JSON.stringify({ grant_type: 'refresh_token', refresh_token: KEY, scope: 'read' }) } }
  const before = pendingLines().length
  await recordHttp({ clock: { now: async () => 7_000 } } as never, exchange, async () => ({ value: { status: 200, ok: true, headers: { 'Set-Cookie': `s=${KEY}`, 'anthropic-ratelimit-tokens-remaining': '900' }, text: JSON.stringify({ access_token: KEY, expires_in: 3600 }) } }))
  const written = pendingLines().slice(before)
  expect(written.join('\n')).not.toContain(KEY)
  const lines = written.map(l => JSON.parse(l) as Record<string, unknown>)
  expect(JSON.stringify(lines[0])).toContain('"grant_type\\":\\"refresh_token\\"')
  expect(JSON.stringify(lines[1])).toContain('"anthropic-ratelimit-tokens-remaining":"900"')
  expect(JSON.stringify(lines[1])).toContain('expires_in')
  expect(lines[2]!.redacted).toBe(true)
  expect(lines[2]!.url).toBe('https://auth.example.com/oauth/token?client_secret=[redacted]&state=1')
  // The hash is still of what was really sent.
  expect(lines[2]!.sha256).toBe((await bodyDigest(exchange.init.body)).sha256)

  // Only a known model host with the endpoint as its path keeps its body: a look-alike URL does not.
  expect(isModelUrl('https://api.anthropic.com/v1/messages?beta=true')).toBe(true)
  expect(isModelUrl('https://api.anthropic.com/v1/messages/count_tokens')).toBe(true)
  for (const fake of ['https://evil.example/v1/messages', 'https://auth.example.com/oauth/token?next=/v1/messages', 'https://auth.example.com/oauth/token#/v1/messages', 'https://api.anthropic.com.evil.example/v1/messages', 'https://user@api.anthropic.com/v1/messages', 'https://api.anthropic.com/v1/messages/../../oauth/token']) {
    expect(isModelUrl(fake)).toBe(false)
    expect(JSON.stringify(safeHttp({ url: fake, init: { body: JSON.stringify({ refresh_token: KEY }) } }))).not.toContain(KEY)
  }
  // A proxy the session is pointed at is a model host; its other paths are not model requests.
  expect(isModelUrl('http://localhost:8080/anthropic/v1/messages')).toBe(false)
  noteModelHost('http://localhost:8080/anthropic')
  expect(isModelUrl('http://localhost:8080/anthropic/v1/messages?beta=true')).toBe(true)
  expect(isModelUrl('http://localhost:8080/admin/keys')).toBe(false)
  expect(safeUrl(`https://bob:${KEY}@x.test/a`)).toBe('https://[redacted]@x.test/a')
  expect(safeUrl(`https://bob:p@ss@${KEY}@x.test/a?b=c@d`)).toBe('https://[redacted]@x.test/a?b=c@d')
  expect(safeUrl('https://x.test/a@b')).toBe('https://x.test/a@b')

  expect(safeUrl('https://x.test/a?key=abc&q=1')).toBe('https://x.test/a?key=[redacted]&q=1')
  expect(safeBody('client_id=1&client_secret=abc&code=xyz')).toBe('client_id=1&client_secret=[redacted]&code=xyz')
  expect(safeInput('process.run', { argv: ['node'], init: { env: { GITHUB_TOKEN: KEY, PATH: '/bin' } } })).toEqual({ argv: ['node'], init: { env: { GITHUB_TOKEN: '[redacted]', PATH: '/bin' } } })
  expect(safeInput('env.set', { name: 'OPENAI_API_KEY', value: KEY })).toEqual({ name: 'OPENAI_API_KEY', value: '[redacted]' })
  expect(safeInput('env.set', { name: 'EDITOR', value: 'vim' })).toEqual({ name: 'EDITOR', value: 'vim' })
  expect(safeInput('tool.call', { tool: 'Read' })).toEqual({ tool: 'Read' })
})

test('session log writes a journal line per turn, beside the log', { options: { ...ALL_ON, record: true, recordDir: '/logs2', recordName: 'cmom_[name].log' } }, async ($, on) => {
  answerTools(on)
  const sink = logSink(on)
  await $.turn.start({ text: '<system-reminder>noise</system-reminder>\nfix the login bug', turnId: 't1' } as never)
  await $.tool.call({ tool: 'Edit', file_path: '/p/login.ts', old_string: 'a', new_string: 'b' } as never)
  await $.tool.call({ tool: 'Bash', command: 'npm test' } as never)
  await $.turn.complete({ answer: 'Fixed the login bug.', durationMs: 1000, isAborted: false, turnId: 't1', reason: 'answer' } as never)

  const log = sink.lines('/logs2/cmom_abcdef12.log')
  expect(log.some(l => l.k === 'in' && l.ev === 'tool.call')).toBe(true)
  // The monitor's own child processes (the appends, git) are never in the log.
  expect(log.some(l => String(l.ev).startsWith('process.'))).toBe(false)
  const journal = sink.lines('/logs2/cmom_abcdef12.journal.jsonl')
  expect(journal).toHaveLength(1)
  expect(journal[0]!.prompt).toBe('fix the login bug')
  expect(journal[0]!.answer).toBe('Fixed the login bug.')
  expect(journal[0]!.files).toEqual(['/p/login.ts'])
  expect(journal[0]!.cmds).toEqual(['npm test'])
  expect(journal[0]!.log).toBe('cmom_abcdef12.log')
})

test('session log without Definitive Claude Monitor itself has no frames', { options: { ...ALL_ON, record: true, recordSelf: false, recordDir: '/logs3', recordName: 'quiet' } }, async ($, on) => {
  answerTools(on)
  const sink = logSink(on)
  await $.turn.start({ text: 'go', turnId: 't1' } as never)
  await $.tool.call({ tool: 'Read', file_path: '/p/a.ts' } as never)
  await $.turn.complete({ answer: 'done', durationMs: 1000, isAborted: false, turnId: 't1', reason: 'answer' } as never)
  const log = sink.lines('/logs3/session_quiet.log')
  expect(log.some(l => l.k === 'in' && l.ev === 'tool.call')).toBe(true)
  expect(log.some(l => l.k === 'frame')).toBe(false)
})

test('the log tells its own doing from the session and reads git and prompts', async () => {
  expect(isOwnEvent('command.register', { name: 'monitor' })).toBe(true)
  expect(isOwnEvent('command.register', { name: 'review' })).toBe(false)
  expect(isOwnEvent('ui.press', { plugin: 'definitive-monitor', element: 'tab:top' })).toBe(true)
  expect(isOwnEvent('ui.toast', { text: 'Definitive Claude Monitor: Main loop made the same Read call 3 times in a row.' })).toBe(true)
  expect(isOwnEvent('ui.toast', { text: 'Copied' })).toBe(false)
  expect(isOwnEvent('tool.call', { tool: 'Read' })).toBe(false)
  expect(parseGit('# branch.oid 0123456789abcdef0123\n# branch.head feature/x\n1 .M N... a.ts\n? new.ts\n')).toEqual({ branch: 'feature/x', commit: '0123456789ab', dirty: 2 })
  expect(plainPrompt('<system-reminder>a\nb</system-reminder>\n\nfix it')).toBe('fix it')
  expect(plainPrompt('<system-reminder>only</system-reminder>')).toBe('<system-reminder>only</system-reminder>')
  expect(journalFileName('/l/cmom_x.log')).toBe('/l/cmom_x.journal.jsonl')
  expect(await bodyDigest('abc')).toEqual({ bytes: 3, sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' })
  expect((await bodyDigest('é')).bytes).toBe(2)
  expect(JSON.parse(toJson({ a: 'x'.repeat(STRING_MAX + 5) }, Number.POSITIVE_INFINITY)).a).toHaveLength(STRING_MAX + 5)
})

test('animations carry on across redraws, follow the phase, and stop when motion is off', () => {
  // Half a second into a 2s loop: the animation begins as if it had been running that long.
  expect(loopAt(10_500, 2)).toBe('-0.5s')
  expect(onceAt(10_400, 10_000, 1)).toBe('-0.4s')
  expect(onceAt(11_500, 10_000, 1)).toBe(undefined)
  const lane = (patch: Partial<MonitorAgent> = {}, ops: MonitorOp[] = []) => ({ id: 'main', name: 'main', agent: agent(patch), ops })
  const still = bandSvg(HUD, [lane()], 60_000, 900, 64, 60_000, 'off')
  expect(still).not.toContain('<animate')
  const full = bandSvg(HUD, [lane()], 60_000, 900)
  expect(full).toContain('<animateTransform attributeName="transform" type="rotate"')
  expect(bandSvg({ ...HUD, phase: 'thinking' }, [lane()], 60_000, 900)).toContain('rotate(-34')
  expect(bandSvg(HUD, [lane()], 60_000, 900, 64, 60_000, 'subtle')).not.toContain('type="rotate"')
  // A call that ended 300ms ago flashes; a failed one shakes too. One that ended long ago does neither.
  const ended: MonitorOp = { id: 'e', agentId: 'main', tool: 'Bash', kind: 'bash', label: 'x', startedAt: 50_000, endedAt: 59_700, status: 'error' }
  const flashed = cardSvg(HUD, [lane({}, [ended])], 60_000, 420)
  expect(flashed).toContain('begin="-0.3s" fill="freeze"')
  expect(flashed).toContain('type="translate" values="0 0;-2.5 0')
  expect(cardSvg(HUD, [lane({}, [{ ...ended, endedAt: 52_000 }])], 60_000, 420)).not.toContain('values="0 0;-2.5 0')
  // A subagent that started 200ms ago slides in; the turn that just ended bursts once.
  const sub = { id: 'a1', name: 'impl', agent: agent({ startedAt: 59_800 }), ops: [] }
  expect(cardSvg(HUD, [lane(), sub], 60_000, 420)).toContain('values="0;1" dur="0.9s" begin="-0.2s"')
  expect(cardSvg({ ...HUD, phase: 'idle', doneAt: 59_500 }, [lane({ status: 'idle', phase: 'idle' })], 60_000, 420)).toContain('stroke="#34d399"')
  expect(pulseSvg('#d97757', 300)).toContain('<animate attributeName="x"')
  expect(pulseSvg('#d97757', 300, 'off')).not.toContain('<animate')
})

test('a drawing stays the same string until what it shows changes, and counts the time by itself', () => {
  const now = 1_763_100_000_000
  const op: MonitorOp = { id: 'o1', agentId: 'main', tool: 'Bash', kind: 'bash', label: 'npm test', startedAt: now - 4_000, status: 'running' }
  const st = { turn: { isRunning: true, startedAt: now - 12_300, spawned: 0, finished: 0, steps: 3 }, agents: { main: agent({ startedAt: now - 12_300, spans: [{ phase: 'tool', t0: now - 4_000 }] }) }, ops: [op], plan: { items: [] }, tasks: [] }
  const hud = buildLive(st, now).hud
  expect(hud.since).toBe(now - 12_300)
  expect(hud.detail).toBe(`12s · ${hud.tail}`)
  expect(buildLive({ ...st, turn: { ...st.turn, isRunning: false, endedAt: now } }, now).hud.since).toBe(undefined)

  // One second on, with nothing new: the very same string, so the surface has nothing to swap.
  for (const mode of ['compact', 'wide'] as const) {
    const a = activitySvg(buildLive(st, now), mode, 700, 64, 60_000, false, 'full', `t:${mode}`).source
    expect(activitySvg(buildLive(st, now + 1_000), mode, 700, 64, 60_000, false, 'full', `t:${mode}`).source).toBe(a)
    expect(activitySvg(buildLive(st, now + 30_000), mode, 700, 64, 60_000, false, 'full', `t:${mode}`).source).toBe(a)
    // The time counts inside it: 12s now, 13s from 0.2s on for one second, and so on.
    expect(a).toContain('>12s')
    expect(a).toContain('<set attributeName="visibility" to="hidden" begin="0.2s"/>')
    expect(a).toContain('<set attributeName="visibility" to="visible" begin="0.2s" dur="1s"/>')
    expect(a).toContain('<set attributeName="visibility" to="visible" begin="1.2s" dur="1s"/>')
    expect(a.length).toBeLessThan(131_072)
    // It can only move by itself for so long: after that it is drawn afresh.
    expect(activitySvg(buildLive(st, now + HOLD_MS), mode, 700, 64, 60_000, false, 'full', `t:${mode}`).source).not.toBe(a)
    // The call ends: new data, a new drawing.
    const ended = { ...st, ops: [{ ...op, endedAt: now + HOLD_MS + 500, status: 'ok' as const }] }
    const b = activitySvg(buildLive(st, now + HOLD_MS + 1_000), mode, 700, 64, 60_000, false, 'full', `t:${mode}`).source
    expect(activitySvg(buildLive(ended, now + HOLD_MS + 1_000), mode, 700, 64, 60_000, false, 'full', `t:${mode}`).source).not.toBe(b)
  }
  // Without a slot, or with motion off (nothing moves by itself), it is drawn each time.
  expect(activitySvg(buildLive(st, now), 'wide', 700).source).not.toBe(activitySvg(buildLive(st, now + 1_000), 'wide', 700).source)
  const still = activitySvg(buildLive(st, now), 'wide', 700, 64, 60_000, false, 'off', 't:off').source
  expect(still).not.toContain('<set')
  expect(activitySvg(buildLive(st, now + 1_000), 'wide', 700, 64, 60_000, false, 'off', 't:off').source).not.toBe(still)

  // steady itself: the same slot and signature give the kept string inside the hold, a new one after or on a change.
  let made = 0
  const make = () => `m${++made}`
  expect(steady('t:s', 'a', 1_000, 5_000, make)).toBe('m1')
  expect(steady('t:s', 'a', 5_999, 5_000, make)).toBe('m1')
  expect(steady('t:s', 'a', 6_000, 5_000, make)).toBe('m2')
  expect(steady('t:s', 'b', 6_001, 5_000, make)).toBe('m3')
  expect(activitySig(hud, [], now, 60_000)).toBe(activitySig({ ...hud, detail: 'x', elapsed: 'y' }, [], now + 59_000, 60_000))
})

test('gauges sweep from where they stood, and shares draw as one bar', () => {
  const tiles = (gauge: number) => [{ label: 'sweep test', value: `${gauge}%`, values: [] as number[], color: '#a78bfa', gauge }]
  const a = tilesSvg(tiles(40), 500, { now: 1_000, motion: 'full' })
  expect(a).toContain('<animate attributeName="width"')
  // Long after, the same value stands still; a new one sweeps again, from the old one.
  expect(tilesSvg(tiles(40), 500, { now: 9_000, motion: 'full' })).not.toContain('<animate attributeName="width"')
  expect(tween('g:sweep test', 0.9, 10_000).from).toBe(0.4)
  // Nearly full pulses where full is bad (context, a rate limit, errors)...
  expect(tilesSvg([{ ...tiles(90)[0]!, alarm: true }], 500, { now: 10_100, motion: 'full' })).toContain('attributeName="fill-opacity"')
  // ...and never where full is good: a 99% cache hit is no warning.
  expect(tilesSvg([{ label: 'cache hit', value: '99%', values: [], color: '#34d399', gauge: 99 }], 500, { now: 20_000, motion: 'full' })).not.toContain('attributeName="fill-opacity"')
  expect(tilesSvg(tiles(40), 500)).not.toContain('<animate')
  const bar = sharesSvg([{ label: 'coding', value: 3, color: '#fbbf24' }, { label: 'testing', value: 1, color: '#34d399' }], 400)
  expect(bar).toContain('#fbbf24')
  expect(bar).toContain('#34d399')
  expect(svgSize(bar)).toEqual({ width: 400, height: 12 })
})

test('logFileName fills a [name] pattern with the session name', () => {
  expect(logFileName('', 'my session')).toBe('session_my-session.log')
  expect(logFileName('cmom_[name].log', 'thisSession')).toBe('cmom_thisSession.log')
  expect(logFileName('cmom_[name]', 'fix bug #2')).toBe('cmom_fix-bug-2.log')
  expect(logFileName('cmom', 'x')).toBe('session_cmom.log')
})
