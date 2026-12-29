import { openDB } from 'idb'
import type { CanvasItem } from '../../../shared/canvas'

const DB_NAME = 'ir-canvas-cache-v1'
const STORE_NAME = 'books'

function getDb() {
  return openDB(DB_NAME, 1, {
    upgrade(db) {
      if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME)
    },
  })
}

export async function readCachedCanvasItems(ownerKey: string): Promise<CanvasItem[] | null> {
  try {
    const db = await getDb()
    const list = await db.get(STORE_NAME, ownerKey)
    return Array.isArray(list) ? (list as CanvasItem[]) : null
  } catch {
    return null
  }
}

export async function writeCachedCanvasItems(ownerKey: string, items: CanvasItem[]): Promise<void> {
  try {
    const db = await getDb()
    await db.put(STORE_NAME, items, ownerKey)
  } catch {
    /* Private browsing / quota exceeded: cloud remains source of truth. */
  }
}

export async function clearCachedCanvasItems(ownerKey: string): Promise<void> {
  try {
    const db = await getDb()
    await db.delete(STORE_NAME, ownerKey)
  } catch {
    /* ignore */
  }
}
