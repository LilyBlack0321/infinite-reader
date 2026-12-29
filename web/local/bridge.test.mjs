import test from 'node:test'
import assert from 'node:assert/strict'
import { createBridge, matchingAuthors, phoneAddress, progressFile } from './bridge.mjs'
import { listen, mockServices } from './mock.mjs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLibrary } from './library.mjs'

test('phone target is limited to private IPv4 and WebDAV names are encoded exactly once', () => {
  assert.equal(phoneAddress('192.168.8.1:1122').port, '1122')
  for (const bad of ['8.8.8.8', '169.254.169.254', '127.0.0.1/foo', 'https://example.org', 'user@192.168.0.1'])
    assert.throws(() => phoneAddress(bad))
  assert.equal(decodeURIComponent(progressFile({ name: '书?#% +/', author: '作者' })), '书_#% +__作者.json')
})

async function fixture(t, options) {
  const mock = await mockServices()
  const bridge = createBridge(options)
  const server = await listen((req, res) => bridge(req, res, () => res.writeHead(404).end()))
  t.after(() => { mock.close(); server.close(); bridge.close() })
  const call = async (op, data = {}, origin = server.url) => {
    const res = await fetch(server.url + '/__md3/' + op, {
      method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(data),
    })
    const { result, error } = await res.json()
    if (!res.ok) throw Error(error ?? res.status)
    return result
  }
  return { mock, call, server }
}

test('LAN verifies the phone document, rejects racing updates and falls back only before sending', async t => {
  const { mock, call } = await fixture(t)
  const info = await call('connect', { url: mock.url + '/dav', folder: 'legado', account: 'demo', password: 'test' })
  mock.auth = 'legado'
  const { name, author, bookUrl } = mock.book
  const args = { phone: { address: mock.url, auth: mock.auth, token: mock.token }, book: { name, author },
    bookUrl, id: info.id, fallback: true }
  const point = await call('lanRead', args)
  assert.equal(point.transport, 'lan')
  await assert.rejects(call('lanRead', { ...args, bookUrl: 'other' }), /地址已改变/)
  const update = { ...args, version: point.version, value: { ...point.value, durChapterPos: 4500 } }
  const saved = await call('lanWrite', update)
  assert.equal(saved.value.durChapterPos, 4500)
  await assert.rejects(call('lanWrite', update), /进度刚刚发生变化/)
  mock.failAfterPhoneWrite = true
  await assert.rejects(call('lanWrite', { ...update, version: saved.version, value: { ...saved.value, durChapterPos: 4800 } }), /连接失败/)
  assert.equal(mock.phoneWrites, 2)
  assert.equal(mock.reads + mock.writes, 0)
  mock.phoneOff = true
  await assert.rejects(call('lanRead', { ...args, fallback: false }), /手机未连接/)
  assert.equal((await call('lanWrite', update)).transport, 'dav')
  assert.equal(mock.writes, 1)
})

test('remembered Windows profile resumes without returning credentials, disconnect forgets it',
  { skip: process.platform !== 'win32' }, async t => {
    const profile = await mkdtemp(join(tmpdir(), 'ir-profile-'))
    try {
      const { mock, call } = await fixture(t, { profile })
      const cfg = { url: mock.url + '/dav', folder: 'legado', account: 'demo', password: 'test', remember: 'on' }
      const account = await call('connect', cfg)
      assert.equal(account.remembered, true)
      assert.equal(account.password, undefined)
      const file = await readFile(join(profile, 'webdav.dpapi'), 'utf8')
      assert.ok(!Buffer.from(file, 'base64').includes(mock.url))
      const second = await fixture(t, { profile })
      assert.deepEqual(await second.call('status'), account)
      assert.equal((await second.call('read', { id: account.id, book: mock.book })).value.name, mock.book.name)
      await second.call('disconnect')
      assert.equal(await (await fixture(t, { profile })).call('status'), null)
    } finally { await rm(profile, { recursive: true, force: true }) }
  })

