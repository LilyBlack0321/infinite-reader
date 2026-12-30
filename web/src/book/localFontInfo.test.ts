import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isLocalFont, localFamily, readerFontIdOf, selectFontAssets } from './fontCatalog.ts'
import { fontFormat, fontLabel, groupFaces } from './localFontInfo.ts'

test('only content IDs can become local families, not filenames or CSS', () => {
  const id = 'local:' + '8a'.repeat(32)
  assert.ok(isLocalFont(id))
  assert.equal(readerFontIdOf(id), id)
  assert.equal(localFamily(id), 'IR-' + id.slice(6))
  for (const value of ['local:', id + '"', 'local:font.woff', 'https://example.org/font', 'session', null]) {
    assert.equal(readerFontIdOf(value), 'wenkai')
  }
  const asset = { url: id, family: localFamily(id), style: 'normal' as const, range: 'U+0-10FFFF', blob: new Blob() }
  assert.deepEqual(selectFontAssets([asset], new Set([0x4e00, 0x20000])), [asset])
})

test('recognize individual font containers from bytes, reject collections and truncation', () => {
  const data = new ArrayBuffer(12)
  const view = new DataView(data)
  for (const [signature, type] of [[0x10000, 'TTF'], [0x4f54544f, 'OTF'], [0x774f4646, 'WOFF'],
    [0x774f4632, 'WOFF2'], [0x74746366, undefined], [0, undefined]] as const) {
    view.setUint32(0, signature)
    assert.equal(fontFormat(data), type)
    assert.equal(fontLabel(data, 'sample'), 'sample')
  }
  assert.equal(fontFormat(data.slice(0, 4)), undefined)
})

test('extract a bounded UTF-16 full name with a safe fallback for broken tables', () => {
  const bytes = new ArrayBuffer(50), v = new DataView(bytes)
  v.setUint32(0, 0x10000)
  v.setUint16(4, 1)
  v.setUint32(12, 0x6e616d65)
  v.setUint32(20, 28)
  v.setUint32(24, 22)
  v.setUint16(30, 1)
  v.setUint16(32, 18)
  v.setUint16(34, 3)
  v.setUint16(40, 4)
  v.setUint16(42, 4)
  v.setUint16(46, 0x4e2d)
  v.setUint16(48, 0x6587)
  assert.equal(fontLabel(bytes, 'file'), '中文')
  for (let length = 0; length < 50; length++) assert.equal(fontLabel(bytes.slice(0, length), 'file'), 'file')
  v.setUint16(44, 65535)
  assert.equal(fontLabel(bytes, 'file'), 'file')
})

test('group installed styles and search metadata without reading system font files', () => {
  const fonts = ['Regular', 'Bold'].map(style => ({
    family: 'Book', fullName: 'Book ' + style, style, postscriptName: 'Book-' + style,
    blob: () => { throw Error('must not read font bytes') },
  }))
  assert.deepEqual(groupFaces(fonts, ''), [['Book', fonts]])
  assert.deepEqual(groupFaces(fonts, '  book-BOLD '), [['Book', [fonts[1]]]])
  assert.deepEqual(groupFaces(fonts, 'missing'), [])
})
