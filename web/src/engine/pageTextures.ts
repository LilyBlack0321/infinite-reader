import { getLocale } from '../i18n/runtime.ts'
import * as THREE from 'three'
import type { Annotation } from '../book/annotations'
import { decodeBoundedBitmap } from '../book/bitmapPool'
import type { Paginated, Page } from '../book/layout'
import { renderPage } from '../book/pageRender'
import { startNovelIndex } from '../book/novelIndexRunner'
import type { PlaceHighlight } from '../book/placeHighlights'
import type { FontSpec, FromWorker, ToWorker } from '../book/pageWorker'
import garamondLatin from '@fontsource-variable/eb-garamond/files/eb-garamond-latin-wght-normal.woff2?url'
import garamondLatinExt from '@fontsource-variable/eb-garamond/files/eb-garamond-latin-ext-wght-normal.woff2?url'
import garamondLatinItalic from '@fontsource-variable/eb-garamond/files/eb-garamond-latin-wght-italic.woff2?url'
import garamondLatinExtItalic from '@fontsource-variable/eb-garamond/files/eb-garamond-latin-ext-wght-italic.woff2?url'

export const TEX_SCALE = 2
const MAX_IMAGE_CACHE = 12
const SEEK_CANVAS_BYTES = 72 * 1024 * 1024
type SeekCanvas = { label: string; side: number; masked: boolean; canvas: HTMLCanvasElement }
type EdgeFan = { from: number; start: number }

const LATIN = 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD'
const LATIN_EXT =
  'U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF'
const FONTS: FontSpec[] = [
  { url: garamondLatin, style: 'normal', range: LATIN },
  { url: garamondLatinExt, style: 'normal', range: LATIN_EXT },
  { url: garamondLatinItalic, style: 'italic', range: LATIN },
  { url: garamondLatinExtItalic, style: 'italic', range: LATIN_EXT },
]

const placeholder = (() => {
  const c = document.createElement('canvas')
  c.width = c.height = 4
  const g = c.getContext('2d')!
  g.fillStyle = '#fff'
  g.fillRect(0, 0, 4, 4)
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  return t
})()

interface Job {
  page: number
  /** lower runs first: 0 = a page the reader is looking at or about to see */
  prio: number
}

export interface PageTextureProvider {
  readonly pageCount: number
  onTextureReady?: () => void
  onPageHydrated?: (page: number) => void
  setAnisotropy(n: number): void
  setMarks(marks: Annotation[], touched?: Set<number>): void
  setPlaceMarks(placeMarks: PlaceHighlight[], touched?: Set<number>): void
  setZoom?(zoom: number, visiblePages: readonly number[]): void
  primeSpread(turned: number): void
  get(index: number): THREE.Texture
  prefetchAround(turned: number, span?: number, dir?: number): void
  dispose(): void
}

/**
 * Page textures, rasterised in a worker (OffscreenCanvas) so that turning many leaves never blocks the main thread.
 * A texture is handed out immediately (blank paper) and swapped for the finished bitmap when the worker is done.
 */
export class PageTextures implements PageTextureProvider {
  /** finished textures (LRU, most recent last) */
  private cache = new Map<number, THREE.Texture>()
  // Old faces stay on the departing sheets only. They must never enter
  // the new window's cache or overwrite a page returned by the worker.
  private departing = new Map<number, THREE.Texture>()
  private wanted = new Set<number>()
  private marks: Annotation[] = []
  private placeMarks: PlaceHighlight[] = []
  private maxAniso = 8
  private worker: Worker | null = null
  private nextId = 1
  private inflight = new Map<number, { page: number; version: number }>()
  private pending = new Map<number, Job>()
  private version = new Map<number, number>()
  private active = 0
  private focus = 0
  private bound = new Set<number>()
  private syncRaf = 0
  private seekTimer = 0
  /** called whenever a texture finished, so the owner can rebind it and redraw */
  onTextureReady?: () => void

