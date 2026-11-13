import { atom, read, update } from 'claude-code'
import type { EngineInterface, RenderInput } from 'claude-code'

import type { DeckBaseline, DeckFile } from '../../types'
import { unifiedDiff } from '../core/linediff'
import { rowText } from '../core/style'
import type { Density } from '../core/style'
import { buildTree, relPath } from '../core/tree'

const files = atom({ plugin: 'agentdeck', key: 'files' } as const, {} as Record<string, DeckFile>)
const treeFilter = atom({ plugin: 'agentdeck', key: 'treeFilter' } as const, 'all' as 'all' | 'modified')
const baselines = atom({ plugin: 'agentdeck', key: 'baselines' } as const, {} as Record<string, DeckBaseline>)
const diffPath = atom({ plugin: 'agentdeck', key: 'diffPath' } as const, null as string | null)

const MARK: Record<DeckFile['op'], string> = { read: 'R', write: 'M', search: 'S' }
const MARK_COLOR: Record<DeckFile['op'], 'subtle' | 'warning' | 'suggestion'> = { read: 'subtle', write: 'warning', search: 'suggestion' }
const MAX_ROWS = 500

let cwd = ''

// Called from register's one session.start hook: the engine takes one unmatched session.start hook per module.
export async function fileTreeStart($: EngineInterface) {
  cwd = await $.session.cwd()
}

async function sessionDiff($: EngineInterface, path: string, base: DeckBaseline | undefined): Promise<string> {
  if (base === undefined) return 'No baseline: the file was changed before agentdeck loaded.'
  if (base.isTooLarge) return 'File over 512 KB when first changed: no diff kept.'
  let now = ''
  try {
    now = (await $.fs.exists(path)) ? await $.fs.read(path) : ''
  } catch {
    return 'Could not read the file now.'
  }
  return unifiedDiff(base.isNew ? '' : (base.text ?? ''), now, relPath(path, cwd))
}

// The Files tab of the Deck pane: files read, changed and searched, a changed one's diff on press.
export async function filesBody($: EngineInterface, e: RenderInput<'Pane'>, density: Density, hasDiff: boolean) {
  const { Box, Button, Code, Text } = $.ui.resolve(e)
  const t = rowText(e.surface, density)
  const all = await read($, files)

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
  const shown = filter === 'modified' ? list.filter(f => f.op === 'write') : list
  const rows = buildTree(shown, cwd).slice(0, MAX_ROWS)
  const modified = list.filter(f => f.op === 'write').length

  return (
    <Box flexDirection="column">
      <Box flexDirection="row" gap={1}>
        <Button key="all" label="all" hotkey="a" variant={filter === 'all' ? 'primary' : undefined} onPress={() => update($, treeFilter, () => 'all')} />
        <Button key="modified" label="modified" hotkey="m" variant={filter === 'modified' ? 'primary' : undefined} onPress={() => update($, treeFilter, () => 'modified')} />
        <Button key="clear" label="clear" hotkey="c" onPress={() => update($, files, () => ({}))} />
        <Text dimColor {...t}>
          {list.length} files, {modified} modified
        </Text>
      </Box>
      {rows.length === 0 && <Text dimColor>{filter === 'modified' ? 'No files changed yet.' : 'No files touched yet.'}</Text>}
      {rows.map(row => {
        const indent = '  '.repeat(row.depth)
        const file = row.file
        if (file === undefined) {
          return (
            <Text key={`d:${row.rel}`} dimColor {...t}>
              {indent}
              {row.name}
            </Text>
          )
        }
        const isActive = file.state === 'active'
        const opensDiff = hasDiff && file.op === 'write'
        const press = opensDiff ? () => update($, diffPath, () => file.path) : () => $.prompt.fill({ text: `@${row.rel} `, mode: 'insert' })
        return (
          <Button key={`f:${row.rel}`} plain onPress={press}>
            {indent}
            <Text color={isActive ? 'claude' : MARK_COLOR[file.op]} bold={isActive} {...t}>
              {MARK[file.op]}
            </Text>{' '}
            <Text color={isActive ? 'claude' : undefined} dimColor={!isActive && file.op !== 'write'} {...t}>
              {row.name}
            </Text>
            {file.agentId !== undefined && (
              <Text dimColor {...t}>
                {' '}
                [{file.agentId.slice(0, 6)}]
              </Text>
            )}
          </Button>
        )
      })}
    </Box>
  )
}
