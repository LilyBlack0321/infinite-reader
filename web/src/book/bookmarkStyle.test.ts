import test from 'node:test'
import assert from 'node:assert/strict'
import { bookmarkStyle, cardPolygon, cardRadius, shapes, styledDesign } from './bookmarkStyle.ts'
import { BOOKMARK_DESIGNS, DEFAULT_BOOKMARK_DESIGN, suggestedBookmarkDeskSpot } from './bookmark.ts'

test('stock bookmark size and automatic fading are unchanged', () => {
  assert.deepEqual(styledDesign(bookmarkStyle()), BOOKMARK_DESIGNS[DEFAULT_BOOKMARK_DESIGN])
  assert.equal(bookmarkStyle().overText, null)
  assert.equal(bookmarkStyle({ overText: 0 }).overText, 0)
  assert.equal(cardRadius(bookmarkStyle()), 0.075)
})
test('custom dimensions scale insertion, hover and desktop clearance', () => {
  const style = bookmarkStyle({ height: 140, width: 45, radius: 50, opacity: -2 })
  const design = styledDesign(style)
  assert.equal(design.height, 5.6)
  assert.equal(design.peekHead, 1.46 * 1.4)
  assert.equal(design.hoverSlide, 0.42 * 1.4)
  assert.equal(suggestedBookmarkDeskSpot(1, 6.4, 0, design.id, design).x, 6.4 + design.width * 0.98)
  assert.equal(cardRadius(style), design.width / 2)
  assert.equal(style.opacity, 10)
  assert.equal(bookmarkStyle({ height: NaN }).height, 100)
  for (const shape of shapes) {
    assert.equal(bookmarkStyle({ shape }).shape, shape)
    for (const point of cardPolygon(shape) ?? []) assert.ok(point.every(n => n >= 0 && n <= 1))
  }
})
