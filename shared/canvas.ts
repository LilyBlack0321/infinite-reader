/**
 * Shared types and deterministic semantic-to-Excalidraw compiler for desk canvas cards.
 * Runs cleanly in both Cloudflare Workers (no DOM) and browsers.
 * Default visual style: handwritten fountain-pen study card (Excalifont / Xiaolai, roughness: 1).
 */

export type CanvasCardKind =
  | 'table'
  | 'timeline'
  | 'diagram'
  | 'freeform'
  | 'matrix'
  | 'cycle'
  | 'bar_chart'
  | 'venn'
  | 'mermaid'
  | 'scene'
export type CanvasSide = 'left' | 'right' | 'free'
export type CanvasStatus = 'running' | 'ready' | 'failed'

export type CanvasTone =
  | 'paper'
  | 'cream'
  | 'header'
  | 'ochre'
  | 'amber'
  | 'sage'
  | 'slate'
  | 'rust'
  | 'plum'
  | 'ink'
  | 'muted'

export interface CanvasAnchor {
  chapter: number
  start: number
  end: number
  mode?: 'original' | 'reflow'
  pdfPage?: number
  quote: string
}

export interface CanvasCitation {
  n: number
  kind?: 'book' | 'web'
  bookId?: string
  bookTitle?: string
  chapterIndex?: number
  chapterTitle?: string | null
  chapterHref?: string | null
  charStart?: number
  charEnd?: number
  snippet?: string
  url?: string
  title?: string
}

export interface CanvasTableSpec {
  kind: 'table'
  title: string
  columns: string[]
  rows: string[][]
  rowCitations?: number[][]
  footer?: string
}

export interface CanvasTimelineEvent {
  time: string
  label: string
  detail?: string
  citationIds?: number[]
}

export interface CanvasTimelineSpec {
  kind: 'timeline'
  title: string
  events: CanvasTimelineEvent[]
  footer?: string
}

export interface CanvasDiagramNode {
  id: string
  label: string
  group?: string
  citationIds?: number[]
}

export interface CanvasDiagramEdge {
  from: string
  to: string
  label?: string
}

export interface CanvasDiagramSpec {
  kind: 'diagram'
  title: string
  direction?: 'LR' | 'TB'
  nodes: CanvasDiagramNode[]
  edges: CanvasDiagramEdge[]
  footer?: string
}

export interface CanvasFreeformBlock {
  heading?: string
  body: string
  citationIds?: number[]
}

export interface CanvasFreeformSpec {
  kind: 'freeform'
  title: string
  blocks: CanvasFreeformBlock[]
  footer?: string
}

export interface CanvasMatrixQuadrant {
  label: string
  items: string[]
  tone?: CanvasTone
  citationIds?: number[]
}

export interface CanvasMatrixSpec {
  kind: 'matrix'
  title: string
  xAxis?: [string, string]
  yAxis?: [string, string]
  quadrants: CanvasMatrixQuadrant[]
  footer?: string
}

export interface CanvasCycleStep {
  label: string
  detail?: string
  citationIds?: number[]
}

export interface CanvasCycleSpec {
  kind: 'cycle'
  title: string
  steps: CanvasCycleStep[]
  footer?: string
}

export interface CanvasBarItem {
  label: string
  value: number
  note?: string
  tone?: CanvasTone
  citationIds?: number[]
}

export interface CanvasBarChartSpec {
  kind: 'bar_chart'
  title: string
  unit?: string
  bars: CanvasBarItem[]
  footer?: string
}

export interface CanvasVennSet {
  label: string
  items?: string[]
  tone?: CanvasTone
  citationIds?: number[]
}

export interface CanvasVennSpec {
  kind: 'venn'
  title: string
  sets: CanvasVennSet[]
  overlap?: string
  footer?: string
}

export interface CanvasMermaidSpec {
  kind: 'mermaid'
  title: string
  source: string
  footer?: string
}

export type CanvasPrimitive =
  | {
      type: 'rect' | 'ellipse' | 'diamond'
      id?: string
      x: number
      y: number
      w: number
      h: number
      label?: string
      sublabel?: string
      tone?: CanvasTone
      fill?: string
      stroke?: string
      strokeWidth?: number
      fillStyle?: 'solid' | 'hachure' | 'cross-hatch'
      strokeStyle?: 'solid' | 'dashed' | 'dotted'
      round?: boolean
      roughness?: number
      opacity?: number
      fontSize?: number
      align?: 'left' | 'center' | 'right'
      citationIds?: number[]
    }
  | {
      type: 'text'
      id?: string
      x: number
      y: number
      w?: number
      text: string
      fontSize?: number
      tone?: CanvasTone
      color?: string
      align?: 'left' | 'center' | 'right'
      citationIds?: number[]
    }
  | {
      type: 'line' | 'arrow'
      id?: string
      from?: string
      to?: string
      x1?: number
      y1?: number
      x2?: number
      y2?: number
      points?: [number, number][]
      label?: string
      tone?: CanvasTone
      stroke?: string
      strokeWidth?: number
      strokeStyle?: 'solid' | 'dashed' | 'dotted'
      startArrow?: boolean
      endArrow?: boolean
      roughness?: number
      opacity?: number
    }
  | {
      type: 'path'
      id?: string
      points: [number, number][]
      closed?: boolean
      label?: string
      tone?: CanvasTone
      fill?: string
      stroke?: string
      strokeWidth?: number
      strokeStyle?: 'solid' | 'dashed' | 'dotted'
      roughness?: number
      opacity?: number
    }

export interface CanvasSceneSpec {
  kind: 'scene'
  title: string
  subtitle?: string
  primitives: CanvasPrimitive[]
  footer?: string
}

export type CanvasSpec =
  | CanvasTableSpec
  | CanvasTimelineSpec
  | CanvasDiagramSpec
  | CanvasFreeformSpec
  | CanvasMatrixSpec
  | CanvasCycleSpec
  | CanvasBarChartSpec
  | CanvasVennSpec
  | CanvasMermaidSpec
  | CanvasSceneSpec

export interface ExcalidrawElementLike {
  id: string
  type: 'rectangle' | 'ellipse' | 'diamond' | 'line' | 'arrow' | 'text'
  x: number
  y: number
  width: number
  height: number
  angle: number
  strokeColor: string
  backgroundColor: string
  fillStyle: 'solid' | 'hachure' | 'cross-hatch'
  strokeWidth: number
  strokeStyle: 'solid' | 'dashed' | 'dotted'
  roughness: number
  opacity: number
  groupIds: string[]
  frameId: null
  index: string
  roundness: { type: number; value?: number } | null
  seed: number
  version: number
  versionNonce: number
  isDeleted: boolean
  boundElements: { id: string; type: 'text' | 'arrow' }[] | null
  updated: number
  link: string | null
  locked: boolean
  [key: string]: unknown
}

export interface CanvasSceneData {
  elements: ExcalidrawElementLike[]
  appState: {
    viewBackgroundColor: string
    currentItemFontFamily: number
    currentItemRoughness: number
  }
  width: number
  height: number
}

export interface CanvasItem {
  id: string
  bookId: string
  annotationId: string | null
  anchor: CanvasAnchor
  title: string
  cardKind: CanvasCardKind
  spec: CanvasSpec | null
  scene: CanvasSceneData | null
  citations: CanvasCitation[]
  agentThreadId: string | null
  side: CanvasSide
  offsetX: number
  offsetY: number
  width: number
  rotation: number
  z: number
  pinned: boolean
  collapsed: boolean
  status: CanvasStatus
  error: string | null
  userEdited: boolean
  createdAt: number
  updatedAt: number
}

/** Handwritten fountain-pen study card palette matching Infinite Reader's warm paper desk. */
export const CANVAS_PAPER_THEME = {
  paper: '#fbf6ec',
  paperBorder: '#c8b69b',
  headerFill: '#efe4cf',
  rowEven: '#faf5ea',
  rowOdd: '#f3ebda',
  nodeFill: '#f4ecdc',
  nodeAccentFill: '#efe0c4',
  stroke: '#7a6855',
  accentStroke: '#a96f3a',
  accentFill: '#c98548',
  ink: '#2d241b',
  bodyInk: '#3b3127',
  mutedInk: '#7f6e59',
  fontFamily: 5, // Excalifont + Xiaolai (bundled locally via EXCALIDRAW_ASSET_PATH)
  roughness: 1,
} as const

export interface TonePalette {
  fill: string
  stroke: string
  text: string
}

/** Named warm-desk harmonious tones for L1/L3 canvas drawings. */
export const CANVAS_TONES: Readonly<Record<CanvasTone, TonePalette>> = {
  paper: { fill: '#fbf6ec', stroke: '#c8b69b', text: '#2d241b' },
  cream: { fill: '#faf5ea', stroke: '#8c7a64', text: '#3b3127' },
  header: { fill: '#efe4cf', stroke: '#7a6855', text: '#2d241b' },
  ochre: { fill: '#f3dfb6', stroke: '#a0722c', text: '#3b2b10' },
  amber: { fill: '#f6d2a2', stroke: '#a96324', text: '#3d240d' },
  sage: { fill: '#dce8d7', stroke: '#4d7652', text: '#223825' },
  slate: { fill: '#dae4ec', stroke: '#4a6780', text: '#1d2d3b' },
  rust: { fill: '#f2d3cb', stroke: '#9f4a37', text: '#3d1c15' },
  plum: { fill: '#e7dcf0', stroke: '#6c5184', text: '#2d2038' },
  ink: { fill: 'transparent', stroke: '#2d241b', text: '#2d241b' },
  muted: { fill: 'transparent', stroke: '#8c7a64', text: '#6e5e4b' },
}

export const MERMAID_FALLBACK_ID_PREFIX = 'ir_mmd_fallback'

const HEX_COLOR_RE = /^#[0-9a-fA-F]{3,8}$/

function resolveTone(tone?: CanvasTone): TonePalette {
  return (tone && Object.hasOwn(CANVAS_TONES, tone) ? CANVAS_TONES[tone] : undefined) ?? CANVAS_TONES.cream
}

function safeColor(color: string | undefined, fallback: string): string {
  if (!color) return fallback
  if (color === 'transparent') return 'transparent'
  return HEX_COLOR_RE.test(color.trim()) ? color.trim() : fallback
}

export const DEFAULT_CARD_WORLD_WIDTH = 7.6
export const DEFAULT_CARD_GAP = 0.9
export const DEFAULT_CARD_ROTATION = 0
export const MAX_CANVAS_SCENE_BYTES = 180_000

