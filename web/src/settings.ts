import { DEFAULT_BODY_WEIGHT, DEFAULT_READER_FONT, DEFAULT_QUOTE_FONT, readerFontIdOf, quoteFontIdOf, type ReaderFontId, type QuoteFontId } from './book/fontCatalog.ts'
export const DESK_IDS = ['walnut', 'ash', 'ink', 'baize', 'stone'] as const
export type DeskId = (typeof DESK_IDS)[number]

/** Stable IDs preserve existing preferences while each surface has its own material. */
export interface DeskSurface {
  id: DeskId
  label: string
  /** sRGB colors; the renderer converts the albedo stops to linear RGB. */
  swatch: string
  dark: string
  light: string
  material: 'wood' | 'linen' | 'matte' | 'felt' | 'stone'
  roughness: number
  /** Light surfaces use dark shelf typography. */
  pale: boolean
}

export const DESK_SURFACES: readonly DeskSurface[] = [
  {
    id: 'walnut',
    label: 'Walnut',
    swatch: '#514944',
    // Cool albedo offsets the warm desk lamp, keeping the visible walnut desaturated.
    dark: '#454148',
    light: '#625c63',
    material: 'wood',
    roughness: 0.88,
    pale: false,
  },
  {
    id: 'ash',
    label: 'Linen',
    swatch: '#b7b0a2',
    dark: '#aba79c',
    light: '#c0bcb1',
    material: 'linen',
    roughness: 1,
    pale: true,
  },
  {
    id: 'ink',
    label: 'Graphite',
    swatch: '#363a3b',
    dark: '#3b4852',
    light: '#48555f',
    material: 'matte',
    roughness: 0.96,
    pale: false,
  },
  {
    id: 'baize',
    label: 'Sage',
    swatch: '#93a592',
    dark: '#91aaa5',
    light: '#a0bbb3',
    material: 'felt',
    roughness: 1,
    pale: true,
  },
  {
    id: 'stone',
    label: 'Limestone',
    swatch: '#cccec8',
    dark: '#c8cdd0',
    light: '#dcdfdf',
    material: 'stone',
    roughness: 0.93,
    pale: true,
  },
]

const DESK_BY_ID = Object.fromEntries(DESK_SURFACES.map((s) => [s.id, s])) as Record<DeskId, DeskSurface>

export function isDeskId(value: unknown): value is DeskId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(DESK_BY_ID, value)
}

export const DEFAULT_DESK: DeskId = 'stone'

/** Unknown or missing values default to limestone (stone). */
export function deskIdOf(value: unknown): DeskId {
  return isDeskId(value) ? value : DEFAULT_DESK
}

export function deskSurface(id: DeskId): DeskSurface {
  return DESK_BY_ID[id]
}

/** Tinted endpapers, independent of the desk and the EPUB's original cover artwork. */
export const ENDPAPER_SURFACES = [
  { id: 'ivory', label: 'Ivory', swatch: '#dedfdc' },
  { id: 'sand', label: 'Sand', swatch: '#bdbbb5' },
  { id: 'slate', label: 'Slate', swatch: '#718692' },
  { id: 'sage', label: 'Sage', swatch: '#96a99f' },
  { id: 'burgundy', label: 'Burgundy', swatch: '#765863' },
] as const
export type EndpaperId = (typeof ENDPAPER_SURFACES)[number]['id']
export const DEFAULT_ENDPAPER: EndpaperId = 'ivory'

export function endpaperIdOf(value: unknown): EndpaperId {
  return ENDPAPER_SURFACES.find((surface) => surface.id === value)?.id ?? DEFAULT_ENDPAPER
}

export function endpaperSurface(id: EndpaperId) {
  return ENDPAPER_SURFACES.find((surface) => surface.id === id) ?? ENDPAPER_SURFACES[0]
}

/** Page faces use a separate appearance preference. Default keeps the original warm paper. */
export const PAGE_COLORS = [
  { id: 'original', label: 'Default', swatch: '#f3e7d3' },
  { id: 'cream', label: 'Cream', swatch: '#f8e4bd' },
  { id: 'mist', label: 'Mist blue', swatch: '#d4e5f8' },
  { id: 'mint', label: 'Mint', swatch: '#d4ecdc' },
  { id: 'rose', label: 'Blush', swatch: '#f7dce6' },
] as const
export type PageColorId = (typeof PAGE_COLORS)[number]['id']

export function pageColorOf(value: unknown) {
  return PAGE_COLORS.find(color => color.id === value) ?? PAGE_COLORS[0]
}

/** Auto-release timeouts (minutes) for Screen Wake Lock while reading; 0 follows system sleep. */
export const SCREEN_AWAKE_OPTIONS = [
  { id: 0, label: 'Follow system' },
  { id: 5, label: '5 min' },
  { id: 10, label: '10 min' },
  { id: 30, label: '30 min' },
] as const
export type ScreenAwakeMinutes = (typeof SCREEN_AWAKE_OPTIONS)[number]['id']
export const DEFAULT_SCREEN_AWAKE_MINUTES: ScreenAwakeMinutes = 30

export function screenAwakeMinutesOf(value: unknown): ScreenAwakeMinutes {
  return SCREEN_AWAKE_OPTIONS.find((option) => option.id === value)?.id ?? DEFAULT_SCREEN_AWAKE_MINUTES
}

export type WheelMode = 'zoom' | 'turn' | 'pan'
export const DEFAULT_WHEEL_MODE: WheelMode = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform) ? 'pan' : 'zoom'

