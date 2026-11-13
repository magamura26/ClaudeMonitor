import { atom, read } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { BandLayout } from '../../types'
import type { Switches } from './switches'
import { bandSvg, cardSvg } from './timeline'
import type { Live } from './live'

// The layout the person picked with the band's toggle; null follows the option.
export const bandLayout = atom({ plugin: 'agentdeck', key: 'bandLayout' } as const, null as BandLayout | null)

// Below this width the wide row gets cramped, so auto draws the card.
const COMPACT_BELOW = 640
// The card stays square-ish: wider than this it only adds empty track.
const CARD_MAX = 520

export async function layoutMode($: EngineInterface, s: Switches): Promise<BandLayout> {
  return (await read($, bandLayout)) ?? s.bandLayout
}

export const isCompact = (mode: BandLayout, widthPx: number) => mode === 'compact' || (mode === 'auto' && widthPx < COMPACT_BELOW)

// The activity drawing for a width: the wide row or the three-row card.
export function activitySvg(live: Live, mode: BandLayout, widthPx: number, wideHeight = 64, windowMs = 60_000): { source: string; compact: boolean } {
  if (isCompact(mode, widthPx)) return { source: cardSvg(live.hud, live.lanes, live.now, Math.min(CARD_MAX, widthPx), windowMs), compact: true }
  return { source: bandSvg(live.hud, live.lanes, live.now, widthPx, wideHeight, windowMs), compact: false }
}
