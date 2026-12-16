import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const ALL_ON = { progress: true, agents: true, filetree: true, diff: true, cctop: true, watchdog: true, notify: true }

const pane = () =>
  ({
    component: 'Pane',
    requestId: 'monitor',
    props: { title: 'Monitor', isFocused: true, bodyColumns: 90, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
  }) as const

const band = (bodyColumns: number) => ({ component: 'AbovePrompt', props: { hasSurvey: false, isWorking: true, maxRows: 4, bodyColumns, view: {} } }) as const

type Listed = { id: string; description: string; type: string; status: string }

// Stands beneath the plugin; `list` is what the engine's agent list answers.
function stand(on: On, list: () => Listed[] = () => []) {
  const clock = mock.clock(on, { now: 60_000 })
  on('tool.call', () => ({ result: {} }) as never)
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('turn.complete', ($, e) => ({ text: e.answer }))
  on('agent.list', () => ({ value: list() }) as never)
  on('session.cwd', () => ({ value: '/p' }) as never)
  on('ui.toast', () => ({ value: undefined }) as never)
  return clock
}

const REVEAL = '<animate attributeName="width" from="0"'

test('the Usage share bar reveals once, and a later redraw does not play it again', { options: ALL_ON }, async ($, on) => {
  const clock = stand(on)
  await $.turn.start({ text: 'look', turnId: 't1' } as never)
  await $.tool.call({ tool: 'Read', file_path: '/p/a.ts' } as never)
  await $.turn.complete({ answer: 'done', durationMs: 1_000, isAborted: false, turnId: 't1', reason: 'answer' } as never)
  const source = async () => {
    const ui = await $.ui.mount({ plugin: 'definitive-monitor-lite', surface: 'desktop', ...pane() } as never)
    await ui.press({ key: 'tab:usage' })
    // The share bar is the drawing whose alt names the activities.
    const bar = (await ui.findAll({ type: 'Svg' })).find(x => String(x.props.alt).includes('exploration'))
    await ui.unmount()
    return String(bar?.props.source)
  }
  expect(await source()).toContain(REVEAL)
  // Once the reveal is over, the drawing kept for later redraws no longer carries it: a reload shows the bar as it is.
  await clock.advance(2_000)
  await source()
  expect(await source()).not.toContain(REVEAL)
})

test('Clear finished keeps finished agents off the Agents tab until they run again', { options: ALL_ON }, async ($, on) => {
  let status = 'completed'
  stand(on, () => [{ id: 'a1', description: 'map the repo', type: 'Explore', status }])
  const ui = await $.ui.mount({ plugin: 'definitive-monitor-lite', surface: 'desktop', ...pane() } as never)
  await ui.press({ key: 'tab:agents' })
  expect(await ui.find({ key: 'a:a1' })).toBeDefined()
  await ui.press({ key: 'clear' })
  expect(await ui.find({ key: 'a:a1' })).toBeUndefined()
  await ui.unmount()

  // Drawn again, elsewhere: still gone.
  const again = await $.ui.mount({ plugin: 'definitive-monitor-lite', surface: 'terminal', ...pane() } as never)
  expect(await again.find({ key: 'a:a1' })).toBeUndefined()
  await again.unmount()

  // Resumed: back.
  status = 'running'
  const resumed = await $.ui.mount({ plugin: 'definitive-monitor-lite', surface: 'terminal', ...pane() } as never)
  expect(await resumed.find({ key: 'a:a1' })).toBeDefined()
  await resumed.unmount()
})

test('the Cmds tab still lists a command after hundreds of other calls', { options: ALL_ON }, async ($, on) => {
  stand(on)
  await $.tool.call({ tool: 'PowerShell', command: 'Get-ChildItem first' } as never)
  for (let i = 0; i < 305; i++) await $.tool.call({ tool: 'Read', file_path: `/p/f${i}.ts` } as never)
  const ui = await $.ui.mount({ plugin: 'definitive-monitor-lite', surface: 'desktop', ...pane() } as never)
  await ui.press({ key: 'tab:cmds' })
  expect(await ui.find({ type: 'Text', text: /Get-ChildItem first/ })).toBeDefined()
  await ui.unmount()
})

test('a narrow desktop band stays the wide row, led by only a hide icon', { options: ALL_ON }, async ($, on) => {
  stand(on)
  await $.turn.start({ text: 'go', turnId: 't1' } as never)
  const ui = await $.ui.mount({ plugin: 'definitive-monitor-lite', surface: 'desktop', ...band(70) } as never)
  // The wide row is 64 px tall; the compact card is the pane's alone.
  expect((await ui.find({ type: 'Svg' }))?.props.height).toBe(64)
  expect(await ui.find({ key: 'layout' })).toBeUndefined()
  // Ahead of the status line, so a long one can't push it out of a narrow band.
  const keys = (await ui.findAll({ type: 'Button' })).map(b => b.key)
  expect(keys.indexOf('hide')).toBeGreaterThanOrEqual(0)
  expect(keys.indexOf('hide')).toBeLessThan(keys.indexOf('bar'))
  expect(String((await ui.find({ key: 'hide' }))?.props.label).length).toBeLessThanOrEqual(2)
  await ui.press({ key: 'hide' })
  expect(await ui.find({ key: 'bar' })).toBeUndefined()
  await ui.unmount()
})

test('the pane still switches between the compact card and the wide row', { options: ALL_ON }, async ($, on) => {
  stand(on)
  await $.turn.start({ text: 'go', turnId: 't1' } as never)
  const ui = await $.ui.mount({ plugin: 'definitive-monitor-lite', surface: 'desktop', ...pane() } as never)
  const height = async () => Number((await ui.find({ type: 'Svg' }))?.props.height)
  await ui.press({ key: 'lay:compact' })
  const compact = await height()
  await ui.press({ key: 'lay:wide' })
  expect(await height()).toBeLessThan(compact)
  await ui.unmount()
})
