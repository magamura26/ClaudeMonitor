import { atom, read, update } from 'claude-code'
import type { EngineInterface, RenderInput } from 'claude-code'

import type { MonitorRail, RailStatusPhase } from '../../types'
import { railCheck, statusPathOf } from '../core/rail'
import { railView } from '../core/railgraph'
import type { GroupView } from '../core/railgraph'
import { RAIL_CANVAS, railLayered } from '../core/raillayers'
import { GROUP_COLOR, GROUP_MARK, groupWord, lineColor, railSvg, railText, STATE_COLOR, STATE_MARK } from '../core/railmap'
import { clip, fmtAge, modelColor, rowText, spinner } from '../core/style'
import type { Switches } from '../core/switches'
import { BACKDROP } from '../core/timeline'
import { kit } from './kit'

const rail = atom({ plugin: 'definitive-monitor', key: 'rail' } as const, {} as MonitorRail)
// Which drawing the tab shows.
const railStyle = atom({ plugin: 'definitive-monitor', key: 'railStyle' } as const, 'layered' as 'layered' | 'metro')

const PX_PER_CELL = 7.8
const HOW_FOUND: Record<NonNullable<MonitorRail['source']>, string> = {
  command: 'named with /railmap',
  do: 'the plan of the do command',
  skill: 'the plan of the do skill',
  status: 'its status file was written',
  read: 'read by the session',
  option: 'the railPlan option',
}

