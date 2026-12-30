import {
  PROXY_PREFIX,
  type BookOutlineResponse,
  type BookPassageResponse,
  type BookSearchResponse,
  type CacheStatusResponse,
  type HandoverAskRequest,
  type HandoverAskResponse,
  type PluginStatusResponse,
  type PluginUpdateResponse,
  type ReaderBookItem,
  type ReadingNotesResponse,
  type ShelfSearchResponse,
} from '../types.ts'

export class ProxyApiError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  if (init.body !== undefined && !headers.has('content-type')) {
    headers.set('content-type', 'application/json')
  }
  const res = await fetch(`${PROXY_PREFIX}${path}`, {
    credentials: 'same-origin',
    ...init,
    headers,
  })
  const text = await res.text()
  let parsed: unknown = null
  if (text) {
    try {
      parsed = JSON.parse(text)
    } catch {
      parsed = null
    }
  }
  if (!res.ok) {
    const errObj = (parsed as { error?: { code?: string; message?: string } } | null)?.error
    throw new ProxyApiError(res.status, errObj?.code ?? `http_${res.status}`, errObj?.message ?? `Request failed (${res.status})`)
  }
  return parsed as T
}

export const readerClientApi = {
  status: () => request<PluginStatusResponse>('/_status'),
  checkUpdate: (force = false) => request<PluginUpdateResponse>(force ? '/_update?force=1' : '/_update'),
  requestCode: (email: string) =>
    request<{ ok: true; expiresInSec: number }>('/_auth/email/request', {
      method: 'POST',
      body: JSON.stringify({ email }),
    }),
  verifyCode: (payload: { email: string; code: string; termsVersion: string; accepted: boolean }) =>
    request<PluginStatusResponse>('/_auth/email/verify', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  logout: () => request<PluginStatusResponse>('/_auth/logout', { method: 'POST' }),
  cacheStatus: () => request<CacheStatusResponse>('/_cache'),
  clearCache: () => request<CacheStatusResponse>('/_cache/clear', { method: 'POST' }),
  handoverAsk: (payload: HandoverAskRequest) =>
    request<HandoverAskResponse>('/_handover', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  sessions: () =>
    request<{ sessions: Record<string, { bookId: string; bookTitle: string }> }>('/_sessions'),
  listBooks: (query?: string) => {
    const qs = query?.trim() ? `?query=${encodeURIComponent(query.trim())}` : ''
    return request<{ totalBooks: number; books: ReaderBookItem[] }>(`/api/agent-tools/books${qs}`)
  },
  getOutline: (bookId: string, fromChapter = 0) =>
    request<BookOutlineResponse>(`/api/agent-tools/books/${encodeURIComponent(bookId)}/outline?fromChapter=${fromChapter}`),
  readPassage: (bookId: string, opts: { chapter?: number; chapterHref?: string; start?: number }) => {
    const params = new URLSearchParams()
    if (opts.chapterHref) params.set('chapterHref', opts.chapterHref)
    if (opts.chapter !== undefined) params.set('chapter', String(opts.chapter))
    if (opts.start !== undefined) params.set('start', String(opts.start))
    return request<BookPassageResponse>(`/api/agent-tools/books/${encodeURIComponent(bookId)}/passage?${params.toString()}`)
  },
  searchBook: (bookId: string, query: string, topK = 6) =>
    request<BookSearchResponse>(`/api/agent-tools/books/${encodeURIComponent(bookId)}/search`, {
      method: 'POST',
      body: JSON.stringify({ query, topK }),
    }),
  searchShelf: (query: string, topK = 8) =>
    request<ShelfSearchResponse>('/api/agent-tools/shelf/search', {
      method: 'POST',
      body: JSON.stringify({ query, topK }),
    }),
  getNotes: (opts: { bookId?: string; allBooks?: boolean; query?: string; includeHighlights?: boolean; offset?: number; limit?: number }) =>
    request<ReadingNotesResponse>('/api/agent-tools/notes', {
      method: 'POST',
      body: JSON.stringify(opts),
    }),
}
