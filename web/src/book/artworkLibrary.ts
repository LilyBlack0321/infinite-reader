import { openDB } from 'idb'
import { decodeArtwork, importArtwork } from './localArtwork.ts'

// Images stay in a separate local database, outside book state, progress and sync.
function openLibrary() {
  return openDB('infinite-reader:artwork', 1, {
    upgrade(db) { db.createObjectStore('looks') },
  })
}
let connection: ReturnType<typeof openLibrary> | undefined
function database() {
  return connection ??= openLibrary().catch(error => { connection = undefined; throw error })
}

type Picture = { blob: Blob; image: HTMLImageElement }
interface Snapshot<T> {
  value: T
  picture: Picture | null
  error: 'image' | 'storage' | null
  busy: boolean
}

export class ArtworkLibrary<T extends object> {
  private listeners = new Set<() => void>()
  private key = ''
  private revision = 0
  private state: Snapshot<T>
  private readonly family: string
  private readonly normalize: (input?: Partial<T>) => T

  constructor(family: string, normalize: (input?: Partial<T>) => T) {
    this.family = family
    this.normalize = normalize
    this.state = { value: normalize(), picture: null, error: null, busy: false }
  }
  snapshot = () => this.state
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  private update(patch: Partial<Snapshot<T>>) {
    this.state = { ...this.state, ...patch }
    this.listeners.forEach(fn => fn())
  }

  // A late decode must never replace edits or follow the reader into another book.
  open(scope: string) {
    const key = this.family + ':current:' + encodeURIComponent(scope)
    if (this.key === key) return
    this.key = key
    this.update({ value: this.normalize(), picture: null, error: null })
    void this.read(key, false)
  }

  private async read(key: string, apply: boolean) {
    const revision = ++this.revision
    this.update({ busy: true })
    try {
      const db = await database()
      const tx = db.transaction('looks')
      const [value, blob] = await Promise.all([tx.store.get(key), tx.store.get(key + ':image'), tx.done])
      if (revision !== this.revision) return
      const picture = blob instanceof Blob ? { blob, image: await decodeArtwork(blob) } : null
      if (revision !== this.revision) return
      if (apply) this.set(this.normalize(value), picture)
      else this.update({ value: this.normalize(value), picture, busy: false })
    } catch {
      if (revision === this.revision) this.update({ error: 'storage', busy: false })
    }
  }

  async upload(file: File, maxSide: number, patch: Partial<T>) {
    const revision = ++this.revision
    this.update({ busy: true, error: null })
    try {
      const blob = await importArtwork(file, maxSide)
      const image = await decodeArtwork(blob)
      if (revision === this.revision) this.set(patch, { image, blob })
    } catch {
      if (revision === this.revision) this.update({ error: 'image', busy: false })
    }
  }

  set(patch: Partial<T>, picture = this.state.picture) {
    const changed = picture !== this.state.picture
    const value = this.normalize({ ...this.state.value, ...patch })
    const revision = ++this.revision
    this.update({ value, picture, error: null, busy: false })
    void this.write(this.key, changed).catch(() => {
      if (revision === this.revision) this.update({ error: 'storage' })
    })
  }
  reset() { this.set(this.normalize(), null) }

  private async write(key: string, writeImage: boolean) {
    const { value, picture } = this.state
    const db = await database()
    const tx = db.transaction('looks', 'readwrite')
    const style = tx.store.put(value, key)
    const image = writeImage && (picture
      ? tx.store.put(picture.blob, key + ':image')
      : tx.store.delete(key + ':image'))
    await Promise.all([style, image, tx.done])
  }

  // Named copies are reusable across books. Active edits never overwrite them.
  private get prefix() { return this.family + ':saved:' }
  async names(): Promise<string[]> {
    const keys = await (await database()).getAllKeys('looks', IDBKeyRange.bound(this.prefix, this.prefix + '\uffff'))
    return keys.map(String).filter(key => !key.endsWith(':image')).map(key => decodeURIComponent(key.slice(this.prefix.length)))
  }
  save(name: string) { return this.write(this.prefix + encodeURIComponent(name), true) }
  apply(name: string) { return this.read(this.prefix + encodeURIComponent(name), true) }
  async remove(name: string) {
    const key = this.prefix + encodeURIComponent(name)
    const db = await database()
    const tx = db.transaction('looks', 'readwrite')
    await Promise.all([tx.store.delete(key), tx.store.delete(key + ':image'), tx.done])
  }
}
