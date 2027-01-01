import { pageColorOf, type PageColorId } from '../settings.ts'

export interface PageStyle {
  mode: 'preset' | 'color' | 'image'
  preset: PageColorId | null
  color: string
  ink: string | null
  opacity: number
  tile: boolean
  spread: boolean | 'auto'
  zoom: number
  x: number
  y: number
  grain: number
}

export function hexColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)
}

// Estimate contrast for solid paper only. Lighting and image crops vary across a spread.
export function suggestedTextColor(paper: string, ink: string) {
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map(i => {
      const channel = parseInt(hex.slice(i, i + 2), 16) / 255
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const a = luminance(paper) + 0.05, b = luminance(ink) + 0.05
  if (Math.max(a, b) / Math.min(a, b) >= 4.5) return null
  return a / 0.05 > 1.05 / a ? '#000000' : '#ffffff'
}

export function pageStyle(raw?: Partial<PageStyle>): PageStyle {
  const percent = (n: unknown, fallback: number, min = 0, max = 100) =>
    typeof n === 'number' && Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : fallback
  return {
    mode: raw?.mode === 'image' || raw?.mode === 'color' ? raw.mode : 'preset',
    preset: raw?.preset ? pageColorOf(raw.preset).id : null,
    color: hexColor(raw?.color) ? raw.color : '#f3e7d3',
    ink: hexColor(raw?.ink) ? raw.ink : null,
    opacity: percent(raw?.opacity, 32),
    tile: raw?.tile === true,
    // Existing looks keep the original per-page crop. New imports opt into landscape detection.
    spread: raw?.spread === 'auto' ? 'auto' : raw?.spread === true,
    zoom: percent(raw?.zoom, 100, 100, 400),
    x: percent(raw?.x, 50), y: percent(raw?.y, 50),
    grain: percent(raw?.grain, 100),
  }
}

// Visible UV window. At 100% the image covers the page or repeats twice across its width.
export function pageWindow(aspect: number, imageAspect: number, style: PageStyle) {
  const ratio = aspect / imageAspect
  const size = 100 / style.zoom
  const width = style.tile ? 2 * size : Math.min(1, ratio) * size
  const height = width / ratio
  return [width, height, (1 - width) * style.x / 100, (1 - height) * (1 - style.y / 100)] as const
}

// Crop once for the complete surface. Left and right then meet at the same texture coordinate,
// including when the image is zoomed, offset or the book reads right-to-left.
export function paperFrame(pageAspect: number, imageAspect: number, style: PageStyle, singlePage: boolean) {
  const paired = !style.tile && (style.spread === 'auto' ? imageAspect > 1 : style.spread)
  const spread = paired && !singlePage
  const aspect = pageAspect * (spread ? 2 : 1)
  const [width, height, x, y] = pageWindow(aspect, imageAspect, style)
  const leafWidth = spread ? width / 2 : width
  return { paired, spread, aspect, width, height, x, y, leafWidth, shift: spread ? leafWidth : 0 }
}

export function cropAfterDrag(start: number, delta: number, visible: number) {
  if (visible >= 1 - 1e-6) return start
  return Math.min(100, Math.max(0, Math.round(start - delta * 100 * visible / (1 - visible))))
}
