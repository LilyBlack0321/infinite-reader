import { create } from 'zustand'
import { storage } from '../storage'
import { savePrefs } from '../settings'
import { legadoAvailable, legadoSession, readNovel, rpc, useLegadoSession, type PhoneConnection } from './client'
import { clearDirectoryRevision, directory } from '../storage/directory'
import { compare, decision, remember, validatePoint, type Identity, type LocalLink, type Novel, type Progress, type RecordState, type Remote, type TitleMode } from './model'
import { fromWebDAV, toWebDAV } from './localProgress'

export interface Account { id: string; account: string; url: string; folder: string; path: string; remembered?: boolean }
type Phone = { connection: PhoneConnection; books: (Identity & { bookUrl: string })[] }
export type SyncAction = 'peek' | 'bind' | 'open' | 'sync' | 'take' | 'push' | 'flush'
interface Status {
  record: RecordState
  remote?: Remote
  candidate?: LocalLink
  authors?: string[]
  message: string
  error?: string
  busy?: boolean
}
interface Store { account: Account | null; phone?: Phone; books: Record<string, Status> }
export const useSync = create<Store>(() => ({ account: null, books: {} }))
const state = useSync.getState
const running = new Map<string, Promise<void>>()

export function setLegadoEnabled(enabled: boolean, persist = true) {
  const session = legadoSession()
  if (!legadoAvailable || enabled === !!session) return
  if (persist) savePrefs({ legadoEnabled: enabled })
  session?.abort()
  useLegadoSession.setState(enabled ? new AbortController() : null, true)
  if (!enabled) {
    phoneChanged()
    // Keep local records and their bindings. Only pause the network session.
    accountChanged(null)
  }
}

function update(id: string, patch: Partial<Status>) {
  useSync.setState(s => ({ books: { ...s.books, [id]: { ...s.books[id], ...patch } } }))
}

function save(id: string, record: RecordState, message: string) {
  update(id, { record, message, error: undefined })
  void storage.putBookState!(id, { md3: record }).catch(error => {
    if (state().books[id]) update(id, { message: '保存失败', error: directory ? error.message : '本机进度保存失败，请检查浏览器存储空间' })
  })
}

export async function initRecord(id: string, novel: Novel): Promise<RecordState> {
  if (!state().books[id]) {
    const stored = (await storage.getBookState!(id))?.md3 as RecordState | undefined
    if (!state().books[id]) {
      const record = stored ?? { point: novel.initial, history: [], mode: 'visible' }
      update(id, { record, message: record.dirty ? '待同步' : record.binding ? '已关联' : '仅本机' })
    }
  }
  return state().books[id].record
}

export function forget(id: string) {
  clearDirectoryRevision(id)
  const books = { ...state().books }
  delete books[id]
  useSync.setState({ books })
}

export function setMode(id: string, mode: TitleMode) {
  const { record } = state().books[id]
  if (record.mode === mode) return
  save(id, { ...record, mode, binding: undefined, base: undefined, dirty: false }, '请重新核对')
}

export function unlink(id: string) {
  const { record } = state().books[id]
  save(id, { ...record, binding: undefined, localLink: undefined, base: undefined, dirty: false }, '仅本机')
  resetMatch(id)
}

export function resetMatch(id: string) {
  update(id, { remote: undefined, candidate: undefined, authors: undefined, error: undefined, message: '仅本机' })
}

export function accountChanged(account: Account | null) {
  if (account?.id !== state().account?.id) {
    for (const [id, status] of Object.entries(state().books)) {
      resetMatch(id)
      if (status.record.dirty) update(id, { message: '待同步' })
    }
  }
  useSync.setState({ account })
}

export function phoneChanged(phone?: Phone) {
  useSync.setState({ phone })
  for (const [id, status] of Object.entries(state().books)) {
    resetMatch(id)
    if (status.record.binding) update(id, { message: status.record.dirty ? '待同步' : '已关联' })
  }
}

