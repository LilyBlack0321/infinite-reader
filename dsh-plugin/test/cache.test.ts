import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { describe, it } from 'node:test'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { InfiniteReaderClient } from '../src/host/client.ts'
import { resolvePluginConfig } from '../src/host/config.ts'
import {
  PersistentDiskCache,
  bookInvalidationPrefixes,
  classifyUserApiCache,
  parseByteRange,
} from '../src/host/diskCache.ts'
import { registerWebProxy } from '../src/host/proxy.ts'

function makeMemoryCredentials() {
  const map = new Map<string, unknown>()
  return {
    async readRecord(key: string) { return map.get(key) as never },
    async modifyRecord(key: string, fn: (current: unknown) => Promise<unknown>) {
      const next = await fn(map.get(key))
      if (next === undefined) map.delete(key)
      else map.set(key, next)
    },
    async deleteRecord(key: string) { map.delete(key) },
  }
}

function makeFakeReq(method: string, url: string, headers: Record<string, string> = {}): IncomingMessage {
  const stream = Readable.from([]) as unknown as IncomingMessage
  stream.method = method
  stream.url = url
  stream.headers = headers
  return stream
}

function makeFakeRes() {
  const emitter = new EventEmitter()
  let statusCode = 200
  let headers: Record<string, unknown> = {}
  const chunks: Buffer[] = []
  const res = Object.assign(emitter, {
    headersSent: false,
    writableEnded: false,
    writeHead(code: number, h: Record<string, unknown>) {
      statusCode = code
      headers = h
      res.headersSent = true
      return res
    },
    write(chunk: Buffer | string) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      return true
    },
    end(chunk?: Buffer | string) {
      if (chunk !== undefined) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      res.writableEnded = true
      emitter.emit('finish')
      emitter.emit('close')
      return res
    },
    destroy() {
      res.writableEnded = true
      emitter.emit('close')
    },
  }) as unknown as ServerResponse & { headersSent: boolean; writableEnded: boolean }
  return {
    res,
    read: () => ({ statusCode, headers, body: Buffer.concat(chunks), text: Buffer.concat(chunks).toString('utf8') }),
  }
}

describe('disk cache helpers', () => {
  it('parses byte ranges safely', () => {
    assert.deepEqual(parseByteRange('bytes=0-3', 10), { start: 0, end: 3 })
    assert.deepEqual(parseByteRange('bytes=6-', 10), { start: 6, end: 9 })
    assert.deepEqual(parseByteRange('bytes=-4', 10), { start: 6, end: 9 })
    assert.deepEqual(parseByteRange('bytes=4-99', 10), { start: 4, end: 9 })
    assert.equal(parseByteRange('bytes=10-12', 10), null)
    assert.equal(parseByteRange('bytes=5-3', 10), null)
  })

  it('classifies cacheable API routes and mutation invalidations', () => {
    assert.equal(classifyUserApiCache('auth/me'), 'dynamic')
    assert.equal(classifyUserApiCache('books'), 'dynamic')
    assert.equal(classifyUserApiCache('books/b1/file'), 'immutable')
    assert.equal(classifyUserApiCache('books/b1/cover'), 'immutable')
    assert.equal(classifyUserApiCache('books/b1/doc/assets/a1'), 'immutable')
    assert.equal(classifyUserApiCache('books/b1/annotations'), 'dynamic')
    assert.equal(classifyUserApiCache('billing/checkout'), null)
    assert.equal(classifyUserApiCache('ask'), null)
    assert.deepEqual(bookInvalidationPrefixes('books/b1'), { exactKeys: ['books', 'agent-tools/books'], clearBookId: 'b1' })
    assert.deepEqual(bookInvalidationPrefixes('books/b1/notes/n1'), { exactKeys: ['books/b1/annotations', 'books/b1/notes'], clearBookId: null })
  })

  it('enforces LRU size cap and clear()', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ir-cache-lru-'))
    try {
      const cache = new PersistentDiskCache({ rootDir: dir, maxBytes: 1000 })
      await cache.writeAsset('https://ereader.space', '/assets/a.js', { status: 200, headers: {}, immutable: true }, Buffer.alloc(600, 1))
      await new Promise((r) => setTimeout(r, 15))
      await cache.writeAsset('https://ereader.space', '/assets/b.js', { status: 200, headers: {}, immutable: true }, Buffer.alloc(600, 2))
      await new Promise((r) => setTimeout(r, 40))
      const after = await cache.stats()
      assert.ok(after.totalBytes <= 1000, `expected <= 1000, got ${after.totalBytes}`)
      assert.equal(await cache.readAsset('https://ereader.space', '/assets/a.js'), null)
      assert.ok(await cache.readAsset('https://ereader.space', '/assets/b.js'))
      const cleared = await cache.clear()
      assert.equal(cleared.entryCount, 0)
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })
})

