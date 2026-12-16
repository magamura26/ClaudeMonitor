import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const OPTIONS = { progress: true, agents: true, watchdog: true, stallMinutes: 5 }
const MIN = 60_000
// Tests that move the clock by minutes run hundreds of one-second ticks.
const CLOCKED = { options: OPTIONS, timeoutMs: 30_000 }

// Stands beneath the plugin: answers its events and keeps its toasts; `answer` gives each tool call's result.
// Each test starts its clock later than the last, so no watchdog time kept from an earlier test is ahead of it.
function stand(on: On, now: number, answer: (tool: string) => unknown = () => ({ result: {} })) {
  const toasts: string[] = []
  const clock = mock.clock(on, { now })
  on('tool.call', async ($, e) => (await answer(String(e.tool))) as never)
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('agent.list', () => ({ value: [] }) as never)
  on('session.cwd', () => ({ value: '/p' }) as never)
  on('session.start', ($, e) => e)
  on('command.register', ($, e) => ({ value: { command: e.name } }) as never)
  on('ui.toast', ($, e) => {
    toasts.push(e.text)
    return { value: undefined } as never
  })
  return { toasts, clock }
}

const start = { cwd: '/p', surface: null, isInteractive: false } as never

test('watchdog flags a PowerShell command that fails twice in a row', { options: OPTIONS }, async ($, on) => {
  const { toasts } = stand(on, 1_000_000_000, () => ({ result: {}, isError: true }))
  for (let i = 0; i < 2; i++) await $.tool.call({ tool: 'PowerShell', command: 'Get-Item nope' } as never)
  expect(toasts.join('\n')).toContain('ran the same failing command twice: Get-Item nope')
})

test('a loop waiting on its subagent is not stalled; a silent model is', CLOCKED, async ($, on) => {
  let release = () => {}
  const gate = new Promise<void>(r => (release = r))
  const { toasts, clock } = stand(on, 2_000_000_000, async tool => {
    if (tool === 'Agent') await gate
    return { result: {} }
  })
  await $.session.start(start)
  await $.turn.start({ text: 'go', turnId: 't1' } as never)
  const call = $.tool.call({ tool: 'Agent', description: 'map the repo', prompt: 'map it', subagent_type: 'Explore' } as never)
  await clock.advance(6 * MIN)
  expect(toasts.join('\n')).not.toContain('no activity')

  release()
  await call
  // Back from the call, nothing more comes: the model has gone silent past the 15 minutes a long reply may take.
  await clock.advance(16 * MIN)
  expect(toasts.join('\n')).toContain('Main loop has shown no activity')
})

test('a reply that keeps streaming for minutes is not stalled', CLOCKED, async ($, on) => {
  const gates: (() => void)[] = []
  const { toasts, clock } = stand(on, 3_000_000_000)
  on('turn.step', async function* ($, e, next) {
    void [$, e, next]
    for (let i = 0; i < 7; i++) {
      yield { kind: 'thinking', index: 0, text: `thought ${i}` } as never
      await new Promise<void>(r => gates.push(r))
    }
    return { turnId: 't1', index: 0, answer: '', toolUses: [], stopReason: 'end_turn' } as never
  })
  await $.session.start(start)
  await $.turn.start({ text: 'go', turnId: 't1' } as never)
  const step = (async () => {
    for await (const chunk of $.turn.step({ turnId: 't1', index: 0, model: 'claude-opus-5-5', messageCount: 1 } as never)) void chunk
  })()
  // A new thought every minute, for seven minutes.
  for (let i = 0; i < 7; i++) {
    await clock.advance(MIN)
    gates.shift()?.()
  }
  await step
  expect(toasts.join('\n')).not.toContain('no activity')
})

test('a tool call that outruns any shell timeout is reported as a long wait', CLOCKED, async ($, on) => {
  let release = () => {}
  const gate = new Promise<void>(r => (release = r))
  const { toasts, clock } = stand(on, 4_000_000_000, async tool => {
    if (tool === 'mcp__db__query') await gate
    return { result: {} }
  })
  await $.session.start(start)
  await $.turn.start({ text: 'go', turnId: 't1' } as never)
  const call = $.tool.call({ tool: 'mcp__db__query', sql: 'select 1' } as never)
  // Under the ten minutes a shell call may run: a wait, not a stall.
  await clock.advance(9 * MIN)
  expect(toasts.join('\n')).toBe('')
  await clock.advance(2 * MIN)
  expect(toasts.join('\n')).toContain('Main loop has waited on mcp__db__query')
  release()
  await call
})
