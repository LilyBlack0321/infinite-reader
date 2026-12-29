import { openDB, type DBSchema } from 'idb'
import { create } from 'zustand'
import { isDshEmbedded } from '../embed'
import { loadPrefs } from '../settings'
import { localBookStorage, storage } from '../storage'
import { directoryError } from '../storage/directory'
import { estimateTxtPages } from '../shelf/bookMetrics'
import { catalog, chapterText, MIME, position, sameEntry, sourceMatches, type Entry, type Novel, type Part, type PhoneBook } from './model'

export type PhoneAuth = 'legado' | 'bearer'
export type PhoneConnection = { address: string; auth?: PhoneAuth; token?: string }

export class ChapterImportError extends Error {
  readonly title: string
  constructor(title: string, message: string) {
    super(message)
    this.title = title
  }
}

// One abort scope per opt-in. Requests belonging to a previous session
// must not continue if the switch is turned off and back on.
export const legadoAvailable = import.meta.env.VITE_BACKEND === 'local' && !isDshEmbedded()
export const useLegadoSession = create<AbortController | null>(() =>
  legadoAvailable && !directoryError && loadPrefs().legadoEnabled ? new AbortController() : null)
export const legadoSession = useLegadoSession.getState

export class PhoneAuthError extends Error {
  auth: PhoneAuth
  constructor(message: string, auth: PhoneAuth) {
    super(message)
    this.auth = auth
  }
}

export async function rpc<T>(op: string, body: object = {}, signal?: AbortSignal): Promise<T> {
  const session = legadoSession()
  if (!session) throw new DOMException('阅读 3.0 联动已关闭', 'AbortError')
  const response = await fetch('/__md3/' + op, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    // A write is one small progress record. The local service checks the remote
    // version and finishes the conditional PUT even if the tab has closed.
    keepalive: op === 'write' || op === 'lanWrite',
    signal: signal ? AbortSignal.any([session.signal, signal]) : session.signal,
  })
  if (!response.headers.get('Content-Type')?.includes('application/json')) throw Error('请从本机阅读 3.0 启动器打开书架')
  const reply = await response.json()
  session.signal.throwIfAborted()
  if (reply.phoneAuth) throw new PhoneAuthError(reply.error, reply.phoneAuth)
  if (!response.ok || reply.error) throw Error(reply.error || '本机服务不可用，请重新启动')
  return reply.result
}

export async function readNovel(id: string): Promise<Novel> {
  const file = await storage.getBookFile(id)
  if (!file || file.type !== MIME) throw Error('找不到本机小说')
  return JSON.parse(await file.text())
}

interface Staging extends DBSchema {
  parts: { key: [string, number]; value: Part }
}