const FULLWIDTH_RE = /[\u1100-\u115f\u2e80-\u303e\u3040-\u30ff\u3130-\u318f\u3200-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff\ufe10-\ufe6f\uff00-\uff60\uffe0-\uffe6]/u

function glyphWidthEm(ch: string): number {
  if (ch === ' ' || ch === '\t') return 0.32
  if (FULLWIDTH_RE.test(ch)) return 1.04
  if ('ilIjt.,:;\'!|()[]{}·'.includes(ch)) return 0.34
  if ('mwMW'.includes(ch)) return 0.86
  if (/[A-Z]/.test(ch)) return 0.68
  if (/[0-9]/.test(ch)) return 0.58
  return 0.56
}

/** Calibrated width estimator that avoids CJK overflow in headless Workers without DOM canvas. */
export function estimateTextWidth(text: string, fontSize: number): number {
  let width = 0
  for (const ch of Array.from(text)) width += glyphWidthEm(ch) * fontSize
  return width
}

/** Wrap text strictly by character budget, preserving explicit newlines and Latin word boundaries where possible. */
export function wrapCanvasText(text: string, maxWidth: number, fontSize: number): string[] {
  const safeMax = Math.max(fontSize * 1.4, maxWidth)
  const out: string[] = []
  const paragraphs = text.replace(/\r\n?/g, '\n').split('\n')
  for (const para of paragraphs) {
    if (!para) {
      out.push('')
      continue
    }
    let line = ''
    let lineW = 0
    const tokens = para.match(/[\u0021-\u007e]+|\s+|./gu) ?? [para]
    for (const token of tokens) {
      const tokenW = estimateTextWidth(token, fontSize)
      if (!line && token.trim() === '') continue
      if (line && lineW + tokenW <= safeMax) {
        line += token
        lineW += tokenW
        continue
      }
      if (!line && tokenW <= safeMax) {
        line = token
        lineW = tokenW
        continue
      }
      if (line && token.trim() === '') {
        out.push(line.trimEnd())
        line = ''
        lineW = 0
        continue
      }
      if (line && tokenW <= safeMax) {
        out.push(line.trimEnd())
        line = token.trimStart()
        lineW = estimateTextWidth(line, fontSize)
        continue
      }
      // Split long tokens (CJK runs or very long Latin words) glyph-by-glyph.
      for (const ch of Array.from(token)) {
        const w = glyphWidthEm(ch) * fontSize
        if (line && lineW + w > safeMax) {
          out.push(line.trimEnd())
          line = ch.trimStart()
          lineW = line ? w : 0
        } else {
          line += ch
          lineW += w
        }
      }
    }
    if (line.trim() || !out.length) out.push(line.trimEnd())
  }
  return out.length ? out : ['']
}

function hashSeed(input: string): number {
  let h = 2166136261
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return Math.max(1, (h >>> 0) & 0x7fffffff)
}

