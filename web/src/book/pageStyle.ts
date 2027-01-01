export interface PageStyle {
  mode: 'preset' | 'color' | 'image'
  color: string
  ink: string | null
  opacity: number
  tile: boolean
  zoom: number
  x: number
  y: number
  grain: number
}

export function hexColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)
}

export function pageStyle(raw?: Partial<PageStyle>): PageStyle {
  const percent = (n: unknown, fallback: number, min = 0, max = 100) =>
    typeof n === 'number' && Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : fallback
  return {
    mode: raw?.mode === 'image' || raw?.mode === 'color' ? raw.mode : 'preset',
    color: hexColor(raw?.color) ? raw.color : '#f3e7d3',
    ink: hexColor(raw?.ink) ? raw.ink : null,
    opacity: percent(raw?.opacity, 32),
    tile: raw?.tile === true,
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
