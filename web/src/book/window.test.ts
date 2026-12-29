import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_LAYOUT, paginate } from '../book/layout.ts'
import type { Annotation } from '../book/annotations.ts'
import { identifyNovel, novelIndex } from '../book/novelIndex.ts'
import { blocksFor, novelEdgeTarget, NOVEL_EDGE_FAN, parseNovel, visiblePosition, windowTurn, type Novel, type WindowJoin } from './novel.ts'
import { extendNovel, planReadAhead } from './readAhead.ts'

class MeasuringCanvas {
  getContext() { return { font: '', measureText(text: string) { return { width: Array.from(text).length * 20 } } } }
}
Object.defineProperty(globalThis, 'OffscreenCanvas', { value: MeasuringCanvas, configurable: true })

const identity = { name: '测试', author: '' }
const parts = Array.from({ length: 246 }, (_, index) => ({
  index, title: '第' + (index + 1) + '章',
  body: '长短不一的测试正文。'.repeat(index % 17 === 0 ? 105 : 1),
}))
const novel: Novel = { version: 1, ...identity, parts }

test('a TOC position survives reopening on the right, then advances with the next spread', async () => {
  const pag = await paginate(parseNovel(novel, 80), DEFAULT_LAYOUT)
  const right = pag.pages.find(p => p.index >= 2 && p.index % 2 === 0 && !p.special && !pag.pages[p.index - 1].special)!
  const pos = { chapter: right.chapter, start: right.start + 1 }
  assert.deepEqual(visiblePosition(pag, [right.index - 1, right.index], pos), pos)
  const next = pag.pages[right.index + 1]
  assert.deepEqual(visiblePosition(pag, [next.index, next.index + 1], pos), { chapter: next.chapter, start: next.start })
  assert.equal(visiblePosition(pag, [-1, -1], pos), undefined)
})

test('jumping between TXT windows only shares the current edition and leaves old blocks intact', () => {
  const first = parseNovel(novel, 1)
  const nearby = parseNovel(novel, 4, undefined, first)
  const end = parseNovel(novel, 245, undefined, nearby)
  assert.equal(nearby.chapters[4], first.chapters[4])
  assert.equal(end.toc, first.toc)
  assert.equal(end.chapters[73], first.chapters[73])
  assert.equal(end.chapters[4].blocks.length, 0)
  assert.ok(first.chapters[4].blocks.length > 0)
  assert.deepEqual(end.chapters, parseNovel(novel, 245).chapters)
  const revised = { ...novel, parts: parts.map(p => ({ ...p, title: p.title + '修订' })) }
  const other = parseNovel(revised, 245, undefined, end)
  assert.notEqual(other.toc, end.toc)
  assert.equal(other.chapters[245].blocks[0].text, revised.parts[245].title)
})

test('paper-edge turns keep real faces under the fan for tiny chapters, including with a cold index', async () => {
  const book = { ...novel, parts: parts.map(p => ({ ...p, body: '正文' })) }
  const focus = 128
  for (const direction of [1, -1] as const) for (const counts of [undefined, new Uint32Array(parts.length).fill(1)]) {
    const parsed = parseNovel(book, focus, undefined, undefined, { direction, count: NOVEL_EDGE_FAN, counts })
    const pag = await paginate(parsed)
    const target = Math.ceil(pag.pageForOffset(focus, 0) / 2)
    for (let i = 0; i <= NOVEL_EDGE_FAN; i++) {
      const right = 2 * (target - i * direction)
      for (const page of [right - 1, right]) assert.ok(pag.pages[page]?.lines.length)
    }
    assert.ok(parsed.textWindow!.last - parsed.textWindow!.first <= 20)
  }
})