/** Strip model-authored inline `[n]` markers so only validated tool citations are rendered. */
export function stripInlineCitationMarkers(text: string): string {
  return String(text ?? '')
    .replace(/\s*(?:\[\d{1,4}\])+/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
}

function formatCitationsTag(ids?: number[]): string {
  if (!ids || !ids.length) return ''
  const uniq = [...new Set(ids.filter(n => Number.isInteger(n) && n > 0))].sort((a, b) => a - b)
  return uniq.length ? ' ' + uniq.map(n => `[${n}]`).join('') : ''
}

const ORDER_KEY_DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'

/** Generate a strictly ASCII-increasing, valid fractional-indexing integer key (zero trailing fractional zeros). */
export function fractionalOrderKey(order: number): string {
  const n = Math.max(0, Math.floor(order))
  const d = ORDER_KEY_DIGITS
  if (n < 3844) {
    return `b${d[Math.floor(n / 62)]}${d[n % 62]}`
  }
  const c = n - 3844
  return `c${d[Math.floor(c / 3844) % 62]}${d[Math.floor(c / 62) % 62]}${d[c % 62]}`
}

function isValidOrderKey(key: unknown): key is string {
  if (typeof key !== 'string' || key.length < 2) return false
  const head = key[0]
  let intLen: number
  if (head >= 'a' && head <= 'z') intLen = head.charCodeAt(0) - 97 + 2
  else if (head >= 'A' && head <= 'Z') intLen = 90 - head.charCodeAt(0) + 2
  else return false
  if (key.length < intLen) return false
  if (key === `A${'0'.repeat(26)}`) return false
  for (let i = 1; i < key.length; i++) {
    if (!ORDER_KEY_DIGITS.includes(key[i])) return false
  }
  const frac = key.slice(intLen)
  return !frac.endsWith('0')
}

/**
 * Ensure every element has a unique, strictly increasing valid Excalidraw fractional-index key.
 * Prevents Excalidraw's exportToCanvas/syncInvalidIndices from throwing `invalid order key`
 * on legacy scenes created with zero-padded `a0000`/`a0030` or concatenated builder indices.
 */
export function normalizeElementOrderKeys(elements: ExcalidrawElementLike[]): ExcalidrawElementLike[] {
  let valid = true
  let prev = ''
  for (const el of elements) {
    const key = el.index
    if (!isValidOrderKey(key) || (prev && key <= prev)) {
      valid = false
      break
    }
    prev = key
  }
  if (valid) return elements
  return elements.map((el, i) => ({
    ...el,
    index: fractionalOrderKey(i),
  }))
}

class ElementBuilder {
  private seq = 0
  readonly elements: ExcalidrawElementLike[] = []
  private readonly salt: string

  constructor(salt = 'ir-canvas') {
    this.salt = salt
  }

  private nextId(prefix = 'el'): string {
    this.seq += 1
    return `${prefix}_${this.salt.slice(0, 6)}_${this.seq}`
  }

  private nextIndex(order = this.seq): string {
    return fractionalOrderKey(order)
  }

  add(partial: Partial<ExcalidrawElementLike> & Pick<ExcalidrawElementLike, 'type' | 'x' | 'y' | 'width' | 'height'>, idPrefix = 'el'): ExcalidrawElementLike {
    const id = partial.id ?? this.nextId(idPrefix)
    const { type, x, y, width, height, ...rest } = partial
    const el: ExcalidrawElementLike = {
      id,
      angle: 0,
      strokeColor: CANVAS_PAPER_THEME.stroke,
      backgroundColor: 'transparent',
      fillStyle: 'solid',
      strokeWidth: 1.4,
      strokeStyle: 'solid',
      roughness: CANVAS_PAPER_THEME.roughness,
      opacity: 100,
      groupIds: [],
      frameId: null,
      index: this.nextIndex(this.seq),
      roundness: null,
      seed: hashSeed(`${this.salt}:${id}`),
      version: 1,
      versionNonce: hashSeed(`${this.salt}:v:${id}`),
      isDeleted: false,
      boundElements: null,
      updated: 1,
      link: null,
      locked: false,
      ...rest,
      type,
      x: Math.round(x * 10) / 10,
      y: Math.round(y * 10) / 10,
      width: Math.max(1, Math.round(width * 10) / 10),
      height: Math.max(1, Math.round(height * 10) / 10),
    }
    el.id = id
    this.elements.push(el)
    return el
  }

  text(x: number, y: number, w: number, text: string, opts: {
    fontSize?: number
    lineHeight?: number
    color?: string
    align?: 'left' | 'center' | 'right'
    autoResize?: boolean
    groupIds?: string[]
  } = {}) {
    const fontSize = opts.fontSize ?? 15
    const lineHeight = opts.lineHeight ?? 1.38
    const lines = wrapCanvasText(text, w, fontSize)
    const joined = lines.join('\n')
    const height = Math.max(fontSize * lineHeight, lines.length * fontSize * lineHeight)
    const el = this.add({
      type: 'text',
      x,
      y,
      width: w,
      height,
      strokeColor: opts.color ?? CANVAS_PAPER_THEME.bodyInk,
      groupIds: opts.groupIds ?? [],
      text: joined,
      originalText: joined,
      fontSize,
      fontFamily: CANVAS_PAPER_THEME.fontFamily,
      textAlign: opts.align ?? 'left',
      verticalAlign: 'top',
      containerId: null,
      lineHeight,
      autoResize: opts.autoResize ?? false,
    }, 'tx')
    return { el, lines, height }
  }

  rect(x: number, y: number, w: number, h: number, opts: {
    fill?: string
    stroke?: string
    strokeWidth?: number
    fillStyle?: 'solid' | 'hachure' | 'cross-hatch'
    round?: boolean
    strokeStyle?: 'solid' | 'dashed' | 'dotted'
    roughness?: number
    opacity?: number
    groupIds?: string[]
    idPrefix?: string
    index?: string
  } = {}) {
    return this.add({
      type: 'rectangle',
      x,
      y,
      width: w,
      height: h,
      backgroundColor: opts.fill ?? 'transparent',
      strokeColor: opts.stroke ?? CANVAS_PAPER_THEME.stroke,
      strokeWidth: opts.strokeWidth ?? 1.25,
      fillStyle: opts.fillStyle ?? 'solid',
      strokeStyle: opts.strokeStyle ?? 'solid',
      roughness: opts.roughness ?? CANVAS_PAPER_THEME.roughness,
      opacity: opts.opacity ?? 100,
      roundness: opts.round ? { type: 3 } : null,
      groupIds: opts.groupIds ?? [],
      ...(opts.index ? { index: opts.index } : {}),
    }, opts.idPrefix ?? 'rc')
  }

  ellipse(x: number, y: number, w: number, h: number, opts: {
    fill?: string
    stroke?: string
    strokeWidth?: number
    fillStyle?: 'solid' | 'hachure' | 'cross-hatch'
    strokeStyle?: 'solid' | 'dashed' | 'dotted'
    roughness?: number
    opacity?: number
    groupIds?: string[]
  } = {}) {
    return this.add({
      type: 'ellipse',
      x,
      y,
      width: w,
      height: h,
      backgroundColor: opts.fill ?? 'transparent',
      strokeColor: opts.stroke ?? CANVAS_PAPER_THEME.stroke,
      strokeWidth: opts.strokeWidth ?? 1.4,
      fillStyle: opts.fillStyle ?? 'solid',
      strokeStyle: opts.strokeStyle ?? 'solid',
      roughness: opts.roughness ?? CANVAS_PAPER_THEME.roughness,
      opacity: opts.opacity ?? 100,
      groupIds: opts.groupIds ?? [],
    }, 'el')
  }

  diamond(x: number, y: number, w: number, h: number, opts: {
    fill?: string
    stroke?: string
    strokeWidth?: number
    fillStyle?: 'solid' | 'hachure' | 'cross-hatch'
    strokeStyle?: 'solid' | 'dashed' | 'dotted'
    roughness?: number
    opacity?: number
    groupIds?: string[]
  } = {}) {
    return this.add({
      type: 'diamond',
      x,
      y,
      width: w,
      height: h,
      backgroundColor: opts.fill ?? 'transparent',
      strokeColor: opts.stroke ?? CANVAS_PAPER_THEME.stroke,
      strokeWidth: opts.strokeWidth ?? 1.4,
      fillStyle: opts.fillStyle ?? 'solid',
      strokeStyle: opts.strokeStyle ?? 'solid',
      roughness: opts.roughness ?? CANVAS_PAPER_THEME.roughness,
      opacity: opts.opacity ?? 100,
      groupIds: opts.groupIds ?? [],
    }, 'dm')
  }

  poly(points: [number, number][], opts: {
    arrow?: boolean
    startArrow?: boolean
    endArrow?: boolean
    closed?: boolean
    fill?: string
    stroke?: string
    strokeWidth?: number
    strokeStyle?: 'solid' | 'dashed' | 'dotted'
    roughness?: number
    opacity?: number
    groupIds?: string[]
  } = {}) {
    const cleanPts: [number, number][] = points.length >= 2 ? [...points] : [[0, 0], [40, 0]]
    if (opts.closed && (cleanPts[0][0] !== cleanPts[cleanPts.length - 1][0] || cleanPts[0][1] !== cleanPts[cleanPts.length - 1][1])) {
      cleanPts.push([cleanPts[0][0], cleanPts[0][1]])
    }
    const xs = cleanPts.map((p) => p[0])
    const ys = cleanPts.map((p) => p[1])
    const minX = Math.min(...xs)
    const minY = Math.min(...ys)
    const maxX = Math.max(...xs)
    const maxY = Math.max(...ys)
    const originX = cleanPts[0][0]
    const originY = cleanPts[0][1]
    const relPts = cleanPts.map(([px, py]) => [Math.round((px - originX) * 10) / 10, Math.round((py - originY) * 10) / 10])
    return this.add({
      type: opts.arrow ? 'arrow' : 'line',
      x: originX,
      y: originY,
      width: Math.max(1, maxX - minX),
      height: Math.max(1, maxY - minY),
      backgroundColor: opts.closed && opts.fill ? opts.fill : 'transparent',
      strokeColor: opts.stroke ?? CANVAS_PAPER_THEME.stroke,
      strokeWidth: opts.strokeWidth ?? 1.5,
      strokeStyle: opts.strokeStyle ?? 'solid',
      roundness: { type: 2 },
      roughness: opts.roughness ?? CANVAS_PAPER_THEME.roughness,
      opacity: opts.opacity ?? 100,
      groupIds: opts.groupIds ?? [],
      points: relPts,
      lastCommittedPoint: null,
      startBinding: null,
      endBinding: null,
      startArrowhead: opts.startArrow ? 'arrow' : null,
      endArrowhead: opts.arrow && opts.endArrow !== false ? 'arrow' : null,
    }, opts.arrow ? 'ar' : 'ln')
  }

  line(x1: number, y1: number, x2: number, y2: number, opts: {
    stroke?: string
    strokeWidth?: number
    strokeStyle?: 'solid' | 'dashed' | 'dotted'
    arrow?: boolean
    groupIds?: string[]
  } = {}) {
    const dx = x2 - x1
    const dy = y2 - y1
    const type = opts.arrow ? 'arrow' : 'line'
    return this.add({
      type,
      x: x1,
      y: y1,
      width: Math.max(1, Math.abs(dx)),
      height: Math.max(1, Math.abs(dy)),
      strokeColor: opts.stroke ?? CANVAS_PAPER_THEME.stroke,
      strokeWidth: opts.strokeWidth ?? 1.4,
      strokeStyle: opts.strokeStyle ?? 'solid',
      roundness: { type: 2 },
      groupIds: opts.groupIds ?? [],
      points: [[0, 0], [dx, dy]],
      lastCommittedPoint: null,
      startBinding: null,
      endBinding: null,
      startArrowhead: null,
      endArrowhead: opts.arrow ? 'arrow' : null,
    }, opts.arrow ? 'ar' : 'ln')
  }

  circle(cx: number, cy: number, r: number, opts: { fill?: string; stroke?: string; strokeWidth?: number } = {}) {
    return this.add({
      type: 'ellipse',
      x: cx - r,
      y: cy - r,
      width: r * 2,
      height: r * 2,
      backgroundColor: opts.fill ?? CANVAS_PAPER_THEME.accentFill,
      strokeColor: opts.stroke ?? CANVAS_PAPER_THEME.ink,
      strokeWidth: opts.strokeWidth ?? 1.4,
    }, 'el')
  }
}

function finalizeCard(b: ElementBuilder, cardW: number, cardH: number, title: string, footer?: string, margin = 28): CanvasSceneData {
  let finalH = cardH
  if (footer?.trim()) {
    const fRes = b.text(margin, cardH + 6, cardW - margin * 2, footer.trim(), {
      fontSize: 12,
      lineHeight: 1.3,
      color: CANVAS_PAPER_THEME.mutedInk,
      align: 'right',
    })
    finalH = cardH + 6 + fRes.height + margin * 0.72
  } else {
    finalH = cardH + margin
  }
  const bg = b.add({
    id: `ir_bg_${hashSeed(title).toString(36)}`,
    type: 'rectangle',
    x: 0,
    y: 0,
    width: cardW,
    height: finalH,
    backgroundColor: CANVAS_PAPER_THEME.paper,
    strokeColor: CANVAS_PAPER_THEME.paperBorder,
    strokeWidth: 1.5,
    roundness: { type: 3 },
    index: fractionalOrderKey(0),
  })
  // Put background strictly behind all content elements for painter's order rendering.
  const withoutBg = b.elements.slice(0, -1)
  return {
    elements: normalizeElementOrderKeys([bg, ...withoutBg]),
    appState: {
      viewBackgroundColor: CANVAS_PAPER_THEME.paper,
      currentItemFontFamily: CANVAS_PAPER_THEME.fontFamily,
      currentItemRoughness: CANVAS_PAPER_THEME.roughness,
    },
    width: Math.ceil(cardW),
    height: Math.ceil(finalH),
  }
}

function computeColumnWidths(columns: string[], rows: string[][], targetTotalW: number): number[] {
  const count = Math.max(1, columns.length)
  const rawScores = columns.map((col, idx) => {
    const lens = [estimateTextWidth(col, 15)]
    for (const row of rows) {
      lens.push(estimateTextWidth(row[idx] ?? '', 14.5))
    }
    const maxLen = Math.max(...lens)
    const clamped = Math.max(76, Math.min(280, maxLen + 28))
    return clamped
  })
  const sum = rawScores.reduce((a, b) => a + b, 0)
  if (sum <= 0) return Array(count).fill(targetTotalW / count)
  const minTotal = Math.max(520, count * 92)
  const maxTotal = Math.max(minTotal, Math.min(920, Math.max(targetTotalW, sum)))
  const desired = Math.max(minTotal, Math.min(maxTotal, sum))
  const scale = desired / sum
  return rawScores.map(w => Math.max(78, Math.round(w * scale)))
}

function compileTable(spec: CanvasTableSpec, seed: string): CanvasSceneData {
  const b = new ElementBuilder(seed)
  const margin = 28
  const padX = 12
  const padY = 10
  const fontSize = 14.5
  const lineH = 1.4
  const columns = spec.columns.slice(0, 8)
  const rows = spec.rows.slice(0, 40).map((row, rIdx) => {
    const cells = columns.map((_, cIdx) => String(row[cIdx] ?? '').trim())
    const cites = formatCitationsTag(spec.rowCitations?.[rIdx])
    if (cites && cells.length > 0) {
      cells[cells.length - 1] = cells[cells.length - 1] ? `${cells[cells.length - 1]}${cites}` : cites.trim()
    }
    return cells
  })
  const widths = computeColumnWidths(columns, rows, 680)
  const totalW = widths.reduce((a, c) => a + c, 0)
  const cardW = totalW + margin * 2

  const titleRes = b.text(margin, margin, totalW, spec.title || '整理表格', {
    fontSize: 20,
    lineHeight: 1.3,
    color: CANVAS_PAPER_THEME.ink,
  })
  let y = margin + titleRes.height + 16

  const allRows = [columns, ...rows]
  for (let r = 0; r < allRows.length; r++) {
    const row = allRows[r]
    const isHeader = r === 0
    const wrapped = row.map((cell, c) => wrapCanvasText(cell, widths[c] - padX * 2, fontSize))
    const maxLines = Math.max(1, ...wrapped.map(lines => lines.length))
    const rowH = Math.max(isHeader ? 42 : 38, Math.ceil(maxLines * fontSize * lineH + padY * 2))
    let x = margin
    for (let c = 0; c < columns.length; c++) {
      const w = widths[c]
      const groupId = `cell_${r}_${c}`
      b.rect(x, y, w, rowH, {
        fill: isHeader ? CANVAS_PAPER_THEME.headerFill : (r % 2 === 1 ? CANVAS_PAPER_THEME.rowEven : CANVAS_PAPER_THEME.rowOdd),
        stroke: CANVAS_PAPER_THEME.stroke,
        strokeWidth: isHeader ? 1.8 : 1.1,
        groupIds: [groupId],
      })
      const joined = wrapped[c].join('\n')
      b.add({
        type: 'text',
        x: x + padX,
        y: y + padY,
        width: Math.max(20, w - padX * 2),
        height: Math.max(fontSize * lineH, wrapped[c].length * fontSize * lineH),
        strokeColor: isHeader ? CANVAS_PAPER_THEME.ink : CANVAS_PAPER_THEME.bodyInk,
        groupIds: [groupId],
        text: joined,
        originalText: joined,
        fontSize,
        fontFamily: CANVAS_PAPER_THEME.fontFamily,
        textAlign: 'left',
        verticalAlign: 'top',
        containerId: null,
        lineHeight: lineH,
        autoResize: false,
      }, 'tx')
      x += w
    }
    y += rowH
  }
  return finalizeCard(b, cardW, y + 6, spec.title, spec.footer, margin)
}

function compileTimeline(spec: CanvasTimelineSpec, seed: string): CanvasSceneData {
  const b = new ElementBuilder(seed)
  const margin = 30
  const cardW = 680
  const innerW = cardW - margin * 2
  const timeColW = 132
  const axisX = margin + timeColW + 18
  const boxX = axisX + 26
  const boxW = cardW - margin - boxX
  const padX = 14
  const padY = 10

  const titleRes = b.text(margin, margin, innerW, spec.title || '时间轴', {
    fontSize: 20,
    lineHeight: 1.3,
    color: CANVAS_PAPER_THEME.ink,
  })
  let y = margin + titleRes.height + 22
  const events = spec.events.slice(0, 32)
  const centers: number[] = []

  for (let i = 0; i < events.length; i++) {
    const ev = events[i]
    const labelText = ev.label + formatCitationsTag(ev.citationIds)
    const labelLines = wrapCanvasText(labelText, boxW - padX * 2, 15)
    const detailLines = ev.detail?.trim() ? wrapCanvasText(ev.detail.trim(), boxW - padX * 2, 13.5) : []
    const labelH = labelLines.length * 15 * 1.35
    const detailH = detailLines.length ? 4 + detailLines.length * 13.5 * 1.38 : 0
    const timeLines = wrapCanvasText(ev.time, timeColW - 8, 14)
    const timeH = timeLines.length * 14 * 1.32
    const boxH = Math.max(46, Math.ceil(Math.max(timeH + padY, labelH + detailH + padY * 2)))
    const cy = y + boxH / 2
    centers.push(cy)

    const groupId = `ev_${i}`
    b.rect(boxX, y, boxW, boxH, {
      fill: i % 2 === 0 ? CANVAS_PAPER_THEME.rowEven : CANVAS_PAPER_THEME.headerFill,
      stroke: CANVAS_PAPER_THEME.stroke,
      strokeWidth: 1.25,
      round: true,
      groupIds: [groupId],
    })
    b.text(margin, cy - timeH / 2, timeColW - 4, ev.time, {
      fontSize: 14,
      lineHeight: 1.32,
      color: CANVAS_PAPER_THEME.accentStroke,
      align: 'right',
      groupIds: [groupId],
    })
    b.line(axisX + 7, cy, boxX, cy, { stroke: CANVAS_PAPER_THEME.accentStroke, strokeWidth: 1.2, groupIds: [groupId] })
    b.text(boxX + padX, y + padY, boxW - padX * 2, labelText, {
      fontSize: 15,
      lineHeight: 1.35,
      color: CANVAS_PAPER_THEME.ink,
      groupIds: [groupId],
    })
    if (detailLines.length) {
      b.text(boxX + padX, y + padY + labelH + 4, boxW - padX * 2, ev.detail!.trim(), {
        fontSize: 13.5,
        lineHeight: 1.38,
        color: CANVAS_PAPER_THEME.bodyInk,
        groupIds: [groupId],
      })
    }
    y += boxH + 14
  }

  if (centers.length > 1) {
    b.line(axisX, centers[0], axisX, centers[centers.length - 1], {
      stroke: CANVAS_PAPER_THEME.accentStroke,
      strokeWidth: 2.2,
    })
  }
  for (const cy of centers) {
    b.circle(axisX, cy, 6.5, { fill: CANVAS_PAPER_THEME.accentFill, stroke: CANVAS_PAPER_THEME.ink, strokeWidth: 1.4 })
  }

  return finalizeCard(b, cardW, y - 4, spec.title, spec.footer, margin)
}

function compileDiagram(spec: CanvasDiagramSpec, seed: string): CanvasSceneData {
  const b = new ElementBuilder(seed)
  const margin = 30
  const nodes = spec.nodes.slice(0, 20)
  const edges = spec.edges.slice(0, 40)
  const direction = spec.direction ?? 'TB'

  // Compute topological layer depth from edges (break cycles gracefully by capping depth).
  const ids = new Set(nodes.map(n => n.id))
  const indeg = new Map<string, number>()
  const adj = new Map<string, string[]>()
  for (const n of nodes) { indeg.set(n.id, 0); adj.set(n.id, []) }
  for (const e of edges) {
    if (!ids.has(e.from) || !ids.has(e.to) || e.from === e.to) continue
    adj.get(e.from)!.push(e.to)
    indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1)
  }
  const depth = new Map<string, number>()
  const queue = nodes.filter(n => (indeg.get(n.id) ?? 0) === 0).map(n => n.id)
  if (!queue.length && nodes.length) queue.push(nodes[0].id)
  for (const id of queue) depth.set(id, 0)
  let guard = 0
  while (queue.length && guard++ < nodes.length * 4) {
    const cur = queue.shift()!
    const d = depth.get(cur) ?? 0
    for (const next of adj.get(cur) ?? []) {
      const nd = Math.min(nodes.length - 1, Math.max(depth.get(next) ?? 0, d + 1))
      if ((depth.get(next) ?? -1) < nd) {
        depth.set(next, nd)
        queue.push(next)
      }
    }
  }
  for (const n of nodes) if (!depth.has(n.id)) depth.set(n.id, 0)

  const layers = new Map<number, CanvasDiagramNode[]>()
  for (const n of nodes) {
    const d = depth.get(n.id) ?? 0
    if (!layers.has(d)) layers.set(d, [])
    layers.get(d)!.push(n)
  }
  const layerKeys = [...layers.keys()].sort((a, c) => a - c)
  const maxPerLayer = Math.max(1, ...layerKeys.map(k => layers.get(k)!.length))

  const boxW = direction === 'LR' ? 168 : Math.min(200, Math.max(140, Math.floor(620 / maxPerLayer)))
  const gapX = 36
  const gapY = 48
  const padX = 12
  const padY = 10

  const measured = new Map<string, { w: number; h: number; text: string }>()
  for (const n of nodes) {
    const label = n.label + formatCitationsTag(n.citationIds)
    const lines = wrapCanvasText(label, boxW - padX * 2, 14)
    measured.set(n.id, { w: boxW, h: Math.max(46, Math.ceil(lines.length * 14 * 1.38 + padY * 2)), text: label })
  }

  const contentSpan = direction === 'LR'
    ? layerKeys.length * boxW + Math.max(0, layerKeys.length - 1) * gapX
    : maxPerLayer * boxW + Math.max(0, maxPerLayer - 1) * gapX
  const cardW = Math.max(600, contentSpan + margin * 2)

  const titleRes = b.text(margin, margin, cardW - margin * 2, spec.title || '关系图', {
    fontSize: 20,
    lineHeight: 1.3,
    color: CANVAS_PAPER_THEME.ink,
  })
  const startY = margin + titleRes.height + 24

  const boxes = new Map<string, { x: number; y: number; w: number; h: number }>()
  let contentBottom = startY + 60
  if (direction === 'TB') {
    let y = startY
    for (const k of layerKeys) {
      const layer = layers.get(k)!
      const layerW = layer.length * boxW + Math.max(0, layer.length - 1) * gapX
      let x = margin + (cardW - margin * 2 - layerW) / 2
      let maxH = 0
      for (const n of layer) {
        const m = measured.get(n.id)!
        boxes.set(n.id, { x, y, w: m.w, h: m.h })
        maxH = Math.max(maxH, m.h)
        x += m.w + gapX
      }
      y += maxH + gapY
    }
    contentBottom = y - gapY + 12
  } else {
    let x = margin + (cardW - margin * 2 - contentSpan) / 2
    let maxBottom = startY + 60
    for (const k of layerKeys) {
      const layer = layers.get(k)!
      const totalLayerH = layer.reduce((s, n) => s + measured.get(n.id)!.h, 0) + Math.max(0, layer.length - 1) * 24
      let y = startY + Math.max(0, (maxPerLayer * 78 - totalLayerH) / 2)
      for (const n of layer) {
        const m = measured.get(n.id)!
        boxes.set(n.id, { x, y, w: m.w, h: m.h })
        y += m.h + 24
        maxBottom = Math.max(maxBottom, y)
      }
      x += boxW + gapX
    }
    contentBottom = maxBottom
  }

  for (const e of edges) {
    if (e.from === e.to) continue
    const src = boxes.get(e.from)
    const dst = boxes.get(e.to)
    if (!src || !dst) continue
    let x1 = src.x + src.w / 2
    let y1 = src.y + src.h
    let x2 = dst.x + dst.w / 2
    let y2 = dst.y
    if (direction === 'LR') {
      x1 = src.x + src.w
      y1 = src.y + src.h / 2
      x2 = dst.x
      y2 = dst.y + dst.h / 2
    }
    b.line(x1, y1, x2, y2, { stroke: CANVAS_PAPER_THEME.accentStroke, strokeWidth: 1.5, arrow: true })
    if (e.label?.trim()) {
      const lw = Math.min(120, Math.max(52, estimateTextWidth(e.label, 12) + 8))
      b.text((x1 + x2) / 2 - lw / 2, (y1 + y2) / 2 - 10, lw, e.label.trim(), {
        fontSize: 12,
        lineHeight: 1.2,
        color: CANVAS_PAPER_THEME.mutedInk,
        align: 'center',
      })
    }
  }

  for (const n of nodes) {
    const box = boxes.get(n.id)
    const m = measured.get(n.id)
    if (!box || !m) continue
    const groupId = `nd_${n.id}`
    b.rect(box.x, box.y, box.w, box.h, {
      fill: n.group ? CANVAS_PAPER_THEME.nodeAccentFill : CANVAS_PAPER_THEME.nodeFill,
      stroke: n.group ? CANVAS_PAPER_THEME.accentStroke : CANVAS_PAPER_THEME.stroke,
      strokeWidth: 1.4,
      round: true,
      groupIds: [groupId],
    })
    const textH = wrapCanvasText(m.text, box.w - padX * 2, 14).length * 14 * 1.38
    b.text(box.x + padX, box.y + Math.max(padY, (box.h - textH) / 2), box.w - padX * 2, m.text, {
      fontSize: 14,
      lineHeight: 1.38,
      color: CANVAS_PAPER_THEME.ink,
      align: 'center',
      groupIds: [groupId],
    })
  }

  return finalizeCard(b, cardW, contentBottom, spec.title, spec.footer, margin)
}