export async function importTxt(connection: PhoneConnection, phone: PhoneBook, signal: AbortSignal,
  report: (count: number, total: number) => void, restart = false, verifyId?: string) {
  const { bookUrl, name } = phone
  const author = phone.author ?? ''
  const shelf = await localBookStorage.listBooks()
  const existing = shelf.find(b => b.md3Url === bookUrl) ?? shelf.find(b => b.md3Url && b.id === verifyId)
  if (existing && !sourceMatches(existing, name, author))
    throw Error('手机上的同一文件已改名，请检查书名和作者后再更新')
  if (shelf.some(b => b.id !== existing?.id && sourceMatches(b, name, author)))
    throw Error('本地有同名同作者的其他版本。为避免混用云端进度，请先在手机区分书名')
  const id = existing?.id ?? 'bk_md3_' + crypto.randomUUID()
  const request = { ...connection, bookUrl }
  const getToc = async () => catalog(await rpc<Entry[]>('toc', request, signal), bookUrl)
  const toc = await getToc()
  const original = existing && await readNovel(existing.id)
  // Android document URIs can change across apps. Only reuse the desktop ID
  // after comparing every previously imported title and body with the new app.
  const verifyFull = original && (original.bookUrl !== bookUrl || !!verifyId)
  if (original && !original.parts.every((part, i) => {
    const next = toc[i]
    if (verifyFull) return next && part.index === next.index && part.title === next.title && part.isVolume === next.isVolume
    // Appending a chapter can extend the prior chapter's final line break.
    // Compare its processed body below before reusing it.
    return sameEntry(part, next) || (i === original.parts.length - 1 && toc.length > original.parts.length &&
      sameEntry({ ...part, end: next?.end }, next))
  }))
    throw Error('原目录或文件范围已变化，保留本机旧版。请确认两端版本并核对原有批注')
  const read = async (entry: Entry) => {
    const body = chapterText(await rpc('chapter', { ...request, index: entry.index }, signal))
    if (verifyFull && entry.index < original.parts.length && original.parts[entry.index].body !== body)
      throw Error('同名书的正文不同，已保留本机副本、批注和进度。请核对手机的缩进、空行及替换规则')
    return { ...entry, body }
  }
  // Keep a short, bounded queue. A slow phone may reject parallel reads.
  // On overload retry the unfinished prefix serially for the rest of the import.
  let parallel = 4
  const fetchBatch = async (start: number) => {
    const end = Math.min(toc.length, start + (verifyFull && !start ? 1 : 16))
    let cursor = start
    let failure: { index: number; error: unknown } | undefined
    const batch: Part[] = []
    const worker = async () => {
      while (cursor < end && !signal.aborted) {
        if (failure) break
        const index = cursor++
        try {
          batch[index - start] = await read(toc[index])
        } catch (error) {
          rememberError(index, error)
        }
      }
    }
    function rememberError(index: number, error: unknown) {
      if (!failure || index < failure.index) failure = { index, error }
    }
    await Promise.all(Array.from({ length: Math.min(parallel, end - start) }, worker))
    let count = 0
    while (batch[count]) count++
    return { batch: batch.slice(0, count), failure }
  }
  // An append is only safe when the old final chapter hasn't been edited.
  if (original && !verifyFull) {
    const last = original.parts.at(-1)!
    if ((await read(last)).body !== last.body) throw Error('旧章节内容发生变化，已保留原书及批注，未覆盖')
  }
  const parts = original && !verifyFull ? original.parts.slice() : []
  if (parts.length) parts[parts.length - 1] = { ...parts[parts.length - 1], ...toc[parts.length - 1] }
  const db = await openDB<Staging>('ir-md3-import', 1, { upgrade(db) { db.createObjectStore('parts') } })
  const key = JSON.stringify(verifyFull ? [bookUrl, name, author, id] : [bookUrl, name, author])
  const range = IDBKeyRange.bound([key, 0], [key, Number.MAX_SAFE_INTEGER])
  try {
    report(parts.length, toc.length)
    const cached = restart ? [] : await db.getAll('parts', range)
    const prefix = cached.filter(p => p.index >= parts.length)
    const reusable = prefix.every((p, i) => p.index === parts.length + i && sameEntry(p, toc[p.index]) &&
      (!verifyFull || p.index >= original.parts.length || original.parts[p.index].body === p.body))
    if (prefix.length && reusable && (await read(prefix.at(-1)!)).body === prefix.at(-1)!.body) {
      parts.push(...prefix)
    } else await db.delete('parts', range)
    report(parts.length, toc.length)
    while (parts.length < toc.length) {
      signal.throwIfAborted()
      const { batch, failure } = await fetchBatch(parts.length)
      if (batch.length) {
        // Only persist the contiguous prefix, even on pause or out-of-order failure.
        const tx = db.transaction('parts', 'readwrite')
        await Promise.all([tx.done, ...batch.map(p => tx.store.put(p, [key, p.index]))])
        parts.push(...batch)
        report(parts.length, toc.length)
      }
      signal.throwIfAborted()
      if (failure) {
        const { index, error } = failure
        if (error instanceof PhoneAuthError) throw error
        const message = (error as Error).message
        if (parallel > 1 && /HTTP (429|50[0234])|连接失败|连接超时|Failed to fetch/.test(message)) {
          parallel = 1
          await new Promise(resolve => setTimeout(resolve, 1000))
          continue
        }
        throw new ChapterImportError(toc[index].title, message)
      }
    }
    const finalToc = await getToc()
    if (finalToc.length !== parts.length || !parts.every(p => sameEntry(p, finalToc[p.index])))
      throw Error('导入期间目录发生变化，请重试')
    const current = parts[phone.durChapterIndex] ?? parts[0]
    const validPos = Number.isSafeInteger(phone.durChapterPos) && phone.durChapterPos >= 0
    const initial = position({ name, author }, current, parts[phone.durChapterIndex] && validPos ? phone.durChapterPos : 0, phone.durChapterTime)
    if (parts[phone.durChapterIndex] && phone.durChapterTitle) initial.durChapterTitle = phone.durChapterTitle
    const novel: Novel = { version: 1, name, author, bookUrl, initial, parts }
    const file = new Blob([JSON.stringify(novel)], { type: MIME })
    let phoneCover = existing?.phoneCover
    if (phone.customCoverUrl || phone.coverUrl) {
      // Some apps return only a thumbnail or cannot serve a cover at all.
      const cover = await rpc<string | null>('cover', request, signal).catch(() => null)
      if (cover) phoneCover = cover
    }
    signal.throwIfAborted()
    await localBookStorage.saveBook({
      ...existing, id, title: existing?.title ?? name, author: existing?.author ?? author, language: 'zh-CN',
      addedAt: existing?.addedAt ?? Date.now(), format: 'txt', md3Source: { name, author },
      phoneCover, coverDataUrl: existing?.customCover ? existing.coverDataUrl : phoneCover,
      filename: phone.originName, md3Url: bookUrl, chapterCount: parts.length, size: file.size,
      pageCount: undefined, defaultPageCount: undefined, estimatedPages: estimateTxtPages(parts),
      lastPercent: existing?.lastPercent ?? Math.round(current.index * 100 / parts.length),
    }, file)
    await db.delete('parts', range)
    void navigator.storage?.persist?.().catch(() => {})
    return id
  } finally { db.close() }
}
