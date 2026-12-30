export const READER_FONTS = [
  { id: 'classic', label: '经典书刊', detail: 'EB Garamond · 中文跟随系统宋体', family: 'EB Garamond Variable' },
  { id: 'noto-serif', label: '思源宋体', detail: 'Noto Serif SC · 端正、适合长文', family: 'Noto Serif SC Variable' },
  { id: 'noto-sans', label: '思源黑体', detail: 'Noto Sans SC · 清晰、简洁', family: 'Noto Sans SC Variable' },
  { id: 'wenkai', label: '霞鹜文楷', detail: 'LXGW WenKai · 温润、手写韵味', family: 'LXGW WenKai' },
  { id: 'xiaowei', label: '站酷小薇体', detail: 'ZCOOL XiaoWei · 轻盈、书卷气', family: 'ZCOOL XiaoWei' },
] as const
export type LocalFontId = `local:${string}`
export type ReaderFontId = (typeof READER_FONTS)[number]['id'] | LocalFontId
export function isLocalFont(value: unknown): value is LocalFontId {
  return typeof value === 'string' && /^local:[a-f0-9]{64}$/.test(value)
}
export function localFamily(id: LocalFontId) {
  return 'IR-' + id.slice(6)
}
export const DEFAULT_READER_FONT: ReaderFontId = 'wenkai'
export const DEFAULT_BODY_WEIGHT = 440
export type QuoteFontId = ReaderFontId | 'inherit'
export const DEFAULT_QUOTE_FONT = 'wenkai' satisfies ReaderFontId
export function quoteFontIdOf(value: unknown): QuoteFontId {
  return value === 'inherit' ? 'inherit' : readerFontIdOf(value)
}
export function readerFontIdOf(value: unknown): ReaderFontId {
  if (isLocalFont(value)) return value
  return READER_FONTS.find((font) => font.id === value)?.id ?? DEFAULT_READER_FONT
}
export interface FontAsset {
  /** For a local face this is a stable content ID, never a fetch target. */
  url: string
  blob?: Blob
  family?: string
  weight?: string
  style: 'normal' | 'italic'
  range: string
}

// Blob structured cloning shares immutable data. Each rendering context
// still needs its own decoded FontFace before measuring or drawing.
export async function workerFontFace(f: FontAsset) {
  const source = f.blob ? await f.blob.arrayBuffer() : `url(${f.url})`
  return new FontFace(f.family ?? 'EB Garamond Variable', source, {
    weight: f.weight ?? '400 800', style: f.style, unicodeRange: f.range,
  }).load()
}

/** Read Fontsource's generated @font-face declarations, retaining Unicode subsets. */
export function fontAssetsFromCss(css: string): FontAsset[] {
  return [...css.matchAll(/@font-face\s*\{([^}]+)\}/g)].map(([, body]) => {
    const value = (name: string) => body.match(new RegExp(`${name}:\\s*([^;]+)`))?.[1].trim() ?? ''
    return {
      family: value('font-family').replace(/['"]/g, ''),
      // Small Vite assets may be inlined as data URLs containing a semicolon.
      url: body.match(/src:\s*url\(["']?([^)'"\s]+)/)?.[1] ?? '',
      weight: value('font-weight') || '400',
      style: value('font-style') === 'italic' ? 'italic' : 'normal',
      range: value('unicode-range') || 'U+0-10FFFF',
    }
  })
}
export function fontRangeContains(range: string, codepoint: number) {
  return fontRangeIntersects(range, [codepoint])
}
export function fontRangeIntersects(range: string, codepoints: readonly number[]) {
  return parseRanges(range).some(([start, end]) => codepoints.some(cp => cp >= start && cp <= end))
}

function parseRanges(range: string) {
  return range.split(',').map((part) => {
    const [first, last] = part.trim().replace(/^U\+/i, '').split('-')
    const start = parseInt(first.replace(/\?/g, '0'), 16)
    const end = parseInt((last ?? first).replace(/\?/g, 'F'), 16)
    return [start, end] as const
  })
}

// CJK stylesheets contain thousands of small Unicode ranges. Compile each
// asset once and search the distinct characters of the current chapters.
const ranges = new WeakMap<FontAsset, ReturnType<typeof parseRanges>>()
export function selectFontAssets(assets: readonly FontAsset[], codes: ReadonlySet<number>) {
  const sorted = Array.from(codes).sort((a, b) => a - b)
  return assets.filter(asset => {
    let segments = ranges.get(asset)
    if (!segments) ranges.set(asset, segments = parseRanges(asset.range))
    return segments.some(([start, end]) => {
      let lo = 0, hi = sorted.length
      while (lo < hi) {
        const mid = (lo + hi) >>> 1
        if (sorted[mid] < start) lo = mid + 1
        else hi = mid
      }
      return lo < sorted.length && sorted[lo] <= end
    })
  })
}
