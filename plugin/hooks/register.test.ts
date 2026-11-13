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

test('/deck status lists every switch with its state', { options: { ...ALL_ON, cctop: false } }, async $ => {
  const ran = await $.command.run({ command: 'deck', args: 'status' } as never)
  expect(ran.text).toContain('on   filetree')
  expect(ran.text).toContain('off  cctop')
  expect(ran.text).toContain('density: compact')
})

test('/deck says diff is ignored without filetree', { options: { ...ALL_ON, filetree: false } }, async $ => {
  const ran = await $.command.run({ command: 'deck', args: 'status' } as never)
  expect(ran.text).toMatch(/off\s+filetree/)
})

test('/deck rejects an unknown feature', { options: ALL_ON }, async $ => {
  const ran = await $.command.run({ command: 'deck', args: 'nope on' } as never)
  expect(ran.text).toContain('Unknown feature "nope"')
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