  private pag: Paginated
  private title: string
  private author: string
  private images: Map<string, ImageBitmap>
  private getImage?: (path: string) => Promise<Blob | null | undefined>
  private bitmapCache = new Map<string, ImageBitmap>()
  private inflightImages = new Map<string, Promise<ImageBitmap | null>>()
  private disposed = false
  private releaseIndex?: () => void
  private seekCanvases?: Map<Page['lines'], SeekCanvas>
  private maskText = false
  private limit: number

  constructor(
    pag: Paginated,
    title: string,
    author: string,
    images: Map<string, ImageBitmap>,
    limit = 16,
    getImage?: (path: string) => Promise<Blob | null | undefined>,
    previous?: PageTextures,
  ) {
    this.pag = pag
    this.title = title
    this.author = author
    this.images = images
    this.getImage = getImage
    this.limit = limit
    if (import.meta.env.VITE_BACKEND === 'local' && pag.chapterWindow && pag.novelIndex) {
      this.releaseIndex = startNovelIndex(pag, pag.novelIndex, FONTS)
      if (!pag.config.singlePage) {
        this.seekCanvases = previous?.pag.novelIndex === pag.novelIndex && previous.title === title
          ? previous.seekCanvases : new Map()
      }
    }
    this.resolveFolios(pag)
    if (typeof Worker !== 'undefined' && typeof OffscreenCanvas !== 'undefined') {
      try {
        // Keep the worker's decoded CJK fonts across chapter jumps. Never
        // take a worker with in-flight pages belonging to the old window.
        let w: Worker
        if (pag.chapterWindow && pag.novelIndex && previous?.pag.novelIndex === pag.novelIndex &&
            previous.worker && !previous.active) {
          w = previous.worker
          previous.worker = null
        } else {
          w = new Worker(new URL('../book/pageWorker.ts', import.meta.url), { type: 'module' })
        }
        this.worker = w
        w.onmessage = (e: MessageEvent<FromWorker>) => this.onMessage(e.data)
        w.onerror = () => this.dropWorker()
        w.onmessageerror = () => this.dropWorker()
        w.postMessage({ t: 'init', locale: getLocale(), fonts: [...FONTS, ...(pag.fonts ?? [])] } satisfies ToWorker)
      } catch {
        this.dropWorker()
      }
    }
  }

  private resolveFolios(pag: Paginated) {
    if (!pag.resolveFolios) return
    const cancelled = () => this.disposed || this.pag !== pag
    pag.foliosReady = pag.resolveFolios(cancelled).then(() => {
      if (cancelled() || pag.config.singlePage) return
      this.repaintPages()
    }).catch(() => { /* Keep chapter-relative labels if the count cannot finish. */ })
  }

  matchesPage(next: Paginated, shift: number, i: number) {
    const a = this.pag.pages[i], b = next.pages[i + shift]
    // Front matter is recreated with each window, even when the identical
    // title sheet is still visible behind the first departing page.
    return !!a && !!b && (a.special ? a.special === b.special : a.lines === b.lines && a.label === b.label)
  }

  /** Shift the addresses of already painted pages, never the pixels. Keep
   * the same page worker and ignore replies for anything that fell out. */
  slideWindow(next: Paginated, shift: number) {
    if (this.departing.size && shift) {
      this.departing = new Map([...this.departing].map(([i, texture]) => [i + shift, texture]))
    }
    const same = (i: number) => this.matchesPage(next, shift, i)
    const keep = new Map<number, THREE.Texture>()
    for (const [i, texture] of this.cache) {
      if (same(i)) keep.set(i + shift, texture)
      else {
        if (texture.image instanceof ImageBitmap) texture.image.close()
        texture.dispose()
      }
    }
    this.cache = keep
    this.bound.clear()
    this.focus += shift
    this.wanted = new Set([...this.wanted].filter(same).map(i => i + shift))
    this.version = new Map([...this.version].filter(([i]) => same(i)).map(([i, v]) => [i + shift, v]))
    this.pending = new Map([...this.pending.values()].filter(j => same(j.page)).map(j =>
      [j.page + shift, { ...j, page: j.page + shift }]))
    for (const [id, job] of this.inflight) {
      if (same(job.page)) job.page += shift
      else this.inflight.delete(id)
    }
    this.adoptWindow(next)
  }