test('jumps reuse measured lines across windows, isolating typography, notes and source books', async () => {
  const copy = { ...novel }
  const layout = (focus: number, config = DEFAULT_LAYOUT, notes: Annotation[] = []) =>
    paginate(parseNovel(copy, focus), config, undefined, notes)
  const original = await layout(83)
  const page = original.pages[original.chapterFirstPage[85]]
  const originalIndex = page.index
  await layout(200)
  const revisited = await layout(85)
  const again = revisited.pages[revisited.chapterFirstPage[85]]
  assert.notEqual(again, page)
  assert.equal(again.lines, page.lines)
  assert.equal(page.index, originalIndex)
  assert.equal(revisited.novelIndex, original.novelIndex)
  for (const change of [{ fontSize: 25 }, { family: 'sans-serif' }, { lineHeight: 2 }]) {
    const changed = await layout(85, { ...DEFAULT_LAYOUT, ...change })
    assert.notEqual(changed.novelIndex, original.novelIndex)
    assert.notEqual(changed.pages[changed.chapterFirstPage[85]].lines, page.lines)
  }
  const note: Annotation = { id: 'a', bookId: 'b', quote: '长短', color: 'yellow', kind: 'highlight',
    locator: { chapter: 85, start: 5, end: 7 }, note: { text: '批注', x: 0, y: 0, rot: 0 }, createdAt: 1, updatedAt: 1 }
  const marked = await layout(85, DEFAULT_LAYOUT, [note])
  assert.notEqual(marked.novelIndex?.key, original.novelIndex?.key)
  assert.notEqual(marked.pages[marked.chapterFirstPage[85]].lines, page.lines)
  const sibling = (await paginate(parseNovel({ ...copy }, 85)))
  assert.notEqual(sibling.pages[sibling.chapterFirstPage[85]].lines, page.lines)
})

test('only matching page starts can restore a novel index, and edges select exact hidden pages', async () => {
  const copy = { ...novel, parts: parts.slice(0, 3) }
  const other = { ...copy, parts: copy.parts.map(p => ({ ...p, body: '修订' + p.body })) }
  for (const book of [copy, other]) identifyNovel(book, new TextEncoder().encode(JSON.stringify(book)).buffer)
  const index = novelIndex(copy, 'layout', new Map())
  assert.notEqual(await index.source, await novelIndex(other, 'layout', new Map()).source)
  const row = (...starts: number[]) => Uint32Array.from(starts)
  index.record(1, row(0, 2))
  assert.equal(index.bodyPages, undefined)
  assert.equal(index.target(1, 0, 1, 0), undefined)
  for (const bad of [row(), row(1), row(0, 8, 2), row(0, 99999)]) {
    assert.equal(index.restore([row(0), row(0, 2), bad]), false)
  }
  assert.equal(index.restore([row(0), row(0, 3), row(0)]), false)
  assert.equal(index.rows[0], undefined)
  const prefixReady = index.waitForPrefix(2, new Promise(() => {}))
  index.record(0, row(0, 30, 55))
  await prefixReady
  assert.equal(index.complete, false)
  await index.waitForPrefix(3, Promise.resolve('fallback'))
  assert.equal(index.restore([row(0, 30, 55), row(0, 2), row(0)]), true)
  assert.equal(index.complete, true)
  assert.equal(index.bodyPages, 6)
  assert.equal(index.pagesBefore(1), 3)
  assert.deepEqual(index.target(-1, 1, 1, -1), { chapter: 0, start: 55, localPage: 2, folio: 3, percent: 50 })
  assert.equal(index.target(-1, 0, 1, 0)?.folio, 1)
  assert.equal(index.target(1, 0, 1, 1)?.start, 2)
  assert.equal(index.target(1, 1, 1, 0)?.folio, 6)
  assert.equal(index.target(1, 1, 3, 0), undefined)
  assert.equal(index.target(-1, 1, 0, -1), undefined)
  index.record(0, row(0))
  assert.equal(index.bodyPages, 4)
  assert.equal(index.pagesBefore(1), 1)
  assert.equal(index.target(1, 1, 1, 0)?.folio, 4)
})

