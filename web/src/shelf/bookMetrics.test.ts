import assert from 'node:assert/strict'
import test from 'node:test'
import {
  bookThicknessFromPages,
  computeBookDimensions,
  estimateBookPages,
  isCjkBook,
  packBooksIntoShelves,
  desktopPageHeight,
  estimateTxtPages,
  novelThickness,
  sizePatch,
} from './bookMetrics.ts'

test('isCjkBook detects language tags and CJK titles', () => {
  assert.equal(isCjkBook({ language: 'zh-CN', title: 'Sample' }), true)
  assert.equal(isCjkBook({ language: 'ja', title: 'Kokoro' }), true)
  assert.equal(isCjkBook({ language: '', title: '红楼梦' }), true)
  assert.equal(isCjkBook({ language: 'en', title: "Alice's Adventures in Wonderland" }), false)
})

test('estimateBookPages prefers exact measured pageCount over chunk and size estimates', () => {
  const exact = estimateBookPages({
    id: 'b1',
    title: '短篇集',
    language: 'zh-CN',
    pageCount: 142,
    chunkCount: 800,
    size: 20_000_000,
  })
  assert.deepEqual(exact, { pages: 142, exact: true })

  const fromChunksZh = estimateBookPages({
    id: 'b2',
    title: '长篇小说',
    language: 'zh-CN',
    chunkCount: 300,
    chapterCount: 20,
    size: 500_000,
  })
  const fromChunksEn = estimateBookPages({
    id: 'b3',
    title: 'Long English Novel',
    language: 'en',
    chunkCount: 300,
    chapterCount: 20,
    size: 500_000,
  })
  assert.equal(fromChunksZh.exact, false)
  assert.equal(fromChunksEn.exact, false)
  assert.ok(fromChunksZh.pages > fromChunksEn.pages, 'same char chunks produce more CJK pages than Latin pages')
  assert.ok(fromChunksZh.pages > 400 && fromChunksZh.pages < 520)
  assert.ok(fromChunksEn.pages > 160 && fromChunksEn.pages < 240)
})

test('TXT never derives the book length from a window-relative leaf', () => {
  const book = { id: 'test', title: '山间行记', language: 'zh', format: 'txt' as const, chapterCount: 200, size: 600000 }
  const baseline = estimateBookPages(book)
  assert.deepEqual(estimateBookPages({ ...book, lastLeaf: 3, lastPercent: 93 }), baseline)
  assert.deepEqual(estimateBookPages({ ...book, lastLeaf: 45, lastPercent: 8 }), baseline)
  const estimatedPages = estimateTxtPages([{ title: '一', body: '文'.repeat(920) }, { title: '二', body: '' }])
  assert.equal(estimatedPages, 6)
  assert.deepEqual(estimateBookPages({ ...book, estimatedPages }), { pages: 6, exact: false })
  const measured = computeBookDimensions({ ...book, estimatedPages, pageCount: 2000 })
  assert.ok(measured.exactPages && measured.width === novelThickness(2000))
  assert.ok(novelThickness(1500) < measured.width && measured.width < novelThickness(11000))
  assert.ok(novelThickness(1000000) <= .96)
})

test('size overrides are independent, bounded, and clearing them restores automatic sizing', () => {
  const book = { id: 'book', title: 'Test', language: 'en', pageCount: 160 }
  const auto = computeBookDimensions(book)
  const custom = computeBookDimensions({ ...book, bookSize: { thickness: 4.2 } })
  assert.ok(Math.abs(custom.width - .42) < 1e-8)
  assert.deepEqual({ ...custom, width: auto.width }, auto)
  assert.equal(computeBookDimensions({ ...book, bookSize: { height: 26 } }).height, 2.6)
  assert.equal(computeBookDimensions({ ...book, bookSize: { thickness: -1 } }).width, .12)
  assert.deepEqual(computeBookDimensions({ ...book, bookSize: {} }), auto)
  assert.equal(desktopPageHeight(920, { height: NaN }), 920)
  assert.equal(desktopPageHeight(920, { height: 26 }), 1087)
  const meta = { ...book, author: '', addedAt: 0 }
  const taller = { ...meta, ...sizePatch(meta, { height: 25 }), pageCount: 130 }
  const again = { ...taller, ...sizePatch(taller, { height: 24 }), pageCount: 145 }
  assert.deepEqual(computeBookDimensions({ ...again, ...sizePatch(again, {}) }), auto)
})

test('resetting a TXT first paginated at custom height restores its original estimate', () => {
  const book = { id: 'legacy', title: '旧书', language: 'zh', author: '', addedAt: 0, format: 'txt' as const, size: 800000, chapterCount: 56 }
  const custom = { ...book, ...sizePatch(book, { height: 17 }), pageCount: 1234 }
  const reset = JSON.parse(JSON.stringify(sizePatch(custom, {})))
  assert.deepEqual(computeBookDimensions({ ...custom, ...reset }), computeBookDimensions(book))
})

test('bookThicknessFromPages scales monotonically with strong visual contrast', () => {
  const thin = bookThicknessFromPages(50)
  const medium = bookThicknessFromPages(280)
  const thick = bookThicknessFromPages(900)
  const huge = bookThicknessFromPages(1500)
  assert.ok(thin < medium && medium < thick && thick < huge)
  assert.ok(thick / thin >= 2.8, `expected dramatic thin-vs-thick contrast, got ${(thick / thin).toFixed(2)}x`)
  assert.ok(huge / thin >= 3.8, `expected huge-vs-thin contrast, got ${(huge / thin).toFixed(2)}x`)
})

test('packBooksIntoShelves packs variable-thickness books without overlap across rows', () => {
  const books = [
    { id: '1', title: '薄书一', language: 'zh-CN', pageCount: 60 },
    { id: '2', title: '巨著二', language: 'zh-CN', pageCount: 1200 },
    { id: '3', title: '中篇三', language: 'zh-CN', pageCount: 320 },
    { id: '4', title: '巨著四', language: 'en', pageCount: 1100 },
    { id: '5', title: '诗集五', language: 'zh-CN', pageCount: 48 },
    { id: '6', title: '史书六', language: 'zh-CN', pageCount: 820 },
  ]
  const layout = packBooksIntoShelves(books, 4.2, { minRows: 2 })
  assert.equal(layout.books.length, books.length)
  assert.ok(layout.rows.length >= 2)
  for (const row of layout.rows) {
    for (let i = 1; i < row.books.length; i++) {
      const prev = row.books[i - 1]
      const cur = row.books[i]
      const prevRight = prev.x + prev.dims.width / 2
      const curLeft = cur.x - cur.dims.width / 2
      assert.ok(curLeft > prevRight, `books must not overlap: ${prevRight} >= ${curLeft}`)
    }
  }
  const slimDims = computeBookDimensions(books[0])
  const thickDims = computeBookDimensions(books[1])
  assert.ok(thickDims.width > slimDims.width * 3, '1200p book must be visibly much thicker than 60p book')
})
