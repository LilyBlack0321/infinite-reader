import type { Line, Word } from '../book/layout.ts'

const CJK_EDGE_RE = /[\u2e80-\u9fff\u3000-\u303f\uf900-\ufaff\uff00-\uffef]/

/** Join wrapped layout lines into a clean single-paragraph preview excerpt. */
export function formatEdgeExcerpt(lines: readonly Pick<Line, 'words'>[] | undefined, maxLines = 6): string {
  if (!lines?.length) return ''
  let out = ''
  let prevWord: Word | undefined
  for (const line of lines.slice(0, maxLines)) {
    const words = line.words.filter((w) => w.s >= 0 || w.text.trim().length > 0)
    const chunk = words.map((w) => w.text + (w.space ? ' ' : '')).join('').trim()
    if (!chunk) continue
    if (out) {
      const firstWord = words[0]
      const hadSourceSpace = Boolean(prevWord && prevWord.s >= 0 && prevWord.e > prevWord.s + prevWord.text.length)
      const prevCh = out[out.length - 1]
      const nextCh = chunk[0]
      const hyphenWrap = !hadSourceSpace && Boolean(prevWord && firstWord && prevWord.e === firstWord.s && /[-–—/]$/.test(out))
      const cjkBoundary = !hadSourceSpace && (CJK_EDGE_RE.test(prevCh) || CJK_EDGE_RE.test(nextCh))
      if (!hyphenWrap && !cjkBoundary) out += ' '
    }
    out += chunk
    prevWord = words[words.length - 1]
  }
  return out
}