function compileFreeform(spec: CanvasFreeformSpec, seed: string): CanvasSceneData {
  const b = new ElementBuilder(seed)
  const margin = 30
  const cardW = 640
  const innerW = cardW - margin * 2
  const titleRes = b.text(margin, margin, innerW, spec.title || '读书笔记卡', {
    fontSize: 20,
    lineHeight: 1.3,
    color: CANVAS_PAPER_THEME.ink,
  })
  let y = margin + titleRes.height + 16
  b.line(margin, y, cardW - margin, y, { stroke: CANVAS_PAPER_THEME.paperBorder, strokeWidth: 1.2 })
  y += 14

  for (const block of spec.blocks.slice(0, 20)) {
    if (block.heading?.trim()) {
      const hRes = b.text(margin, y, innerW, block.heading.trim(), {
        fontSize: 15.5,
        lineHeight: 1.32,
        color: CANVAS_PAPER_THEME.accentStroke,
      })
      y += hRes.height + 6
    }
    const body = block.body.trim() + formatCitationsTag(block.citationIds)
    const bodyRes = b.text(margin, y, innerW, body, {
      fontSize: 14.5,
      lineHeight: 1.48,
      color: CANVAS_PAPER_THEME.bodyInk,
    })
    y += bodyRes.height + 14
  }
  return finalizeCard(b, cardW, y, spec.title, spec.footer, margin)
}

