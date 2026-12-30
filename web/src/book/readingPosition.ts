import type { LayoutConfig, Paginated } from './layout'
import { DEFAULT_BODY_WEIGHT } from './fontCatalog.ts'
import type { DesktopView } from './types'

export function textLayoutKey({ fontSize, fontWeight = DEFAULT_BODY_WEIGHT, quoteFamily, quoteWeight = DEFAULT_BODY_WEIGHT, lineHeight, paragraphGap, pageH }: LayoutConfig) {
  const key = [fontSize, lineHeight, paragraphGap ?? 0].join('/')
  const size = pageH === 920 ? key : key + '/' + pageH
  const body = fontWeight === DEFAULT_BODY_WEIGHT ? size : size + '/w' + fontWeight
  return quoteFamily && quoteWeight !== DEFAULT_BODY_WEIGHT ? body + '/q' + quoteWeight : body
}

export interface ReadingPosition { leaf: number; chapter: number; start: number; title?: boolean }

/** Device-local precision, accepted only while the existing cloud progress still agrees. */
export function restoreReadingPosition(value: unknown, leaf: number, pag: Paginated): number | null {
  if (!value || typeof value !== 'object') return null
  const p = value as ReadingPosition
  if (p.leaf !== leaf || !Number.isInteger(p.chapter) || !Number.isInteger(p.start) || p.chapter < 0 || p.start < 0) return null
  if (p.title === true) return 0
  if (!pag.pages.some(page => !page.special && page.chapter === p.chapter && page.start <= p.start && page.end >= p.start)) return null
  return pag.pageForOffset(p.chapter, p.start)
}

export function phonePositionKey(scope: string, book: string) { return `ir:phone-position:${scope}:${book}` }
export function desktopPositionKey(scope: string, book: string) { return `ir:desktop-position:${scope}:${book}` }
export function desktopViewKey(scope: string, book: string) { return `ir:desktop-view:${scope}:${book}` }

export function desktopViewOf(value: unknown): DesktopView | undefined {
  if (!value || typeof value !== 'object') return
  const { x, y, zoom } = value as DesktopView
  if (![x, y, zoom].every(Number.isFinite) || zoom < 0.12 || zoom > 7) return
  return { x, y, zoom }
}

export function readDesktopView(scope: string, book: string) {
  try { return desktopViewOf(JSON.parse(localStorage.getItem(desktopViewKey(scope, book)) ?? 'null')) }
  catch { return undefined }
}
