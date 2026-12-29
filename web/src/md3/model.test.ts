import test from 'node:test'
import assert from 'node:assert/strict'
import { fromWebDAV, toWebDAV } from './localProgress.ts'
import {
  bodyOffset, catalog, chapterText, decision, desktopOffset, isTxt, parseNovel, phonePoint, position,
  remember, sameEntry, validatePoint, type Novel, type PhoneBook, type RecordState,
} from './model.ts'

const book = { name: '示例书甲', author: '测试作者' }
const chapterIndex = 420
const parts = Array.from({ length: 1000 }, (_, index) => ({
  index, isVolume: false, title: index === chapterIndex ? '第四百二十一章' : '第' + index + '章',
  body: '　　甲乙🌙\n　　' + '一二三四五六'.repeat(1000),
}))
const ch = parts[chapterIndex]
const point = position(book, ch, 4096, Date.UTC(2024, 0, 1))
const novel: Novel = { ...book, version: 1, bookUrl: 'content://file/1', initial: point, parts }

test('local TXT keeps its own identity, offsets and whitespace while syncing Legado coordinates', () => {
  const part = { index: 0, title: '第一章', isVolume: false, body: '  甲乙🌙  \n \n\n　丙丁\n末段' }
  const local = { ...novel, name: '电脑文件', author: '', bookUrl: undefined, parts: [part] }
  for (const titleMode of ['visible', 'hidden'] as const) {
    for (const indent of [0, 1, 2, 4]) {
      const link = { ...book, indent, titleMode }
      const prefix = titleMode === 'visible' ? 4 : 0
      const cloud = ['甲乙🌙', '丙丁', '末段'].map(x => '　'.repeat(indent) + x).join('\n')
      for (const char of ['乙', '🌙', '丁', '段']) {
        const start = 4 + part.body.indexOf(char)
        const localPoint = phonePoint(local, 0, start, 'visible')
        const value = toWebDAV(local, link, localPoint)
        assert.equal(value.durChapterPos, prefix + cloud.indexOf(char))
        assert.equal(value.name, book.name)
        assert.equal(value.author, book.author)
        assert.deepEqual(fromWebDAV(local, link, { version: 'v', value }).value, localPoint)
      }
    }
  }
})

test('a local TXT must match a real remote chapter, identity, and valid UTF-16 offset', () => {
  const local = { ...novel, bookUrl: undefined }
  const link = { ...book, indent: 2, titleMode: 'visible' as const }
  const read = (value: typeof point | null) => fromWebDAV(local, link, { version: 'v', value })
  assert.throws(() => read(null), /未找到/)
  assert.throws(() => read({ ...point, author: '同名书作者' }), /作者/)
  assert.throws(() => read({ ...point, durChapterIndex: 0 }), /章节/)
  assert.throws(() => read({ ...point, durChapterTitle: null }), /章节/)
  assert.throws(() => read({ ...point, durChapterPos: 13 }), /位置/)
  assert.throws(() => read({ ...point, durChapterPos: 99999 }), /超出/)
  assert.equal(read(point).value?.durChapterPos, point.durChapterPos)
})

test('MD3 3.26.15 title prefix, indents, UTF-16 and round trips', () => {
  assert.equal(bodyOffset(ch, point, 'visible'), 4088)
  assert.equal(bodyOffset(ch, point, 'hidden'), 4096)
  assert.equal(bodyOffset({ ...ch, isVolume: true }, point, 'hidden'), 4088)
  for (const mode of ['visible', 'hidden'] as const) {
    assert.equal(phonePoint(novel, chapterIndex, desktopOffset(ch, point, mode), mode).durChapterPos, 4096)
    assert.equal(phonePoint(novel, chapterIndex, 0, mode).durChapterPos, 0)
  }
  assert.throws(() => validatePoint(novel, position(book, ch, 13), 'visible'))
  validatePoint(novel, position(book, ch, 14), 'visible')
  assert.throws(() => validatePoint(novel, { ...point, durChapterTitle: '其他' }, 'hidden'))
  assert.throws(() => validatePoint(novel, { ...point, durChapterPos: 999999 }, 'visible'))
  assert.throws(() => validatePoint(novel, { ...point, durChapterIndex: -1 }, 'visible'))
})

