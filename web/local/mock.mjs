import http from 'node:http'
import { once } from 'node:events'

export async function listen(handler) {
  const server = http.createServer(handler)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    url: 'http://127.0.0.1:' + server.address().port,
    close: () => { server.closeAllConnections(); server.close() },
  }
}

// Synthetic book only. No access to an actual phone or cloud account.
export async function mockServices() {
  const book = {
    name: '示例书甲', author: '测试作者', bookUrl: 'content://books/示例书甲%20+&.txt',
    type: 264, originName: '示例书甲.txt', totalChapterNum: 1000,
    coverUrl: 'https://example.invalid/cover.png', customCoverUrl: '/covers/本地 +&%.png',
    durChapterIndex: 420, durChapterPos: 4096, durChapterTitle: '第四百二十一章', durChapterTime: Date.UTC(2024, 0, 1),
  }
  const chapters = Array.from({ length: 1000 }, (_, index) =>
    ({ index, title: index === book.durChapterIndex ? book.durChapterTitle : '模拟章节 ' + index, start: index * 20000, end: (index + 1) * 20000 }))
  const mock = {
    file: { ...book }, writes: 0, rev: 1, calls: [], fail: -1, blocked: 0, unavailable: false, chapters,
    authors: [book.author], searches: 0, reads: 0, phoneWrites: 0, failAfterPhoneWrite: false,
    delay: () => 0, activeReads: 0, peakReads: 0, overload: -1,
    book, phoneOff: false, lastHeaders: {}, auth: null, token: crypto.randomUUID(), edited: -1, covers: 0,
  }
  const server = await listen(async (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    const reply = data => res.end(JSON.stringify({ isSuccess: true, data }))
    if (!url.pathname.startsWith('/dav/')) {
      if (mock.phoneOff) return req.socket.destroy()
      const save = url.pathname === '/saveBookProgress'
      if (url.searchParams.has('token') || req.method !== (save ? 'POST' : 'GET')) return res.writeHead(403).end()
      const bearer = req.headers.authorization
      const token = req.headers['x-legado-token']
      if ((bearer && mock.auth !== 'bearer') || (token && mock.auth !== 'legado')) return res.writeHead(403).end()
      if (mock.auth === 'legado' && token !== mock.token) {
        return res.writeHead(401).end(JSON.stringify({ isSuccess: false, errorMsg: '请登录或提供有效的访问令牌' }))
      }
      if (mock.auth === 'bearer' && bearer !== 'Bearer ' + mock.token) {
        return res.writeHead(401, { 'WWW-Authenticate': 'Bearer realm="legado"' })
          .end(JSON.stringify({ isSuccess: false, errorMsg: 'Unauthorized: invalid or missing token' }))
      }
      if (save) {
        let data = ''
        for await (const chunk of req) data += chunk
        const { url: bookUrl, ...value } = JSON.parse(data)
        if (bookUrl !== book.bookUrl || value.name !== book.name || value.author !== book.author ||
            Object.keys(value).length !== 6) return res.writeHead(400).end()
        Object.assign(book, value)
        mock.phoneWrites++
        if (mock.failAfterPhoneWrite) return req.socket.destroy()
        return reply('')
      }
      if (url.pathname === '/getBookshelf') return reply([book])
      if (url.pathname === '/cover') {
        if (url.searchParams.get('path') !== book.customCoverUrl) return res.writeHead(404).end()
        mock.covers++
        return res.writeHead(200, { 'Content-Type': 'image/png' }).end(
          Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'))
      }
      if (url.searchParams.get('url') !== book.bookUrl) { res.writeHead(400).end(); return }
      if (url.pathname === '/getChapterList' && !req.headers['x-legado-client']) return res.writeHead(403).end()
      if (url.pathname === '/getChapterList') return reply(chapters)
      if (url.pathname === '/getBookContent') {
        const index = Number(url.searchParams.get('index'))
        mock.calls.push(index)
        const delay = mock.delay(index)
        if (delay) {
          mock.peakReads = Math.max(mock.peakReads, ++mock.activeReads)
          await new Promise(resolve => setTimeout(resolve, delay))
          mock.activeReads--
        }
        if (index === mock.overload) {
          mock.overload = -1
          return res.writeHead(429).end()
        }
        if (index === mock.fail) return res.end(JSON.stringify({ isSuccess: false, errorMsg: '模拟断线' }))
        if (index === mock.edited) return reply('同名书的另一版本')
        return reply(Array.from({ length: 120 }, (_, i) =>
          '　　' + index + ' / ' + i + '　这是用于测试的段落。沿河的小路铺满了金色落叶，晚风吹过桥头，远处有一盏灯亮了起来。').join('\n'))
      }
      res.writeHead(404).end()
      return
    }
    if (req.headers['x-legado-token'] || req.headers['x-legado-client'] ||
      req.headers.authorization !== 'Basic ' + Buffer.from('demo:test').toString('base64')) {
      res.writeHead(401).end()
      return
    }
    if (mock.blocked) { res.writeHead(mock.blocked).end(); return }
    if (req.method === 'PROPFIND') {
      if (req.headers.depth === '0') { res.writeHead(207).end('<multistatus/>'); return }
      mock.searches++
      const entries = mock.authors.map(a => '<d:response><d:href>' + url.pathname +
        encodeURIComponent(book.name + '_' + a) + '.json</d:href></d:response>').join('')
      res.writeHead(207).end('<d:multistatus xmlns:d="DAV:">' + entries + '</d:multistatus>')
      return
    }
    if (decodeURIComponent(url.pathname) !== '/dav/legado/bookProgress/示例书甲_测试作者.json') {
      res.writeHead(400).end()
      return
    }
    if (req.method === 'GET') {
      mock.reads++
      if (mock.unavailable) { res.writeHead(503).end(); return }
      if (!mock.file) { res.writeHead(404).end(); return }
      res.setHeader('ETag', '"' + mock.rev + '"')
      res.end(JSON.stringify(mock.file))
      return
    }
    if (req.method === 'PUT') {
      mock.lastHeaders = req.headers
      let data = ''
      for await (const chunk of req) data += chunk
      mock.file = JSON.parse(data)
      mock.writes++
      mock.rev++
      res.writeHead(204).end()
      return
    }
    res.writeHead(405).end()
  })
  return Object.assign(mock, server)
}
