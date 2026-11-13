// The main loop's events carry no agentId; it is filed under this key.
export const MAIN = 'main'

// The validator reads each `$.state` reference where it is used, so every module that
// reads or writes an atom declares it itself, from these initial values:
//   atom({ plugin: 'agentdeck', key: 'agents' } as const, {} as Record<string, DeckAgent>)
//   atom({ plugin: 'agentdeck', key: 'files' } as const, {} as Record<string, DeckFile>)
//   atom({ plugin: 'agentdeck', key: 'ops' } as const, [] as DeckOp[])
//   atom({ plugin: 'agentdeck', key: 'usage' } as const, { rateLimits: [] } as DeckUsage)
//   atom({ plugin: 'agentdeck', key: 'plan' } as const, { items: [] } as DeckPlan)