  // Carry the visible spread and any already-warm neighbouring faces
  // through the turn. Never substitute a face of the final spread.
  private holdDeparting({ from, start }: EdgeFan, turned: number) {
    const dir = Math.sign(turned - start)
    for (let leaf = start; leaf !== turned; leaf += dir) {
      for (const index of [2 * leaf - 1, 2 * leaf]) {
        const old = index + 2 * (from - start)
        const texture = this.cache.get(old)
        if (!texture) continue
        this.departing.set(index, texture)
        this.cache.delete(old)
      }
    }
  }

  /** Paint both exposed faces before invalidating the previous spread. The
   * caller has checked that the source, layout, fonts and book are the same. */
  jumpWindow(next: Paginated, turned: number, fan?: EdgeFan) {
    const spread = next.pages.slice(Math.max(0, 2 * turned - 1), 2 * turned + 1)
    const ready = spread.map(pg => this.paint(pg, this.images, true))
    this.releaseDeparting()
    if (fan) this.holdDeparting(fan, turned)
    this.clearTextures()
    this.focus = 2 * turned
    this.wanted.clear()
    this.bound.clear()
    this.version.clear()
    this.pending.clear()
    // Keep the active count and monotonic request IDs. Outstanding replies
    // release their worker slots but cannot overwrite a new page at that ID.
    this.inflight.clear()
    this.adoptWindow(next)
    spread.forEach((pg, i) => this.finish(pg.index, ready[i], false))
    this.deferPrefetch()
  }

  releaseDeparting() {
    if (!this.departing.size) return false
    for (const texture of this.departing.values()) {
      if (texture.image instanceof ImageBitmap) texture.image.close()
      texture.dispose()
    }
    this.departing.clear()
    return true
  }

  private deferPrefetch() {
    // During rapid seeks let the new spread reach the screen before sending
    // thousands of words for hidden faces. An actual turn bypasses the delay.
    cancelAnimationFrame(this.syncRaf)
    this.syncRaf = 0
    window.clearTimeout(this.seekTimer)
    this.seekTimer = window.setTimeout(() => this.resumePrefetch(), 100)
  }

  private resumePrefetch() {
    window.clearTimeout(this.seekTimer)
    this.seekTimer = 0
    if (this.worker) this.pump()
    else if (this.pending.size) this.flushSync()
  }

  private adoptWindow(next: Paginated) {
    const old = this.pag
    next.indexReady = old.indexReady
    this.pag = next
    if (this.worker && next.fonts?.some(f => !old.fonts?.some(a => a.url === f.url))) {
      this.worker.postMessage({ t: 'init', locale: getLocale(), fonts: [...FONTS, ...next.fonts] } satisfies ToWorker)
    }
    this.resolveFolios(next)
  }

  setAnisotropy(n: number) {
    this.maxAniso = n
  }

  // Only crossing the default/custom boundary needs a repaint. Subsequent color
  // changes share the same raster, pagination, seek cache and in-flight requests.
  setTextMask(enabled: boolean) {
    if (this.maskText === enabled) return
    this.maskText = enabled
    this.repaintPages()
  }

  private repaintPages() {
    const pages = new Set([...this.cache.keys(), ...this.wanted])
    for (const job of this.inflight.values()) pages.add(job.page)
    // request() can dispatch immediately. Give the exposed spread the first
    // two worker slots before scheduling the rest of the cache.
    if (pages.delete(this.focus)) this.request(this.focus, 0)
    if (!this.pag.config.singlePage && pages.delete(this.focus - 1)) this.request(this.focus - 1, 0)
    for (const page of pages) this.request(page, this.bound.has(page) ? 0 : 1)
  }

