import { expect, test } from 'claude-code/testing'

import { cpuPercent, parseWinSample } from './features/cctop'

test('Top CPU on Windows stays at or above zero when a child process exits', () => {
  // Claude used 1 s of CPU in 2 s; the shell that had used 30 s exited in between.
  expect(cpuPercent(new Map([[100, 50], [200, 30]]), new Map([[100, 51]]), 2_000)).toBe(50)
})

test('Top CPU counts all of a child that started between two samples', () => {
  expect(cpuPercent(new Map([[100, 50]]), new Map([[100, 50.5], [300, 0.5]]), 1_000)).toBe(100)
})

test('Top CPU has no figure before its second sample', () => {
  expect(cpuPercent(undefined, new Map([[100, 50]]), 1_000)).toBeUndefined()
})

test('a Windows sample leaves out the sampler process itself', () => {
  // pid 4 is a process whose CPU time Windows does not give out: its memory still counts.
  const s = parseWinSample('self 900\np 100 50.5 104857600\np 900 0.4 73400320\np 4  2097152\nload 12\n')
  expect([...s.cpu.entries()]).toEqual([[100, 50.5]])
  expect(s.memMb).toBe(102)
  expect(s.hostPct).toBe(12)
})
