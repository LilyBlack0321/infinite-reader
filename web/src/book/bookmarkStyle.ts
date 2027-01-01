import { BOOKMARK_DESIGNS, DEFAULT_BOOKMARK_DESIGN } from './bookmark.ts'

export const shapes = ['rounded', 'rectangle', 'oval', 'tail', 'ribbon'] as const
export interface BookmarkStyle {
  shape: typeof shapes[number]
  width: number
  height: number
  radius: number
  opacity: number
  overText: number | null
  border: boolean
  fit: boolean
}

export function bookmarkStyle(raw?: Partial<BookmarkStyle>): BookmarkStyle {
  const percent = (n: unknown, fallback: number, min = 0, max = 100) =>
    typeof n === 'number' && Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : fallback
  return {
    shape: raw?.shape && shapes.includes(raw.shape) ? raw.shape : 'rounded',
    width: percent(raw?.width, 100, 45, 135),
    height: percent(raw?.height, 100, 60, 140),
    radius: percent(raw?.radius, 4, 0, 50),
    opacity: percent(raw?.opacity, 100, 10),
    overText: raw?.overText == null ? null : percent(raw.overText, 15),
    border: raw?.border !== false,
    fit: raw?.fit === true,
  }
}

export function styledDesign(style: BookmarkStyle) {
  const d = BOOKMARK_DESIGNS[DEFAULT_BOOKMARK_DESIGN]
  const scale = style.height / 100
  return {
    ...d, width: d.width * (style.width / 100), height: d.height * scale,
    peekHead: d.peekHead * scale, peekFore: d.peekFore * scale, hoverSlide: d.hoverSlide * scale,
  }
}

export function cardRadius(style: BookmarkStyle) {
  if (style.shape !== 'rounded') return 0
  const { width, height } = styledDesign(style)
  return Math.min(width, height) * (style.radius === 4 ? 0.075 / 2.08 : style.radius / 100)
}

// Outline in normalized top-left coordinates, shared by the physical card and its preview.
export function cardPolygon(shape: BookmarkStyle['shape']): [number, number][] | null {
  if (shape === 'tail') return [[0, 0], [1, 0], [1, 1], [0.5, 0.83], [0, 1]]
  if (shape === 'ribbon') return [[0, 0], [1, 0], [1, 0.84], [0.5, 1], [0, 0.84]]
  return null
}
