import type { MonitorFile } from '../../types'

export type TreeRow = { depth: number; name: string; rel: string; file?: MonitorFile }

type Node = { dirs: Map<string, Node>; files: Map<string, MonitorFile> }

const blank = (): Node => ({ dirs: new Map(), files: new Map() })

// Path relative to the session folder; paths outside it go under external/.
export function relPath(path: string, cwd: string): string {
  const root = cwd.replace(/\\/g, '/').replace(/\/+$/, '')
  const isWindows = /^[A-Za-z]:\//.test(root)
  const same = (a: string, b: string) => (isWindows ? a.toLowerCase() === b.toLowerCase() : a === b)
  if (root !== '' && same(path.slice(0, root.length + 1), `${root}/`)) return path.slice(root.length + 1)
  return `external/${path.replace(/^([A-Za-z]):/, '$1').replace(/^\/+/, '')}`
}

export function buildTree(files: readonly MonitorFile[], cwd: string): TreeRow[] {
  const root = blank()
  for (const file of files) {
    const parts = relPath(file.path, cwd).split('/').filter(Boolean)
    const leaf = parts.pop()
    if (leaf === undefined) continue
    let node = root
    for (const part of parts) {
      let child = node.dirs.get(part)
      if (child === undefined) node.dirs.set(part, (child = blank()))
      node = child
    }
    node.files.set(leaf, file)
  }

  const rows: TreeRow[] = []
  const walk = (node: Node, depth: number, prefix: string) => {
    for (const [name, dir] of [...node.dirs].sort(([a], [b]) => a.localeCompare(b))) {
      // Collapse single-child directory chains into one row: src/ui/
      let label = name
      let inner = dir
      while (inner.files.size === 0 && inner.dirs.size === 1) {
        const [only, next] = [...inner.dirs][0]!
        label = `${label}/${only}`
        inner = next
      }
      rows.push({ depth, name: `${label}/`, rel: `${prefix}${label}` })
      walk(inner, depth + 1, `${prefix}${label}/`)
    }
    for (const [name, file] of [...node.files].sort(([a], [b]) => a.localeCompare(b))) {
      rows.push({ depth, name, rel: `${prefix}${name}`, file })
    }
  }
  walk(root, 0, '')
  return rows
}
