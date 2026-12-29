import type { StorageAdapter } from './adapter'
import { t } from '../i18n/runtime'
import type { Annotation } from '../book/annotations'
import type { BookMeta } from '../book/types'
import { readDesktopView } from '../book/readingPosition'
import { loadPrefs, savePrefs, onPrefsSaved, type Prefs } from '../settings'

export type Library = { id: string; path: string; count: number; prefs?: Partial<Prefs> }
type LibraryStatus = { library: Library | null; error?: string }
export let directory: Library | null = null
export let directoryError = ''
export let directorySupported = false

async function request<T>(op: string, data: object = {}, file?: Blob): Promise<T> {
  const json = JSON.stringify({ ...data, library: directory?.id ?? null })
  let body: Blob | string = json
  if (file) {
    const header = new TextEncoder().encode(json)
    const size = new DataView(new ArrayBuffer(4))
    size.setUint32(0, header.length)
    body = new Blob([size.buffer, header, file], { type: 'application/octet-stream' })
  }
  const response = await fetch('/__library/' + op, {
    method: 'POST', body, headers: { 'Content-Type': file ? 'application/octet-stream' : 'application/json' },
    keepalive: !file && json.length < 14000 && ['patch', 'update', 'prefs', 'note', 'removeNote'].includes(op),
  })
  if (response.headers.get('content-type') === 'application/octet-stream') {
    const blob = await response.blob()
    return blob.slice(0, blob.size, decodeURIComponent(response.headers.get('x-reader-mime') ?? '')) as T
  }
  if (!response.headers.get('content-type')?.includes('application/json')) throw Error('请重启本机阅读器服务后再试')
  const reply = await response.json()
  if (!response.ok || reply.error) throw Error(reply.error || '无法访问数据目录')
  return reply.result
}

// Never copy device permissions, network addresses or credentials into the shared shelf.
function appearance(p: Partial<Prefs>) {
  const { desk, tilt, endpaper, readerFont, quoteFont, desktopText, phoneText, wheelMode, rememberBookView, showSpineDouban, screenAwakeMinutes } = p
  return { desk, tilt, endpaper, readerFont, quoteFont, desktopText, phoneText, wheelMode, rememberBookView, showSpineDouban, screenAwakeMinutes }
}

export async function initDirectory() {
  try {
    const status = await request<LibraryStatus>('status')
    directorySupported = true
    directory = status.library
    directoryError = status.error ?? ''
    if (directory?.prefs) savePrefs(appearance(directory.prefs))
    if (directory) onPrefsSaved(prefs => {
      void request('prefs', { prefs: appearance(prefs) }).catch(() => {
        window.dispatchEvent(new Event('reader-directory-error'))
      })
    })
  } catch {
    directoryError = '无法连接数据目录服务，请重启本机阅读器。'
  }
}

export const pickDirectory = () => request<Library | null>('pick')
export const switchToBrowserShelf = () => request('browser')
export const directoryStatus = () => request<LibraryStatus>('status')

export async function enableDirectory(target: string, source: StorageAdapter | null, report: (text: string) => void) {
  if (source) {
    const books = await source.listBooks()
    let n = 0
    for (const meta of books) {
      report(t('正在复制 {0} / {1} · {2}', ++n, books.length, meta.title))
      const file = await source.getBookFile(meta.id)
      if (!file) throw Error(t('找不到《{0}》的原文件，已停止切换。', meta.title))
      const state = await source.getBookState?.(meta.id)
      const annotations = await source.listAnnotations(meta.id)
      const desktopView = readDesktopView('local', meta.id)
      await request('copy', { target, meta: { ...meta, desktopView }, state, annotations, mime: file.type }, file)
    }
  }
  await request('activate', { target, prefs: appearance(loadPrefs()) })
}

type State = Record<string, unknown>

// Serialize only writes to the same book. A stale tab cannot replace a newer
// TXT position from another browser, even after it regains focus.
const revisions = new Map<string, number>()
const writes = new Map<string, Promise<void>>()
export function clearDirectoryRevision(id: string) { revisions.delete(id) }

export const directoryStorage: Required<StorageAdapter> = {
  listBooks: () => request<BookMeta[]>('list'),
  getBookFile: id => request<Blob | null>('file', { id }),
  async saveBook(meta, file) {
    await request('save', { meta, mime: file.type }, file)
    return meta
  },
  updateBook: (id, patch) => request('update', { id, patch }),
  async deleteBook(id) {
    await request('delete', { id })
    clearDirectoryRevision(id)
  },
  listAnnotations: id => request<Annotation[]>('notes', { id }),
  putAnnotation: annotation => request('note', { id: annotation.bookId, annotation }),
  deleteAnnotation: (noteId, id) => request('removeNote', { id, noteId }),
  async getBookState(id) {
    await writes.get(id)
    const row = await request<{ state: State; revision: number } | null>('state', { id })
    if (row && !revisions.has(id)) revisions.set(id, row.revision)
    return row?.state ?? null
  },
  async putBookState(id, patch) {
    const previous = writes.get(id)
    const action = async () => {
      const revision = await request<number>('patch', { id, patch, revision: revisions.get(id) })
      if (patch.md3) revisions.set(id, revision)
    }
    const job = previous ? previous.then(action, action) : action()
    writes.set(id, job)
    try { await job }
    catch (error) {
      window.dispatchEvent(new CustomEvent('reader-directory-error', { detail: (error as Error).message }))
      throw error
    } finally { if (writes.get(id) === job) writes.delete(id) }
  },
}