test('paper edges span the entire novel and stop outside the current spread', () => {
  const prev = { chapter: 119, start: 25, end: 54 }
  const next = { chapter: 136, start: 57, end: 200 }
  assert.deepEqual(novelEdgeTarget(novel, -1, 0, prev), { chapter: 0, start: 0, percent: 0 })
  assert.equal(novelEdgeTarget(novel, -1, 1, prev).start, 53)
  assert.equal(novelEdgeTarget(novel, 1, 0, next).start, 57)
  assert.equal(novelEdgeTarget(novel, 1, 1, next).chapter, 245)
  for (const dir of [-1, 1] as const) {
    let last = -1
    for (let i = 0; i <= 1000; i++) {
      const { chapter, start } = novelEdgeTarget(novel, dir, i / 1000, dir < 0 ? prev : next)
      assert.ok(chapter >= last && (dir < 0 ? chapter <= 119 : chapter >= 136))
      assert.ok(start >= 0 && start <= parts[chapter].title.length + parts[chapter].body.length)
      last = chapter
    }
  }
})

for (const singlePage of [false, true]) {
  test('background extensions preserve both sides, trim old chapters and never skip text in ' +
    (singlePage ? 'single' : 'spread') + ' mode', async () => {
    const copy = { ...novel }
    const config = { ...DEFAULT_LAYOUT, singlePage }
    const whole = parseNovel(copy, 0)
    for (const c of whole.chapters) c.blocks = blocksFor(copy.parts[c.index])
    delete whole.textWindow
    const all = (await paginate(whole, config)).pages.filter(p => !p.special)
    let parsed = parseNovel(copy, 0)
    let pag = await paginate(parsed, config)
    let turned = pag.chapterFirstPage[0] / (singlePage ? 1 : 2)
    let slides = 0, trims = 0
    const stride = singlePage ? 1 : 2
    for (const dir of [1, -1] as const) {
      for (let n = 0; n <= all.length; n++) {
        const visible = () => pag.pages.slice(turned * stride + 1 - stride, turned * stride + 1).filter(p => !p.special)
        const facing = visible()
        assert.ok(facing.length)
        const first = Number.parseInt(facing[0].label, 10) - 1
        for (const [i, p] of facing.entries()) {
          const ref = all[first + i]
          assert.deepEqual([p.chapter, p.start, p.end], [ref.chapter, ref.start, ref.end])
        }
        if (dir > 0 ? first + facing.length === all.length : first === 0) break
        const plan = planReadAhead(pag, turned, dir)
        if (plan) {
          const old = parsed.textWindow!
          const expanded = extendNovel(parsed, plan)
          const next = await paginate(expanded, config, undefined, [], pag)
          const shift = next.chapterFirstPage[plan.anchor] - pag.chapterFirstPage[plan.anchor]
          assert.ok(Number.isInteger(shift / stride))
          assert.equal(next.novelIndex, pag.novelIndex)
          if (plan.first > old.first || plan.last < old.last) trims++
          if (plan.first) assert.equal(expanded.chapters[plan.first - 1].blocks.length, 0)
          if (plan.last + 1 < parts.length) assert.equal(expanded.chapters[plan.last + 1].blocks.length, 0)
          pag = next
          parsed = expanded
          turned += shift / stride
          slides++
          assert.equal(visible().length, facing.length)
          for (const [i, p] of visible().entries()) {
            assert.equal(p.lines, facing[i].lines)
            assert.equal(p.label, facing[i].label)
          }
        }
        const w = parsed.textWindow!
        const lastPage = pag.pages.findLastIndex(p => !p.special)
        assert.equal(windowTurn(w, pag.chapterFirstPage[w.first], lastPage, turned, singlePage, dir), undefined)
        const nextFirst = dir > 0 ? first + facing.length : first - stride
        turned += dir
        assert.equal(Number.parseInt(visible()[0].label, 10) - 1, Math.max(0, nextFirst))
      }
    }
    assert.ok(slides > 10 && trims > 5)
  })

  test('novel windows preserve every page forwards and backwards in ' + (singlePage ? 'single' : 'spread') + ' mode', async () => {
    const config = { ...DEFAULT_LAYOUT, singlePage }
    // Compare bounded layout to an independent complete pagination.
    const whole = parseNovel(novel, 0)
    for (const c of whole.chapters) c.blocks = blocksFor(novel.parts[c.index])
    delete whole.textWindow
    const reference = (await paginate(whole, config)).pages.filter(p => !p.special).map(p => [p.chapter, p.start, p.end])

    for (const dir of [1, -1] as const) {
      let parsed = parseNovel(novel, dir > 0 ? 0 : parts.length - 1)
      let pag = await paginate(parsed, config)
      const turnFor = (index: number) => singlePage ? index : Math.ceil(index / 2)
      const lastPage = () => pag.pages.findLastIndex(p => !p.special)
      let turned = turnFor(dir > 0 ? pag.chapterFirstPage[0] : lastPage())
      const seen: number[][] = []
      for (let i = 0; i <= reference.length; i++) {
        await pag.resolveFolios?.(() => false)
        const w = parsed.textWindow!
        const visible = (singlePage ? [turned] : [2 * turned - 1, 2 * turned])
          .map(index => pag.pages[index]).filter(p => p && !p.special)
        assert.ok(visible.length)
        const start = dir > 0 ? seen.length : reference.length - seen.length - visible.length
        visible.forEach((p, j) => assert.equal(p.label.split(' · ')[0], String(start + j + 1)))
        const spread = visible.map(p => [p.chapter, p.start, p.end])
        if (dir > 0) seen.push(...spread)
        else seen.unshift(...spread)
        if (seen.length >= reference.length) break
        const join: WindowJoin | undefined = windowTurn(w, pag.chapterFirstPage[w.first], lastPage(), turned, singlePage, dir)
        if (!join) { turned += dir; continue }
        parsed = parseNovel(novel, join.chapter, join)
        pag = await paginate(parsed, config)
        const index = join.edge === 'last' ? pag.pages.findLastIndex(p => !p.special && p.chapter === join.chapter)
          : pag.pageForOffset(join.chapter, 0)
        if (!singlePage) assert.equal(index % 2, dir > 0 ? 1 : 0)
        turned = turnFor(index)
      }
      assert.deepEqual(seen, reference)
    }
  })
}

