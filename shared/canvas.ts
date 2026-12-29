/**
 * Shared types and deterministic semantic-to-Excalidraw compiler for desk canvas cards.
 * Runs cleanly in both Cloudflare Workers (no DOM) and browsers.
 * Default visual style: handwritten fountain-pen study card (Excalifont / Xiaolai, roughness: 1).
 */

export type CanvasCardKind = 'table' | 'timeline' | 'diagram' | 'freeform'
export type CanvasSide = 'left' | 'right' | 'free'
export type CanvasStatus = 'running' | 'ready' | 'failed'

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

export type CanvasSpec =
  | CanvasTableSpec
  | CanvasTimelineSpec
  | CanvasDiagramSpec
  | CanvasFreeformSpec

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

export const DEFAULT_CARD_WORLD_WIDTH = 7.6
export const DEFAULT_CARD_GAP = 0.9
export const DEFAULT_CARD_ROTATION = -0.022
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

function formatCitationsTag(ids?: number[]): string {
  if (!ids || !ids.length) return ''
  const uniq = [...new Set(ids.filter(n => Number.isInteger(n) && n > 0))].sort((a, b) => a - b)
  return uniq.length ? ' ' + uniq.map(n => `[${n}]`).join('') : ''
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
    return `a${String(order).padStart(4, '0')}`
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
    round?: boolean
    strokeStyle?: 'solid' | 'dashed' | 'dotted'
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
      strokeStyle: opts.strokeStyle ?? 'solid',
      roundness: opts.round ? { type: 3 } : null,
      groupIds: opts.groupIds ?? [],
      ...(opts.index ? { index: opts.index } : {}),
    }, opts.idPrefix ?? 'rc')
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
    index: 'a0000',
  })
  // Put background strictly behind all content elements for painter's order rendering.
  const withoutBg = b.elements.slice(0, -1)
  return {
    elements: [bg, ...withoutBg],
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
  }
}

/** Compute tight bounding box of non-deleted Excalidraw elements for safe resizing/rendering. */
export function sceneBounds(scene: Pick<CanvasSceneData, 'elements' | 'width' | 'height'>): { width: number; height: number } {
  const live = scene.elements.filter(el => !el.isDeleted)
  if (!live.length) return { width: scene.width || 640, height: scene.height || 400 }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const el of live) {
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
  }
}
