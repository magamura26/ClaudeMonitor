import { atom, read, update } from 'claude-code'
import type { AgentInfo, AgentStatus, EngineInterface, On } from 'claude-code'

import type { BandLayout, MonitorAgent, MonitorOp, MonitorTab, MonitorTask } from '../../types'
import { activitySvg, layoutMode } from '../core/layout'
import { agentName, isProcRunning, opTitle, snapshot } from '../core/live'
import type { Live } from '../core/live'
import { planCounts } from '../core/ops'
import { MAIN } from '../core/state'
import { clip, fmtAge, fmtCount, KIND_COLOR, KIND_TAG, modelColor, PHASE_COLOR, PHASE_LABEL, rowText, shortModel, spinner, totalTokens } from '../core/style'
import type { Switches } from '../core/switches'
import { BACKDROP, pulseSvg } from '../core/timeline'
import { cctopBody } from './cctop'
import { kit, svgSize } from './kit'
import { usageBody } from './usage'
import { filesBody } from './filetree'
import { railBody, railLabel } from './railmap'

export const MONITOR_PANE = 'monitor'

const monitorTab = atom({ plugin: 'definitive-monitor-lite', key: 'monitorTab' } as const, 'live' as MonitorTab)
const agents = atom({ plugin: 'definitive-monitor-lite', key: 'agents' } as const, {} as Record<string, MonitorAgent>)
const hiddenAgents = atom({ plugin: 'definitive-monitor-lite', key: 'hiddenAgents' } as const, [] as string[])
const ops = atom({ plugin: 'definitive-monitor-lite', key: 'ops' } as const, [] as MonitorOp[])
const tasks = atom({ plugin: 'definitive-monitor-lite', key: 'tasks' } as const, [] as MonitorTask[])
const alerts = atom({ plugin: 'definitive-monitor-lite', key: 'alerts' } as const, {} as Record<string, string>)
const cmdFilter = atom({ plugin: 'definitive-monitor-lite', key: 'cmdFilter' } as const, 'all' as 'all' | 'failed')
const paneLayout = atom({ plugin: 'definitive-monitor-lite', key: 'paneLayout' } as const, null as BandLayout | null)
const wrapRows = atom({ plugin: 'definitive-monitor-lite', key: 'wrapRows' } as const, false)

const PX_PER_CELL = 7.8

const STATUS_GLYPH: Record<AgentStatus, string> = { pending: '…', running: '●', waiting: '◐', idle: '○', completed: '✓', failed: '✗', killed: '■' }
const STATUS_COLOR: Partial<Record<AgentStatus, string>> = { running: '#d97757', waiting: '#a78bfa', completed: '#34d399', failed: '#f87171', killed: '#94a3b8' }
const TASK_GLYPH: Record<string, string> = { shell: '▶', monitor: '◎', subagent: '◆', workflow: '⧉', cron: '⏲' }
// The most shell commands the Cmds tab draws at once, newest first.
const CMDS_SHOWN = 80

// The engine's statuses for an agent that has not finished.
const isActive = (status: AgentStatus | undefined) => status === 'pending' || status === 'running' || status === 'waiting'

export async function openMonitor($: EngineInterface, tab?: MonitorTab) {
  if (tab !== undefined) await update($, monitorTab, () => tab)
  await $.ui.open({ id: MONITOR_PANE, title: 'Definitive Claude Monitor' })
}

export async function isMonitorOn($: EngineInterface, tab: MonitorTab): Promise<boolean> {
  if (!(await $.ui.panes()).some(p => p.id === MONITOR_PANE)) return false
  return (await read($, monitorTab)) === tab
}

