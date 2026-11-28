import { atom, read, update } from 'claude-code'
import type { On } from 'claude-code'

import type { BandLayout } from '../../types'

import { activitySvg, layoutMode } from '../core/layout'
import { snapshot } from '../core/live'
import { planCounts } from '../core/ops'
import { clip, PHASE_COLOR, spinner } from '../core/style'
import type { Switches } from '../core/switches'
import { hasDeck } from '../core/switches'
import { BACKDROP, runs, strip } from '../core/timeline'
import { openDeck } from './deck'
import { svgSize } from './kit'

const bandHidden = atom({ plugin: 'agentdeck', key: 'bandHidden' } as const, false)
const bandLayout = atom({ plugin: 'agentdeck', key: 'bandLayout' } as const, null as BandLayout | null)

// Desktop code-font cell width, to size the drawing to the band.
const PX_PER_CELL = 7.8

// The layout toggle's icon names the layout it switches to: one wide row, or the stacked card.
const LAYOUT_ICON = { wide: '⇔', compact: '☰' } as const

// A plan bar of `width` cells: done, the step in progress, and what is left.
export function planBar(done: number, total: number, width: number): { done: string; current: string; left: string } {
  if (total <= 0) return { done: '', current: '', left: '─'.repeat(width) }
  const d = Math.round((Math.min(done, total) / total) * width)
  const c = done < total ? Math.max(1, Math.round(width / total)) : 0
  const cur = Math.min(c, width - d)
  return { done: '━'.repeat(d), current: '━'.repeat(cur), left: '─'.repeat(Math.max(0, width - d - cur)) }
}

export function progressBand(on: On, s: Switches) {
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey || (await read($, bandHidden))) return next(e)
    const live = await snapshot($)
    const isBusy = live.turn.isRunning || live.running.length > 0 || live.subagentsRunning > 0
    if (!isBusy) return next(e)

    const { now, hud } = live
    const color = PHASE_COLOR[hud.phase]
    const open = () => (hasDeck(s) ? openDeck($, 'live') : undefined)
    const hide = () => update($, bandHidden, () => true)
    const { done, total, current } = planCounts(live.plan)

    if (e.surface === 'desktop' || e.surface === 'vscode') {
      const { Box, Button, Svg, Text } = $.ui.resolve(e)
      const width = Math.max(320, Math.min(1600, e.props.bodyColumns * PX_PER_CELL))
      // The alt leaves the counting time out: it then changes only when the drawing does.
      const alt = `${hud.title}. ${hud.tail ?? hud.detail}.${total > 0 ? ` Plan ${done} of ${total}.` : ''}`
      const drawing = activitySvg(live, await layoutMode($, s), width, 64, 60_000, false, s.motion, `band:${e.surface}`)
      const flip = () => update($, bandLayout, () => (drawing.compact ? 'wide' : 'compact'))
      return (
        <Box flexDirection="column">
          <Box alignSelf="flex-start" backgroundColor={BACKDROP}>
            <Svg source={drawing.source} alt={alt} width={svgSize(drawing.source)?.width} height={svgSize(drawing.source)?.height} isInteractive />
          </Box>
          {/* The layout icon leads the row and Hide is the desktop's own close control at the band's trailing edge:
              a long status line in a narrow band (the sidebar open) can push neither out of view. */}
          <Box flexDirection="row" gap={1}>
            <Button key="layout" label={drawing.compact ? LAYOUT_ICON.wide : LAYOUT_ICON.compact} plain dimColor onPress={flip} />
            <Button key="bar" plain onPress={open}>
              <Text color={color}>●</Text> {clip(hud.title, 60)}{' '}
              <Text dimColor>
                {hud.detail}
                {current !== undefined ? ` · ${clip(current.content, 40)}` : ''} · open Definitive Claude Monitor
              </Text>
            </Button>
            <Button key="hide" label="Hide band" role="dismiss" plain dimColor onPress={hide} />
          </Box>
        </Box>
      )
    }

    const { Box, Button, Text } = $.ui.resolve(e)
    const cols = e.props.bodyColumns
    const barW = Math.max(8, Math.min(28, Math.floor(cols * 0.22)))
    const bar = planBar(done, total, barW)
    const stripW = Math.max(10, Math.min(72, cols - 18))
    const strips = runs(strip(live.lanes, now, stripW))
    const step = total > 0 ? `${done}/${total} ${clip(current?.content ?? '', 32)}` : `${live.subagentsRunning} agents · ${live.procsRunning} procs`

    return (
      <Box flexDirection="column">
        <Box flexDirection="row">
          <Button key="bar" plain onPress={open}>
            <Text color={color} bold>
              {hud.phase === 'idle' ? '●' : spinner(now)} {clip(hud.title, Math.max(12, cols - barW - 50))}
            </Text>{' '}
            <Text color="#34d399">{bar.done}</Text>
            <Text color={color}>{bar.current}</Text>
            <Text dimColor>{bar.left}</Text> <Text>{step}</Text>
            <Text dimColor> · {hud.elapsed}</Text>
          </Button>
          <Text> </Text>
          <Button key="hide" label="Hide" plain dimColor onPress={hide} />
        </Box>
        <Text>
          <Text dimColor>60s </Text>
          {strips.map((r, i) => (
            <Text key={`s${i}`} color={r.color}>
              {r.text}
            </Text>
          ))}
          <Text color="#f8fafc">▏</Text>
          <Text dimColor>now</Text>
        </Text>
      </Box>
    )
  })
}
