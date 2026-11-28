import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const ALL_ON = { progress: true, agents: true, filetree: true, diff: true, cctop: true, watchdog: true, notify: true }

const pane = () =>
  ({
    component: 'Pane',
    requestId: 'deck',
    props: { title: 'Deck', isFocused: true, bodyColumns: 90, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
  }) as const

const band = (bodyColumns: number) => ({ component: 'AbovePrompt', props: { hasSurvey: false, isWorking: true, maxRows: 4, bodyColumns, view: {} } }) as const

type Listed = { id: string; description: string; type: string; status: string }

// Stands beneath the plugin; `list` is what the engine's agent list answers.
function stand(on: On, list: () => Listed[] = () => []) {
  mock.clock(on, { now: 60_000 })
  on('tool.call', () => ({ result: {} }) as never)
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('agent.list', () => ({ value: list() }) as never)
  on('session.cwd', () => ({ value: '/p' }) as never)
  on('ui.toast', () => ({ value: undefined }) as never)
}

test('Clear finished keeps finished agents off the Agents tab until they run again', { options: ALL_ON }, async ($, on) => {
  let status = 'completed'
  stand(on, () => [{ id: 'a1', description: 'map the repo', type: 'Explore', status }])
  const ui = await $.ui.mount({ plugin: 'agentdeck', surface: 'desktop', ...pane() } as never)
  await ui.press({ key: 'tab:agents' })
  expect(await ui.find({ key: 'a:a1' })).toBeDefined()
  await ui.press({ key: 'clear' })
  expect(await ui.find({ key: 'a:a1' })).toBeUndefined()
  await ui.unmount()

  // Drawn again, elsewhere: still gone.
  const again = await $.ui.mount({ plugin: 'agentdeck', surface: 'terminal', ...pane() } as never)
  expect(await again.find({ key: 'a:a1' })).toBeUndefined()
  await again.unmount()

  // Resumed: back.
  status = 'running'
  const resumed = await $.ui.mount({ plugin: 'agentdeck', surface: 'terminal', ...pane() } as never)
  expect(await resumed.find({ key: 'a:a1' })).toBeDefined()
  await resumed.unmount()
})

test('the Cmds tab still lists a command after hundreds of other calls', { options: ALL_ON }, async ($, on) => {
  stand(on)
  await $.tool.call({ tool: 'PowerShell', command: 'Get-ChildItem first' } as never)
  for (let i = 0; i < 305; i++) await $.tool.call({ tool: 'Read', file_path: `/p/f${i}.ts` } as never)
  const ui = await $.ui.mount({ plugin: 'agentdeck', surface: 'desktop', ...pane() } as never)
  await ui.press({ key: 'tab:cmds' })
  expect(await ui.find({ type: 'Text', text: /Get-ChildItem first/ })).toBeDefined()
  await ui.unmount()
})

test('the desktop band leads with its layout icon and closes from its own edge', { options: ALL_ON }, async ($, on) => {
  stand(on)
  await $.turn.start({ text: 'go', turnId: 't1' } as never)
  const ui = await $.ui.mount({ plugin: 'agentdeck', surface: 'desktop', ...band(70) } as never)
  const keys = (await ui.findAll({ type: 'Button' })).map(b => b.key)
  expect(keys).toContain('layout')
  // First in its row, so a long status line can't push it out of a narrow band.
  expect(keys.indexOf('layout')).toBeLessThan(keys.indexOf('bar'))
  expect(String((await ui.find({ key: 'layout' }))?.props.label).length).toBeLessThanOrEqual(2)
  // The desktop draws a dismiss Button as its own close control, at the band's trailing edge.
  expect((await ui.find({ key: 'hide' }))?.props.role).toBe('dismiss')
  await ui.press({ key: 'hide' })
  expect(await ui.find({ key: 'bar' })).toBeUndefined()
  await ui.unmount()
})
