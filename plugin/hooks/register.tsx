import { atom, read } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { DeckAgent, DeckOp, DeckTab, DeckTurn } from '../types'
import { collect } from './core/collector'
import { gitFilesStart, gitFilesTick } from './core/gitfiles'
import { railIsRunning, railPin, railTick, railWatch } from './core/rail'
import { recorder, recordPath, recordTick } from './core/recorder'
import { FEATURES, hasDeck, isFeature, readSwitches } from './core/switches'
import type { Switches } from './core/switches'
import { cctopStart, cctopTick } from './features/cctop'
import { deckPane, isDeckOn, openDeck } from './features/deck'
import { fileTreeStart } from './features/filetree'
import { progressBand } from './features/progress'
import { watchTick } from './features/watchdog'

const agents = atom({ plugin: 'agentdeck', key: 'agents' } as const, {} as Record<string, DeckAgent>)
const ops = atom({ plugin: 'agentdeck', key: 'ops' } as const, [] as DeckOp[])
const turn = atom({ plugin: 'agentdeck', key: 'turn' } as const, { isRunning: false, startedAt: 0, spawned: 0, finished: 0 } as DeckTurn)

const WATCH_EVERY_MS = 30_000
let lastWatchAt = 0

// One clock for every feature that redraws or samples over time.
async function tick($: EngineInterface, s: Switches) {
  const now = await $.clock.now()
  const isTurnRunning = (await read($, turn)).isRunning
  const isAgentRunning = Object.values(await read($, agents)).some(a => a.status === 'running')
  const isOpRunning = (await read($, ops)).some(o => o.status === 'running')
  // Spinners, ages and the timeline move with the clock while anything works.
  // And a running phase's elapsed time on the Railmap, while that tab is the one shown.
  const isRailRunning = s.railmap && railIsRunning() && (await isDeckOn($, 'rail'))
  if (isTurnRunning || isAgentRunning || isOpRunning || isRailRunning) $.ui.invalidate('ui.render')
  if (s.watchdog && now - lastWatchAt >= WATCH_EVERY_MS) {
    lastWatchAt = now
    await watchTick($, s, now)
  }
  if (s.cctop && (await isDeckOn($, 'top'))) await cctopTick($, s, now)
  if (s.filetree) await gitFilesTick($, now).catch(() => undefined)
  if (s.railmap) await railTick($, s, now).catch(() => undefined)
  if (s.record) await recordTick($, s, now).catch(() => undefined)
}

function deckStatus(s: Switches, options: Readonly<Record<string, unknown>>): string {
  const rows = FEATURES.map(f => {
    const isOn = options[f] === true
    const note = f === 'diff' && isOn && !s.filetree ? ' (ignored: needs filetree)' : ''
    return `  ${isOn ? 'on ' : 'off'}  ${f}${note}`
  })
  return [
    'Definitive Claude Monitor switches:',
    ...rows,
    `  density: ${s.density}`,
    `  log folder: ${s.recordDir || '<home>/.claude/claude-monitor'}${recordPath() !== undefined ? ` (now writing ${recordPath()})` : ''}`,
    `  log keeps Definitive Claude Monitor itself: ${s.recordSelf ? 'yes' : 'no'}`,
    `  animation: ${s.motion}`,
    '',
    'Change one: /deck <feature> on|off',
    'Open the deck: /deck (Live), /crew or /flow (Agents), /procs, /cmds, /files, /cctop, /deckusage, /railmap [plan.md | auto]',
    'Session log: /deck record on|off (session_[name].log in the log folder, with a .journal.jsonl of one line per turn)',
  ].join('\n')
}

async function flip($: EngineInterface, feature: string, value: string): Promise<string> {
  if (!isFeature(feature)) return `Unknown feature "${feature}". Features: ${FEATURES.join(', ')}.`
  if (value !== 'on' && value !== 'off') return 'Usage: /deck <feature> on|off'
  const { deny } = await $.config.set({ key: `agentdeck.${feature}`, value: value === 'on' })
  return deny === undefined ? `${feature} ${value}.` : `Could not switch ${feature}: ${deny}`
}