// A verified phone can temporarily serve a linked WebDAV book. A standalone
// phone link stays pinned to its original document URL and has no cloud fallback.
export function syncTarget(novel: Novel, record: RecordState, store: Pick<Store, 'account' | 'phone'>, candidate?: LocalLink) {
  const { phone, account } = store
  const source = record.localLink ?? candidate ?? novel
  const matches = phone?.books.filter(b => b.name === source.name && b.author === source.author)
  const matched = matches?.length === 1 && (!novel.bookUrl || matches[0].bookUrl === novel.bookUrl) ? matches[0] : undefined
  const lanId = matched && 'lan:' + matched.bookUrl
  const standalone = record.binding?.startsWith('lan:') || (!account && !record.binding && !!(candidate || novel.bookUrl))
  const id = standalone ? lanId : account?.id ?? (matched ? record.binding : undefined)
  const lan = matched && phone && (standalone || record.binding && record.binding === id) ?
    { phone: phone.connection, bookUrl: matched.bookUrl, fallback: !standalone && !!account } : undefined
  return { id, lan }
}

export function moved(id: string, point: Progress) {
  const record = state().books[id]?.record
  if (!record || !compare(record.point, point)) return
  const dirty = !!record.binding
  const history = !record.dirty ? remember(record, record.point) : record.history
  save(id, { ...record, point, dirty, history }, dirty ? '待同步' : '仅本机')
}

export function flush(id: string, novel: Novel) {
  const status = state().books[id]
  if (legadoSession() && status?.record.dirty && !['保存失败', '回看中'].includes(status.message))
    void syncBook(id, novel, 'flush')
}

type Lookup = { link: LocalLink; byName: boolean }

async function checkOtherCopies(id: string, binding: string, identity: Identity) {
  for (const book of await storage.listBooks()) {
    if (book.id === id || (!book.md3Url && book.format !== 'txt')) continue
    const stored = state().books[book.id]?.record ?? (await storage.getBookState!(book.id))?.md3 as RecordState | undefined
    if (stored?.binding !== binding) continue
    const source = stored.localLink ?? book.md3Source ?? stored.point
    if (source.name === identity.name && source.author === identity.author)
      throw Error('《' + book.title + '》已关联同一份云端进度。请先解除另一个副本的关联。')
  }
}

