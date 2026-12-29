import { join, basename, dirname, resolve } from 'node:path'
import { existsSync, realpathSync, lstatSync, mkdirSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { loadFile, saveFile, pickFolder } from './profile.mjs'

const check = (ok, reason = '数据目录请求无效') => { if (!ok) throw Error(reason) }
const config = 'library.json'
const folder = 'InfiniteReaderData'
const filename = 'library.sqlite'

function safeLocation(path) {
  const root = realpathSync(path)
  const project = basename(process.cwd()) === 'web' ? resolve(process.cwd(), '..') : process.cwd()
  for (let p = root; ; p = dirname(p)) {
    check(p !== project && !existsSync(join(p, '.git')), '请在项目和 Git 仓库外选择私人目录')
    if (p === dirname(p)) break
  }
  return basename(root) === folder ? root : join(root, folder)
}

async function openLibrary(path, existing) {
  check(typeof path === 'string' && path.endsWith(folder), '数据目录设置异常')
  const file = join(path, filename)
  if (existing) check(existsSync(file), '找不到原书架，请检查磁盘和目录')
  else if (!existsSync(path)) mkdirSync(path, { mode: 0o700 })
  check(lstatSync(path).isDirectory() && !lstatSync(path).isSymbolicLink(), '请使用普通文件夹')
  const create = !existsSync(file)
  if (!create) check(lstatSync(file).isFile() && !lstatSync(file).isSymbolicLink())
  const { DatabaseSync } = await import('node:sqlite').catch(() => {
    throw Error('目录书架需要 Node.js 22.13 或更新版本')
  })
  const db = new DatabaseSync(file)
  try {
    db.exec('PRAGMA busy_timeout=3000; PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON')
    if (create) {
      db.exec('BEGIN; CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT NOT NULL); ' +
        'CREATE TABLE books(id TEXT PRIMARY KEY, meta TEXT NOT NULL, state TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0); ' +
        'CREATE TABLE files(id TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE, mime TEXT NOT NULL, data BLOB NOT NULL); ' +
        'CREATE TABLE annotations(id TEXT, book TEXT REFERENCES books(id) ON DELETE CASCADE, content TEXT NOT NULL, PRIMARY KEY(book,id));')
      db.prepare('INSERT INTO settings VALUES (?,?)').run('library', randomUUID())
      db.exec('COMMIT')
    }
    const id = db.prepare("SELECT value FROM settings WHERE key='library'").get()?.value
    check(id && (!existing || existing === id), '数据目录中的书架已变更，请重新选择')
    return { db, id, path }
  } catch (err) {
    db.close()
    throw err
  }
}

function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE')
  try { const result = fn(); db.exec('COMMIT'); return result }
  catch (err) { db.exec('ROLLBACK'); throw err }
}

function info(library) {
  if (!library) return null
  const { id, path, db } = library
  const prefs = db.prepare("SELECT value FROM settings WHERE key='prefs'").get()
  return { id, path, count: db.prepare('SELECT count(*) AS n FROM books').get().n, prefs: prefs ? JSON.parse(prefs.value) : null }
}

function savePrefs(db, prefs, seed) {
  if (!prefs) return
  db.prepare('INSERT INTO settings VALUES (?,?) ON CONFLICT(key) DO ' +
    (seed ? 'NOTHING' : 'UPDATE SET value=excluded.value')).run('prefs', JSON.stringify(prefs))
}

function addBook(db, input, file, copy) {
  const { meta, mime, state, annotations } = input
  const id = meta?.id
  check(typeof id === 'string' && id.startsWith('bk_') && typeof mime === 'string' && file?.length)
  return transaction(db, () => {
    const stored = db.prepare('INSERT INTO books(id, meta, state) VALUES (?,?,?) ON CONFLICT(id) DO ' +
      (copy ? 'NOTHING' : 'UPDATE SET meta=excluded.meta'))
      .run(id, JSON.stringify(meta), JSON.stringify(copy && state || {}))
    if (stored.changes) db.prepare('INSERT OR REPLACE INTO files VALUES (?,?,?)').run(id, mime, file)
    if (copy && stored.changes) {
      const insert = db.prepare('INSERT INTO annotations VALUES (?,?,?)')
      for (const a of annotations) {
        check(a.bookId === id && typeof a.id === 'string')
        insert.run(a.id, id, JSON.stringify(a))
      }
    }
    return !!stored.changes
  })
}

