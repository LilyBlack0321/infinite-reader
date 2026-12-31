import { openDB } from 'idb'
import type { ReadingJournal } from '../../../shared/journal'

const DB_NAME = 'ir-journals-v1'
const STORE_NAME = 'books'

function getDb() {
  return openDB(DB_NAME, 1, {
    upgrade(db) {
      if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME)
    },
  })
}

export async function readCachedJournals(ownerKey: string): Promise<ReadingJournal[] | null> {
  try {
    const db = await getDb()
    const list = await db.get(STORE_NAME, ownerKey)
    return Array.isArray(list) ? (list as ReadingJournal[]) : null
  } catch {
    return null
  }
}

export async function writeCachedJournals(ownerKey: string, items: ReadingJournal[]): Promise<void> {
  try {
    const db = await getDb()
    await db.put(STORE_NAME, items, ownerKey)
  } catch {
    /* Private browsing / quota exceeded: in-memory state still works. */
  }
}

export async function clearCachedJournals(ownerKey: string): Promise<void> {
  try {
    const db = await getDb()
    await db.delete(STORE_NAME, ownerKey)
  } catch {
    /* ignore */
  }
}
