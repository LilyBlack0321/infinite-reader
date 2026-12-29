import { createHash } from 'node:crypto'
import { isIPv4 } from 'node:net'
import { createLibrary } from './library.mjs'
import { rememberAccount, savedAccount } from './profile.mjs'
export { profileDirectory } from './profile.mjs'

function check(ok, message) {
  if (!ok) throw new Error(message)
}

function loopback(host) {
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]'
}

function address(value) {
  let url
  try { url = new URL(value) } catch { throw new Error('地址格式无效') }
  check(!url.username && !url.password && !url.search && !url.hash, '请使用不带账号、密码和查询参数的地址')
  return url
}

export function phoneAddress(value) {
  const url = address(value.includes('://') ? value : 'http://' + value)
  check(url.protocol === 'http:' && url.pathname === '/' && isIPv4(url.hostname) &&
    /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.0\.0\.1$)/.test(url.hostname),
  '请填写手机 Web 服务显示的局域网 IPv4 地址和端口')
  return url
}

function segment(s) {
  check(s && s !== '.' && s !== '..' && !/[\\/\0]/.test(s), 'WebDAV 子目录无效')
  return encodeURIComponent(s)
}

export function progressFile({ name, author }) {
  check(typeof name === 'string' && name.length && typeof author === 'string', '书名或作者无效')
  return segment((name + '_' + author).replace(/[\\/:*?"<>|]/g, '_')) + '.json'
}

function configuration({ url, folder, account, password }) {
  const base = address(url)
  check(base.protocol === 'https:' || (base.protocol === 'http:' && loopback(base.hostname)), 'WebDAV 请使用 HTTPS')
  check(account && !account.includes(':') && password, '请填写账号和应用密码')
  const parts = folder.trim().split('/').filter(Boolean).map(segment)
  base.pathname = [base.pathname.replace(/\/+$/, ''), ...parts, 'bookProgress', ''].join('/')
  return {
    root: base.href,
    auth: 'Basic ' + Buffer.from(account + ':' + password).toString('base64'),
    id: digest([base.href, account]),
    info: { url, folder, account, path: decodeURIComponent(base.pathname) },
  }
}

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')

async function request(url, options = {}, timeout = 12000) {
  try {
    return await fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(timeout) })
  } catch (err) {
    throw new Error(err.name === 'TimeoutError' ? '连接超时，请检查网络后重试' : '连接失败，请检查地址、网络和服务状态')
  }
}

async function readBytes(stream, limit) {
  let length = 0
  const chunks = []
  for await (const chunk of stream) {
    length += chunk.length
    check(length <= limit, '数据超过大小限制')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

async function readJson(stream, limit) {
  const bytes = await readBytes(stream, limit)
  try { return JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, '')) }
  catch { throw new Error('收到无效 JSON，请检查服务地址或进度文件') }
}

function status(res) {
  if (res.ok) return
  throw new Error('HTTP ' + res.status + ' · ' + ({
    401: '账号或应用密码错误', 403: '没有访问权限', 404: '找不到目录或文件',
    412: '进度已被其他设备修改，请重新同步', 429: '请求过于频繁，请稍后再试',
  }[res.status] || '服务请求失败'))
}

// Access tokens are supplied by the import dialog for this request only.
// Both families accept headers, so the token never goes into a URL.
function phoneHeaders({ auth, token }) {
  const headers = { 'X-Legado-Client': 'InfiniteReader' }
  if (auth == null && token == null) return headers
  check(auth === 'legado' || auth === 'bearer', '手机验证方式无效')
  check(typeof token === 'string' && /^[\x20-\x7e]{1,1024}$/.test(token) && token.trim(), '请检查手机访问令牌')
  if (auth === 'bearer') headers.Authorization = 'Bearer ' + token.trim()
  else headers['X-Legado-Token'] = token.trim()
  return headers
}

function authRequired(res, message, auth) {
  const bearer = /^Bearer\b/i.test(res.headers.get('www-authenticate') || '') ||
    /invalid or missing token/i.test(message)
  const error = new Error(auth ? '手机验证失败，请检查令牌和验证方式。' : '手机 Web 服务需要访问令牌。')
  error.phoneAuth = bearer ? 'bearer' : /访问令牌/.test(message) ? 'legado' : auth || 'legado'
  throw error
}

async function phoneCover(data) {
  // Only ask the phone for the cover of an actual shelf entry. Never fetch
  // arbitrary URLs or filesystem paths supplied by the page on this machine.
  const books = await phone('shelf', data)
  const book = books.find(b => b?.bookUrl === data.bookUrl)
  const path = book?.customCoverUrl || book?.coverUrl
  if (typeof path !== 'string' || !path || path.length > 8192) return null
  const url = phoneAddress(data.address)
  url.pathname = '/cover'
  url.searchParams.set('path', path)
  const res = await request(url, { headers: phoneHeaders(data) }, 6000)
  if (!res.ok || res.headers.get('content-type')?.split(';')[0] !== 'image/png') {
    await res.body?.cancel()
    return null
  }
  const image = await readBytes(res.body, 2 * 1024 * 1024)
  if (image.length < 24 || image.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
    image.readUInt32BE(16) > 2048 || image.readUInt32BE(20) > 2048) return null
  return 'data:image/png;base64,' + image.toString('base64')
}

async function phone(op, data, timeout) {
  const url = phoneAddress(data.address)
  url.pathname = { shelf: '/getBookshelf', toc: '/getChapterList', chapter: '/getBookContent' }[op]
  if (op !== 'shelf') {
    check(typeof data.bookUrl === 'string' && data.bookUrl, '手机书籍地址无效')
    url.searchParams.set('url', data.bookUrl)
  }
  if (op === 'chapter') {
    check(Number.isSafeInteger(data.index) && data.index >= 0, '章节序号无效')
    url.searchParams.set('index', data.index)
  }
  const res = await request(url, { headers: phoneHeaders(data) }, timeout ?? (op === 'chapter' ? 40000 : 15000))
  if (res.status === 401 || res.status === 403) {
    const failure = await readJson(res.body, 8192).catch(() => null)
    const message = String(failure?.errorMsg || '')
    if (res.status === 401 || /令牌|token/i.test(message)) authRequired(res, message, data.auth)
    throw new Error('手机拒绝访问，请核对 Web 服务的局域网地址和访问权限')
  }
  status(res)
  const result = await readJson(res.body, 32 * 1024 * 1024)
  if (result?.isSuccess !== true) {
    const message = String(result?.errorMsg || '手机未返回阅读 3.0 接口数据，请核对 Web 服务地址').slice(0, 180)
    if (/访问令牌|invalid or missing token/i.test(message)) authRequired(res, message, data.auth)
    throw new Error(message)
  }
  if (op === 'shelf') check(Array.isArray(result.data), '此版本返回的书架格式不兼容')
  return result.data
}

function dav(config, file, method, options = {}) {
  return request(config.root + file, {
    method, ...options, headers: { Authorization: config.auth, ...options.headers },
  })
}

async function directory(config) {
  const res = await dav(config, '', 'PROPFIND', { headers: { Depth: '0' } })
  await res.body?.cancel()
  status(res)
  check(res.status === 207, '请检查 WebDAV 地址和手机的备份子目录')
}

// Directory entries are hints only. Never request an href from the server.
// The regular read operation checks both identity fields inside the chosen JSON.
export function matchingAuthors(root, name, xml) {
  const base = new URL(root)
  const folder = decodeURIComponent(base.pathname)
  const prefix = decodeURIComponent(progressFile({ name, author: '' })).slice(0, -5)
  const authors = new Set()
  const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
  for (const match of xml.matchAll(/<(?:[\w.-]+:)?href\b[^>]*>([^<]+)<\/(?:[\w.-]+:)?href\s*>/gi)) {
    try {
      const href = match[1].trim().replace(/&(amp|lt|gt|quot|apos);/g, (_, key) => entities[key])
      const url = new URL(href, base)
      if (url.origin !== base.origin || url.search || url.hash || url.username || url.password) continue
      const path = decodeURIComponent(url.pathname)
      if (!path.startsWith(folder + prefix) || !path.endsWith('.json')) continue
      const author = path.slice(folder.length + prefix.length, -5)
      if (!/[\\/\0]/.test(author)) authors.add(author)
    } catch { /* Ignore malformed or unrelated entries. */ }
  }
  return [...authors].sort()
}

async function findAuthors(config, name) {
  const res = await dav(config, '', 'PROPFIND', {
    headers: { Depth: '1', 'Content-Type': 'application/xml; charset=utf-8' },
    body: '<d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>',
  })
  status(res)
  check(res.status === 207, '云盘不支持查找同名进度，请填写作者')
  return matchingAuthors(config.root, name, (await readBytes(res.body, 8 * 1024 * 1024)).toString('utf8'))
}

function progress(value, book, reading = false) {
  check(value && value.name === book.name && value.author === book.author, '书名或作者与文件不符，已停止同步')
  // LegadoTeam's enhanced sync reads older files without a timestamp as time 0.
  const { name, author, durChapterIndex, durChapterPos, durChapterTime = reading ? 0 : undefined, durChapterTitle } = value
  check([durChapterIndex, durChapterPos, durChapterTime].every(n => Number.isSafeInteger(n) && n >= 0)
    && durChapterIndex < 2147483647 && durChapterPos < 2147483647
    && (durChapterTitle == null || typeof durChapterTitle === 'string'), '进度内容异常，已停止同步')
  return { name, author, durChapterIndex, durChapterPos, durChapterTime, durChapterTitle: durChapterTitle ?? null }
}

async function phoneProgress(op, data, writers) {
  const { book, phone: connection, bookUrl } = data
  check(typeof bookUrl === 'string' && bookUrl, '请先连接手机书架')
  const key = 'lan:' + bookUrl
  async function read(first) {
    let items
    try { items = await phone('shelf', connection, 3500) }
    catch (err) {
      // Only a failed preflight can fall back. Once a POST has been sent
      // its outcome may be unknown, and it must never be duplicated.
      if (first && /^连接(失败|超时)/.test(err.message)) throw Error('手机未连接')
      throw err
    }
    const same = items.filter(b => b?.name === book.name && (b.author ?? '') === book.author)
    check(same.length === 1 && same[0].bookUrl === bookUrl && /\.txt$/i.test(same[0].originName),
      '手机书籍不存在、地址已改变或有同名副本，请重新核对')
    const value = progress({ ...same[0], author: same[0].author ?? '' }, book, true)
    return { value, version: digest(value) }
  }
  if (op === 'lanRead') return read(true)
  check(!writers.has(key), '本书正在同步，请稍后再试')
  writers.add(key)
  try {
    const next = progress(data.value, book)
    const before = await read(true)
    check(before.version === data.version, '手机进度刚刚发生变化，请重新同步')
    const url = phoneAddress(connection.address)
    url.pathname = '/saveBookProgress'
    const res = await request(url, { method: 'POST',
      headers: { ...phoneHeaders(connection), 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...next, url: bookUrl }) })
    status(res)
    const result = await readJson(res.body, 65536)
    check(result?.isSuccess === true, '手机未接受进度，请检查版本和验证设置')
    const saved = await read(false)
    check(saved.value.durChapterIndex === next.durChapterIndex && saved.value.durChapterPos === next.durChapterPos,
      '手机未保存准确位置，请检查版本或改用 WebDAV')
    return saved
  } finally { writers.delete(key) }
}

