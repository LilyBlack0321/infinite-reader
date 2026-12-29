import type { Paginated } from '../book/layout.ts'
import type { ParsedBook } from '../book/types.ts'
import { blocksFor } from './novel.ts'

/** Extend in the direction of travel before the stack runs out. The other
 * side keeps enough pages for reversing, including the entire current spread.
 * Bounds use actual pages, so a single long chapter doesn't cause a stall. */
export function planReadAhead(pag: Paginated, turned: number, dir: 1 | -1) {
  const range = pag.chapterWindow
  if (!range || !pag.novelIndex) return
  const { parts } = pag.novelIndex.novel
  const { pages, chapterFirstPage, config } = pag
  const right = turned * (config.singlePage ? 1 : 2)
  const left = config.singlePage ? right : right - 1
  const end = pages.length - (pages.at(-1)?.special === 'blank' ? 2 : 1)
  let { first, last } = range
  // Leave two full six-sheet bursts to prepare the continuation.
  const lead = config.singlePage ? 18 : 24
  if (dir === 1 ? last + 1 === parts.length || end - right > lead
    : first === 0 || left - chapterFirstPage[first] > lead) return

  let chars = 0
  for (let added = 0; added < 16 && chars < 12000; added++) {
    const chapter = dir === 1 ? last + 1 : first - 1
    const part = parts[chapter]
    if (!part) break
    if (dir === 1) last = chapter
    else first = chapter
    chars += part.body.length + part.title.length
  }
  if (dir === 1) {
    while (first < range.last && chapterFirstPage[first + 1] <= left - 36) first++
  } else {
    while (last > range.first && chapterFirstPage[last] > right + 36) last--
  }
  const anchor = Math.max(first, range.first)
  return { first, last, anchor, parity: chapterFirstPage[anchor] % 2 }
}

export function extendNovel(book: ParsedBook, plan: NonNullable<ReturnType<typeof planReadAhead>>): ParsedBook {
  const { novel, first: oldFirst, last: oldLast } = book.textWindow!
  const { first, last, anchor, parity } = plan
  const chapters = book.chapters.slice()
  for (let i = Math.min(first, oldFirst); i <= Math.max(last, oldLast); i++) {
    if (i < first || i > last) chapters[i] = { ...chapters[i], blocks: [] }
    else if (i < oldFirst || i > oldLast) chapters[i] = { ...chapters[i], blocks: blocksFor(novel.parts[i]) }
  }
  // Keep every overlapping page on its original side, even when an odd
  // number of pages is added or removed at the beginning of the window.
  return { ...book, chapters, textWindow: { novel, first, last,
    join: { chapter: anchor, edge: 'first', direction: parity ? 1 : -1 } } }
}
