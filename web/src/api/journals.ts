import type { ReadingJournal } from '../../../shared/journal'
import { api, ApiError, jsonBody } from './http.ts'

export interface JournalCreatePayload {
  id?: string
  title?: string
  contentMd?: string
  tags?: string[]
}

export interface JournalPatchPayload {
  title?: string
  contentMd?: string
  tags?: string[]
  expectedUpdatedAt?: number
}

export class JournalConflictError extends Error {
  readonly serverJournal: ReadingJournal
  constructor(message: string, serverJournal: ReadingJournal) {
    super(message)
    this.name = 'JournalConflictError'
    this.serverJournal = serverJournal
  }
}

export const journalsApi = {
  async list(bookId: string, signal?: AbortSignal): Promise<ReadingJournal[]> {
    const res = await api<{ journals: ReadingJournal[] }>(
      `/books/${encodeURIComponent(bookId)}/journals`,
      { signal },
    )
    return res.journals
  },

  async create(bookId: string, payload: JournalCreatePayload): Promise<ReadingJournal> {
    const res = await api<{ journal: ReadingJournal }>(
      `/books/${encodeURIComponent(bookId)}/journals`,
      { method: 'POST', body: jsonBody(payload) },
    )
    return res.journal
  },

  async patch(
    bookId: string,
    id: string,
    payload: JournalPatchPayload,
  ): Promise<ReadingJournal> {
    try {
      const res = await api<{ journal: ReadingJournal }>(
        `/books/${encodeURIComponent(bookId)}/journals/${encodeURIComponent(id)}`,
        { method: 'PATCH', body: jsonBody(payload) },
      )
      return res.journal
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        // Re-fetch so caller can present the latest server version cleanly.
        const latest = await journalsApi.list(bookId).catch(() => [])
        const match = latest.find((j) => j.id === id)
        if (match) throw new JournalConflictError(err.message, match)
      }
      throw err
    }
  },

  async remove(bookId: string, id: string): Promise<void> {
    await api(`/books/${encodeURIComponent(bookId)}/journals/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    })
  },
}