async function readProgress(config, book) {
  const res = await dav(config, progressFile(book), 'GET', { headers: { 'Cache-Control': 'no-cache' } })
  if (res.status === 404) {
    await res.body?.cancel()
    await directory(config)
    return { value: null, version: 'missing' }
  }
  status(res)
  const value = progress(await readJson(res.body, 65536), book, true)
  return { value, version: digest(value), etag: res.headers.get('etag') }
}

async function writeProgress(config, book, data) {
  const next = progress(data.value, book)
  const old = await readProgress(config, book)
  check(old.version === data.version, '云端进度刚刚发生变化，请重新同步')
  const headers = { 'Content-Type': 'application/json; charset=utf-8' }
  if (!old.value) headers['If-None-Match'] = '*'
  else if (old.etag?.startsWith('"')) headers['If-Match'] = old.etag
  const res = await dav(config, progressFile(book), 'PUT', { headers, body: JSON.stringify(next) })
  await res.body?.cancel()
  status(res)
  const saved = await readProgress(config, book)
  check(saved.version === digest(next), '写入后未能核实云端进度，请重新同步')
  return saved
}

// A phone receives only its own access token. WebDAV credentials never
// appear in replies, book data, or a phone request.
export function createBridge({ profile, pickFolder } = {}) {
  const library = createLibrary(profile, pickFolder)
  let config, restore
  const init = async () => {
    const stored = await savedAccount(profile)
    if (stored) config = { ...configuration(stored), remembered: true }
  }
  const writers = new Set()
  const info = () => config ? { ...config.info, id: config.id, remembered: !!config.remembered } : null
  async function run(op, data) {
    if (op === 'cover') return phoneCover(data)
    if (['shelf', 'toc', 'chapter'].includes(op)) return phone(op, data)
    if (op === 'features') return { remember: !!profile && process.platform === 'win32' }
    if (op === 'lanRead' || op === 'lanWrite') {
      try { return { ...await phoneProgress(op, data, writers), transport: 'lan' } }
      catch (err) {
        if (err.message !== '手机未连接' || !config || config.id !== data.id || !data.fallback) throw err
        return { ...await run(op === 'lanRead' ? 'read' : 'write', data), transport: 'dav' }
      }
    }
    await (restore ??= init().catch(() => {}))
    if (op === 'status') return info()
    if (op === 'disconnect') {
      if (profile) await rememberAccount(profile, null)
      config = undefined
      return null
    }
    if (op === 'connect') {
      const candidate = configuration(data)
      await directory(candidate)
      const { url, folder, account, password } = data
      const remembered = data.remember === 'on'
      if (profile || remembered) await rememberAccount(profile, remembered ? { url, folder, account, password } : null)
      config = { ...candidate, remembered }
      return info()
    }
    const active = config
    check(active && active.id === data.id, '请重新连接 WebDAV')
    if (op === 'authors') return findAuthors(active, data.name)
    const file = progressFile(data.book)
    if (op === 'read') return readProgress(active, data.book)
    check(op === 'write', '无效操作')
    check(!writers.has(file), '本书正在同步，请稍后再试')
    writers.add(file)
    try { return await writeProgress(active, data.book, data) }
    finally { writers.delete(file) }
  }

  const handler = async (req, res, next) => {
    const local = req.url?.startsWith('/__library/')
    if (!local && !req.url?.startsWith('/__md3/')) return next()
    const binary = local && req.headers['content-type'] === 'application/octet-stream'
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')
    const host = req.headers.host
    if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) ||
      !/^(localhost|127\.0\.0\.1|\[::1\]):\d+$/.test(host) ||
      req.headers.origin !== 'http://' + host || req.method !== 'POST' ||
      (!binary && req.headers['content-type'] !== 'application/json')) {
      res.statusCode = 403
      return res.end('{}')
    }
    try {
      let result
      if (local) {
        const op = req.url.slice('/__library/'.length)
        if (binary) {
          check(op === 'save' || op === 'copy', '无效操作')
          const bytes = await readBytes(req, 512 * 1024 * 1024)
          const end = 4 + bytes.readUInt32BE()
          check(end < bytes.length && end <= 32 * 1024 * 1024, '书籍信息过大')
          result = await library.run(op, JSON.parse(bytes.toString('utf8', 4, end)), bytes.subarray(end))
        } else result = await library.run(op, await readJson(req, 16 * 1024 * 1024))
        if (op === 'file' && result) {
          res.setHeader('Content-Type', 'application/octet-stream')
          res.setHeader('X-Reader-Mime', encodeURIComponent(result.mime))
          return res.end(result.bytes)
        }
      } else result = await run(req.url.slice('/__md3/'.length), await readJson(req, 65536))
      res.end(JSON.stringify({ result }))
    } catch (err) {
      res.statusCode = 400
      res.end(JSON.stringify({ error: err.message, phoneAuth: err.phoneAuth }))
    }
  }
  return Object.assign(handler, { close: library.close })
}
