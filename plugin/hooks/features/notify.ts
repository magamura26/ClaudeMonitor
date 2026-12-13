import type { EngineInterface, TurnCompleteInput } from 'claude-code'

import type { MonitorTask } from '../../types'
import type { Switches } from '../core/switches'

async function send($: EngineInterface, text: string) {
  // { isSent: false } (notifications off, no channel) is not retried.
  await $.ui.notify(text.slice(0, 200), { title: 'Claude' })
}

// Native notification when a turn that ran long enough finishes.
export async function notifyTurn($: EngineInterface, s: Switches, e: TurnCompleteInput, description?: string) {
  if (e.isAborted || e.reason === 'aborted' || e.durationMs < s.notifyAfterSeconds * 1000) return
  if (e.agentId !== undefined) {
    await send($, `Agent done: ${description || e.agentId}`)
    return
  }
  const line = e.answer.split('\n').find(l => l.trim() !== '')?.trim() ?? 'finished'
  await send($, `Done: ${line}`)
}

const isFinished = (status: string) => /^(completed|failed|killed|done|stopped)$/i.test(status)

// Background tasks that left the list, or reached a final status, since the last check.
export async function notifyTasks($: EngineInterface, before: readonly MonitorTask[], now: readonly MonitorTask[]) {
  for (const task of before) {
    if (isFinished(task.status)) continue
    const after = now.find(t => t.id === task.id)
    if (after !== undefined && !isFinished(after.status)) continue
    await send($, `Background ${task.type} ${after?.status ?? 'finished'}: ${task.description}`)
  }
}