/** Wrap pre-built Excalidraw elements inside a warm cream framed study card with optional footer. */
export function wrapWithPaperCard(
  contentElements: ExcalidrawElementLike[],
  cardW: number,
  contentBottom: number,
  title: string,
  footer?: string,
  margin = 28,
): CanvasSceneData {
  const b = new ElementBuilder(`wrap_${title}`)
  let finalH = contentBottom + margin
  if (footer?.trim()) {
    const fRes = b.text(margin, contentBottom + 6, cardW - margin * 2, footer.trim(), {
      fontSize: 12,
      lineHeight: 1.3,
      color: CANVAS_PAPER_THEME.mutedInk,
      align: 'right',
    })
    finalH = contentBottom + 6 + fRes.height + margin * 0.72
  }
  const bg = b.add({
    id: `ir_bg_${hashSeed(title).toString(36)}`,
    type: 'rectangle',
    x: 0,
    y: 0,
    width: Math.ceil(cardW),
    height: Math.ceil(finalH),
    backgroundColor: CANVAS_PAPER_THEME.paper,
    strokeColor: CANVAS_PAPER_THEME.paperBorder,
    strokeWidth: 1.5,
    roundness: { type: 3 },
    index: fractionalOrderKey(0),
  })
  const extras = b.elements.slice(0, -1)
  return {
    elements: normalizeElementOrderKeys([bg, ...contentElements, ...extras]),
    appState: {
      viewBackgroundColor: CANVAS_PAPER_THEME.paper,
      currentItemFontFamily: CANVAS_PAPER_THEME.fontFamily,
      currentItemRoughness: CANVAS_PAPER_THEME.roughness,
    },
    width: Math.ceil(cardW),
    height: Math.ceil(finalH),
  }
}

/* ---------- L1: Matrix (2x2 quadrants) ---------- */

function compileMatrix(spec: CanvasMatrixSpec, seed: string): CanvasSceneData {
  const b = new ElementBuilder(seed)
  const margin = 30
  const cardW = 700
  const qW = 296
  const gap = 22
  const startX = margin + 12
  const titleRes = b.text(margin, margin, cardW - margin * 2, spec.title || '四象限分析', {
    fontSize: 20,
    lineHeight: 1.3,
    color: CANVAS_PAPER_THEME.ink,
  })
  const topLabelH = spec.yAxis?.[1] ? 26 : 6
  const startY = margin + titleRes.height + 16 + topLabelH
  const defaultTones: CanvasTone[] = ['amber', 'sage', 'cream', 'slate']

  const quads = spec.quadrants.slice(0, 4)
  const heights = quads.map((q) => {
    const body = q.items.slice(0, 8).map((it) => `• ${it}`).join('\n')
    const lines = wrapCanvasText(body, qW - 28, 13.5)
    return Math.max(132, Math.ceil(42 + lines.length * 13.5 * 1.42 + 16))
  })
  const qH = Math.max(136, ...heights)

  const coords = [
    [startX, startY],
    [startX + qW + gap, startY],
    [startX, startY + qH + gap],
    [startX + qW + gap, startY + qH + gap],
  ]

  quads.forEach((q, idx) => {
    const [x, y] = coords[idx]
    const pal = resolveTone(q.tone ?? defaultTones[idx])
    const gid = `mq_${idx}`
    b.rect(x, y, qW, qH, { fill: pal.fill, stroke: pal.stroke, strokeWidth: 1.35, round: true, groupIds: [gid] })
    const head = q.label + formatCitationsTag(q.citationIds)
    const hRes = b.text(x + 14, y + 12, qW - 28, head, { fontSize: 15, color: pal.text, groupIds: [gid] })
    const body = q.items.slice(0, 8).map((it) => `• ${it}`).join('\n')
    if (body) b.text(x + 14, y + 18 + hRes.height, qW - 28, body, { fontSize: 13.5, lineHeight: 1.42, color: CANVAS_PAPER_THEME.bodyInk, groupIds: [gid] })
  })

  const cx = startX + qW + gap / 2
  const cy = startY + qH + gap / 2
  b.poly([[startX - 8, cy], [startX + qW * 2 + gap + 8, cy]], { arrow: true, stroke: CANVAS_PAPER_THEME.ink, strokeWidth: 1.6 })
  b.poly([[cx, startY + qH * 2 + gap + 8], [cx, startY - 8]], { arrow: true, stroke: CANVAS_PAPER_THEME.ink, strokeWidth: 1.6 })

  if (spec.yAxis?.[1]) b.text(cx - 120, startY - 30, 240, spec.yAxis[1], { fontSize: 12.5, color: CANVAS_PAPER_THEME.mutedInk, align: 'center' })
  if (spec.yAxis?.[0]) b.text(cx - 120, startY + qH * 2 + gap + 12, 240, spec.yAxis[0], { fontSize: 12.5, color: CANVAS_PAPER_THEME.mutedInk, align: 'center' })
  if (spec.xAxis?.[0]) b.text(startX, startY + qH * 2 + gap + 12, 160, `← ${spec.xAxis[0]}`, { fontSize: 12.5, color: CANVAS_PAPER_THEME.mutedInk, align: 'left' })
  if (spec.xAxis?.[1]) b.text(startX + qW * 2 + gap - 160, startY + qH * 2 + gap + 12, 160, `${spec.xAxis[1]} →`, { fontSize: 12.5, color: CANVAS_PAPER_THEME.mutedInk, align: 'right' })

  const bottom = startY + qH * 2 + gap + (spec.yAxis?.[0] || spec.xAxis ? 36 : 10)
  return wrapWithPaperCard(b.elements, cardW, bottom, spec.title, spec.footer, margin)
}

/* ---------- L1: Cycle (radial flywheel / feedback loop) ---------- */

function boxEdgePoint(
  box: { cx: number; cy: number; hw: number; hh: number; kind?: 'rect' | 'ellipse' | 'diamond' },
  tx: number,
  ty: number,
): [number, number] {
  const dx = tx - box.cx
  const dy = ty - box.cy
  if (Math.abs(dx) < 1e-4 && Math.abs(dy) < 1e-4) return [box.cx, box.cy]
  if (box.kind === 'ellipse') {
    const denom = Math.hypot(dx / Math.max(1, box.hw), dy / Math.max(1, box.hh)) || 1
    return [box.cx + dx / denom, box.cy + dy / denom]
  }
  if (box.kind === 'diamond') {
    const denom = Math.abs(dx) / Math.max(1, box.hw) + Math.abs(dy) / Math.max(1, box.hh) || 1
    return [box.cx + dx / denom, box.cy + dy / denom]
  }
  const sx = Math.abs(dx) > 1e-4 ? box.hw / Math.abs(dx) : Infinity
  const sy = Math.abs(dy) > 1e-4 ? box.hh / Math.abs(dy) : Infinity
  const t = Math.min(sx, sy)
  return [box.cx + dx * t, box.cy + dy * t]
}

function compileCycle(spec: CanvasCycleSpec, seed: string): CanvasSceneData {
  const b = new ElementBuilder(seed)
  const margin = 30
  const steps = spec.steps.slice(0, 8)
  const count = Math.max(3, steps.length)
  const cardW = count >= 6 ? 760 : 660
  const titleRes = b.text(margin, margin, cardW - margin * 2, spec.title || '循环图', {
    fontSize: 20,
    lineHeight: 1.3,
    color: CANVAS_PAPER_THEME.ink,
  })
  const rx = count >= 6 ? 245 : 200
  const ry = count >= 6 ? 175 : 148
  const cx = cardW / 2
  const cy = margin + titleRes.height + 36 + ry + 34
  const nodeW = count >= 6 ? 156 : 168
  const tones: CanvasTone[] = ['header', 'ochre', 'sage', 'slate', 'amber', 'plum', 'rust', 'cream']

  b.ellipse(cx - rx, cy - ry, rx * 2, ry * 2, {
    fill: 'transparent',
    stroke: CANVAS_PAPER_THEME.paperBorder,
    strokeWidth: 1.2,
    strokeStyle: 'dashed',
  })

  const nodes = steps.map((st, i) => {
    const theta = -Math.PI / 2 + (i / Math.max(1, steps.length)) * Math.PI * 2
    const ncx = cx + Math.cos(theta) * rx
    const ncy = cy + Math.sin(theta) * ry
    const label = `${i + 1}. ${st.label}${formatCitationsTag(st.citationIds)}`
    const lLines = wrapCanvasText(label, nodeW - 22, 13.5)
    const dLines = st.detail?.trim() ? wrapCanvasText(st.detail.trim(), nodeW - 22, 12) : []
    const nodeH = Math.max(54, Math.ceil(lLines.length * 13.5 * 1.38 + (dLines.length ? dLines.length * 12 * 1.38 + 4 : 0) + 18))
    return { st, label, ncx, ncy, hw: nodeW / 2, hh: nodeH / 2, nodeH, tone: tones[i % tones.length] }
  })

  if (nodes.length >= 2) {
    for (let i = 0; i < nodes.length; i++) {
      const src = nodes[i]
      const dst = nodes[(i + 1) % nodes.length]
      const p1 = boxEdgePoint({ cx: src.ncx, cy: src.ncy, hw: src.hw + 4, hh: src.hh + 4 }, dst.ncx, dst.ncy)
      const p2 = boxEdgePoint({ cx: dst.ncx, cy: dst.ncy, hw: dst.hw + 4, hh: dst.hh + 4 }, src.ncx, src.ncy)
      b.poly([p1, p2], { arrow: true, stroke: CANVAS_PAPER_THEME.accentStroke, strokeWidth: 1.7 })
    }
  }

  nodes.forEach((n, i) => {
    const pal = resolveTone(n.tone)
    const gid = `cy_${i}`
    const x = n.ncx - n.hw
    const y = n.ncy - n.hh
    b.rect(x, y, nodeW, n.nodeH, { fill: pal.fill, stroke: pal.stroke, strokeWidth: 1.4, round: true, groupIds: [gid] })
    const lr = b.text(x + 11, y + 9, nodeW - 22, n.label, { fontSize: 13.5, align: 'center', color: pal.text, groupIds: [gid] })
    if (n.st.detail?.trim()) {
      b.text(x + 11, y + 12 + lr.height, nodeW - 22, n.st.detail.trim(), { fontSize: 12, align: 'center', color: CANVAS_PAPER_THEME.mutedInk, groupIds: [gid] })
    }
  })

  const maxBottom = Math.max(cy + ry, ...nodes.map((n) => n.ncy + n.hh)) + 16
  return wrapWithPaperCard(b.elements, cardW, maxBottom, spec.title, spec.footer, margin)
}

