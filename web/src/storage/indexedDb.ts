import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import { mergeReadingProgress } from '../../../shared/progress'
import type { Annotation } from '../book/annotations'
import type { BookMeta } from '../book/types'
import type { StorageAdapter } from './adapter'

interface Schema extends DBSchema {
  books: { key: string; value: BookMeta }
  files: { key: string; value: Blob }
  annotations: { key: string; value: Annotation; indexes: { byBook: string } }
  states: { key: string; value: Record<string, unknown> }
}

export class IndexedDbAdapter implements StorageAdapter {
  private db: Promise<IDBPDatabase<Schema>>

  constructor(name = 'infinite-reader') {
    this.db = openDB<Schema>(name, 2, {
      upgrade(db, oldVersion) {
        if (oldVersion < 1) {
          db.createObjectStore('books', { keyPath: 'id' })
          db.createObjectStore('files')
          const ann = db.createObjectStore('annotations', { keyPath: 'id' })
          ann.createIndex('byBook', 'bookId')
        }
        if (oldVersion < 2) {
          db.createObjectStore('states')
        }
      },
    })
  }

  async listBooks() {
    const all = await (await this.db).getAll('books')
    return all.sort((a, b) => b.addedAt - a.addedAt)
  }

  async getBookFile(id: string) {
    return ((await (await this.db).get('files', id)) as Blob | undefined) ?? null
  }

  async saveBook(meta: BookMeta, file: Blob) {
    const db = await this.db
    const tx = db.transaction(['books', 'files'], 'readwrite')
    await tx.objectStore('books').put(meta)
    await tx.objectStore('files').put(file, meta.id)
    await tx.done
    return meta
  }

  async updateBook(id: string, patch: Partial<BookMeta>) {
    const db = await this.db
    // Background page counts and reading progress can arrive together.
    const tx = db.transaction('books', 'readwrite')
    const cur = await tx.store.get(id)
    if (cur) {
      const touchesProgress =
        patch.lastLeaf !== undefined ||
        patch.lastPercent !== undefined ||
        patch.maxLeaf !== undefined ||
        patch.maxPercent !== undefined ||
        patch.finishedAt !== undefined
      if (touchesProgress) {
        const merged = mergeReadingProgress(
          {
            location: cur.lastLeaf !== undefined ? { leaf: cur.lastLeaf } : undefined,
            percent: cur.lastPercent,
            maxLeaf: cur.maxLeaf,
            maxPercent: cur.maxPercent,
            finishedAt: cur.finishedAt,
            updatedAt: cur.lastReadAt ?? 0,
          },
          {
            location: patch.lastLeaf !== undefined ? { leaf: patch.lastLeaf } : undefined,
            percent: patch.lastPercent,
            maxLeaf: patch.maxLeaf,
            maxPercent: patch.maxPercent,
            finishedAt: patch.finishedAt,
          },
          patch.lastReadAt ?? cur.lastReadAt ?? Date.now(),
        )
        const leaf = (merged.location as { leaf?: number } | undefined)?.leaf
        await tx.store.put({
          ...cur,
          ...patch,
          ...(leaf !== undefined ? { lastLeaf: leaf } : {}),
          ...(merged.percent !== undefined ? { lastPercent: merged.percent } : {}),
          maxLeaf: merged.maxLeaf,
          maxPercent: merged.maxPercent,
          finishedAt: merged.finishedAt,
        })
      } else {
        await tx.store.put({ ...cur, ...patch })
      }
    }
    await tx.done
  }

  async setBookCompletion(id: string, action: 'finish' | 'reset') {
    const db = await this.db
    const tx = db.transaction('books', 'readwrite')
    const cur = await tx.store.get(id)
    if (cur) {
      const nowTs = Date.now()
      const merged = mergeReadingProgress(
        {
          location: cur.lastLeaf !== undefined ? { leaf: cur.lastLeaf } : undefined,
          percent: cur.lastPercent,
          maxLeaf: cur.maxLeaf,
          maxPercent: cur.maxPercent,
          finishedAt: cur.finishedAt,
          updatedAt: cur.lastReadAt ?? 0,
        },
        action === 'reset' ? { reset: true } : { finished: true },
        nowTs,
      )
      const leaf = (merged.location as { leaf?: number } | undefined)?.leaf
      const next: BookMeta = {
        ...cur,
        ...(leaf !== undefined ? { lastLeaf: leaf } : {}),
        ...(merged.percent !== undefined ? { lastPercent: merged.percent } : {}),
        maxLeaf: merged.maxLeaf,
        maxPercent: merged.maxPercent,
        finishedAt: merged.finishedAt,
        lastReadAt: nowTs,
      }
      if (action === 'reset') delete next.txtPosition
      await tx.store.put(next)
    }
    await tx.done
  }

  async deleteBook(id: string) {
    const db = await this.db
    const tx = db.transaction(['books', 'files', 'annotations', 'states'], 'readwrite')
    await tx.objectStore('books').delete(id)
    await tx.objectStore('files').delete(id)
    await tx.objectStore('states').delete(id)
    const keys = await tx.objectStore('annotations').index('byBook').getAllKeys(id)
    for (const k of keys) await tx.objectStore('annotations').delete(k)
    await tx.done
  }

  async listAnnotations(bookId: string) {
    return (await this.db).getAllFromIndex('annotations', 'byBook', bookId)
  }

  async putAnnotation(a: Annotation) {
    await (await this.db).put('annotations', a)
  }

  async deleteAnnotation(id: string, _bookId?: string) {
    void _bookId
    await (await this.db).delete('annotations', id)
  }

  async getBookState(bookId: string): Promise<Record<string, unknown> | null> {
    const raw = await (await this.db).get('states', bookId)
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw } : null
  }

  async putBookState(bookId: string, patch: Record<string, unknown>): Promise<void> {
    const db = await this.db
    const tx = db.transaction('states', 'readwrite')
    const cur = await tx.store.get(bookId)
    const next = { ...(cur && typeof cur === 'object' && !Array.isArray(cur) ? cur : {}), ...patch }
    await tx.store.put(next, bookId)
    await tx.done
  }
}
