import test from 'node:test'
import assert from 'node:assert/strict'
import { decide, encode, equal, locate, type Link, type Point, type Source } from './position.ts'
import type { Novel } from '../book/novel.ts'

const body = '　　月亮🌙\n\n　　第二段\n\n\n　　第三段'
const book = { name: '夜航', author: '示例' }
const novel: Novel = { ...book, version: 1, parts: [{ index: 0, title: '开篇', body }] }
const p = { ...book, durChapterIndex: 0, durChapterTitle: '开篇', durChapterPos: 4, durChapterTime: 100 }
const link: Link = { book, auto: false, hidden: false, raw: true, base: p, seen: { phone: p } }
const next = { ...p, durChapterPos: 10, durChapterTime: 102 }
const remote = (value: Point | null, source: Source = 'phone') => ({ source, value })

test('different clocks cannot overwrite concurrent changes, rewinds or new endpoints', () => {
  assert.equal(decide(link, p, remote(p)), 'same')
  assert.equal(decide(link, p, remote(next)), 'pull')
  assert.equal(decide(link, next, remote(p)), 'push')
  assert.equal(decide(link, next, remote({ ...p, durChapterTime: 2000 })), 'conflict')
  assert.equal(decide(link, next, remote({ ...p, durChapterPos: 7 })), 'conflict')
  assert.equal(decide(link, next, remote(p, 'dav')), 'conflict')
  assert.equal(decide(link, next, remote(null)), 'conflict')
  assert.equal(decide(link, { ...p, durChapterPos: 2 }, remote(p)), 'conflict')
  assert.equal(decide(link, p, remote({ ...p, durChapterPos: 2 })), 'conflict')
})
test('WebDAV ignores timestamp-only changes but checks the actual position', () => {
  const dav = { ...link, seen: { dav: p } }
  const touched = { ...p, durChapterTime: 999 }
  assert.equal(equal(p, touched, 'dav'), true)
  assert.equal(equal(p, touched, 'phone'), false)
  assert.equal(equal(p, { ...touched, author: 'Other' }, 'dav'), false)
  assert.equal(decide(dav, next, remote(touched, 'dav')), 'push')
  assert.equal(decide(dav, next, remote({ ...touched, durChapterPos: 8 }, 'dav')), 'conflict')
})
test('raw MD3 headings, repeated blank lines and surrogate pairs', () => {
  for (const hidden of [true, false]) {
    const flat = (hidden ? '' : '开篇\n') + body.replace(/\n+/g, '\n')
    for (let i = 0; i < flat.length; i++) {
      const current = { ...p, durChapterPos: i }
      if (/[\udc00-\udfff]/.test(flat[i])) {
        assert.throws(() => locate(novel, { ...link, hidden }, current))
        continue
      }
      const at = locate(novel, { ...link, hidden }, current)
      assert.equal(encode(novel, { ...link, hidden }, at).durChapterPos, i)
    }
  }
})
test('manual TXT paragraph indentation, identity and chapter checks', () => {
  const local = { ...link, raw: false }
  const input = { ...novel, parts: [{ index: 0, title: '开篇', body: '一二三\n\n  四五六' }] }
  assert.deepEqual(locate(input, local, { ...p, durChapterPos: 11 }), { chapter: 0, start: 10 })
  assert.equal(encode(input, local, { chapter: 0, start: 10 }).durChapterPos, 11)
  for (const change of [{ name: 'other' }, { author: 'other' }, { durChapterIndex: 768 },
    { durChapterTitle: '番外' }, { durChapterPos: 500 }]) {
    assert.throws(() => locate(input, local, { ...p, ...change }))
  }
})
test('10,000 reversible source offsets including emoji, repeated blank lines and hidden titles', () => {
  const part = { index: 0, title: '开篇', body: ('　　甲🌙乙\n\n\n　　正文\n\n').repeat(45) }
  const input = { ...novel, parts: [part] }
  for (const hidden of [true, false]) {
    const config = { ...link, hidden }
    const prefix = hidden ? '' : part.title + '\n'
    const flat = prefix + part.body.replace(/\n+/g, '\n')
    for (let i = 0; i < 5000; i++) {
      const n = (i * 311 + Math.floor(i / flat.length)) % (flat.length + 1)
      const pos = /[\udc00-\udfff]/.test(flat[n] || '') ? n + 1 : n
      const at = locate(input, config, { ...p, durChapterPos: pos })
      if (pos >= prefix.length && pos > 0) {
        assert.equal(part.body.slice(at.start - part.title.length - 1).replace(/\n+/g, '\n'), flat.slice(pos))
      }
      assert.equal(encode(input, config, at).durChapterPos, pos)
    }
  }
})
