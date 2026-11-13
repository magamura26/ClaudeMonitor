// A small line diff: common prefix/suffix trimmed, LCS over the middle, unified hunks out.

type Op = { kind: ' ' | '-' | '+'; line: string; a: number; b: number }

// Past this many LCS cells the middle is shown as one replace block.
const MAX_CELLS = 4_000_000

function splitLines(text: string): string[] {
  if (text === '') return []
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  if (lines[lines.length - 1] === '') lines.pop()
  return lines
}

function diffOps(a: string[], b: string[]): Op[] {
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  let tail = 0
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++

  const ops: Op[] = []
  for (let i = 0; i < head; i++) ops.push({ kind: ' ', line: a[i]!, a: i, b: i })

  const am = a.slice(head, a.length - tail)
  const bm = b.slice(head, b.length - tail)
  if (am.length * bm.length > MAX_CELLS) {
    am.forEach((line, i) => ops.push({ kind: '-', line, a: head + i, b: head }))
    bm.forEach((line, j) => ops.push({ kind: '+', line, a: head + am.length, b: head + j }))
  } else {
    const n = am.length
    const m = bm.length
    const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1))
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        lcs[i]![j] = am[i] === bm[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!)
      }
    }
    let i = 0
    let j = 0
    while (i < n || j < m) {
      if (i < n && j < m && am[i] === bm[j]) {
        ops.push({ kind: ' ', line: am[i]!, a: head + i, b: head + j })
        i++
        j++
        // Removals before additions, as unified diffs show them.
      } else if (j < m && (i === n || lcs[i]![j + 1]! > lcs[i + 1]![j]!)) {
        ops.push({ kind: '+', line: bm[j]!, a: head + i, b: head + j })
        j++
      } else {
        ops.push({ kind: '-', line: am[i]!, a: head + i, b: head + j })
        i++
      }
    }
  }

  for (let k = 0; k < tail; k++) {
    const ai = a.length - tail + k
    const bi = b.length - tail + k
    ops.push({ kind: ' ', line: a[ai]!, a: ai, b: bi })
  }
  return ops
}

// Unified diff of `before` to `after` with `context` lines around each change; '' when equal.
export function unifiedDiff(before: string, after: string, path: string, context = 3): string {
  const ops = diffOps(splitLines(before), splitLines(after))
  const changed = ops.map((op, i) => (op.kind === ' ' ? -1 : i)).filter(i => i >= 0)
  if (changed.length === 0) return ''

  const hunks: string[] = []
  let k = 0
  while (k < changed.length) {
    const start = Math.max(0, changed[k]! - context)
    let end = Math.min(ops.length - 1, changed[k]! + context)
    while (k + 1 < changed.length && changed[k + 1]! - context <= end + 1) {
      k++
      end = Math.min(ops.length - 1, changed[k]! + context)
    }
    k++
    const slice = ops.slice(start, end + 1)
    const first = slice[0]!
    const aLen = slice.filter(op => op.kind !== '+').length
    const bLen = slice.filter(op => op.kind !== '-').length
    const aStart = aLen === 0 ? first.a : first.a + 1
    const bStart = bLen === 0 ? first.b : first.b + 1
    hunks.push(`@@ -${aStart},${aLen} +${bStart},${bLen} @@`)
    for (const op of slice) hunks.push(`${op.kind}${op.line}`)
  }
  return [`--- a/${path}`, `+++ b/${path}`, ...hunks].join('\n')
}