test('Max retained blank lines have height but no phone offsets, including across surrogate pairs', () => {
  const part = { index: 0, title: '序章', isVolume: false, body: '　甲🌙\n\n　乙\n\n\n　丙' }
  const local = { ...novel, parts: [part] }
  const text = part.body.replace(/\n+/g, '\n')
  for (const mode of ['visible', 'hidden'] as const) {
    const prefix = mode === 'visible' ? 3 : 0
    for (let i = 0; i <= text.length; i++) {
      const p = position(book, part, prefix + i)
      const offset = bodyOffset(part, p, mode)
      assert.equal(part.body.slice(offset).replace(/\n+/g, '\n'), text.slice(i))
      assert.equal(phonePoint(local, 0, desktopOffset(part, p, mode), mode).durChapterPos, prefix + i)
    }
    assert.throws(() => validatePoint(local, position(book, part, prefix + text.length + 1), mode))
    validatePoint(local, position(book, part, prefix + text.length), mode)
    assert.equal(phonePoint(local, 0, 3 + part.body.indexOf('丙'), mode).durChapterPos, prefix + text.indexOf('丙'))
  }
  assert.equal(parseNovel(local, 0).chapters[0].blocks.at(-1)?.start, 3 + part.body.lastIndexOf('　'))
})

test('six million characters keep global indexes but only lay out one batch', () => {
  const parsed = parseNovel(novel, chapterIndex)
  assert.equal(parsed.toc.length, 1000)
  assert.equal(parsed.chapters[chapterIndex].blocks[1].text, '　　甲乙🌙')
  assert.equal(parsed.chapters[chapterIndex].blocks[2].start, 15)
  assert.ok(parsed.chapters.filter(c => c.blocks.length).length <= 18)
  const next = parseNovel(novel, parsed.md3!.last)
  assert.equal(next.md3!.first, parsed.md3!.last - 1)
  assert.ok(next.chapters[next.md3!.first].blocks.length)
  assert.ok(next.chapters[parsed.md3!.last + 1].blocks.length)
  assert.equal(next.chapters[next.md3!.first - 1].blocks.length, 0)
  assert.equal(parseNovel(novel, 999).md3!.last, 999)
})

test('local TXT filter and source consistency checks', () => {
  const b = { ...point, bookUrl: novel.bookUrl, originName: 'file.TXT', type: 264 } as PhoneBook
  assert.ok(isTxt(b))
  assert.ok(isTxt({ ...b, type: 0, origin: 'loc_book' }))
  assert.ok(isTxt({ ...b, type: 0, origin: 'webDav::https://example.com/dav/' }))
  assert.ok(isTxt({ ...b, type: 256 }))
  assert.ok(!isTxt({ ...b, type: 0, origin: 'https://example.com' }))
  assert.ok(!isTxt({ ...b, type: 8, origin: 'loc_book' }))
  assert.ok(!isTxt({ ...b, type: 8 }))
  assert.ok(!isTxt({ ...b, originName: 'file.epub' }))
  assert.throws(() => catalog([ch]))
  assert.throws(() => catalog([{ ...parts[0], bookUrl: 'other' }], 'expected'), /其他书籍/)
  assert.throws(() => chapterText({ content: 'unexpected' }), /纯文本/)
  assert.equal(catalog(parts).length, 1000)
  assert.ok(!sameEntry(ch, { ...ch, end: 30 }))
  assert.throws(() => chapterText('　　获取本地书籍内容失败\nError'))
  assert.equal(chapterText(''), '')
  assert.equal(chapterText(ch.body), ch.body)
})

test('never overwrite a competing position or use timestamps as position', () => {
  const original = { value: point, version: 'one' }
  const ahead = position(book, parts[chapterIndex + 1], 0, 1)
  const behind = position(book, ch, 12, Date.now())
  const record: RecordState = { mode: 'visible', point, base: original, history: [] }
  const empty = { value: null, version: 'missing' }
  assert.equal(decision(record, original), 'same')
  assert.equal(decision(record, { value: ahead, version: 'two' }), 'download')
  assert.equal(decision(record, { value: behind, version: 'two' }), 'conflict')
  assert.equal(decision(record, empty), 'conflict')
  assert.equal(decision({ ...record, dirty: true, point: ahead }, original), 'upload')
  assert.equal(decision({ ...record, dirty: true, point: ahead }, { version: 'new-time', value: { ...point, durChapterTime: 99 } }), 'upload')
  assert.equal(decision({ ...record, dirty: true, point: behind }, original), 'backward')
  assert.equal(decision({ ...record, dirty: true, point: ahead }, { value: behind, version: 'two' }), 'conflict')
  assert.equal(decision({ ...record, dirty: true, base: empty }, empty), 'upload')
  assert.equal(decision({ ...record, base: empty }, empty), 'empty')
  assert.deepEqual(remember({ ...record, history: [point, ahead] }, point), [point, ahead])
})
