import { t } from '../i18n/runtime.ts'
import type { Paginated } from './layout.ts'
import type { Block, Chapter, ParsedBook } from './types.ts'

export const MIME = 'application/vnd.infinite-reader.txt+json'
export type Part = { index: number; title: string; body: string }
export type Novel = { version: 1; name: string; author: string; parts: Part[] }
export type WindowJoin = { chapter: number; edge: 'first' | 'last'; direction: 1 | -1 }
export type WindowedBook = { novel: Novel; first: number; last: number; join?: WindowJoin }

/** A TOC destination can be the right page. Saving the left page on every
 * open would walk backwards whenever the window changes spread parity. */
export function visiblePosition(pag: Paginated, visible: number[], anchor?: { chapter: number; start: number } | null) {
  if (anchor && pag.chapterFirstPage[anchor.chapter] !== undefined &&
      visible.includes(pag.pageForOffset(anchor.chapter, anchor.start))) {
    return { chapter: anchor.chapter, start: anchor.start }
  }
  const first = visible.map(i => pag.pages[i]).find(p => p && !p.special && !p.blank &&
    p.lines.some(line => line.words.some(word => word.s >= 0)))
  return first && { chapter: first.chapter, start: first.start }
}

export function blocksFor(part: Part): Block[] {
  let start = 0
  return [part.title, ...(part.body ? part.body.split('\n') : [])].map((text, i) => {
    // Layout skips leading whitespace visually. Keep it in the source
    // coordinates and enable the reader's paragraph indent when present.
    const block: Block = { kind: i ? 'p' : 'h1', text, start, runs: [{ text }], noIndent: !/^\s/.test(text) }
    start += text.length + 1
    return block
  })
}

// A short turn uses the three sheets already painted on either side.
export const NOVEL_EDGE_FAN = 3
export type NovelTurn = { direction: 1 | -1; count: number }

// Keep the full TOC, but start the working set at the requested chapter
// instead of paginating a large, fixed batch before showing its first page.
// A backwards boundary needs the extra pages on the other side.
export function parseNovel(novel: Novel, focus: number, join?: WindowJoin, previous?: ParsedBook,
  turn?: NovelTurn & { counts?: Uint32Array }): ParsedBook {
  const { name, author, parts } = novel
  if (novel.version !== 1 || !parts[focus]) throw Error(t('本地书籍损坏，请重新导入'))
  let first = 0, last = parts.length - 1
  if (parts.length > 32 || parts.reduce((n, p) => n + p.body.length + p.title.length, 0) > 32000) {
    const dir = join?.direction ?? 1
    let end = focus, size = parts[focus].body.length
    while (Math.abs(end - focus) < 11 && parts[end + dir]) {
      const next = parts[end + dir]
      size += next.body.length + next.title.length
      if (size > 6000) break
      end += dir
    }
    // Both sides need a real facing page, even at a chapter boundary.
    first = Math.max(0, Math.min(end, focus) - 1)
    last = Math.min(parts.length - 1, Math.max(end, focus) + 1)
    if (turn) {
      // Leave a resting face underneath the moving sheets, even for
      // one-page chapters. Leave ordinary seeks and read-ahead unchanged.
      let faces = 0, extra = 0
      for (let i = focus - turn.direction; parts[i] && faces < 2 * turn.count + 1; i -= turn.direction) {
        if (i < first || i > last) {
          extra += parts[i].body.length
          if (extra > 6000) break
        }
        first = Math.min(first, i)
        last = Math.max(last, i)
        faces += turn.counts?.[i] || 1
      }
    }
  }
  // Reuse the catalogue only within this open book, never after reimport.
  // Drop departed blocks without mutating the old on-screen snapshot.
  const prior = previous?.textWindow?.novel === novel ? previous : undefined
  const chapters: Chapter[] = prior ? prior.chapters.slice() : parts.map(part => ({
    index: part.index, title: part.title, href: 'txt/' + part.index, blocks: [],
    textLength: part.title.length + (part.body ? part.body.length + 1 : 0),
  }))
  if (prior?.textWindow) for (let i = prior.textWindow.first; i <= prior.textWindow.last; i++) {
    if (i < first || i > last) chapters[i] = { ...chapters[i], blocks: [] }
  }
  for (let i = first; i <= last; i++) {
    if (!chapters[i].blocks.length) chapters[i] = { ...chapters[i], blocks: blocksFor(parts[i]) }
  }
  return {
    meta: { title: name, author, language: 'zh-CN', format: 'txt' },
    chapters, toc: prior?.toc ?? parts.map(({ index, title }) => ({ chapter: index, title, level: 0 })),
    textWindow: { novel, first, last, join }, getImage: async () => null,
  }
}

/** Map a point across the exposed stack to the whole novel, even outside the
 * paginated window. The nearest hidden page bounds each side of the spread. */
export function novelEdgeTarget(novel: Novel, direction: 1 | -1, fraction: number,
  nearest: { chapter: number; start: number; end: number }) {
  const { parts } = novel
  const length = (part: Part) => part.title.length + (part.body ? 1 + part.body.length : 0)
  const part = parts[nearest.chapter]
  const limit = direction < 0 ? Math.max(nearest.start, nearest.end - 1) : nearest.start
  const boundary = nearest.chapter + Math.min(limit, length(part) - 1) / Math.max(1, length(part))
  const at = direction < 0 ? fraction * boundary : boundary + fraction * (parts.length - boundary)
  const chapter = Math.min(parts.length - 1, Math.floor(at))
  const target = parts[chapter]
  let start = Math.min(Math.max(0, length(target) - 1), Math.floor((at - chapter) * length(target) + 1e-7))
  const inBody = start - target.title.length - 1
  if (inBody > 0 && /[\uDC00-\uDFFF]/.test(target.body[inBody])) start--
  return { chapter, start, percent: Math.round(100 * at / parts.length) }
}

// Only replace the window if the next spread would expose the artificial
// endpapers. If one page remains, include it in the incoming spread.
export function windowTurn(book: WindowedBook, firstPage: number, lastPage: number,
  turned: number, single: boolean, direction: 1 | -1): WindowJoin | undefined {
  const { first, last, novel } = book
  if (direction > 0 && last + 1 < novel.parts.length) {
    const next = single ? turned + 1 : 2 * turned + 1
    if (!single && next === lastPage) return { chapter: last, edge: 'last', direction }
    if (next > lastPage) return { chapter: last + 1, edge: 'first', direction }
  }
  if (direction < 0 && first > 0) {
    const prev = single ? turned - 1 : 2 * turned - 2
    if (!single && prev === firstPage) return { chapter: first, edge: 'first', direction }
    if (prev < firstPage) return { chapter: first - 1, edge: 'last', direction }
  }
}
