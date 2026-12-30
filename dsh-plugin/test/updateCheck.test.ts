import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import type { IncomingMessage, ServerResponse } from 'node:http'
import test from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import type { InfiniteReaderClient } from '../src/host/client.ts'
import { registerWebProxy } from '../src/host/proxy.ts'
import {
  PluginUpdateChecker,
  compareSemver,
  getCurrentPluginVersion,
  validateUpdateManifest,
} from '../src/host/updateCheck.ts'
import { DEFAULT_BASE_URL } from '../src/types.ts'

function makeFakeReq(method: string, url: string): IncomingMessage {
  const req = Readable.from([]) as unknown as IncomingMessage
  req.method = method
  req.url = url
  req.headers = { host: 'dsh.local' }
  return req
}

function makeFakeRes() {
  const res = new EventEmitter() as unknown as ServerResponse & {
    statusCode: number
    headers: Record<string, string>
    chunks: Buffer[]
    writableEnded: boolean
    headersSent: boolean
  }
  res.statusCode = 200
  res.headers = {}
  res.chunks = []
  res.writableEnded = false
  res.headersSent = false
  res.writeHead = ((status: number, headers?: Record<string, string>) => {
    res.statusCode = status
    res.headersSent = true
    if (headers) {
      for (const [k, v] of Object.entries(headers)) res.headers[k.toLowerCase()] = String(v)
    }
    return res
  }) as ServerResponse['writeHead']
  res.write = ((chunk: Buffer | string) => {
    res.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    return true
  }) as ServerResponse['write']
  res.end = ((chunk?: Buffer | string) => {
    if (chunk !== undefined && chunk !== null) {
      res.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    }
    res.writableEnded = true
    res.emit('finish')
    res.emit('close')
    return res
  }) as ServerResponse['end']
  res.destroy = (() => res) as ServerResponse['destroy']
  return res
}

test('compareSemver orders stable and prerelease versions accurately', () => {
  assert.ok(compareSemver('0.5.9', '0.5.8') > 0)
  assert.ok(compareSemver('0.5.10', '0.5.9') > 0)
  assert.ok(compareSemver('1.0.0', '0.99.99') > 0)
  assert.equal(compareSemver('0.5.9', '0.5.9'), 0)
  assert.ok(compareSemver('0.5.9-alpha.1', '0.5.9') < 0)
  assert.ok(compareSemver('0.5.9-alpha.2', '0.5.9-alpha.1') > 0)
  assert.ok(compareSemver('0.5.8', '0.5.9') < 0)
  assert.match(getCurrentPluginVersion(), /^\d+\.\d+\.\d+/)
})

test('validateUpdateManifest enforces same-origin .tgz URLs and clean fields', () => {
  const valid = validateUpdateManifest(
    {
      name: 'dsh-plugin-infinite-reader',
      version: '0.6.0',
      url: 'https://ereader.space/downloads/dsh-plugin-infinite-reader-0.6.0.tgz',
      latestUrl: 'https://ereader.space/downloads/dsh-plugin-infinite-reader.tgz',
      publishedAt: '2026-12-30T02:00:00Z',
      commit: '5b34a00bb16c',
      notes: 'Semi-automatic update check.',
    },
    'https://ereader.space',
  )
  assert.ok(valid)
  assert.equal(valid.version, '0.6.0')
  assert.equal(valid.url, 'https://ereader.space/downloads/dsh-plugin-infinite-reader-0.6.0.tgz')

  // Reject cross-origin URLs, non-.tgz targets, HTTP when disallowed, and invalid semver.
  assert.equal(
    validateUpdateManifest({ version: '0.6.0', url: 'https://evil.example/plugin.tgz' }, 'https://ereader.space'),
    null,
  )
  assert.equal(
    validateUpdateManifest({ version: '0.6.0', url: 'https://ereader.space/downloads/plugin.zip' }, 'https://ereader.space'),
    null,
  )
  assert.equal(
    validateUpdateManifest({ version: '0.6.0', url: 'http://127.0.0.1:8787/downloads/p.tgz' }, 'http://127.0.0.1:8787', false),
    null,
  )
  assert.ok(
    validateUpdateManifest({ version: '0.6.0', url: 'http://127.0.0.1:8787/downloads/p.tgz' }, 'http://127.0.0.1:8787', true),
  )
  assert.equal(
    validateUpdateManifest({ version: 'not-semver', url: 'https://ereader.space/downloads/p.tgz' }, 'https://ereader.space'),
    null,
  )
})

