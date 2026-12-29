import type { CanvasSceneData } from '../../../shared/canvas'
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
    elements: scene.elements as unknown as Parameters<ExcalidrawModule['exportToCanvas']>[0]['elements'],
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
