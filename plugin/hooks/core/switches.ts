import type { PluginOptions } from 'claude-code'

// `agents` is the Monitor pane (live activity, agents, processes, commands).
export const FEATURES = ['progress', 'agents', 'filetree', 'diff', 'cctop', 'watchdog', 'notify', 'record', 'railmap'] as const
export type Feature = (typeof FEATURES)[number]

export type Switches = Record<Feature, boolean> & {
  density: 'compact' | 'normal'
  paneLayout: 'auto' | 'wide' | 'compact'
  tabStyle: 'pill' | 'underline' | 'boxed'
  stallMinutes: number
  repeatCount: number
  watchdogNotify: boolean
  notifyAfterSeconds: number
  cctopSampleMs: number
  recordDir: string
  recordName: string
  // Whether the session log also keeps what Definitive Claude Monitor itself shows and does.
  recordSelf: boolean
  motion: 'off' | 'subtle' | 'full'
  // The plan the Railmap tab shows when the session has not pointed at one.
  railPlan: string
  // Whether a plan without a run-graph block gets one made from its group headers.
  railGenerate: boolean
}

const num = (v: unknown, fallback: number, min = 0) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(min, v) : fallback)

export function readSwitches(options: PluginOptions): Switches {
  const on = (f: Feature) => options[f] === true
  const switches = Object.fromEntries(FEATURES.map(f => [f, on(f)])) as Record<Feature, boolean>
  // Diff is drawn inside the file tree; without it the switch has nowhere to show.
  switches.diff = switches.diff && switches.filetree
  return {
    ...switches,
    density: options.density === 'normal' ? 'normal' : 'compact',
    paneLayout: options.paneLayout === 'wide' || options.paneLayout === 'compact' ? options.paneLayout : 'auto',
    tabStyle: options.tabStyle === 'underline' || options.tabStyle === 'boxed' ? options.tabStyle : 'pill',
    stallMinutes: num(options.stallMinutes, 5, 1),
    repeatCount: num(options.repeatCount, 3, 2),
    watchdogNotify: options.watchdogNotify === true,
    notifyAfterSeconds: num(options.notifyAfterSeconds, 60),
    cctopSampleMs: num(options.cctopSampleMs, 2000, 1000),
    recordDir: typeof options.recordDir === 'string' ? options.recordDir.trim() : '',
    recordName: typeof options.recordName === 'string' ? options.recordName.trim() : '',
    recordSelf: options.recordSelf !== false,
    motion: options.motion === 'off' || options.motion === 'subtle' ? options.motion : 'full',
    railPlan: typeof options.railPlan === 'string' ? options.railPlan.trim() : '',
    railGenerate: options.railGenerate !== false,
  }
}

export function isFeature(name: string): name is Feature {
  return (FEATURES as readonly string[]).includes(name)
}

// The Monitor pane is opened by the band and the panes' commands whenever any of these is on.
export const hasMonitor = (s: Switches) => s.agents || s.filetree || s.cctop || s.railmap

// What the shared collector has to watch for the enabled features.
export function needs(s: Switches) {
  const live = s.agents || s.progress || s.cctop || s.watchdog || s.record
  return {
    files: s.filetree,
    baselines: s.diff,
    agents: live,
    ops: s.agents || s.progress || s.record,
    turns: live || s.notify,
    usage: s.progress || s.agents || s.cctop || s.record,
    plan: s.progress || s.agents || s.record,
    tasks: s.agents || s.notify || s.progress || s.record,
  }
}