describe('proxy persistent offline cache', () => {
  it('serves shell, assets, ranged book files, and dynamic APIs offline while isolating users and respecting 401', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ir-cache-proxy-'))
    try {
      const cache = new PersistentDiskCache({ rootDir: dir, maxBytes: 10 * 1024 * 1024 })
      const creds = makeMemoryCredentials()
      let online = true
      let force401 = false
      const bookBytes = Buffer.from('0123456789ABCDEF')
      const fetchImpl: typeof fetch = async (input, init) => {
        if (!online) throw new TypeError('fetch failed: offline')
        const url = new URL(String(input))
        if (url.pathname === '/shelf') {
          return new Response('<html><head><script src="/assets/main-12345678.js"></script></head><body>ok</body></html>', {
            status: 200,
            headers: { 'content-type': 'text/html' },
          })
        }
        if (url.pathname === '/assets/main-12345678.js') {
          return new Response('console.log("hi")', {
            status: 200,
            headers: { 'content-type': 'text/javascript', 'cache-control': 'public, max-age=31536000, immutable' },
          })
        }
        if (url.pathname === '/api/auth/me') {
          if (force401) return new Response(JSON.stringify({ error: { code: 'unauthorized', message: 'Revoked' } }), { status: 401 })
          return new Response(JSON.stringify({ user: { id: 'u-1', email: 'u1@example.com' } }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }
        if (url.pathname === '/api/books') {
          return new Response(JSON.stringify({ books: [{ id: 'b-1', title: 'Book One' }] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }
        if (url.pathname === '/api/books/b-1/file') {
          return new Response(bookBytes, {
            status: 200,
            headers: { 'content-type': 'application/epub+zip' },
          })
        }
        if (url.pathname === '/api/books/b-1' && (init?.method ?? 'GET') === 'DELETE') {
          return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } })
        }
        return new Response('{}', { status: 404 })
      }

      const client = new InfiniteReaderClient({
        config: resolvePluginConfig({ baseUrl: 'https://ereader.space' }),
        credentials: creds as never,
        fetchImpl,
      })
      await client.saveGrant({
        baseUrl: 'https://ereader.space',
        token: 't'.repeat(43),
        userId: 'u-1',
        email: 'u1@example.com',
        name: null,
        avatarUrl: null,
        expiresAt: Date.now() + 3600_000,
        savedAt: Date.now(),
      })

      let handler!: (req: IncomingMessage, res: ServerResponse) => Promise<void>
      registerWebProxy(
        { webServer: { register(route: { handler: typeof handler }) { handler = route.handler; return () => {} } } } as never,
        client,
        fetchImpl,
        cache,
      )

      const call = async (method: string, url: string, headers: Record<string, string> = {}) => {
        const { res, read } = makeFakeRes()
        await handler(makeFakeReq(method, url, headers), res)
        return read()
      }

      // Warm cache online.
      assert.equal((await call('GET', '/api/infinite-reader/app/shelf')).statusCode, 200)
      assert.equal((await call('GET', '/api/infinite-reader/assets/assets/main-12345678.js')).statusCode, 200)
      assert.equal((await call('GET', '/api/infinite-reader/api/auth/me')).statusCode, 200)
      assert.equal((await call('GET', '/api/infinite-reader/api/books')).statusCode, 200)
      assert.equal((await call('GET', '/api/infinite-reader/api/books/b-1/file')).statusCode, 200)

      // Go completely offline — every read succeeds from disk!
      online = false
      const offShell = await call('GET', '/api/infinite-reader/app/shelf')
      assert.equal(offShell.statusCode, 200)
      assert.equal(offShell.headers['x-ir-cache'], 'stale-offline')
      assert.ok(offShell.text.includes('__IR_APP_CONFIG__'))

      const offAsset = await call('GET', '/api/infinite-reader/assets/assets/main-12345678.js')
      assert.equal(offAsset.statusCode, 200)
      assert.equal(offAsset.headers['x-ir-cache'], 'hit')

      const offMe = await call('GET', '/api/infinite-reader/api/auth/me')
      assert.equal(offMe.statusCode, 200)
      assert.equal(offMe.headers['x-ir-cache'], 'stale-offline')

      const offBooks = await call('GET', '/api/infinite-reader/api/books')
      assert.equal(offBooks.statusCode, 200)
      assert.ok(offBooks.text.includes('Book One'))

      const ranged = await call('GET', '/api/infinite-reader/api/books/b-1/file', { range: 'bytes=2-5' })
      assert.equal(ranged.statusCode, 206)
      assert.equal(ranged.headers['content-range'], 'bytes 2-5/16')
      assert.equal(ranged.text, '2345')

      // Switch to user u-2: must NOT read u-1's cached books.
      await client.saveGrant({
        baseUrl: 'https://ereader.space',
        token: 'u'.repeat(43),
        userId: 'u-2',
        email: 'u2@example.com',
        name: null,
        avatarUrl: null,
        expiresAt: Date.now() + 3600_000,
        savedAt: Date.now(),
      })
      const u2Books = await call('GET', '/api/infinite-reader/api/books')
      assert.equal(u2Books.statusCode, 502)

      // Back to u-1, go online with 401: must revoke and NEVER serve stale auth/me.
      await client.saveGrant({
        baseUrl: 'https://ereader.space',
        token: 't'.repeat(43),
        userId: 'u-1',
        email: 'u1@example.com',
        name: null,
        avatarUrl: null,
        expiresAt: Date.now() + 3600_000,
        savedAt: Date.now(),
      })
      online = true
      force401 = true
      const revoked = await call('GET', '/api/infinite-reader/api/auth/me')
      assert.equal(revoked.statusCode, 401)
      assert.equal(await client.readGrant(), null)

      // Restore u-1 grant and verify DELETE invalidates cached book & shelf list.
      force401 = false
      await client.saveGrant({
        baseUrl: 'https://ereader.space',
        token: 't'.repeat(43),
        userId: 'u-1',
        email: 'u1@example.com',
        name: null,
        avatarUrl: null,
        expiresAt: Date.now() + 3600_000,
        savedAt: Date.now(),
      })
      const del = await call('DELETE', '/api/infinite-reader/api/books/b-1')
      assert.equal(del.statusCode, 200)
      online = false
      const afterDel = await call('GET', '/api/infinite-reader/api/books')
      assert.equal(afterDel.statusCode, 502)

      const stats = await call('GET', '/api/infinite-reader/_cache')
      assert.equal(stats.statusCode, 200)
      assert.ok(JSON.parse(stats.text).totalBytes > 0)
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })
})
