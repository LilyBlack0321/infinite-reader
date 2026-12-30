import {
  CANVAS_PAPER_THEME,
  estimateTextWidth,
  fractionalOrderKey,
  normalizeElementOrderKeys,
  wrapCanvasText,
  wrapWithPaperCard,
  type CanvasMermaidSpec,
  type CanvasSceneData,
  type ExcalidrawElementLike,
} from '../../../shared/canvas'
import { assetUrl } from '../embed'

type ExcalidrawModule = typeof import('@excalidraw/excalidraw')

let modulePromise: Promise<ExcalidrawModule> | null = null

/**
 * Configure Excalidraw's self-hosted asset path before dynamically importing it,
 * guaranteeing zero external esm.sh font fetches (mainland China / offline PWA / CSP safe).
 */
export function loadExcalidraw(): Promise<ExcalidrawModule> {
  if (!modulePromise) {
    const base = assetUrl('/excalidraw-assets/')
    const normalized = base.endsWith('/') ? base : base + '/'
    ;(window as { EXCALIDRAW_ASSET_PATH?: string }).EXCALIDRAW_ASSET_PATH = normalized
    modulePromise = import('@excalidraw/excalidraw').catch((err) => {
      modulePromise = null
      throw err
    })
  }
  return modulePromise
}

const NEUTRAL_DARK = new Set(['#000', '#000000', '#1e1e1e', '#222', '#222222', '#333', '#333333', '#111', '#111111'])
const MERMAID_DEFAULT_FILL = new Set(['#ececff', '#ffffde', '#ffffff', '#fff', '#f9f9f9', '#eee', '#eeeeee', '#f4f4f4', 'transparent'])

function warmRestyleMermaidElements(elements: ExcalidrawElementLike[]): ExcalidrawElementLike[] {
  return elements.map((el) => {
    const stroke = String(el.strokeColor ?? '').toLowerCase()
    const fill = String(el.backgroundColor ?? '').toLowerCase()
    if (el.type === 'text') {
      return {
        ...el,
        fontFamily: CANVAS_PAPER_THEME.fontFamily,
        strokeColor: !stroke || NEUTRAL_DARK.has(stroke) ? CANVAS_PAPER_THEME.ink : el.strokeColor,
      }
    }
    if (el.type === 'line' || el.type === 'arrow') {
      return {
        ...el,
        roughness: CANVAS_PAPER_THEME.roughness,
        strokeColor: !stroke || NEUTRAL_DARK.has(stroke) ? CANVAS_PAPER_THEME.accentStroke : el.strokeColor,
      }
    }
    const accentShape = el.type === 'diamond' || el.type === 'ellipse'
    return {
      ...el,
      roughness: CANVAS_PAPER_THEME.roughness,
      strokeColor: !stroke || NEUTRAL_DARK.has(stroke) ? (accentShape ? CANVAS_PAPER_THEME.accentStroke : CANVAS_PAPER_THEME.stroke) : el.strokeColor,
      backgroundColor: !fill || MERMAID_DEFAULT_FILL.has(fill)
        ? (accentShape ? CANVAS_PAPER_THEME.nodeAccentFill : CANVAS_PAPER_THEME.nodeFill)
        : el.backgroundColor,
    }
  })
}

function makeTitleElement(x: number, y: number, w: number, text: string): { el: ExcalidrawElementLike; height: number } {
  const fontSize = 20
  const lineHeight = 1.3
  const lines = wrapCanvasText(text, w, fontSize)
  const joined = lines.join('\n')
  const height = Math.max(fontSize * lineHeight, lines.length * fontSize * lineHeight)
  const el: ExcalidrawElementLike = {
    id: `mmd_title_${Math.abs(Math.round(estimateTextWidth(text, 10) * 100))}`,
    type: 'text',
    x,
    y,
    width: w,
    height,
    angle: 0,
    strokeColor: CANVAS_PAPER_THEME.ink,
    backgroundColor: 'transparent',
    fillStyle: 'solid',
    strokeWidth: 1,
    strokeStyle: 'solid',
    roughness: CANVAS_PAPER_THEME.roughness,
    opacity: 100,
    groupIds: [],
    frameId: null,
    index: fractionalOrderKey(1),
    roundness: null,
    seed: 17,
    version: 1,
    versionNonce: 19,
    isDeleted: false,
    boundElements: null,
    updated: 1,
    link: null,
    locked: false,
    text: joined,
    originalText: joined,
    fontSize,
    fontFamily: CANVAS_PAPER_THEME.fontFamily,
    textAlign: 'left',
    verticalAlign: 'top',
    containerId: null,
    lineHeight,
    autoResize: false,
  }
  return { el, height }
}