/* ---------- L1: Horizontal Bar Chart ---------- */

function compileBarChart(spec: CanvasBarChartSpec, seed: string): CanvasSceneData {
  const b = new ElementBuilder(seed)
  const margin = 30
  const cardW = 680
  const labelW = 168
  const chartX = margin + labelW + 14
  const maxBarW = cardW - margin - chartX - 96
  const bars = spec.bars.slice(0, 18)
  const maxVal = Math.max(1e-6, ...bars.map((item) => Math.abs(item.value)))
  const tones: CanvasTone[] = ['amber', 'ochre', 'sage', 'slate', 'rust', 'plum']

  const titleRes = b.text(margin, margin, cardW - margin * 2, spec.title || '对比柱状图', {
    fontSize: 20,
    lineHeight: 1.3,
    color: CANVAS_PAPER_THEME.ink,
  })
  let y = margin + titleRes.height + 18
  const axisTop = y - 6

  bars.forEach((bar, i) => {
    const pal = resolveTone(bar.tone ?? tones[i % tones.length])
    const labelText = bar.label + formatCitationsTag(bar.citationIds)
    const lLines = wrapCanvasText(labelText, labelW, 13.5)
    const noteLines = bar.note?.trim() ? wrapCanvasText(bar.note.trim(), maxBarW + 84, 11.5) : []
    const rowH = Math.max(30, lLines.length * 13.5 * 1.32)
    const bw = Math.max(6, Math.round((Math.abs(bar.value) / maxVal) * maxBarW))

    b.text(margin, y + (rowH - lLines.length * 13.5 * 1.32) / 2, labelW, labelText, {
      fontSize: 13.5,
      color: CANVAS_PAPER_THEME.ink,
      align: 'right',
    })
    b.rect(chartX, y + 3, bw, Math.max(22, rowH - 8), {
      fill: pal.fill,
      stroke: pal.stroke,
      strokeWidth: 1.3,
      fillStyle: i % 2 === 0 ? 'solid' : 'hachure',
      round: false,
    })
    const valStr = `${bar.value}${spec.unit ? ` ${spec.unit}` : ''}`
    b.text(chartX + bw + 10, y + 4, 110, valStr, { fontSize: 13.5, color: CANVAS_PAPER_THEME.ink })
    y += rowH + 4
    if (noteLines.length) {
      const nr = b.text(chartX, y - 2, maxBarW + 84, bar.note!.trim(), { fontSize: 11.5, color: CANVAS_PAPER_THEME.mutedInk })
      y += nr.height + 2
    }
    y += 8
  })

  b.poly([[chartX, axisTop], [chartX, y - 4]], { stroke: CANVAS_PAPER_THEME.ink, strokeWidth: 1.6 })
  return wrapWithPaperCard(b.elements, cardW, y + 4, spec.title, spec.footer, margin)
}

/* ---------- L1: Venn Diagram (2 or 3 overlapping sets) ---------- */

function compileVenn(spec: CanvasVennSpec, seed: string): CanvasSceneData {
  const b = new ElementBuilder(seed)
  const margin = 30
  const cardW = 680
  const sets = spec.sets.slice(0, 3)
  const titleRes = b.text(margin, margin, cardW - margin * 2, spec.title || '概念交集图', {
    fontSize: 20,
    lineHeight: 1.3,
    color: CANVAS_PAPER_THEME.ink,
  })
  const topY = margin + titleRes.height + 24
  const defaultTones: CanvasTone[] = ['amber', 'slate', 'sage']

  if (sets.length <= 2) {
    const d = 280
    const cy = topY + d / 2
    const c1x = cardW / 2 - 90
    const c2x = cardW / 2 + 90
    sets.forEach((s, i) => {
      const pal = resolveTone(s.tone ?? defaultTones[i])
      const cx = i === 0 ? c1x : c2x
      b.ellipse(cx - d / 2, cy - d / 2, d, d, { fill: pal.fill, stroke: pal.stroke, strokeWidth: 1.6, opacity: 68 })
      const tx = i === 0 ? cx - d / 2 + 22 : cx + 8
      const tw = d / 2 - 30
      const head = s.label + formatCitationsTag(s.citationIds)
      const hr = b.text(tx, cy - 58, tw, head, { fontSize: 15, color: pal.text, align: 'center' })
      if (s.items?.length) {
        b.text(tx, cy - 52 + hr.height, tw, s.items.slice(0, 5).map((it) => `• ${it}`).join('\n'), { fontSize: 12.5, color: CANVAS_PAPER_THEME.bodyInk, align: 'left' })
      }
    })
    if (spec.overlap?.trim()) {
      b.text(cardW / 2 - 58, cy - 28, 116, spec.overlap.trim(), { fontSize: 13, color: CANVAS_PAPER_THEME.ink, align: 'center' })
    }
    return wrapWithPaperCard(b.elements, cardW, topY + d + 20, spec.title, spec.footer, margin)
  }

  const d = 250
  const centers: [number, number][] = [
    [cardW / 2 - 78, topY + 128],
    [cardW / 2 + 78, topY + 128],
    [cardW / 2, topY + 236],
  ]
  const labelOffsets: [number, number][] = [
    [-68, -46],
    [16, -46],
    [-48, 30],
  ]
  sets.forEach((s, i) => {
    const pal = resolveTone(s.tone ?? defaultTones[i])
    const [cx, cy] = centers[i]
    b.ellipse(cx - d / 2, cy - d / 2, d, d, { fill: pal.fill, stroke: pal.stroke, strokeWidth: 1.6, opacity: 65 })
    const [ox, oy] = labelOffsets[i]
    const head = s.label + formatCitationsTag(s.citationIds)
    const hr = b.text(cx + ox - 20, cy + oy, 110, head, { fontSize: 14, color: pal.text, align: 'center' })
    if (s.items?.length) {
      b.text(cx + ox - 24, cy + oy + hr.height + 2, 118, s.items.slice(0, 3).join('\n'), { fontSize: 12, color: CANVAS_PAPER_THEME.bodyInk, align: 'center' })
    }
  })
  if (spec.overlap?.trim()) {
    b.text(cardW / 2 - 54, topY + 150, 108, spec.overlap.trim(), { fontSize: 12.5, color: CANVAS_PAPER_THEME.ink, align: 'center' })
  }
  return wrapWithPaperCard(b.elements, cardW, topY + 236 + d / 2 + 18, spec.title, spec.footer, margin)
}

/* ---------- L2: Mermaid fallback (upgraded client-side via mermaid-to-excalidraw) ---------- */

function compileMermaidFallback(spec: CanvasMermaidSpec, seed: string): CanvasSceneData {
  const b = new ElementBuilder(seed)
  const margin = 30
  const cardW = 640
  const titleRes = b.text(margin, margin, cardW - margin * 2, spec.title || 'Mermaid 图表', {
    fontSize: 20,
    lineHeight: 1.3,
    color: CANVAS_PAPER_THEME.ink,
  })
  const y = margin + titleRes.height + 16
  const snippet = spec.source.trim().slice(0, 1200)
  const body = b.text(margin + 14, y + 12, cardW - margin * 2 - 28, snippet, {
    fontSize: 12.5,
    lineHeight: 1.45,
    color: CANVAS_PAPER_THEME.mutedInk,
  })
  b.rect(margin, y, cardW - margin * 2, body.height + 24, {
    fill: CANVAS_PAPER_THEME.rowEven,
    stroke: CANVAS_PAPER_THEME.paperBorder,
    strokeStyle: 'dashed',
    round: true,
    idPrefix: MERMAID_FALLBACK_ID_PREFIX,
  })
  const rectEl = b.elements.pop()!
  b.elements.splice(b.elements.length - 1, 0, rectEl)
  return wrapWithPaperCard(b.elements, cardW, y + body.height + 34, spec.title, spec.footer, margin)
}

export function isMermaidFallbackScene(scene: CanvasSceneData | null | undefined): boolean {
  return Boolean(scene?.elements.some((el) => !el.isDeleted && el.id.startsWith(MERMAID_FALLBACK_ID_PREFIX)))
}

/* ---------- L3: Open-ended Primitive Composer + Border Snapping + Spatial Linter ---------- */

interface PlacedShape {
  id: string
  kind: 'rect' | 'ellipse' | 'diamond'
  x: number
  y: number
  w: number
  h: number
  opacity: number
}

function overlapRatio(a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }): number {
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x))
  const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y))
  const inter = ix * iy
  if (inter <= 0) return 0
  const smaller = Math.max(1, Math.min(a.w * a.h, b.w * b.h))
  return inter / smaller
}

function containsBox(outer: { x: number; y: number; w: number; h: number }, inner: { x: number; y: number; w: number; h: number }): boolean {
  return outer.x <= inner.x + 2 && outer.y <= inner.y + 2 && outer.x + outer.w >= inner.x + inner.w - 2 && outer.y + outer.h >= inner.y + inner.h - 2
}

/**
 * Compile an arbitrary primitive scene composed by the Agent into native Excalidraw JSON.
 * Guarantees border-snapping arrows, CJK auto-sizing, warm-card framing, and spatial lint warnings.
 */
