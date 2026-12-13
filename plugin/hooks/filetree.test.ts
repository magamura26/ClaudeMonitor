import { expect, mock, test } from 'claude-code/testing'

import { buildTree, relPath } from './core/tree'
import type { MonitorFile } from '../types'

const file = (path: string, op: MonitorFile['op'] = 'read'): MonitorFile => ({ path, op, state: 'done', count: 1, lastAt: 0 })

test('relPath strips the session folder, case-blind on Windows', () => {
  expect(relPath('D:/proj/src/a.ts', 'D:\\Proj')).toBe('src/a.ts')
  expect(relPath('C:/Users/x/b.ts', 'D:/proj')).toBe('external/C/Users/x/b.ts')
  expect(relPath('/home/u/p/c.ts', '/home/u/p')).toBe('c.ts')
})

test('buildTree collapses single-child folders and puts folders first', () => {
  const rows = buildTree([file('/p/src/ui/deep/a.ts'), file('/p/src/ui/deep/b.ts', 'write'), file('/p/z.md')], '/p')
  expect(rows.map(r => `${'  '.repeat(r.depth)}${r.name}`)).toEqual(['src/ui/deep/', '  a.ts', '  b.ts', 'z.md'])
  expect(rows[2]?.file?.op).toBe('write')
})

const PANE = {
  component: 'Pane',
  requestId: 'monitor',
  props: { title: 'Monitor', isFocused: true, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} },
} as const

test('Files pane lists touched files and filters to modified', async ($, on) => {
  mock.clock(on, { now: 1_000 })
  on('tool.call', () => ({ result: {} }) as never)
  await $.tool.call({ tool: 'Read', file_path: '/elsewhere/read.ts' } as never)
  await $.tool.call({ tool: 'Write', file_path: '/elsewhere/wrote.ts', content: 'x' } as never)

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ plugin: 'definitive-monitor', surface, ...PANE } as never)
    await ui.press({ key: 'tab:files' })
    expect(await ui.find({ type: 'Text', text: /2 files, 1 modified/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'read.ts' })).toBeDefined()
    await ui.press({ key: 'modified' })
    expect(await ui.find({ type: 'Text', text: 'read.ts' })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: 'wrote.ts' })).toBeDefined()
    await ui.press({ key: 'all' })
    await ui.unmount()
  }
})

const ran = (stdout: string) => ({ value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }) as never

// Only the Files tab on: the scan must not lean on another feature's clock.
const FILES_ONLY = { progress: false, agents: false, cctop: false, watchdog: false, notify: false, filetree: true, diff: true }

test('a file a shell command changed shows in the Files tab with its diff', { options: FILES_ONLY }, async ($, on) => {
  const clock = mock.clock(on, { now: 1_000 })
  // old.ts was changed before the session began: not this session's.
  let status = ' M old.ts\0'
  on('tool.call', () => ({ result: {} }) as never)
  on('session.cwd', () => ({ value: '/p' }) as never)
  on('session.start', ($, e) => e)
  on('command.register', ($, e) => ({ value: { command: e.name } }) as never)
  on('process.run', ($, e) => {
    const argv = (e as unknown as { argv: string[] }).argv.join(' ')
    if (argv.includes('rev-parse --show-toplevel')) return ran('/p\n')
    if (argv.includes(' status ')) return ran(status)
    if (argv.includes('show HEAD:src/b.ts')) return ran('one\ntwo\n')
    return ran('')
  })
  on('fs.exists', () => ({ value: true }) as never)
  on('fs.stat', () => ({ value: { kind: 'file', size: 8, mtimeMs: 0, isLink: false } }) as never)
  on('fs.read', () => ({ value: 'one\nTWO\n' }) as never)

  await $.session.start({ cwd: '/p', surface: null, isInteractive: false } as never)
  status = ' M old.ts\0 M src/b.ts\0?? notes.txt\0'
  await $.tool.call({ tool: 'PowerShell', command: "(Get-Content src/b.ts) -replace 'two','TWO' | Set-Content src/b.ts" } as never)
  await clock.advance(2_000)

  const ui = await $.ui.mount({ plugin: 'definitive-monitor', surface: 'desktop', ...PANE } as never)
  await ui.press({ key: 'tab:files' })
  expect(await ui.find({ type: 'Text', text: 'b.ts' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'notes.txt' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'old.ts' })).toBeUndefined()
  await ui.press({ key: 'a:/p/src/b.ts' })
  const code = JSON.stringify(await ui.find({ type: 'Code' }))
  expect(code).toContain('-two')
  expect(code).toContain('+TWO')
  await ui.unmount()
})