// All browser profiles pointed at this launcher use one active database.
// The library ID prevents a tab left open during a switch from writing into another shelf.
export function createLibrary(profile, choose = pickFolder) {
  let active, pending, init, unavailable, changing = false
  const start = async () => {
    if (!profile) return
    try {
      const text = await loadFile(join(profile, config))
      if (text) {
        const { path, id } = JSON.parse(text)
        active = await openLibrary(path, id)
      }
    } catch { unavailable = '数据目录无法打开，请检查磁盘，或在「扩展」中重新选择目录。' }
  }
  async function run(op, input, file) {
    await (init ??= start())
    if (op === 'status') return { library: info(active), error: unavailable }
    check(profile, '请使用本机启动器')
    check((active?.id ?? null) === input.library, '书架已切换，请刷新页面')
    if (['pick', 'activate', 'browser'].includes(op)) {
      check(!changing, '正在切换目录，请稍候')
      changing = true
      try {
        if (op === 'pick') {
          const path = await choose()
          if (!path) return null
          const target = safeLocation(path)
          check(target !== active?.path, '已在使用该目录')
          pending?.db.close()
          pending = undefined
          pending = await openLibrary(target)
          return info(pending)
        }
        if (op === 'activate') {
          check(pending && pending.id === input.target, '请重新选择目录')
          savePrefs(pending.db, input.prefs, true)
          await saveFile(profile, config, JSON.stringify({ id: pending.id, path: pending.path }))
        } else await saveFile(profile, config, null)
        active?.db.close()
        active = op === 'activate' ? pending : undefined
        if (!active) pending?.db.close()
        pending = undefined
        unavailable = undefined
        return info(active)
      } finally { changing = false }
    }
    if (op === 'copy') {
      check(!changing && pending && pending.id === input.target, '请重新选择目录')
      return addBook(pending.db, input, file, true)
    }
    check(active && !unavailable, '数据目录未启用')
    const { db } = active
    if (op === 'list') return db.prepare('SELECT meta FROM books').all().map(r => JSON.parse(r.meta)).sort((a, b) => b.addedAt - a.addedAt)
    if (op === 'save') return addBook(db, input, file, false)
    if (op === 'prefs') return savePrefs(db, input.prefs, false)
    const { id, patch, annotation } = input
    check(typeof id === 'string' && id.startsWith('bk_'))
    if (op === 'file') {
      const row = db.prepare('SELECT data,mime FROM files WHERE id=?').get(id)
      if (row) return { bytes: row.data, mime: row.mime }
      return null
    }
    if (op === 'delete') { db.prepare('DELETE FROM books WHERE id=?').run(id); return }
    if (op === 'notes') return db.prepare('SELECT content FROM annotations WHERE book=?').all(id).map(r => JSON.parse(r.content))
    if (op === 'note') {
      check(annotation?.bookId === id && typeof annotation.id === 'string')
      db.prepare('INSERT OR REPLACE INTO annotations VALUES (?,?,?)').run(annotation.id, id, JSON.stringify(annotation))
      return
    }
    if (op === 'removeNote') { db.prepare('DELETE FROM annotations WHERE book=? AND id=?').run(id, input.noteId); return }
    if (op === 'state') {
      const row = db.prepare('SELECT state,revision FROM books WHERE id=?').get(id)
      return row && { state: JSON.parse(row.state), revision: row.revision }
    }
    check(op === 'update' || op === 'patch')
    return transaction(db, () => {
      const row = db.prepare('SELECT meta,state,revision FROM books WHERE id=?').get(id)
      check(row, '目录中已没有这本书，请刷新书架')
      if (op === 'update') {
        const meta = JSON.parse(row.meta)
        db.prepare('UPDATE books SET meta=? WHERE id=?').run(JSON.stringify({ ...meta, ...patch, id }), id)
      } else {
        if (patch.md3) check(input.revision === row.revision, '另一浏览器已更新进度，请刷新后继续')
        const revision = row.revision + (patch.md3 ? 1 : 0)
        db.prepare('UPDATE books SET state=?,revision=? WHERE id=?').run(JSON.stringify({ ...JSON.parse(row.state), ...patch }), revision, id)
        return revision
      }
    })
  }
  return { run, close() { pending?.db.close(); active?.db.close() } }
}