export function compileCustomSceneWithDiagnostics(
  spec: CanvasSceneSpec,
  seed = spec.title || 'scene',
): { scene: CanvasSceneData; warnings: string[] } {
  const warnings: string[] = []
  const primitives = spec.primitives.slice(0, 160)
  const b = new ElementBuilder(seed)
  const shapes = new Map<string, PlacedShape>()
  const shapeList: PlacedShape[] = []
  const drawOps: Array<() => void> = []
  const connectors: Array<Extract<CanvasPrimitive, { type: 'line' | 'arrow' }>> = []

  for (let idx = 0; idx < primitives.length; idx++) {
    const p = primitives[idx]
    if (p.type === 'rect' || p.type === 'ellipse' || p.type === 'diamond') {
      const pal = resolveTone(p.tone)
      const fill = safeColor(p.fill, p.type === 'rect' && !p.tone && !p.fill ? CANVAS_PAPER_THEME.rowEven : pal.fill)
      const stroke = safeColor(p.stroke, pal.stroke)
      const fs = Math.min(28, Math.max(10, p.fontSize ?? 13.5))
      let w = Math.max(20, Math.min(1200, Number.isFinite(p.w) ? p.w : 140))
      let h = Math.max(20, Math.min(900, Number.isFinite(p.h) ? p.h : 60))
      const label = p.label ? p.label.trim() + formatCitationsTag(p.citationIds) : ''
      const sublabel = p.sublabel?.trim() ?? ''
      const padX = p.type === 'diamond' ? 24 : 12
      const padY = p.type === 'diamond' ? 18 : 10
      const labelW = () => Math.max(24, w - padX * 2)

      const cx = (Number.isFinite(p.x) ? p.x : 0) + w / 2
      const cy = (Number.isFinite(p.y) ? p.y : 0) + h / 2
      if (label || sublabel) {
        const minLabelW = Math.min(340, Math.max(w, Math.min(estimateTextWidth(label, fs) + padX * 2 + 8, 300)))
        if (label && minLabelW > w && w < 220 && p.type !== 'ellipse') w = minLabelW
        const lLines = label ? wrapCanvasText(label, labelW(), fs) : []
        const sLines = sublabel ? wrapCanvasText(sublabel, labelW(), Math.max(10, fs - 1.5)) : []
        const needH = lLines.length * fs * 1.36 + (sLines.length ? sLines.length * Math.max(10, fs - 1.5) * 1.36 + 4 : 0) + padY * 2
        if (needH > h) h = Math.ceil(needH)
      }
      const x = cx - w / 2
      const y = cy - h / 2
      const opacity = p.opacity === undefined ? 100 : Math.min(100, Math.max(10, p.opacity))
      const sid = p.id?.trim() || `__s_${idx}`
      if (p.id?.trim() && shapes.has(sid)) warnings.push(`duplicate_id:${sid}`)
      const placed: PlacedShape = { id: sid, kind: p.type, x, y, w, h, opacity }
      shapes.set(sid, placed)
      shapeList.push(placed)

      drawOps.push(() => {
        const groupIds = p.id ? [`g_${p.id}`] : []
        const opts = {
          fill,
          stroke,
          strokeWidth: p.strokeWidth ?? 1.4,
          fillStyle: p.fillStyle ?? 'solid',
          strokeStyle: p.strokeStyle ?? 'solid',
          roughness: p.roughness ?? CANVAS_PAPER_THEME.roughness,
          opacity,
          groupIds,
        }
        if (p.type === 'rect') b.rect(x, y, w, h, { ...opts, round: p.round ?? true })
        else if (p.type === 'ellipse') b.ellipse(x, y, w, h, opts)
        else b.diamond(x, y, w, h, opts)

        if (label || sublabel) {
          const lLines = label ? wrapCanvasText(label, labelW(), fs) : []
          const subFs = Math.max(10, fs - 1.5)
          const sLines = sublabel ? wrapCanvasText(sublabel, labelW(), subFs) : []
          const totalTH = lLines.length * fs * 1.36 + (sLines.length ? sLines.length * subFs * 1.36 + 4 : 0)
          let ty = y + Math.max(padY * 0.7, (h - totalTH) / 2)
          if (label) {
            const lr = b.text(x + padX, ty, labelW(), label, { fontSize: fs, lineHeight: 1.36, color: pal.text, align: p.align ?? 'center', groupIds })
            ty += lr.height + 4
          }
          if (sublabel) {
            b.text(x + padX, ty, labelW(), sublabel, { fontSize: subFs, lineHeight: 1.36, color: CANVAS_PAPER_THEME.mutedInk, align: p.align ?? 'center', groupIds })
          }
        }
      })
    } else if (p.type === 'text') {
      const pal = resolveTone(p.tone ?? 'ink')
      const fs = Math.min(34, Math.max(10, p.fontSize ?? 14))
      const text = p.text.trim() + formatCitationsTag(p.citationIds)
      if (!text) continue
      const tw = p.w ? Math.max(24, Math.min(900, p.w)) : Math.min(480, Math.max(36, Math.ceil(estimateTextWidth(text, fs) + 12)))
      drawOps.push(() => {
        b.text(Number.isFinite(p.x) ? p.x : 0, Number.isFinite(p.y) ? p.y : 0, tw, text, {
          fontSize: fs,
          color: safeColor(p.color, pal.text),
          align: p.align ?? 'left',
        })
      })
    } else if (p.type === 'path') {
      const pal = resolveTone(p.tone ?? 'ink')
      const pts = (p.points ?? []).filter((pt): pt is [number, number] => Array.isArray(pt) && pt.length >= 2 && Number.isFinite(pt[0]) && Number.isFinite(pt[1])).slice(0, 120)
      if (pts.length < 2) {
        warnings.push(`invalid_path:${p.id ?? idx}`)
        continue
      }
      drawOps.push(() => {
        b.poly(pts, {
          closed: p.closed,
          fill: p.closed ? safeColor(p.fill, pal.fill) : 'transparent',
          stroke: safeColor(p.stroke, pal.stroke),
          strokeWidth: p.strokeWidth ?? 1.6,
          strokeStyle: p.strokeStyle ?? 'solid',
          roughness: p.roughness ?? CANVAS_PAPER_THEME.roughness,
          opacity: p.opacity ?? 100,
        })
        if (p.label?.trim()) {
          const mid = pts[Math.floor(pts.length / 2)]
          b.text(mid[0] - 60, mid[1] - 20, 120, p.label.trim(), { fontSize: 12, color: pal.text, align: 'center' })
        }
      })
    } else if (p.type === 'line' || p.type === 'arrow') {
      connectors.push(p)
    }
  }

  const arrowOps: Array<() => void> = []
  for (const c of connectors) {
    const pal = resolveTone(c.tone ?? 'muted')
    const stroke = safeColor(c.stroke, pal.stroke)
    let pts: [number, number][] | null = null
    if (c.from || c.to) {
      const src = c.from ? shapes.get(c.from) : undefined
      const dst = c.to ? shapes.get(c.to) : undefined
      if (c.from && !src) warnings.push(`missing_binding:from=${c.from}`)
      if (c.to && !dst) warnings.push(`missing_binding:to=${c.to}`)
      if (src && dst && src.id !== dst.id) {
        const sBox = { cx: src.x + src.w / 2, cy: src.y + src.h / 2, hw: src.w / 2 + 2, hh: src.h / 2 + 2, kind: src.kind }
        const dBox = { cx: dst.x + dst.w / 2, cy: dst.y + dst.h / 2, hw: dst.w / 2 + 2, hh: dst.h / 2 + 2, kind: dst.kind }
        pts = [boxEdgePoint(sBox, dBox.cx, dBox.cy), boxEdgePoint(dBox, sBox.cx, sBox.cy)]
      }
    }
    if (!pts) {
      if (Array.isArray(c.points) && c.points.length >= 2) {
        pts = c.points.filter((pt): pt is [number, number] => Array.isArray(pt) && pt.length >= 2 && Number.isFinite(pt[0]) && Number.isFinite(pt[1])).slice(0, 64)
      } else if (Number.isFinite(c.x1) && Number.isFinite(c.y1) && Number.isFinite(c.x2) && Number.isFinite(c.y2)) {
        pts = [[c.x1!, c.y1!], [c.x2!, c.y2!]]
      }
    }
    if (!pts || pts.length < 2) continue
    const finalPts = pts
    arrowOps.push(() => {
      b.poly(finalPts, {
        arrow: c.type === 'arrow',
        startArrow: c.startArrow,
        endArrow: c.endArrow,
        stroke,
        strokeWidth: c.strokeWidth ?? 1.5,
        strokeStyle: c.strokeStyle ?? 'solid',
        roughness: c.roughness ?? CANVAS_PAPER_THEME.roughness,
        opacity: c.opacity ?? 100,
      })
      if (c.label?.trim()) {
        const p0 = finalPts[0]
        const p1 = finalPts[finalPts.length - 1]
        const lw = Math.min(160, Math.max(52, estimateTextWidth(c.label, 12) + 12))
        const lx = (p0[0] + p1[0]) / 2 - lw / 2
        const ly = (p0[1] + p1[1]) / 2 - 11
        b.rect(lx, ly - 1, lw, 20, {
          fill: CANVAS_PAPER_THEME.paper,
          stroke: 'transparent',
          strokeWidth: 0,
          round: true,
          roughness: 0,
          opacity: 94,
        })
        b.text(lx, ly + 1, lw, c.label.trim(), {
          fontSize: 12,
          color: pal.text,
          align: 'center',
        })
      }
    })
  }

  for (const op of drawOps) op()
  for (const op of arrowOps) op()

  for (let i = 0; i < shapeList.length; i++) {
    for (let j = i + 1; j < shapeList.length; j++) {
      const a = shapeList[i]
      const c = shapeList[j]
      if (a.opacity < 85 || c.opacity < 85) continue
      if (containsBox(a, c) || containsBox(c, a)) continue
      const r = overlapRatio(a, c)
      if (r > 0.35) {
        warnings.push(`shape_overlap:${a.id}&${c.id} (${Math.round(r * 100)}%)`)
      }
    }
  }

  const margin = 30
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const el of b.elements) {
    if (el.type === 'line' || el.type === 'arrow') {
      const pts = (el.points as [number, number][] | undefined) ?? [[0, 0]]
      for (const [dx, dy] of pts) {
        minX = Math.min(minX, el.x + dx)
        minY = Math.min(minY, el.y + dy)
        maxX = Math.max(maxX, el.x + dx)
        maxY = Math.max(maxY, el.y + dy)
      }
    } else {
      minX = Math.min(minX, el.x)
      minY = Math.min(minY, el.y)
      maxX = Math.max(maxX, el.x + el.width)
      maxY = Math.max(maxY, el.y + el.height)
    }
  }
  if (!Number.isFinite(minX)) {
    minX = 0; minY = 0; maxX = 480; maxY = 240
  }

  const headB = new ElementBuilder(`hdr_${seed}`)
  const rawContentW = Math.max(360, maxX - minX)
  const cardW = Math.min(1180, Math.max(520, Math.ceil(rawContentW + margin * 2)))
  const titleRes = headB.text(margin, margin, cardW - margin * 2, spec.title || '自定义图解', {
    fontSize: 20,
    lineHeight: 1.3,
    color: CANVAS_PAPER_THEME.ink,
  })
  let headerBottom = margin + titleRes.height + 10
  if (spec.subtitle?.trim()) {
    const subRes = headB.text(margin, headerBottom - 2, cardW - margin * 2, spec.subtitle.trim(), {
      fontSize: 13,
      lineHeight: 1.35,
      color: CANVAS_PAPER_THEME.mutedInk,
    })
    headerBottom += subRes.height + 8
  }
  headerBottom += 10

  const shiftX = Math.round((margin + (cardW - margin * 2 - (maxX - minX)) / 2 - minX) * 10) / 10
  const shiftY = Math.round((headerBottom - minY) * 10) / 10
  for (const el of b.elements) {
    el.x = Math.round((el.x + shiftX) * 10) / 10
    el.y = Math.round((el.y + shiftY) * 10) / 10
  }

  const contentBottom = headerBottom + (maxY - minY) + 12
  const scene = wrapWithPaperCard([...headB.elements, ...b.elements], cardW, contentBottom, spec.title, spec.footer, margin)
  const ratio = scene.width / Math.max(1, scene.height)
  if (ratio > 2.8 || ratio < 0.36) {
    warnings.push(`extreme_aspect:${ratio.toFixed(2)}`)
  }
  return { scene, warnings: warnings.slice(0, 10) }
}

