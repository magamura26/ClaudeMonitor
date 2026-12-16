import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const ALL_ON = { progress: true, agents: true, filetree: true, diff: true, cctop: true, watchdog: true, notify: true }
const ALL_OFF = Object.fromEntries(Object.keys(ALL_ON).map(k => [k, false]))

// Answers every tool call beneath the plugin, and records what the plugin writes to $.state.
function bottom(on: On) {
  const writes: Record<string, unknown> = {}
  mock.clock(on, { now: 1_000 })
  on('tool.call', () => ({ result: { type: 'text', file: { filePath: 'a.ts', content: '', numLines: 0, startLine: 1, totalLines: 0 } } }) as never)
  on('state.set', ($, e, next) => {
    writes[e.key] = e.value
    return next(e)
  })
  return writes
}

test('/monitor status lists every switch with its state', { options: { ...ALL_ON, cctop: false } }, async $ => {
  const ran = await $.command.run({ command: 'monitor', args: 'status' } as never)
  expect(ran.text).toContain('on   filetree')
  expect(ran.text).toContain('off  cctop')
  expect(ran.text).toContain('density: compact')
})

test('/monitor says diff is ignored without filetree', { options: { ...ALL_ON, filetree: false } }, async $ => {
  const ran = await $.command.run({ command: 'monitor', args: 'status' } as never)
  expect(ran.text).toMatch(/off\s+filetree/)
})

test('/monitor points to the plugin settings to switch a feature, and sets nothing', { options: ALL_ON }, async ($, on) => {
  let sets = 0
  on('config.set', ($, e, next) => (sets++, next(e)))
  const ran = await $.command.run({ command: 'monitor', args: 'cctop off' } as never)
  expect(ran.text).toContain('plugin settings')
  expect(sets).toBe(0)
})

test('collector files a Read under its path, done after the call', { options: ALL_ON }, async ($, on) => {
  const writes = bottom(on)
  await $.tool.call({ tool: 'Read', file_path: 'C:\\x\\a.ts' })
  const files = writes.files as Record<string, { op: string; state: string; count: number }>
  expect(files['C:/x/a.ts']).toMatchObject({ op: 'read', state: 'done', count: 1 })
})

test('collector writes nothing when every feature that needs it is off', { options: ALL_OFF }, async ($, on) => {
  const writes = bottom(on)
  await $.tool.call({ tool: 'Read', file_path: 'C:/x/a.ts' })
  expect(Object.keys(writes)).toEqual([])
})

test('a refused command does not stop session.start or the clock', { options: ALL_ON }, async ($, on) => {
  const clock = mock.clock(on, { now: 1_000 })
  const registered: string[] = []
  let reads = 0
  on('command.register', ($, e) => {
    if (e.name === 'crew') throw new Error('"/crew" refused: it is a built-in')
    registered.push(e.name)
    return { value: { command: e.name } } as never
  })
  on('session.start', ($, e) => e)
  let toast = ''
  on('ui.toast', ($, e) => {
    toast = String((e as { text?: unknown }).text)
    return { value: undefined } as never
  })
  on('state.get', ($, e, next) => {
    reads++
    return next(e)
  })
  await $.session.start({ cwd: '/p', surface: null, isInteractive: false } as never)
  // The clock ticks: each tick reads the monitor state.
  const before = reads
  await clock.advance(3_000)
  expect(reads).toBeGreaterThan(before)
  expect(registered).toContain('monitor')
  expect(registered).toContain('monitorusage')
  expect(registered).not.toContain('usage')
  expect(toast).toContain('/crew')
})
