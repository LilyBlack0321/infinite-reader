import { openDB, type DBSchema } from 'idb'
import { t } from '../i18n/runtime.ts'
import { localFamily, type FontAsset, type LocalFontId } from './fontCatalog'
import { fingerprint } from './novelIndex'
import { fontFormat, fontLabel, localFontWeight, MAX_FONT_SIZE, type FontInfo, type LocalFace } from './localFontInfo'

interface FontDatabase extends DBSchema {
  info: { key: LocalFontId; value: FontInfo }
  data: { key: LocalFontId; value: Blob }
}

// Listing fonts must not load the entire library of potentially large CJK files.
async function database<T>(run: (db: Awaited<ReturnType<typeof openDB<FontDatabase>>>) => Promise<T>) {
  const db = await openDB<FontDatabase>('infinite-reader-fonts', 1, {
    upgrade(db) {
      db.createObjectStore('info', { keyPath: 'id' })
      db.createObjectStore('data')
    },
  })
  try { return await run(db) } finally { db.close() }
}

export const listFonts = () => database(db => db.getAll('info'))
export const readFont = (id: LocalFontId) => database(db => db.get('data', id))

export async function inspectFont(source: Blob, label: string): Promise<LocalFace> {
  if (source.size > MAX_FONT_SIZE) throw Error(t('单个字体文件不能超过 64 MB。'))
  const bytes = await source.arrayBuffer()
  const format = fontFormat(bytes)
  if (!format) throw Error(t('请选择单款 TTF、OTF、WOFF 或 WOFF2 字体。'))
  if (!crypto.subtle) throw Error(t('请使用 HTTPS 或本机地址添加字体。'))
  try { await new FontFace('IR-validation', bytes).load() }
  catch { throw Error(t('浏览器无法解码此字体。')) }
  const id: LocalFontId = `local:${await fingerprint(bytes)}`
  const original = fontLabel(bytes, label)
  // Detach the stored bytes from File's backing file and its original path.
  return { info: { id, original, name: original, size: source.size, format }, blob: new Blob([bytes]) }
}

export function saveFont({ info, blob }: LocalFace) {
  return database(async db => {
    const tx = db.transaction(['info', 'data'], 'readwrite')
    const existing = await tx.objectStore('info').get(info.id)
    if (!existing) {
      const names = new Set((await tx.objectStore('info').getAll()).map(f => f.name))
      let name = info.name
      for (let i = 2; names.has(name); i++) name = info.name + ' (' + i + ')'
      await Promise.all([tx.done, tx.objectStore('info').put({ ...info, name }), tx.objectStore('data').put(blob, info.id)])
    } else await tx.done
    return !existing
  })
}

export function renameFont(id: LocalFontId, name: string) {
  return database(async db => {
    const tx = db.transaction('info', 'readwrite')
    const info = await tx.store.get(id)
    if (!info) throw Error(t('找不到此字体，请重新添加。'))
    await Promise.all([tx.store.put({ ...info, name }), tx.done])
  })
}

export function deleteFont(id: LocalFontId) {
  return database(async db => {
    const tx = db.transaction(['info', 'data'], 'readwrite')
    await Promise.all([tx.objectStore('data').delete(id), tx.objectStore('info').delete(id), tx.done])
  })
}

// Keep the old face installed until the new pagination has committed.
const installed = new Map<LocalFontId, Promise<{ face: FontFace; asset: FontAsset }>>()
export async function loadLocalFont(id: LocalFontId, temporary?: Blob) {
  let pending = installed.get(id)
  if (!pending) {
    pending = (async () => {
      const blob = temporary ?? await readFont(id)
      if (!blob) throw Error(t('找不到此字体，请重新添加。'))
      const family = localFamily(id)
      const bytes = await blob.arrayBuffer()
      const weight = localFontWeight(bytes)
      const face = await new FontFace(family, bytes, { weight }).load()
      const { clearMeasureCache } = await import('./layout')
      const asset: FontAsset = { url: id, family, blob, weight, style: 'normal', range: 'U+0-10FFFF' }
      document.fonts.add(face)
      clearMeasureCache()
      return { face, asset }
    })()
    installed.set(id, pending)
    void pending.catch(() => { if (installed.get(id) === pending) installed.delete(id) })
  }
  return (await pending).asset
}

export function releaseOtherFonts(reader: string, quote: string) {
  for (const [id, pending] of installed) {
    if (id === reader || id === quote) continue
    installed.delete(id)
    void pending.then(({ face }) => document.fonts.delete(face), () => {})
  }
}