export interface TextLayout {
  fontSize: number
  fontWeight: number
  quoteWeight: number
  lineHeight: number
  paragraphGap: number
}
export const DESKTOP_TEXT: TextLayout = { fontSize: 22, fontWeight: DEFAULT_BODY_WEIGHT, quoteWeight: DEFAULT_BODY_WEIGHT, lineHeight: 1.5, paragraphGap: 0 }
export const PHONE_TEXT: TextLayout = { ...DESKTOP_TEXT, fontSize: 20, lineHeight: 1.8 }
export function textLimits(phone: boolean) {
  const weight = { min: 300, max: 800, step: 20 }
  return {
    fontSize: { min: phone ? 16 : 14, max: phone ? 28 : 40, step: 1 },
    fontWeight: weight,
    quoteWeight: weight,
    lineHeight: { min: 1.2, max: 2.4, step: 0.1 },
    paragraphGap: { min: 0, max: 32, step: 1 },
  }
}
export function textLayoutOf(value: Partial<TextLayout> | undefined, phone: boolean): TextLayout {
  const defaults = phone ? PHONE_TEXT : DESKTOP_TEXT
  const limits = textLimits(phone)
  const read = (key: keyof TextLayout) => {
    const n = value?.[key]
    const { min, max, step } = limits[key]
    if (typeof n !== 'number' || !Number.isFinite(n)) return defaults[key]
    return Math.max(min, Math.min(max, Number((Math.round(n / step) * step).toFixed(1))))
  }
  return {
    fontSize: read('fontSize'), fontWeight: read('fontWeight'), quoteWeight: read('quoteWeight'),
    lineHeight: read('lineHeight'), paragraphGap: read('paragraphGap'),
  }
}

export interface Prefs {
  desktopText: TextLayout
  phoneText: TextLayout
  wheelMode: WheelMode
  rememberBookView: boolean
  readerFont: ReaderFontId
  quoteFont: QuoteFontId
  /** camera pitch in radians: 0 = looking straight down, larger = more oblique */
  tilt: number
  /** page-turn onboarding hint already shown */
  turnHintSeen: boolean
  /** 'right-drag to tilt' onboarding hint shown / used */
  tiltHintSeen: boolean
  /** desk surface, using the original persisted IDs */
  pageColor: PageColorId
  desk: DeskId
  /** inner cover paper, shared by the front and back boards */
  endpaper: EndpaperId
  /** inactivity timeout in minutes before releasing screen wake lock while reading (0 = off) */
  screenAwakeMinutes: ScreenAwakeMinutes
  /** show the retro Douban rating seal on 3D bookshelf spines */
  showSpineDouban: boolean
}

const KEY = 'infinite-reader:prefs:v1'
export const TILT_DEFAULT = 0.44
export const TILT_MIN = 0
export const TILT_MAX = 1.08
export const TILT_PRESETS = [
  { id: 'flat', label: 'Top-down', value: 0.02 },
  { id: 'default', label: 'Default', value: TILT_DEFAULT },
  { id: 'oblique', label: 'Oblique', value: 0.9 },
] as const

const defaults: Prefs = {
  desktopText: DESKTOP_TEXT,
  phoneText: PHONE_TEXT,
  wheelMode: DEFAULT_WHEEL_MODE,
  rememberBookView: false,
  readerFont: DEFAULT_READER_FONT,
  quoteFont: DEFAULT_QUOTE_FONT,
  tilt: TILT_DEFAULT,
  turnHintSeen: false,
  tiltHintSeen: false,
  desk: DEFAULT_DESK,
  pageColor: PAGE_COLORS[0].id,
  endpaper: DEFAULT_ENDPAPER,
  screenAwakeMinutes: DEFAULT_SCREEN_AWAKE_MINUTES,
  showSpineDouban: true,
}

export function loadPrefs(): Prefs {
  try {
    const raw = localStorage.getItem(KEY)
    const p = (raw ? JSON.parse(raw) : {}) as Partial<Prefs>
    const legacySize = !p.phoneText && Number(localStorage.getItem('ir:phone-font-size'))
    const tilt = typeof p.tilt === 'number' && isFinite(p.tilt) ? Math.min(TILT_MAX, Math.max(TILT_MIN, p.tilt)) : defaults.tilt
    return {
      desktopText: textLayoutOf(p.desktopText, false),
      phoneText: textLayoutOf(p.phoneText ?? (legacySize ? { fontSize: legacySize } : undefined), true),
      wheelMode: p.wheelMode === 'turn' || p.wheelMode === 'zoom' ? p.wheelMode : DEFAULT_WHEEL_MODE,
      rememberBookView: p.rememberBookView === true,
      readerFont: readerFontIdOf(p.readerFont),
      quoteFont: quoteFontIdOf(p.quoteFont),
      tilt,
      turnHintSeen: !!p.turnHintSeen,
      tiltHintSeen: !!p.tiltHintSeen,
      desk: deskIdOf(p.desk),
      pageColor: pageColorOf(p.pageColor).id,
      endpaper: endpaperIdOf(p.endpaper),
      screenAwakeMinutes: screenAwakeMinutesOf(p.screenAwakeMinutes),
      showSpineDouban: p.showSpineDouban !== false,
    }
  } catch {
    return { ...defaults }
  }
}

export function savePrefs(patch: Partial<Prefs>) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...loadPrefs(), ...patch }))
  } catch {
    /* private mode / quota: preferences just won't persist */
  }
}
