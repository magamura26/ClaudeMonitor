import { atom, read, update } from 'claude-code'
import type { AgentInfo, AgentStatus, EngineInterface, On } from 'claude-code'

import type { BandLayout, DeckAgent, DeckOp, DeckTab, DeckTask } from '../../types'
import { activitySvg, layoutMode } from '../core/layout'
import { agentName, isProcRunning, opTitle, snapshot } from '../core/live'
import type { Live } from '../core/live'
import { planCounts } from '../core/ops'
import { MAIN } from '../core/state'
import { clip, fmtAge, fmtTokens, KIND_COLOR, KIND_TAG, modelColor, PHASE_COLOR, PHASE_LABEL, rowText, shortModel, spinner, totalTokens } from '../core/style'
import type { Switches } from '../core/switches'
import { cctopBody } from './cctop'
import { filesBody } from './filetree'

export const DECK_PANE = 'deck'

const deckTab = atom({ plugin: 'agentdeck', key: 'deckTab' } as const, 'live' as DeckTab)
const agents = atom({ plugin: 'agentdeck', key: 'agents' } as const, {} as Record<string, DeckAgent>)
const ops = atom({ plugin: 'agentdeck', key: 'ops' } as const, [] as DeckOp[])
const tasks = atom({ plugin: 'agentdeck', key: 'tasks' } as const, [] as DeckTask[])
const alerts = atom({ plugin: 'agentdeck', key: 'alerts' } as const, {} as Record<string, string>)
const cmdFilter = atom({ plugin: 'agentdeck', key: 'cmdFilter' } as const, 'all' as 'all' | 'failed')
const bandLayout = atom({ plugin: 'agentdeck', key: 'bandLayout' } as const, null as BandLayout | null)

const PX_PER_CELL = 7.8

const STATUS_GLYPH: Record<AgentStatus, string> = { pending: '…', running: '●', waiting: '◐', idle: '○', completed: '✓', failed: '✗', killed: '■' }
const STATUS_COLOR: Partial<Record<AgentStatus, string>> = { running: '#d97757', waiting: '#a78bfa', completed: '#34d399', failed: '#f87171', killed: '#94a3b8' }
const TASK_GLYPH: Record<string, string> = { shell: '▶', monitor: '◎', subagent: '◆', workflow: '⧉', cron: '⏲' }

export async function openDeck($: EngineInterface, tab?: DeckTab) {
  if (tab !== undefined) await update($, deckTab, () => tab)
  await $.ui.open({ id: DECK_PANE, title: 'Claude-Monitor' })
}

export async function isDeckOn($: EngineInterface, tab: DeckTab): Promise<boolean> {
  if (!(await $.ui.panes()).some(p => p.id === DECK_PANE)) return false
  return (await read($, deckTab)) === tab
}

