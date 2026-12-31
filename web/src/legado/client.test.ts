import assert from 'node:assert/strict'
import test from 'node:test'
import { supported, validStatus } from './client.ts'

test('external messaging is limited to local shelf and TXT routes', () => {
  for (const host of ['127.0.0.1', 'localhost']) {
    for (const path of ['/shelf', '/shelf/?lang=en', '/book/bk_txt_abc-123']) {
      assert.ok(supported(new URL('http://' + host + ':5173' + path)))
    }
  }
  for (const url of ['https://localhost:5173/shelf', 'http://localhost:5174/shelf', 'http://localhost:5173/',
    'http://localhost:5173/book/bk_epub_a', 'http://127.0.0.1:5173/share', 'http://example.org:5173/shelf']) {
    assert.equal(supported(new URL(url)), false)
  }
})
test('pair by protocol and capabilities, not a release number', () => {
  const status = { version: 1, phone: true, dav: false, writable: false }
  assert.ok(validStatus(status))
  assert.ok(validStatus({ ...status, phone: false, dav: true, extensionVersion: '10.0.1' }))
  for (const value of [null, undefined, {}, { ...status, version: 2 }, { ...status, writable: 1 },
    { ...status, phone: false }, { ...status, extensionVersion: 'unknown' }, { ...status, dav: null }]) {
    assert.equal(validStatus(value), false)
  }
})