/** Compile any semantic canvas spec into a native editable Excalidraw scene payload. */
export function compileCanvasSpec(spec: CanvasSpec, seed = spec.title || 'card'): CanvasSceneData {
  switch (spec.kind) {
    case 'table':
      return compileTable(spec, seed)
    case 'timeline':
      return compileTimeline(spec, seed)
    case 'diagram':
      return compileDiagram(spec, seed)
    case 'freeform':
      return compileFreeform(spec, seed)
    case 'matrix':
      return compileMatrix(spec, seed)
    case 'cycle':
      return compileCycle(spec, seed)
    case 'bar_chart':
      return compileBarChart(spec, seed)
    case 'venn':
      return compileVenn(spec, seed)
    case 'mermaid':
      return compileMermaidFallback(spec, seed)
    case 'scene':
      return compileCustomSceneWithDiagnostics(spec, seed).scene
  }
}

/** Compute tight bounding box of non-deleted Excalidraw elements for safe resizing/rendering. */
export function sceneBounds(scene: Pick<CanvasSceneData, 'elements' | 'width' | 'height'>): { width: number; height: number } {
  const live = scene.elements.filter(el => !el.isDeleted)
  if (!live.length) return { width: scene.width || 640, height: scene.height || 400 }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const el of live) {
    if (el.type === 'line' || el.type === 'arrow') {
      const pts = el.points as [number, number][] | undefined
      if (Array.isArray(pts) && pts.length) {
        for (const [dx, dy] of pts) {
          minX = Math.min(minX, el.x + dx)
          minY = Math.min(minY, el.y + dy)
          maxX = Math.max(maxX, el.x + dx)
          maxY = Math.max(maxY, el.y + dy)
        }
        continue
      }
    }
    minX = Math.min(minX, el.x)
    minY = Math.min(minY, el.y)
    maxX = Math.max(maxX, el.x + Math.max(1, el.width))
    maxY = Math.max(maxY, el.y + Math.max(1, el.height))
  }
  const w = Math.max(120, Math.ceil(maxX - minX))
  const h = Math.max(80, Math.ceil(maxY - minY))
  return { width: w, height: h }
}

/** Safe compact summary of a spec for aria labels and toast messages. */
export function canvasKindLabel(kind: CanvasCardKind): string {
  switch (kind) {
    case 'table': return '表格'
    case 'timeline': return '时间轴'
    case 'diagram': return '关系图'
    case 'freeform': return '笔记卡'
    case 'matrix': return '四象限矩阵'
    case 'cycle': return '循环图'
    case 'bar_chart': return '对比柱状图'
    case 'venn': return '概念交集图'
    case 'mermaid': return 'Mermaid 图'
    case 'scene': return '自由图解'
  }
}

function escapeMdCell(text: string): string {
  return String(text ?? '').replace(/\r?\n/g, '<br>').replace(/\|/g, '\\|').trim()
}

/** Convert a canvas card's semantic spec (or scene text fallback) into clean copyable Markdown. */
export function canvasItemToMarkdown(item: Pick<CanvasItem, 'title' | 'spec' | 'scene' | 'anchor'>): string {
  const spec = item.spec
  const lines: string[] = []
  const heading = (spec?.title || item.title || '').trim()
  if (heading) lines.push(`## ${heading}`, '')
  if (spec) {
    switch (spec.kind) {
      case 'table': {
        const cols = spec.columns.map(escapeMdCell)
        lines.push(`| ${cols.join(' | ')} |`)
        lines.push(`| ${cols.map(() => '---').join(' | ')} |`)
        spec.rows.forEach((row, rIdx) => {
          const cells = cols.map((_, cIdx) => escapeMdCell(row[cIdx] ?? ''))
          const cites = formatCitationsTag(spec.rowCitations?.[rIdx]).trim()
          if (cites && cells.length) cells[cells.length - 1] = cells[cells.length - 1] ? `${cells[cells.length - 1]} ${cites}` : cites
          lines.push(`| ${cells.join(' | ')} |`)
        })
        break
      }
      case 'timeline':
        for (const ev of spec.events) {
          const cites = formatCitationsTag(ev.citationIds)
          lines.push(`- **${ev.time}** — ${ev.label}${cites}${ev.detail ? `：${ev.detail}` : ''}`)
        }
        break
      case 'diagram': {
        lines.push('```mermaid', `flowchart ${spec.direction === 'LR' ? 'LR' : 'TB'}`)
        for (const n of spec.nodes) {
          const safeId = n.id.replace(/[^A-Za-z0-9_]/g, '_')
          const label = (n.label + formatCitationsTag(n.citationIds)).replace(/"/g, "'")
          lines.push(`  ${safeId}["${label}"]`)
        }
        for (const e of spec.edges) {
          const from = e.from.replace(/[^A-Za-z0-9_]/g, '_')
          const to = e.to.replace(/[^A-Za-z0-9_]/g, '_')
          lines.push(e.label ? `  ${from} -->|${e.label}| ${to}` : `  ${from} --> ${to}`)
        }
        lines.push('```')
        break
      }
      case 'freeform':
        for (const b of spec.blocks) {
          if (b.heading?.trim()) lines.push(`### ${b.heading.trim()}`, '')
          lines.push(`${b.body.trim()}${formatCitationsTag(b.citationIds)}`, '')
        }
        break
      case 'matrix':
        if (spec.xAxis || spec.yAxis) {
          lines.push(`*轴说明：${spec.xAxis ? `${spec.xAxis[0]} ↔ ${spec.xAxis[1]}` : ''}${spec.xAxis && spec.yAxis ? ' · ' : ''}${spec.yAxis ? `${spec.yAxis[0]} ↕ ${spec.yAxis[1]}` : ''}*`, '')
        }
        for (const q of spec.quadrants) {
          lines.push(`### ${q.label}${formatCitationsTag(q.citationIds)}`)
          for (const it of q.items) lines.push(`- ${it}`)
          lines.push('')
        }
        break
      case 'cycle':
        spec.steps.forEach((st, i) => {
          lines.push(`${i + 1}. **${st.label}**${formatCitationsTag(st.citationIds)}${st.detail ? `：${st.detail}` : ''}`)
        })
        lines.push('')
        break
      case 'bar_chart': {
        const unitLabel = spec.unit ? ` (${spec.unit})` : ''
        lines.push(`| 项目 | 数值${unitLabel} | 说明 |`, '| --- | --- | --- |')
        for (const bar of spec.bars) {
          lines.push(`| ${escapeMdCell(bar.label)}${formatCitationsTag(bar.citationIds)} | ${bar.value} | ${escapeMdCell(bar.note ?? '')} |`)
        }
        break
      }
      case 'venn':
        for (const s of spec.sets) {
          lines.push(`### ${s.label}${formatCitationsTag(s.citationIds)}`)
          for (const it of s.items ?? []) lines.push(`- ${it}`)
          lines.push('')
        }
        if (spec.overlap?.trim()) lines.push(`**共同交集**：${spec.overlap.trim()}`, '')
        break
      case 'mermaid':
        lines.push('```mermaid', spec.source.trim(), '```')
        break
      case 'scene': {
        if (spec.subtitle?.trim()) lines.push(`*${spec.subtitle.trim()}*`, '')
        const seen = new Set<string>()
        for (const p of spec.primitives) {
          if (p.type === 'text' && p.text.trim()) {
            const t = p.text.trim() + formatCitationsTag(p.citationIds)
            if (!seen.has(t)) { seen.add(t); lines.push(`- ${t}`) }
          } else if ((p.type === 'rect' || p.type === 'ellipse' || p.type === 'diamond') && p.label?.trim()) {
            const t = p.label.trim() + formatCitationsTag(p.citationIds) + (p.sublabel?.trim() ? `（${p.sublabel.trim()}）` : '')
            if (!seen.has(t)) { seen.add(t); lines.push(`- ${t}`) }
          }
        }
        break
      }
    }
    if (spec.footer?.trim()) lines.push('', `> ${spec.footer.trim()}`)
  } else if (item.scene?.elements?.length) {
    const texts = item.scene.elements
      .filter((el) => el.type === 'text' && !el.isDeleted && typeof el.text === 'string')
      .map((el) => String(el.text).trim())
      .filter(Boolean)
    lines.push(...texts)
  } else if (item.anchor.quote.trim()) {
    lines.push(`> ${item.anchor.quote.trim()}`)
  }
  return lines.join('\n').trim()
}
