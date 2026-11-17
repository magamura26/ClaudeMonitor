import { atom, read } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { BandLayout } from '../../types'
import type { Switches } from './switches'
import { activitySig, bandSvg, cardSvg, HOLD_MS, steady } from './timeline'
import type { Motion } from './timeline'
import type { Live } from './live'

// The layout the person picked with the band's toggle; null follows the option.
export const bandLayout = atom({ plugin: 'agentdeck', key: 'bandLayout' } as const, null as BandLayout | null)
// The pane's own pick, apart from the band's: the chat can stay compact while the pane is wide.
export const paneLayout = atom({ plugin: 'agentdeck', key: 'paneLayout' } as const, null as BandLayout | null)

// Below this width the wide row gets cramped, so auto draws the card.
const COMPACT_BELOW = 640
// The card stays square-ish: wider than this it only adds empty track.
const CARD_MAX = 520

export async function layoutMode($: EngineInterface, s: Switches, where: 'band' | 'pane' = 'band'): Promise<BandLayout> {
  if (where === 'pane') return (await read($, paneLayout)) ?? s.paneLayout
  return (await read($, bandLayout)) ?? s.bandLayout
}

export const isCompact = (mode: BandLayout, widthPx: number) => mode === 'compact' || (mode === 'auto' && widthPx < COMPACT_BELOW)

// The activity drawing for a width: the wide row or the three-row card.
// `fill` (the pane): the card takes the whole width instead of staying square-ish.
// `slot` names the place it is drawn in: given one, the drawing stays the same string until what it shows changes,
// so the surface does not swap it (and blink) at every redraw. With motion off nothing moves by itself, so it is drawn each time.
export function activitySvg(live: Live, mode: BandLayout, widthPx: number, wideHeight = 64, windowMs = 60_000, fill = false, motion: Motion = 'full', slot?: string): { source: string; compact: boolean } {
  const compact = isCompact(mode, widthPx)
  const make = () =>
    compact ? cardSvg(live.hud, live.lanes, live.now, fill ? widthPx : Math.min(CARD_MAX, widthPx), windowMs, motion) : bandSvg(live.hud, live.lanes, live.now, widthPx, wideHeight, windowMs, motion)
  if (slot === undefined || motion === 'off') return { source: make(), compact }
  const sig = `${compact}|${Math.round(widthPx)}|${wideHeight}|${windowMs}|${fill}|${motion}|${activitySig(live.hud, live.lanes, live.now, windowMs)}`
  return { source: steady(slot, sig, live.now, HOLD_MS, make), compact }
}

// Drops the root's fixed size and keeps its viewBox, so the drawing stretches to its slot's width.
export const fluid = (svg: string) => svg.replace(/^<svg([^>]*?) width="[\d.]+" height="[\d.]+"/, '<svg$1 width="100%" preserveAspectRatio="xMidYMid meet"')