const opGlyph = (o: MonitorOp, now: number) => (o.status === 'running' ? spinner(now) : o.status === 'ok' ? '✓' : o.status === 'denied' ? '⊘' : '✗')
const opColor = (o: MonitorOp) => (o.status === 'running' ? KIND_COLOR[o.kind] : o.status === 'ok' ? '#34d399' : '#f87171')
const opDuration = (o: MonitorOp, now: number) => fmtAge((o.endedAt ?? now) - o.startedAt)
export function monitorPane(on: On, s: Switches) {
  on('ui.render', { component: 'Pane', requestId: MONITOR_PANE }, async ($, e) => {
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
    // An agent the person cleared stays off the tabs until it runs again.
    const hidden = new Set(await read($, hiddenAgents))
    const isRunning = (id: string) => known[id]?.status === 'running' || isActive(engineList.find(a => a.id === id)?.status)
    const isShown = (id: string) => !hidden.has(id) || isRunning(id)

    const tabs: { id: MonitorTab; label: string }[] = []
    if (s.agents) {
      const ag = Object.keys(known).filter(isShown).length + engineList.filter(a => known[a.id] === undefined && isShown(a.id)).length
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
    if (s.agents) tabs.push({ id: 'usage', label: 'Usage' })
    // Last, so the tabs before it keep their number keys.
    if (s.railmap) tabs.push({ id: 'rail', label: await railLabel($) })
    const want = await read($, monitorTab)
    const tab = tabs.some(x => x.id === want) ? want : (tabs[0]?.id ?? 'live')

    // The tab strip in the chosen style; every style keeps the same keys and hotkeys.
    const isGraphic = e.surface !== 'terminal'
    const pick = (id: MonitorTab) => () => update($, monitorTab, () => id)
    const header =
      s.tabStyle === 'underline' ? (
        <Box flexDirection="row" gap={2} flexWrap="wrap">
          {tabs.map((x, i) => (
            <Button key={`tab:${x.id}`} plain hotkey={String(i + 1)} onPress={pick(x.id)}>
              <Text color={x.id === tab ? '#d97757' : undefined} dimColor={x.id !== tab} bold={x.id === tab} underline={x.id === tab}>
                {x.label}
              </Text>
            </Button>
          ))}
        </Box>
      ) : s.tabStyle === 'boxed' ? (
        <Box flexDirection="row" gap={0} flexWrap="wrap">
          {tabs.map((x, i) => (
            <Box
              key={`tb:${x.id}`}
              borderStyle="single"
              borderColor={x.id === tab ? '#d97757' : undefined}
              borderDimColor={x.id !== tab}
              backgroundColor={isGraphic && x.id === tab ? '#2a1d17' : undefined}
              paddingX={1}
            >
              <Button key={`tab:${x.id}`} plain hotkey={String(i + 1)} onPress={pick(x.id)}>
                <Text color={x.id === tab ? '#f3c2ad' : undefined} dimColor={x.id !== tab} bold={x.id === tab}>
                  {x.label}
                </Text>
              </Button>
            </Box>
          ))}
        </Box>
      ) : (
        <Box flexDirection="row" gap={1} flexWrap="wrap">
          {tabs.map((x, i) => (
            <Button key={`tab:${x.id}`} label={x.label} hotkey={String(i + 1)} variant={x.id === tab ? 'primary' : 'secondary'} onPress={pick(x.id)} />
          ))}
        </Box>
      )
    const k = kit(ui, e.surface, t)
    const section = k.label
    const wrap = await read($, wrapRows)
    const wrapTool = { key: 'wrap', label: wrap ? 'Wrap: on' : 'Wrap: off', isOn: wrap, hotkey: 'w', onPress: () => update($, wrapRows, w => !w) }
    const show = (id: string) => (id === MAIN ? $.ui.view({}) : $.ui.view({ agentId: id }))

    if (tab === 'files') return (<Box flexDirection="column" gap={1}>{header}{await filesBody($, e, s.density, s.diff)}</Box>)
    if (tab === 'usage') return (<Box flexDirection="column" gap={1}>{header}{await usageBody($, e, s)}</Box>)
    if (tab === 'top') return (<Box flexDirection="column" gap={1}>{header}{await cctopBody($, e, s)}</Box>)
    if (tab === 'rail') return (<Box flexDirection="column" gap={1}>{header}{await railBody($, e, s)}</Box>)

    // The Live view: the drawing, what runs now, the plan and the recent calls.
    const liveBody = async (live: Live) => {
      const { now } = live
      const known = live.agents
      const working = live.lanes.filter(l => l.agent.status === 'running')
      const recent = live.ops.filter(o => o.status !== 'running').slice(-14).reverse()
      const { done, total } = planCounts(live.plan)
      // The pane's width in pixels, from its columns; the drawing is made at it and given exactly that box.
      const width = Math.max(280, Math.min(1600, (cols - 1) * PX_PER_CELL))
      const drawing = activitySvg(live, await layoutMode($, s), width, Math.min(140, 40 + live.lanes.length * 18), 120_000, true, s.motion, `pane:${e.surface}`)
      const size = svgSize(drawing.source)
      return (
        <Box key="live" flexDirection="column" gap={1}>
          {Svg !== undefined && (
            <Box flexDirection="column" gap={1}>
              {/* The dark box behind is what shows for the instant a new drawing is swapped in. The alt leaves the
                  counting time out, so it does not change every second either. */}
              <Box alignSelf="flex-start" backgroundColor={BACKDROP}>
                <Svg source={drawing.source} alt={`${live.hud.title}. ${live.hud.tail ?? live.hud.detail}`} width={size?.width} height={size?.height} isInteractive />
              </Box>
              {k.toolbar('layout', [
                { key: 'lay:compact', label: 'Compact', isOn: drawing.compact, onPress: () => update($, paneLayout, () => 'compact') },
                { key: 'lay:wide', label: 'Wide', isOn: !drawing.compact, onPress: () => update($, paneLayout, () => 'wide') },
              ])}
            </Box>
          )}
          {section('Now', live.turn.isRunning ? fmtAge(now - live.turn.startedAt) : 'idle')}
          {working.length === 0 && live.running.length === 0 && k.notice('idle', 'Nothing running. The next turn shows up here as it happens.')}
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

    if (tab === 'live') return (<Box flexDirection="column" gap={1}>{header}{await liveBody(live)}</Box>)

    if (tab === 'agents') {
      // The engine's list gives the tree and the status; ours adds phase, tokens and calls.
      const info = new Map<string, AgentInfo>(engineList.map(a => [a.id, a]))
      const ids = [...new Set([...Object.keys(known).filter(id => id !== MAIN), ...engineList.map(a => a.id)])].filter(isShown)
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
        <Box flexDirection="column" gap={1}>
          {header}
          {k.toolbar('agents', [
            {
              key: 'clear',
              label: 'Clear finished',
              onPress: async () => {
                // The engine keeps listing finished agents: their ids are kept off the tab, not only our records of them.
                const finished = ids.filter(id => !isRunning(id))
                await update($, hiddenAgents, h => [...new Set([...h, ...finished])].slice(-500))
                await update($, agents, a => Object.fromEntries(Object.entries(a).filter(([id, x]) => id === MAIN || x.status === 'running')))
              },
            },
          ])}
          {rows.length === 1 && k.notice('nosub', 'No subagents yet. Each one the model or a plugin starts appears under main.')}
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
                {isLive && Svg !== undefined && s.motion !== 'off' && <Svg key={`pl:${id}`} source={pulseSvg(mColor, (cols - depth * 2 - 5) * PX_PER_CELL, s.motion)} width={Math.round(Math.max(60, (cols - depth * 2 - 5) * PX_PER_CELL))} height={4} alt="working" />}
                <Box flexDirection="row" gap={2} flexWrap="wrap">
                  {field('type', type)}
                  {field('status', status, STATUS_COLOR[status])}
                  {field('doing', clip(doing, 28), isLive ? PHASE_COLOR[phase] : undefined)}
                </Box>
                <Box flexDirection="row" gap={2} flexWrap="wrap">
                  {field('tokens', a === undefined ? '—' : fmtCount(totalTokens(a.tokens)))}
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
      // Wide panes get the command in a column of its own; narrow ones under the name, shown when wrapping.
      const isWide = cols >= 100
      const procCols = [
        { key: 'st', label: '', width: 2 },
        { key: 'type', label: 'type', width: 9 },
        { key: 'name', label: 'name', grow: true },
        ...(isWide ? [{ key: 'cmd', label: 'command', grow: true }] : []),
        { key: 'status', label: 'status', width: 10 },
        { key: 'age', label: 'age', width: 7, align: 'right' as const },
      ]
      const procRow = (x: MonitorTask, isLive: boolean) => {
        const cmd = x.command !== undefined && x.command !== x.description ? `${x.type === 'cron' ? '⏲ ' : '$ '}${x.command}` : ''
        const name = x.description || x.id
        return {
          key: x.id,
          cells: {
            st: { text: isLive && x.type !== 'cron' ? spinner(now) : (TASK_GLYPH[x.type] ?? '•'), color: isLive ? '#34d399' : '#64748b' },
            type: { text: x.type, dim: true },
            name: { text: isWide || !wrap || cmd === '' ? name : `${name}\n${cmd}`, bold: isLive, dim: !isLive },
            cmd: { text: cmd, mono: true, dim: true },
            status: { text: x.status, color: isLive ? '#34d399' : undefined, dim: !isLive },
            age: { text: x.startedAt !== undefined ? fmtAge((x.endedAt ?? now) - x.startedAt) : '—', dim: true },
          },
        }
      }
      return (
        <Box flexDirection="column" gap={1}>
          {header}
          {k.toolbar('procs', [wrapTool])}
          {section('Background', running.length === 0 ? 'none running' : `${running.length} running`)}
          {k.grid({ key: 'bg', cols: procCols, rows: running.map(x => procRow(x, true)), wrap, empty: 'Background shells, monitors, agents, workflows and crons show here as each one starts.' })}
          {fg.length > 0 && section('Foreground', `${fg.length} running`)}
          {fg.length > 0 &&
            k.grid({
              key: 'fg',
              cols: [
                { key: 'st', label: '', width: 2 },
                { key: 'what', label: 'what', grow: true },
                { key: 'age', label: 'age', width: 7, align: 'right' as const },
              ],
              rows: fg.map(o => ({ key: o.id, cells: { st: { text: spinner(now), color: KIND_COLOR[o.kind] }, what: { text: opTitle(o), mono: o.kind === 'bash' }, age: { text: opDuration(o, now), dim: true } } })),
              wrap,
            })}
          {ended.length > 0 && section('Finished', String(ended.length))}
          {ended.length > 0 && k.grid({ key: 'done', cols: procCols, rows: ended.map(x => procRow(x, false)), wrap })}
        </Box>
      )
    }

    // cmds: every shell command this session, newest first, as a grid; ⧉ copies one.
    const filter = await read($, cmdFilter)
    const all = live.ops.filter(o => o.kind === 'bash')
    const failed = all.filter(o => o.status === 'error' || o.status === 'denied')
    const pool = filter === 'failed' ? failed : all
    const shown = pool.slice(-CMDS_SHOWN).reverse()
    const hasAgents = cols >= 80 && shown.some(o => o.agentId !== MAIN)
    return (
      <Box flexDirection="column" gap={1}>
        {header}
        {k.toolbar(
          'cmds',
          [
            { key: 'c:all', label: `All ${all.length}`, hotkey: 'a', isOn: filter === 'all', onPress: () => update($, cmdFilter, () => 'all') },
            { key: 'c:failed', label: `Failed ${failed.length}`, hotkey: 'f', isOn: filter === 'failed', onPress: () => update($, cmdFilter, () => 'failed') },
            wrapTool,
          ],
          `${pool.length > shown.length ? `newest ${shown.length} of ${pool.length} · ` : ''}⧉ copies a command`,
        )}
        {k.grid({
          key: 'cmds',
          wrap,
          empty: filter === 'failed' ? 'No failed commands.' : 'No commands run yet.',
          cols: [
            { key: 'st', label: '', width: 2 },
            { key: 'dur', label: 'time', width: 6, align: 'right' as const },
            { key: 'sh', label: 'sh', width: 3 },
            { key: 'bg', label: 'bg', width: 2 },
            { key: 'cmd', label: 'command', grow: true },
            ...(hasAgents ? [{ key: 'agent', label: 'agent', width: 14 }] : []),
          ],
          rows: shown.map(o => ({
            key: o.id,
            cells: {
              st: { text: opGlyph(o, now), color: opColor(o) },
              dur: { text: opDuration(o, now), dim: true },
              sh: { text: o.tool === 'Bash' ? 'sh' : o.tool === 'PowerShell' ? 'ps' : 'mon', dim: true },
              bg: { text: o.bgId !== undefined ? 'bg' : '', color: '#60a5fa' },
              cmd: { text: o.label, mono: true },
              agent: { text: o.agentId === MAIN ? '' : agentName(o.agentId, known[o.agentId]), dim: true },
            },
            action: {
              label: '⧉',
              onPress: async () => {
                await $.ui.copy({ text: o.label, surface: e.surface })
                $.ui.toast('Command copied')
              },
            },
          })),
        })}
      </Box>
    )
  })
}
