// The main loop's events carry no agentId; it is filed under this key.
export const MAIN = 'main'

// The validator reads each `$.state` reference where it is used, so every module that
// reads or writes an atom declares it itself, from these initial values:
//   atom({ plugin: 'definitive-monitor-lite', key: 'agents' } as const, {} as Record<string, MonitorAgent>)
//   atom({ plugin: 'definitive-monitor-lite', key: 'files' } as const, {} as Record<string, MonitorFile>)
//   atom({ plugin: 'definitive-monitor-lite', key: 'ops' } as const, [] as MonitorOp[])
//   atom({ plugin: 'definitive-monitor-lite', key: 'usage' } as const, { rateLimits: [] } as MonitorUsage)
//   atom({ plugin: 'definitive-monitor-lite', key: 'plan' } as const, { items: [] } as MonitorPlan)

// Kept equal to .claude-plugin/plugin.json's version; the session log's head line carries it.
export const PLUGIN_VERSION = '1.0.0'