  setMarks(marks: Annotation[], touched?: Set<number>) {
    this.marks = marks
    const pages = touched ?? new Set(this.cache.keys())
    for (const p of pages) if (this.cache.has(p)) this.request(p, 0)
  }

  setPlaceMarks(placeMarks: PlaceHighlight[], touched?: Set<number>) {
    this.placeMarks = placeMarks
    const pages = touched ?? new Set(this.cache.keys())
    for (const p of pages) if (this.cache.has(p)) this.request(p, 0)
  }

  get pageCount() {
    return this.pag.pages.length
  }

  private pageImagePaths(pg: Page): string[] {
    const paths = new Set<string>()
    for (const im of pg.images) paths.add(im.path)
    for (const line of pg.lines) {
      for (const word of line.words) {
        if (word.inlineImage) paths.add(word.inlineImage.path)
      }
    }
    return [...paths]
  }

  private collectImages(pg: Page): { map: Map<string, ImageBitmap>; needed: Set<string>; missing: string[] } {
    const map = new Map<string, ImageBitmap>()
    const needed = new Set<string>()
    const missing: string[] = []
    for (const path of this.pageImagePaths(pg)) {
      needed.add(path)
      const supplied = this.images.get(path)
      if (supplied) {
        map.set(path, supplied)
        continue
      }
      const cached = this.bitmapCache.get(path)
      if (cached) {
        // Touch LRU order.
        this.bitmapCache.delete(path)
        this.bitmapCache.set(path, cached)
        map.set(path, cached)
        continue
      }
      missing.push(path)
    }
    return { map, needed, missing }
  }

  private evictBitmaps(protect?: ReadonlySet<string>) {
    if (this.bitmapCache.size <= MAX_IMAGE_CACHE) return
    for (const [key, bmp] of [...this.bitmapCache.entries()]) {
      if (this.bitmapCache.size <= MAX_IMAGE_CACHE) break
      if (protect?.has(key)) continue
      this.bitmapCache.delete(key)
      bmp.close()
    }
  }

  private loadBitmap(path: string): Promise<ImageBitmap | null> {
    const supplied = this.images.get(path)
    if (supplied) return Promise.resolve(supplied)
    const cached = this.bitmapCache.get(path)
    if (cached) {
      this.bitmapCache.delete(path)
      this.bitmapCache.set(path, cached)
      return Promise.resolve(cached)
    }
    const existing = this.inflightImages.get(path)
    if (existing) return existing
    const reader = this.getImage
    if (!reader) return Promise.resolve(null)
    const task = (async () => {
      try {
        const blob = await reader(path)
        if (!blob || this.disposed) return null
        const bmp = await decodeBoundedBitmap(blob)
        if (!bmp) return null
        if (this.disposed) {
          bmp.close()
          return null
        }
        const prev = this.bitmapCache.get(path)
        if (prev && prev !== bmp) prev.close()
        this.bitmapCache.delete(path)
        this.bitmapCache.set(path, bmp)
        return bmp
      } catch {
        return null
      } finally {
        this.inflightImages.delete(path)
      }
    })()
    this.inflightImages.set(path, task)
    return task
  }

  /** Paint the exposed text before replacing a novel window. The worker
   * prepares reverse faces and prepareTurn covers immediate turns. */
  primeSpread(turned: number, fan?: EdgeFan) {
    // A direct seek replaces the previous set of physical leaves.
    if (this.releaseDeparting()) this.onTextureReady?.()
    if (fan) this.holdDeparting(fan, turned)
    this.bound.clear()
    if (this.pag.chapterWindow) {
      // A bound provider is seeking inside the current window. Opening a
      // book still starts its first batch of background pages immediately.
      if (this.onTextureReady && !this.pag.config.singlePage) this.deferPrefetch()
      this.paintMissing(turned, 2 * turned - (this.pag.config.singlePage ? 0 : 1), 2 * turned, true)
    } else {
      this.paintMissing(turned, 2 * turned - 2, 2 * turned + 1)
    }
  }

