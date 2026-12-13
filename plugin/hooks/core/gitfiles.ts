// Files changed on disk by something other than a file tool (a shell command, a formatter, an editor), read off git.
import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { MonitorBaseline, MonitorFile } from '../../types'
import { BASELINE_MAX_FILE, hasBaseline, keepBaseline } from './baseline'
import { OWN_ENV } from './state'

const files = atom({ plugin: 'definitive-monitor', key: 'files' } as const, {} as Record<string, MonitorFile>)

// One entry of `git status --porcelain=v1 -z`: its XY code, its path from the repository's top, a rename's old path.
export type GitChange = { code: string; path: string; from?: string }

// "XY path\0", and for a rename or copy "XY path\0old path\0".
export function parseStatus(out: string): GitChange[] {
  const parts = out.split('\0')
  const list: GitChange[] = []
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i]!
    if (entry.length < 4) continue
    const code = entry.slice(0, 2)
    const path = entry.slice(3)
    if (code[0] === 'R' || code[0] === 'C') list.push({ code, path, from: parts[++i] })
    else list.push({ code, path })
  }
  return list
}

// The repository's top folder, forward slashes; undefined outside a repository.
let root: string | undefined
// What was changed already when the session began (or the monitor loaded): not this session's work.
// A shell edit to one of these is not seen; a file tool's edit of one still is.
let before = new Set<string>()
let isDirty = false
let isScanning = false

function git($: EngineInterface, args: string[]) {
  return $.process.run(['git', '-C', root ?? '.', ...args], { timeoutMs: 10_000, env: OWN_ENV })
}

async function status($: EngineInterface): Promise<GitChange[] | undefined> {
  const ran = await git($, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])
  return ran.exitCode === 0 ? parseStatus(ran.stdout) : undefined
}

// At the session's start: the repository the session folder is in, and what was changed in it already.
export async function gitFilesStart($: EngineInterface) {
  root = undefined
  before = new Set()
  const cwd = await $.session.cwd()
  const top = await $.process.run(['git', '-C', cwd, 'rev-parse', '--show-toplevel'], { timeoutMs: 10_000, env: OWN_ENV })
  const dir = top.exitCode === 0 ? top.stdout.trim().replace(/\\/g, '/').replace(/\/+$/, '') : ''
  if (dir === '') return
  root = dir
  before = new Set((await status($))?.map(c => c.path))
}

// A shell command ran: the next tick asks git what changed.
export function markGitDirty() {
  isDirty = true
}

// The text a changed file had at HEAD, which for a file clean when the session began is its text then.
async function headBaseline($: EngineInterface, c: GitChange): Promise<MonitorBaseline> {
  if (c.code === '??' || c.code[0] === 'A') return { isNew: true, isTooLarge: false }
  const shown = await git($, ['show', `HEAD:${c.from ?? c.path}`])
  if (shown.exitCode !== 0) return { isNew: true, isTooLarge: false }
  if (shown.isStdoutTruncated || shown.stdout.length > BASELINE_MAX_FILE) return { isNew: false, isTooLarge: true }
  return { text: shown.stdout, isNew: false, isTooLarge: false }
}

// Files the tab already lists, found again whatever the case of their drive and folders on Windows.
function finder(keys: readonly string[], isWindows: boolean) {
  const fold = (p: string) => (isWindows ? p.toLowerCase() : p)
  const byFold = new Map(keys.map(k => [fold(k), k]))
  return (path: string) => byFold.get(fold(path))
}

// On the clock, after a shell command: files git reports changed since the session began that no file tool filed.
export async function gitFilesTick($: EngineInterface, now: number) {
  if (!isDirty || isScanning || root === undefined) return
  isDirty = false
  isScanning = true
  try {
    const changes = await status($)
    if (changes === undefined) return
    const top = root
    const listed = await read($, files)
    const find = finder(Object.keys(listed), /^[A-Za-z]:\//.test(top))
    for (const c of changes) {
      if (before.has(c.path)) continue
      const path = `${top}/${c.path}`
      const key = find(path) ?? path
      const had = listed[key]
      // Filed as changed already, by a file tool or an earlier scan: its baseline stands.
      if (had?.op === 'write') continue
      if (!(await hasBaseline($, key))) await keepBaseline($, key, await headBaseline($, c))
      const row: MonitorFile = { path: key, op: 'write', state: 'done', agentId: had?.agentId, count: (had?.count ?? 0) + 1, lastAt: now }
      await update($, files, all => ({ ...all, [key]: row }))
    }
  } finally {
    isScanning = false
  }
}
