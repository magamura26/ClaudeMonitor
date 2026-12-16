import { atom, read, update } from 'claude-code'
import type { EngineInterface, RenderInput } from 'claude-code'

import type { MonitorBaseline, MonitorFile } from '../../types'
import { unifiedDiff } from '../core/linediff'
import { fmtAge, rowText } from '../core/style'
import type { Density } from '../core/style'
import { relPath } from '../core/tree'
import { kit } from './kit'

const files = atom({ plugin: 'definitive-monitor-lite', key: 'files' } as const, {} as Record<string, MonitorFile>)
const treeFilter = atom({ plugin: 'definitive-monitor-lite', key: 'treeFilter' } as const, 'all' as 'all' | 'modified')
const baselines = atom({ plugin: 'definitive-monitor-lite', key: 'baselines' } as const, {} as Record<string, MonitorBaseline>)
const diffPath = atom({ plugin: 'definitive-monitor-lite', key: 'diffPath' } as const, null as string | null)

const MARK: Record<MonitorFile['op'], string> = { read: 'R', write: 'M', search: 'S' }
const FLAG: Record<MonitorFile['op'], string> = { read: '○', write: '●', search: '⌕' }
const FLAG_COLOR: Record<MonitorFile['op'], string> = { read: '#60a5fa', write: '#fbbf24', search: '#22d3ee' }
const MAX_ROWS = 500

let cwd = ''

// Called from register's one session.start hook: the engine takes one unmatched session.start hook per module.
export async function fileTreeStart($: EngineInterface) {
  cwd = await $.session.cwd()
}

async function sessionDiff($: EngineInterface, path: string, base: MonitorBaseline | undefined): Promise<string> {
  if (base === undefined) return 'No baseline: the file was changed before Definitive Claude Monitor loaded.'
  if (base.isTooLarge) return 'File over 512 KB when first changed: no diff kept.'
  let now = ''
  try {
    now = (await $.fs.exists(path)) ? await $.fs.read(path) : ''
  } catch {
    return 'Could not read the file now.'
  }
  return unifiedDiff(base.isNew ? '' : (base.text ?? ''), now, relPath(path, cwd))
}

// The Files tab of the Monitor pane: files read, changed and searched, a changed one's diff on press.
export async function filesBody($: EngineInterface, e: RenderInput<'Pane'>, density: Density, hasDiff: boolean) {
  const { Box, Button, Code, Text } = $.ui.resolve(e)
  const t = rowText(e.surface, density)
  const all = await read($, files)
  const now = await $.clock.now()

  const open = hasDiff ? await read($, diffPath) : null
  if (open !== null) {
    // `files` was read above, so a later edit of this file redraws the diff.
    const base = (await read($, baselines))[open]
    const diff = await sessionDiff($, open, base)
    return (
      <Box flexDirection="column">
        <Box flexDirection="row" gap={1}>
          <Button key="back" label="back" hotkey="b" onPress={() => update($, diffPath, () => null)} />
          <Text bold {...t}>
            {relPath(open, cwd)}
          </Text>
          <Text dimColor {...t}>
            {base?.isNew ? 'new file' : 'since first change'}
          </Text>
        </Box>
        {diff === '' && <Text dimColor>No changes against the baseline.</Text>}
        {diff.startsWith('--- ') ? <Code source={diff} format="diff" /> : diff !== '' && <Text dimColor>{diff}</Text>}
      </Box>
    )
  }

  const list = Object.values(all)
  const filter = await read($, treeFilter)
  const shown = (filter === 'modified' ? list.filter(f => f.op === 'write') : list)
    // Changed files first, then the most recently touched.
    .sort((a, b) => (a.op === 'write' ? 0 : 1) - (b.op === 'write' ? 0 : 1) || b.lastAt - a.lastAt)
    .slice(0, MAX_ROWS)
  const modified = list.filter(f => f.op === 'write').length
  const k = kit($.ui.resolve(e), e.surface, t)
  const wide = e.props.bodyColumns >= 70

  return (
    <Box flexDirection="column" gap={1}>
      {k.toolbar(
        'files',
        [
          { key: 'all', label: 'All', hotkey: 'a', isOn: filter === 'all', onPress: () => update($, treeFilter, () => 'all') },
          { key: 'modified', label: 'Modified', hotkey: 'm', isOn: filter === 'modified', onPress: () => update($, treeFilter, () => 'modified') },
          { key: 'clear', label: 'Clear', hotkey: 'c', onPress: () => update($, files, () => ({})) },
        ],
        `${list.length} files, ${modified} modified`,
      )}
      {k.grid({
        key: 'files',
        empty: filter === 'modified' ? 'No files changed yet.' : 'No files touched yet.',
        cols: [
          { key: 'flag', label: '', width: 3 },
          { key: 'name', label: 'file', grow: true },
          ...(wide ? [{ key: 'dir', label: 'folder', grow: true }] : []),
          { key: 'n', label: '×', width: 4, align: 'right' as const },
          { key: 'age', label: 'last', width: 6, align: 'right' as const },
        ],
        rows: shown.map(file => {
          const rel = relPath(file.path, cwd)
          const cut = Math.max(rel.lastIndexOf('/'), rel.lastIndexOf('\\'))
          const name = rel.slice(cut + 1)
          const dir = cut >= 0 ? rel.slice(0, cut) : '.'
          const isActive = file.state === 'active'
          const opensDiff = hasDiff && file.op === 'write'
          return {
            key: file.path,
            cells: {
              flag: { text: `${FLAG[file.op]} ${MARK[file.op]}`, color: isActive ? '#d97757' : FLAG_COLOR[file.op], bold: true },
              name: { text: name, bold: file.op === 'write', color: isActive ? '#d97757' : undefined, dim: !isActive && file.op !== 'write' },
              dir: { text: dir, dim: true, mono: true },
              n: { text: String(file.count), dim: true },
              age: { text: fmtAge(now - file.lastAt), dim: true },
            },
            action: opensDiff
              ? { label: 'diff', onPress: () => update($, diffPath, () => file.path) }
              : { label: '@', onPress: () => $.prompt.fill({ text: `@${rel} `, mode: 'insert' }) },
          }
        }),
      })}
      <Text dimColor size="footnote">
        M modified · R read · S searched · diff shows a changed file since its first change · @ adds a file to the prompt
      </Text>
    </Box>
  )
}