  /** Pages in the air can still be visible far behind the leading spread.
   * Pin their textures only until the corresponding meshes are released. */
  setBoundPages(pages: Set<number>) {
    this.bound = pages
    this.evict()
  }

  prepareTurn(turned: number, single: boolean, dir: number) {
    // Never wait for the worker (possibly still loading fonts) for the
    // exposed faces. Usually both are already warm from the preceding turn.
    this.paintMissing(turned, 2 * turned - (single ? 0 : 1), 2 * turned)
    this.prefetchAround(turned, 3, dir)
    if (this.seekTimer) this.resumePrefetch()
  }

  private paintMissing(turned: number, first: number, last: number, seek = false) {
    this.focus = 2 * turned
    for (let page = first; page <= last; page++) {
      const pg = this.pag.pages[page]
      if (!pg || this.cache.has(page) || this.departing.has(page)) continue
      this.pending.delete(page)
      this.version.set(page, (this.version.get(page) ?? 0) + 1)
      const { map, missing } = this.collectImages(pg)
      this.finish(page, this.paint(pg, map, seek))
      if (missing.length > 0 && this.getImage) {
        this.request(page, 0)
      }
    }
  }

  private paint(pg: Page, images: Map<string, ImageBitmap>, seek: boolean) {
    const marks = this.marksFor(pg), placeMarks = this.placeMarksFor(pg)
    // Never reuse a different page number, margin or annotated image.
    const recent = seek && !pg.special && !marks.length && !placeMarks.length ? this.seekCanvases : undefined
    const hit = recent?.get(pg.lines)
    const side = pg.index % 2
    const canvas = hit && hit.masked === this.maskText && hit.label === pg.label && hit.side === side ? hit.canvas : renderPage(pg, {
      cfg: this.pag.config, scale: TEX_SCALE, bookTitle: this.title, maskText: this.maskText,
      author: this.author, marks, placeMarks, images,
    }) as HTMLCanvasElement
    if (recent) {
      recent.delete(pg.lines)
      recent.set(pg.lines, { label: pg.label, side, masked: this.maskText, canvas })
      const capacity = Math.min(8, Math.floor(SEEK_CANVAS_BYTES / (canvas.width * canvas.height * 4)))
      while (recent.size > capacity) recent.delete(recent.keys().next().value!)
    }
    return canvas
  }

  private dropWorker() {
    this.worker?.terminate()
    this.worker = null
    this.inflight.clear()
    this.active = 0
    for (const p of this.wanted) this.request(p, 0)
    for (const p of this.cache.keys()) this.request(p, 1)
  }

  private marksFor(pg: Page) {
    return this.marks.filter((m) => m.locator.chapter === pg.chapter && m.locator.end > pg.start && m.locator.start < pg.end)
  }

  private placeMarksFor(pg: Page) {
    return this.placeMarks.filter((m) => m.locator.chapter === pg.chapter && m.locator.end > pg.start && m.locator.start < pg.end)
  }

  private request(page: number, prio: number) {
    this.version.set(page, (this.version.get(page) ?? 0) + 1)
    const cur = this.pending.get(page)
    if (!cur || prio < cur.prio) this.pending.set(page, { page, prio })
    if (this.worker) this.pump()
    else this.flushSync()
  }

  private takeNext() {
    let best: Job | undefined
    let bestScore = Infinity
    for (const j of this.pending.values()) {
      const score = j.prio * 100000 + Math.abs(j.page - this.focus)
      if (score < bestScore) {
        best = j
        bestScore = score
      }
    }
    if (!best) return undefined
    this.pending.delete(best.page)
    return best.page
  }

