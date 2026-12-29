import type { WheelMode } from '../settings'
import { desktopViewOf } from '../book/readingPosition.ts'

/** Pan coordinates are in desk units, so a change of window size only
 * changes the fitted scale. Ignore stale views that would hide the book. */
export function restoredBookView(value: unknown, book: { W: number; H: number }, fitHeight: number, aspect: number) {
  const view = desktopViewOf(value)
  if (!view) return
  const { x, y, zoom } = view
  const margin = fitHeight * 0.45 / zoom
  if (Math.abs(x) > book.W + margin * aspect || Math.abs(y) > book.H / 2 + margin) return
  return view
}

/** Keep mouse-wheel and modified-wheel zoom gentle in all desktop platforms. */
export function readerWheelZoom(
  event: Pick<WheelEvent, 'deltaMode' | 'deltaY'>,
  viewport: { clientHeight: number },
) {
  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientHeight : 1
  // About 10% per 100px, with a bounded step for coarse wheels and fast scroll bursts.
  const delta = Math.max(-120, Math.min(120, event.deltaY * unit))
  return Math.exp(-delta * .001)
}

export function wheelIntent(
  event: Pick<WheelEvent, 'deltaMode' | 'deltaX' | 'deltaY' | 'ctrlKey' | 'metaKey'>,
  viewport: { clientWidth: number; clientHeight: number },
) {
  // Pixel deltas cannot identify the device: fast trackpad sweeps can look exactly
  // like mouse wheels. Only an explicit pinch/modifier requests zoom.
  if (event.ctrlKey || event.metaKey) {
    return { kind: 'zoom' as const, factor: Math.exp(-event.deltaY * .0105) }
  }
  const unitX = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientWidth : 1
  const unitY = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientHeight : 1
  return { kind: 'pan' as const, x: event.deltaX * unitX, y: event.deltaY * unitY }
}

/** Safari delivers trackpad pinches as gesture events rather than only Ctrl+wheel. */
export interface WebKitGesture extends Event {
  scale: number
  clientX?: number
  clientY?: number
}

export function readerWheelIntent(
  event: Pick<WheelEvent, 'deltaMode' | 'deltaX' | 'deltaY' | 'ctrlKey' | 'metaKey'>,
  viewport: { clientWidth: number; clientHeight: number },
  platform = typeof navigator === 'undefined' ? '' : navigator.platform,
  mode: WheelMode = /Mac/i.test(platform) ? 'pan' : 'zoom',
) {
  // Ctrl, Command and trackpad pinches always zoom, including in page mode.
  if (mode === 'zoom' || event.ctrlKey || event.metaKey) {
    return { kind: 'zoom' as const, factor: readerWheelZoom(event, viewport) }
  }
  if (mode === 'turn') return { kind: 'turn' as const }
  return wheelIntent(event, viewport)
}

/** Combine fine wheel deltas and ignore the inertial tail of a trackpad swipe. */
export class WheelPageGesture {
  private lastEvent = -Infinity
  private lastTurn = -Infinity
  private distance = 0
  private latched = false

  push(e: Pick<WheelEvent, 'deltaMode' | 'deltaX' | 'deltaY' | 'timeStamp'>): 1 | -1 | null {
    if (!e.deltaY || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return null
    const gap = e.timeStamp - this.lastEvent
    this.lastEvent = e.timeStamp
    const coarse = e.deltaMode !== 0 || Math.abs(e.deltaY) >= 60
    if (gap >= 160 || (coarse && gap >= 60)) this.latched = false
    if (gap >= 160 || e.deltaY * this.distance < 0) this.distance = 0
    if (this.latched || e.timeStamp - this.lastTurn < 140) return null
    this.distance += e.deltaY
    if (!coarse && Math.abs(this.distance) < 36) return null
    this.lastTurn = e.timeStamp
    this.distance = 0
    this.latched = true
    return e.deltaY > 0 ? 1 : -1
  }
}