/**
 * Compile a Mermaid diagram spec directly in the browser via @excalidraw/mermaid-to-excalidraw
 * and restyle it into a warm handwritten study card ready for persistence and editing.
 */
export async function compileMermaidSceneInBrowser(spec: CanvasMermaidSpec): Promise<CanvasSceneData> {
  const [excalidraw, m2e] = await Promise.all([
    loadExcalidraw(),
    import('@excalidraw/mermaid-to-excalidraw'),
  ])
  const parsed = await m2e.parseMermaidToExcalidraw(spec.source, {
    themeVariables: { fontSize: '15px' },
    maxEdges: 120,
    maxTextSize: 12000,
  })
  if (!parsed.elements.length) {
    throw new Error('Mermaid produced no editable elements')
  }
  const hasImage = parsed.elements.some((el) => (el as { type?: string }).type === 'image')
  if (hasImage) {
    throw new Error('Mermaid diagram type requires bitmap fallback')
  }
  const raw = excalidraw.convertToExcalidrawElements(parsed.elements, { regenerateIds: true }) as unknown as ExcalidrawElementLike[]
  const styled = warmRestyleMermaidElements(raw)

  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const el of styled) {
    if (el.isDeleted) continue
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
  if (!Number.isFinite(minX)) {
    throw new Error('Mermaid produced empty bounds')
  }

  const margin = 30
  const contentW = Math.max(360, maxX - minX)
  const contentH = Math.max(120, maxY - minY)
  const cardW = Math.min(1240, Math.max(540, Math.ceil(contentW + margin * 2)))
  const titleRes = makeTitleElement(margin, margin, cardW - margin * 2, spec.title || 'Mermaid 图表')
  const startY = margin + titleRes.height + 18
  const shiftX = Math.round((margin + (cardW - margin * 2 - (maxX - minX)) / 2 - minX) * 10) / 10
  const shiftY = Math.round((startY - minY) * 10) / 10

  const shifted = styled.map((el) => ({
    ...el,
    x: Math.round((el.x + shiftX) * 10) / 10,
    y: Math.round((el.y + shiftY) * 10) / 10,
  }))
  return wrapWithPaperCard([titleRes.el, ...shifted], cardW, startY + contentH + 10, spec.title, spec.footer, margin)
}

/**
 * Render an Excalidraw scene into a crisp offscreen canvas for Three.js paper-card texturing.
 * Dynamic oversampling keeps handwritten Chinese strokes sharp under perspective tilt and zoom.
 */
export async function bakeCanvasCardTexture(
  scene: CanvasSceneData,
  pixelScale = 2.5,
): Promise<HTMLCanvasElement> {
  const mod = await loadExcalidraw()
  const maxDim = 2560
  const safeScale = Math.min(3.5, Math.max(1.25, pixelScale))
  return mod.exportToCanvas({
    elements: normalizeElementOrderKeys(scene.elements) as unknown as Parameters<ExcalidrawModule['exportToCanvas']>[0]['elements'],
    appState: {
      viewBackgroundColor: 'transparent',
      exportBackground: false,
      exportWithDarkMode: false,
    },
    files: null,
    exportPadding: 4,
    getDimensions: (cw: number, ch: number) => {
      const targetScale = Math.min(safeScale, maxDim / Math.max(1, cw, ch))
      return {
        width: Math.max(128, Math.round(cw * targetScale)),
        height: Math.max(96, Math.round(ch * targetScale)),
        scale: targetScale,
      }
    },
  })
}