  /** without a worker support: raster one page per frame, so the main thread is at least never blocked for long */
  private flushSync() {
    if (this.syncRaf || this.seekTimer || this.disposed) return
    this.syncRaf = requestAnimationFrame(() => {
      this.syncRaf = 0
      if (this.disposed) return
      const page = this.takeNext()
      if (page === undefined) return
      const pg = this.pag.pages[page]
      if (pg) {
        const ver = this.version.get(page) ?? 0
        const { map, needed, missing } = this.collectImages(pg)
        if (missing.length > 0 && this.getImage) {
          void Promise.all(missing.map((p) => this.loadBitmap(p))).then(() => {
            if (this.disposed || ver !== (this.version.get(page) ?? 0)) return
            const refreshed = this.collectImages(pg)
            const canvas = this.paint(pg, refreshed.map, false)
            this.evictBitmaps(refreshed.needed)
            this.finish(page, canvas as HTMLCanvasElement)
          }).finally(() => {
            if (!this.disposed && this.pending.size) this.flushSync()
          })
          return
        }
        const canvas = this.paint(pg, map, false)
        this.evictBitmaps(needed)
        this.finish(page, canvas as HTMLCanvasElement)
      }
      if (this.pending.size) this.flushSync()
    })
  }

  private async dispatchWithImages(w: Worker, id: number, page: number, pg: Page, version: number, missing: string[]) {
    try {
      await Promise.all(missing.map((p) => this.loadBitmap(p)))
      if (this.disposed || this.worker !== w || version !== (this.version.get(page) ?? 0)) {
        this.inflight.delete(id)
        this.active = Math.max(0, this.active - 1)
        if (!this.disposed && this.worker === w) this.pump()
        return
      }
      const { map, needed } = this.collectImages(pg)
      const images: Record<string, ImageBitmap> = Object.fromEntries(map)
      w.postMessage({
        t: 'render',
        id,
        page: pg,
        cfg: this.pag.config,
        scale: TEX_SCALE,
        title: this.title,
        author: this.author,
        maskText: this.maskText,
        marks: this.marksFor(pg),
        placeMarks: this.placeMarksFor(pg),
        images,
      } satisfies ToWorker)
      this.evictBitmaps(needed)
    } catch {
      this.inflight.delete(id)
      this.active = Math.max(0, this.active - 1)
      if (!this.disposed && this.worker === w) this.pump()
    }
  }

  private pump() {
    const w = this.worker
    if (!w || this.seekTimer || this.disposed) return
    while (this.active < 2) {
      const page = this.takeNext()
      if (page === undefined) return
      const pg = this.pag.pages[page]
      if (!pg) continue
      const id = this.nextId++
      const version = this.version.get(page) ?? 0
      const { map, needed, missing } = this.collectImages(pg)
      this.inflight.set(id, { page, version })
      this.active++
      if (missing.length > 0 && this.getImage) {
        void this.dispatchWithImages(w, id, page, pg, version, missing)
        continue
      }
      const images: Record<string, ImageBitmap> = Object.fromEntries(map)
      w.postMessage({
        t: 'render',
        id,
        page: pg,
        cfg: this.pag.config,
        scale: TEX_SCALE,
        title: this.title,
        author: this.author,
        maskText: this.maskText,
        marks: this.marksFor(pg),
        placeMarks: this.placeMarksFor(pg),
        images,
      } satisfies ToWorker)
      this.evictBitmaps(needed)
    }
  }

  private onMessage(m: FromWorker) {
    if (m.t === 'ready') return
    if (m.t === 'fail') { this.dropWorker(); return }
    const job = this.inflight.get(m.id)
    this.inflight.delete(m.id)
    this.active = Math.max(0, this.active - 1)
    if (m.t === 'done') {
      const stale = !job || job.version !== (this.version.get(job.page) ?? 0)
      if (job && !stale) this.finish(job.page, m.bitmap)
      else m.bitmap.close()
    }
    this.pump()
  }

