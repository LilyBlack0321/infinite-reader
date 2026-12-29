import type { Novel, Part } from '../md3/model.ts'
import type { Annotation } from './annotations.ts'
import type { LayoutConfig } from './layout.ts'
import type { FontAsset } from './fontCatalog.ts'
import type { Locale } from '../i18n/runtime.ts'

export interface IndexTask {
  config: LayoutConfig
  locale: Locale
  fonts: FontAsset[]
  parts: Part[]
  notes: Map<number, Annotation[]>
}
export type IndexBatch = { first: number; rows: Uint32Array[]; done: boolean }

const sources = new WeakMap<Novel, Promise<string | undefined>>()
const layouts = new WeakMap<Novel, Map<string, NovelIndex>>()

export async function fingerprint(data: ArrayBuffer) {
  const digest = await crypto.subtle.digest('SHA-256', data)
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
}

// A phone reimport may replace the contents without changing the book ID.
// Hash the bytes already read on open, never a title or a file name.
export function identifyNovel(novel: Novel, data: ArrayBuffer) {
  sources.set(novel, fingerprint(data).catch(() => undefined))
}

export function novelIndex(novel: Novel, key: string, notes: Map<number, Annotation[]>) {
  let entries = layouts.get(novel)
  if (!entries) layouts.set(novel, entries = new Map())
  const index = entries.get(key) ?? new NovelIndex(novel, key, notes)
  entries.delete(key)
  entries.set(key, index)
  if (entries.size > 3) entries.delete(entries.keys().next().value!)
  return index
}

/** Chapter-relative UTF-16 starts only. No text, worker or GPU resources are
 * retained by the persistent representation. Visible measurements win. */
export class NovelIndex {
  readonly novel: Novel
  readonly key: string
  readonly notes: Map<number, Annotation[]>
  readonly source?: Promise<string | undefined>
  readonly counts: Uint32Array
  readonly rows: Uint32Array[]
  private prefix?: Uint32Array
  private through = 0
  private waiting = new Map<() => void, number>()
  constructor(novel: Novel, key: string, notes: Map<number, Annotation[]>) {
    this.novel = novel
    this.key = key
    this.notes = notes
    this.source = sources.get(novel)
    this.counts = new Uint32Array(novel.parts.length)
    this.rows = new Array(novel.parts.length)
  }

  record(chapter: number, starts: Uint32Array) {
    if (!starts.length) return
    if (this.counts[chapter] !== starts.length) this.prefix = undefined
    this.counts[chapter] = starts.length
    this.rows[chapter] = starts
    if (chapter !== this.through) return
    while (this.counts[this.through]) this.through++
    for (const [wake, end] of this.waiting) if (this.through >= end) {
      this.waiting.delete(wake)
      wake()
    }
  }

  get complete() { return this.through === this.counts.length }

  // A chapter near the beginning can get its folios well before the last
  // batch. A failed or cancelled job must release all its waiters as well.
  async waitForPrefix(end: number, job: Promise<unknown>) {
    if (this.through >= end) return
    let wake!: () => void
    const counted = new Promise<void>(resolve => { wake = resolve })
    this.waiting.set(wake, end)
    try { await Promise.race([job, counted]) }
    finally { this.waiting.delete(wake) }
  }

  restore(rows: Uint32Array[]) {
    if (!Array.isArray(rows) || rows.length !== this.rows.length) return false
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i], known = this.rows[i]
      const part = this.novel.parts[i]
      const end = part.title.length + (part.body ? part.body.length + 1 : 0)
      if (!(row instanceof Uint32Array) || row[0] !== 0 || row.some((v, j) => v > end || (j > 0 && v < row[j - 1]))) return false
      if (known && (known.length !== row.length || known.some((v, j) => v !== row[j]))) return false
    }
    rows.forEach((row, i) => this.record(i, row))
    return true
  }

  private offsets() {
    if (!this.complete) return
    if (!this.prefix) {
      this.prefix = new Uint32Array(this.counts.length + 1)
      for (let i = 0; i < this.counts.length; i++) this.prefix[i + 1] = this.prefix[i] + this.counts[i]
    }
    return this.prefix
  }

  pagesBefore(chapter: number) {
    return this.offsets()?.[chapter]
  }

  get bodyPages() {
    return this.pagesBefore(this.counts.length)
  }

  // Convert the nearest hidden page to a global bound, then search the
  // prefix sums instead of walking chapters for every mouse movement.
  target(dir: 1 | -1, ratio: number, chapter: number, page: number) {
    const prefix = this.offsets()
    if (!prefix || chapter < 0 || chapter > this.counts.length || !Number.isFinite(ratio)) return
    const total = prefix[this.counts.length]
    const first = dir > 0 ? prefix[chapter] + page : 0
    const last = dir > 0 ? total - 1 : prefix[chapter] + page
    if (last < first || first < 0 || last >= total) return
    const index = Math.round(first + (last - first) * Math.max(0, Math.min(1, ratio)))
    let left = 0, right = this.counts.length
    while (right - left > 1) {
      const mid = (left + right) >>> 1
      if (prefix[mid] <= index) left = mid
      else right = mid
    }
    const localPage = index - prefix[left]
    return { chapter: left, start: this.rows[left][localPage], localPage, folio: index + 1,
      percent: Math.round(100 * (index + 1) / total) }
  }
}