test('a cold jump counts real pages across extras, caches counts and invalidates them on reflow', async () => {
  const copy = { ...novel, parts: parts.map(p => ({ ...p, title: ['番外', '第一章（上）', '第一章（下）'][p.index] ?? p.title })) }
  const parsed = parseNovel(copy, 160)
  const whole = parseNovel(copy, 0)
  for (const c of whole.chapters) c.blocks = blocksFor(copy.parts[c.index])
  delete whole.textWindow
  let previous = 0
  for (const config of [DEFAULT_LAYOUT, { ...DEFAULT_LAYOUT, pageW: 380, fontSize: 28, lineHeight: 1.9 }]) {
    const pag = await paginate(parsed, config)
    const page = pag.pageForOffset(160, 0)
    const right = 2 * Math.ceil(page / 2)
    for (const i of [right - 1, right]) assert.ok(pag.pages[i].lines.length)
    assert.equal(pag.chapterWindow?.first, 159)
    await pag.resolveFolios!(() => true)
    assert.match(pag.pages[page].label, /^1\//)
    await pag.resolveFolios!(() => false)
    const reference = (await paginate(whole, config)).pages.filter(p => !p.special)
    const ordinal = reference.findIndex(p => p.chapter === 160) + 1
    assert.ok(ordinal > Math.max(161, previous))
    previous = ordinal
    assert.equal(pag.pages[page].label, ordinal + ' · 1/' + reference.filter(p => p.chapter === 160).length)
    const cached = await paginate(parsed, config)
    assert.equal(cached.resolveFolios, undefined)
    assert.equal(cached.pages[page].label, pag.pages[page].label)
  }
})