  private finish(page: number, image: HTMLCanvasElement | ImageBitmap, notify = true) {
    const existing = this.cache.get(page)
    if (existing) {
      const old = existing.image as unknown
      existing.image = image
      // A prepainted DOM canvas can later be replaced by a flipped worker bitmap.
      existing.flipY = image instanceof HTMLCanvasElement
      existing.needsUpdate = true
      if (old instanceof ImageBitmap) old.close()
    } else {
      const tex = new THREE.Texture(image)
      tex.flipY = false
      tex.colorSpace = THREE.SRGBColorSpace
      tex.anisotropy = this.maxAniso
      tex.generateMipmaps = true
      tex.minFilter = THREE.LinearMipmapLinearFilter
      tex.needsUpdate = true
      if (image instanceof HTMLCanvasElement) tex.flipY = true
      this.cache.set(page, tex)
      this.wanted.delete(page)
      this.evict()
    }
    if (notify) this.onTextureReady?.()
  }

  private evict() {
    while (this.cache.size > this.limit) {
      let victim: number | undefined
      let far = -1
      for (const k of this.cache.keys()) {
        if (this.bound.has(k)) continue
        const d = Math.abs(k - this.focus)
        if (d > far) {
          far = d
          victim = k
        }
      }
      if (victim === undefined) return
      const t = this.cache.get(victim)!
      if (t.image instanceof ImageBitmap) t.image.close()
      t.dispose()
      this.cache.delete(victim)
    }
  }

  get(index: number): THREE.Texture {
    const departing = this.departing.get(index)
    if (departing) return departing
    const tex = this.cache.get(index)
    if (tex) {
      this.cache.delete(index)
      this.cache.set(index, tex)
      return tex
    }
    if (index >= 0 && index < this.pag.pages.length && !this.wanted.has(index)) {
      this.wanted.add(index)
      this.request(index, 0)
    }
    return placeholder
  }

  /** warm pages around the reader, favouring the direction of travel, during idle frames */
  prefetchAround(turned: number, span = 3, dir = 0) {
    this.focus = 2 * turned
    // Flying sheets and the top three leaves on each side already pin
    // both faces. Don't paint extra bitmaps just to evict them immediately.
    const full = this.pag.chapterWindow && this.bound.size >= this.limit
    // Drop obsolete prefetch requests, leaving bound leaves and deliberate
    // repaints (e.g. a changed annotation) alone.
    for (const page of this.pending.keys()) {
      if (this.bound.has(page) || !this.wanted.has(page) || (!full && Math.abs(page - this.focus) <= 2 * span + 2)) continue
      this.pending.delete(page)
      this.wanted.delete(page)
    }
    for (let d = 0; d <= span; d++) {
      const order = dir >= 0 ? [turned + d, turned - 1 - d] : [turned - 1 - d, turned + d]
      for (const leaf of d === 0 ? [turned - 1, turned] : order) {
        if (leaf < 0) continue
        for (const p of [2 * leaf, 2 * leaf + 1]) {
          if (p >= this.pag.pages.length || this.cache.has(p)) continue
          if (full && !this.bound.has(p)) continue
          if (this.wanted.has(p)) {
            const job = this.pending.get(p)
            if (job && d <= 1) job.prio = 0
            continue
          }
          this.wanted.add(p)
          this.request(p, d <= 1 ? 0 : 1)
        }
      }
    }
  }

  private clearTextures() {
    for (const t of this.cache.values()) {
      if (t.image instanceof ImageBitmap) t.image.close()
      t.dispose()
    }
    this.cache.clear()
  }

  dispose() {
    this.disposed = true
    this.releaseIndex?.()
    cancelAnimationFrame(this.syncRaf)
    window.clearTimeout(this.seekTimer)
    this.worker?.terminate()
    this.worker = null
    this.releaseDeparting()
    this.clearTextures()
    for (const bmp of this.bitmapCache.values()) bmp.close()
    this.bitmapCache.clear()
    this.inflightImages.clear()
  }
}
