import { openDB, type DBSchema } from 'idb'
import { getLocale } from '../i18n/runtime'
import type { FontAsset } from './fontCatalog'
import { novelFontCatalog } from './fonts'
import type { Paginated } from './layout'
import { fingerprint, type NovelIndex, type IndexBatch, type IndexTask } from './novelIndex'

interface PageDatabase extends DBSchema {
  layouts: { key: string; value: { time: number; rows: Uint32Array[] }; indexes: { time: number } }
}

function database() {
  return openDB<PageDatabase>('infinite-reader-page-index', 1, {
    upgrade(db) { db.createObjectStore('layouts').createIndex('time', 'time') },
  })
}

async function restore(index: NovelIndex, key: string) {
  const db = await database()
  try {
    const entry = await db.get('layouts', key)
    return !!entry && index.restore(entry.rows)
  } finally { db.close() }
}

async function save(index: NovelIndex, key: string) {
  const db = await database()
  try {
    const tx = db.transaction('layouts', 'readwrite')
    await tx.store.put({ time: Date.now(), rows: index.rows }, key)
    const keys = await tx.store.index('time').getAllKeys()
    for (const old of keys.slice(0, -16)) await tx.store.delete(old)
    await tx.done
  } finally { db.close() }
}

type Result = Awaited<NonNullable<Paginated['indexReady']>>
interface Job {
  consumers: number
  stop: AbortController
  ready: Promise<Result>
}
const jobs = new WeakMap<NovelIndex, Job>()

async function prepare(index: NovelIndex, pag: Paginated, latin: FontAsset[], signal: AbortSignal): Promise<Result> {
  const locale = getLocale()
  const catalog = await novelFontCatalog(pag.config.family)
  const fonts = [...new Map([...latin, ...catalog, ...(pag.fonts ?? [])].map(f => [f.url, f])).values()]
  const source = await index.source
  if (signal.aborted) return 'cancelled'
  // Include font asset revisions as well as text, settings and inline notes.
  // Never persist notes, titles, filenames or the chapter text in the cache.
  let key: string | undefined
  if (source && typeof indexedDB !== 'undefined') {
    const version = JSON.stringify(['txt-1', source, index.key, fonts.map(f => f.url)])
    key = await fingerprint(new TextEncoder().encode(version).buffer)
    if (await restore(index, key).catch(() => false)) return 'disk'
  }
  if (signal.aborted) return 'cancelled'
  if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') return 'fallback'

  const worker = new Worker(new URL('./novelIndexWorker.ts', import.meta.url), { type: 'module' })
  try {
    const result = await new Promise<Result>(resolve => {
      const cancel = () => finish('cancelled')
      const finish = (status: Result) => {
        clearTimeout(timeout)
        signal.removeEventListener('abort', cancel)
        resolve(status)
      }
      const timeout = setTimeout(() => finish('fallback'), 120000)
      signal.addEventListener('abort', cancel, { once: true })
      worker.onerror = worker.onmessageerror = () => finish('fallback')
      worker.onmessage = ({ data }: MessageEvent<IndexBatch | { error: true }>) => {
        if ('error' in data) return finish('fallback')
        for (let j = 0; j < data.rows.length; j++) {
          const i = data.first + j
          if (!index.rows[i]) index.record(i, data.rows[j])
        }
        if (data.done) finish(index.complete ? 'worker' : 'fallback')
      }
      try {
        worker.postMessage({ parts: index.novel.parts, fonts, notes: index.notes, config: pag.config, locale } satisfies IndexTask)
      } catch { finish('fallback') }
    })
    if (result === 'worker' && key) await save(index, key).catch(() => undefined)
    return result
  } finally { worker.terminate() }
}

// PageTextures binds its replacement before disposing the previous one.
// Reuse that job across all jumps, and cancel it on book/typography changes.
export function startNovelIndex(pag: Paginated, index: NovelIndex, latin: FontAsset[]) {
  if (index.complete) {
    pag.indexReady = Promise.resolve('memory')
    return () => {}
  }
  let job = jobs.get(index)
  if (!job) {
    const stop = new AbortController()
    const ready = prepare(index, pag, latin, stop.signal).catch(() => 'fallback' as const)
    job = { stop, ready, consumers: 0 }
    jobs.set(index, job)
  }
  job.consumers++
  pag.indexReady = job.ready
  return () => {
    if (--job.consumers === 0) {
      jobs.delete(index)
      job.stop.abort()
    }
  }
}