const baseName = (path: string) => path.replace(/^.*\//, '')
// An ISO time of the status file as clock milliseconds; undefined when it is not one.
const at = (iso: string | undefined) => {
  const t = iso === undefined ? Number.NaN : Date.parse(iso)
  return Number.isFinite(t) ? t : undefined
}

// What stands beside a phase's title: how long it has run, its commit, how long it took.
function phaseNote(row: RailStatusPhase | undefined, now: number): string {
  if (row === undefined) return ''
  const started = at(row.started)
  const ended = at(row.ended)
  if (row.state === 'running') return started === undefined ? 'running' : `running ${fmtAge(now - started)}`
  const took = started !== undefined && ended !== undefined ? fmtAge(ended - started) : ''
  const commit = row.commit === undefined ? '' : row.commit.length > 12 ? row.commit.slice(0, 8) : row.commit
  return [row.state === 'done' ? commit : row.state, took].filter(Boolean).join(' · ')
}

// The tab's label: how far the plan is, once there is one.
export async function railLabel($: EngineInterface): Promise<string> {
  const r = await read($, rail)
  if (r.graph === undefined) return 'Railmap'
  const view = railView(r.graph, r.status)
  return `Railmap ${view.counts.done + view.counts.skipped}/${view.total}`
}

// The Railmap tab of the Monitor pane: the run graph of the plan being executed, in layers or as a metro map, with live progress.
export async function railBody($: EngineInterface, e: RenderInput<'Pane'>, s: Switches) {
  const ui = $.ui.resolve(e)
  const { Box, Text } = ui
  // The terminal draws no Svg (its table answers an empty box for one): it gets the map as text rows.
  const Svg = e.surface !== 'terminal' && 'Svg' in ui ? ui.Svg : undefined
  const t = rowText(e.surface, s.density)
  const k = kit(ui, e.surface, t)
  const cols = e.props.bodyColumns
  const r = await read($, rail)
  const now = await $.clock.now()

  const style = await read($, railStyle)
  // The two drawings are a choice only where there is a drawing.
  const views =
    Svg === undefined || r.graph === undefined
      ? []
      : ([
          { key: 'rail:layered', label: 'Layered', hotkey: 'l', isOn: style === 'layered', onPress: () => update($, railStyle, () => 'layered' as const) },
          { key: 'rail:metro', label: 'Metro', hotkey: 'm', isOn: style === 'metro', onPress: () => update($, railStyle, () => 'metro' as const) },
        ] as const)

  const tools = k.toolbar('rail', [{ key: 'rail:reload', label: 'Reload', hotkey: 'r', onPress: () => railCheck($, s, true) }, ...views], r.path === undefined ? undefined : `${baseName(r.path)} · ${HOW_FOUND[r.source ?? 'option']}`)
  if (r.path === undefined) {
    return (
      <Box flexDirection="column" gap={1}>
        {tools}
        {k.notice('rail:none', 'No plan yet. It shows the plan the session runs with a do command, or one it reads. Name a file with /railmap <plan.md>, or set the railPlan option.')}
      </Box>
    )
  }
  if (r.graph === undefined) {
    return (
      <Box flexDirection="column" gap={1}>
        {tools}
        <Text dimColor {...t}>
          {r.path}
        </Text>
        {k.notice('rail:error', r.error ?? 'Reading the plan…', r.error === undefined ? 'info' : 'warn')}
      </Box>
    )
  }

  const view = railView(r.graph, r.status)
  const c = view.counts
  const ready = view.groups.filter(g => g.state === 'ready')
  const width = Math.max(300, Math.min(1600, (cols - 1) * PX_PER_CELL))
  // Nothing in the drawing counts time: it is the same string until the graph or a state changes, so the surface keeps it.
  const map = Svg === undefined ? undefined : (style === 'metro' ? railSvg : railLayered)(r.graph.plan, view, width, s.motion)
  const updated = at(r.status?.updated)
  const lost = view.unrecorded
  const summary = [`${c.done + c.skipped}/${view.total} done`, c.running > 0 ? `${c.running} running` : '', c.failed > 0 ? `${c.failed} failed` : '', c.skipped > 0 ? `${c.skipped} skipped` : '', lost.length > 0 ? `${lost.length} not recorded` : '']
    .filter(Boolean)
    .join(' · ')

  const phaseRow = (g: GroupView, i: number) => {
    const p = g.phases[i]!
    const note = p.isUnrecorded === true ? 'not recorded' : phaseNote(p.row, now)
    const room = Math.max(12, cols - 12 - p.phase.id.length - note.length)
    return (
      <Text key={`rp:${p.phase.id}`} {...t}>
        {'  '}
        <Text color={STATE_COLOR[p.state]} bold>
          {p.state === 'running' ? spinner(now) : STATE_MARK[p.state]}
        </Text>{' '}
        <Text dimColor>{p.phase.id.padEnd(2)}</Text> <Text bold={p.state === 'running'} dimColor={p.state === 'done' || p.state === 'skipped'}>{clip(p.phase.title, room)}</Text>
        {note !== '' && (
          <Text color={p.state === 'running' ? STATE_COLOR.running : p.state === 'failed' ? STATE_COLOR.failed : undefined} dimColor={p.state !== 'running' && p.state !== 'failed'}>
            {'  '}
            {note}
          </Text>
        )}
      </Text>
    )
  }

  return (
    <Box flexDirection="column" gap={1}>
      {tools}
      {k.label(r.graph.plan || baseName(r.path), summary)}
      {r.status === undefined && k.notice('rail:nostatus', `The executor has written no status yet (${baseName(statusPathOf(r.path))}): every phase is shown as pending.`)}
      {r.statusNote !== undefined && k.notice('rail:status', r.statusNote, 'warn')}
      {lost.length > 0 &&
        k.notice('rail:lost', `The status file leaves ${lost.length === 1 ? 'phase' : 'phases'} ${lost.slice(0, 8).join(', ')}${lost.length > 8 ? '…' : ''} pending, but the run went past ${lost.length === 1 ? 'it' : 'them'}: counted as done.`)}
      {r.derived === 'added' && k.notice('rail:added', 'This plan had no run-graph block: one was made from its group headers and added at its end.')}
      {r.derived === 'shown' && k.notice('rail:shown', 'This plan has no run-graph block. The map is read from its group headers; the block is added when you run the plan with a do command or name it with /railmap.')}
      {map !== undefined && Svg !== undefined && (
        <Box alignSelf="flex-start" backgroundColor={style === 'metro' ? BACKDROP : RAIL_CANVAS}>
          <Svg source={map.source} alt={map.alt} width={map.width} height={map.height} isInteractive />
        </Box>
      )}
      {Svg === undefined && (
        <Box key="rail:text" flexDirection="column">
          {railText(view).map(row => (
            <Text key={`rt:${row.id}`} color={lineColor(row.row)}>
              {row.text}
            </Text>
          ))}
        </Box>
      )}
      <Text dimColor size="footnote">
        {STATE_MARK.pending} pending · {STATE_MARK.running} running · {STATE_MARK.done} done · {STATE_MARK.failed} failed · {STATE_MARK.skipped} skipped · a line runs into the groups that wait for it
      </Text>
      {k.label('Can run now', ready.length === 0 ? (c.running > 0 ? 'nothing more' : view.groups.every(g => g.state === 'done') ? 'all done' : 'nothing') : ready.map(g => g.group.id).join(', '))}
      {updated !== undefined && (
        <Text dimColor size="footnote">
          status written {fmtAge(now - updated)} ago
        </Text>
      )}
      {view.groups.map(g => {
        const color = lineColor(g.row)
        const isQuiet = g.state === 'waiting' || g.state === 'done'
        return (
          <Box key={`rg:${g.group.id}`} flexDirection="column" borderStyle="round" borderColor={color} borderDimColor={isQuiet} paddingX={1}>
            <Text {...t}>
              <Text color={color} bold>
                ━━ {g.group.id}
              </Text>{' '}
              <Text bold dimColor={g.state === 'done'}>
                {clip(g.group.title, Math.max(12, cols - 12 - g.group.id.length))}
              </Text>
            </Text>
            <Box flexDirection="row" gap={2} flexWrap="wrap">
              <Text key={`rs:${g.group.id}`} color={GROUP_COLOR[g.state]} bold {...t}>
                {GROUP_MARK[g.state]} {groupWord(g)}
              </Text>
              <Text key={`rm:${g.group.id}`} color={modelColor(g.group.model)} {...t}>
                ◆ {g.group.model || 'model ?'} · {g.group.effort || 'effort ?'}
              </Text>
              {g.group.needs.length > 0 && (
                <Text key={`rn:${g.group.id}`} dimColor {...t}>
                  needs {g.group.needs.join(', ')}
                </Text>
              )}
            </Box>
            {g.phases.map((_p, i) => phaseRow(g, i))}
          </Box>
        )
      })}
    </Box>
  )
}