const opGlyph = (o: DeckOp, now: number) => (o.status === 'running' ? spinner(now) : o.status === 'ok' ? '✓' : o.status === 'denied' ? '⊘' : '✗')
const opColor = (o: DeckOp) => (o.status === 'running' ? KIND_COLOR[o.kind] : o.status === 'ok' ? '#34d399' : '#f87171')
const opDuration = (o: DeckOp, now: number) => fmtAge((o.endedAt ?? now) - o.startedAt)
export function deckPane(on: On, s: Switches) {
  on('ui.render', { component: 'Pane', requestId: DECK_PANE }, async ($, e) => {
    const ui = $.ui.resolve(e)
    const { Box, Button, Text } = ui
    // The terminal has no Svg: it gets the text rows alone.
    const Svg = 'Svg' in ui ? ui.Svg : undefined
    const t = rowText(e.surface, s.density)
    const cols = e.props.bodyColumns
    const live = await snapshot($, 120_000, 6)
    const { now } = live
    const known = live.agents
    // A failed list must not blank the pane: our own records still draw.
    const engineList = s.agents ? await $.agent.list().catch(() => [] as AgentInfo[]) : []
    const marks = await read($, alerts)

    const tabs: { id: DeckTab; label: string }[] = []
    if (s.agents) {
      const ag = Object.keys(known).length + engineList.filter(a => known[a.id] === undefined).length
      const cmds = live.ops.filter(o => o.kind === 'bash').length
      tabs.push(
        { id: 'live', label: live.running.length > 0 ? `Live ${live.running.length}` : 'Live' },
        { id: 'agents', label: `Agents ${ag}` },
        { id: 'procs', label: live.procsRunning > 0 ? `Procs ${live.procsRunning}` : 'Procs' },
        { id: 'cmds', label: cmds > 0 ? `Cmds ${cmds}` : 'Cmds' },
      )
    }
    if (s.filetree) tabs.push({ id: 'files', label: 'Files' })
    if (s.cctop) tabs.push({ id: 'top', label: 'Top' })
    const want = await read($, deckTab)
    const tab = tabs.some(x => x.id === want) ? want : (tabs[0]?.id ?? 'live')

    const header = (
      <Box flexDirection="row" gap={1}>
        {tabs.map((x, i) => (
          <Button key={`tab:${x.id}`} label={x.label} hotkey={String(i + 1)} variant={x.id === tab ? 'primary' : undefined} onPress={() => update($, deckTab, () => x.id)} />
        ))}
      </Box>
    )
    const section = (title: string, extra?: string) => (
      <Text key={`h:${title}`} bold {...t}>
        {title}
        {extra !== undefined && <Text dimColor> {extra}</Text>}
      </Text>
    )
    const show = (id: string) => (id === MAIN ? $.ui.view({}) : $.ui.view({ agentId: id }))

    if (tab === 'files') return (<Box flexDirection="column">{header}{await filesBody($, e, s.density, s.diff)}</Box>)
    if (tab === 'top') return (<Box flexDirection="column">{header}{await cctopBody($, e, s)}</Box>)

    // The Live view: the drawing, what runs now, the plan and the recent calls.
    const liveBody = async (live: Live) => {
      const { now } = live
      const known = live.agents
      const working = live.lanes.filter(l => l.agent.status === 'running')
      const recent = live.ops.filter(o => o.status !== 'running').slice(-14).reverse()
      const { done, total } = planCounts(live.plan)
      const width = Math.max(280, Math.min(1400, cols * PX_PER_CELL))
      const drawing = activitySvg(live, await layoutMode($, s), width, Math.min(140, 40 + live.lanes.length * 18), 120_000)
      return (
        <Box key="live" flexDirection="column">
          {Svg !== undefined && (
            <Box flexDirection="column" alignItems="center">
              <Svg source={drawing.source} alt={`${live.hud.title}. ${live.hud.detail}`} isInteractive />
              <Button key="layout" label={drawing.compact ? 'wide view' : 'compact view'} plain dimColor onPress={() => update($, bandLayout, () => (drawing.compact ? 'wide' : 'compact'))} />
            </Box>
          )}
          {section('Now', live.turn.isRunning ? fmtAge(now - live.turn.startedAt) : 'idle')}
          {working.length === 0 && live.running.length === 0 && <Text dimColor {...t}>  Nothing running. The next turn shows up here as it happens.</Text>}
          {working.map(l => (
            <Button key={`w:${l.id}`} plain onPress={() => show(l.id)}>
              <Text color={PHASE_COLOR[l.agent.phase ?? 'waiting']} {...t}>
                {'  '}
                {spinner(now)}
              </Text>{' '}
              <Text bold {...t}>{clip(l.name, 28)}</Text>{' '}
              <Text color={PHASE_COLOR[l.agent.phase ?? 'waiting']} {...t}>
                {PHASE_LABEL[l.agent.phase ?? 'waiting']}
              </Text>
              <Text dimColor {...t}>
                {' '}
                {fmtAge(now - (l.agent.phaseAt ?? now))}
                {l.agent.model ? ` · ${shortModel(l.agent.model)}` : ''}
                {l.agent.step ? ` · step ${l.agent.step}` : ''}
              </Text>
            </Button>
          ))}
          {live.running.map(o => (
            <Text key={`r:${o.id}`} {...t}>
              {'    '}
              <Text color={KIND_COLOR[o.kind]}>{spinner(now)} {KIND_TAG[o.kind].padEnd(5)}</Text> {clip(opTitle(o), Math.max(20, cols - 30))}
              <Text dimColor>
                {' '}
                {opDuration(o, now)}
                {o.agentId !== MAIN ? ` · ${clip(agentName(o.agentId, known[o.agentId]), 18)}` : ''}
              </Text>
            </Text>
          ))}
          {total > 0 && section('Plan', `${done}/${total}`)}
          {live.plan.items.map((it, i) => (
            <Text key={`p:${i}`} {...t}>
              {'  '}
              <Text color={it.status === 'completed' ? '#34d399' : it.status === 'in_progress' ? '#d97757' : '#64748b'}>
                {it.status === 'completed' ? '✓' : it.status === 'in_progress' ? '◉' : '○'}
              </Text>{' '}
              <Text dimColor={it.status === 'completed'} bold={it.status === 'in_progress'}>
                {clip(it.content, Math.max(20, cols - 6))}
              </Text>
            </Text>
          ))}
          {section('Recent', recent.length === 0 ? 'none yet' : undefined)}
          {recent.map(o => (
            <Text key={`h:${o.id}`} {...t}>
              {'  '}
              <Text color={opColor(o)}>{opGlyph(o, now)}</Text> <Text color={KIND_COLOR[o.kind]}>{KIND_TAG[o.kind].padEnd(5)}</Text>{' '}
              {clip(o.label, Math.max(16, cols - 28))}
              <Text dimColor>
                {' '}
                {opDuration(o, now)} · {fmtAge(now - (o.endedAt ?? now))} ago
              </Text>
            </Text>
          ))}
        </Box>
      )
    }

    if (tab === 'live') return (<Box flexDirection="column">{header}{await liveBody(live)}</Box>)

    if (tab === 'agents') {
      // The engine's list gives the tree and the status; ours adds phase, tokens and calls.
      const info = new Map<string, AgentInfo>(engineList.map(a => [a.id, a]))
      const ids = [...new Set([...Object.keys(known).filter(id => id !== MAIN), ...engineList.map(a => a.id)])]
      const parentOf = (id: string) => {
        const p = info.get(id)?.parentId ?? known[id]?.parentId
        return p !== undefined && ids.includes(p) ? p : MAIN
      }
      const rows: { id: string; depth: number }[] = [{ id: MAIN, depth: 0 }]
      const walk = (parent: string, depth: number) => {
        for (const id of ids.filter(x => parentOf(x) === parent).sort((a, b) => (known[a]?.startedAt ?? 0) - (known[b]?.startedAt ?? 0))) {
          rows.push({ id, depth })
          walk(id, depth + 1)
        }
      }
      walk(MAIN, 1)

      return (
        <Box flexDirection="column">
          {header}
          <Box flexDirection="row" gap={1}>
            <Button
              key="clear"
              label="clear finished"
              plain
              dimColor
              onPress={() => update($, agents, a => Object.fromEntries(Object.entries(a).filter(([id, x]) => id === MAIN || x.status === 'running')))}
            />
          </Box>
          {rows.length === 1 && <Text dimColor {...t}>No subagents yet: each one the model or a plugin starts appears under main.</Text>}
          {rows.map(({ id, depth }) => {
            const a = known[id]
            const i = info.get(id)
            const status: AgentStatus = i?.status ?? (a?.status === 'running' ? 'running' : id === MAIN ? 'idle' : 'completed')
            const isLive = status === 'running'
            const phase = a?.phase ?? 'idle'
            // A subagent with no stream yet runs on its parent's model until its first step says otherwise.
            const model = a?.model ?? known[parentOf(id)]?.model
            const mColor = modelColor(model)
            const name = id === MAIN ? 'main' : clip(i?.name || i?.description || a?.description || id.slice(0, 8), Math.max(12, cols - depth * 2 - 24))
            const type = id === MAIN ? 'main loop' : (i?.type ?? a?.type ?? 'agent')
            const doing = isLive ? (a?.currentTool ?? PHASE_LABEL[phase]) : '—'
            const wall = a === undefined ? '—' : fmtAge((isLive ? now : a.lastActivityAt) - a.startedAt)
            const field = (k: string, v: string, color?: string) => (
              <Text key={`f:${id}:${k}`} {...t}>
                <Text dimColor>{k} </Text>
                <Text color={color} bold={color !== undefined}>
                  {v}
                </Text>
              </Text>
            )
            return (
              <Box key={`a:${id}`} flexDirection="column" marginLeft={depth * 2} borderStyle="round" borderColor={mColor} borderDimColor={!isLive} paddingX={1}>
                <Button key={`ab:${id}`} plain onPress={() => show(id)}>
                  <Text color={STATUS_COLOR[status]} {...t}>
                    {isLive ? spinner(now) : STATUS_GLYPH[status]}
                  </Text>{' '}
                  <Text bold {...t}>
                    {name}
                  </Text>{' '}
                  <Text color={mColor} {...t}>
                    ◆ {shortModel(model) || 'model ?'}
                  </Text>
                </Button>
                <Box flexDirection="row" gap={2} flexWrap="wrap">
                  {field('type', type)}
                  {field('status', status, STATUS_COLOR[status])}
                  {field('doing', clip(doing, 28), isLive ? PHASE_COLOR[phase] : undefined)}
                </Box>
                <Box flexDirection="row" gap={2} flexWrap="wrap">
                  {field('tokens', a === undefined ? '—' : fmtTokens(totalTokens(a.tokens)))}
                  {field('calls', a === undefined ? '—' : String(a.toolCalls))}
                  {field('time', wall)}
                  {field('step', a?.step ? String(a.step) : '—')}
                </Box>
                {marks[id] !== undefined && (
                  <Text color="warning" {...t}>
                    ⚠ {clip(marks[id]!, Math.max(20, cols - 10))}
                  </Text>
                )}
              </Box>
            )
          })}
        </Box>
      )
    }

    if (tab === 'procs') {
      const running = live.tasks.filter(isProcRunning)
      const ended = live.tasks.filter(x => !isProcRunning(x)).slice(-12).reverse()
      const fg = live.running.filter(o => o.kind === 'bash' || o.kind === 'agent')
      const row = (x: DeckTask, isLive: boolean) => (
        <Box key={`t:${x.id}`} flexDirection="column">
          <Text {...t}>
            {'  '}
            <Text color={isLive ? '#34d399' : '#64748b'}>{isLive && x.type !== 'cron' ? spinner(now) : (TASK_GLYPH[x.type] ?? '•')}</Text>{' '}
            <Text bold={isLive} dimColor={!isLive}>{clip(x.description || x.id, Math.max(16, cols - 34))}</Text>
            <Text dimColor>
              {' '}
              {x.type} · {x.status}
              {x.startedAt !== undefined ? ` · ${fmtAge((x.endedAt ?? now) - x.startedAt)}` : ''}
            </Text>
          </Text>
          {x.command !== undefined && x.command !== x.description && (
            <Text dimColor {...t}>
              {'    '}
              {x.type === 'cron' ? '⏲ ' : '$ '}
              {clip(x.command, Math.max(16, cols - 8))}
            </Text>
          )}
        </Box>
      )
      return (
        <Box flexDirection="column">
          {header}
          {section('Background', running.length === 0 ? 'none running' : `${running.length} running`)}
          {running.length === 0 && (
            <Text dimColor {...t}>  Background shells, monitors, agents, workflows and crons show here. The list refreshes as each one starts and when a turn ends.</Text>
          )}
          {running.map(x => row(x, true))}
          {fg.length > 0 && section('Foreground', `${fg.length} running`)}
          {fg.map(o => (
            <Text key={`f:${o.id}`} {...t}>
              {'  '}
              <Text color={KIND_COLOR[o.kind]}>{spinner(now)}</Text> {clip(opTitle(o), Math.max(16, cols - 20))} <Text dimColor>{opDuration(o, now)}</Text>
            </Text>
          ))}
          {ended.length > 0 && section('Finished')}
          {ended.map(x => row(x, false))}
        </Box>
      )
    }

    // cmds: every shell command this session, newest first; a press copies it.
    const filter = await read($, cmdFilter)
    const all = live.ops.filter(o => o.kind === 'bash')
    const failed = all.filter(o => o.status === 'error' || o.status === 'denied')
    const shown = (filter === 'failed' ? failed : all).slice(-80).reverse()
    return (
      <Box flexDirection="column">
        {header}
        <Box flexDirection="row" gap={1}>
          <Button key="c:all" label={`all ${all.length}`} hotkey="a" variant={filter === 'all' ? 'primary' : undefined} onPress={() => update($, cmdFilter, () => 'all')} />
          <Button key="c:failed" label={`failed ${failed.length}`} hotkey="f" variant={filter === 'failed' ? 'primary' : undefined} onPress={() => update($, cmdFilter, () => 'failed')} />
          <Text dimColor {...t}>
            press a command to copy it
          </Text>
        </Box>
        {shown.length === 0 && <Text dimColor {...t}>{filter === 'failed' ? 'No failed commands.' : 'No commands run yet.'}</Text>}
        {shown.map(o => (
          <Button
            key={`cmd:${o.id}`}
            plain
            onPress={async press => {
              await $.ui.copy({ text: o.label, surface: press.surface })
              $.ui.toast('Command copied')
            }}
          >
            <Text color={opColor(o)} {...t}>
              {opGlyph(o, now)}
            </Text>{' '}
            <Text dimColor {...t}>
              {opDuration(o, now).padStart(6)} {o.tool === 'Bash' ? 'sh' : o.tool === 'PowerShell' ? 'ps' : 'mon'}
              {o.bgId !== undefined ? ' bg' : '   '}
            </Text>{' '}
            <Text {...t} mono>
              {clip(o.label, Math.max(20, cols - 18))}
            </Text>
            {o.agentId !== MAIN && <Text dimColor {...t}> · {clip(agentName(o.agentId, known[o.agentId]), 16)}</Text>}
          </Button>
        ))}
      </Box>
    )
  })
}