test('PluginUpdateChecker caches manifest checks, honors force=true, and degrades gracefully on 404/network error', async () => {
  let fetches = 0
  let clock = 1_000_000
  let nextStatus = 200
  let latestVer = '0.6.0'
  const checker = new PluginUpdateChecker({
    baseUrl: 'https://ereader.space',
    currentVersion: '0.5.9',
    now: () => clock,
    fetchImpl: (async (url, init) => {
      fetches += 1
      assert.equal(String(url), 'https://ereader.space/downloads/dsh-plugin-latest.json')
      assert.equal(init?.redirect, 'error')
      assert.equal((init?.headers as Record<string, string>)?.authorization, undefined)
      if (nextStatus === 404) return new Response('Not found', { status: 404 })
      return new Response(
        JSON.stringify({
          name: 'dsh-plugin-infinite-reader',
          version: latestVer,
          url: `https://ereader.space/downloads/dsh-plugin-infinite-reader-${latestVer}.tgz`,
          latestUrl: 'https://ereader.space/downloads/dsh-plugin-infinite-reader.tgz',
          notes: 'New update ready.',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }) as typeof fetch,
  })

  const first = await checker.check(false)
  assert.equal(first.updateAvailable, true)
  assert.equal(first.currentVersion, '0.5.9')
  assert.equal(first.latestVersion, '0.6.0')
  assert.equal(fetches, 1)

  // Cached hit
  clock += 60_000
  const cached = await checker.check(false)
  assert.equal(cached.latestVersion, '0.6.0')
  assert.equal(fetches, 1)

  // Force refresh picks up equal version
  latestVer = '0.5.9'
  const forced = await checker.check(true)
  assert.equal(forced.updateAvailable, false)
  assert.equal(fetches, 2)

  // 404 degrades gracefully without throwing
  nextStatus = 404
  const missing = await checker.check(true)
  assert.equal(missing.updateAvailable, false)
  assert.equal(missing.error, 'manifest_not_found')
})

test('proxy serves /_update without requiring an Infinite Reader bearer token', async () => {
  let handler!: (req: IncomingMessage, res: ServerResponse) => Promise<void>
  const ctx = {
    webServer: {
      register: (def: { handler: typeof handler }) => {
        handler = def.handler
        return () => {}
      },
    },
  } as unknown as Context
  const client = {
    config: { baseUrl: DEFAULT_BASE_URL, allowLoopbackHttp: false, requestTimeoutMs: 5000, cacheEnabled: true, maxCacheMb: 128, localAiMode: 'dsh' },
    readGrant: async () => null,
  } as unknown as InfiniteReaderClient
  const checker = new PluginUpdateChecker({
    baseUrl: DEFAULT_BASE_URL,
    currentVersion: '0.5.8',
    fetchImpl: (async () =>
      new Response(
        JSON.stringify({
          name: 'dsh-plugin-infinite-reader',
          version: '0.5.9',
          url: `${DEFAULT_BASE_URL}/downloads/dsh-plugin-infinite-reader-0.5.9.tgz`,
          latestUrl: `${DEFAULT_BASE_URL}/downloads/dsh-plugin-infinite-reader.tgz`,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )) as typeof fetch,
  })

  registerWebProxy(ctx, client, globalThis.fetch, undefined, undefined, undefined, checker)
  const res = makeFakeRes()
  await handler(makeFakeReq('GET', '/api/infinite-reader/_update?force=1'), res)
  assert.equal(res.statusCode, 200)
  const body = JSON.parse(Buffer.concat(res.chunks).toString('utf8')) as {
    currentVersion: string
    latestVersion: string
    updateAvailable: boolean
    downloadUrl: string
  }
  assert.equal(body.currentVersion, '0.5.8')
  assert.equal(body.latestVersion, '0.5.9')
  assert.equal(body.updateAvailable, true)
  assert.equal(body.downloadUrl, `${DEFAULT_BASE_URL}/downloads/dsh-plugin-infinite-reader-0.5.9.tgz`)
})