// Slash commands that open the Deck pane on one tab, each only while its feature is on.
function tabCommands(s: Switches): { name: string; tab: DeckTab; description: string; argumentHint?: string }[] {
  const out: { name: string; tab: DeckTab; description: string; argumentHint?: string }[] = []
  if (s.agents) {
    out.push(
      { name: 'crew', tab: 'agents', description: 'Definitive Claude Monitor: agents with their phase, model, tokens and calls' },
      { name: 'flow', tab: 'agents', description: 'Definitive Claude Monitor: agent tree' },
      { name: 'procs', tab: 'procs', description: 'Definitive Claude Monitor: background shells, monitors, agents and crons' },
      { name: 'cmds', tab: 'cmds', description: 'Definitive Claude Monitor: every shell command this session' },
    )
  }
  if (s.filetree) out.push({ name: 'files', tab: 'files', description: 'Definitive Claude Monitor: files read, changed and searched this session' })
  if (s.cctop) out.push({ name: 'cctop', tab: 'top', description: 'Definitive Claude Monitor: btop-style dashboard of tokens, calls, CPU and memory' })
  // Not "usage": the app has a built-in /usage and refuses the name.
  if (s.agents) out.push({ name: 'deckusage', tab: 'usage', description: 'Definitive Claude Monitor: tokens, calls and time this session, by activity, model, tool and agent' })
  if (s.railmap) out.push({ name: 'railmap', tab: 'rail', description: 'Definitive Claude Monitor: the run graph of the plan being executed, as a metro map with live progress', argumentHint: '[plan.md | auto]' })
  return out
}

export const register: Register = (on, options) => {
  const s = readSwitches(options)
  const commands = tabCommands(s)

  collect(on, s)
  if (s.record) recorder(on, s)
  if (hasDeck(s)) deckPane(on, s)
  if (s.progress) progressBand(on, s)
  if (s.railmap) railWatch(on, s)

  on('session.start', async ($, e, next) => {
    // The clock first: nothing below may keep the band, watchdog, Top, Files and recorder from ticking.
    if (s.progress || s.agents || s.watchdog || s.cctop || s.filetree || s.record || s.railmap) {
      $.clock.every(1000, () => {
        void tick($, s).catch(() => undefined)
      })
    }
    if (s.filetree) {
      await fileTreeStart($).catch(() => undefined)
      await gitFilesStart($).catch(() => undefined)
    }
    if (s.cctop) await cctopStart($).catch(() => undefined)
    // One refused command (a name the app keeps for itself) must not stop the others or the session start.
    const refused: string[] = []
    const add = async (c: { name: string; description: string; argumentHint?: string }) => {
      await $.command.register(c).catch(() => refused.push(`/${c.name}`))
    }
    await add({
      name: 'deck',
      description: 'Definitive Claude Monitor: open Definitive Claude Monitor, or /deck status, or /deck <feature> on|off',
      argumentHint: '[status | <feature> on|off]',
    })
    for (const c of commands) await add({ name: c.name, description: c.description, ...(c.argumentHint !== undefined ? { argumentHint: c.argumentHint } : {}) })
    if (refused.length > 0) $.ui.toast(`Definitive Claude Monitor: the app refused ${refused.join(', ')}.`)
    return next(e)
  })

  for (const c of commands) {
    on('command.run', { command: c.name }, async ($, e) => {
      // /railmap <plan.md> names the plan to show; /railmap auto goes back to the session's own.
      const arg = c.tab === 'rail' ? (e.args ?? '').trim() : ''
      const said = arg === '' ? undefined : await railPin($, s, arg)
      await openDeck($, c.tab)
      return { text: said ?? `Definitive Claude Monitor opened (${c.tab}).` }
    })
  }

  on('command.run', { command: 'deck' }, async ($, e) => {
    const [first, ...rest] = (e.args ?? '').trim().split(/\s+/).filter(Boolean)
    if (first === undefined) {
      if (!hasDeck(s)) return { text: deckStatus(s, options) }
      await openDeck($, 'live')
      return { text: 'Definitive Claude Monitor opened. /deck status lists the switches.' }
    }
    if (first === 'status') return { text: deckStatus(s, options) }
    return { text: await flip($, first, rest[0] ?? '') }
  })
}