async function exchange(id: string, novel: Novel, action: SyncAction, lookup?: Lookup) {
  const { account, phone } = state()
  const session = legadoSession()
  const status = state().books[id]
  if (!session || !status) return
  const { record, remote: preview } = status
  if (action === 'flush' && !record.dirty) return
  const attaching = action === 'bind'
  if (attaching && record.binding) return
  let link = record.localLink ?? (attaching ? status.candidate : lookup?.link)
  if (!novel.bookUrl && !link) return
  const current = () => !session.signal.aborted && state().books[id]?.record === record &&
    state().account?.id === account?.id && state().phone === phone
  if (lookup) resetMatch(id)
  update(id, { busy: true, error: undefined })
  try {
    if (lookup?.byName && link) {
      // Providers that disable Depth: 1 can still serve an exact, authorless file.
      const name = link.name
      const authors = phone && !account ? [...new Set(phone.books.filter(b => b.name === name).map(b => b.author))] :
        await rpc<string[]>('authors', { id: account?.id, name }).catch(error => {
        if (/HTTP (403|405|501)|不支持查找|无效操作/.test(error.message)) return []
        throw error
      })
      if (!current()) return
      if (authors.length > 1) {
        update(id, { authors, message: '请选择作者' })
        return
      }
      if (authors.length === 1) link = { ...link, author: authors[0] }
    }
    const { id: binding, lan } = syncTarget(novel, record, state(), link)
    if (!binding) {
      if (lookup) throw Error('手机书架里没有唯一匹配的 TXT，请核对书名和作者')
      return
    }
    if (record.binding && record.binding !== binding) return
    if (action !== 'peek' && !attaching && binding !== record.binding) return
    const { name, author } = link ?? novel
    const args = { id: binding, book: { name, author }, ...lan }
    // On exit a tab may disappear before an awaited read can finish. Use the
    // last verified version for a single keepalive call. The bridge must still
    // read/check it before writing, including for a missing progress file.
    let remote: Remote
    if (action === 'flush' && record.base && decision(record, record.base) === 'upload') {
      remote = record.base
    } else {
      const raw = await rpc<Remote>(lan ? 'lanRead' : 'read', args)
      if (!current()) return
      remote = link ? fromWebDAV(novel, link, raw) : raw
      update(id, { remote, candidate: link })
    }
    if (action === 'peek') {
      if (link && !record.binding) update(id, { message: '请核对位置' })
      if (record.binding === binding && remote.version !== record.base?.version)
        update(id, { message: record.dirty ? '进度冲突' : remote.transport === 'lan' ? '手机有变动' : '云端有变动' })
      return
    }
    if (['take', 'push', 'bind'].includes(action) && remote.version !== preview?.version)
      throw Error('对端进度已变化，请核对后再操作')
    if (remote.value) validatePoint(novel, remote.value, record.mode)
    if (action !== 'take' && !attaching) validatePoint(novel, record.point, record.mode)
    if (attaching) {
      await checkOtherCopies(id, binding, args.book)
      if (!current()) return
      save(id, { ...record, binding, localLink: link, base: remote, dirty: false },
        remote.value && compare(remote.value, record.point) ? '请选进度' : remote.value ? '已同步' : '等待阅读')
      return
    }
    const result = decision(record, remote)
    if (action === 'take' || (action === 'open' && result === 'download')) {
      if (!remote.value) throw Error('云端没有进度')
      save(id, { ...record, base: remote, point: remote.value, history: remember(record, record.point), dirty: false }, '已同步')
    } else if (action === 'push' || (action !== 'open' && result === 'upload')) {
      const point = action === 'push' ? { ...record.point, durChapterTime: Date.now() } : record.point
      const value = link ? toWebDAV(novel, link, point) : point
      const written = await rpc<Remote>(lan ? 'lanWrite' : 'write', { ...args, version: remote.version, value })
      const saved = link ? fromWebDAV(novel, link, written) : written
      const latest = state().books[id]?.record
      if (session.signal.aborted || !latest || latest.binding !== binding) return
      update(id, { remote: saved })
      const changed = latest !== record
      save(id, { ...latest, point: changed ? latest.point : point, base: saved, dirty: changed,
        history: remote.value ? remember(latest, remote.value) : latest.history }, changed ? '待同步' : '已同步')
    } else if (result === 'same') {
      save(id, { ...record, base: remote, dirty: false }, '已同步')
    } else {
      update(id, { message: ({
        empty: '等待阅读', conflict: '进度冲突', backward: '回看中', local: '本机领先', download: '云端领先', upload: '待同步',
      })[result] })
    }
  } catch (error) {
    const reason = (error as Error).message
    if (current() && action === 'flush' && /进度刚刚发生变化|HTTP 412/.test(reason)) {
      await exchange(id, novel, 'sync')
    } else if (current()) update(id, { remote: undefined, message: record.dirty ? '待同步' : '同步失败', error: reason })
  } finally {
    if (state().books[id]) update(id, { busy: false })
  }
}

// Serialise a book's requests and always recheck the latest position after IO.
export async function syncBook(id: string, novel: Novel, action: SyncAction, lookup?: Lookup) {
  const session = legadoSession()
  if (!session) return
  while (running.has(id)) await running.get(id)
  if (session.signal.aborted) return
  const task = exchange(id, novel, action, lookup)
  running.set(id, task)
  try { await task } finally { running.delete(id) }
}

export async function resumePending() {
  const account = state().account
  if ((!account && !state().phone) || !legadoSession()) return
  for (const book of await storage.listBooks()) {
    if ((!book.md3Url && book.format !== 'txt') || state().account !== account) continue
    const stored = state().books[book.id]?.record ?? (await storage.getBookState!(book.id))?.md3 as RecordState | undefined
    if (stored?.dirty && (stored.binding === account?.id || (state().phone && (!account || stored.binding?.startsWith('lan:'))))) {
      const novel = await readNovel(book.id)
      await initRecord(book.id, novel)
      if (state().account !== account) return
      await syncBook(book.id, novel, 'sync')
    }
  }
}

export async function preparePosition(id: string, novel: Novel) {
  if (directory && !running.has(id)) forget(id)
  const record = await initRecord(id, novel)
  const session = legadoSession()
  if (session && record.binding) {
    if (!state().account && !record.binding.startsWith('lan:')) {
      const account = await rpc<Account | null>('status').catch(() => null)
      if (session.signal.aborted) return record
      accountChanged(account)
    }
    if (syncTarget(novel, record, state()).id === record.binding) await syncBook(id, novel, 'open')
    else update(id, { message: record.dirty ? '待同步' : record.binding.startsWith('lan:') ? '请连接手机' : '请连接云盘' })
  }
  return state().books[id].record
}
