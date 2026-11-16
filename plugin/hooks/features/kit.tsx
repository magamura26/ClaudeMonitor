// Definitive Claude Monitor's interface kit: one look for every tab. Section labels, notices, toolbars and a data grid,
// drawn with the surface's own elements so the terminal and the desktop both get them.
import type { BoxProps, ButtonProps, ElementConstructor, RenderSurface, TextProps } from 'claude-code'

export type Ui = { Box: ElementConstructor<BoxProps>; Text: ElementConstructor<TextProps>; Button: ElementConstructor<ButtonProps> }

export const INK = {
  label: '#8b97ab',
  head: '#1e2430',
  zebra: '#141922',
  notice: '#9aa6b8',
  warn: '#fbbf24',
}

export type Kit = ReturnType<typeof kit>

export function kit(ui: Ui, surface: RenderSurface, rowText: Partial<TextProps>) {
  const { Box, Text, Button } = ui
  const isGraphic = surface !== 'terminal'

  // A permanent heading over a block: small capitals, muted, with an optional count beside it.
  const label = (title: string, extra?: string) => (
    <Box key={`h:${title}`} flexDirection="row" gap={1} marginTop={1}>
      <Text bold color={INK.label} size="caption" weight="semibold">
        {title.toUpperCase()}
      </Text>
      {extra !== undefined && (
        <Text dimColor size="caption">
          {extra}
        </Text>
      )}
    </Box>
  )

  // A passing message (empty list, hint, warning): framed, muted, never mistaken for data.
  const notice = (key: string, text: string, tone: 'info' | 'warn' = 'info') => (
    <Box key={`n:${key}`} borderStyle="round" borderColor={tone === 'warn' ? INK.warn : undefined} borderDimColor={tone !== 'warn'} paddingX={1}>
      <Text color={tone === 'warn' ? INK.warn : INK.notice} italic size="footnote">
        {tone === 'warn' ? '⚠ ' : 'ⓘ '}
        {text}
      </Text>
    </Box>
  )

  // A row of standard buttons: the chosen one primary, the rest secondary; a hint may trail.
  type Tool = { key: string; label: string; isOn?: boolean; hotkey?: string; onPress: () => unknown }
  const toolbar = (key: string, tools: readonly Tool[], hint?: string) => (
    <Box key={`tb:${key}`} flexDirection="row" gap={1} flexWrap="wrap" alignItems="center">
      {tools.map(x => (
        <Button key={x.key} label={x.label} hotkey={x.hotkey} variant={x.isOn ? 'primary' : 'secondary'} onPress={() => void x.onPress()} />
      ))}
      {hint !== undefined && (
        <Text dimColor size="footnote">
          {hint}
        </Text>
      )}
    </Box>
  )

  return { label, notice, toolbar, grid: (spec: GridSpec) => grid(ui, isGraphic, rowText, spec) }
}

export type Col = { key: string; label: string; width?: number; grow?: boolean; align?: 'left' | 'right' }
export type Cell = { text: string; color?: string; dim?: boolean; bold?: boolean; mono?: boolean }
export type Row = { key: string; cells: Record<string, Cell>; action?: { label: string; onPress: () => unknown } }
export type GridSpec = { key: string; cols: readonly Col[]; rows: readonly Row[]; wrap?: boolean; empty?: string }

// A data grid: a header, zebra rows, fixed columns and one or more that take the rest, cut or wrapped.
function grid(ui: Ui, isGraphic: boolean, t: Partial<TextProps>, spec: GridSpec) {
  const { Box, Text, Button } = ui
  const hasAction = spec.rows.some(r => r.action !== undefined)
  const cell = (rowKey: string, col: Col, c: Cell | undefined, isHead: boolean) => (
    <Box
      key={`${rowKey}:${col.key}`}
      width={col.grow ? undefined : col.width}
      flexGrow={col.grow ? 1 : 0}
      flexShrink={col.grow ? 1 : 0}
      minWidth={col.grow ? 8 : undefined}
      justifyContent={col.align === 'right' ? 'flex-end' : 'flex-start'}
    >
      <Text
        {...t}
        color={isHead ? INK.label : c?.color}
        dimColor={!isHead && c?.dim}
        bold={isHead || c?.bold}
        size={isHead ? 'caption' : t.size}
        mono={!isHead && (c?.mono ?? t.mono)}
        wrap={col.grow ? (spec.wrap ? 'wrap' : 'truncate-end') : 'truncate-end'}
      >
        {isHead ? col.label.toUpperCase() : (c?.text ?? '')}
      </Text>
    </Box>
  )
  return (
    <Box key={`g:${spec.key}`} flexDirection="column" borderStyle="round" borderDimColor>
      <Box key="head" flexDirection="row" gap={1} paddingX={1} backgroundColor={isGraphic ? INK.head : undefined}>
        {spec.cols.map(c => cell('head', c, undefined, true))}
        {hasAction && <Box key="head:act" width={4} />}
      </Box>
      {spec.rows.length === 0 && (
        <Box key="empty" paddingX={1}>
          <Text dimColor italic size="footnote">
            {spec.empty ?? 'Nothing here yet.'}
          </Text>
        </Box>
      )}
      {spec.rows.map((r, i) => (
        <Box key={`r:${r.key}`} flexDirection="row" gap={1} paddingX={1} alignItems="flex-start" backgroundColor={isGraphic && i % 2 === 1 ? INK.zebra : undefined}>
          {spec.cols.map(c => cell(r.key, c, r.cells[c.key], false))}
          {hasAction && (
            <Box key={`${r.key}:act`} width={4} justifyContent="flex-end">
              {r.action !== undefined && <Button key={`a:${r.key}`} label={r.action.label} plain dimColor onPress={() => void r.action!.onPress()} />}
            </Box>
          )}
        </Box>
      ))}
    </Box>
  )
}

// The root's size, read off its markup, so the drawing gets exactly that box.
export function svgSize(svg: string): { width: number; height: number } | undefined {
  const m = /^<svg[^>]*?\swidth="([\d.]+)"[^>]*?\sheight="([\d.]+)"/.exec(svg)
  return m === null ? undefined : { width: Number(m[1]), height: Number(m[2]) }
}
