// A changed file's text from before its first change this session, for the Files tab's diff.
import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { MonitorBaseline } from '../../types'

const baselines = atom({ plugin: 'definitive-monitor-lite', key: 'baselines' } as const, {} as Record<string, MonitorBaseline>)

export const BASELINE_MAX_FILE = 512 * 1024
const BASELINE_MAX_TOTAL = 20 * 1024 * 1024

export async function hasBaseline($: EngineInterface, path: string): Promise<boolean> {
  return (await read($, baselines))[path] !== undefined
}

// Keeps the first baseline a path gets; past the total, the oldest texts go first.
export async function keepBaseline($: EngineInterface, path: string, row: MonitorBaseline) {
  await update($, baselines, all => {
    if (all[path] !== undefined) return all
    const kept = { ...all, [path]: row }
    let total = Object.values(kept).reduce((n, b) => n + (b.text?.length ?? 0), 0)
    // Oldest first: drop texts until the total fits.
    for (const key of Object.keys(kept)) {
      if (total <= BASELINE_MAX_TOTAL || key === path) break
      total -= kept[key]?.text?.length ?? 0
      delete kept[key]
    }
    return kept
  })
}