test('data folder is persistent, avoids migration overwrite and rejects stale progress or libraries', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'ir-library-'))
  let lib = createLibrary(profile, async () => profile)
  try {
    const picked = await lib.run('pick', { library: null })
    const meta = { id: 'bk_txt_example', title: '测试书', addedAt: 1 }
    const note = { id: 'n', bookId: meta.id, quote: '样例' }
    const copy = { library: null, target: picked.id, meta, mime: 'text/plain', state: { bookmark: 1 }, annotations: [note] }
    assert.equal(await lib.run('copy', copy, Buffer.from('abc')), true)
    assert.equal(await lib.run('copy', copy, Buffer.from('xyz')), false)
    await lib.run('activate', copy)
    const ref = { library: picked.id, id: meta.id }
    await lib.run('patch', { ...ref, revision: 0, patch: { md3: { pos: 17 } } })
    await assert.rejects(lib.run('patch', { ...ref, revision: 0, patch: { md3: { pos: 3 } } }), /另一浏览器/)
    lib.close()
    lib = createLibrary(profile)
    assert.deepEqual(await lib.run('list', ref), [meta])
    assert.equal(Buffer.from((await lib.run('file', ref)).bytes).toString(), 'abc')
    assert.deepEqual((await lib.run('state', ref)).state, { bookmark: 1, md3: { pos: 17 } })
    assert.deepEqual(await lib.run('notes', ref), [note])
    await lib.run('removeNote', { ...ref, noteId: 'n' })
    assert.deepEqual(await lib.run('notes', ref), [])
    await lib.run('delete', ref)
    assert.equal(await lib.run('file', ref), null)
    await lib.run('browser', ref)
    await assert.rejects(lib.run('list', ref), /书架已切换/)
  } finally {
    lib.close()
    await rm(profile, { recursive: true, force: true })
  }
})

test('title lookup is restricted to the configured folder and preserves encoded names', async t => {
  const folder = '/dav/%E6%B5%8B%E8%AF%95/bookProgress/'
  const root = 'https://example.org' + folder
  const prefix = encodeURIComponent('书_甲+%_')
  const xml = [
    folder + prefix + '甲_乙.json', root + prefix + 'A&amp;B.json', prefix + '.json',
    'https://other.example' + folder + prefix + '丙.json', folder + prefix + '目%2F录.json',
    folder + prefix + '甲_乙.json', folder + prefix + '坏%zz.json', folder + '书_甲乙.json',
    '/dav/else/' + prefix + '其他.json', folder + prefix + '无关.txt',
  ].map(href => '<D:response><D:href>' + href + '</D:href></D:response>').join('')
  assert.deepEqual(matchingAuthors(root, '书_甲+%', xml), ['', 'A&B', '甲_乙'])
  const { mock, call } = await fixture(t)
  const info = await call('connect', { url: mock.url + '/dav', folder: 'legado', account: 'demo', password: 'test' })
  mock.authors.push('另一位')
  await assert.rejects(call('authors', { id: 'other', name: mock.book.name }), /重新连接/)
  assert.deepEqual(await call('authors', { id: info.id, name: mock.book.name }), mock.authors.slice().sort())
  assert.deepEqual(await call('authors', { id: info.id, name: '无匹配' }), [])
  assert.equal(mock.searches, 2)
  assert.equal(mock.reads + mock.writes, 0)
})

