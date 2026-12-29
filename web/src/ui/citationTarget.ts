import type { BookCitation, Citation } from '../api/ask'
import type { Locator } from '../book/annotations'
import type { Chapter } from '../book/types'
import { citationFromHash, passageFromHash, validatePassage } from '../route/passage.ts'

function chapterPath(href: string): string {
  const path = href.split('#')[0]
  try { return decodeURIComponent(path).replace(/^(?:\.\/|\/)+/, '') } catch { return path }
}

function compact(text: string) {
  let value = ''
  const offsets: number[] = []
  for (let i = 0; i < text.length; i++) {
    if (/[\s\u00ad\u200b-\u200d\ufeff]/.test(text[i])) continue
    value += text[i]
    offsets.push(i)
  }
  return { value, offsets }
}

export function isSameBookCitation(citation: BookCitation, currentBookId?: string): boolean {
  return !currentBookId || !citation.bookId || citation.bookId === currentBookId
}

function findQuoteInChapter(target: Chapter, quotes: string[], preferredOffset: number): Locator & { chapter?: never } | { start: number; end: number } | null {
  const text = compact(target.blocks.map((block) => block.text).join('\n'))
  for (const quote of quotes) {
    let closest = -1
    let distance = Infinity
    for (let at = text.value.indexOf(quote); at !== -1; at = text.value.indexOf(quote, at + 1)) {
      const nextDistance = Math.abs(text.offsets[at] - preferredOffset)
      if (nextDistance < distance) { closest = at; distance = nextDistance }
    }
    if (closest !== -1) return { start: text.offsets[closest], end: text.offsets[closest + quote.length - 1] + 1 }
  }
  return null
}

/** The server omits image-only spine items and uses different whitespace from the reader. */
export function citationLocator(citation: Citation, chapters: Chapter[], currentBookId?: string): Locator | null {
  if (citation.kind === 'web') return null
  if (!isSameBookCitation(citation, currentBookId)) return null
  if (![citation.charStart, citation.charEnd].every(Number.isSafeInteger) || citation.charStart < 0 || citation.charEnd <= citation.charStart) return null
  const chapter = citation.chapterHref
    ? chapters.findIndex((item) => chapterPath(item.href) === chapterPath(citation.chapterHref!))
    : citation.chapterIndex
  if (citation.chapterHref && chapter < 0) return null

  const snippet = compact(citation.snippet).value
  const quotes = [snippet, snippet.slice(0, 64)].filter((s) => s.length >= 8)
  const target = chapters[chapter]
  if (target) {
    const found = findQuoteInChapter(target, quotes, citation.charStart)
    if (found) return { chapter, ...found }
  }

  // Fallback when chapterHref was absent and server chapterIndex shifted due to omitted image-only front matter.
  if (!citation.chapterHref && snippet.length >= 12) {
    const wantedTitle = citation.chapterTitle?.trim()
    const order = chapters
      .map((_, idx) => idx)
      .filter((idx) => idx !== chapter)
      .sort((a, b) => {
        const aMatch = wantedTitle && chapters[a].title?.trim() === wantedTitle ? 0 : 1
        const bMatch = wantedTitle && chapters[b].title?.trim() === wantedTitle ? 0 : 1
        return aMatch - bMatch || Math.abs(a - citation.chapterIndex) - Math.abs(b - citation.chapterIndex)
      })
    for (const idx of order) {
      const found = findQuoteInChapter(chapters[idx], quotes, citation.charStart)
      if (found) return { chapter: idx, ...found }
    }
  }

  if (!target) return null
  const start = Math.min(citation.charStart, Math.max(0, target.textLength - 1))
  return validatePassage({ chapter, start, end: Math.max(start + 1, citation.charEnd) }, chapters)
}

/** Resolve either a `#passage=` anchor or a `#cite=` cross-book citation hash against the loaded book. */
export function resolveHashLocator(hash: string, chapters: Chapter[]): Locator | null {
  const passage = passageFromHash(hash)
  if (passage) return validatePassage(passage, chapters)
  const cited = citationFromHash(hash)
  if (!cited) return null
  return citationLocator(
    { n: 1, chunkId: '', ordinal: 0, chapterTitle: null, score: 1, ...cited },
    chapters,
  )
}