for (const auth of ['legado', 'bearer']) {
  test('phone-only token challenge, catalog and chapters: ' + auth, async t => {
    const { mock, call, server } = await fixture(t)
    mock.auth = auth
    const req = { address: mock.url, bookUrl: mock.book.bookUrl }
    const res = await fetch(server.url + '/__md3/shelf', {
      method: 'POST', headers: { origin: server.url, 'content-type': 'application/json' }, body: JSON.stringify(req),
    })
    assert.equal((await res.json()).phoneAuth, auth)
    await assert.rejects(call('shelf', { ...req, auth, token: 'wrong' }), /验证失败/)
    await assert.rejects(call('shelf', { ...req, auth, token: 'wrong\r\nHeader: injected' }), /检查手机/)
    const phone = { ...req, auth, token: mock.token }
    assert.equal((await call('shelf', phone))[0].bookUrl, req.bookUrl)
    assert.equal((await call('toc', phone)).length, 1000)
    assert.match(await call('cover', phone), /^data:image\/png;base64,/)
    assert.equal(await call('cover', { ...phone, bookUrl: 'not-on-shelf', path: 'other' }), null)
    assert.equal(mock.covers, 1)
    assert.ok((await call('chapter', { ...phone, index: 0 })).startsWith('　　0'))
    await assert.rejects(call('chapter', { ...req, index: 1 }), /手机 Web 服务需要访问令牌/)
    assert.equal(await call('status'), null)
    const info = await call('connect', { url: mock.url + '/dav', folder: 'legado', account: 'demo', password: 'test' })
    assert.ok(!JSON.stringify(info).includes(mock.token))
    assert.equal((await call('read', { id: info.id, book: mock.book })).value.durChapterPos, mock.book.durChapterPos)
    assert.equal((await call('toc', phone)).length, 1000)
  })
}

test('same-origin bridge, actual phone contract, conditional WebDAV and failure handling', async t => {
  const { mock, call } = await fixture(t)
  await assert.rejects(call('status', {}, 'http://example.org'), /403/)
  const phone = { address: mock.url, bookUrl: mock.book.bookUrl }
  assert.equal((await call('shelf', phone))[0].name, mock.book.name)
  assert.equal((await call('toc', phone)).length, 1000)
  const index = mock.book.durChapterIndex
  assert.ok((await call('chapter', { ...phone, index })).startsWith('　　' + index))
  const cfg = { url: mock.url + '/dav', folder: 'legado', account: 'demo', password: 'test' }
  await assert.rejects(call('connect', { ...cfg, password: 'wrong' }), /401/)
  const info = await call('connect', cfg)
  assert.equal(info.password, undefined)
  assert.equal(info.path, '/dav/legado/bookProgress/')
  const args = { id: info.id, book: mock.book }
  const before = await call('read', args)
  const original = mock.file
  mock.file = { ...before.value }
  delete mock.file.durChapterTime
  delete mock.file.durChapterTitle
  const legacy = await call('read', args)
  assert.equal(legacy.value.durChapterTime, 0)
  assert.equal(legacy.value.durChapterTitle, null)
  await assert.rejects(call('write', { ...args, value: mock.file, version: legacy.version }), /异常/)
  for (const invalid of [{ durChapterTime: null }, { durChapterPos: 2147483647 }, { durChapterIndex: '0' }]) {
    mock.file = { ...before.value, ...invalid }
    await assert.rejects(call('read', args), /异常/)
  }
  mock.file = original
  assert.equal(mock.writes, 0)
  const next = { ...before.value, durChapterPos: 5500 }
  await call('write', { ...args, value: next, version: before.version })
  assert.equal(mock.lastHeaders['if-match'], '"1"')
  assert.equal(mock.file.durChapterPos, 5500)
  assert.equal(Object.keys(mock.file).length, 6)
  await assert.rejects(call('write', { ...args, value: next, version: before.version }), /变化/)
  mock.file = { ...next, author: '其他' }
  await assert.rejects(call('read', args), /不符/)
  mock.file = { ...next, durChapterPos: -1 }
  await assert.rejects(call('read', args), /异常/)
  mock.file = null
  mock.blocked = 429
  await assert.rejects(call('write', { ...args, value: next, version: 'missing' }), /429/)
  assert.equal(mock.writes, 1)
  mock.blocked = 0
  await call('write', { ...args, value: next, version: 'missing' })
  assert.equal(mock.lastHeaders['if-none-match'], '*')
  await call('disconnect')
  await assert.rejects(call('read', args), /重新连接/)
})
